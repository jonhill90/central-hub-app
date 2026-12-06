"""Spec 0050, execution made real, on SQLite and PostgreSQL 16 (conftest's `pg_db`): plan-decompose-loop's deliver_plan
puts a valid plan on the board as an epic, its sub-tasks and their depends_on, once per run (a dry run creates nothing
and says what it would); task-dag-execute with dispatch_child_runs starts a child run per ready sub-task through the
dispatcher, up to max_parallel, links it to the task and moves the task by the child's end; scheduled-eval-loop's
eval_passk computes pass@1, pass@k and pass^k per graph over the recorded runs and flags a regression.
"""

import datetime
import json

import pytest

from conftest import SERVICE, starter

from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import Dispatcher
from loop_engine.operational import (OPS_CHECKS, OpsContext, OpsExecutor, child_run_id, eval_metrics, find_plan,
                                     pass_at_k, pass_hat_k, plan_task_ids, regressions, validate_plan)
from loop_engine.providers import NodeRequest, NodeResult, StaticArtifact, StubExecutor
from loop_engine.runner import DeliveryFailed, Executors, run_graph
from loop_engine.validator import validate_graph
from loop_engine.work_store import SqliteWorkStore

GRAPHS_DIR = SERVICE / "graphs"
PLAN = {"title": "Ship search", "description": "A search box on /facts.", "tasks": [
    {"key": "design", "title": "Design the box", "acceptance": ["a sketch is agreed"], "owner": "planner"},
    {"key": "api", "title": "Add the query route", "depends_on": ["design"], "graph": "pr-review-loop.json"},
    {"key": "ui", "title": "Draw the box", "depends_on": ["design"], "priority": "p0"},
    {"key": "docs", "title": "Document it", "depends_on": ["api", "ui"]},
]}


@pytest.fixture(params=["sqlite", "pg"])
def stores(request, tmp_path):
    if request.param == "sqlite":
        paths = {k: str(tmp_path / f"{k}.sqlite") for k in ("runs", "work")}
        return {"runs": lambda: CheckpointStore(paths["runs"]), "work": lambda: SqliteWorkStore(paths["work"])}
    from loop_engine.pg_checkpoint import PgCheckpointStore, PgWorkStore

    dsn = request.getfixturevalue("pg_db")
    return {"runs": lambda: PgCheckpointStore(dsn), "work": lambda: PgWorkStore(dsn)}


def live_stub(data, run_id):
    stub = StubExecutor()
    return Executors(stub, stub, stub), StaticArtifact(())


def dispatcher(stores, live=True, max_concurrent=4):
    return Dispatcher(stores["runs"], GRAPHS_DIR, max_concurrent, live=live_stub if live else None, quiet=True,
                      work_factory=stores["work"])


def run_to_stop(d, start=None, resume=None, answer=None):
    if answer is not None:
        with d.store_factory() as store:
            store.answer_ask(resume, answer)
    started = d.start(start) if start is not None else d.resume(resume, {})
    d.join(30)
    with d.store_factory() as store:
        return store.get_run(started["run_id"])


def tasks(stores):
    with stores["work"]() as board:
        return {t["id"]: t for t in board.list_tasks()["tasks"]}


# --- the graphs ----------------------------------------------------------------------------------------------------------


def test_the_plan_and_eval_checks_are_operational_so_a_live_run_binds_them():
    assert {"task_dag_valid", "eval_passk"} <= OPS_CHECKS
    for name in ("plan-decompose-loop", "scheduled-eval-loop", "task-dag-execute"):
        assert validate_graph(starter(name)) == []


# --- deliver_plan ----------------------------------------------------------------------------------------------------------


def test_a_plan_is_found_in_inputs_or_in_a_fenced_json_block_of_a_reply():
    assert find_plan(json.dumps(PLAN)) == PLAN
    reply = f"Here is the plan.\n\n```json\n{json.dumps(PLAN, indent=2)}\n```\nThanks."
    assert find_plan(reply) == PLAN
    assert find_plan("no plan in prose") is None and find_plan(None) is None
    assert find_plan("```json\n{\"tasks\": \n```") is None  # broken JSON is no plan


