"""Spec 0048: the last four operational graphs of arXiv:2608.21156v2 run end to end through the dispatcher, each on
SQLite and on PostgreSQL 16 (conftest's `pg_db`): saga-compensate (a reverse-order compensation plan, nothing changed
before a person approves it, in-flight steps reopened and the invariants verified), ontology-evolve (an additive
ontology.json patch drafted from the runtime facts, validated, approved and recorded, the file never written),
graph-evolve (the runs' telemetry classified into a bounded tuning proposal and recorded) and topology-route (models
scored reliability x health x speed, a primary and a fallback for each lane, applied to agents only when asked and
approved). A dry run of each reads the real stores and changes nothing.
"""

import datetime
import hashlib

import pytest

from conftest import SERVICE, starter

from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import Dispatcher
from loop_engine.operational import (OPS_CHECKS, SAGA_MARK, OpsContext, OpsExecutor, classify_graphs,
                                     compensation_plan, graph_metrics, ontology_gaps, ontology_patch, routing_plan,
                                     score_models, tuning_proposal, validate_ontology_patch)
from loop_engine.providers import NodeRequest, NodeResult, StaticArtifact, StubExecutor
from loop_engine.runner import Executors, run_graph
from loop_engine.runtime_facts import SqliteRuntimeFactsStore
from loop_engine.validator import validate_graph
from loop_engine.work_store import SqliteWorkStore
from loop_engine.workbench import SqliteWorkbenchStore

GRAPHS_DIR = SERVICE / "graphs"
NEW_GRAPHS = ("saga-compensate", "ontology-evolve", "graph-evolve", "topology-route")
OPERATIONAL = ("task-dag-execute", "error-recovery", "contradiction-resolve", *NEW_GRAPHS)
SHA = "b" * 64


def live_stub(data, run_id):
    stub = StubExecutor()
    return Executors(stub, stub, stub), StaticArtifact(())


@pytest.fixture(params=["sqlite", "pg"])
def stores(request, tmp_path):
    """The checkpoint store, board, runtime facts and workbench the dispatcher's run threads and the test both open:
    SQLite files, or one PostgreSQL 16 database with schema loop."""
    if request.param == "sqlite":
        paths = {k: str(tmp_path / f"{k}.sqlite") for k in ("runs", "work", "facts", "wb")}
        return {"kind": "sqlite",
                "runs": lambda: CheckpointStore(paths["runs"]),
                "work": lambda: SqliteWorkStore(paths["work"]),
                "facts": lambda: SqliteRuntimeFactsStore(paths["facts"]),
                "wb": lambda: SqliteWorkbenchStore(paths["wb"])}
    from loop_engine.pg_checkpoint import PgCheckpointStore, PgRuntimeFactsStore, PgWorkbenchStore, PgWorkStore

    dsn = request.getfixturevalue("pg_db")
    return {"kind": "pg",
            "runs": lambda: PgCheckpointStore(dsn),
            "work": lambda: PgWorkStore(dsn),
            "facts": lambda: PgRuntimeFactsStore(dsn),
            "wb": lambda: PgWorkbenchStore(dsn)}


def dispatcher(stores, live=True, workbench=True):
    return Dispatcher(stores["runs"], GRAPHS_DIR, 4, live=live_stub if live else None, quiet=True,
                      work_factory=stores["work"], runtime_facts=stores["facts"],
                      workbench_factory=stores["wb"] if workbench else None)


def run_to_stop(d, start=None, resume=None, answer=None):
    if answer is not None:
        with d.store_factory() as store:
            store.answer_ask(resume, answer)
    started = d.start(start) if start is not None else d.resume(resume, {})
    d.join(30)
    with d.store_factory() as store:
        return store.get_run(started["run_id"])


def outputs(d, run_id):
    with d.store_factory() as store:
        return {s.node_id: s.output for s in store.steps(run_id)}


def verdicts(d, run_id):
    with d.store_factory() as store:
        return [(s.node_id, s.verdict) for s in store.steps(run_id)]


# --- the graphs ------------------------------------------------------------------------------------------------------------


def test_the_seven_operational_graphs_are_valid_and_every_script_is_an_operational_check():
    for name in OPERATIONAL:
        data = starter(name)
        assert validate_graph(data) == [], name
        assert {n["kind"] for n in data["nodes"]} <= {"script", "ask", "deliver", "abort"}, name  # no model is called
        assert {n["check"] for n in data["nodes"] if n["kind"] == "script"} <= OPS_CHECKS, name
    for name in ("saga-compensate", "ontology-evolve", "topology-route"):  # each mutation waits for a person
        assert "owner_approval" in {n["id"] for n in starter(name)["nodes"] if n["kind"] == "ask"}
    assert len(list(GRAPHS_DIR.glob("*.json"))) == 19  # spec 0057 adds three delivery loops


