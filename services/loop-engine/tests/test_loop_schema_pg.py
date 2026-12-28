"""Spec 0019: sql/loop_schema.sql on a real PostgreSQL 16 server, and a real run's checkpoint rows loaded into it.

With TEST_PG_DSN (a key=value libpq string for a superuser; CI's loop-engine job runs postgres:16.10-bookworm as a
service), the tests use that server and create and drop their own databases. Without it, they start a throwaway
cluster with PostgreSQL 16's initdb in a new directory under /tmp, listening on a Unix socket only, and stop and
remove it afterwards. With neither, they skip; with LOOP_ENGINE_REQUIRE_PG=1 (set in CI) they fail instead. psql is
the only client, so the service needs no PostgreSQL driver.
"""

import os
import secrets
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest
from conftest import SERVICE, starter
from fakes import artifact, fakes

from loop_engine.checkpoint import CheckpointStore
from loop_engine.policy_gate import SqliteUsageLedger
from loop_engine.rag_store import SqliteRagStore
from loop_engine.runtime_facts import SqliteRuntimeFactsStore
from loop_engine.runner import run_graph
from loop_engine.signals import SqliteSignalStore
from loop_engine.work_store import SqliteWorkStore
from loop_engine.workbench import SqliteWorkbenchStore

SCHEMA = SERVICE / "sql" / "loop_schema.sql"
SEARCH = ("/usr/lib/postgresql/16/bin", "/opt/homebrew/opt/postgresql@16/bin", "/usr/local/opt/postgresql@16/bin")
SHA = "c" * 64


def _tool(name: str) -> str | None:
    for directory in SEARCH:
        if (Path(directory) / name).exists():
            return str(Path(directory) / name)
    return shutil.which(name)


def _unavailable(reason: str):
    if os.environ.get("LOOP_ENGINE_REQUIRE_PG") == "1":
        pytest.fail(f"PostgreSQL is required (LOOP_ENGINE_REQUIRE_PG=1): {reason}")
    pytest.skip(reason)


