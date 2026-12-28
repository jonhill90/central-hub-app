"""Spec 0021: `loop-engine migrate` (sql/loop_schema.sql, safe to apply again) and `loop-engine emit-facts` (a finished
run's receipt as append-only SQL for the fact graph), on a real PostgreSQL 16 server (conftest's `pg_server`).
"""

import hashlib
import re
import threading

import psycopg
import pytest
from conftest import SERVICE, starter
from fakes import artifact, fakes

from loop_engine import facts_emit
from loop_engine.checkpoint import CheckpointStore
from loop_engine.cli import main
from loop_engine.pg_checkpoint import PgCheckpointStore, migrate
from loop_engine.runner import run_graph, sha256_hex

PR = starter("pr-review-loop")
FACTS_TABLES = (SERVICE / "tests" / "facts_db_tables.sql").read_text(encoding="utf-8")
ENV = "LOOP_ENGINE_TEST_DSN"


def q(dsn: str, sql: str, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        return con.execute(sql, params).fetchall()


def schema_objects(dsn: str) -> tuple:
    """Every table, index, function and trigger of schema loop, and its rows: what a second migration must keep."""
    return (
        q(dsn, "SELECT tablename FROM pg_tables WHERE schemaname = 'loop' ORDER BY 1"),
        q(dsn, "SELECT indexname FROM pg_indexes WHERE schemaname = 'loop' ORDER BY 1"),
        q(dsn, "SELECT proname FROM pg_proc WHERE pronamespace = 'loop'::regnamespace ORDER BY 1"),
        q(dsn, "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal "
               "AND tgrelid::regclass::text LIKE 'loop.%%' ORDER BY 1"),
    )


@pytest.fixture
def empty_db(pg_server):
    name = pg_server.fresh_db(schema=False)
    yield pg_server.dsn(name)
    pg_server.drop_db(name)


def delivered(store, run_id="emit-1"):
    _, _, _, ex = fakes(judges={"code_review": ["FAIL", "PASS"]})
    receipt = run_graph(PR, store, ex, artifact(("hosts/a",)), run_id=run_id, inputs={"brief": "b"})
    assert receipt["status"] == "DELIVERED"
    return receipt


def aborted(store, run_id="emit-abort-1"):
    _, _, _, ex = fakes(scripts={"gate": "FAIL"})
    receipt = run_graph(PR, store, ex, artifact(), run_id=run_id)
    assert (receipt["status"], receipt["final_node"]) == ("ABORTED", "gate_failed")
    return receipt


# --- migrate -----------------------------------------------------------------------------------------------------------


def test_migrate_runs_twice_on_postgres_16_and_keeps_every_row(empty_db, monkeypatch, capsys):
    monkeypatch.setenv(ENV, empty_db)
    assert main(["migrate", "--pg-dsn-env", ENV]) == 0
    assert "schema loop ready (agent_anti_resume, agent_channel_bindings, agent_governance_events, agent_messages, agent_peer_reviews, agent_stop_states, box_events, box_exec_audit, box_executions, box_templates, canary_runs, capability_gaps, chat_messages, chat_threads, connector_approvals, effect_ledger, events, handoff_packets, harness_events, harness_jobs, harness_thread_acks, harness_workers, idea_ledger, intake_events, intake_items, loop_decision_cards, loop_preferences, minted_ids, ontology_history, ontology_kinds, ontology_meta, ontology_predicates, ontology_versions, operator_rules, ops_brief_candidates, ops_brief_edges, ops_brief_nodes, pr_roti_records, rag_chunks, rag_documents, rag_retrievals, run_receipts, runs, runtime_facts, scheduled_triggers, signal_sources, signals, skill_sources, steer_inbox, step_timing_spans, steps, studio_dashboards, studio_room_history, studio_room_layouts, synergy_sequences, tool_mastery_cards, trigger_events, usage_ledger, work_events, work_tasks, workbench_agents, workbench_changes, workbench_connectors, workbench_models, workbench_plugins, workbench_providers, workspace_lease_events, workspace_leases, x_radar_items)" in capsys.readouterr().out
    first = schema_objects(empty_db)
    assert len(first[3]) == 38  # every trigger of the file; only the change trail (spec 0040) of the workbench has any;
    # spec 0041's runtime facts add two, spec 0043's chat messages two, spec 0046's box events two and spec 0056's effect
    # ledger three (compensated once, no delete, no truncate); spec 0057's agent messages three (acked once, no delete,
    # no truncate), ontology versions three (content fixed, no delete, no truncate) and ontology history two; spec
    # 0059's connector approvals three (moves once, no delete, no truncate)
    with PgCheckpointStore(empty_db) as store:
        receipt = delivered(store, "kept-1")
        store.create_run("kept-2", "g/v1", "a" * 64, {})
        store.enqueue_steer("kept-2", "still here after a migration")
    before = q(empty_db, "SELECT (SELECT count(*) FROM loop.runs), (SELECT count(*) FROM loop.steps), "
                         "(SELECT count(*) FROM loop.events), (SELECT count(*) FROM loop.steer_inbox)")
    for _ in range(2):
        assert main(["migrate", "--pg-dsn-env", ENV]) == 0
    assert capsys.readouterr().err == ""
    assert schema_objects(empty_db) == first
    assert q(empty_db, "SELECT (SELECT count(*) FROM loop.runs), (SELECT count(*) FROM loop.steps), "
                       "(SELECT count(*) FROM loop.events), (SELECT count(*) FROM loop.steer_inbox)") == before
    with PgCheckpointStore(empty_db) as store:
        assert store.get_run("kept-1").receipt == receipt
    # The triggers still refuse what they refused before the migrations.
    with pytest.raises(psycopg.Error, match="append-only"):
        q(empty_db, "DELETE FROM loop.steps")
    with pytest.raises(psycopg.Error, match="final"):
        q(empty_db, "UPDATE loop.runs SET status = 'RUNNING' WHERE run_id = 'kept-1'")


def test_migrate_applies_over_a_schema_applied_by_psql_or_the_old_way(pg_db, monkeypatch):
    """pg_db's schema went in through the driver, as a database owner's psql -f does; migrate finds it complete."""
    first = schema_objects(pg_db)
    monkeypatch.setenv(ENV, pg_db)
    assert main(["migrate", "--pg-dsn-env", ENV]) == 0
    assert schema_objects(pg_db) == first


def test_two_migrations_at_once_take_turns(empty_db):
    """The file's transaction-level advisory lock: two first-time migrations at once both succeed."""
    results, errors = [], []

    def go():
        try:
            results.append(migrate(empty_db, ENV))
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=go) for _ in range(3)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert errors == []
    assert results == [
        ["agent_anti_resume", "agent_channel_bindings", "agent_governance_events", "agent_messages", "agent_peer_reviews", "agent_stop_states", "box_events", "box_exec_audit", "box_executions", "box_templates", "canary_runs", "capability_gaps", "chat_messages", "chat_threads", "connector_approvals", "effect_ledger", "events", "handoff_packets", "harness_events", "harness_jobs", "harness_thread_acks", "harness_workers", "idea_ledger", "intake_events", "intake_items", "loop_decision_cards", "loop_preferences", "minted_ids", "ontology_history", "ontology_kinds", "ontology_meta", "ontology_predicates", "ontology_versions", "operator_rules", "ops_brief_candidates", "ops_brief_edges", "ops_brief_nodes", "pr_roti_records", "rag_chunks", "rag_documents", "rag_retrievals", "run_receipts", "runs", "runtime_facts", "scheduled_triggers", "signal_sources", "signals", "skill_sources", "steer_inbox", "step_timing_spans", "steps", "studio_dashboards", "studio_room_history", "studio_room_layouts", "synergy_sequences", "tool_mastery_cards", "trigger_events", "usage_ledger",
         "work_events", "work_tasks", "workbench_agents", "workbench_changes",
         "workbench_connectors", "workbench_models", "workbench_plugins", "workbench_providers", "workspace_lease_events", "workspace_leases", "x_radar_items"]
    ] * 3