def test_without_its_store_each_new_check_is_blocked_never_a_pass():
    executor = OpsExecutor(StubExecutor(), OpsContext(), dry_run=False)
    for check, inputs in (("saga_inspect", {"failed_run_id": "r-1"}), ("ontology_scan", {}),
                          ("evolve_collect", {}), ("topology_collect", {})):
        result = executor.execute(NodeRequest(run_id="r", node_id="n", kind="script", round_num=1, check=check,
                                              inputs=inputs))
        assert result.verdict == "BLOCKED", check
        assert result.output["error"].startswith("no "), check


# --- G-Saga ----------------------------------------------------------------------------------------------------------------


class Crashing:
    """A worker that fails as a provider that cannot be reached does, naming its agent as a live step does."""

    def __init__(self, agent=None):
        self.agent = agent

    def execute(self, request):
        if request.kind == "worker":
            return NodeResult("crash", None, {"error": "the provider could not be reached (timeout)",
                                              **({"agent": self.agent} if self.agent else {})})
        return StubExecutor().execute(request)


def _failed_run(stores, run_id="victim", agent=None):
    with stores["runs"]() as store:
        crash = Crashing(agent)
        receipt = run_graph(starter("research-synthesize-loop"), store, Executors(crash, crash, crash),
                            StaticArtifact(()), run_id=run_id)
    assert receipt["status"] == "FAILED"


def _saga_board(stores, run_id="victim"):
    """A DAG run that failed mid-way: design done, api in progress (claimed), ui in review, docs not started, and the
    parent already up for review."""
    with stores["work"]() as board:
        board.create_task({"id": "epic", "title": "Ship the feature", "status": "review"})
        for task_id, deps in (("design", []), ("api", ["design"]), ("ui", ["design"]), ("docs", ["api", "ui"])):
            board.create_task({"id": task_id, "title": f"Do {task_id}", "parent_task_id": "epic", "depends_on": deps,
                               "assignee_agent_id": "builder"})
        for task_id, status in (("design", "done"), ("ui", "review")):
            task = board.get_task(task_id)
            board.update_task(task_id, {"expected_version": task["version"], "status": status, "run_id": run_id,
                                        "actor": "builder"})
        board.claim("api", {"actor": "builder"})
        task = board.get_task("api")
        board.update_task("api", {"expected_version": task["version"], "run_id": run_id, "actor": "builder"})
        board.create_task({"id": "elsewhere", "title": "Not in the saga"})


def _board_state(stores):
    with stores["work"]() as board:
        return {t["id"]: (t["status"], t["claimed_by"]) for t in board.list_tasks()["tasks"]}


def test_saga_compensate_plans_in_reverse_waits_for_approval_then_reopens_and_verifies(stores):
    _failed_run(stores)
    _saga_board(stores)
    before = _board_state(stores)
    d = dispatcher(stores)
    body = {"graph": "saga-compensate.json", "run_id": "saga-1", "dry_run": False,
            "inputs": {"failed_run_id": "victim", "parent_task_id": "epic"}}
    run = run_to_stop(d, start=body)
    assert (run.status, run.final_node) == ("PAUSED_ASK", "owner_approval")
    plan = outputs(d, "saga-1")["plan_compensation"]
    assert [(s["task_id"], s["action"]) for s in plan["plan"]] == [
        ("epic", "reopen_parent"), ("docs", "not_started"), ("ui", "reopen"), ("api", "reopen"),
        ("design", "irreversible")]  # the parent first, then the waves backwards
    assert plan["counts"]["reopen"] == 2 and len(plan["plan_sha256"]) == 64
    assert _board_state(stores) == before  # nothing changed before a person approved
    run = run_to_stop(d, resume="saga-1", answer="YES")
    assert (run.status, run.final_node) == ("DELIVERED", "compensated")
    out = outputs(d, "saga-1")
    assert out["apply_compensation"]["compensated"] == ["epic", "ui", "api"]
    assert out["verify_invariants"]["broken"] == [] and len(out["verify_invariants"]["invariants"]) == 4
    state = _board_state(stores)
    assert state["api"] == ("ready", None) and state["ui"] == ("ready", None)
    assert state["design"] == ("done", None) and state["epic"][0] == "in_progress"
    assert state["docs"] == before["docs"] and state["elsewhere"] == before["elsewhere"]
    with stores["work"]() as board:
        events = board.task_detail("api")["events"]
        assert events[-1]["kind"] == "comment" and events[-1]["body"].startswith(SAGA_MARK + " run saga-1")
        assert any(e["kind"] == "released" and e["meta"]["forced"] for e in events)
        assert board.task_detail("design")["events"][-1]["body"].startswith(SAGA_MARK)  # flagged, not undone
    with stores["facts"]() as facts:
        status = [f for f in facts.list_facts(subject="loop-run:victim", predicate="status")["facts"] if f["active"]]
        assert [(f["object"], f["source_run_id"], f["actor"]) for f in status] == [("compensated", "saga-1", "loop-engine")]
    # A second saga over the same run finds every step compensated or done: nothing to compensate.
    again = run_to_stop(d, start={**body, "run_id": "saga-2"})
    assert (again.status, again.final_node) == ("DELIVERED", "nothing_to_compensate")


