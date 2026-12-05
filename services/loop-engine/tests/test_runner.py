"""Spec 0019: the engine runs the starter graphs end to end on scripted executors: risk routing, parallel panels and
their joins, fail-closed judges, bounded rounds, ask pause and resume, crash recovery from the frontier, receipts."""

import json
import threading

import pytest
from conftest import GRAPHS, STARTER, edge, minimal, mutate, node, starter, worker
from fakes import DIFF_PATHS, CrashAfterStep, Fake, SimulatedCrash, artifact, fakes, judge_result

from loop_engine import cli
from loop_engine.checkpoint import CheckpointStore
from loop_engine.providers import NodeResult
from loop_engine.runner import Executors, GraphInvalid, ResumeError, graph_sha256, run_graph, sha256_hex

PR = "pr-review-loop"


def run(name_or_data, executors, store=None, paths=DIFF_PATHS, **kw):
    data = starter(name_or_data) if isinstance(name_or_data, str) else name_or_data
    store = store or CheckpointStore()
    return run_graph(data, store, executors, artifact(paths), run_id=kw.pop("run_id", "r1"), **kw)


def nodes(receipt):
    return [s["node"] for s in receipt["steps"]]


# --- The three starter graphs, end to end -----------------------------------------------------------------------------


def test_pr_review_loop_delivers():
    w, j, s, ex = fakes()
    receipt = run(PR, ex)
    assert (receipt["status"], receipt["final_node"], receipt["outcome"]) == (
        "DELIVERED",
        "deliver_pr",
        "ready_pull_request",
    )
    assert nodes(receipt) == ["build", "gate", "risk", "acceptance", "code_review", "base_panel"]
    assert (w.calls["build"], s.calls["gate"]) == (1, 1)


def test_scheduled_eval_loop_delivers_and_alerts():
    _, _, _, ex = fakes()
    assert nodes(run("scheduled-eval-loop", ex)) == ["run_suite", "keep_base"]
    _, _, _, ex = fakes(judges={"keep_base": "FAIL"})
    receipt = run("scheduled-eval-loop", ex)
    assert (receipt["status"], receipt["final_node"]) == ("PAUSED_ASK", "alert")


def test_scheduled_eval_loop_retries_a_blocked_suite_then_aborts():
    _, _, s, ex = fakes(scripts={"run_suite": "BLOCKED"})
    receipt = run("scheduled-eval-loop", ex)
    assert (receipt["status"], receipt["final_node"], receipt["outcome"]) == (
        "ABORTED",
        "suite_blocked",
        "eval_suite_blocked",
    )
    assert s.calls["run_suite"] == 3  # the first try and max_rounds 2 more
    assert receipt["rounds"]["run_suite BLOCKED -> run_suite"] == 2


def test_bugfix_reproduce_loop_delivers_and_aborts_when_it_cannot_reproduce():
    w, _, _, ex = fakes()
    receipt = run("bugfix-reproduce-loop", ex)
    assert (receipt["status"], receipt["final_node"]) == ("DELIVERED", "deliver_fix")
    assert nodes(receipt) == ["reproduce", "fix", "tests", "acceptance", "code_review", "review_panel"]
    w, _, _, ex = fakes(scripts={"reproduce": "FAIL"})
    receipt = run("bugfix-reproduce-loop", ex)
    assert (receipt["status"], receipt["final_node"]) == ("ABORTED", "cannot_reproduce")
    assert w.total() == 0


def test_bugfix_tests_fail_three_times_then_escalate():
    w, j, _, ex = fakes(scripts={"tests": "FAIL"})
    receipt = run("bugfix-reproduce-loop", ex)
    assert (receipt["status"], receipt["final_node"]) == ("PAUSED_ASK", "escalate")
    assert w.calls["fix"] == 4 and j.total() == 0


# --- Pre-flight -------------------------------------------------------------------------------------------------------


def test_an_invalid_graph_never_starts():
    w, j, s, ex = fakes()

    def unbound(d):
        for field in ("max_rounds", "on_exhausted"):
            edge(d, "gate", "FAIL").pop(field)

    broken = mutate(PR, unbound)
    store = CheckpointStore()
    with pytest.raises(GraphInvalid) as info:
        run(broken, ex, store=store)
    assert any(getattr(e, "code", None) for e in info.value.errors)
    assert w.total() + j.total() + s.total() == 0
    assert store._db.execute("SELECT count(*) FROM runs").fetchone()[0] == 0