@pytest.mark.parametrize("change, problem", [
    (lambda p: p["tasks"].append({"key": "ui", "title": "again"}), "used twice"),
    (lambda p: p["tasks"][0].update(depends_on=["nowhere"]), "does not have"),
    (lambda p: p["tasks"][0].update(depends_on=["docs"]), "cycle"),
    (lambda p: p["tasks"][1].update(title="use sk-abcdefghijklmnop"), "credential"),
    (lambda p: p.update(tasks=[]), "1 to 50"),
    (lambda p: p["tasks"][0].update(key="Bad Key"), "key is"),
    (lambda p: p["tasks"][0].update(graph="../etc.json"), "loop file"),
    (lambda p: p.update(extra=1), "nothing else"),
])
def test_an_invalid_plan_is_refused_with_a_reason(change, problem):
    plan = json.loads(json.dumps(PLAN))
    change(plan)
    assert any(problem in p for p in validate_plan(plan)), validate_plan(plan)
    assert validate_plan(PLAN) == []


def test_a_live_plan_run_puts_the_epic_its_sub_tasks_and_their_edges_on_the_board_once(stores):
    d = dispatcher(stores)
    run = run_to_stop(d, start={"graph": "plan-decompose-loop.json", "run_id": "plan-1", "dry_run": False,
                                "inputs": {"plan": json.dumps(PLAN)}})
    check = next(s.output for s in d.store_factory().steps("plan-1") if s.node_id == "dag_check")
    assert run.status == "PAUSED_ASK" and check["plan_source"] == "inputs.plan"
    assert check["waves"] == [["design"], ["api", "ui"], ["docs"]]
    assert tasks(stores) == {}  # nothing goes on the board before the owner signs it off
    run = run_to_stop(d, resume="plan-1", answer="YES")
    assert run.status == "DELIVERED" and run.receipt["outcome"] == "publish_task_graph"
    epic = plan_task_ids("plan-1")
    delivery = run.receipt["delivery"]
    assert delivery["applied"] is True and delivery["epic_id"] == epic and delivery["edges"] == 4
    assert delivery["created"] == [epic] + [f"{epic}-{k}" for k in ("design", "api", "ui", "docs")]
    board = tasks(stores)
    assert board[epic]["title"] == "Ship search" and board[epic]["run_id"] == "plan-1"
    assert board[f"{epic}-docs"]["depends_on"] == [f"{epic}-api", f"{epic}-ui"]
    assert board[f"{epic}-design"]["assignee_agent_id"] == "planner"
    assert board[f"{epic}-design"]["acceptance"] == [{"text": "a sketch is agreed", "done": False}]
    assert board[f"{epic}-api"]["labels"] == ["loop:plan-decompose", "graph:pr-review-loop.json"]
    assert board[f"{epic}-ui"]["priority"] == "p0"
    assert {t["parent_task_id"] for k, t in board.items() if k != epic} == {epic}
    # Delivered again (a resume of a delivery that failed after its commit, say): nothing is made twice.
    executor = OpsExecutor(StubExecutor(), d.ops_context(), dry_run=False)
    request = NodeRequest(run_id="plan-1", node_id="deliver_plan", kind="deliver", round_num=1,
                          inputs={"plan": json.dumps(PLAN)})
    again = executor.deliver(request, "publish_task_graph")
    assert again["created"] == [] and len(again["already_delivered"]) == 5 and len(tasks(stores)) == 5
    assert executor.deliver(request, "publish_report") is None  # not this module's action (ingest_facts is, spec 0056)


def test_the_plan_is_read_from_the_planner_s_reply_when_the_inputs_name_none(stores):
    reply = f"The plan:\n```json\n{json.dumps(PLAN)}\n```"

    class Planner:
        def execute(self, request):
            if request.kind == "worker":
                return NodeResult("ok", None, {"summary": reply if request.node_id == "decompose" else "noted"})
            return StubExecutor().execute(request)

    def live(data, run_id):
        return Executors(Planner(), StubExecutor(), StubExecutor()), StaticArtifact(())

    d = Dispatcher(stores["runs"], GRAPHS_DIR, 4, live=live, quiet=True, work_factory=stores["work"])
    run_to_stop(d, start={"graph": "plan-decompose-loop.json", "run_id": "plan-2", "dry_run": False})
    run = run_to_stop(d, resume="plan-2", answer="YES")
    assert run.status == "DELIVERED" and run.receipt["delivery"]["plan_source"].endswith("(decompose)")
    assert len(tasks(stores)) == 5


