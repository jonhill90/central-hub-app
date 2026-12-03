"""loop_runs and loop_run_detail (spec 0021): loop-engine's checkpoints read from a SQLite file and from PostgreSQL 16.

The first half needs no server. The second half needs TEST_PG_DSN's PostgreSQL 16 server (CI's hub-mcp job), as
test_graph_pg.py does, and makes its own roles and databases there: one like facts-db today, with no schema loop,
must answer available false and never fail; another gets tests/loop_schema.sql (loop-engine's file, copied) applied
twice and the same rows as a SQLite twin, and both stores must give the same answers.
"""

import asyncio
import datetime
import hashlib
import json
import os
import pathlib
import secrets
import sqlite3

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

from hub_mcp import graph, graph_pg, loops
from test_graph_pg import DRIVER_TEXT, FAKE_DSN, LEAKS, clean_env  # noqa: F401 - clean_env is a fixture
from test_graph_read import SCHEMA_SQL as GRAPH_SCHEMA_SQL

LOOP_SCHEMA = (pathlib.Path(__file__).parent / "loop_schema.sql").read_text(encoding="utf-8")
DSN_ENV, DB_ENV, LOOP_ENV = graph.GRAPH_DSN_ENV, graph.GRAPH_DB_ENV, loops.LOOP_DB_ENV

# loop-engine's SQLite tables (its checkpoint.py), the columns hub-mcp reads.
SQLITE_LOOP = """
CREATE TABLE runs (run_id TEXT PRIMARY KEY, graph_id TEXT NOT NULL, graph_sha256 TEXT NOT NULL, inputs TEXT NOT NULL,
  status TEXT NOT NULL, final_node TEXT, receipt TEXT, receipt_sha256 TEXT, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL);
CREATE TABLE steps (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs (run_id),
  step_index INTEGER NOT NULL, node_id TEXT NOT NULL, round_num INTEGER NOT NULL, status TEXT NOT NULL, verdict TEXT,
  output TEXT NOT NULL, reviewed_diff_sha256 TEXT, receipt_sha256 TEXT NOT NULL, tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0, next_node TEXT, created_at TEXT NOT NULL);
CREATE TABLE events (event_id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs (run_id),
  kind TEXT NOT NULL, node_id TEXT, step_index INTEGER, body TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE steer_inbox (steer_id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, message TEXT NOT NULL,
  created_at TEXT NOT NULL, consumed_step_index INTEGER, consumed_at TEXT);
"""

SHA = "a" * 64
DIFF = "d" * 64
T0 = datetime.datetime(2026, 12, 1, 10, 0, tzinfo=datetime.timezone.utc)


def at(minutes: int) -> str:
    return (T0 + datetime.timedelta(minutes=minutes)).isoformat(timespec="microseconds")


