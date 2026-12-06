"""Spec 0056, the graph-engineering runtime, on SQLite and PostgreSQL 16 (conftest's `pg_db`) where a store is touched:
the planner's plan schema delivered live (RT-PLANNER-JSON); event-driven verify_wave that parks the parent and frees its
slot, settling a child paused on a question (RT-VERIFY-WAVE); serve's concurrency default (RT-CONCURRENCY); parent_run_id
and capability-based assignment (RT-CAPABILITY-GRAPH); a live repo gate (RT-REPO-GATE); real repeated-trial pass@k and
pass^k (RT-PASSK); ingest_facts (RT-INGEST-FACTS); worker tool calls under the policy gate (RT-WORKER-TOOLS); the effect
ledger (RT-EFFECT-LEDGER); a ledger-backed saga rollback (RT-SAGA); and a fork from step N (RT-FORK).
"""

import contextlib
import http.client
import json
import shutil
import subprocess
import threading
import time

import pytest

from conftest import GRAPHS, minimal, starter, worker

from loop_engine.api import make_server
from loop_engine.checkpoint import CheckpointError, CheckpointStore
from loop_engine.dispatch import (CONCURRENCY_ENV, MAX_CONCURRENT_DEFAULT, DispatchRefused, Dispatcher,
                                  serve_concurrency)
from loop_engine.operational import (OpsContext, OpsExecutor, child_run_id, eval_metrics, find_plan, normalize_plan,
                                     pass_at_k, pass_hat_k, plan_task_ids, trial_run_id, validate_plan)
from loop_engine.policy_gate import PolicyGate, SqliteUsageLedger
from loop_engine.providers import (PLANNER_INSTRUCTIONS, WORKER_INSTRUCTIONS, NodeRequest, NodeResult, StaticArtifact,
                                   StubExecutor, is_planner, worker_instructions)
from loop_engine.repo_gate import RepoGate, RepoGateError
from loop_engine.runner import DeliveryFailed, Executors, sha256_hex
from loop_engine.runtime_facts import SqliteRuntimeFactsStore, ingest_fact_id
from loop_engine.work_store import SqliteWorkStore
from loop_engine.workbench import SqliteWorkbenchStore
from loop_engine.workbench_chat import ProviderAnswer
from loop_engine.workbench_live import WorkbenchLive, WorkbenchNodeExecutor, ReplyArtifact
from loop_engine.worker_tools import granted_tools, parse_tool_reply, tool_definitions

PLANNER_PLAN = {"epic_title": "Ship search", "description": "A search box on /facts.", "tasks": [
    {"id": "design", "title": "Design the box", "role": "planner", "capabilities": ["ux"], "depends_on": [],
     "acceptance_criteria": ["a sketch is agreed"]},
    {"id": "api", "title": "Add the query route", "role": "builder", "capabilities": ["python", "sql"],
     "depends_on": ["design"], "acceptance_criteria": ["the route answers 200"]},
    {"id": "ui", "title": "Draw the box", "role": "builder", "capabilities": ["typescript"], "depends_on": ["design"],
     "acceptance_criteria": []},
]}
GATE = {"id": "gate", "kind": "script", "check": "child_gate"}
ASK_CHILD = minimal(
    [worker("w"), GATE, {"id": "q", "kind": "ask", "question": "Is the child's work right?", "deadline_days": 1},
     {"id": "done", "kind": "deliver", "action": "child_done"}, {"id": "stop", "kind": "abort", "reason": "child_no"}],
    [{"from": "w", "to": "gate"}, {"from": "gate", "on": "PASS", "to": "q"},
     {"from": "gate", "on": "OTHERWISE", "to": "stop"},
     {"from": "q", "on": "YES", "to": "done"}, {"from": "q", "on": "NO", "to": "stop"}],
)
SLOW_CHILD = minimal(
    [worker("w"), GATE, {"id": "done", "kind": "deliver", "action": "slow_done"},
     {"id": "stop", "kind": "abort", "reason": "slow_no"}],
    [{"from": "w", "to": "gate"}, {"from": "gate", "on": "PASS", "to": "done"},
     {"from": "gate", "on": "OTHERWISE", "to": "stop"}],
)


@pytest.fixture(params=["sqlite", "pg"])
def stores(request, tmp_path):
    if request.param == "sqlite":
        paths = {k: str(tmp_path / f"{k}.sqlite") for k in ("runs", "work", "facts")}
        return {"kind": "sqlite", "runs": lambda: CheckpointStore(paths["runs"]),
                "work": lambda: SqliteWorkStore(paths["work"]), "facts": lambda: SqliteRuntimeFactsStore(paths["facts"])}
    from loop_engine.pg_checkpoint import PgCheckpointStore, PgRuntimeFactsStore, PgWorkStore

    dsn = request.getfixturevalue("pg_db")
    return {"kind": "pg", "dsn": dsn, "runs": lambda: PgCheckpointStore(dsn), "work": lambda: PgWorkStore(dsn),
            "facts": lambda: PgRuntimeFactsStore(dsn)}


def graphs_dir(tmp_path):
    folder = tmp_path / "graphs"
    if not folder.is_dir():
        folder.mkdir()
        for path in GRAPHS:
            shutil.copy(path, folder / path.name)
        (folder / "ask-child.json").write_text(json.dumps(ASK_CHILD), encoding="utf-8")
        (folder / "slow-child.json").write_text(json.dumps({**SLOW_CHILD, "graph": "slow/v1"}), encoding="utf-8")
    return folder


class _Slow:
    """A live stub whose worker takes `delay` seconds, so a child is still RUNNING when its parent verifies."""

    def __init__(self, delay=0.0):
        self.delay = delay

    def execute(self, request):
        if request.kind == "worker" and self.delay:
            time.sleep(self.delay)
        return StubExecutor().execute(request)


def live(delay=0.0):
    def bindings(data, run_id):
        ex = _Slow(delay)
        return Executors(ex, ex, ex), StaticArtifact(())
    return bindings


def dispatcher(stores, tmp_path, *, max_concurrent=8, delay=0.0, workbench=None, facts=False):
    return Dispatcher(stores["runs"], graphs_dir(tmp_path), max_concurrent, live=live(delay), quiet=True,
                      work_factory=stores["work"], workbench_factory=workbench,
                      runtime_facts=stores["facts"] if facts else None)


def run_of(d, run_id):
    with contextlib.closing(d.store_factory()) as store:
        return store.get_run(run_id)


def board(stores):
    with contextlib.closing(stores["work"]()) as b:
        return {t["id"]: t for t in b.list_tasks()["tasks"]}


# --- RT-PLANNER-JSON ---------------------------------------------------------------------------------------------------