def test_a_dry_saga_records_would_compensate_and_changes_nothing_even_when_approved(stores):
    _failed_run(stores)
    _saga_board(stores)
    before = _board_state(stores)
    d = dispatcher(stores, live=False)
    run = run_to_stop(d, start={"graph": "saga-compensate.json", "run_id": "saga-dry",
                                "inputs": {"failed_run_id": "victim"}})
    assert run.status == "PAUSED_ASK" and run.dry_run is True
    run = run_to_stop(d, resume="saga-dry", answer="YES")
    assert (run.status, run.final_node) == ("DELIVERED", "compensated")
    applied = outputs(d, "saga-dry")["apply_compensation"]
    assert applied["applied"] is False
    assert applied["would_compensate"] == ["ui: review -> ready", "api: in_progress -> ready"]
    assert _board_state(stores) == before
    with stores["facts"]() as facts:
        assert facts.list_facts(subject="loop-run:victim")["facts"] == []


def test_a_saga_the_board_moved_under_is_asked_again_and_a_rejection_changes_nothing(stores):
    _failed_run(stores)
    _saga_board(stores)
    d = dispatcher(stores)
    run_to_stop(d, start={"graph": "saga-compensate.json", "run_id": "saga-3", "dry_run": False,
                          "inputs": {"failed_run_id": "victim", "parent_task_id": "epic"}})
    with stores["work"]() as board:  # ui finishes after the plan was drafted
        task = board.get_task("ui")
        board.update_task("ui", {"expected_version": task["version"], "status": "done", "actor": "builder"})
    before = _board_state(stores)
    run = run_to_stop(d, resume="saga-3", answer="YES")
    assert (run.status, run.final_node) == ("PAUSED_ASK", "owner_approval")  # drafted again, asked again
    with d.store_factory() as store:
        applied = [s.output for s in store.steps("saga-3") if s.node_id == "apply_compensation"]
    assert applied[0]["reason"].startswith("the board changed") and _board_state(stores) == before
    run = run_to_stop(d, resume="saga-3", answer="NO")
    assert (run.status, run.final_node) == ("ABORTED", "compensation_rejected")
    assert _board_state(stores) == before


def _saga_marks(stores):
    with stores["work"]() as board:
        return [(t["id"], e["body"]) for t in board.list_tasks()["tasks"] for e in board.task_detail(t["id"])["events"]
                if e["kind"] == "comment" and e["body"].startswith(SAGA_MARK)]


def _versions(stores):
    with stores["work"]() as board:
        return {t["id"]: t["version"] for t in board.list_tasks()["tasks"]}


def test_a_saga_whose_failed_run_changed_status_after_approval_compensates_nothing(stores):
    _failed_run(stores)
    _saga_board(stores)
    before, versions = _board_state(stores), _versions(stores)
    d = dispatcher(stores)
    run_to_stop(d, start={"graph": "saga-compensate.json", "run_id": "saga-4", "dry_run": False,
                          "inputs": {"failed_run_id": "victim", "parent_task_id": "epic"}})
    assert outputs(d, "saga-4")["plan_compensation"]["failed_run_status"] == "FAILED"
    with stores["runs"]() as store:  # still compensable, but not the run the person approved
        store.set_run_status("victim", "UNKNOWN")
    run = run_to_stop(d, resume="saga-4", answer="YES")
    assert (run.status, run.final_node) == ("PAUSED_ASK", "owner_approval")  # drafted again, asked again
    assert outputs(d, "saga-4")["plan_compensation"]["failed_run_status"] == "UNKNOWN"
    with stores["runs"]() as store:  # the failed run resumes before the second YES
        store.set_run_status("victim", "RUNNING")
    run = run_to_stop(d, resume="saga-4", answer="YES")
    assert (run.status, run.final_node) == ("ABORTED", "saga_changed")
    with d.store_factory() as store:
        applied = [s.output for s in store.steps("saga-4") if s.node_id == "apply_compensation"]
    assert [(a["failed_run_status"], a["approved_run_status"], a["applied"]) for a in applied] == [
        ("UNKNOWN", "FAILED", False), ("RUNNING", "UNKNOWN", False)]
    assert all(a["reason"].endswith("nothing was compensated") for a in applied)
    assert _board_state(stores) == before and _versions(stores) == versions and _saga_marks(stores) == []
    with stores["facts"]() as facts:
        assert facts.list_facts(subject="loop-run:victim")["facts"] == []


