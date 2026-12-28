"""Spec 0019: the append-only checkpoint store, its recovery frontier, steer and ask, and its parity with the
PostgreSQL schema file."""

import re
import sqlite3

import pytest
from conftest import SERVICE

from loop_engine.checkpoint import CheckpointError, CheckpointStore
from loop_engine.policy_gate import SqliteUsageLedger
from loop_engine.rag_store import SqliteRagStore
from loop_engine.runtime_facts import SqliteRuntimeFactsStore
from loop_engine.signals import SqliteSignalStore
from loop_engine.synergy import SqliteSynergyStore
from loop_engine.work_store import SqliteWorkStore
from loop_engine.workbench import SqliteWorkbenchStore

SHA = "a" * 64
SHA2 = "b" * 64
PG_SCHEMA = SERVICE / "sql" / "loop_schema.sql"


@pytest.fixture
def store():
    with CheckpointStore() as s:
        s.create_run("r1", "pr-review-loop/v1", SHA, {"task": "t"})
        yield s


def step(store, index, node, verdict=None, status="ok", next_node=None, round_num=1):
    return store.record_step(
        "r1", index, node, round_num, status, verdict, {"n": index}, SHA2, 3, 2, next_node=next_node
    )


def test_create_and_read_a_run(store):
    run = store.get_run("r1")
    assert (run.graph_id, run.graph_sha256, run.inputs, run.status) == (
        "pr-review-loop/v1",
        SHA,
        {"task": "t"},
        "RUNNING",
    )
    assert store.get_run("nope") is None
    assert [e["kind"] for e in store.events("r1")] == ["created"]


@pytest.mark.parametrize(
    "run_id,sha,inputs",
    [
        ("r1", SHA, {}),
        ("", SHA, {}),
        ("-x", SHA, {}),
        ("a b", SHA, {}),
        ("r2", "A" * 64, {}),
        ("r2", "a", {}),
        ("r2", SHA, []),
    ],
)
def test_create_run_refuses(store, run_id, sha, inputs):
    with pytest.raises(CheckpointError):
        store.create_run(run_id, "g/v1", sha, inputs)


def test_steps_are_append_only(store):
    step(store, 0, "build", next_node="gate")
    with pytest.raises(sqlite3.DatabaseError, match="append-only"):
        store._db.execute("UPDATE steps SET verdict = 'PASS'")
    with pytest.raises(sqlite3.DatabaseError, match="append-only"):
        store._db.execute("DELETE FROM steps")
    with pytest.raises(sqlite3.DatabaseError, match="append-only"):
        store._db.execute("UPDATE events SET kind = 'steer'")
    with pytest.raises(sqlite3.DatabaseError, match="append-only"):
        store._db.execute("DELETE FROM events")
    assert len(store.steps("r1")) == 1


@pytest.mark.parametrize(
    "change",
    [
        {"status": "done"},
        {"verdict": "MAYBE"},
        {"receipt_sha256": "x"},
        {"reviewed_diff_sha256": "ABC"},
    ],
)
def test_record_step_refuses_bad_values(store, change):
    args = {"status": "ok", "verdict": None, "receipt_sha256": SHA2, "reviewed_diff_sha256": None, **change}
    with pytest.raises(CheckpointError):
        store.record_step(
            "r1",
            0,
            "build",
            1,
            args["status"],
            args["verdict"],
            {},
            args["receipt_sha256"],
            reviewed_diff_sha256=args["reviewed_diff_sha256"],
        )


def test_record_step_needs_a_run(store):
    with pytest.raises(CheckpointError):
        store.record_step("nope", 0, "build", 1, "ok", None, {}, SHA2)


def test_frontier_of_a_new_run_is_the_entry(store):
    frontier = store.load_frontier("r1")
    assert (frontier.completed, frontier.next_step_index, frontier.next_node) == ([], 0, None)


def test_frontier_skips_unsettled_rows_and_keeps_the_latest_settled_one(store):
    step(store, 0, "build", next_node="gate")
    step(store, 1, "gate", "PASS", next_node="risk")
    step(store, 2, "build", status="crash")  # a worker crash: unsettled
    frontier = store.load_frontier("r1")
    assert [s.node_id for s in frontier.completed] == ["build", "gate"]
    assert (frontier.next_step_index, frontier.next_node) == (2, "risk")
    step(store, 2, "risk", "NO", next_node="base_panel")
    assert store.load_frontier("r1").next_node == "base_panel"
    assert len(store.steps("r1")) == 4  # every try stays in the log