def test_a_live_run_with_no_plan_or_an_invalid_one_puts_nothing_on_the_board(stores):
    d = dispatcher(stores)
    run = run_to_stop(d, start={"graph": "plan-decompose-loop.json", "run_id": "noplan", "dry_run": False})
    assert (run.status, run.final_node) == ("ABORTED", "not_feasible")
    cyclic = json.loads(json.dumps(PLAN))
    cyclic["tasks"][0]["depends_on"] = ["docs"]
    run = run_to_stop(d, start={"graph": "plan-decompose-loop.json", "run_id": "cyclic", "dry_run": False,
                                "inputs": {"plan": json.dumps(cyclic)}})
    assert (run.status, run.final_node) == ("ABORTED", "not_feasible")
    problems = [s.output.get("problems") for s in d.store_factory().steps("cyclic") if s.node_id == "dag_check"]
    assert all(any("cycle" in p for p in ps) for ps in problems)
    assert tasks(stores) == {}
    # The hook itself refuses a live delivery with no plan: the runner FAILs the run there (a resume tries again).
    executor = OpsExecutor(StubExecutor(), d.ops_context(), dry_run=False)
    with pytest.raises(DeliveryFailed, match="no structured plan"):
        executor.deliver(NodeRequest(run_id="noplan", node_id="deliver_plan", kind="deliver", round_num=1),
                         "publish_task_graph")


def test_a_dry_plan_run_says_what_it_would_create_and_changes_nothing(stores):
    d = dispatcher(stores, live=False)
    run = run_to_stop(d, start={"graph": "plan-decompose-loop.json", "run_id": "dry-plan",
                                "inputs": {"plan": json.dumps(PLAN)}})
    assert run.status == "PAUSED_ASK"
    run = run_to_stop(d, resume="dry-plan", answer="YES")
    delivery = run.receipt["delivery"]
    assert run.status == "DELIVERED" and delivery["applied"] is False and delivery["dry_run"] is True
    assert [w["id"] for w in delivery["would_create"]][0] == plan_task_ids("dry-plan")
    assert len(delivery["would_create"]) == 5 and tasks(stores) == {}
    # A dry run of the stub planner, with no plan at all, still walks to its ask (the topology is what it proves).
    run = run_to_stop(d, start={"graph": "plan-decompose-loop.json", "run_id": "dry-none"})
    assert run.status == "PAUSED_ASK"


def test_a_run_whose_executor_has_no_deliver_hook_ends_as_before():
    with CheckpointStore() as store:
        stub = StubExecutor()
        receipt = run_graph(starter("research-synthesize-loop"), store, Executors(stub, stub, stub), StaticArtifact(()),
                            run_id="plain")
    assert receipt["status"] == "DELIVERED" and "delivery" not in receipt


# --- task-dag-execute's child runs -------------------------------------------------------------------------------------------


def _board(stores):
    with stores["work"]() as board:
        board.create_task({"id": "epic", "title": "Ship the feature", "status": "in_progress"})
        for task_id, deps in (("design", []), ("api", ["design"]), ("ui", ["design"]), ("docs", ["api", "ui"])):
            labels = ["graph:research-synthesize-loop.json"] if task_id == "api" else []
            board.create_task({"id": task_id, "title": f"Do {task_id}", "parent_task_id": "epic", "depends_on": deps,
                               "labels": labels})


DAG = {"parent_task_id": "epic", "dispatch_child_runs": "true", "child_graph": "research-synthesize-loop.json",
       "max_parallel": "1", "wait_seconds": "20"}