def test_a_board_edit_racing_the_compensation_rolls_back_the_whole_batch(stores):
    _failed_run(stores)
    _saga_board(stores)
    raced = []

    class Racing:
        """The board, but another writer edits `api` just as the compensation opens its transaction: after the plan
        was checked, before the first write. api comes after epic and ui in the plan, so they are written first."""

        def __init__(self):
            self.board = stores["work"]()

        def __getattr__(self, name):
            return getattr(self.board, name)

        def atomic(self):
            if not raced:
                raced.append("api")
                with stores["work"]() as other:
                    task = other.get_task("api")
                    other.update_task("api", {"expected_version": task["version"], "title": "Edited meanwhile",
                                              "actor": "builder"})
            return self.board.atomic()

    d = Dispatcher(stores["runs"], GRAPHS_DIR, 4, live=live_stub, quiet=True, work_factory=Racing,
                   runtime_facts=stores["facts"], workbench_factory=stores["wb"])
    run_to_stop(d, start={"graph": "saga-compensate.json", "run_id": "saga-5", "dry_run": False,
                          "inputs": {"failed_run_id": "victim", "parent_task_id": "epic"}})
    before, versions = _board_state(stores), _versions(stores)
    run = run_to_stop(d, resume="saga-5", answer="YES")
    assert raced == ["api"]
    assert (run.status, run.final_node) == ("PAUSED_ASK", "owner_approval")  # drafted again, asked again
    with d.store_factory() as store:
        applied = [s.output for s in store.steps("saga-5") if s.node_id == "apply_compensation"]
    assert applied[0]["applied"] is False and applied[0]["reason"].startswith("api changed since the plan was approved")
    assert _board_state(stores) == before and _saga_marks(stores) == []  # epic and ui were undone with api
    assert {k: v for k, v in _versions(stores).items() if k != "api"} == {k: v for k, v in versions.items() if k != "api"}
    with stores["facts"]() as facts:
        assert facts.list_facts(subject="loop-run:victim")["facts"] == []
    run = run_to_stop(d, resume="saga-5", answer="YES")  # the plan drafted again applies whole
    assert (run.status, run.final_node) == ("DELIVERED", "compensated")
    assert outputs(d, "saga-5")["apply_compensation"]["compensated"] == ["epic", "ui", "api"]


def test_a_saga_needs_a_failed_run_or_a_parent_and_a_delivered_run_has_nothing_to_compensate(stores):
    _failed_run(stores)
    d = dispatcher(stores)
    for run_id, inputs in (("s-none", {}), ("s-ghost", {"failed_run_id": "ghost"}),
                           ("s-self", {"failed_run_id": "s-self"}), ("s-orphan", {"parent_task_id": "nope"})):
        run = run_to_stop(d, start={"graph": "saga-compensate.json", "run_id": run_id, "inputs": inputs})
        assert (run.status, run.final_node) == ("ABORTED", "saga_unreadable"), run_id
    ok = run_to_stop(d, start={"graph": "saga-compensate.json", "run_id": "s-quiet", "inputs": {"failed_run_id": "victim"}})
    assert (ok.status, ok.final_node) == ("DELIVERED", "nothing_to_compensate")  # no task links to the run
    run = run_to_stop(d, start={"graph": "saga-compensate.json", "run_id": "s-fine", "inputs": {"failed_run_id": "s-quiet"}})
    assert (run.status, run.final_node) == ("DELIVERED", "nothing_to_compensate")
    assert outputs(d, "s-fine")["inspect_saga"]["reason"].startswith("the run is DELIVERED")


def test_compensation_plan_is_reverse_topological_and_names_every_kind_of_step():
    tasks = [{"id": i, "depends_on": d, "status": s} for i, d, s in (
        ("a", [], "done"), ("b", ["a"], "in_progress"), ("c", ["b"], "ready"), ("d", ["b"], "blocked"),
        ("e", [], "ready"))]
    plan = compensation_plan({"id": "p", "status": "in_progress"}, tasks, {"e"})
    assert [(s["task_id"], s["action"]) for s in plan] == [
        ("d", "skip"), ("c", "not_started"), ("b", "reopen"), ("e", "already_compensated"), ("a", "irreversible")]
    assert compensation_plan(None, tasks, set()) == compensation_plan(None, list(reversed(tasks)), set())