def test_a_blocked_judge_is_settled_and_a_gap_stops_the_prefix(store):
    step(store, 0, "build", next_node="gate")
    step(store, 2, "code_review", "BLOCKED", status="crash", next_node="base_panel")  # finished before index 1
    frontier = store.load_frontier("r1")
    assert [s.step_index for s in frontier.completed] == [0, 2]
    assert frontier.next_step_index == 1
    assert frontier.settled()[2].verdict == "BLOCKED"


def test_steer_is_delivered_once_and_again_to_the_same_step(store):
    store.enqueue_steer("r1", "use the existing helper")
    store.enqueue_steer("r1", "keep the API")
    assert store.consume_steer("r1", 3) == ["use the existing helper", "keep the API"]
    assert store.consume_steer("r1", 3) == ["use the existing helper", "keep the API"]  # the same step, tried again
    assert store.consume_steer("r1", 5) == []
    store.enqueue_steer("r1", "later")
    assert store.consume_steer("r1", 5) == ["later"]
    with pytest.raises(sqlite3.DatabaseError, match="consumed once"):
        store._db.execute("UPDATE steer_inbox SET consumed_step_index = 9, consumed_at = 'x'")
    with pytest.raises(sqlite3.DatabaseError, match="append-only"):
        store._db.execute("DELETE FROM steer_inbox")


@pytest.mark.parametrize("message", ["", "x" * 4001, None])
def test_steer_refuses_bad_messages(store, message):
    with pytest.raises(CheckpointError):
        store.enqueue_steer("r1", message)


def test_ask_pauses_and_an_answer_is_kept_for_its_step(store):
    with pytest.raises(CheckpointError):
        store.answer_ask("r1", "YES")  # nothing asked yet
    store.pause_for_ask("r1", "escalate", "Approve?", 7)
    store.pause_for_ask("r1", "escalate", "Approve?", 7)  # asked again on resume: no second question
    assert store.get_run("r1").status == "PAUSED_ASK"
    assert [e["kind"] for e in store.events("r1")].count("ask") == 1
    assert store.pending_ask("r1")["step_index"] == 7
    assert store.answer_for("r1", 7) is None
    with pytest.raises(CheckpointError):
        store.answer_ask("r1", "maybe")
    store.answer_ask("r1", "NO")
    assert store.answer_for("r1", 7) == "NO"
    assert store.pending_ask("r1") is None
    with pytest.raises(CheckpointError):
        store.answer_ask("r1", "YES")


def test_a_delivered_run_is_final(store):
    store.set_run_status("r1", "DELIVERED", "deliver_pr", {"x": 1}, SHA2)
    with pytest.raises(CheckpointError):
        store.set_run_status("r1", "RUNNING")
    with pytest.raises(sqlite3.DatabaseError, match="final"):
        store._db.execute("UPDATE runs SET status = 'RUNNING'")
    with pytest.raises(sqlite3.DatabaseError):
        store._db.execute("DELETE FROM runs")
    assert store.get_run("r1").receipt == {"x": 1}


def test_a_runs_identity_never_changes(store):
    for column, value in (("graph_sha256", SHA2), ("inputs", "{}"), ("graph_id", "x/v1")):
        with pytest.raises(sqlite3.DatabaseError, match="identity"):
            store._db.execute(f"UPDATE runs SET {column} = ?", (value,))
    with pytest.raises(CheckpointError):
        store.set_run_status("r1", "DONE")


def test_checkpoints_survive_reopening(tmp_path):
    path = tmp_path / "c.sqlite"
    with CheckpointStore(path) as s:
        s.create_run("r1", "g/v1", SHA, {})
        s.record_step("r1", 0, "build", 1, "ok", None, {"a": 1}, SHA2, next_node="gate")
    with CheckpointStore(path) as s:
        frontier = s.load_frontier("r1")
        assert (frontier.next_step_index, frontier.next_node) == (1, "gate")
        assert frontier.completed[0].output == {"a": 1}