def test_a_graph_with_a_secret_never_starts():
    _, j, _, ex = fakes()
    leaky = mutate(PR, lambda d: node(d, "build").update(description="key sk-abcdefghijklmnopqrstuvwx"))
    with pytest.raises(GraphInvalid) as info:
        run(leaky, ex)
    assert "V08" in {e.code for e in info.value.errors}
    assert "sk-abcdefghijklmnop" not in str(info.value)


def test_an_unserved_adapter_or_unbound_check_never_starts():
    w, j, s, _ = fakes()
    with pytest.raises(GraphInvalid, match="adapter"):
        run(PR, Executors(w, j, s, adapters=("codex",)))
    s.bound_checks = {"other": ("true",)}
    with pytest.raises(GraphInvalid, match="repo_gate"):
        run(PR, Executors(w, j, s))
    assert w.total() + j.total() == 0


# --- Risk routing -----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "path", ["hosts/c1/values.yaml", ".github/workflows/ci.yml", "services/mcp/migrations/2.sql", "apps/x/secret.yaml"]
)
def test_a_risky_diff_gets_the_full_three_judge_panel(path):
    _, j, _, ex = fakes()
    receipt = run(PR, ex, paths=("docs/README.md", path))
    assert "full_panel" in nodes(receipt)
    assert set(j.calls) == {"acceptance", "code_review", "security"}
    risk_step = json.loads(json.dumps(receipt["steps"][2]))
    assert risk_step["verdict"] == "YES"


def test_a_plain_diff_gets_the_two_judge_base_panel():
    _, j, _, ex = fakes()
    receipt = run(PR, ex, paths=("services/web/src/app/page.tsx",))
    assert "base_panel" in nodes(receipt) and "full_panel" not in nodes(receipt)
    assert set(j.calls) == {"acceptance", "code_review"}


def test_the_risk_facts_are_checkpointed():
    store = CheckpointStore()
    _, _, _, ex = fakes()
    run(PR, ex, store=store, paths=("hosts/a",))
    risk_row = next(s for s in store.steps("r1") if s.node_id == "risk")
    assert risk_row.output["facts"]["touches.hosts"] is True
    assert risk_row.output["facts"]["touches.ci"] is False


# --- Panels: parallel, isolated, joined -------------------------------------------------------------------------------


def test_panel_judges_run_at_the_same_time():
    barrier = threading.Barrier(3, timeout=5)

    def together(request):
        barrier.wait()  # breaks after 5 s unless all three judges are running at once
        return judge_result("PASS", request)

    _, j, _, ex = fakes(judges={n: together for n in ("acceptance", "code_review", "security")})
    receipt = run(PR, ex, paths=("hosts/a",))
    assert receipt["status"] == "DELIVERED"


def test_judges_see_only_the_change_under_review():
    _, j, _, ex = fakes(judges={"acceptance": ["FAIL", "PASS"]})
    receipt = run(PR, ex)
    assert receipt["status"] == "DELIVERED"
    content = artifact().snapshot().content.decode()
    for request in j.requests:
        assert request.artifact == content
        assert request.reviewed_diff_sha256 == receipt["reviewed_diff_sha256"]
        assert (request.feedback, request.steer) == ((), ())  # never findings, notes or other judges' verdicts
        assert set(request.inputs) == set()


def test_the_builder_gets_only_the_failed_judges_findings():
    w, _, _, ex = fakes(judges={"acceptance": ["FAIL", "PASS"]})
    run(PR, ex)
    first, second = [r for r in w.requests if r.node_id == "build"]
    assert first.feedback == ()
    assert [f["judge"] for f in second.feedback] == ["acceptance"]
    assert second.feedback[0]["findings"] == [{"claim": "acceptance says FAIL"}]


@pytest.mark.parametrize(
    "verdicts,joined",
    [
        (("PASS", "PASS"), "PASS"),
        (("PASS", "FAIL"), "FAIL"),
        (("FAIL", "BLOCKED"), "BLOCKED"),
        (("PASS", "ESCALATE"), "ESCALATE"),
        (("BLOCKED", "ESCALATE"), "ESCALATE"),
    ],
)
def test_join_all(verdicts, joined):
    store = CheckpointStore()
    _, _, _, ex = fakes(judges={"acceptance": verdicts[0], "code_review": verdicts[1]})
    run(PR, ex, store=store)
    join = next(s for s in store.steps("r1") if s.node_id == "base_panel")
    assert join.verdict == joined