# --- G-Onto ----------------------------------------------------------------------------------------------------------------


def _raw_facts(stores, *rows):
    """Facts as an older ontology or a loader around the store left them: written below assert_fact's checks."""
    with stores["facts"]() as store:
        with store._tx():
            for i, (subject, predicate, obj) in enumerate(rows):
                now = store._clock() + datetime.timedelta(seconds=i)
                store._insert(("rf-" + hashlib.sha256(f"{subject}{predicate}{obj}{i}".encode()).hexdigest()[:24],
                               subject, predicate, obj, "sourced", "doc", "doc:legacy-import", SHA, store._param(now),
                               None, None, None, "importer", store._param(now)), ignore=False)


GAPS = (("svc:loop-engine", "monitors", "svc:hub-mcp"), ("svc:web", "monitors", "svc:hub-mcp"),
        ("svc:web", "monitors", "db:facts"), ("queue:mail", "status", "draining"), ("queue:jobs", "status", "idle"),
        ("svc:web", "ran_by", "agent:builder"), ("svc:hub-mcp", "ran_by", "agent:builder"),
        ("svc:web", "pings", "svc:hub-mcp"))


def test_ontology_evolve_drafts_an_additive_patch_and_records_it_only_after_approval(stores):
    _raw_facts(stores, *GAPS)
    source = (SERVICE / "schemas" / "ontology.json").read_bytes()
    d = dispatcher(stores)
    run = run_to_stop(d, start={"graph": "ontology-evolve.json", "run_id": "onto-1", "dry_run": False})
    assert (run.status, run.final_node) == ("PAUSED_ASK", "owner_approval")
    out = outputs(d, "onto-1")
    scan = out["scan_facts"]
    assert (scan["unmapped_predicates"], scan["unmapped_kinds"], scan["out_of_domain"]) == (
        ["monitors"], ["queue"], ["ran_by<-svc"])
    assert scan["below_min_count"] == ["predicate pings"] and scan["projection"]["in_sync"] is False
    patch = out["draft_patch"]["patch"]
    assert patch["base_version"] == "2.0" and patch["target_version"] == "2.1"
    assert patch["add_predicates"][0] == {**patch["add_predicates"][0], "predicate": "monitors", "domain": ["svc"],
                                          "range": {"entity_kinds": ["db", "svc"], "scalar": False},
                                          "single_valued": False}
    assert [k["kind"] for k in patch["add_entity_kinds"]] == ["queue"]
    assert patch["widen_domains"] == [{"predicate": "ran_by", "add_kinds": ["svc"]}]
    assert patch["remove"] == [] and patch["rename"] == []
    assert out["validate_patch"] == {**out["validate_patch"], "problems": [], "additive": True}
    with stores["work"]() as board:
        assert board.list_tasks()["total"] == 0  # nothing recorded before approval
    run = run_to_stop(d, resume="onto-1", answer="YES")
    assert (run.status, run.final_node) == ("DELIVERED", "proposed")
    receipt = outputs(d, "onto-1")["record_proposal"]
    assert receipt["applied"] is True and receipt["ontology_json_changed"] is False
    with stores["work"]() as board:
        task = board.get_task(receipt["task_id"])
    assert task["labels"] == ["ontology", "loop:ontology-evolve"] and task["run_id"] == "onto-1"
    assert receipt["patch_sha256"][:12] in task["title"] and '"monitors"' in task["description"]
    assert (SERVICE / "schemas" / "ontology.json").read_bytes() == source  # never written


def test_a_dry_ontology_run_records_nothing_and_a_covered_ontology_is_current(stores):
    _raw_facts(stores, *GAPS)
    d = dispatcher(stores, live=False)
    run_to_stop(d, start={"graph": "ontology-evolve.json", "run_id": "onto-dry", "inputs": {"min_count": "3"}})
    assert outputs(d, "onto-dry")["scan_facts"]["unmapped_predicates"] == ["monitors"]  # 3 seen; queue (2) is rare
    run = run_to_stop(d, resume="onto-dry", answer="YES")
    assert run.status == "DELIVERED"
    receipt = outputs(d, "onto-dry")["record_proposal"]
    assert receipt["applied"] is False and receipt["would_create_task"].startswith("Apply the ontology patch")
    with stores["work"]() as board:
        assert board.list_tasks()["total"] == 0
    clean = run_to_stop(d, start={"graph": "ontology-evolve.json", "run_id": "onto-ok", "inputs": {"min_count": "50"}})
    assert (clean.status, clean.final_node) == ("DELIVERED", "ontology_current")


