"""Spec 0047: the three operational graphs of arXiv:2608.21156v2 run end to end through the dispatcher (task-dag-execute
dispatching a parent task's sub-task DAG wave by wave, error-recovery classifying and recovering a failed run or
escalating it, contradiction-resolve drafting a superseding plan and changing no fact before a person approves it);
the scheduled loop triggers and serve's opt-in scheduler, whose compare-and-set claim starts a firing once; and the
open-weight lane with the latency and tokens a second a live call measured. The schema on SQLite and PostgreSQL 16
(conftest's `pg_server`): the upgrade from spec 0046's file and facts_reader reading the triggers only.
"""

import datetime
import json
import sqlite3
import threading
import time

import psycopg
import pytest
from test_workbench import Client
from test_workbench_chat import Recorder, REPLIES, seed, turn, wb  # noqa: F401 - wb is a fixture

from conftest import SERVICE, starter

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.cli import main
from loop_engine.dispatch import Dispatcher, DispatchRefused
from loop_engine.operational import (OPS_CHECKS, OpsContext, OpsExecutor, classify_failure, decide,
                                     topological_waves)
from loop_engine.providers import NodeRequest, NodeResult, StaticArtifact, StubExecutor
from loop_engine.runner import Executors, run_graph
from loop_engine.runtime_facts import SqliteRuntimeFactsStore
from loop_engine.scheduler import Scheduler, check_payload, enabled_from_env, firing_run_id
from loop_engine.validator import validate_graph
from loop_engine.work_store import SqliteWorkStore
from loop_engine.workbench import (SqliteWorkbenchStore, WorkbenchInvalid, WorkbenchNotFound, effective_lane,
                                   tokens_per_second)

TOKEN = "spec47-" + "t" * 24 + "-not-a-real-token"
NOW = datetime.datetime(2026, 12, 6, 12, 0, tzinfo=datetime.timezone.utc)
SHA = "a" * 64
GRAPHS_DIR = SERVICE / "graphs"
OPS_GRAPHS = ("task-dag-execute", "error-recovery", "contradiction-resolve")


class Clock:
    def __init__(self, at=NOW):
        self.at = at

    def __call__(self):
        return self.at

    def advance(self, seconds):
        self.at += datetime.timedelta(seconds=seconds)