def test_child_runs_are_started_wave_by_wave_linked_to_their_tasks_and_close_the_dag(stores):
    _board(stores)
    d = dispatcher(stores)
    run = run_to_stop(d, start={"graph": "task-dag-execute.json", "run_id": "dag-c", "dry_run": False, "inputs": DAG})
    assert run.status == "DELIVERED" and run.receipt["outcome"] == "task_dag_completed"
    steps = d.store_factory().steps("dag-c")
    started = [s.output["started"] for s in steps if s.node_id == "dispatch_wave" and s.output.get("started")]
    assert [[x["task_id"] for x in wave] for wave in started] == [["design"], ["api"], ["ui"], ["docs"]]
    assert all(len(wave) <= 1 for wave in started)  # max_parallel 1
    board = tasks(stores)
    with d.store_factory() as store:
        for task_id in ("design", "api", "ui", "docs"):
            child = child_run_id("dag-c", task_id)
            assert board[task_id]["status"] == "done" and board[task_id]["run_id"] == child
            assert store.get_run(child).status == "DELIVERED" and store.get_run(child).dry_run is False
            assert store.get_run(child).inputs["task_id"] == task_id
    assert board["epic"]["status"] == "review"
    with stores["work"]() as b:
        kinds = [e["kind"] for e in b.task_detail("design")["events"]]
    assert "run_linked" in kinds and kinds.count("status_changed") == 2


def test_a_full_server_leaves_the_task_ready_and_says_why(stores):
    _board(stores)
    d = dispatcher(stores, max_concurrent=1)  # the DAG run takes the only slot: every child is refused 429
    run = run_to_stop(d, start={"graph": "task-dag-execute.json", "run_id": "dag-full", "dry_run": False,
                                "inputs": DAG})
    assert (run.status, run.final_node) == ("ABORTED", "dag_round_limit")
    first = next(s.output for s in d.store_factory().steps("dag-full") if s.node_id == "dispatch_wave")
    assert first["started"] == [] and first["refused"][0]["refused"].startswith("429")
    board = tasks(stores)
    assert board["design"]["status"] == "ready" and board["design"]["run_id"] is None


def test_a_dry_dag_with_child_runs_names_them_and_starts_nothing(stores):
    _board(stores)
    before = tasks(stores)
    d = dispatcher(stores, live=False)
    run = run_to_stop(d, start={"graph": "task-dag-execute.json", "run_id": "dag-dry", "inputs": DAG})
    assert run.status == "DELIVERED"
    would = [s.output["would_start"] for s in d.store_factory().steps("dag-dry") if s.node_id == "dispatch_wave"]
    assert [w[0]["task_id"] for w in would] == ["design", "api", "ui", "docs"]
    assert {w[0]["graph"] for w in would} == {"research-synthesize-loop.json"}
    assert tasks(stores) == before
    with d.store_factory() as store:
        assert store.get_run(child_run_id("dag-dry", "design")) is None


# --- eval_passk ------------------------------------------------------------------------------------------------------------


def test_pass_at_k_and_pass_hat_k_are_the_unbiased_estimators():
    assert pass_at_k(5, 3, 2) == pytest.approx(0.9) and pass_hat_k(5, 3, 2) == pytest.approx(0.3)
    assert pass_at_k(5, 5, 3) == 1.0 and pass_hat_k(5, 0, 3) == 0.0
    assert pass_at_k(2, 1, 3) is None and pass_hat_k(2, 1, 3) is None  # fewer runs than k
    metrics = eval_metrics([("g", "DELIVERED")] * 3 + [("g", "FAILED"), ("g", "ABORTED"), ("h", "DELIVERED")], 2)
    assert metrics == [
        {"graph_id": "g", "n": 5, "c": 3, "assisted": 0, "pass_at_1": 0.6, "pass_at_k": 0.9, "pass_hat_k": 0.3},
        {"graph_id": "h", "n": 1, "c": 1, "assisted": 0, "pass_at_1": 1.0, "pass_at_k": None, "pass_hat_k": None},
    ]
    assert regressions(metrics, {"g": 0.5, "h": 1.0}, 0.1) == [
        {"graph_id": "g", "baseline": 0.5, "now": 0.3, "drop": 0.2}]
    assert regressions(metrics, {"g": 0.35}, 0.1) == []