def quorum_graph(quorum=2):
    judges = [
        {"id": n, "kind": "judge", "runner": {"connection": "omniroute", "model": f"judge-{n}"}, "criteria": n}
        for n in ("a", "b", "c")
    ]
    ends = [{"id": f"end_{v.lower()}", "kind": "abort", "reason": v.lower()} for v in ("FAIL", "BLOCKED", "ESCALATE")]
    return minimal(
        [worker("w"), *judges, {"id": "done", "kind": "deliver", "action": "ship"}, *ends],
        [
            {"from": "w", "to": "p"},
            {"from": "p", "on": "PASS", "to": "done"},
            *({"from": "p", "on": v, "to": f"end_{v.lower()}"} for v in ("FAIL", "BLOCKED", "ESCALATE")),
        ],
        panels=[{"id": "p", "judges": ["a", "b", "c"], "join": "quorum", "quorum": quorum}],
    )


@pytest.mark.parametrize(
    "verdicts,final",
    [
        (("PASS", "PASS", "FAIL"), "done"),
        (("PASS", "PASS", "BLOCKED"), "done"),
        (("PASS", "FAIL", "FAIL"), "end_fail"),
        (("PASS", "FAIL", "BLOCKED"), "end_blocked"),
        (("PASS", "PASS", "ESCALATE"), "end_escalate"),
        (("PASS", "MALFORMED", "MALFORMED"), "end_blocked"),
    ],
)
def test_join_quorum(verdicts, final):
    _, _, _, ex = fakes(judges=dict(zip("abc", verdicts)))
    assert run(quorum_graph(), ex)["final_node"] == final


@pytest.mark.parametrize(
    "bad",
    [
        "MALFORMED",
        "WRONG_SHA",
        "CRASH",
        lambda r: "not a result",
        lambda r: NodeResult("timeout", "PASS", {"reviewed_diff_sha256": r.reviewed_diff_sha256}),
    ],
)
def test_a_bad_judge_is_blocked_never_pass(bad):
    store = CheckpointStore()
    _, _, _, ex = fakes(judges={"code_review": bad})
    receipt = run(PR, ex, store=store)
    review = next(s for s in store.steps("r1") if s.node_id == "code_review")
    assert review.verdict == "BLOCKED"
    assert (receipt["status"], receipt["final_node"]) == ("PAUSED_ASK", "escalate")  # OTHERWISE -> escalate


def test_a_lone_judges_bad_output_is_blocked_too():
    _, _, s, ex = fakes(judges={"keep_base": "MALFORMED"})
    receipt = run("scheduled-eval-loop", ex)
    assert [st["verdict"] for st in receipt["steps"] if st["node"] == "keep_base"] == ["BLOCKED", "BLOCKED"]
    assert s.calls["run_suite"] == 2  # BLOCKED goes back once (max_rounds 1), then to alert
    assert receipt["final_node"] == "alert"


# --- Bounded rounds ---------------------------------------------------------------------------------------------------


def test_fail_then_pass_on_round_two_delivers():
    w, j, _, ex = fakes(judges={"code_review": ["FAIL", "PASS"]})
    receipt = run(PR, ex)
    assert receipt["status"] == "DELIVERED"
    assert w.calls["build"] == 2
    assert receipt["rounds"]["base_panel FAIL -> build"] == 1
    assert [s["round"] for s in receipt["steps"] if s["node"] == "build"] == [1, 2]


def test_exhausted_rounds_route_to_on_exhausted():
    w, _, _, ex = fakes(judges={"code_review": "FAIL"})
    receipt = run(PR, ex)
    assert (receipt["status"], receipt["final_node"]) == ("PAUSED_ASK", "escalate")
    assert w.calls["build"] == 3  # the first build and max_rounds 2 more
    assert receipt["rounds"]["base_panel FAIL -> build"] == 2


def test_an_always_failing_gate_aborts():
    w, j, s, ex = fakes(scripts={"gate": "FAIL"})
    receipt = run(PR, ex)
    assert (receipt["status"], receipt["final_node"], receipt["outcome"]) == (
        "ABORTED",
        "gate_failed",
        "gate_attempts_exhausted",
    )
    assert (w.calls["build"], s.calls["gate"], j.total()) == (3, 3, 0)
    assert [r.feedback[0]["source"] for r in w.requests[1:]] == ["gate", "gate"]