def test_an_ontology_proposal_the_facts_moved_under_is_asked_again_and_a_rejection_records_nothing(stores):
    _raw_facts(stores, *GAPS)
    d = dispatcher(stores)
    run_to_stop(d, start={"graph": "ontology-evolve.json", "run_id": "onto-2", "dry_run": False})
    _raw_facts(stores, ("svc:web", "pings", "svc:loop-engine"))  # pings reaches min_count after the draft
    run = run_to_stop(d, resume="onto-2", answer="YES")
    assert (run.status, run.final_node) == ("PAUSED_ASK", "owner_approval")
    run = run_to_stop(d, resume="onto-2", answer="NO")
    assert (run.status, run.final_node) == ("ABORTED", "proposal_rejected")
    with stores["work"]() as board:
        assert board.list_tasks()["total"] == 0


def test_validate_ontology_patch_refuses_anything_but_an_addition():
    scan = ontology_gaps([{"subject": s, "predicate": p, "object": o} for s, p, o in GAPS], 2)
    good = ontology_patch(scan)
    assert validate_ontology_patch(good) == []
    bad = [
        ({**good, "remove": ["status"]}, "removes or renames"),
        ({**good, "base_sha256": "0" * 64}, "not drafted against"),
        ({**good, "add_entity_kinds": [{"kind": "svc"}]}, "there already"),
        ({**good, "add_entity_kinds": [{"kind": "Bad_Kind"}]}, "lower-case"),
        ({**good, "add_predicates": [{**good["add_predicates"][0], "single_valued": True}]}, "single-valued"),
        ({**good, "add_predicates": [{**good["add_predicates"][0], "predicate": "status"}]}, "there already"),
        ({**good, "add_predicates": [{**good["add_predicates"][0], "domain": ["planet"]}]}, "neither known"),
        ({**good, "widen_domains": [{"predicate": "nope", "add_kinds": ["svc"]}]}, "names no predicate"),
    ]
    for patch, words in bad:
        assert any(words in p for p in validate_ontology_patch(patch)), words


# --- G-Evolve --------------------------------------------------------------------------------------------------------------


class NoisyJudge:
    """fidelity_check FAILs a run's first time and PASSes its second: a judge whose verdict flips."""

    def __init__(self):
        self.seen = set()

    def execute(self, request):
        if request.kind == "judge" and request.node_id == "fidelity_check" and request.run_id not in self.seen:
            self.seen.add(request.run_id)
            return NodeResult("ok", "FAIL", {"verdict": "FAIL", "findings": [{"severity": "high", "issue": "x"}],
                                             "feedback_for_builder": "again",
                                             "reviewed_diff_sha256": request.reviewed_diff_sha256})
        return StubExecutor().execute(request)


def _telemetry(stores):
    data = starter("research-synthesize-loop")
    noisy = NoisyJudge()
    with stores["runs"]() as store:
        for i in range(3):
            assert run_graph(data, store, Executors(noisy, noisy, noisy), StaticArtifact(()),
                             run_id=f"noisy-{i}")["status"] == "DELIVERED"
    for i in range(3):
        _failed_run(stores, f"crash-{i}")


def test_graph_evolve_classifies_the_telemetry_and_records_a_bounded_proposal(stores):
    _telemetry(stores)
    d = dispatcher(stores)
    run = run_to_stop(d, start={"graph": "graph-evolve.json", "run_id": "evo-1", "dry_run": False})
    assert (run.status, run.final_node) == ("DELIVERED", "recommended")
    out = outputs(d, "evo-1")
    metrics = out["collect_metrics"]["metrics"][0]
    assert (metrics["graph_id"], metrics["runs"], metrics["completion_rate"], metrics["failure_rate"]) == (
        "research-synthesize-loop/v1", 6, 0.5, 0.5)
    assert metrics["flakiest_node"]["node"] == "fidelity_check"
    found = {(f["finding"], f["value"]) for f in out["classify_opportunities"]["opportunities"]}
    # The noisy runs reach round 2 of 2 each time: three quarters of the bound or more.
    assert found == {("unstable", 0.5), ("excessive_rounds", 1.5), ("noisy_judge", "fidelity_check")}
    proposal = out["draft_tuning"]["proposal"]
    assert [p["finding"] for p in proposal] == ["unstable", "excessive_rounds", "noisy_judge"]
    assert proposal[1]["change"] == "max_rounds 2 -> 3"
    receipt = out["record_recommendation"]
    assert receipt["applied"] is True and receipt["graphs_changed"] is False
    with stores["work"]() as board:
        task = board.get_task(receipt["task_id"])
    # Spec 0057: the excessive rounds and the noisy judge change the graph, so a candidate is attached too.
    assert "fidelity_check" in task["description"] and task["labels"] == ["loop:graph-evolve", "graph-candidate"]
    dry = run_to_stop(dispatcher(stores, live=False), start={"graph": "graph-evolve.json", "run_id": "evo-dry"})
    assert dry.status == "DELIVERED" and outputs(d, "evo-dry")["record_recommendation"]["applied"] is False
    with stores["work"]() as board:
        assert board.list_tasks()["total"] == 1  # the dry run recorded nothing more
    quiet = run_to_stop(d, start={"graph": "graph-evolve.json", "run_id": "evo-q", "inputs": {"min_runs": "50"}})
    assert (quiet.status, quiet.final_node) == ("DELIVERED", "graphs_healthy")