def _pg_columns() -> dict[str, list[str]]:
    tables = {}
    text = PG_SCHEMA.read_text(encoding="utf-8")
    for name, body in re.findall(r"CREATE TABLE (?:IF NOT EXISTS )?loop\.(\w+) \((.*?)\n\);", text, re.DOTALL):
        tables[name] = [m.group(1) for m in re.finditer(r"^\s+([a-z_0-9]+)\s+[A-Z]", body, re.MULTILINE)]
    # Spec 0028: columns added since a table's first release, appended in the file's order (idempotent IF NOT EXISTS).
    for name, body in re.findall(r"ALTER TABLE loop\.(\w+)\n((?:  ADD COLUMN IF NOT EXISTS .*\n)+)", text):
        for col in re.findall(r"ADD COLUMN IF NOT EXISTS (\w+)", body):
            if col not in tables[name]:
                tables[name].append(col)
    return tables


def test_sqlite_tables_match_the_postgres_schema_file(store):
    pg = _pg_columns()
    w49a_store_tables = {
        "agent_anti_resume", "agent_channel_bindings", "agent_governance_events",
        "agent_peer_reviews", "agent_stop_states", "canary_runs",
        "box_exec_audit", "capability_gaps", "harness_events", "harness_thread_acks",
        "intake_events", "intake_items", "loop_decision_cards", "loop_preferences",
        "ops_brief_candidates", "ops_brief_edges", "ops_brief_nodes", "pr_roti_records",
        "run_receipts", "step_timing_spans", "studio_room_history", "studio_room_layouts",
        "tool_mastery_cards", "trigger_events", "x_radar_items",
    }
    assert set(pg) == {
        "runs", "steps", "events", "steer_inbox", "usage_ledger", "rag_documents", "rag_chunks", "rag_retrievals",
        "workbench_agents", "workbench_providers", "workbench_models", "workbench_changes", "work_tasks", "work_events",
        "runtime_facts", "workbench_connectors", "workbench_plugins", "chat_threads", "chat_messages", "harness_workers",
        "harness_jobs", "ontology_meta", "ontology_kinds", "ontology_predicates", "box_executions", "box_events",
        "scheduled_triggers", "skill_sources", "box_templates", "effect_ledger",
        "agent_messages", "ontology_versions", "ontology_history",  # spec 0057, the checkpoint store's
        "connector_approvals",  # spec 0059, the workbench store's
        "operator_rules", "idea_ledger",  # spec 0125
        "studio_dashboards",  # spec 0080, the workbench store's
        "handoff_packets", "minted_ids", "synergy_sequences", "workspace_lease_events", "workspace_leases",  # spec 0082
        "signal_sources", "signals",  # Research & Signal Radar
    } | w49a_store_tables
    # Spec 0056's effect_ledger is the checkpoint store's, beside its runs. Spec 0032's usage ledger is the policy gate's, spec 0033's rag_* tables the retrieval store's, spec 0035's
    # workbench_* tables the workbench store's, spec 0039's work_* tables the task board's and spec 0041's runtime_facts
    # the runtime facts store's, not the checkpoint store's.
    with SqliteUsageLedger() as ledger, SqliteRagStore() as rag, SqliteWorkbenchStore() as wb, SqliteWorkStore() as work, \
            SqliteRuntimeFactsStore() as facts, SqliteSynergyStore() as synergy, SqliteSignalStore(seed_defaults=False) as sig:
        for table, columns in pg.items():
            if table in w49a_store_tables:
                continue
            db = (ledger._db if table == "usage_ledger" else rag._db if table.startswith("rag_")
                  else store._db if table in ("ontology_versions", "ontology_history")
                  else synergy._db if table in ("handoff_packets", "minted_ids", "synergy_sequences", "workspace_lease_events", "workspace_leases")
                  else sig._db if table in ("signal_sources", "signals")
                  else wb._db if table.startswith(("workbench_", "chat_", "harness_", "ontology_", "box_", "scheduled_", "skill_",
                                                   "connector_", "studio_", "operator_rules", "idea_ledger"))
                  else work._db if table.startswith("work_")
                  else facts._db if table == "runtime_facts" else store._db)
            sqlite_columns = [r[1] for r in db.execute(f"PRAGMA table_info({table})")]
            assert sqlite_columns == columns, table