def pg(dsn: str, statement, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(statement, params or None)
        return cur.fetchall() if cur.description else []


@pytest.fixture(params=["sqlite", "pg"])
def factory(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "wb47.sqlite")
        made = lambda: SqliteWorkbenchStore(path)  # noqa: E731
        made.kind = "sqlite"
        return made
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    dsn = request.getfixturevalue("pg_db")
    made = lambda: PgWorkbenchStore(dsn)  # noqa: E731
    made.kind = "pg"
    return made


def live_stub(data, run_id):
    """A live factory with stub workers and judges: the operational graphs have neither, so only their scripts run."""
    stub = StubExecutor()
    return Executors(stub, stub, stub), StaticArtifact(())


@pytest.fixture
def stores(tmp_path):
    """File stores the dispatcher's run threads and the test both open: checkpoints, board, facts, workbench."""
    paths = {k: str(tmp_path / f"{k}.sqlite") for k in ("runs", "work", "facts", "wb")}
    out = {
        "runs": lambda: CheckpointStore(paths["runs"]),
        "work": lambda: SqliteWorkStore(paths["work"]),
        "facts": lambda: SqliteRuntimeFactsStore(paths["facts"]),
        "wb": lambda: SqliteWorkbenchStore(paths["wb"]),
    }
    return out


def dispatcher(stores, live=True, **options):
    return Dispatcher(stores["runs"], GRAPHS_DIR, 4, live=live_stub if live else None, quiet=True,
                      work_factory=stores["work"], runtime_facts=stores["facts"], **options)


def run_to_stop(d, start=None, resume=None, answer=None):
    if answer is not None:
        with d.store_factory() as store:
            store.answer_ask(resume, answer)
    started = d.start(start) if start is not None else d.resume(resume, {})
    d.join(30)
    with d.store_factory() as store:
        return store.get_run(started["run_id"])


def steps_of(d, run_id):
    with d.store_factory() as store:
        return [(s.node_id, s.verdict) for s in store.steps(run_id)]


# --- the schema ------------------------------------------------------------------------------------------------------------


def test_migrating_a_spec_0046_database_keeps_every_row_and_runs_twice(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        pg(dsn, (SERVICE / "tests" / "loop_schema_before_0047.sql").read_text(encoding="utf-8"))
        pg(dsn, "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url) VALUES"
                " ('groq', 'Groq', 'openai_compatible', 'https://api.groq.com/openai/v1')")
        pg(dsn, "INSERT INTO loop.workbench_models (model_id, provider_id, display_name) VALUES ('llama', 'groq', 'L')")
        pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('model', 'llama', 'created', 'api')")
        with pytest.raises(psycopg.errors.CheckViolation):  # before 0047: no schedule kind
            pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('schedule', 'x', 'created', 'api')")
        assert pg(dsn, "SELECT to_regclass('loop.scheduled_triggers') IS NULL") == [(True,)]
        for _ in range(2):
            pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        assert pg(dsn, "SELECT provider_id, lane, tokens_per_sec, measured_at FROM loop.workbench_providers") == [
            ("groq", None, None, None)]
        assert pg(dsn, "SELECT model_id, latency_ms, tokens_per_sec FROM loop.workbench_models") == [("llama", None, None)]
        assert pg(dsn, "SELECT count(*) FROM loop.workbench_changes") == [(1,)]
        pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('schedule', 'sch-00000000', 'created', 'api')")
        pg(dsn, "UPDATE loop.workbench_providers SET lane = 'open_weight_fast', tokens_per_sec = 812.5")
        for bad in ("UPDATE loop.workbench_providers SET lane = 'subscription'",  # only an acpx_harness one
                    "UPDATE loop.workbench_providers SET lane = 'turbo'",
                    "INSERT INTO loop.scheduled_triggers (schedule_id, name, graph_id, interval_seconds, created_by)"
                    " VALUES ('sch-0000000a', 'n', 'g.json', 59, 'api')",
                    "INSERT INTO loop.scheduled_triggers (schedule_id, name, graph_id, interval_seconds, enabled, created_by)"
                    " VALUES ('sch-0000000b', 'n', 'g.json', 60, TRUE, 'api')",  # enabled needs next_run_at
                    "INSERT INTO loop.scheduled_triggers (schedule_id, name, graph_id, interval_seconds, payload_json,"
                    " created_by) VALUES ('sch-0000000c', 'n', 'g.json', 60, '[]', 'api')",
                    "INSERT INTO loop.scheduled_triggers (schedule_id, name, graph_id, interval_seconds, created_by)"
                    " VALUES ('sch-0000000d', 'n', '../g.json', 60, 'api')"):
            with pytest.raises(psycopg.errors.CheckViolation):
                pg(dsn, bad)
        pg(dsn, "INSERT INTO loop.scheduled_triggers (schedule_id, name, graph_id, interval_seconds, created_by)"
                " VALUES ('sch-0000000e', 'n', 'scheduled-eval-loop.json', 3600, 'api')")
        assert pg(dsn, "SELECT enabled, payload_json, next_run_at FROM loop.scheduled_triggers") == [(False, "{}", None)]
        from loop_engine.pg_checkpoint import PgWorkbenchStore

        with PgWorkbenchStore(dsn) as store:
            provider = store.get_provider("groq")
            assert (provider["lane"], provider["tokens_per_sec"]) == ("open_weight_fast", 812.5)
            assert Scheduler().listing(store)["schedules"][0]["graph_id"] == "scheduled-eval-loop.json"
    finally:
        pg_server.drop_db(name)


def test_the_grants_give_facts_reader_select_only_on_scheduled_triggers(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        with pg_server.admin() as con:
            for role in ("facts_reader", "facts_loader"):
                con.execute(f"DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN"
                            f" CREATE ROLE {role} NOLOGIN; END IF; END $$")
        pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        pg(dsn, "GRANT USAGE ON SCHEMA loop TO facts_reader, facts_loader")

        def rights(role):
            return pg(dsn, "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) FROM"
                           " information_schema.role_table_grants WHERE grantee = %s AND table_schema = 'loop'"
                           " AND table_name = 'scheduled_triggers'", role)[0][0]

        assert rights("facts_reader") == "SELECT"
        assert rights("facts_loader") == "DELETE,INSERT,SELECT,UPDATE"
        with psycopg.connect(dsn, autocommit=True) as con:
            con.execute("SET ROLE facts_loader")
            con.execute("INSERT INTO loop.scheduled_triggers (schedule_id, name, graph_id, interval_seconds, created_by)"
                        " VALUES ('sch-0000aaaa', 'nightly', 'error-recovery.json', 86400, 'api')")
            con.execute("UPDATE loop.scheduled_triggers SET name = 'nightly recovery'")
        with psycopg.connect(dsn, autocommit=True) as con:
            con.execute("SET ROLE facts_reader")
            assert con.execute("SELECT name, payload_json FROM loop.scheduled_triggers").fetchall() == [
                ("nightly recovery", "{}")]
            for statement in ("UPDATE loop.scheduled_triggers SET enabled = FALSE",
                              "DELETE FROM loop.scheduled_triggers"):
                with pytest.raises(psycopg.errors.InsufficientPrivilege):
                    con.execute(statement)
        with psycopg.connect(dsn, autocommit=True) as con:
            con.execute("SET ROLE facts_loader")
            con.execute("DELETE FROM loop.scheduled_triggers")
    finally:
        pg_server.drop_db(name)


def test_sqlite_an_old_file_gains_the_lane_and_speed_columns_the_triggers_and_the_schedule_kind(tmp_path):
    path = str(tmp_path / "old.sqlite")
    with SqliteWorkbenchStore(path) as store:
        store.upsert_provider({"provider_id": "groq", "display_name": "Groq", "kind": "openai_compatible",
                               "base_url": "https://api.groq.com/openai/v1"}, mode="create")
        store.upsert_model({"model_id": "llama", "provider_id": "groq", "display_name": "L"}, mode="create")
    con = sqlite3.connect(path)  # the file as spec 0046 left it
    old = con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_changes'").fetchone()[0]
    con.executescript("PRAGMA legacy_alter_table = ON; DROP TABLE scheduled_triggers;"
                      " ALTER TABLE workbench_providers DROP COLUMN lane;"
                      " ALTER TABLE workbench_providers DROP COLUMN tokens_per_sec;"
                      " ALTER TABLE workbench_providers DROP COLUMN measured_at;"
                      " ALTER TABLE workbench_models DROP COLUMN latency_ms;"
                      " ALTER TABLE workbench_models DROP COLUMN tokens_per_sec;"
                      " ALTER TABLE workbench_models DROP COLUMN measured_at;"
                      " ALTER TABLE workbench_changes RENAME TO wc_old;"
                      + old.replace(",\n                                                     'schedule'", "")
                      + "; INSERT INTO workbench_changes SELECT * FROM wc_old; DROP TABLE wc_old;")
    assert "'schedule'" not in con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_changes'").fetchone()[0]
    con.close()
    with SqliteWorkbenchStore(path) as store:
        assert store.get_provider("groq")["lane"] == "api"
        store.record_call_speed("llama", 250, 96.4)
        assert (store.get_model("llama")["latency_ms"], store.get_model("llama")["tokens_per_sec"]) == (250, 96.4)
        assert store.get_provider("groq")["tokens_per_sec"] == 96.4
        assert [c["entity_kind"] for c in store.list_changes()["changes"]][-1] == "provider"
        store._record_change("schedule", "sch-00000001", "created", "api", [], "")
        assert store.list_changes()["changes"][0]["entity_kind"] == "schedule"


# --- the open-weight lane ------------------------------------------------------------------------------------------------------

GROQ = {"provider_id": "groq", "display_name": "Groq Open-Weight", "kind": "openai_compatible",
        "base_url": "https://api.groq.com/openai/v1", "secret_ref": "vault:providers/groq", "lane": "open_weight_fast"}


def test_an_open_weight_fast_provider_keeps_its_lane_and_a_harness_is_always_subscription(factory):
    with factory() as store:
        made = store.upsert_provider(GROQ, mode="create")
        assert (made["lane"], made["secret_ref"], made["tokens_per_sec"], made["measured_at"]) == (
            "open_weight_fast", "vault:providers/groq", None, None)
        plain = store.upsert_provider({"provider_id": "oa", "display_name": "OpenAI", "kind": "openai",
                                       "base_url": "https://api.openai.com/v1"}, mode="create")
        harness = store.upsert_provider({"provider_id": "claude-max", "display_name": "Claude Max",
                                         "kind": "acpx_harness", "base_url": "acpx://claude-acpx"}, mode="create")
        assert (plain["lane"], harness["lane"]) == ("api", "subscription")
        for bad in ({**GROQ, "provider_id": "x", "lane": "subscription"},
                    {"provider_id": "y", "display_name": "Y", "kind": "acpx_harness", "base_url": "acpx://codex-acpx",
                     "lane": "open_weight_fast"},
                    {**GROQ, "provider_id": "z", "lane": "warp"}):
            with pytest.raises(WorkbenchInvalid, match="lane"):
                store.upsert_provider(bad, mode="create")
        assert store.upsert_provider({"provider_id": "oa", "lane": "open_weight_fast"}, mode="update")["lane"] == (
            "open_weight_fast")
        with pytest.raises(WorkbenchInvalid, match="lane"):
            store.upsert_provider({"provider_id": "oa", "lane": "subscription"}, mode="update")
        assert store.upsert_provider({"provider_id": "oa", "lane": None}, mode="update")["lane"] == "api"
        trail = store.list_changes(entity_kind="provider", entity_id="oa")["changes"]
        assert trail[0]["changed_fields"] == ["lane"]


def test_tokens_per_second_is_output_tokens_over_wall_time_or_none():
    assert tokens_per_second(30, 500) == 60.0
    assert tokens_per_second(1, 3) == 333.33
    assert [tokens_per_second(*a) for a in ((0, 10), (10, 0), (None, 10), (10, None), (True, 5))] == [None] * 5
    assert effective_lane({"kind": "acpx_harness", "lane": None}) == "subscription"
    assert effective_lane({"kind": "openai_compatible", "lane": "open_weight_fast"}) == "open_weight_fast"


def test_a_chat_turn_records_its_latency_and_tokens_a_second_on_its_model_and_provider(wb):  # noqa: F811
    store, gate, _ = wb
    seed(store)
    ticks = iter([10.0, 10.5])
    answer = turn(store, gate, Recorder(body=REPLIES["openai"]), timer=lambda: next(ticks, 10.5))
    assert (answer["latency_ms"], answer["tokens_out"], answer["tokens_per_sec"]) == (500, 30, 60.0)
    model, provider = store.get_model("m-1"), store.get_provider("openai")
    assert (model["latency_ms"], model["tokens_per_sec"], provider["tokens_per_sec"]) == (500, 60.0, 60.0)
    assert model["measured_at"] is not None and provider["lane"] == "api"


def test_a_live_step_s_output_carries_its_measured_speed(wb, tmp_path):  # noqa: F811
    from loop_engine.workbench_live import ReplyArtifact, WorkbenchNodeExecutor

    store, gate, _ = wb
    seed(store)
    path = store._db.execute("PRAGMA database_list").fetchone()[2]
    executor = WorkbenchNodeExecutor(lambda: SqliteWorkbenchStore(path), gate, ReplyArtifact(),
                                     Recorder(body=REPLIES["openai"]), environ={"OPENAI_API_KEY": "sk-" + "k" * 30})
    result = executor.execute(NodeRequest(run_id="r1", node_id="build", kind="worker", round_num=1,
                                          agent="builder-core"))
    assert result.status == "ok" and "tokens_per_sec" in result.output
    assert result.output["tokens_per_sec"] == tokens_per_second(30, result.output["latency_ms"])
    assert store.get_model("m-1")["measured_at"] is not None


# --- the three graphs ------------------------------------------------------------------------------------------------------


def test_the_three_operational_graphs_are_valid_and_every_script_is_an_operational_check():
    for name in OPS_GRAPHS:
        data = starter(name)
        assert validate_graph(data) == []
        kinds = {n["kind"] for n in data["nodes"]}
        assert kinds <= {"script", "ask", "deliver", "abort"}, name  # no model is ever called
        assert {n["check"] for n in data["nodes"] if n["kind"] == "script"} <= OPS_CHECKS
    assert len(list(GRAPHS_DIR.glob("*.json"))) == 19  # spec 0048 adds four, spec 0057 three


def test_topological_waves_layer_the_dag_and_name_a_cycle():
    tasks = [{"id": i, "depends_on": d} for i, d in (("a", []), ("b", ["a"]), ("c", ["a"]), ("d", ["b", "c", "x"]))]
    waves, cycle = topological_waves(tasks)
    assert [[t["id"] for t in w] for w in waves] == [["a"], ["b", "c"], ["d"]] and cycle == []
    looped = tasks + [{"id": "e", "depends_on": ["f"]}, {"id": "f", "depends_on": ["e"]}]
    waves, cycle = topological_waves(looped)
    assert cycle == ["e", "f"] and [t["id"] for t in waves[0]] == ["a"]


def _board(stores, max_parallel=None):
    with stores["work"]() as board:
        board.create_task({"id": "epic", "title": "Ship the feature", "status": "in_progress"})
        for task_id, deps in (("design", []), ("api", ["design"]), ("ui", ["design"]), ("docs", ["api", "ui"])):
            board.create_task({"id": task_id, "title": f"Do {task_id}", "parent_task_id": "epic", "depends_on": deps,
                               "assignee_agent_id": "builder"})
        board.create_task({"id": "unrelated", "title": "Elsewhere"})


def _finish(stores, *task_ids):
    with stores["work"]() as board:
        for task_id in task_ids:
            task = board.get_task(task_id)
            board.update_task(task_id, {"expected_version": task["version"], "status": "done", "actor": "builder"})


def test_task_dag_execute_dispatches_wave_by_wave_within_max_parallel_and_puts_the_parent_up_for_review(stores):
    _board(stores)
    d = dispatcher(stores)
    body = {"graph": "task-dag-execute.json", "run_id": "dag-1", "dry_run": False,
            "inputs": {"parent_task_id": "epic", "max_parallel": "1"}}
    run = run_to_stop(d, start=body)
    assert run.status == "PAUSED_ASK"
    plan = next(s for s in d.store_factory().steps("dag-1") if s.node_id == "plan_waves").output
    assert plan["waves"] == [["design"], ["api", "ui"], ["docs"]] and plan["max_parallel"] == 1
    with stores["work"]() as board:
        assert board.get_task("design")["status"] == "in_progress" and board.get_task("design")["run_id"] == "dag-1"
        assert board.get_task("api")["status"] == "ready" and board.get_task("unrelated")["run_id"] is None
        kinds = [e["kind"] for e in board.task_detail("design")["events"]]
        assert kinds[-3:] == ["status_changed", "run_linked", "comment"]
    _finish(stores, "design")
    run = run_to_stop(d, resume="dag-1", answer="YES")
    with stores["work"]() as board:  # max_parallel 1: one of the second wave's two at a time
        states = {t: board.get_task(t)["status"] for t in ("api", "ui", "docs")}
    assert run.status == "PAUSED_ASK" and states == {"api": "in_progress", "ui": "ready", "docs": "ready"}
    for task_ids in (("api",), ("ui",), ("docs",)):
        _finish(stores, *task_ids)
        run = run_to_stop(d, resume="dag-1", answer="YES")
    assert run.status == "DELIVERED" and run.receipt["outcome"] == "task_dag_completed"
    with stores["work"]() as board:
        epic = board.task_detail("epic")
        assert epic["task"]["status"] == "review" and "dag-1" in epic["events"][-1]["body"]
    dispatched = [s.output["dispatched"] for s in d.store_factory().steps("dag-1") if s.node_id == "dispatch_wave"]
    assert [x for x in dispatched if x] == [["design"], ["api"], ["ui"], ["docs"]]
    assert all(s.tokens_in == 0 and s.tokens_out == 0 for s in d.store_factory().steps("dag-1"))


def test_a_dry_task_dag_walks_every_wave_and_changes_nothing_on_the_board(stores):
    _board(stores)
    with stores["work"]() as board:
        before = board.list_tasks()["tasks"]
    d = dispatcher(stores, live=False)
    run = run_to_stop(d, start={"graph": "task-dag-execute.json", "run_id": "dry-dag",
                                "inputs": {"parent_task_id": "epic", "max_parallel": "2"}})
    assert run.status == "DELIVERED" and run.dry_run is True
    would = [s.output["would_dispatch"] for s in d.store_factory().steps("dry-dag") if s.node_id == "dispatch_wave"]
    assert would == [["design"], ["api", "ui"], ["docs"]]
    with stores["work"]() as board:
        assert board.list_tasks()["tasks"] == before


def test_a_dependency_cycle_or_a_missing_parent_aborts_before_any_task_moves(stores):
    _board(stores)
    with stores["work"]() as board:  # written around the board's own refusal, as a bad import could
        board._write("UPDATE work_tasks SET depends_on = ? WHERE id = 'design'", ('["docs"]',))
    d = dispatcher(stores)
    run = run_to_stop(d, start={"graph": "task-dag-execute.json", "run_id": "cyc", "dry_run": False,
                                "inputs": {"parent_task_id": "epic"}})
    assert (run.status, run.final_node) == ("ABORTED", "dag_cycle")
    cycle = d.store_factory().steps("cyc")[0].output
    assert cycle["cycle"] == ["api", "design", "docs", "ui"]
    with stores["work"]() as board:
        assert {board.get_task(t)["status"] for t in ("design", "api", "ui", "docs")} == {"ready"}
    for run_id, inputs in (("nop", {"parent_task_id": "nope"}), ("leaf", {"parent_task_id": "unrelated"}),
                           ("none", {})):
        run = run_to_stop(d, start={"graph": "task-dag-execute.json", "run_id": run_id, "inputs": inputs})
        assert (run.status, run.final_node) == ("ABORTED", "dag_unreadable")


def test_without_a_task_board_a_dag_check_is_blocked_never_a_pass():
    executor = OpsExecutor(StubExecutor(), OpsContext(), dry_run=False)
    result = executor.execute(NodeRequest(run_id="r", node_id="plan_waves", kind="script", round_num=1,
                                          check="task_dag_plan", inputs={"parent_task_id": "epic"}))
    assert (result.verdict, result.output["error"]) == ("BLOCKED", "no task board on this server")
    other = executor.execute(NodeRequest(run_id="r", node_id="gate", kind="script", round_num=1, check="repo_gate"))
    assert other.output == {"check": "repo_gate", "stub": True}  # every other check goes to the executor it wraps


class Crashing:
    """A worker that fails as a provider that cannot be reached does."""

    def __init__(self, error="the provider could not be reached (timeout)"):
        self.error = error

    def execute(self, request):
        if request.kind == "worker":
            return NodeResult("crash", None, {"error": self.error})
        return StubExecutor().execute(request)


def _failed_run(stores, run_id="victim", error="the provider could not be reached (timeout)"):
    data = starter("research-synthesize-loop")
    with stores["runs"]() as store:
        crash = Crashing(error)
        receipt = run_graph(data, store, Executors(crash, crash, crash), StaticArtifact(()), run_id=run_id)
    assert receipt["status"] == "FAILED"


def test_error_recovery_classifies_a_transient_failure_resumes_it_and_verifies_the_recovered_run(stores):
    _failed_run(stores)
    d = dispatcher(stores)
    run = run_to_stop(d, start={"graph": "error-recovery.json", "run_id": "rec-1", "dry_run": False,
                                "inputs": {"failed_run_id": "victim", "wait_seconds": "20"}})
    assert (run.status, run.final_node) == ("DELIVERED", "recovered")
    steps = {s.node_id: s.output for s in d.store_factory().steps("rec-1")}
    assert steps["classify_failure"]["failure_mode"] == "transient_network"
    assert (steps["recovery_attempt"]["action"], steps["recovery_attempt"]["applied"]) == ("resume", True)
    assert steps["verify_recovery"]["status"] == "DELIVERED"
    with d.store_factory() as store:
        assert store.get_run("victim").status == "DELIVERED"


def test_resume_sets_running_before_resumed_event_and_verify_reads_events_first(stores):
    """Regression for the non-atomic resume race: a poller must never pair a new `resumed` event with stale FAILED."""
    from loop_engine.operational import OpsExecutor

    _failed_run(stores)
    order: list[str] = []

    class _TracingStore:
        def __init__(self, inner):
            self._inner = inner

        def __getattr__(self, name):
            return getattr(self._inner, name)

        def set_run_status(self, run_id, status, *args, **kwargs):
            order.append(f"status:{status}")
            return self._inner.set_run_status(run_id, status, *args, **kwargs)

        def record_event(self, run_id, kind, *args, **kwargs):
            order.append(f"event:{kind}")
            return self._inner.record_event(run_id, kind, *args, **kwargs)

        def events(self, run_id):
            order.append("read:events")
            return self._inner.events(run_id)

        def get_run(self, run_id):
            order.append("read:run")
            return self._inner.get_run(run_id)

    data = starter("research-synthesize-loop")
    with stores["runs"]() as inner:
        stub = StubExecutor()
        run_graph(data, _TracingStore(inner), Executors(stub, stub, stub), StaticArtifact(()),
                  run_id="victim", resume=True)
    assert order.index("status:RUNNING") < order.index("event:resumed")

    # Verify _recovery_verify polls events before get_run.
    with stores["runs"]() as inner:
        victim = inner.get_run("victim")
        assert victim is not None and victim.status == "DELIVERED"

    def _tracing_factory():
        inner = stores["runs"]()
        class _Ctx(_TracingStore):
            def close(self):
                inner.close()
        return _Ctx(inner)

    class _VerifyCtx:
        store_factory = staticmethod(_tracing_factory)
        work_factory = None
        workbench_factory = None
        facts_factory = None
        dispatcher = None
        sleep = staticmethod(lambda _s: None)

    from loop_engine.providers import NodeRequest

    with stores["runs"]() as s:
        s.create_run("rec-order", "error-recovery/v1", "0" * 64, {}, dry_run=False)
        s.record_step("rec-order", 0, "recovery_attempt", 1, "ok", "PASS",
                      {"check": "recovery_attempt", "action": "resume", "attempt_run_id": "victim", "events_before": 0},
                      "1" * 64)
    # Reset order and invoke _recovery_verify directly.
    order.clear()
    ops = OpsExecutor(StubExecutor(), _VerifyCtx(), dry_run=False)
    res = ops.execute(NodeRequest(
        run_id="rec-order", node_id="verify_recovery", kind="script", round_num=1,
        check="recovery_verify", inputs={"wait_seconds": "1"},
    ))
    assert res.verdict == "PASS"
    assert order.index("read:events") < order.index("read:run")


def test_recovery_verify_ignores_reclaim_freed_until_resumed_event(stores):
    """Expired-lease reclaim writes `reclaim_freed` while status is still FAILED; verify must wait for `resumed`."""
    from loop_engine.operational import OpsExecutor
    from loop_engine.providers import NodeRequest

    _failed_run(stores, run_id="victim-expired")
    with stores["runs"]() as s:
        events_before = len(s.events("victim-expired"))
        # Simulate reclaim_expired_leases() writing reclaim_freed while victim is still FAILED.
        s.record_event("victim-expired", "reclaim_freed", {"reason": "expired_lease"})
        s.create_run("rec-reclaim", "error-recovery/v1", "0" * 64, {}, dry_run=False)
        s.record_step(
            "rec-reclaim", 0, "recovery_attempt", 1, "ok", "PASS",
            {"check": "recovery_attempt", "action": "resume", "attempt_run_id": "victim-expired",
             "events_before": events_before},
            "2" * 64,
        )

    polls = {"n": 0}

    def _on_sleep(_sec: float) -> None:
        polls["n"] += 1
        if polls["n"] == 1:
            with stores["runs"]() as s:
                s.set_run_status("victim-expired", "RUNNING")
                s.record_event("victim-expired", "resumed", {"resumed": True})
                s.set_run_status("victim-expired", "DELIVERED", final_node="done", outcome="ok")

    class _Ctx:
        store_factory = staticmethod(stores["runs"])
        work_factory = None
        workbench_factory = None
        facts_factory = None
        dispatcher = None
        sleep = staticmethod(_on_sleep)

    ops = OpsExecutor(StubExecutor(), _Ctx(), dry_run=False)
    res = ops.execute(NodeRequest(
        run_id="rec-reclaim", node_id="verify_recovery", kind="script", round_num=1,
        check="recovery_verify", inputs={"wait_seconds": "2"},
    ))
    assert res.verdict == "PASS"
    assert res.output["status"] == "DELIVERED"
    assert polls["n"] == 1


def test_error_recovery_stress_ten_consecutive_runs(stores):
    d = dispatcher(stores)
    for i in range(10):
        victim_id = f"victim-stress-{i}"
        rec_id = f"rec-stress-{i}"
        _failed_run(stores, run_id=victim_id)
        run = run_to_stop(d, start={"graph": "error-recovery.json", "run_id": rec_id, "dry_run": False,
                                    "inputs": {"failed_run_id": victim_id, "wait_seconds": "20"}})
        assert (run.status, run.final_node) == ("DELIVERED", "recovered"), f"iteration {i}: {run.status}/{run.final_node}"
        with d.store_factory() as store:
            assert store.get_run(victim_id).status == "DELIVERED"


def test_error_recovery_escalates_a_judge_failure_and_restarts_only_with_approval(stores):
    data = starter("research-synthesize-loop")

    class Failing:
        def execute(self, request):
            if request.kind == "judge":
                return NodeResult("ok", "FAIL", {"verdict": "FAIL", "findings": [], "feedback_for_builder": "no",
                                                 "reviewed_diff_sha256": request.reviewed_diff_sha256})
            return StubExecutor().execute(request)

    with stores["runs"]() as store:
        fail = Failing()
        receipt = run_graph(data, store, Executors(fail, fail, fail), StaticArtifact(()), run_id="judged")
        while receipt["status"] == "PAUSED_ASK":
            store.answer_ask("judged", "NO")
            receipt = run_graph(data, store, Executors(fail, fail, fail), StaticArtifact(()), run_id="judged",
                                resume=True)
    assert receipt["status"] == "ABORTED"
    d = dispatcher(stores)
    run = run_to_stop(d, start={"graph": "error-recovery.json", "run_id": "rec-2", "dry_run": False,
                                "inputs": {"failed_run_id": "judged"}})
    assert (run.status, run.final_node) == ("PAUSED_ASK", "owner_gate")
    assert {s.node_id: s.output for s in d.store_factory().steps("rec-2")}["classify_failure"]["failure_mode"] == (
        "judge_fail")
    with d.store_factory() as store:
        assert store.get_run("rec-2-attempt-1") is None  # nothing restarted before a person approved
    run = run_to_stop(d, resume="rec-2", answer="YES")
    with d.store_factory() as store:
        restarted = store.get_run("rec-2-attempt-1")
    assert restarted is not None and restarted.graph_id == "research-synthesize-loop/v1"
    assert restarted.inputs == {} and run.status in ("DELIVERED", "PAUSED_ASK")
    run = run_to_stop(d, start={"graph": "error-recovery.json", "run_id": "rec-3", "dry_run": False,
                                "inputs": {"failed_run_id": "judged"}})
    run = run_to_stop(d, resume="rec-3", answer="NO")
    assert (run.status, run.final_node) == ("ABORTED", "recovery_dismissed")


def test_error_recovery_needs_a_failed_run_and_a_dry_run_starts_nothing(stores):
    _failed_run(stores)
    d = dispatcher(stores)
    for run_id, inputs, final in (("r-none", {}, "run_not_found"), ("r-self", {"failed_run_id": "r-self"}, "run_not_found"),
                                  ("r-miss", {"failed_run_id": "ghost"}, "run_not_found")):
        run = run_to_stop(d, start={"graph": "error-recovery.json", "run_id": run_id, "inputs": inputs})
        assert (run.status, run.final_node) == ("ABORTED", final)
    run = run_to_stop(d, start={"graph": "error-recovery.json", "run_id": "r-dry", "inputs": {"failed_run_id": "victim"}})
    assert run.status == "DELIVERED"
    attempt = next(s.output for s in d.store_factory().steps("r-dry") if s.node_id == "recovery_attempt")
    assert attempt["applied"] is False
    with d.store_factory() as store:
        assert store.get_run("victim").status == "FAILED"  # a dry recovery resumed nothing
    with d.store_factory() as store:
        ok = store.get_run("r-dry")
    run = run_to_stop(d, start={"graph": "error-recovery.json", "run_id": "r-ok", "inputs": {"failed_run_id": ok.run_id}})
    assert (run.status, run.final_node) == ("ABORTED", "nothing_to_recover")


class _Run:
    def __init__(self, status, receipt=None, final_node=None):
        self.status, self.receipt, self.final_node = status, receipt or {}, final_node


class _Step:
    def __init__(self, node_id, verdict=None, output=None, status="ok"):
        self.node_id, self.verdict, self.output, self.status = node_id, verdict, output or {}, status


@pytest.mark.parametrize("run, steps, events, mode", [
    (_Run("UNKNOWN"), [], [], "lease_expired"),
    (_Run("FAILED"), [], [{"kind": "reclaim_freed", "body": {"reason": "lease_expired"}}], "lease_expired"),
    (_Run("FAILED"), [_Step("w", output={"error": "the policy gate refused the call (daily_tokens)"}, status="crash")],
     [], "policy_blocked"),
    (_Run("FAILED", {"error": "worker 'w' ended crash"}), [_Step("w", output={"error": "the provider answered HTTP 503"})],
     [], "transient_network"),
    (_Run("FAILED"), [_Step("w", status="timeout")], [], "transient_network"),
    (_Run("ABORTED", final_node="not_feasible"), [_Step("risk", "FAIL", {"judge": "plan_risk"})], [], "judge_fail"),
    (_Run("FAILED"), [_Step("w", output={"error": "something else"})], [], "unknown"),
])
def test_a_failure_is_classified_by_its_events_steps_and_receipt(run, steps, events, mode):
    assert classify_failure(run, steps, events)[0] == mode


def _facts(stores, *rows):
    with stores["facts"]() as facts:
        for subject, obj, grade, kind, valid_from in rows:
            facts.assert_fact({"subject": subject, "predicate": "status", "object": obj, "trust_grade": grade,
                               "evidence_kind": kind, "evidence_ref": "probe:kubectl", "evidence_sha256": SHA,
                               "valid_from": valid_from}, actor="api")


def test_contradiction_resolve_drafts_then_supersedes_only_after_a_person_approves(stores):
    _facts(stores, ("svc:hub-mcp", "healthy", "measured_live", "probe", "2026-12-06T10:00:00Z"),
           ("svc:hub-mcp", "degraded", "sourced", "doc", "2026-12-06T11:00:00Z"),
           ("host:node-b", "ready", "measured_live", "probe", "2026-12-05T10:00:00Z"),
           ("host:node-b", "down", "measured_live", "probe", "2026-12-06T09:00:00Z"))
    d = dispatcher(stores)
    run = run_to_stop(d, start={"graph": "contradiction-resolve.json", "run_id": "kg-1", "dry_run": False})
    assert (run.status, run.final_node) == ("PAUSED_ASK", "owner_approval")
    steps = {s.node_id: s.output for s in d.store_factory().steps("kg-1")}
    assert steps["pull_conflicts"]["contradictions"] == 2
    plan = {p["subject"]: p["keep_object"] for p in steps["draft_resolution"]["plan"]}
    assert plan == {"svc:hub-mcp": "healthy", "host:node-b": "down"}  # grade first, then the newest valid_from
    with stores["facts"]() as facts:
        assert len(facts.all_facts()) == 4 and all(f["active"] for f in facts.all_facts())  # nothing changed yet
    run = run_to_stop(d, resume="kg-1", answer="YES")
    assert (run.status, run.final_node) == ("DELIVERED", "resolved")
    from loop_engine.graph_analyze import contradictions

    with stores["facts"]() as facts:
        rows = facts.all_facts()
        assert contradictions(rows) == []
        added = [f for f in rows if f["source_run_id"] == "kg-1" and f["evidence_kind"] == "inferred"]
        assert len(added) == 2 and {f["actor"] for f in added} == {"loop-engine"}
        assert {(f["trust_grade"], f["evidence_kind"], f["evidence_ref"]) for f in added} == {
            ("inferred", "inferred", "run:kg-1")}
        assert {f["object"] for f in rows if f["active"] and f["subject"] == "svc:hub-mcp"} == {"healthy"}


def test_a_plan_the_facts_changed_under_is_never_applied_and_a_rejection_changes_nothing(stores):
    _facts(stores, ("svc:hub-mcp", "healthy", "measured_live", "probe", "2026-12-06T10:00:00Z"),
           ("svc:hub-mcp", "degraded", "sourced", "doc", "2026-12-06T11:00:00Z"))
    d = dispatcher(stores)
    run_to_stop(d, start={"graph": "contradiction-resolve.json", "run_id": "kg-2", "dry_run": False})
    _facts(stores, ("svc:hub-mcp", "unknown", "measured_live", "probe", "2026-12-06T11:30:00Z"))  # after approval's draft
    run = run_to_stop(d, resume="kg-2", answer="YES")
    assert (run.status, run.final_node) == ("PAUSED_ASK", "owner_approval")  # drafted again, asked again
    applied = [s.output for s in d.store_factory().steps("kg-2") if s.node_id == "apply_resolution"]
    assert applied[0]["reason"].startswith("the facts changed")
    with stores["facts"]() as facts:
        assert not any(f["source_run_id"] == "kg-2" for f in facts.all_facts())
    run = run_to_stop(d, resume="kg-2", answer="NO")
    assert (run.status, run.final_node) == ("ABORTED", "resolution_rejected")
    with stores["facts"]() as facts:
        assert len([f for f in facts.all_facts() if f["predicate"] == "status"]) == 3
    quiet = run_to_stop(d, start={"graph": "contradiction-resolve.json", "run_id": "kg-3",
                                  "inputs": {"subject": "host:none"}})
    assert (quiet.status, quiet.final_node) == ("DELIVERED", "nothing_to_resolve")


def test_a_dry_contradiction_run_applies_nothing_even_when_approved(stores):
    _facts(stores, ("svc:hub-mcp", "healthy", "measured_live", "probe", "2026-12-06T10:00:00Z"),
           ("svc:hub-mcp", "degraded", "measured_live", "probe", "2026-12-06T10:00:00Z"))
    d = dispatcher(stores, live=False)
    run_to_stop(d, start={"graph": "contradiction-resolve.json", "run_id": "kg-dry"})
    run = run_to_stop(d, resume="kg-dry", answer="YES")
    assert run.status == "DELIVERED"
    steps = {s.node_id: (s.verdict, s.output) for s in d.store_factory().steps("kg-dry")}
    assert steps["evaluate_provenance"][0] == "FAIL" and steps["evaluate_provenance"][1]["ties"] == 1  # a tie, flagged
    assert steps["apply_resolution"][1]["applied"] is False and len(steps["apply_resolution"][1]["would_supersede"]) == 1
    with stores["facts"]() as facts:  # the two facts and, the run being delivered, its own receipt facts only
        assert [f["predicate"] for f in facts.all_facts() if f["subject"] == "svc:hub-mcp"] == ["status", "status"]
        assert all(f["active"] for f in facts.all_facts())


def test_decide_ranks_grade_then_validity_then_an_open_window():
    facts = {"rf-1": {"fact_id": "rf-1", "object": "a", "trust_grade": "sourced", "valid_from": "2026-12-06T10:00:00+00:00",
                      "valid_to": None, "recorded_at": "2026-12-06T10:00:00+00:00"},
             "rf-2": {"fact_id": "rf-2", "object": "b", "trust_grade": "sourced", "valid_from": "2026-12-06T10:00:00+00:00",
                      "valid_to": "2027-01-01T00:00:00+00:00", "recorded_at": "2026-12-06T12:00:00+00:00"}}
    conflict = {"subject": "svc:x", "predicate": "status", "facts": [{"fact_id": "rf-1"}, {"fact_id": "rf-2"}]}
    assert decide(conflict, facts)["keep_fact_id"] == "rf-1" and decide(conflict, facts)["tie"] is False


# --- the scheduler -------------------------------------------------------------------------------------------------------


def test_a_schedule_is_checked_and_names_a_graph_that_is_there(factory, stores):
    clock = Clock()
    d = dispatcher(stores, live=False)
    scheduler = Scheduler(factory, d, clock=clock)
    with factory() as store:
        made = scheduler.create(store, {"name": "Nightly contradictions", "graph_id": "contradiction-resolve/v1",
                                        "interval_seconds": 86400, "enabled": True,
                                        "payload": {"inputs": {"subject": "svc:hub-mcp"}}}, actor="web:jon")
        assert made["schedule_id"].startswith("sch-") and made["graph_id"] == "contradiction-resolve.json"
        assert made["payload"] == {"inputs": {"subject": "svc:hub-mcp"}, "dry_run": True}
        assert made["next_run_at"] == (NOW + datetime.timedelta(days=1)).isoformat(timespec="microseconds")
        off = scheduler.create(store, {"name": "Eval", "graph_id": "scheduled-eval-loop.json", "interval_seconds": 60})
        assert (off["enabled"], off["next_run_at"], off["created_by"]) == (False, None, "api")
        for bad, rule in (({"name": "x", "graph_id": "nope.json", "interval_seconds": 60}, "no valid graph"),
                          ({"name": "x", "graph_id": "../graphs/x.json", "interval_seconds": 60}, "no valid graph"),
                          ({"name": "x", "graph_id": "error-recovery.json", "interval_seconds": 59}, "interval"),
                          ({"name": "x", "graph_id": "error-recovery.json", "interval_seconds": 604801}, "interval"),
                          ({"name": "x", "graph_id": "error-recovery.json", "interval_seconds": 60,
                            "payload": {"inputs": {"token": "sk-" + "a" * 30}}}, "key"),
                          ({"name": "x", "graph_id": "error-recovery.json", "interval_seconds": 60,
                            "payload": {"inputs": {"password": "hunter2"}}}, "key"),
                          ({"name": "x", "graph_id": "error-recovery.json", "interval_seconds": 60,
                            "payload": {"inputs": {"api_key": "short"}}}, "key"),
                          ({"name": "x", "graph_id": "error-recovery.json", "interval_seconds": 60,
                            "payload": {"inputs": {"db_dsn": "local"}}}, "key"),
                          ({"name": "x", "graph_id": "error-recovery.json", "interval_seconds": 60,
                            "payload": {"inputs": {"note": "sk-" + "a" * 30}}}, "key"),
                          ({"name": "x", "graph_id": "error-recovery.json", "interval_seconds": 60,
                            "payload": {"secret": "x"}}, "payload"),
                          ({"name": "x", "graph_id": "error-recovery.json", "interval_seconds": 60,
                            "agent_id": "ghost"}, "agent"),
                          ({"graph_id": "error-recovery.json", "interval_seconds": 60}, "names name")):
            with pytest.raises(WorkbenchInvalid, match=rule):
                scheduler.create(store, bad)
        clock.advance(10)
        paused = scheduler.update(store, made["schedule_id"], {"enabled": False})
        assert (paused["enabled"], paused["next_run_at"]) == (False, None)
        moved = scheduler.update(store, made["schedule_id"], {"enabled": True, "interval_seconds": 3600})
        assert moved["next_run_at"] == (NOW + datetime.timedelta(seconds=3610)).isoformat(timespec="microseconds")
        assert [c["op"] for c in store.list_changes(entity_kind="schedule", entity_id=made["schedule_id"])["changes"]] == [
            "updated", "updated", "created"]
        assert scheduler.delete(store, made["schedule_id"]) == {"deleted": True, "schedule_id": made["schedule_id"]}
        with pytest.raises(WorkbenchNotFound):
            scheduler.get(store, made["schedule_id"])
        assert check_payload({}) == {"inputs": {}, "dry_run": True}


def test_a_due_trigger_fires_once_even_when_two_ticks_race_for_it(factory, stores):
    clock = Clock()
    d = dispatcher(stores, live=False)
    with factory() as store:
        made = Scheduler(factory, d, clock=clock).create(store, {
            "name": "Recover nightly", "graph_id": "error-recovery.json", "interval_seconds": 60, "enabled": True,
            "payload": {"inputs": {"failed_run_id": "ghost"}}})
    clock.advance(61)
    ticks = [Scheduler(factory, d, clock=clock, quiet=True) for _ in range(4)]  # four servers on one database
    started: list = []
    barrier = threading.Barrier(len(ticks))

    def tick(s):
        barrier.wait()
        started.extend(s.tick())

    threads = [threading.Thread(target=tick, args=(s,)) for s in ticks]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    d.join(30)
    assert started == [firing_run_id(made["schedule_id"], clock())]
    with factory() as store:
        after = Scheduler().get(store, made["schedule_id"])
    assert after["last_run_id"] == started[0] and after["last_error"] is None
    assert after["next_run_at"] == (clock() + datetime.timedelta(seconds=60)).isoformat(timespec="microseconds")
    with d.store_factory() as store:
        assert store.get_run(started[0]).inputs == {"failed_run_id": "ghost"}
    assert ticks[0].tick() == []  # not due again until next_run_at


def test_a_claim_is_compare_and_set_on_next_run_at(factory, stores):
    clock = Clock()
    d = dispatcher(stores, live=False)
    with factory() as store:
        made = Scheduler(factory, d, clock=clock).create(store, {
            "name": "x", "graph_id": "error-recovery.json", "interval_seconds": 60, "enabled": True})
        row = store._rows("SELECT * FROM scheduled_triggers", ())[0]
        clock.advance(61)
        assert Scheduler(factory, d, clock=clock).claim(store, row, clock()) is True
        assert Scheduler(factory, d, clock=clock).claim(store, row, clock()) is False  # the value read has moved on
        assert made["schedule_id"] == row["schedule_id"]


def test_a_refused_start_is_kept_in_last_error_and_run_now_runs_while_the_scheduler_is_off(factory, stores):
    clock = Clock()
    d = dispatcher(stores, live=False)
    scheduler = Scheduler(factory, d, clock=clock)
    with factory() as store:
        live = scheduler.create(store, {"name": "live", "graph_id": "error-recovery.json", "interval_seconds": 60,
                                        "enabled": True, "payload": {"dry_run": False}})
        dry = scheduler.create(store, {"name": "dry", "graph_id": "task-dag-execute.json", "interval_seconds": 600})
    clock.advance(60)
    assert scheduler.tick() == []
    with factory() as store:
        refused = scheduler.get(store, live["schedule_id"])
        assert refused["last_error"].startswith("403: this server starts dry runs only")
        assert refused["last_run_id"] is None
        with pytest.raises(DispatchRefused):
            scheduler.trigger(store, live["schedule_id"])
        now = scheduler.trigger(store, dry["schedule_id"], actor="web:jon")
        assert now["status"] == "RUNNING" and now["schedule"]["last_run_id"] == now["run_id"]
        assert now["schedule"]["next_run_at"] is None and scheduler.enabled is False
        change = store.list_changes(entity_kind="schedule", entity_id=dry["schedule_id"])["changes"][0]
        assert (change["op"], change["actor"]) == ("executed", "web:jon")
    d.join(30)


def test_the_scheduler_is_off_by_default_and_its_thread_starts_due_runs_when_on(stores):
    assert enabled_from_env(False, {}) is False and enabled_from_env(False, {"LOOP_ENGINE_ENABLE_SCHEDULER": "1"})
    assert enabled_from_env(True, {}) is True
    with pytest.raises(ValueError):
        Scheduler(None, None, enabled=True)
    d = dispatcher(stores, live=False)
    clock = Clock()
    scheduler = Scheduler(stores["wb"], d, enabled=True, tick_seconds=1, clock=clock, quiet=True)
    with stores["wb"]() as store:
        made = scheduler.create(store, {"name": "x", "graph_id": "contradiction-resolve.json", "interval_seconds": 60,
                                        "enabled": True})
    clock.advance(61)
    scheduler.start()
    try:
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            with stores["wb"]() as store:
                if scheduler.get(store, made["schedule_id"])["last_run_id"]:
                    break
            time.sleep(0.1)
    finally:
        scheduler.stop()
    d.join(30)
    with stores["wb"]() as store:
        last = scheduler.get(store, made["schedule_id"])["last_run_id"]
    with d.store_factory() as store:
        assert store.get_run(last).status == "DELIVERED"  # no facts, no contradiction: nothing_to_resolve


@pytest.fixture
def serve():
    servers = []

    def start(stores, **options):
        server = api.make_server(stores["runs"], "127.0.0.1", 0, TOKEN, quiet=options.pop("quiet", True),
                                 workbench_factory=stores["wb"], **options)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], TOKEN)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def test_the_schedule_routes_create_change_run_now_and_delete_through_serve(serve, stores, capsys):
    d = dispatcher(stores, live=False)
    call = serve(stores, dispatcher=d, quiet=False)
    status, body, _ = call("GET", "/workbench/schedules")
    assert status == 200 and body == {"scheduler_enabled": False, "tick_seconds": 15, "dispatch_enabled": True,
                                      "schedules": [], "count": 0}
    actor = {"X-Central-Hub-Actor": "web:jon"}
    status, made, headers = call("POST", "/workbench/schedules", {
        "name": "Contradictions", "graph_id": "contradiction-resolve.json", "interval_seconds": 3600}, headers=actor)
    sid = made["schedule"]["schedule_id"]
    assert status == 201 and headers["Location"] == f"/workbench/schedules/{sid}"
    assert made["schedule"]["created_by"] == "web:jon"
    status, body, _ = call("PATCH", f"/workbench/schedules/{sid}", {"enabled": True})
    assert status == 200 and body["schedule"]["enabled"] is True and body["schedule"]["next_run_at"]
    status, body, _ = call("POST", f"/workbench/schedules/{sid}/trigger", {})
    assert status == 202 and body["status"] == "RUNNING" and body["run_id"].startswith(f"{sid}-")
    d.join(30)
    detail = call("GET", f"/runs/{body['run_id']}")[1]
    assert detail["run"]["status"] == "DELIVERED", detail
    for method, path, sent, code in (
            ("POST", "/workbench/schedules", {"name": "x", "graph_id": "nope.json", "interval_seconds": 60}, 400),
            ("POST", "/workbench/schedules", {"name": "x", "graph_id": "error-recovery.json", "interval_seconds": 60,
                                              "extra": 1}, 400),
            ("PATCH", "/workbench/schedules/sch-ffffffffffffffff", {"enabled": True}, 404),
            ("PATCH", "/workbench/schedules/not-an-id", {"enabled": True}, 400),
            ("POST", f"/workbench/schedules/{sid}/trigger", {"x": 1}, 400),
            ("PUT", f"/workbench/schedules/{sid}", {}, 405),
            ("GET", "/workbench/schedules?x=1", None, 400),
            ("POST", f"/workbench/schedules/{sid}/fire", {}, 404)):
        assert call(method, path, sent)[0] == code, (method, path)
    assert call("DELETE", f"/workbench/schedules/{sid}")[:2] == (200, {"deleted": True, "schedule_id": sid})
    assert call("GET", "/workbench/schedules")[1]["count"] == 0
    assert call("GET", "/workbench/schedules", headers={"Authorization": "Bearer wrong"})[0] == 401
    log = capsys.readouterr().err
    assert "/workbench/schedules/*/trigger" in log and sid not in log
    assert call("GET", "/workbench/changes?kind=schedule")[1]["count"] == 4  # created, updated, executed, deleted


def test_without_graphs_dir_a_schedule_cannot_be_made_and_the_list_says_so(serve, stores):
    call = serve(stores)
    status, body, _ = call("GET", "/workbench/schedules")
    assert status == 200 and (body["scheduler_enabled"], body["dispatch_enabled"]) == (False, False)
    status, body, _ = call("POST", "/workbench/schedules", {"name": "x", "graph_id": "error-recovery.json",
                                                            "interval_seconds": 60})
    assert status == 503 and "--graphs-dir" in body["error"]


def test_serve_refuses_the_scheduler_without_graphs_dir(tmp_path, capsys):
    db = str(tmp_path / "s.sqlite")
    CheckpointStore(db).close()
    assert main(["serve", "--db", db, "--port", "0", "--enable-scheduler"]) == 2
    assert "--enable-scheduler" in capsys.readouterr().err
    assert main(["serve", "--db", db, "--port", "0", "--graphs-dir", str(GRAPHS_DIR), "--scheduler-tick-seconds", "0"]) == 2


def test_the_schema_file_and_hub_mcp_s_copy_are_the_same():
    engine = (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8")
    copy = (SERVICE.parent / "mcp" / "tests" / "loop_schema.sql").read_text(encoding="utf-8")
    assert copy.split("\n", 2)[2] == engine and "scheduled_triggers" in engine
    assert json.loads((SERVICE.parent / "web" / "tests" / "fixtures" / "loop-graphs" / "task-dag-execute.json")
                      .read_text(encoding="utf-8"))["entry"] == "plan_waves"