def test_a_planner_node_is_told_the_plan_schema_and_a_builder_is_not():
    planner = NodeRequest(run_id="r", node_id="decompose", kind="worker", round_num=1, agent="planner")
    builder = NodeRequest(run_id="r", node_id="build", kind="worker", round_num=1, agent="builder")
    assert is_planner(planner) and worker_instructions(planner) == PLANNER_INSTRUCTIONS
    assert not is_planner(builder) and worker_instructions(builder) == WORKER_INSTRUCTIONS
    for word in ("epic_title", '"id"', '"role"', '"capabilities"', '"depends_on"', '"acceptance_criteria"', "```json"):
        assert word in PLANNER_INSTRUCTIONS


def test_the_planner_schema_is_normalized_and_validated_like_the_board_s():
    plan = normalize_plan(PLANNER_PLAN)
    assert plan["title"] == "Ship search" and [t["key"] for t in plan["tasks"]] == ["design", "api", "ui"]
    assert plan["tasks"][1]["acceptance"] == ["the route answers 200"] and validate_plan(PLANNER_PLAN) == []
    bad = json.loads(json.dumps(PLANNER_PLAN))
    bad["tasks"][0]["capabilities"] = ["Not Valid"]
    assert any("capabilities" in p for p in validate_plan(bad))
    reply = "Here is why.\n```json\n" + json.dumps(PLANNER_PLAN) + "\n```"
    assert find_plan(reply)["title"] == "Ship search"


class _PlannerProvider:
    """A fake OpenAI-compatible provider: the planner replies prose then the fenced plan; a judge passes its sha256."""

    def __init__(self):
        self.systems = {}

    def __call__(self, call):
        payload = json.loads(call.body)
        brief = json.loads(payload["messages"][-1]["content"])
        if "reviewed_diff_sha256" in brief:
            reply = json.dumps({"verdict": "PASS", "judge": brief["criteria"], "findings": [],
                                "reviewed_diff_sha256": brief["reviewed_diff_sha256"], "feedback_for_builder": ""})
        else:
            self.systems[brief["node"]] = payload["messages"][0]["content"]
            reply = "Independent tracks after the design.\n```json\n" + json.dumps(PLANNER_PLAN) + "\n```"
        body = {"choices": [{"message": {"content": reply}}], "usage": {"prompt_tokens": 9, "completion_tokens": 9}}
        return ProviderAnswer(200, json.dumps(body).encode())


def _seed_agents(db, agents, *, skills=None, role=None):
    with SqliteWorkbenchStore(db) as store:
        if store.get_provider("gw") is None:
            store.upsert_provider({"provider_id": "gw", "display_name": "GW", "kind": "openai_compatible",
                                   "base_url": "http://127.0.0.1:9/v1"})
            store.upsert_model({"model_id": "m-live", "provider_id": "gw", "display_name": "M",
                                "input_cost_per_mtok": "1", "output_cost_per_mtok": "2"})
        for agent_id in agents:
            store.upsert_agent({"agent_id": agent_id, "display_name": agent_id.title(), "primary_model": "m-live",
                                "skills": (skills or {}).get(agent_id, []), "role": (role or {}).get(agent_id, "")})


def test_a_live_planner_reply_becomes_an_epic_and_its_dependent_sub_tasks_in_one_delivery(stores, tmp_path):
    db = str(tmp_path / "bench.sqlite")
    _seed_agents(db, ["planner", "reviewer"])
    provider = _PlannerProvider()
    gate = PolicyGate(SqliteUsageLedger(db))
    wl = WorkbenchLive(lambda: SqliteWorkbenchStore(db), stores["runs"], gate, provider)
    d = Dispatcher(stores["runs"], graphs_dir(tmp_path), 4, live=wl, quiet=True, work_factory=stores["work"])
    d.start({"graph": "plan-decompose-loop.json", "run_id": "plan-live", "dry_run": False,
             "inputs": {"goal": "Ship search"}})
    d.join(30)
    assert run_of(d, "plan-live").status == "PAUSED_ASK"  # the owner signs the plan off first
    assert "epic_title" in provider.systems["decompose"] and board(stores) == {}
    with contextlib.closing(d.store_factory()) as store:
        store.answer_ask("plan-live", "YES")
    d.resume("plan-live", {})
    d.join(30)
    run = run_of(d, "plan-live")
    assert run.status == "DELIVERED" and run.receipt["delivery"]["applied"] is True
    epic = plan_task_ids("plan-live")
    tasks = board(stores)
    assert set(tasks) == {epic, f"{epic}-design", f"{epic}-api", f"{epic}-ui"}
    assert tasks[epic]["title"] == "Ship search"
    assert tasks[f"{epic}-api"]["depends_on"] == [f"{epic}-design"]
    assert tasks[f"{epic}-api"]["labels"] == ["loop:plan-decompose", "role:builder", "cap:python", "cap:sql"]
    assert tasks[f"{epic}-api"]["acceptance"] == [{"text": "the route answers 200", "done": False}]
    with contextlib.closing(d.store_factory()) as store:
        effects = store.effects("plan-live")
    assert sorted(e["target_ref"] for e in effects) == sorted(f"task:{t}" for t in tasks)
    assert {e["effect_kind"] for e in effects} == {"task_created"}


def test_a_delivered_plan_may_start_its_task_dag_with_child_runs_at_once(stores, tmp_path):
    d = dispatcher(stores, tmp_path)
    plan = json.dumps({**PLANNER_PLAN, "tasks": [{**t, "graph": "slow-child.json"} for t in PLANNER_PLAN["tasks"]]})
    d.start({"graph": "plan-decompose-loop.json", "run_id": "plan-dag", "dry_run": False,
             "inputs": {"plan": plan, "start_dag": "true", "child_graph": "slow-child.json"}})
    d.join(30)
    with contextlib.closing(d.store_factory()) as store:
        store.answer_ask("plan-dag", "YES")
    d.resume("plan-dag", {})
    d.join(60)
    run = run_of(d, "plan-dag")
    dag = run.receipt["delivery"]["dag_run"]
    assert run.status == "DELIVERED" and dag["graph"] == "task-dag-execute.json"
    dag_run = run_of(d, dag["run_id"])
    assert dag_run.parent_run_id == "plan-dag" and dag_run.inputs["dispatch_child_runs"] == "true"
    assert dag_run.status == "DELIVERED"  # the epic's three sub-tasks were each worked by a child run
    epic = plan_task_ids("plan-dag")
    assert all(t["status"] == "done" for k, t in board(stores).items() if k != epic)


# --- RT-VERIFY-WAVE, RT-CONCURRENCY and RT-CAPABILITY-GRAPH -------------------------------------------------------------