def canonical(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def receipt_for(run_id: str, status: str, final_node: str, steps: int) -> dict:
    body = {"format": "loop-engine-receipt/v1", "run_id": run_id, "graph": "pr-review-loop/v1", "graph_sha256": SHA,
            "inputs_sha256": SHA, "status": status, "final_node": final_node, "outcome": "open a PR",
            "reviewed_diff_sha256": DIFF, "total_tokens_in": 10 * steps, "total_tokens_out": 5 * steps,
            "rounds": {"gate FAIL -> build": 0},
            "steps": [{"step_index": i, "node": f"n{i}", "round": 1, "status": "ok", "verdict": None,
                       "receipt_sha256": SHA, "tokens_in": 10, "tokens_out": 5} for i in range(steps)]}
    return {**body, "receipt_sha256": hashlib.sha256(canonical(body).encode()).hexdigest()}


DONE = receipt_for("done-1", "DELIVERED", "deliver_pr", 4)
FORGED = {**receipt_for("forged-1", "DELIVERED", "deliver_pr", 2), "total_tokens_in": 999}
# run_id, status, final node, receipt, minutes since T0 of its last change.
RUNS = [
    ("done-1", "DELIVERED", "deliver_pr", DONE, 30),
    ("ask-1", "PAUSED_ASK", "escalate", None, 20),
    ("live-1", "RUNNING", None, None, 40),
    ("forged-1", "DELIVERED", "deliver_pr", FORGED, 10),
    ("long-1", "FAILED", None, None, 5),
]


def rows():
    """Every row, as (table, columns, values); long-1 has 130 steps and 130 events, more than one answer shows."""
    out = []
    for run_id, status, final, receipt, minute in RUNS:
        out.append(("runs", ("run_id", "graph_id", "graph_sha256", "inputs", "status", "final_node", "receipt",
                             "receipt_sha256", "created_at", "updated_at"),
                    (run_id, "pr-review-loop/v1", SHA, "{}", status, final,
                     None if receipt is None else canonical(receipt),
                     None if receipt is None else receipt["receipt_sha256"], at(0), at(minute))))
    for run_id, count in (("done-1", 4), ("long-1", 130)):
        for i in range(count):
            out.append(("steps", ("run_id", "step_index", "node_id", "round_num", "status", "verdict", "output",
                                  "reviewed_diff_sha256", "receipt_sha256", "tokens_in", "tokens_out", "next_node",
                                  "created_at"),
                        (run_id, i, f"n{i}", 1, "ok", "PASS" if i % 2 else None, '{"secret_output": "hidden"}',
                         DIFF if i % 2 else None, SHA, 10, 5, f"n{i + 1}", at(i % 60))))
            out.append(("events", ("run_id", "kind", "node_id", "step_index", "body", "created_at"),
                        (run_id, "created" if i == 0 else "resumed", None, None, canonical({"i": i}), at(i % 60))))
    out.append(("events", ("run_id", "kind", "node_id", "step_index", "body", "created_at"),
                ("ask-1", "ask", "escalate", 3, canonical({"question": "Ship it?"}), at(20))))
    out.append(("steer_inbox", ("run_id", "message", "created_at"), ("live-1", "a private steer note", at(1))))
    return out


def build_sqlite(path) -> None:
    con = sqlite3.connect(path)
    con.executescript(SQLITE_LOOP)
    for table, columns, values in rows():
        con.execute(f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' * len(values))})", values)
    con.commit()
    con.close()


@pytest.fixture
def lite(clean_env, tmp_path):  # noqa: F811
    path = tmp_path / "loop.sqlite"
    build_sqlite(path)
    clean_env.setenv(LOOP_ENV, str(path))
    return path


def _no_store(monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError("a store was opened")
    monkeypatch.setattr(graph_pg.psycopg, "connect", refuse)
    monkeypatch.setattr(loops.sqlite3, "connect", refuse)


# ---------- without a server ----------

def test_not_configured_is_available_false(clean_env):  # noqa: F811
    _no_store(clean_env)
    assert loops.runs() == {"available": False, "reason": "not_configured"}
    assert loops.run_detail("done-1") == {"available": False, "reason": "not_configured"}


def test_both_stores_set_is_misconfigured_and_opens_nothing(clean_env, tmp_path):  # noqa: F811
    clean_env.setenv(LOOP_ENV, str(tmp_path / "x.sqlite"))
    clean_env.setenv(DSN_ENV, FAKE_DSN)
    _no_store(clean_env)
    assert loops.runs() == {"available": False, "reason": "loop_store_misconfigured"}


@pytest.mark.parametrize("call", [
    lambda: loops.runs(status="DONE"), lambda: loops.runs(limit=0), lambda: loops.runs(limit=51),
    lambda: loops.runs(limit=True), lambda: loops.runs(status="RUNNING' OR '1'='1"),
    lambda: loops.run_detail(""), lambda: loops.run_detail("x' OR '1'='1"), lambda: loops.run_detail("../etc"),
    lambda: loops.run_detail("a" * 129), lambda: loops.run_detail(None),
])
def test_bad_arguments_raise_before_any_store_is_opened(clean_env, call):  # noqa: F811
    clean_env.setenv(DSN_ENV, FAKE_DSN)
    _no_store(clean_env)
    with pytest.raises(ValueError):
        call()


def test_sqlite_runs_newest_first_with_filters_and_limits(lite):
    answer = loops.runs()
    assert answer["available"] is True and answer["store"] == "sqlite"
    assert [r["run_id"] for r in answer["runs"]] == ["live-1", "done-1", "ask-1", "forged-1", "long-1"]
    assert answer["runs"][1] == {"run_id": "done-1", "graph_id": "pr-review-loop/v1", "status": "DELIVERED",
                                 "final_node": "deliver_pr", "receipt_sha256": DONE["receipt_sha256"],
                                 "created_at": at(0), "updated_at": at(30)}
    assert (answer["count"], answer["truncated"]) == (5, False)
    two = loops.runs(limit=2)
    assert ([r["run_id"] for r in two["runs"]], two["truncated"]) == (["live-1", "done-1"], True)
    assert [r["run_id"] for r in loops.runs("DELIVERED")["runs"]] == ["done-1", "forged-1"]
    assert loops.runs("ABORTED")["runs"] == []


def test_sqlite_detail_has_the_receipt_steps_and_events_but_no_outputs_or_steer(lite):
    d = loops.run_detail("done-1")
    assert d["available"] is True and d["run"]["graph_sha256"] == SHA
    assert d["receipt"]["receipt_sha256"] == DONE["receipt_sha256"] and d["receipt"]["receipt_sha256_matches"] is True
    assert (d["receipt"]["steps"], d["receipt"]["total_tokens_in"]) == (4, 40)
    assert (d["steps_total"], d["steps_truncated"], len(d["steps"])) == (4, False, 4)
    assert d["steps"][1]["verdict"] == "PASS" and d["steps"][1]["reviewed_diff_sha256"] == DIFF
    assert d["events"][0] == {"event_id": 1, "kind": "created", "node_id": None, "step_index": None,
                              "body": {"i": 0}, "created_at": at(0)}
    text = json.dumps(d)
    assert "secret_output" not in text and "private steer note" not in text
    assert loops.run_detail("ask-1")["events"][-1]["body"] == {"question": "Ship it?"}


def test_sqlite_detail_caps_steps_and_events_at_the_newest_100(lite):
    d = loops.run_detail("long-1")
    assert (d["steps_total"], d["steps_truncated"], len(d["steps"])) == (130, True, 100)
    assert [s["step_index"] for s in d["steps"]] == list(range(30, 130))
    assert (d["events_total"], d["events_truncated"], len(d["events"])) == (130, True, 100)
    assert d["receipt"] is None


def test_a_forged_receipt_is_shown_as_not_matching(lite):
    assert loops.run_detail("forged-1")["receipt"]["receipt_sha256_matches"] is False


def test_an_unknown_run_is_available_false(lite):
    assert loops.run_detail("nope-1") == {"available": False, "reason": "run_not_found"}


def test_sqlite_reads_change_nothing(lite):
    before = hashlib.sha256(lite.read_bytes()).hexdigest()
    loops.runs()
    loops.run_detail("long-1")
    assert hashlib.sha256(lite.read_bytes()).hexdigest() == before
    assert sorted(p.name for p in lite.parent.iterdir()) == ["loop.sqlite"]  # no journal or WAL left


def test_a_fact_graph_file_without_loop_tables_is_schema_unavailable(clean_env, tmp_path):  # noqa: F811
    path = tmp_path / "graph.sqlite"
    sqlite3.connect(path).executescript(GRAPH_SCHEMA_SQL)
    clean_env.setenv(LOOP_ENV, str(path))
    assert loops.runs() == {"available": False, "reason": "loop_schema_unavailable"}
    assert loops.run_detail("done-1") == {"available": False, "reason": "loop_schema_unavailable"}


@pytest.mark.parametrize("make,reason", [
    (lambda p: None, "loop_store_unreachable"),
    (lambda p: p.mkdir(), "loop_store_unreachable"),
    (lambda p: p.write_bytes(b"not a database at all, just text " * 100), "loop_store_error"),
])
def test_a_missing_or_broken_file_is_available_false_without_the_path(clean_env, tmp_path, make, reason):  # noqa: F811
    path = tmp_path / "secret-dir-name" / "loop.sqlite"
    path.parent.mkdir()
    make(path)
    clean_env.setenv(LOOP_ENV, str(path))
    answer = loops.runs()
    assert answer == {"available": False, "reason": reason}


def test_a_dsn_with_a_password_is_misconfigured_and_leaks_nothing(clean_env):  # noqa: F811
    clean_env.setenv(DSN_ENV, "host=db.internal.example user=secret_user password=hunter2")
    _no_store(clean_env)
    answer = loops.runs()
    assert answer == {"available": False, "reason": "loop_store_misconfigured"}


def test_an_unreachable_server_is_available_false_and_leaks_nothing(clean_env):  # noqa: F811
    def fail(conninfo, **kwargs):
        raise psycopg.OperationalError(DRIVER_TEXT)
    clean_env.setattr(graph_pg.psycopg, "connect", fail)
    clean_env.setenv(DSN_ENV, FAKE_DSN)
    for answer in (loops.runs(), loops.run_detail("done-1")):
        assert answer == {"available": False, "reason": "loop_store_unreachable"}
        assert not [s for s in LEAKS if s in json.dumps(answer)]


def test_every_reason_is_a_fixed_code():
    assert loops.REASONS == {"not_configured", "loop_store_misconfigured", "loop_store_unreachable",
                             "loop_store_error", "loop_schema_unavailable", "loop_schema_unreadable",
                             "loop_store_timeout", "run_not_found"}


def test_pg_statements_bind_every_value_and_sort_by_bytes():
    for name, statement in loops.PG_SQL.items():
        assert "?" not in statement and "{" not in statement, name
        pieces = statement.split("%s")[1:]
        assert pieces and all(p.startswith(("::text", "::integer")) for p in pieces), name
        assert "loop." in statement
    assert 'run_id COLLATE "C"' in loops.PG_SQL["list"]
    for name, statement in loops.SQLITE_SQL.items():
        assert "%s" not in statement and "loop." not in statement and "COLLATE" not in statement, name


def test_the_server_lists_and_calls_both_tools(lite):
    from hub_mcp import server

    async def run():
        tools = {t.name for t in await server.mcp.list_tools()}
        assert {"loop_runs", "loop_run_detail"} <= tools
        res = await server.mcp.call_tool("loop_runs", {"limit": 1})
        text = "".join(c.text for c in (res[0] if isinstance(res, tuple) else res.content) if c.type == "text")
        assert json.loads(text)["runs"][0]["run_id"] == "live-1"

    asyncio.run(run())


# ---------- against a real PostgreSQL 16 server ----------

ADMIN_DSN = os.environ.get("TEST_PG_DSN", "").strip()
# Its own roles and databases, never test_graph_pg.py's, so the two modules' fixtures cannot drop each other's.
ROLES = ("loop_reader", "loop_probe")
PREFIX = "hubmcp_loops_"


class Cluster:
    def __init__(self, tmp):
        keys = conninfo_to_dict(ADMIN_DSN)
        self.host, self.port = keys.get("host", "127.0.0.1"), str(keys.get("port", "5432"))
        self.passwords = {role: secrets.token_hex(12) for role in ROLES}
        self.pgpass = tmp / "pgpass"
        self.pgpass.write_text("".join(f"{self.host}:*:*:{r}:{p}\n" for r, p in self.passwords.items()))
        self.pgpass.chmod(0o600)
        self.facts_only = PREFIX + "facts_" + secrets.token_hex(4)
        self.with_loop = PREFIX + "loop_" + secrets.token_hex(4)

    def admin(self, db="postgres"):
        return psycopg.connect(ADMIN_DSN, dbname=db, autocommit=True)

    def dsn(self, db, role="loop_reader"):
        return f"host={self.host} port={self.port} dbname={db} user={role} sslmode=disable"


def _drop(admin):
    for (name,) in admin.execute(r"SELECT datname FROM pg_database WHERE datname LIKE 'hubmcp\_loops\_%'").fetchall():
        admin.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name)))
    for role in ROLES:
        admin.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))