# --- Ask --------------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("answer,status,final", [("YES", "DELIVERED", "deliver_pr"), ("NO", "ABORTED", "rejected")])
def test_ask_pauses_and_resumes_with_an_answer(answer, status, final):
    store = CheckpointStore()
    w, j, s, ex = fakes(judges={"security": "ESCALATE"})
    paused = run(PR, ex, store=store, paths=("hosts/a",))
    assert (paused["status"], paused["final_node"]) == ("PAUSED_ASK", "escalate")
    assert store.get_run("r1").status == "PAUSED_ASK"
    again = run(PR, ex, store=store, paths=("hosts/a",), resume=True)  # no answer yet: still waiting, nothing re-run
    assert again["status"] == "PAUSED_ASK" and again["receipt_sha256"] == paused["receipt_sha256"]
    store.answer_ask("r1", answer)
    done = run(PR, ex, store=store, paths=("hosts/a",), resume=True)
    assert (done["status"], done["final_node"]) == (status, final)
    assert (w.calls["build"], s.calls["gate"], j.calls["security"]) == (1, 1, 1)
    assert (done["steps"][-1]["node"], done["steps"][-1]["verdict"]) == ("escalate", answer)


# --- Crash and resume from the recovery frontier ----------------------------------------------------------------------


def test_crash_after_node_two_resumes_without_running_it_again(tmp_path):
    db = str(tmp_path / "c.sqlite")
    w, j, s, ex = fakes()
    with pytest.raises(SimulatedCrash):
        run(PR, ex, store=CrashAfterStep(db, index=1))  # dies right after step 1 (gate, the second node) is written
    with CheckpointStore(db) as store:
        assert store.get_run("r1").status == "RUNNING"
        frontier = store.load_frontier("r1")
        assert ([c.node_id for c in frontier.completed], frontier.next_node) == (["build", "gate"], "risk")
    w2, j2, s2, ex2 = fakes()
    with CheckpointStore(db) as store:
        receipt = run(PR, ex2, store=store, resume=True)
    assert (receipt["status"], receipt["final_node"]) == ("DELIVERED", "deliver_pr")
    assert (w.calls["build"] + w2.calls["build"], s.calls["gate"] + s2.calls["gate"]) == (1, 1)
    assert (w2.total(), s2.total()) == (0, 0)
    assert nodes(receipt) == ["build", "gate", "risk", "acceptance", "code_review", "base_panel"]


def test_a_crash_inside_a_panel_reruns_only_the_unfinished_judge(tmp_path):
    db = str(tmp_path / "c.sqlite")
    w, j, s, ex = fakes(judges={"code_review": "HARD"})
    with pytest.raises(SimulatedCrash), CheckpointStore(db) as store:
        run(PR, ex, store=store)
    w2, j2, s2, ex2 = fakes()
    with CheckpointStore(db) as store:
        receipt = run(PR, ex2, store=store, resume=True)
    assert receipt["status"] == "DELIVERED"
    assert (j.calls["acceptance"], j2.calls["acceptance"], j2.calls["code_review"]) == (1, 0, 1)
    assert w2.total() + s2.total() == 0


def test_a_crash_mid_loop_keeps_the_round_counters(tmp_path):
    db = str(tmp_path / "c.sqlite")
    _, _, _, ex = fakes(judges={"code_review": ["FAIL", "FAIL", "HARD"]})
    with pytest.raises(SimulatedCrash), CheckpointStore(db) as store:
        run(PR, ex, store=store)
    w2, _, _, ex2 = fakes(judges={"code_review": "FAIL"})
    with CheckpointStore(db) as store:
        receipt = run(PR, ex2, store=store, resume=True)
    assert receipt["final_node"] == "escalate"  # two rounds were spent before the crash: none is given back
    assert w2.total() == 0
    assert receipt["rounds"]["base_panel FAIL -> build"] == 2


def test_a_failed_worker_fails_the_run_and_resume_tries_it_again():
    store = CheckpointStore()
    _, _, _, ex = fakes(workers={"build": "CRASH"})
    failed = run(PR, ex, store=store)
    assert (failed["status"], failed["final_node"]) == ("FAILED", "build")
    assert "worker 'build' ended crash" in failed["error"]
    w2, _, _, ex2 = fakes()
    receipt = run(PR, ex2, store=store, resume=True)
    assert receipt["status"] == "DELIVERED" and w2.calls["build"] == 1
    assert [s.status for s in store.steps("r1") if s.node_id == "build"] == ["crash", "ok"]