def _dag(stores, labels=None):
    with contextlib.closing(stores["work"]()) as b:
        b.create_task({"id": "epic", "title": "Ship the feature", "status": "in_progress"})
        for task_id, deps in (("design", []), ("api", ["design"]), ("ui", ["design"])):
            b.create_task({"id": task_id, "title": f"Do {task_id}", "parent_task_id": "epic", "depends_on": deps,
                           "labels": (labels or {}).get(task_id, [])})


DAG = {"parent_task_id": "epic", "dispatch_child_runs": "true", "child_graph": "slow-child.json", "max_parallel": "2"}


def test_verify_wave_parks_the_parent_frees_its_slot_and_children_run_side_by_side(stores, tmp_path):
    _dag(stores)
    # Three slots: the parent and a wave of two children at once; parked, the parent holds none.
    d = dispatcher(stores, tmp_path, max_concurrent=3, delay=0.4)
    d.start({"graph": "task-dag-execute.json", "run_id": "dag-p", "dry_run": False, "inputs": DAG})
    d.join(60)
    run = run_of(d, "dag-p")
    assert run.status == "DELIVERED" and run.receipt["outcome"] == "task_dag_completed"
    with contextlib.closing(d.store_factory()) as store:
        steps = store.steps("dag-p")
        events = store.events("dag-p")
        children = store.child_runs("dag-p")
        assert {store.get_run(c["run_id"]).parent_run_id for c in children} == {"dag-p"}
    waves = [s.output["started"] for s in steps if s.node_id == "dispatch_wave" and s.output.get("started")]
    assert [sorted(x["task_id"] for x in w) for w in waves] == [["design"], ["api", "ui"]]  # two at once
    assert all(not s.output.get("refused") for s in steps if s.node_id == "dispatch_wave")  # no 429 starvation
    woken = [e for e in events if e["kind"] == "resumed" and e["body"].get("from_status") == "WAITING_CHILDREN"]
    assert len(woken) >= 2  # parked once per wave, woken by its children: never asked a person
    assert not any(s.node_id == "await_wave" for s in steps)
    assert {c["status"] for c in children} == {"DELIVERED"} and len(children) == 3
    assert all(t["status"] == "done" for k, t in board(stores).items() if k != "epic")


def test_a_parked_run_holds_no_slot_and_is_resumable_only_by_its_dispatcher(stores, tmp_path):
    with contextlib.closing(stores["runs"]()) as store:
        store.create_run("parked", "g/v1", "a" * 64, {})
        store.set_run_status("parked", "WAITING_CHILDREN", "verify_wave")
        assert store.parked_runs() == ["parked"]
        assert [r["run_id"] for r in store.open_runs()] == ["parked"]  # open: its changed files still count
    d = dispatcher(stores, tmp_path, max_concurrent=1)
    assert d.pressure_status()["enabled"] is False
    # One slot, the parked run in the store: a new run still starts, so the parked one holds none.
    d.start({"graph": "slow-child.json", "run_id": "other", "dry_run": False})
    d.join(30)
    assert run_of(d, "other").status == "DELIVERED"


def test_a_child_paused_on_a_question_blocks_its_task_with_the_question_and_never_deadlocks(stores, tmp_path):
    with contextlib.closing(stores["work"]()) as b:
        b.create_task({"id": "epic", "title": "Ask", "status": "in_progress"})
        b.create_task({"id": "only", "title": "Do it", "parent_task_id": "epic"})
    d = dispatcher(stores, tmp_path, max_concurrent=2)
    inputs = {**DAG, "child_graph": "ask-child.json"}
    d.start({"graph": "task-dag-execute.json", "run_id": "dag-ask", "dry_run": False, "inputs": inputs})
    d.join(30)
    parent = run_of(d, "dag-ask")
    child = child_run_id("dag-ask", "only")
    assert parent.status == "PAUSED_ASK" and parent.final_node == "await_wave"  # a person, not a held slot
    assert run_of(d, child).status == "PAUSED_ASK"
    with contextlib.closing(stores["work"]()) as b:
        task = b.get_task("only")
        comments = [e["body"] for e in b.task_detail("only")["events"] if e["kind"] == "comment"]
    assert task["status"] == "blocked" and any("Is the child's work right?" in c for c in comments)
    verify = [s for s in d.store_factory().steps("dag-ask") if s.node_id == "verify_wave"][-1]
    assert verify.output["awaiting_answer"][0]["run_id"] == child
    # The child is answered and delivers; the parent, answered, settles the blocked task to done and closes.
    with contextlib.closing(d.store_factory()) as store:
        store.answer_ask(child, "YES")
    d.resume(child, {})
    d.join(30)
    with contextlib.closing(d.store_factory()) as store:
        store.answer_ask("dag-ask", "YES")
    d.resume("dag-ask", {})
    d.join(30)
    assert run_of(d, "dag-ask").status == "DELIVERED" and board(stores)["only"]["status"] == "done"


def test_serve_runs_eight_at_once_by_default_and_the_flag_or_environment_override_it():
    assert MAX_CONCURRENT_DEFAULT == 8 and serve_concurrency(None, {}) == 8
    assert serve_concurrency(None, {CONCURRENCY_ENV: "12"}) == 12 and serve_concurrency(3, {CONCURRENCY_ENV: "12"}) == 3
    for bad in ("0", "65", "eight"):
        with pytest.raises(ValueError):
            serve_concurrency(None, {CONCURRENCY_ENV: bad})
    with pytest.raises(ValueError):
        serve_concurrency(0, {})


def test_a_child_run_names_its_parent_its_assignee_and_the_capabilities_it_needs(stores, tmp_path):
    db = str(tmp_path / "bench.sqlite")
    _seed_agents(db, ["builder", "pythonista", "designer"], skills={"pythonista": ["python", "sql"],
                                                                    "designer": ["ux"]})
    with SqliteWorkbenchStore(db) as store:
        store.upsert_agent({"agent_id": "designer", "status": "paused"}, mode="update")  # not active: never chosen
    _dag(stores, labels={"design": ["cap:ux"], "api": ["cap:python", "role:builder"], "ui": ["cap:rust"]})
    with contextlib.closing(stores["work"]()) as b:
        task = b.get_task("ui")
        b.update_task("ui", {"expected_version": task["version"], "assignee_agent_id": "builder"})
    d = dispatcher(stores, tmp_path, workbench=lambda: SqliteWorkbenchStore(db))
    d.start({"graph": "task-dag-execute.json", "run_id": "dag-cap", "dry_run": False, "inputs": DAG})
    d.join(60)
    with contextlib.closing(d.store_factory()) as store:
        child = {t: store.get_run(child_run_id("dag-cap", t)) for t in ("design", "api", "ui")}
    assert {c.parent_run_id for c in child.values()} == {"dag-cap"}
    assert child["api"].inputs["assignee_agent_id"] == "pythonista"
    assert child["api"].inputs["agent_selection"] == "capabilities"
    assert child["api"].inputs["required_capabilities"] == "python"
    assert child["ui"].inputs["assignee_agent_id"] == "builder" and child["ui"].inputs["agent_selection"] == "assignee"
    assert "assignee_agent_id" not in child["design"].inputs  # the only ux agent is paused
    assert child["design"].inputs["agent_selection"] == "none_matched"