@pytest.fixture(scope="module")
def cluster(tmp_path_factory):
    """Two databases on TEST_PG_DSN's PostgreSQL 16 server, both with facts-db's three tables and grants (as on c1):
    `facts_only` has no schema loop yet; `with_loop` has tests/loop_schema.sql applied twice (the migration is
    idempotent), the rows above, and SELECT on schema loop for loop_reader only (loop_probe may not read it)."""
    if not ADMIN_DSN:
        if os.environ.get("HUB_MCP_REQUIRE_PG") == "1":
            pytest.fail("HUB_MCP_REQUIRE_PG=1 but TEST_PG_DSN is not set")
        pytest.skip("TEST_PG_DSN is not set (no PostgreSQL 16 server)")
    c = Cluster(tmp_path_factory.mktemp("loops-pg"))
    with c.admin() as admin:
        assert admin.info.server_version // 10000 == 16, admin.info.server_version
        _drop(admin)
        for role in ROLES:
            admin.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(
                sql.Identifier(role), sql.Literal(c.passwords[role])))
            admin.execute(sql.SQL("ALTER ROLE {} SET default_transaction_read_only = on").format(sql.Identifier(role)))
        for db in (c.facts_only, c.with_loop):
            admin.execute(sql.SQL("CREATE DATABASE {} TEMPLATE template0 ENCODING 'UTF8'").format(sql.Identifier(db)))
            admin.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(db)))
            admin.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO loop_reader, loop_probe").format(
                sql.Identifier(db)))
    try:
        for db in (c.facts_only, c.with_loop):
            with c.admin(db) as con:
                con.execute(GRAPH_SCHEMA_SQL)
                con.execute("REVOKE ALL ON SCHEMA public FROM PUBLIC")
                con.execute("GRANT USAGE ON SCHEMA public TO loop_reader, loop_probe")
                con.execute("GRANT SELECT ON entities, evidence, facts TO loop_reader, loop_probe")
        with c.admin(c.with_loop) as con:
            con.execute(LOOP_SCHEMA)
            con.execute(LOOP_SCHEMA)
            casts = {"inputs": "::jsonb", "receipt": "::jsonb", "output": "::jsonb", "body": "::jsonb",
                     "created_at": "::timestamptz", "updated_at": "::timestamptz"}
            for table, columns, values in rows():
                marks = ", ".join("%s" + casts.get(col, "") for col in columns)
                con.execute(f"INSERT INTO loop.{table} ({', '.join(columns)}) VALUES ({marks})", values)
            con.execute("GRANT USAGE ON SCHEMA loop TO loop_reader")
            con.execute("GRANT SELECT ON loop.runs, loop.steps, loop.events TO loop_reader")
        yield c
    finally:
        with c.admin() as admin:
            _drop(admin)