class Psql:
    def __init__(self, psql: str, dsn: str) -> None:
        self.psql, self.dsn = psql, dsn

    def _args(self, db: str) -> list[str]:
        return [self.psql, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", f"{self.dsn} dbname={db}"]

    def run(self, sql: str, db: str = "postgres") -> str:
        proc = subprocess.run([*self._args(db), "-c", sql], capture_output=True, text=True, timeout=60)
        assert proc.returncode == 0, proc.stderr
        return proc.stdout.strip()

    def file(self, path: Path, db: str) -> None:
        proc = subprocess.run([*self._args(db), "-f", str(path)], capture_output=True, text=True, timeout=60)
        assert proc.returncode == 0, proc.stderr

    def fails(self, sql: str, db: str) -> str:
        proc = subprocess.run([*self._args(db), "-c", sql], capture_output=True, text=True, timeout=60)
        assert proc.returncode != 0, f"PostgreSQL accepted: {sql}"
        return proc.stderr

    def fresh_db(self) -> str:
        name = "loop_test_" + secrets.token_hex(6)
        self.run(f"CREATE DATABASE {name}")
        return name

    def drop_db(self, name: str) -> None:
        self.run(f"DROP DATABASE IF EXISTS {name} WITH (FORCE)")


@pytest.fixture(scope="module")
def server():
    psql = _tool("psql")
    if psql is None:
        _unavailable("psql is not installed")
    dsn = os.environ.get("TEST_PG_DSN")
    cluster = None
    if not dsn:
        initdb, pg_ctl = _tool("initdb"), _tool("pg_ctl")
        if initdb is None or pg_ctl is None:
            _unavailable("set TEST_PG_DSN, or install PostgreSQL 16's initdb and pg_ctl")
        cluster = tempfile.mkdtemp(prefix="le-pg-", dir="/tmp")
    try:
        if cluster is not None:
            # macOS's postmaster refuses to start without a valid LC_ALL.
            env = {**os.environ, "LC_ALL": "C"}
            data = os.path.join(cluster, "data")
            subprocess.run(
                [initdb, "-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--locale=C", "--no-sync"],
                check=True,
                capture_output=True,
                timeout=120,
                env=env,
            )
            options = f"-k {cluster} -c listen_addresses='' -p 5432 -c fsync=off"
            subprocess.run(
                [pg_ctl, "-D", data, "-o", options, "-l", os.path.join(cluster, "log"), "-w", "start"],
                check=True,
                capture_output=True,
                timeout=120,
                env=env,
            )
            dsn = f"host={cluster} port=5432 user=postgres"
        pg = Psql(psql, dsn)
        version = int(pg.run("SHOW server_version_num"))
        if version // 10000 != 16:
            _unavailable(f"the server is PostgreSQL {version // 10000}, not 16")
        yield pg
    finally:
        if cluster is not None:
            subprocess.run(
                [pg_ctl, "-D", os.path.join(cluster, "data"), "-m", "immediate", "-w", "stop"],
                capture_output=True,
                timeout=120,
            )
            shutil.rmtree(cluster, ignore_errors=True)


@pytest.fixture(scope="module")
def db(server):
    name = server.fresh_db()
    server.file(SCHEMA, name)
    yield name
    server.drop_db(name)


def lit(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def new_run(server, db, run_id, status="RUNNING"):
    server.run(
        "INSERT INTO loop.runs (run_id, graph_id, graph_sha256, inputs, status, created_at, updated_at) "
        f"VALUES ({lit(run_id)}, 'g/v1', {lit(SHA)}, '{{}}', {lit(status)}, now(), now())",
        db,
    )


def test_the_schema_applies_cleanly_on_postgres_16(server, db):
    tables = server.run(
        "SELECT string_agg(table_name, ',' ORDER BY table_name) FROM information_schema.tables "
        "WHERE table_schema = 'loop'",
        db,
    )
    assert tables == (
        "agent_anti_resume,agent_channel_bindings,agent_governance_events,agent_messages,agent_peer_reviews,agent_stop_states,box_events,box_exec_audit,box_executions,box_templates,canary_runs,capability_gaps,chat_messages,chat_threads,connector_approvals,effect_ledger,events,handoff_packets,harness_events,harness_jobs,harness_thread_acks,harness_workers,idea_ledger,intake_events,intake_items,loop_decision_cards,loop_preferences,minted_ids,ontology_history,ontology_kinds,ontology_meta,ontology_predicates,ontology_versions,operator_rules,ops_brief_candidates,ops_brief_edges,ops_brief_nodes,pr_roti_records,rag_chunks,rag_documents,rag_retrievals,run_receipts,runs,runtime_facts,"
        "scheduled_triggers,signal_sources,signals,skill_sources,steer_inbox,step_timing_spans,steps,studio_dashboards,studio_room_history,studio_room_layouts,synergy_sequences,tool_mastery_cards,trigger_events,usage_ledger,"
        "work_events,work_tasks,workbench_agents,workbench_changes,workbench_connectors,workbench_models,workbench_plugins,workbench_providers,workspace_lease_events,workspace_leases,x_radar_items"
    )


def test_columns_match_the_sqlite_store(server, db):
    tables = ("runs", "steps", "events", "steer_inbox", "usage_ledger", "rag_documents", "rag_chunks", "rag_retrievals",
              "workbench_agents", "workbench_providers", "workbench_models", "workbench_changes", "work_tasks",
              "work_events", "runtime_facts", "workbench_connectors", "workbench_plugins", "chat_threads", "chat_messages",
              "harness_workers", "harness_jobs", "ontology_meta", "ontology_kinds", "ontology_predicates",
              "box_executions", "box_events", "scheduled_triggers", "skill_sources", "box_templates",
              "agent_messages", "ontology_versions", "ontology_history",  # spec 0057
              "connector_approvals",  # spec 0059
              "operator_rules", "idea_ledger",  # spec 0125
              "studio_dashboards",  # spec 0080
              "signal_sources", "signals")
    with CheckpointStore() as store, SqliteUsageLedger() as ledger, SqliteRagStore() as rag, \
            SqliteWorkbenchStore() as wb, SqliteWorkStore() as work, SqliteRuntimeFactsStore() as facts, \
            SqliteSignalStore(seed_defaults=False) as sig:
        for table in tables:
            local = (ledger._db if table == "usage_ledger" else rag._db if table.startswith("rag_")
                     else store._db if table in ("ontology_versions", "ontology_history")
                     else wb._db if table.startswith(("workbench_", "chat_", "harness_", "ontology_", "box_", "scheduled_", "skill_",
                                                      "connector_", "studio_", "operator_rules", "idea_ledger"))
                     else work._db if table.startswith("work_")
                     else sig._db if table in ("signal_sources", "signals")
                     else facts._db if table == "runtime_facts" else store._db)
            sqlite_columns = [r[1] for r in local.execute(f"PRAGMA table_info({table})")]
            pg_columns = server.run(
                "SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns "
                f"WHERE table_schema = 'loop' AND table_name = {lit(table)}",
                db,
            ).split(",")
            assert pg_columns == sqlite_columns, table


def test_a_real_runs_checkpoints_load_into_postgres(server, db):
    """Run pr-review-loop (a failed round, an escalation, a steer, an answer) on SQLite, then load every row into
    the PostgreSQL schema: its types, checks and triggers accept what the engine writes."""
    data = starter("pr-review-loop")
    with CheckpointStore() as store:
        _, _, _, ex = fakes(judges={"code_review": ["FAIL", "PASS"], "security": "ESCALATE"})
        run_graph(data, store, ex, artifact(("hosts/a",)), run_id="pg-run-1")
        store.enqueue_steer("pg-run-1", "it's fine; note the risk in the PR")
        store.answer_ask("pg-run-1", "YES")
        receipt = run_graph(data, store, ex, artifact(("hosts/a",)), run_id="pg-run-1", resume=True)
        assert receipt["status"] == "DELIVERED"
        run = store._db.execute("SELECT * FROM runs").fetchone()
        statements = [
            "INSERT INTO loop.runs (run_id, graph_id, graph_sha256, inputs, status, final_node, receipt, "
            "receipt_sha256, created_at, updated_at) VALUES ("
            + ", ".join(
                lit(run[c])
                for c in (
                    "run_id",
                    "graph_id",
                    "graph_sha256",
                    "inputs",
                    "status",
                    "final_node",
                    "receipt",
                    "receipt_sha256",
                    "created_at",
                    "updated_at",
                )
            )
            + ");"
        ]
        for table, columns in (
            (
                "steps",
                (
                    "run_id",
                    "step_index",
                    "node_id",
                    "round_num",
                    "status",
                    "verdict",
                    "output",
                    "reviewed_diff_sha256",
                    "receipt_sha256",
                    "tokens_in",
                    "tokens_out",
                    "next_node",
                    "created_at",
                ),
            ),
            ("events", ("run_id", "kind", "node_id", "step_index", "body", "created_at")),
            ("steer_inbox", ("run_id", "message", "created_at", "consumed_step_index", "consumed_at")),
        ):
            key = {"steps": "seq", "events": "event_id", "steer_inbox": "steer_id"}[table]
            for row in store._db.execute(f"SELECT * FROM {table} ORDER BY {key}"):
                values = ", ".join(lit(row[c]) for c in columns)
                statements.append(f"INSERT INTO loop.{table} ({', '.join(columns)}) VALUES ({values});")
        sqlite_steps = store._db.execute("SELECT count(*) FROM steps").fetchone()[0]
    server.run("BEGIN; " + " ".join(statements) + " COMMIT;", db)
    assert int(server.run("SELECT count(*) FROM loop.steps WHERE run_id = 'pg-run-1'", db)) == sqlite_steps
    stored = server.run("SELECT receipt->>'receipt_sha256' FROM loop.runs WHERE run_id = 'pg-run-1'", db)
    assert stored == receipt["receipt_sha256"]
    verdicts = server.run(
        "SELECT string_agg(DISTINCT verdict, ',' ORDER BY verdict) FROM loop.steps WHERE run_id = 'pg-run-1'", db
    )
    assert verdicts == "ESCALATE,FAIL,PASS,YES"


@pytest.mark.parametrize("table", ["steps", "events"])
def test_steps_and_events_are_append_only(server, db, table):
    new_run(server, db, f"ao-{table}")
    if table == "steps":
        server.run(
            "INSERT INTO loop.steps (run_id, step_index, node_id, round_num, status, output, receipt_sha256, "
            f"created_at) VALUES ('ao-steps', 0, 'build', 1, 'ok', '{{}}', {lit(SHA)}, now())",
            db,
        )
    else:
        server.run(
            "INSERT INTO loop.events (run_id, kind, body, created_at) VALUES ('ao-events', 'steer', '{}', now())", db
        )
    assert "append-only" in server.fails(f"UPDATE loop.{table} SET run_id = run_id", db)
    assert "append-only" in server.fails(f"DELETE FROM loop.{table}", db)
    assert "append-only" in server.fails(f"TRUNCATE loop.{table} CASCADE", db)


@pytest.mark.parametrize(
    "sql",
    [
        "INSERT INTO loop.runs (run_id, graph_id, graph_sha256, inputs, status, created_at, updated_at) "
        "VALUES ('bad sha', 'g/v1', 'ABC', '{}', 'RUNNING', now(), now())",
        "INSERT INTO loop.runs (run_id, graph_id, graph_sha256, inputs, status, created_at, updated_at) "
        f"VALUES ('r-status', 'g/v1', '{SHA}', '{{}}', 'DONE', now(), now())",
        "INSERT INTO loop.steps (run_id, step_index, node_id, round_num, status, verdict, output, receipt_sha256, "
        f"created_at) VALUES ('checks', 0, 'j', 1, 'ok', 'LGTM', '{{}}', '{SHA}', now())",
        "INSERT INTO loop.steps (run_id, step_index, node_id, round_num, status, output, receipt_sha256, created_at) "
        f"VALUES ('checks', 0, 'j', 1, 'done', '{{}}', '{SHA}', now())",
        "INSERT INTO loop.steps (run_id, step_index, node_id, round_num, status, output, receipt_sha256, created_at) "
        "VALUES ('checks', 0, 'j', 1, 'ok', '{}', 'nothex', now())",
        "INSERT INTO loop.steps (run_id, step_index, node_id, round_num, status, output, receipt_sha256, tokens_in, "
        f"created_at) VALUES ('checks', 0, 'j', 1, 'ok', '{{}}', '{SHA}', -1, now())",
        "INSERT INTO loop.steps (run_id, step_index, node_id, round_num, status, output, receipt_sha256, created_at) "
        f"VALUES ('no-such-run', 0, 'j', 1, 'ok', '{{}}', '{SHA}', now())",
        "INSERT INTO loop.events (run_id, kind, body, created_at) VALUES ('checks', 'edit', '{}', now())",
    ],
)
def test_checks_refuse_bad_rows(server, db, sql):
    if server.run("SELECT count(*) FROM loop.runs WHERE run_id = 'checks'", db) == "0":
        new_run(server, db, "checks")
    server.fails(sql, db)


def test_a_steer_message_is_consumed_once(server, db):
    new_run(server, db, "steer-1")
    server.run("INSERT INTO loop.steer_inbox (run_id, message, created_at) VALUES ('steer-1', 'hi', now())", db)
    server.run("UPDATE loop.steer_inbox SET consumed_step_index = 3, consumed_at = now() WHERE run_id = 'steer-1'", db)
    assert "consumed once" in server.fails(
        "UPDATE loop.steer_inbox SET consumed_step_index = 4, consumed_at = now() WHERE run_id = 'steer-1'", db
    )
    assert "append-only" in server.fails("DELETE FROM loop.steer_inbox WHERE run_id = 'steer-1'", db)


def test_a_finished_run_is_final_and_its_identity_fixed(server, db):
    new_run(server, db, "final-1")
    assert "identity" in server.fails(f"UPDATE loop.runs SET graph_sha256 = '{'d' * 64}' WHERE run_id = 'final-1'", db)
    server.run("UPDATE loop.runs SET status = 'DELIVERED', final_node = 'deliver_pr' WHERE run_id = 'final-1'", db)
    assert "final" in server.fails("UPDATE loop.runs SET status = 'RUNNING' WHERE run_id = 'final-1'", db)
    assert "append-only" in server.fails("DELETE FROM loop.runs WHERE run_id = 'final-1'", db)


def test_the_exit_path_drops_the_whole_schema(server):
    name = server.fresh_db()
    try:
        server.file(SCHEMA, name)
        new_run(server, name, "gone-1")
        server.run("DROP SCHEMA loop CASCADE", name)
        assert server.run("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'loop'", name) == "0"
    finally:
        server.drop_db(name)