class _Run:
    def __init__(self, run_id, status, final_node=None, graph_id="g/v1", sha="s"):
        self.run_id, self.status, self.final_node, self.graph_id, self.graph_sha256 = (
            run_id, status, final_node, graph_id, sha)


class _Step:
    def __init__(self, node_id, round_num=1, verdict=None, output=None):
        self.node_id, self.round_num, self.verdict, self.output = node_id, round_num, verdict, output or {}


def test_excessive_rounds_and_a_low_pass_rate_give_bounded_changes():
    graph = {"nodes": [{"id": "w", "kind": "worker"}, {"id": "j", "kind": "judge"}],
             "edges": [{"from": "j", "on": "FAIL", "to": "w", "max_rounds": 3, "on_exhausted": "stuck"}]}
    runs = [(_Run(f"r{i}", "ABORTED", "stuck"), [_Step("w", r, None, {"latency_ms": 100 * r}) for r in (1, 2, 3)]
             + [_Step("j", r, "FAIL") for r in (1, 2, 3)]) for i in range(3)]
    metrics = graph_metrics(runs, {"s": graph})
    assert metrics[0]["exhausted_rate"] == 1.0 and metrics[0]["avg_rounds"] == 3.0
    assert metrics[0]["slowest_node"] == {"node": "w", "avg_latency_ms": 200}
    found = classify_graphs(metrics, 3)
    assert [f["finding"] for f in found] == ["low_pass_rate", "excessive_rounds"]
    proposal = tuning_proposal(found, metrics)
    assert proposal[1]["change"] == "max_rounds 3 -> 4"
    capped = tuning_proposal(found, [{**metrics[0], "max_rounds": 10}])
    assert capped[1]["change"].startswith("max_rounds stays 10")
    assert classify_graphs(metrics, 4) == []  # too few runs to judge


# --- G-Topology ------------------------------------------------------------------------------------------------------------


def _workbench(stores):
    with stores["wb"]() as wb:
        for provider in (
            {"provider_id": "groq", "display_name": "Groq", "kind": "openai_compatible", "lane": "open_weight_fast",
             "base_url": "https://api.groq.com/openai/v1"},
            {"provider_id": "anthropic", "display_name": "Anthropic", "kind": "anthropic",
             "base_url": "https://api.anthropic.com"},
            {"provider_id": "openai", "display_name": "OpenAI", "kind": "openai", "base_url": "https://api.openai.com/v1"},
        ):
            wb.upsert_provider(provider, mode="create")
            wb.record_provider_probe(provider["provider_id"], "connected", 100)
        for model_id, provider_id, latency, tps in (("llama-fast", "groq", 300, 800.0), ("claude", "anthropic", 2000, 60.0),
                                                    ("gpt", "openai", 1500, 90.0)):
            wb.upsert_model({"model_id": model_id, "provider_id": provider_id, "display_name": model_id}, mode="create")
            wb.record_call_speed(model_id, latency, tps)
        for agent_id, role, primary in (("builder", "builds features", "gpt"), ("reviewer", "reviews pull requests", "gpt"),
                                        ("scout", "drafts quick notes", "llama-fast")):
            wb.upsert_agent({"agent_id": agent_id, "display_name": agent_id, "handle": f"@{agent_id}", "role": role,
                             "primary_model": primary}, mode="create")


def _agents(stores):
    with stores["wb"]() as wb:
        return {a["agent_id"]: (a["primary_model"], a["fallback_model"]) for a in wb.list_agents()}