def _use(env, c, db, role="loop_reader"):
    env.setenv("PGPASSFILE", str(c.pgpass))
    env.setenv(DSN_ENV, c.dsn(db, role))


def test_pg_facts_db_without_loop_schema_is_available_false_and_never_fails(cluster, clean_env):  # noqa: F811
    _use(clean_env, cluster, cluster.facts_only)
    assert loops.runs() == {"available": False, "reason": "loop_schema_unavailable"}
    assert loops.run_detail("done-1") == {"available": False, "reason": "loop_schema_unavailable"}
    assert graph.stats()["available"] is True  # the fact graph itself still answers


@pytest.fixture
def on_pg(cluster, clean_env):  # noqa: F811
    _use(clean_env, cluster, cluster.with_loop)
    return cluster


CASES = [
    lambda: loops.runs(), lambda: loops.runs(limit=2), lambda: loops.runs("DELIVERED"), lambda: loops.runs("ABORTED"),
    lambda: loops.run_detail("done-1"), lambda: loops.run_detail("long-1"), lambda: loops.run_detail("ask-1"),
    lambda: loops.run_detail("forged-1"), lambda: loops.run_detail("nope-1"),
]


@pytest.mark.parametrize("case", range(len(CASES)))
def test_pg_answers_equal_sqlite_for_the_same_rows(on_pg, clean_env, tmp_path, case):  # noqa: F811
    from_pg = CASES[case]()
    twin = tmp_path / "twin.sqlite"
    build_sqlite(twin)
    clean_env.delenv(DSN_ENV)
    clean_env.setenv(LOOP_ENV, str(twin))
    from_sqlite = CASES[case]()
    if from_pg.get("available"):
        assert from_pg.pop("store") == "postgres" and from_sqlite.pop("store") == "sqlite"
    assert from_pg == from_sqlite