def test_a_live_worker_runs_as_its_assignee_but_never_as_a_judge_of_its_own_work(tmp_path):
    db = str(tmp_path / "bench.sqlite")
    _seed_agents(db, ["builder", "reviewer", "pythonista"])
    executor = WorkbenchNodeExecutor(lambda: SqliteWorkbenchStore(db), PolicyGate(SqliteUsageLedger(db)),
                                     ReplyArtifact(), lambda call: ProviderAnswer(200, json.dumps(
                                         {"choices": [{"message": {"content": "done"}}]}).encode()),
                                     judge_agents=frozenset({"reviewer"}))

    def step(assignee):
        return executor.execute(NodeRequest(run_id="r", node_id="build", kind="worker", round_num=1, agent="builder",
                                            inputs={"assignee_agent_id": assignee}))

    ran = step("pythonista")
    assert ran.output["agent"] == "pythonista" and ran.output["assignee"] == {"assignee": "pythonista", "used": True}
    refused = step("reviewer")
    assert refused.output["agent"] == "builder" and refused.output["assignee"]["used"] is False
    assert "no self-review" in refused.output["assignee"]["why"]


# --- RT-REPO-GATE ----------------------------------------------------------------------------------------------------


def _repo(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    env = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "t",
           "GIT_COMMITTER_EMAIL": "t@example.invalid", "PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin"}
    for args in (["init", "-q"], ["commit", "-q", "--allow-empty", "-m", "first"]):
        subprocess.run(["git", *args], cwd=root, check=True, capture_output=True, env=env)
    (root / "ok.txt").write_text("ok\n", encoding="utf-8")
    subprocess.run(["git", "add", "ok.txt"], cwd=root, check=True, capture_output=True, env=env)
    subprocess.run(["git", "commit", "-q", "-m", "second"], cwd=root, check=True, capture_output=True, env=env)
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=root, check=True, capture_output=True).stdout.decode().strip()
    return str(root), head


def _gate_request(check="repo_gate", **inputs):
    return NodeRequest(run_id="r-gate", node_id="gate", kind="script", round_num=1, check=check, inputs=inputs)


def test_the_repo_gate_runs_its_allowlisted_checks_in_a_worktree_and_gives_a_real_verdict(tmp_path):
    root, head = _repo(tmp_path)
    gate = PolicyGate(SqliteUsageLedger())
    passing = RepoGate(root, {"repo_gate": [["git", "ls-files", "--error-unmatch", "ok.txt"],
                                            ["python3", "-c", "print('checked')"]]})
    result = passing.run(_gate_request(head_sha=head), gate)
    receipt = result.output["repo_gate"]
    assert result.verdict == "PASS" and receipt["revision"] == head and receipt["worktree"] is True
    assert [c["exit_code"] for c in receipt["commands"]] == [0, 0] and "checked" in receipt["commands"][1]["stdout_tail"]
    body = {k: v for k, v in receipt.items() if k != "receipt_sha256"}
    assert receipt["receipt_sha256"] == sha256_hex(body)
    failing = RepoGate(root, {"repo_gate": [["python3", "-c", "import sys; sys.exit(3)"], ["true"]]})
    result = failing.run(_gate_request(), gate)
    assert result.verdict == "FAIL" and len(result.output["repo_gate"]["commands"]) == 1  # the later one never ran
    slow = RepoGate(root, {"repo_gate": [["python3", "-c", "import time; time.sleep(5)"]]}, timeout_seconds=1)
    assert slow.run(_gate_request(), gate).verdict == "BLOCKED"  # a timeout is never a pass
    assert passing.run(_gate_request(check="other"), gate).verdict == "BLOCKED"  # the gate refuses an unbound check
    assert passing.run(_gate_request(head_sha="; rm -rf /"), gate).verdict == "BLOCKED"
    listed = subprocess.run(["git", "worktree", "list"], cwd=root, capture_output=True).stdout.decode()
    assert listed.count("\n") == 1  # every worktree it made was removed


@pytest.mark.parametrize("checks, why", [
    ({"repo_gate": [["bash", "-c", "echo hi"]]}, "bare name"),
    ({"repo_gate": [["/bin/ls"]]}, "bare name"),
    ({"repo_gate": [["git", "push"]]}, "git runs only"),
    ({"repo_gate": ["python3 -m pytest"]}, "plain arguments"),
    ({"repo_gate": [["python3", "a\nb"]]}, "plain arguments"),
    ({"Bad Name": [["true"]]}, "lower-case"),
    ({}, "1 to"),
])
def test_the_repo_gate_refuses_a_configuration_that_is_not_sound(tmp_path, checks, why):
    root, _ = _repo(tmp_path)
    with pytest.raises(RepoGateError, match=why):
        RepoGate(root, checks)
    with pytest.raises(RepoGateError, match="git checkout"):
        RepoGate(str(tmp_path), {"repo_gate": [["true"]]})
    config = tmp_path / "gate.json"
    config.write_text(json.dumps({"root": root, "checks": checks, "shell": True}), encoding="utf-8")
    with pytest.raises(RepoGateError):
        RepoGate.from_file(str(config))


class _ReviewProvider:
    """A builder's prose, and every judge's PASS naming the sha256 it was given."""

    def __call__(self, call):
        payload = json.loads(call.body)
        brief = json.loads(payload["messages"][-1]["content"])
        if "reviewed_diff_sha256" in brief:
            reply = json.dumps({"verdict": "PASS", "judge": brief["criteria"], "findings": [],
                                "reviewed_diff_sha256": brief["reviewed_diff_sha256"], "feedback_for_builder": ""})
        else:
            reply = "Changed the route."
        return ProviderAnswer(200, json.dumps({"choices": [{"message": {"content": reply}}]}).encode())


