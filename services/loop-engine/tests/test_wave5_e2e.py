"""Spec 0057, RT-E2E: the Wave 5 runtime end to end, on SQLite and on PostgreSQL 16 (conftest's `pg_db`; CI's
loop-engine job sets LOOP_ENGINE_REQUIRE_PG=1, so the PostgreSQL half fails rather than skips without a server).

One goal goes all the way through, with a deterministic stub provider as the only model (no network, no HTTP 429):

1. goal intake: plan-decompose-loop runs live; its planner replies a strict fenced plan JSON; the owner signs it off;
2. the plan lands on /work as an epic and dependent sub-tasks, and task-dag-execute starts at once with child runs;
3. the first wave's two pr-review-loop children run side by side while the parent is parked WAITING_CHILDREN (no slot
   held, none refused);
4. the two children exchange typed agent messages (RT-COMMUNICATION), visible on both runs' timelines;
5. each pr-review-loop child reaches a live repo_gate verdict over a real git checkout, never an escalation;
6. scheduled-eval-loop runs a fixed task three times and computes real pass@k and pass^k;
7. the second wave's child waits on a question; the owner stops the DAG, and saga-compensate rolls it back: the waiting
   child is cancelled and the delivered epic archived with the work still open under it, every undone effect marked
   compensated in the ledger, done work kept, and one immutable rollback receipt recorded.
"""

import contextlib
import json
import threading
import time

from test_spec0056_runtime import ASK_CHILD, _http, _repo, _seed_agents, graphs_dir, stores  # noqa: F401

from loop_engine.api import make_server
from loop_engine.dispatch import Dispatcher
from loop_engine.operational import child_run_id, plan_task_ids, trial_run_id
from loop_engine.policy_gate import PolicyGate, SqliteUsageLedger
from loop_engine.providers import StaticArtifact, StubExecutor
from loop_engine.repo_gate import RepoGate
from loop_engine.runner import Executors, sha256_hex
from loop_engine.workbench import SqliteWorkbenchStore
from loop_engine.workbench_chat import ProviderAnswer
from loop_engine.workbench_live import WorkbenchLive

PLAN = {"epic_title": "Ship provenance tags", "description": "Tag every claim with where it came from.", "tasks": [
    {"id": "api", "title": "Add the tag column", "role": "builder", "capabilities": ["python"], "depends_on": [],
     "acceptance_criteria": ["the column is stored"], "graph": "pr-review-loop.json"},
    {"id": "ui", "title": "Show the tag badge", "role": "builder", "capabilities": ["typescript"], "depends_on": [],
     "acceptance_criteria": ["the badge renders"], "graph": "pr-review-loop.json"},
    {"id": "docs", "title": "Document the tags", "role": "builder", "capabilities": ["docs"],
     "depends_on": ["api", "ui"], "acceptance_criteria": ["the page says how"], "graph": "ask-child.json"},
]}
SUITE = json.dumps([{"graph": "research-synthesize-loop.json", "inputs": {"topic": "provenance"}, "id": "synth"}])


class StubProvider:
    """The only model: the planner's fenced plan, a builder's prose (slow enough that two builders overlap) and every
    judge's PASS naming the sha256 it was given. Thread-safe; it counts every answer's HTTP status."""

    def __init__(self, delay=0.4):
        self.delay, self.statuses, self._lock = delay, [], threading.Lock()

    def __call__(self, call):
        payload = json.loads(call.body)
        brief = json.loads(payload["messages"][-1]["content"])
        if "reviewed_diff_sha256" in brief:
            reply = json.dumps({"verdict": "PASS", "judge": brief["criteria"], "findings": [],
                                "reviewed_diff_sha256": brief["reviewed_diff_sha256"], "feedback_for_builder": ""})
        elif brief.get("node") == "decompose":
            reply = "Two tracks, then the docs.\n```json\n" + json.dumps(PLAN) + "\n```"
        else:
            time.sleep(self.delay)
            reply = "Changed it."
        with self._lock:
            self.statuses.append(200)
        body = {"choices": [{"message": {"content": reply}}], "usage": {"prompt_tokens": 5, "completion_tokens": 5}}
        return ProviderAnswer(200, json.dumps(body).encode())


def _runs(d, run_id):
    with contextlib.closing(d.store_factory()) as store:
        return store.get_run(run_id), store.steps(run_id), store.events(run_id)


def _wait(d, run_id, statuses, timeout=60):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        d.join(1)
        run = _runs(d, run_id)[0]
        if run is not None and run.status in statuses:
            return run
    raise AssertionError(f"{run_id} did not reach {statuses}")