def test_pg_reads_change_nothing(on_pg):
    def snapshot():
        with on_pg.admin(on_pg.with_loop) as con:
            return [con.execute(f"SELECT md5(string_agg(t::text, ',' ORDER BY t::text)) FROM loop.{t} AS t").fetchone()
                    for t in ("runs", "steps", "events", "steer_inbox")]

    before = snapshot()
    for case in CASES:
        case()
    assert snapshot() == before
    assert loops.run_detail("done-1")["receipt"]["receipt_sha256_matches"] is True


def test_pg_a_role_without_usage_on_loop_is_unreadable_not_an_error(cluster, clean_env):  # noqa: F811
    _use(clean_env, cluster, cluster.with_loop, "loop_probe")
    assert loops.runs() == {"available": False, "reason": "loop_schema_unreadable"}
    assert loops.run_detail("done-1") == {"available": False, "reason": "loop_schema_unreadable"}


def test_pg_through_the_mcp_server(on_pg):
    from hub_mcp import server as srv

    async def call(name, args):
        res = await srv.mcp.call_tool(name, args)
        content = res[0] if isinstance(res, tuple) else res.content
        return json.loads("".join(c.text for c in content if c.type == "text"))

    runs = asyncio.run(call("loop_runs", {"status": "DELIVERED"}))
    assert [r["run_id"] for r in runs["runs"]] == ["done-1", "forged-1"] and runs["store"] == "postgres"
    detail = asyncio.run(call("loop_run_detail", {"run_id": "done-1"}))
    assert detail["receipt"]["receipt_sha256"] == DONE["receipt_sha256"]
    assert os.environ[DSN_ENV] not in json.dumps(detail)