def test_resume_refuses_a_changed_change_under_review(tmp_path):
    db = str(tmp_path / "c.sqlite")
    _, _, _, ex = fakes()
    with pytest.raises(SimulatedCrash):
        run(PR, ex, store=CrashAfterStep(db, index=2))
    with CheckpointStore(db) as store:
        receipt = run(PR, ex, store=store, paths=("hosts/other",), resume=True)
    assert receipt["status"] == "FAILED"
    assert "not the one checkpointed" in receipt["error"]


def test_resume_refuses_another_graph_or_an_unknown_run():
    store = CheckpointStore()
    _, _, _, ex = fakes()
    run(PR, ex, store=store, paths=("hosts/a",), run_id="r1")
    changed = mutate(PR, lambda d: node(d, "build").update(description="changed"))
    with pytest.raises(ResumeError, match="another graph"):
        run(changed, ex, store=store, resume=True)
    with pytest.raises(ResumeError):
        run(PR, ex, store=store, run_id="nope", resume=True)


def test_resuming_a_finished_run_returns_its_receipt_and_runs_nothing():
    store = CheckpointStore()
    _, _, _, ex = fakes()
    first = run(PR, ex, store=store)
    w2, j2, s2, ex2 = fakes()
    assert run(PR, ex2, store=store, resume=True) == first
    assert w2.total() + j2.total() + s2.total() == 0


def test_steer_reaches_the_next_worker_once():
    store = CheckpointStore()
    _, _, _, ex = fakes(workers={"build": "CRASH"})
    assert run(PR, ex, store=store)["status"] == "FAILED"
    store.enqueue_steer("r1", "split the change")
    w, _, _, ex = fakes(judges={"code_review": ["FAIL", "PASS"]})
    receipt = run(PR, ex, store=store, resume=True)
    assert receipt["status"] == "DELIVERED"
    assert [r.steer for r in w.requests] == [("split the change",), ()]


# --- Receipts ---------------------------------------------------------------------------------------------------------


def test_the_receipt_is_canonical_and_deterministic():
    receipts = []
    for _ in range(2):
        _, _, _, ex = fakes(judges={"code_review": ["FAIL", "PASS"]})
        receipts.append(run(PR, ex, store=CheckpointStore()))
    first, second = receipts
    assert first == second
    body = {k: v for k, v in first.items() if k != "receipt_sha256"}
    assert first["receipt_sha256"] == sha256_hex(body)
    assert first["graph_sha256"] == graph_sha256(starter(PR))
    assert first["reviewed_diff_sha256"] == artifact().snapshot().sha256
    # Fake tokens: 100 + 50 per build, 10 + 5 per judge call.
    assert (first["total_tokens_in"], first["total_tokens_out"]) == (2 * 100 + 4 * 10, 2 * 50 + 4 * 5)
    assert first["format"] == "loop-engine-receipt/v1"
    assert all(len(s["receipt_sha256"]) == 64 for s in first["steps"])


def test_graph_sha256_ignores_layout():
    data = starter(PR)
    assert graph_sha256(json.loads(json.dumps(data, indent=4))) == graph_sha256(data)


def test_no_secret_reaches_a_checkpoint():
    store = CheckpointStore()

    def leaky(request):
        return NodeResult("ok", None, {"summary": "used token=abc123 and ghp_abcdefghijklmnopqrstuvwxyz"})

    _, _, _, ex = fakes(workers={"build": leaky})
    run(PR, ex, store=store)
    dump = "".join(json.dumps(s.output) for s in store.steps("r1"))
    assert "abc123" not in dump and "ghp_abcdefghijklmnop" not in dump


def test_an_executors_known_secret_never_reaches_a_checkpoint_or_receipt():
    secret = "opaque-key-4c9e1b7a"  # a fixed test value that matches no V08 pattern, so only the known value catches it

    class Leaky(Fake):
        def redaction_values(self):
            return (secret,)

    store = CheckpointStore()
    judges = Leaky({"code_review": lambda r: judge_result("FAIL", r, findings=[{"evidence": secret}])})
    workers = Leaky({"build": lambda r: NodeResult("ok", None, {"summary": secret, secret: 1})})
    receipt = run(PR, Executors(workers, judges, Fake()), store=store)
    dump = "".join(json.dumps(s.output) for s in store.steps("r1")) + json.dumps(receipt)
    assert secret not in dump
    assert "[redacted]" in dump