def test_live_pr_review_reaches_a_repo_verdict_instead_of_escalating(stores, tmp_path):
    root, head = _repo(tmp_path)
    db = str(tmp_path / "bench.sqlite")
    _seed_agents(db, ["builder", "reviewer"])
    gate = PolicyGate(SqliteUsageLedger(db))
    repo_gate = RepoGate(root, {"repo_gate": [["git", "ls-files", "--error-unmatch", "ok.txt"]]})
    wl = WorkbenchLive(lambda: SqliteWorkbenchStore(db), stores["runs"], gate, _ReviewProvider(), repo_gate=repo_gate)
    d = Dispatcher(stores["runs"], graphs_dir(tmp_path), 4, live=wl, quiet=True)
    d.start({"graph": "pr-review-loop.json", "run_id": "pr-live", "dry_run": False, "inputs": {"head_sha": head}})
    d.join(60)
    run = run_of(d, "pr-live")
    assert run.status == "DELIVERED" and run.final_node == "deliver_pr"  # no escalation to a person
    with contextlib.closing(d.store_factory()) as store:
        gate_step = next(s for s in store.steps("pr-live") if s.node_id == "gate")
        effects = store.effects("pr-live")
    assert gate_step.verdict == "PASS" and gate_step.output["repo_gate"]["revision"] == head
    assert [e["effect_kind"] for e in effects] == ["repo_gate"] and effects[0]["status"] == "recorded"
    assert effects[0]["payload"]["receipt_sha256"] == gate_step.output["repo_gate"]["receipt_sha256"]


# --- RT-PASSK and RT-INGEST-FACTS --------------------------------------------------------------------------------------


def test_pass_hat_k_is_the_consistency_estimator_and_assisted_runs_never_count_as_passes():
    assert pass_hat_k(10, 10, 10) == 1.0 and pass_hat_k(10, 9, 10) == 0.0 and pass_at_k(10, 1, 10) == 1.0
    assert pass_hat_k(4, 2, 2) == pytest.approx(1 / 6)
    metrics = eval_metrics([("g", "DELIVERED", False), ("g", "DELIVERED", True), ("g", "FAILED", False)], 1)
    assert metrics == [{"graph_id": "g", "n": 3, "c": 1, "assisted": 1, "pass_at_1": 0.3333, "pass_at_k": 0.3333,
                        "pass_hat_k": 0.3333}]


SUITE = json.dumps([{"graph": "research-synthesize-loop.json", "inputs": {"topic": "graphs"}, "id": "synth"},
                    {"graph": "ask-child.json", "id": "asks"}])


def test_eval_passk_runs_k_real_trials_per_task_grouped_by_inputs_sha256(stores, tmp_path):
    d = dispatcher(stores, tmp_path, facts=True, delay=0.3)  # live trials, slow enough that the eval run parks
    inputs = {"suite": SUITE, "k": "2", "trials": "3", "trials_dry_run": "false"}
    d.start({"graph": "scheduled-eval-loop.json", "run_id": "eval-live", "dry_run": False, "inputs": inputs})
    d.join(60)
    run = run_of(d, "eval-live")
    with contextlib.closing(d.store_factory()) as store:
        out = next(s.output for s in store.steps("eval-live") if s.output.get("check") == "eval_passk")
        events = store.events("eval-live")
        trials = store.child_runs("eval-live")
        receipts = {c["run_id"]: store.get_run(c["run_id"]).receipt for c in trials}
    assert any(e["kind"] == "resumed" and e["body"].get("from_status") == "WAITING_CHILDREN" for e in events)
    assert out["mode"] == "trials" and out["k"] == 2 and out["trials"] == 3 and out["trials_dry_run"] is False
    assert len(trials) == 6
    synth, asks = out["graphs"]
    digest = sha256_hex({"topic": "graphs"})
    assert synth["inputs_sha256"] == digest and {receipts[t]["inputs_sha256"] for t in synth["trial_run_ids"]} == {digest}
    assert (synth["n"], synth["c"], synth["assisted"]) == (3, 3, 0)
    assert (synth["pass_at_1"], synth["pass_at_k"], synth["pass_hat_k"], synth["p_hat_pow_k"]) == (1.0, 1.0, 1.0, 1.0)
    assert (asks["n"], asks["c"], asks["awaiting_answer"]) == (3, 0, 3) and asks["pass_hat_k"] == 0.0
    assert synth["trial_run_ids"] == [trial_run_id("eval-live", 0, t) for t in range(3)]
    # The judge passed, so the result is ingested: one measured fact per task, evidence the run itself.
    assert run.status == "DELIVERED" and run.receipt["delivery"]["applied"] is True
    with contextlib.closing(stores["facts"]()) as facts:
        rows = [f for f in facts.list_facts(predicate="verdict")["facts"]
                if f["source_run_id"] == "eval-live" and "/" in f["subject"]]  # not the receipt's own facts
    assert {f["subject"] for f in rows} == {"loop-run:eval-live/synth", "loop-run:eval-live/asks"}
    assert all(f["trust_grade"] == "measured_live" and f["evidence_ref"] == "run:eval-live" for f in rows)
    assert any("pass^k 1.0" in f["object"] for f in rows)


def test_a_trial_a_person_answered_is_assisted_and_k_is_bounded(stores, tmp_path):
    d = dispatcher(stores, tmp_path)
    suite = json.dumps([{"graph": "ask-child.json", "id": "asks"}])
    d.start({"graph": "scheduled-eval-loop.json", "run_id": "eval-a", "dry_run": False,
             "inputs": {"suite": suite, "k": "1", "trials": "1"}})
    d.join(30)
    trial = trial_run_id("eval-a", 0, 0)
    with contextlib.closing(d.store_factory()) as store:
        store.answer_ask(trial, "YES")
    d.resume(trial, {})
    d.join(30)
    executor = OpsExecutor(StubExecutor(), OpsContext(store_factory=d.store_factory, dispatcher=d), dry_run=False)
    with contextlib.closing(d.store_factory()) as store:
        store.create_run("eval-b", "scheduled-eval-loop/v1", "c" * 64, {}, dry_run=False)
    # A new eval over the same trials: an eval run's own trials are its children, so eval-b re-reads eval-a's.
    result = executor.execute(NodeRequest(run_id="eval-a", node_id="run_suite", kind="script", round_num=2,
                                          check="eval_passk", inputs={"suite": suite, "k": "1", "trials": "1"}))
    group = result.output["graphs"][0]
    assert (group["n"], group["c"], group["assisted"]) == (1, 0, 1)  # delivered, but only with a person's answer
    big = executor.execute(NodeRequest(run_id="eval-b", node_id="run_suite", kind="script", round_num=1,
                                       check="eval_passk", inputs={"suite": "[]", "k": "50"}))
    assert big.verdict == "FAIL" and "suite" in big.output["error"]
    over = executor.execute(NodeRequest(run_id="eval-b", node_id="run_suite", kind="script", round_num=1,
                                        check="eval_passk", inputs={"suite": suite, "k": "5", "trials": "2"}))
    assert over.verdict == "FAIL" and "at most the trials" in over.output["error"]