def test_goal_to_plan_to_concurrent_children_to_messages_to_repo_verdict_to_pass_k_to_saga(stores, tmp_path):
    root, head = _repo(tmp_path)
    db = str(tmp_path / "bench.sqlite")
    _seed_agents(db, ["planner", "builder", "reviewer"])
    provider = StubProvider()
    repo_gate = RepoGate(root, {"repo_gate": [["git", "ls-files", "--error-unmatch", "ok.txt"]]})
    wl = WorkbenchLive(lambda: SqliteWorkbenchStore(db), stores["runs"], PolicyGate(SqliteUsageLedger(db)), provider,
                       repo_gate=repo_gate)

    def live(data, run_id):  # the model-driven loops through the workbench; a test child and the ops loops stubbed
        if data["graph"].split("/")[0] in ("plan-decompose-loop", "pr-review-loop"):
            return wl(data, run_id)
        stub = StubExecutor()
        return Executors(stub, stub, stub), StaticArtifact(())

    folder = graphs_dir(tmp_path)
    assert (folder / "ask-child.json").is_file() and json.loads((folder / "ask-child.json").read_text()) == ASK_CHILD
    d = Dispatcher(stores["runs"], folder, 8, live=live, quiet=True, work_factory=stores["work"],
                   runtime_facts=stores["facts"])

    # 1-2. Goal intake, the strict plan JSON, the owner's sign-off, the epic and its dependent sub-tasks, the DAG.
    d.start({"graph": "plan-decompose-loop.json", "run_id": "goal-1", "dry_run": False,
             "inputs": {"goal": "Ship provenance tags", "start_dag": "true", "max_parallel": "2"}})
    assert _wait(d, "goal-1", ("PAUSED_ASK",)).final_node is not None
    with contextlib.closing(d.store_factory()) as store:
        store.answer_ask("goal-1", "YES")
    d.resume("goal-1", {})
    plan_run = _wait(d, "goal-1", ("DELIVERED",))
    delivery = plan_run.receipt["delivery"]
    epic = plan_task_ids("goal-1")
    assert delivery["applied"] is True and delivery["epic_id"] == epic and delivery["edges"] == 2
    with contextlib.closing(stores["work"]()) as board:
        tasks = {t["id"]: t for t in board.list_tasks()["tasks"]}
    assert set(tasks) == {epic, f"{epic}-api", f"{epic}-ui", f"{epic}-docs"}
    assert tasks[f"{epic}-docs"]["depends_on"] == sorted([f"{epic}-api", f"{epic}-ui"])
    dag = delivery["dag_run"]["run_id"]

    # 3. The first wave: two pr-review children at once, the parent parked; then the docs child waits on a question.
    dag_run = _wait(d, dag, ("PAUSED_ASK",), timeout=120)
    assert dag_run.parent_run_id == "goal-1" and dag_run.final_node == "await_wave"
    _, dag_steps, dag_events = _runs(d, dag)
    waves = [s.output["started"] for s in dag_steps if s.node_id == "dispatch_wave" and s.output.get("started")]
    assert [sorted(c["task_id"] for c in w) for w in waves] == [[f"{epic}-api", f"{epic}-ui"], [f"{epic}-docs"]]
    assert all(not s.output.get("refused") for s in dag_steps if s.node_id == "dispatch_wave")  # no 429, no refusal
    assert any(e["kind"] == "resumed" and e["body"].get("from_status") == "WAITING_CHILDREN" for e in dag_events)
    api, ui, docs = (child_run_id(dag, f"{epic}-{t}") for t in ("api", "ui", "docs"))
    with contextlib.closing(d.store_factory()) as store:
        summaries = {r["run_id"]: r for r in store.list_runs(50)}
        children = {c["run_id"]: c["status"] for c in store.child_runs(dag)}
    assert children == {api: "DELIVERED", ui: "DELIVERED", docs: "PAUSED_ASK"}
    # The two pr-review children overlapped in time: each started before the other ended.
    assert summaries[api]["created_at"] < summaries[ui]["updated_at"]
    assert summaries[ui]["created_at"] < summaries[api]["updated_at"]

    # 5. Each pr-review child reached a live repo verdict over the real checkout, with its evidence receipt.
    for child in (api, ui):
        run, steps, _ = _runs(d, child)
        gate = next(s for s in steps if s.node_id == "gate")
        assert run.final_node == "deliver_pr" and gate.verdict == "PASS"
        assert gate.output["repo_gate"]["revision"] == head
        assert not any(s.node_id == "escalate" for s in steps)
        with contextlib.closing(d.store_factory()) as store:
            assert [e["effect_kind"] for e in store.effects(child)] == ["repo_gate"]

    # 4. The children exchange typed messages through the API; both timelines show the exchange.
    server = make_server(stores["runs"], port=0, quiet=True, dispatcher=d, work_factory=stores["work"])
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    try:
        status, ask = _http(port, "POST", f"/runs/{api}/messages", {
            "to_run_id": ui, "channel": "schema", "message_type": "request", "from_agent": "builder",
            "to_agent": "builder", "payload": {"summary": "the tag column is provenance_tag", "column": "provenance_tag"}})
        assert status == 201
        status, reply = _http(port, "POST", f"/runs/{ui}/messages", {
            "to_run_id": api, "channel": "schema", "message_type": "reply", "in_reply_to": ask["message_id"],
            "payload": {"summary": "the badge reads it"}})
        assert status == 201 and reply["in_reply_to"] == ask["message_id"]
        assert _http(port, "POST", f"/runs/{ui}/messages/{ask['message_id']}/ack")[1]["acked"] is True
        assert _http(port, "POST", f"/runs/{api}/messages/{reply['message_id']}/ack")[1]["acked"] is True
        inbox = _http(port, "GET", f"/runs/{ui}/messages?direction=in")[1]
        assert inbox["count"] == 1 and inbox["messages"][0]["payload"]["column"] == "provenance_tag"
        for run_id in (api, ui):
            timeline = [e for e in _http(port, "GET", f"/runs/{run_id}")[1]["events"] if e["kind"] == "agent_message"]
            assert len(timeline) == 3  # its request or reply sent, the other's got, and its acknowledgement
    finally:
        server.shutdown()
        server.server_close()

    # 6. scheduled-eval-loop: a fixed task, three real trials, pass@k and pass^k over them.
    d.start({"graph": "scheduled-eval-loop.json", "run_id": "eval-e2e", "dry_run": False,
             "inputs": {"suite": SUITE, "k": "2", "trials": "3"}})
    eval_run = _wait(d, "eval-e2e", ("DELIVERED", "FAILED", "ABORTED", "PAUSED_ASK"), timeout=120)
    _, eval_steps, _ = _runs(d, "eval-e2e")
    measured = next(s.output for s in eval_steps if s.output.get("check") == "eval_passk")
    group = measured["graphs"][0]
    assert eval_run.status == "DELIVERED" and measured["mode"] == "trials" and measured["refused"] == []
    assert (group["n"], group["c"], group["pass_at_k"], group["pass_hat_k"]) == (3, 3, 1.0, 1.0)
    assert group["inputs_sha256"] == sha256_hex({"topic": "provenance"})
    assert group["trial_run_ids"] == [trial_run_id("eval-e2e", 0, t) for t in range(3)]

    # 7. The owner stops the DAG; saga-compensate rolls it back through the ledger and archives the epic.
    assert d.cancel_run(dag, "the owner stopped the epic") == "cancelled"
    d.start({"graph": "saga-compensate.json", "run_id": "saga-e2e", "dry_run": False,
             "inputs": {"failed_run_id": dag, "archive_epic": "true"}})
    assert _wait(d, "saga-e2e", ("PAUSED_ASK",)).final_node == "owner_approval"
    with contextlib.closing(d.store_factory()) as store:
        store.answer_ask("saga-e2e", "YES")
    d.resume("saga-e2e", {})
    saga = _wait(d, "saga-e2e", ("DELIVERED", "FAILED", "ABORTED"))
    assert (saga.status, saga.final_node) == ("DELIVERED", "compensated")
    assert _runs(d, docs)[0].status == "ABORTED"  # the waiting child, cancelled
    with contextlib.closing(stores["work"]()) as board:
        tasks = {t["id"]: t for t in board.list_tasks()["tasks"]}
    assert tasks[epic]["status"] == "cancelled" and tasks[f"{epic}-docs"]["status"] == "cancelled"
    assert tasks[f"{epic}-api"]["status"] == tasks[f"{epic}-ui"]["status"] == "done"  # done work kept
    with contextlib.closing(d.store_factory()) as store:
        dag_fx = {e["target_ref"]: e for e in store.effects(dag)}
        plan_fx = {e["target_ref"]: e for e in store.effects("goal-1")}
        receipts = [e for e in store.effects("saga-e2e") if e["effect_kind"] == "rollback"]
    assert len(receipts) == 1 and receipts[0]["status"] == "recorded"
    receipt = receipts[0]
    assert dag_fx[f"run:{docs}"]["compensated_by"] == receipt["effect_id"]
    assert dag_fx[f"run:{api}"]["status"] == "applied"  # a child that delivered is kept
    assert plan_fx[f"task:{epic}"]["status"] == plan_fx[f"task:{epic}-docs"]["status"] == "compensated"
    assert plan_fx[f"task:{epic}-api"]["status"] == "applied"
    body = {k: v for k, v in receipt["payload"].items() if k != "receipt_sha256"}
    assert receipt["payload"]["receipt_sha256"] == sha256_hex(body)
    assert {r["run_id"] for r in receipt["payload"]["runs_cancelled"]} == {docs}
    assert sorted(receipt["payload"]["tasks_cancelled"]) == sorted([epic, f"{epic}-docs"])

    # Zero HTTP 429s, zero calls beyond the stub: every model answer was the stub's 200.
    assert provider.statuses and set(provider.statuses) == {200}