def test_migrate_refuses_a_password_in_the_dsn_and_never_echoes_it(monkeypatch, capsys):
    monkeypatch.setenv(ENV, "host=db.example.invalid user=u password=hunter2-secret")
    assert main(["migrate", "--pg-dsn-env", ENV]) == 2
    err = capsys.readouterr().err
    assert "must not set password" in err
    assert "hunter2" not in err and "db.example.invalid" not in err


def test_migrate_on_an_unreachable_server_says_so_without_the_dsn(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv(ENV, f"host={tmp_path} port=1 user=nobody-here dbname=nothing connect_timeout=2")
    assert main(["migrate", "--pg-dsn-env", ENV]) == 1
    err = capsys.readouterr().err
    assert "cannot be reached" in err
    assert str(tmp_path) not in err and "nobody-here" not in err


def test_migrate_without_privilege_changes_nothing_and_names_only_the_sqlstate(pg_server, empty_db, capsys):
    """A role that may not create the schema: the whole file is one transaction, so nothing is left half-made."""
    role = "le_no_create_" + hashlib.sha256(empty_db.encode()).hexdigest()[:8]
    with pg_server.admin() as con:
        con.execute(f"CREATE ROLE {role} LOGIN PASSWORD '{pg_server.password}'")
    try:
        dsn = empty_db.replace("user=postgres", f"user={role}")
        with open(pg_server.passfile, "a", encoding="utf-8") as f:
            f.write(f"*:*:*:{role}:{pg_server.password}\n")
        with pytest.raises(Exception, match=r"refused the migration \(SQLSTATE 42501\); nothing was changed") as exc:
            migrate(dsn, ENV)
        assert pg_server.password not in str(exc.value)
        assert q(empty_db, "SELECT count(*) FROM pg_namespace WHERE nspname = 'loop'") == [(0,)]
    finally:
        with pg_server.admin() as con:
            con.execute(f"DROP OWNED BY {role}")
            con.execute(f"DROP ROLE {role}")


# --- emit-facts --------------------------------------------------------------------------------------------------------


@pytest.fixture
def facts_db(pg_server):
    """A database with facts-db's three tables (init.sql's own text) and schema loop, as on c1."""
    name = pg_server.fresh_db()
    dsn = pg_server.dsn(name)
    with psycopg.connect(dsn, autocommit=True) as con:
        con.execute(FACTS_TABLES)
    yield dsn
    pg_server.drop_db(name)


def load(dsn: str, sql: str) -> None:
    with psycopg.connect(dsn, autocommit=True) as con:
        con.execute(sql)


def test_emit_facts_loads_into_facts_db_tables_measured_live_and_twice_adds_nothing(facts_db, monkeypatch, capsys):
    with PgCheckpointStore(facts_db) as store:
        receipt = delivered(store)
        aborted(store)
    monkeypatch.setenv(ENV, facts_db)
    assert main(["emit-facts", "emit-1", "--pg-dsn-env", ENV]) == 0
    sql = capsys.readouterr().out
    assert main(["emit-facts", "emit-1", "--pg-dsn-env", ENV]) == 0
    assert capsys.readouterr().out == sql  # the same run, the same text
    assert main(["emit-facts", "emit-abort-1", "--pg-dsn-env", ENV]) == 0
    abort_sql = capsys.readouterr().out
    for text in (sql, abort_sql, sql, abort_sql):  # loaded twice: ON CONFLICT DO NOTHING, nothing duplicated
        load(facts_db, text)

    assert q(facts_db, "SELECT entity_id, kind, label FROM entities ORDER BY 1") == [
        ("loop_run:emit-1", "loop_run", "pr-review-loop/v1 (emit-1)"),
        ("loop_run:emit-abort-1", "loop_run", "pr-review-loop/v1 (emit-abort-1)"),
    ]
    (evidence,) = q(facts_db, "SELECT * FROM evidence WHERE evidence_id = 'evidence:loop-run:emit-1'")
    assert evidence[1:4] == ("loop_receipt", "loop-engine/pr-review-loop/v1/emit-1", receipt["receipt_sha256"])
    assert re.fullmatch(r"[0-9a-f]{64}", evidence[3])
    assert evidence[3] == sha256_hex({k: v for k, v in receipt.items() if k != "receipt_sha256"})
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", evidence[4])
    facts = dict(q(facts_db, "SELECT predicate, object_value FROM facts WHERE subject_id = 'loop_run:emit-1'"))
    assert facts == {
        "status": "DELIVERED",
        "final_node": "deliver_pr",
        "steps_count": str(len(receipt["steps"])),
        "tokens_in": str(receipt["total_tokens_in"]),
        "tokens_out": str(receipt["total_tokens_out"]),
        "reviewed_diff_sha256": receipt["reviewed_diff_sha256"],
    }
    abort_facts = dict(q(facts_db, "SELECT predicate, object_value FROM facts WHERE subject_id = 'loop_run:emit-abort-1'"))
    assert (abort_facts["status"], abort_facts["final_node"]) == ("ABORTED", "gate_failed")
    assert "reviewed_diff_sha256" not in abort_facts  # the gate failed before any judge reviewed a change
    assert q(facts_db, "SELECT DISTINCT trust_grade FROM facts") == [("measured_live",)]
    assert q(facts_db, "SELECT count(*) FROM facts WHERE valid_to IS NOT NULL OR superseded_at IS NOT NULL") == [(0,)]
    assert q(facts_db, "SELECT count(*) FROM facts") == [(len(facts) + len(abort_facts),)]
    # Every fact has its evidence (G4): the inner join a reader uses drops none.
    assert q(facts_db, "SELECT count(*) FROM facts f JOIN evidence e USING (evidence_id)") == [(len(facts) + 5,)]


def test_emit_facts_from_a_sqlite_checkpoint_file(tmp_path, facts_db, capsys):
    db = str(tmp_path / "runs.sqlite")
    with CheckpointStore(db) as store:
        receipt = delivered(store, "lite-1")
    assert main(["emit-facts", "lite-1", "--db", db]) == 0
    load(facts_db, capsys.readouterr().out)
    assert q(facts_db, "SELECT content_sha256 FROM evidence") == [(receipt["receipt_sha256"],)]
    assert q(facts_db, "SELECT count(*) FROM facts WHERE trust_grade = 'measured_live'") == [(6,)]


def test_emit_facts_refuses_a_run_that_is_missing_or_not_finished(tmp_path, capsys):
    db = str(tmp_path / "runs.sqlite")
    with CheckpointStore(db) as store:
        _, _, _, ex = fakes(judges={"security": "ESCALATE"})
        paused = run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="paused-1")
        assert paused["status"] == "PAUSED_ASK"
        store.create_run("running-1", "g/v1", "a" * 64, {})
    for run_id, words in (("paused-1", "PAUSED_ASK"), ("running-1", "RUNNING"), ("nope-1", "no run")):
        assert main(["emit-facts", run_id, "--db", db]) == 1
        captured = capsys.readouterr()
        assert words in captured.err and captured.out == ""