def test_ingest_facts_is_atomic_deduplicated_and_dry_runs_assert_nothing(stores, tmp_path):
    with contextlib.closing(stores["runs"]()) as store:
        store.create_run("ingest-1", "g/v1", "a" * 64, {}, dry_run=False)
    good = json.dumps([{"subject": "svc:loop-engine", "predicate": "status", "object": "ready"},
                       {"subject": "svc:loop-engine", "predicate": "uses", "object": "db:loop"}])
    context = OpsContext(store_factory=stores["runs"], facts_factory=stores["facts"])
    request = NodeRequest(run_id="ingest-1", node_id="ingest", kind="deliver", round_num=1, inputs={"facts": good})
    done = OpsExecutor(StubExecutor(), context, dry_run=False).deliver(request, "ingest_facts")
    assert done["applied"] is True and len(done["asserted"]) == 2 and done["duplicates"] == []
    again = OpsExecutor(StubExecutor(), context, dry_run=False).deliver(request, "ingest_facts")
    assert again["asserted"] == [] and sorted(again["duplicates"]) == sorted(done["asserted"])
    assert ingest_fact_id("svc:loop-engine", "status", "ready") in done["asserted"]
    with contextlib.closing(stores["runs"]()) as store:
        assert {e["effect_kind"] for e in store.effects("ingest-1")} == {"fact_asserted"}
    bad = json.dumps([{"subject": "svc:x", "predicate": "status", "object": "fine"},
                      {"subject": "nokind", "predicate": "status", "object": "x"}])
    request = NodeRequest(run_id="ingest-1", node_id="ingest", kind="deliver", round_num=1, inputs={"facts": bad})
    with pytest.raises(DeliveryFailed):
        OpsExecutor(StubExecutor(), context, dry_run=False).deliver(request, "ingest_facts")
    with contextlib.closing(stores["facts"]()) as facts:
        assert facts.list_facts(subject="svc:x")["facts"] == []  # all or none
    dry = OpsExecutor(StubExecutor(), context, dry_run=True).deliver(request, "ingest_facts")
    assert dry["applied"] is False and len(dry["would_assert"]) == 2


# --- RT-WORKER-TOOLS -------------------------------------------------------------------------------------------------


class _ToolProvider:
    """Round 1: two tool calls (one granted, one made up); round 2: the final text."""

    def __init__(self):
        self.payloads = []

    def __call__(self, call):
        payload = json.loads(call.body)
        self.payloads.append(payload)
        if len(self.payloads) == 1:
            message = {"content": None, "tool_calls": [
                {"id": "c1", "type": "function", "function": {"name": "gh__repo_info",
                                                              "arguments": json.dumps({"owner": "o", "repo": "r"})}},
                {"id": "c2", "type": "function", "function": {"name": "gh__comment_issue", "arguments": "{}"}}]}
        else:
            message = {"content": "The repository is r."}
        return ProviderAnswer(200, json.dumps({"choices": [{"message": message}],
                                               "usage": {"prompt_tokens": 5, "completion_tokens": 5}}).encode())


class _Connectors:
    def __init__(self):
        self.calls = []

    def execute(self, store, connector_id, body, actor=None):
        self.calls.append((connector_id, body, actor))
        return {"connector_id": connector_id, "kind": "git_forge", "action": body["action"], "status": "ok",
                "http_status": 200, "latency_ms": 3, "reason": None, "data": {"name": "r"}, "truncated": False}


def _tool_bench(db, tools):
    _seed_agents(db, ["builder"])
    with SqliteWorkbenchStore(db) as store:
        store.create_connector({"id": "gh", "name": "GitHub", "kind": "git_forge",
                                "endpoint_url": "https://api.github.com"})
        store.upsert_agent({"agent_id": "builder", "connector_ids": ["gh"], "tools": tools}, mode="update")


def test_only_granted_reads_of_bound_connectors_become_structured_tools(tmp_path):
    db = str(tmp_path / "bench.sqlite")
    _tool_bench(db, ["gh.repo_info", "gh.comment_issue", "other.read_file"])
    with SqliteWorkbenchStore(db) as store:
        agent = store.get_agent("builder")
        connectors = [store.get_connector("gh")]
    tools = granted_tools(agent, connectors)
    assert list(tools) == ["gh__repo_info"]  # a write is never offered; an unbound connector's grant is nothing
    openai = tool_definitions("openai_compatible", tools)
    assert openai[0]["function"]["name"] == "gh__repo_info"
    assert set(openai[0]["function"]["parameters"]["properties"]) == {"owner", "repo"}
    assert tool_definitions("anthropic", tools)[0]["input_schema"]["additionalProperties"] is False
    reply = parse_tool_reply("anthropic", json.dumps({"content": [
        {"type": "text", "text": "looking"}, {"type": "tool_use", "id": "t1", "name": "gh__repo_info",
                                              "input": {"owner": "o", "repo": "r"}}]}).encode())
    assert reply.text == "looking" and reply.calls[0].arguments == {"owner": "o", "repo": "r"}


def test_a_live_worker_s_tool_calls_run_through_the_gate_fail_closed_and_are_audited(stores, tmp_path):
    db = str(tmp_path / "bench.sqlite")
    _tool_bench(db, ["gh.repo_info"])
    with contextlib.closing(stores["runs"]()) as store:
        store.create_run("tools-1", "g/v1", "a" * 64, {}, dry_run=False)
    provider, connectors = _ToolProvider(), _Connectors()
    executor = WorkbenchNodeExecutor(lambda: SqliteWorkbenchStore(db), PolicyGate(SqliteUsageLedger(db)),
                                     ReplyArtifact(), provider, connectors=connectors, store_factory=stores["runs"])
    result = executor.execute(NodeRequest(run_id="tools-1", node_id="build", kind="worker", round_num=1,
                                          agent="builder"))
    assert result.status == "ok" and result.output["summary"] == "The repository is r."
    assert provider.payloads[0]["tools"][0]["function"]["name"] == "gh__repo_info"
    assert connectors.calls == [("gh", {"action": "repo_info", "params": {"owner": "o", "repo": "r"}}, "agent:builder")]
    audit = result.output["tool_calls"]
    assert [(a["tool"], a["status"]) for a in audit] == [("gh__repo_info", "ok"), ("gh__comment_issue", "refused")]
    assert audit[1]["reason"] == "tool_not_allowed"  # made up, so never run
    second = provider.payloads[1]["messages"]
    assert [m["role"] for m in second[-3:]] == ["assistant", "tool", "tool"]
    assert "refused" in second[-1]["content"] and result.tokens_in == 10
    with contextlib.closing(stores["runs"]()) as store:
        effects = store.effects("tools-1")
    assert [(e["effect_kind"], e["target_ref"], e["status"]) for e in effects] == [
        ("connector_call", "connector:gh", "recorded")]