def _recorded(stores, statuses, graph="pr-review-loop/v1", dry=False, prefix="r"):
    with stores["runs"]() as store:
        for i, status in enumerate(statuses):
            run_id = f"{prefix}{i}"
            store.create_run(run_id, graph, "b" * 64, {}, dry_run=dry)
            store.set_run_status(run_id, status, "x")


def _eval(stores, run_id, inputs):
    with stores["runs"]() as store:
        if store.get_run(run_id) is None:
            store.create_run(run_id, "scheduled-eval-loop/v1", "c" * 64, inputs, dry_run=False)
    executor = OpsExecutor(StubExecutor(), OpsContext(store_factory=stores["runs"]), dry_run=False)
    result = executor.execute(NodeRequest(run_id=run_id, node_id="run_suite", kind="script", round_num=1,
                                          check="eval_passk", inputs=inputs))
    return result.verdict, result.output


def test_eval_passk_measures_the_recorded_runs_and_flags_a_regression(stores):
    _recorded(stores, ["DELIVERED", "DELIVERED", "DELIVERED", "FAILED", "ABORTED"])
    _recorded(stores, ["DELIVERED"] * 4, dry=True, prefix="d")  # dry runs prove topology, not behaviour: left out
    _recorded(stores, ["RUNNING"], prefix="open")  # not ended: left out
    verdict, out = _eval(stores, "eval-1", {"k": "2"})
    assert verdict == "PASS" and out["runs"] == 5 and out["baseline_source"] == "none"
    assert out["graphs"] == [{"graph_id": "pr-review-loop/v1", "n": 5, "c": 3, "assisted": 0, "pass_at_1": 0.6,
                              "pass_at_k": 0.9, "pass_hat_k": 0.3}]
    verdict, out = _eval(stores, "eval-2", {"k": "2", "baseline": json.dumps({"pr-review-loop/v1": 0.6})})
    assert verdict == "FAIL" and out["regressions"] == [
        {"graph_id": "pr-review-loop/v1", "baseline": 0.6, "now": 0.3, "drop": 0.3}]
    verdict, out = _eval(stores, "eval-3", {"k": "2", "include_dry_runs": "true"})
    assert verdict == "PASS" and out["graphs"][0]["n"] == 9
    verdict, out = _eval(stores, "eval-4", {"baseline": "not json"})
    assert verdict == "FAIL" and "baseline" in out["error"]


def test_eval_passk_keeps_the_last_delivered_eval_as_its_baseline(stores):
    _recorded(stores, ["DELIVERED"] * 5)
    verdict, first = _eval(stores, "eval-a", {"k": "2"})
    assert verdict == "PASS" and first["graphs"][0]["pass_hat_k"] == 1.0
    with stores["runs"]() as store:  # eval-a's step settled and the run delivered, as the graph's walk would
        store.record_step("eval-a", 0, "run_suite", 1, "ok", "PASS", first, "d" * 64, next_node="keep_base")
        store.set_run_status("eval-a", "DELIVERED", "ingest")
    _recorded(stores, ["FAILED"] * 5, prefix="f")
    verdict, second = _eval(stores, "eval-b", {"k": "2"})
    assert second["baseline_source"] == "run:eval-a" and verdict == "FAIL"
    assert second["regressions"] == [{"graph_id": "pr-review-loop/v1", "baseline": 1.0, "now": 0.2222, "drop": 0.7778}]


def test_eval_passk_reads_only_its_window():
    clock_now = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=30)
    with CheckpointStore() as store:
        store.create_run("old", "g/v1", "b" * 64, {}, dry_run=False)
        store.set_run_status("old", "DELIVERED", "x")
        store.create_run("ev", "scheduled-eval-loop/v1", "c" * 64, {}, dry_run=False)

        class Keep:
            def __call__(self):
                return self

            def __enter__(self):
                return store

            def close(self):
                pass

            def __getattr__(self, name):
                return getattr(store, name)

        ctx = OpsContext(store_factory=Keep(), clock=lambda: clock_now)
        result = OpsExecutor(StubExecutor(), ctx, dry_run=False).execute(NodeRequest(
            run_id="ev", node_id="run_suite", kind="script", round_num=1, check="eval_passk", inputs={}))
    assert result.verdict == "PASS" and result.output["runs"] == 0 and result.output["graphs"] == []