def test_emit_facts_refuses_a_receipt_that_does_not_match_its_sha256(tmp_path, capsys):
    db = str(tmp_path / "runs.sqlite")
    with CheckpointStore(db) as store:
        real = delivered(store, "real-1")
        store.create_run("forged-1", real["graph"], real["graph_sha256"], {})
        forged = {**real, "run_id": "forged-1", "total_tokens_in": 1}  # its sha256 no longer matches
        store.set_run_status("forged-1", "DELIVERED", "deliver_pr", forged, real["receipt_sha256"])
    assert main(["emit-facts", "forged-1", "--db", db]) == 1
    captured = capsys.readouterr()
    assert "does not match its sha256" in captured.err and captured.out == ""


def test_emit_facts_needs_exactly_one_store(tmp_path, capsys):
    assert main(["emit-facts", "r1"]) == 2
    assert main(["emit-facts", "r1", "--db", str(tmp_path / "missing.sqlite")]) == 2
    assert not (tmp_path / "missing.sqlite").exists()  # never created by a typo
    assert "--db" in capsys.readouterr().err


def test_literals_double_quotes_and_refuse_nul():
    assert facts_emit.literal("it's") == "'it''s'"
    assert facts_emit.literal("a\\b") == "'a\\b'"
    assert facts_emit.literal(None) == "NULL"
    with pytest.raises(facts_emit.FactsEmitError):
        facts_emit.literal("a\x00b")