# --- RT-EFFECT-LEDGER ------------------------------------------------------------------------------------------------


def test_the_effect_ledger_is_append_only_idempotent_and_compensated_once(stores):
    with contextlib.closing(stores["runs"]()) as store:
        store.create_run("fx-run", "g/v1", "a" * 64, {})
        first = store.record_effect("fx-run", "child_run", "run:kid", {"graph": "x.json"}, step_id="dispatch:r1")
        again = store.record_effect("fx-run", "child_run", "run:kid", {"graph": "changed"})
        assert again == first and len(store.effects("fx-run")) == 1  # a resumed step records nothing twice
        assert first["status"] == "applied" and first["compensated_by"] is None and first["created_at"]
        assert store.compensate_effect(first["effect_id"], "saga-1") is True
        assert store.compensate_effect(first["effect_id"], "saga-2") is False  # once
        assert store.get_effect(first["effect_id"])["compensated_by"] == "saga-1"
        receipt = store.record_effect("fx-run", "rollback", "run:fx-run", {"receipt_sha256": "e" * 64},
                                      status="recorded")
        assert store.compensate_effect(receipt["effect_id"], "saga-3") is False  # a receipt never changes
        for bad in ({"effect_kind": "nope"}, {"status": "compensated"}, {"target_ref": ""}):
            args = {"effect_kind": "child_run", "target_ref": "run:k2", "status": "applied", **bad}
            with pytest.raises(CheckpointError):
                store.record_effect("fx-run", args["effect_kind"], args["target_ref"], {}, status=args["status"])


def test_the_effect_ledger_s_triggers_refuse_a_delete_or_a_rewrite_on_sqlite(tmp_path):
    store = CheckpointStore(str(tmp_path / "fx.sqlite"))
    store.create_run("r", "g/v1", "a" * 64, {})
    row = store.record_effect("r", "task_created", "task:t1", {})
    for sql in ("DELETE FROM effect_ledger", "UPDATE effect_ledger SET target_ref = 'task:t2'",
                "UPDATE effect_ledger SET status = 'irreversible'"):
        with pytest.raises(Exception, match="effect"):
            store._db.execute(sql)
    assert store.get_effect(row["effect_id"])["target_ref"] == "task:t1"


def test_the_schema_grants_the_effect_ledger_to_both_platform_roles_and_applies_three_times(pg_server):
    import psycopg

    name = pg_server.fresh_db()
    try:
        dsn = pg_server.dsn(name)
        with psycopg.connect(dsn, autocommit=True) as db:
            for role in ("facts_reader", "facts_loader"):
                if not db.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (role,)).fetchone():
                    db.execute(f"CREATE ROLE {role}")
            schema = (GRAPHS[0].parents[1] / "sql" / "loop_schema.sql").read_text(encoding="utf-8")
            for _ in range(3):  # additive and idempotent
                db.execute(schema)
            rights = {(r, p): db.execute("SELECT has_table_privilege(%s, 'loop.effect_ledger', %s)", (r, p)).fetchone()[0]
                      for r in ("facts_reader", "facts_loader") for p in ("SELECT", "INSERT", "UPDATE", "DELETE")}
            assert rights == {("facts_reader", "SELECT"): True, ("facts_reader", "INSERT"): False,
                              ("facts_reader", "UPDATE"): False, ("facts_reader", "DELETE"): False,
                              ("facts_loader", "SELECT"): True, ("facts_loader", "INSERT"): True,
                              ("facts_loader", "UPDATE"): True, ("facts_loader", "DELETE"): False}
            assert not db.execute("SELECT has_table_privilege('facts_reader', 'loop.steer_inbox', 'SELECT')").fetchone()[0]
            db.execute("INSERT INTO loop.runs (run_id, graph_id, graph_sha256, inputs, status, created_at, updated_at,"
                       " parent_run_id) VALUES ('kid', 'g/v1', %s, '{}', 'WAITING_CHILDREN', now(), now(), 'dad')",
                       ("a" * 64,))
            db.execute("INSERT INTO loop.effect_ledger VALUES ('fx-' || repeat('a', 24), 'kid', NULL, 'child_run',"
                       " 'run:x', '{}', 'applied', NULL, now())")
            for sql in ("DELETE FROM loop.effect_ledger", "UPDATE loop.effect_ledger SET target_ref = 'run:y'",
                        "UPDATE loop.effect_ledger SET status = 'compensated'"):
                with pytest.raises(psycopg.Error):
                    db.execute(sql)
            db.execute("UPDATE loop.effect_ledger SET status = 'compensated', compensated_by = 'saga-1'")
            with pytest.raises(psycopg.Error):
                db.execute("UPDATE loop.effect_ledger SET status = 'applied', compensated_by = NULL")
    finally:
        pg_server.drop_db(name)


def _http(port, method, path, body=None):
    con = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    data = None if body is None else json.dumps(body).encode()
    con.request(method, path, body=data, headers={"Content-Type": "application/json"} if data else {})
    res = con.getresponse()
    out = res.status, json.loads(res.read() or b"{}")
    con.close()
    return out


@contextlib.contextmanager
def _served(stores, d):
    server = make_server(stores["runs"], port=0, quiet=True, dispatcher=d, work_factory=stores["work"])
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield server.server_address[1]
    finally:
        server.shutdown()
        server.server_close()


def test_get_effects_answers_a_run_s_ledger_and_its_children(stores, tmp_path):
    _dag(stores)
    d = dispatcher(stores, tmp_path)
    d.start({"graph": "task-dag-execute.json", "run_id": "dag-fx", "dry_run": False, "inputs": DAG})
    d.join(60)
    with _served(stores, d) as port:
        status, body = _http(port, "GET", "/runs/dag-fx/effects?limit=50")
        assert status == 200 and body["count"] == 3 and body["parent_run_id"] is None
        assert {e["effect_kind"] for e in body["effects"]} == {"child_run"}
        assert sorted(c["run_id"] for c in body["child_runs"]) == sorted(
            child_run_id("dag-fx", t) for t in ("design", "api", "ui"))
        assert _http(port, "GET", "/runs/nope/effects")[0] == 404
        assert _http(port, "GET", "/runs/dag-fx/effects?limit=0")[0] == 400
        assert _http(port, "GET", f"/runs/{child_run_id('dag-fx', 'api')}")[1]["run"]["parent_run_id"] == "dag-fx"


# --- RT-SAGA ---------------------------------------------------------------------------------------------------------