def test_topology_route_scores_reliability_and_speed_and_applies_only_when_asked_and_approved(stores):
    _workbench(stores)
    _failed_run(stores, "crash-builder", agent="builder")  # one failed call on builder's model, gpt
    before = _agents(stores)
    d = dispatcher(stores)
    run = run_to_stop(d, start={"graph": "topology-route.json", "run_id": "topo-0", "dry_run": False})
    assert (run.status, run.final_node) == ("DELIVERED", "routing_recommended")  # not asked to apply
    out = outputs(d, "topo-0")
    scores = {m["model_id"]: m for m in out["score_routes"]["models"]}
    assert scores["gpt"]["calls"] == 1 and scores["gpt"]["reliability"] == round(1 / 3, 4)
    assert scores["claude"]["reliability"] == 0.5 and scores["llama-fast"]["speed"] > scores["claude"]["speed"]
    lanes = out["recommend_routing"]["lanes"]
    assert lanes["fast"] == {"primary": "llama-fast", "fallback": None}
    assert lanes["heavy"] == {"primary": "claude", "fallback": "gpt"}
    assert lanes["verify"]["primary"] == "gpt"  # another provider than heavy's
    assert {a["agent_id"]: a["lane"] for a in out["recommend_routing"]["assignments"]} == {
        "builder": "heavy", "reviewer": "verify"}
    assert _agents(stores) == before
    run = run_to_stop(d, start={"graph": "topology-route.json", "run_id": "topo-1", "dry_run": False,
                                "inputs": {"apply": "true"}})
    assert (run.status, run.final_node) == ("PAUSED_ASK", "owner_approval")
    assert _agents(stores) == before
    run = run_to_stop(d, resume="topo-1", answer="YES")
    assert (run.status, run.final_node) == ("DELIVERED", "routing_applied")
    after = _agents(stores)
    assert after["builder"] == ("claude", "gpt") and after["reviewer"] == ("gpt", "claude")
    assert after["scout"] == before["scout"]
    with stores["wb"]() as wb:
        trail = wb.list_changes(entity_kind="agent", entity_id="builder")["changes"]
    assert trail[0]["actor"] == "loop-engine" and set(trail[0]["changed_fields"]) == {"primary_model", "fallback_model"}


def test_a_dry_topology_run_previews_and_a_rejection_or_no_model_changes_nothing(stores):
    _workbench(stores)
    before = _agents(stores)
    dry = dispatcher(stores, live=False)
    run_to_stop(dry, start={"graph": "topology-route.json", "run_id": "topo-dry", "inputs": {"apply": "true"}})
    run = run_to_stop(dry, resume="topo-dry", answer="YES")
    assert (run.status, run.final_node) == ("DELIVERED", "routing_applied")
    applied = outputs(dry, "topo-dry")["apply_routing"]
    assert applied["applied"] is False and len(applied["would_update"]) == 2
    d = dispatcher(stores)
    run_to_stop(d, start={"graph": "topology-route.json", "run_id": "topo-no", "dry_run": False,
                          "inputs": {"apply": "true"}})
    run = run_to_stop(d, resume="topo-no", answer="NO")
    assert (run.status, run.final_node) == ("ABORTED", "routing_rejected")
    assert _agents(stores) == before
    with stores["wb"]() as wb:
        for model_id in ("llama-fast", "claude", "gpt"):
            wb.set_model_enabled(model_id, False)
    run = run_to_stop(d, start={"graph": "topology-route.json", "run_id": "topo-none"})
    assert (run.status, run.final_node) == ("ABORTED", "no_usable_model")
    blind = dispatcher(stores, workbench=False)
    run = run_to_stop(blind, start={"graph": "topology-route.json", "run_id": "topo-blind"})
    assert (run.status, run.final_node) == ("ABORTED", "workbench_unavailable")


def test_scores_and_the_routing_plan_are_pure_and_an_unreliable_model_loses_its_lane():
    data = {"providers": {"p": {"provider_id": "p", "enabled": True, "status": "connected", "lane": "api"},
                          "q": {"provider_id": "q", "enabled": True, "status": "degraded", "lane": "api"}},
            "models": [{"model_id": m, "provider_id": p, "enabled": True, "tokens_per_sec": None, "latency_ms": None}
                       for m, p in (("m1", "p"), ("m2", "q"))],
            "agents": [{"agent_id": "a", "role": "", "primary_model": None, "fallback_model": None, "version": 1}],
            "model_calls": {}, "agent_calls": {}}
    scores = score_models(data)
    assert [s["model_id"] for s in scores] == ["m1", "m2"] and scores[1]["health"] == 0.5
    plan = routing_plan(data)
    assert plan["assignments"] == [{"agent_id": "a", "lane": "heavy", "version": 1, "from": [None, None],
                                    "primary_model": "m1", "fallback_model": "m2"}]
    moved = {**data, "model_calls": {"m1": {"calls": 10, "ok": 0}}}
    assert routing_plan(moved)["lanes"]["heavy"]["primary"] == "m2"  # an unreliable model loses its lane