# --- Command line -----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("path", GRAPHS, ids=lambda p: p.stem)
def test_cli_dry_run_delivers_every_starter_graph(path, capsys, tmp_path):
    # A graph whose happy path asks its owner (spec 0040's plan-decompose and infra-change) pauses there on a dry run
    # too; answered YES, it delivers.
    db = str(tmp_path / "d.sqlite")
    code = cli.main(["run", "--dry-run", "--json", "--db", db, "--run-id", "d1", str(path)])
    receipt = json.loads(capsys.readouterr().out)
    while code == 3:
        assert receipt["status"] == "PAUSED_ASK"
        code = cli.main(["run", "--dry-run", "--json", "--db", db, "--resume", "d1", "--answer", "YES", str(path)])
        receipt = json.loads(capsys.readouterr().out)
    assert code == 0
    assert receipt["status"] == "DELIVERED"
    assert receipt["total_tokens_in"] == 0


def test_cli_dry_run_routes_by_changed_files(capsys):
    path = str(STARTER[PR])
    assert cli.main(["run", "--dry-run", "--json", path, "--changed-file", ".github/workflows/ci.yml"]) == 0
    assert "full_panel" in nodes(json.loads(capsys.readouterr().out))


def test_cli_refuses_an_invalid_graph_before_running(tmp_path, capsys, monkeypatch):
    broken = tmp_path / "broken.json"
    broken.write_text(json.dumps(mutate(PR, lambda d: edge(d, "build").update(to="deliver_pr"))))
    monkeypatch.setattr(cli, "_bindings", lambda args: (_ for _ in ()).throw(AssertionError("bound executors")))
    assert cli.main(["run", "--dry-run", str(broken)]) == 1
    out = capsys.readouterr().out
    assert "V07" in out and "not run" in out


def test_cli_pause_answer_and_resume(tmp_path, capsys, monkeypatch):
    db = str(tmp_path / "runs.sqlite")
    _, _, _, ex = fakes(judges={"code_review": "ESCALATE"})
    monkeypatch.setattr(cli, "_bindings", lambda args: (ex, artifact()))
    path = str(STARTER[PR])
    assert cli.main(["run", path, "--db", db, "--run-id", "c1", "--base", "main"]) == 3
    out = capsys.readouterr().out
    assert "PAUSED_ASK at escalate" in out and "--resume c1" in out
    assert cli.main(["run", path, "--db", db, "--resume", "c1", "--answer", "NO", "--json"]) == 1
    assert json.loads(capsys.readouterr().out)["final_node"] == "rejected"


@pytest.mark.parametrize(
    "argv",
    [
        ["--base", "main"],  # no --db
        ["--db", "x.sqlite"],  # no --base
        ["--dry-run", "--answer", "YES"],
        ["--dry-run", "--resume", "r1"],  # nothing to resume in memory
        ["--dry-run", "--run-id", "a", "--resume", "b", "--db", "x.sqlite"],
        ["--dry-run", "--input", "Bad Key=1"],
    ],
)
def test_cli_usage_errors(argv, tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)
    for name in ("LOOP_ENGINE_OMNIROUTE_URL", "LOOP_ENGINE_OMNIROUTE_API_KEY", "LOOP_ENGINE_OMNIROUTE_API_KEY_FILE"):
        monkeypatch.delenv(name, raising=False)
    assert cli.main(["run", str(STARTER[PR]), *argv]) == 2


def test_cli_real_run_needs_omniroute_from_the_environment(tmp_path, monkeypatch, capsys):
    for name in ("LOOP_ENGINE_OMNIROUTE_URL", "LOOP_ENGINE_OMNIROUTE_API_KEY", "LOOP_ENGINE_OMNIROUTE_API_KEY_FILE"):
        monkeypatch.delenv(name, raising=False)
    assert cli.main(["run", str(STARTER[PR]), "--db", str(tmp_path / "x.sqlite"), "--base", "main"]) == 2
    assert "LOOP_ENGINE_OMNIROUTE_URL is not set" in capsys.readouterr().err


def test_cli_unknown_run_to_resume(tmp_path, capsys):
    assert cli.main(["run", "--dry-run", str(STARTER[PR]), "--db", str(tmp_path / "x.sqlite"), "--resume", "nope"]) == 1