def test_a_saga_rolls_a_failed_run_back_through_its_ledger_and_records_an_immutable_receipt(stores, tmp_path):
    d = dispatcher(stores, tmp_path)
    # The failed run: it started a child that now waits on a question, and created two tasks, one of them done.
    d.start({"graph": "ask-child.json", "run_id": "kid-paused", "dry_run": False})
    d.join(30)
    with contextlib.closing(stores["work"]()) as b:
        b.create_task({"id": "made-1", "title": "Made by the failed run"})
        made = b.create_task({"id": "made-2", "title": "Done already"})["task"]
        b.update_task("made-2", {"expected_version": made["version"], "status": "done"})
    with contextlib.closing(stores["runs"]()) as store:
        store.create_run("bad", "plan-decompose-loop/v1", "a" * 64, {}, dry_run=False)
        for kind, target in (("child_run", "run:kid-paused"), ("task_created", "task:made-1"),
                             ("task_created", "task:made-2"), ("fact_asserted", "fact:rf-" + "1" * 32)):
            store.record_effect("bad", kind, target, {})
        store.set_run_status("bad", "FAILED")
    d.start({"graph": "saga-compensate.json", "run_id": "saga-1", "dry_run": False, "inputs": {"failed_run_id": "bad"}})
    d.join(30)
    plan = next(s.output for s in d.store_factory().steps("saga-1") if s.output.get("check") == "saga_plan")
    assert {(e["target_ref"], e["action"]) for e in plan["ledger_plan"]} == {
        ("run:kid-paused", "cancel_run"), ("task:made-1", "cancel_task"), ("task:made-2", "kept"),
        ("fact:rf-" + "1" * 32, "kept")}
    assert run_of(d, "saga-1").status == "PAUSED_ASK"  # a person approves the plan's sha256 first
    with contextlib.closing(d.store_factory()) as store:
        store.answer_ask("saga-1", "YES")
    d.resume("saga-1", {})
    d.join(30)
    saga = run_of(d, "saga-1")
    assert saga.status == "DELIVERED" and saga.final_node == "compensated"
    kid = run_of(d, "kid-paused")
    assert kid.status == "ABORTED" and kid.receipt["outcome"] == "cancelled"
    tasks = board(stores)
    assert tasks["made-1"]["status"] == "cancelled" and tasks["made-2"]["status"] == "done"
    with contextlib.closing(d.store_factory()) as store:
        effects = {e["target_ref"]: e for e in store.effects("bad")}
        receipts = [e for e in store.effects("saga-1") if e["effect_kind"] == "rollback"]
    assert len(receipts) == 1 and receipts[0]["status"] == "recorded"
    receipt = receipts[0]
    assert effects["run:kid-paused"]["compensated_by"] == receipt["effect_id"]
    assert effects["task:made-1"]["status"] == "compensated" and effects["task:made-2"]["status"] == "applied"
    body = {k: v for k, v in receipt["payload"].items() if k != "receipt_sha256"}
    assert receipt["payload"]["receipt_sha256"] == sha256_hex(body)
    assert receipt["payload"]["runs_cancelled"] == [{"run_id": "kid-paused", "outcome": "cancelled"}]


def test_cancel_stops_a_running_child_before_its_next_node(stores, tmp_path):
    d = dispatcher(stores, tmp_path, delay=0.5)
    d.start({"graph": "slow-child.json", "run_id": "kid-running", "dry_run": False})
    assert d.cancel_run("kid-running", "rolled back") == "cancelling"
    d.join(30)
    run = run_of(d, "kid-running")
    assert run.status == "ABORTED" and run.receipt["cancelled"] == "rolled back"
    assert d.cancel_run("kid-running", "again") == "already_ended" and d.cancel_run("missing", "x") == "missing"


# --- RT-FORK ---------------------------------------------------------------------------------------------------------


def test_a_run_forks_from_step_n_into_a_new_run_and_the_source_never_changes(stores, tmp_path):
    d = dispatcher(stores, tmp_path)
    d.start({"graph": "research-synthesize-loop.json", "run_id": "src", "inputs": {"topic": "forks"}})
    d.join(30)
    with contextlib.closing(d.store_factory()) as store:
        source_steps = store.steps("src")
        source = store.get_run("src")
    assert source.status == "DELIVERED" and len(source_steps) > 3
    forked = d.fork("src", {"step": 1, "run_id": "src-fork"})
    assert forked == {"run_id": "src-fork", "graph_id": source.graph_id, "forked_from_run_id": "src",
                      "forked_from_step": 1, "copied_steps": 2, "dry_run": True, "status": "RUNNING", "started": True}
    d.join(30)
    with contextlib.closing(d.store_factory()) as store:
        fork = store.get_run("src-fork")
        fork_steps = store.steps("src-fork")
        assert store.steps("src") == source_steps and store.get_run("src") == source
    assert fork.status == "DELIVERED" and fork.graph_sha256 == source.graph_sha256
    assert fork.inputs == {"topic": "forks", "forked_from_run_id": "src", "forked_from_step": "1"}
    assert [s.receipt_sha256 for s in fork_steps[:2]] == [s.receipt_sha256 for s in source_steps[:2]]
    assert [s.node_id for s in fork_steps] == [s.node_id for s in source_steps]
    with pytest.raises(DispatchRefused) as caught:
        d.fork("src", {"step": 99})
    assert caught.value.status == 409 and caught.value.extra["reason"] == "step_not_settled"
    for body, status in (({}, 400), ({"step": -1}, 400), ({"step": 0, "start": "yes"}, 400),
                         ({"step": 0, "run_id": "src-fork"}, 409)):
        with pytest.raises(DispatchRefused) as caught:
            d.fork("src", body)
        assert caught.value.status == status
    with pytest.raises(DispatchRefused) as caught:
        d.fork("nope", {"step": 0})
    assert caught.value.status == 404
    held = d.fork("src", {"step": 0, "run_id": "src-held", "start": False})
    assert held["started"] is False and run_of(d, "src-held").status == "FAILED"
    assert run_of(d, "src-held").receipt["forked_from_step"] == 0


def test_post_fork_over_http(stores, tmp_path):
    d = dispatcher(stores, tmp_path)
    d.start({"graph": "research-synthesize-loop.json", "run_id": "src-h"})
    d.join(30)
    with _served(stores, d) as port:
        status, body = _http(port, "POST", "/runs/src-h/fork", {"step": 0})
        assert status == 202 and body["forked_from_run_id"] == "src-h" and body["copied_steps"] == 1
        d.join(30)
        assert _http(port, "GET", f"/runs/{body['run_id']}")[1]["run"]["status"] == "DELIVERED"
        assert _http(port, "POST", "/runs/src-h/fork", {"step": "one"})[0] == 400
        assert _http(port, "GET", "/runs/src-h/fork")[0] == 405
