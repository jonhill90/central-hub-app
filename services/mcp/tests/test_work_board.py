"""Spec 0039: the shared task board's tools. work_list and work_get read loop-engine's work_tasks and work_events from
a SQLite file and from PostgreSQL 16 (TEST_PG_DSN, a read-only role of its own); work_create, work_claim,
work_update, work_handoff, work_release and work_comment are admin-only calls to a stand-in for loop-engine serve's
/workbench/tasks/* on loopback (this service never imports loop-engine), with sign-in over real OIDC HTTP.
"""

import asyncio
import json
import os
import pathlib
import secrets
import sqlite3
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

from hub_mcp import auth, graph, loop_control, loops, server, work
from test_http_auth import KEY, _config, _token, _Uvicorn
from test_loop_control import LOOP_TOKEN, _session_calls

LOOP_SCHEMA = (pathlib.Path(__file__).parent / "loop_schema.sql").read_text(encoding="utf-8")
DSN_ENV, LOOP_ENV = graph.GRAPH_DSN_ENV, loops.LOOP_DB_ENV
CONTROL = ("work_create", "work_claim", "work_update", "work_handoff", "work_release", "work_comment")
SAMPLE = {
    "work_create": {"title": "Build the board", "task_id": "board-ui", "labels": ["ui"]},
    "work_claim": {"task_id": "board-ui", "actor": "rex", "expected_version": 1},
    "work_update": {"task_id": "board-ui", "expected_version": 2, "status": "review", "run_id": "run-7"},
    "work_handoff": {"task_id": "board-ui", "actor": "rex", "to_agent": "codex", "note": "please review"},
    "work_release": {"task_id": "board-ui", "actor": "codex"},
    "work_comment": {"task_id": "board-ui", "actor": "neon", "body": "looks good"},
}
CALLS = {
    "work_create": lambda a: work.create(**a), "work_claim": lambda a: work.claim(**a),
    "work_update": lambda a: work.update(**a), "work_handoff": lambda a: work.handoff(**a),
    "work_release": lambda a: work.release(**a), "work_comment": lambda a: work.comment(**a),
}

# loop-engine's SQLite tables (its work_store.py), the columns hub-mcp reads.
SQLITE_WORK = """
CREATE TABLE work_tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL, priority TEXT NOT NULL, assignee_agent_id TEXT, created_by TEXT NOT NULL, claimed_by TEXT,
  claimed_at TEXT, parent_task_id TEXT, run_id TEXT, repo TEXT NOT NULL DEFAULT '', spec_ref TEXT NOT NULL DEFAULT '',
  labels TEXT NOT NULL DEFAULT '[]', acceptance TEXT NOT NULL DEFAULT '[]', version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, depends_on TEXT NOT NULL DEFAULT '[]');
CREATE TABLE work_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES work_tasks (id),
  kind TEXT NOT NULL, actor TEXT NOT NULL, from_agent TEXT, to_agent TEXT, body TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
"""


def at(minute: int) -> str:
    return f"2026-12-05T09:{minute:02d}:00.000000+00:00"


TASKS = [
    # id, title, status, priority, assignee, claimed_by, claimed_at, run_id, repo, labels, acceptance, version, minute
    ("board-ui", "Build the /work board", "review", "p1", "codex", None, None, "run-7", "central-hub-app",
     ["ui", "web"], [{"text": "Kanban", "done": True}, {"text": "Inspector", "done": False}], 4, 30),
    ("mcp-tools", "Wire work_* tools", "in_progress", "p0", "neon", "neon", at(20), None, "central-hub-app",
     ["mcp"], [], 2, 20),
    ("schema", "Add loop.work_tasks", "done", "p1", "rex", None, None, None, "central-hub-app", [], [], 3, 10),
    ("notes", "Write the research note", "backlog", "p3", None, None, None, None, "agent-notebook", ["docs"], [], 1, 5),
]
EVENTS = [
    ("board-ui", "created", "owner", None, None, "", {"priority": "p1", "status": "ready"}, 1),
    ("board-ui", "claimed", "rex", None, "rex", "", {"forced": False}, 2),
    ("board-ui", "handoff", "rex", "rex", "codex", "Built it; please review.", {"status_to": "review"}, 3),
    ("board-ui", "comment", "neon", None, None, "Looks good.", {}, 4),
    ("mcp-tools", "created", "owner", None, None, "", {}, 1),
    ("mcp-tools", "claimed", "neon", None, "neon", "", {"forced": False}, 20),
]


def rows():
    out = []
    for (tid, title, status, prio, assignee, holder, held_at, run, repo, labels, acceptance, version, minute) in TASKS:
        out.append(("work_tasks", ("id", "title", "description", "status", "priority", "assignee_agent_id",
                                   "created_by", "claimed_by", "claimed_at", "run_id", "repo", "labels", "acceptance",
                                   "version", "created_at", "updated_at"),
                    (tid, title, f"## {title}\n", status, prio, assignee, "owner", holder, held_at, run, repo,
                     json.dumps(labels), json.dumps(acceptance), version, at(0), at(minute))))
    for tid, kind, actor, src, dst, body, meta, minute in EVENTS:
        out.append(("work_events", ("task_id", "kind", "actor", "from_agent", "to_agent", "body", "meta", "created_at"),
                    (tid, kind, actor, src, dst, body, json.dumps(meta), at(minute))))
    return out


def build_sqlite(path) -> None:
    con = sqlite3.connect(path)
    con.executescript(SQLITE_WORK)
    for table, columns, values in rows():
        con.execute(f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' * len(values))})", values)
    con.commit()
    con.close()


@pytest.fixture
def clean_env(monkeypatch):
    for name in (DSN_ENV, graph.GRAPH_DB_ENV, LOOP_ENV, "PGPASSWORD", "PGPASSFILE", loop_control.URL_ENV,
                 loop_control.TOKEN_FILE_ENV, loop_control.ADMIN_GROUPS_ENV):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HUB_MCP_C1_MODE", "disabled")
    monkeypatch.setattr(auth, "_http_app_built", False)
    return monkeypatch


@pytest.fixture
def lite(clean_env, tmp_path):
    path = tmp_path / "loop.sqlite"
    build_sqlite(path)
    clean_env.setenv(LOOP_ENV, str(path))
    return path


# ---------- the reads, from SQLite ----------

def test_work_list_orders_p0_first_counts_every_status_and_filters(lite):
    answer = work.work_list()
    assert answer["available"] is True and answer["store"] == "sqlite"
    assert [t["id"] for t in answer["tasks"]] == ["mcp-tools", "board-ui", "schema", "notes"]
    assert answer["counts_by_status"] == {"backlog": 1, "ready": 0, "in_progress": 1, "review": 1, "blocked": 0,
                                          "done": 1, "cancelled": 0}
    first = answer["tasks"][0]
    assert (first["claimed_by"], first["claimed_at"], first["labels"], first["version"]) == (
        "neon", at(20), ["mcp"], 2)
    assert "description" not in first
    assert [t["id"] for t in work.work_list(label="ui")["tasks"]] == ["board-ui"]
    assert [t["id"] for t in work.work_list(assignee="neon")["tasks"]] == ["mcp-tools"]
    assert [t["id"] for t in work.work_list(repo="agent-notebook")["tasks"]] == ["notes"]
    assert [t["id"] for t in work.work_list(status="done", priority="p1")["tasks"]] == ["schema"]
    cut = work.work_list(limit=2)
    assert (cut["count"], cut["truncated"]) == (2, True)


def test_a_label_is_matched_in_the_statement_so_no_task_is_cut_off(lite):
    """The label filter is the store's own JSON test, before the limit: a labelled task behind 5,000 others is found."""
    con = sqlite3.connect(lite)
    con.executemany(
        "INSERT INTO work_tasks (id, title, status, priority, created_by, labels, created_at, updated_at)"
        " VALUES (?, 'filler', 'ready', 'p0', 'owner', '[\"bulk\"]', ?, ?)",
        [(f"bulk-{i:05d}", at(59), at(59)) for i in range(5000)])
    con.commit()
    con.close()
    rare = work.work_list(label="docs", limit=1)
    assert ([t["id"] for t in rare["tasks"]], rare["truncated"]) == (["notes"], False)
    bulk = work.work_list(label="bulk", limit=200)
    assert (bulk["count"], bulk["truncated"]) == (200, True)


def test_work_get_has_the_task_and_its_handoff_timeline_in_order(lite):
    answer = work.work_get("board-ui")
    task = answer["task"]
    assert (task["status"], task["assignee_agent_id"], task["run_id"], task["description"]) == (
        "review", "codex", "run-7", "## Build the /work board\n")
    assert task["acceptance"] == [{"text": "Kanban", "done": True}, {"text": "Inspector", "done": False}]
    assert [(e["kind"], e["from_agent"], e["to_agent"]) for e in answer["events"]] == [
        ("created", None, None), ("claimed", None, "rex"), ("handoff", "rex", "codex"), ("comment", None, None)]
    assert answer["events"][2]["body"] == "Built it; please review." and answer["events_total"] == 4
    assert work.work_get("ghost") == {"available": False, "reason": "task_not_found"}


@pytest.mark.parametrize("call", [
    lambda: work.work_list(status="doing"), lambda: work.work_list(priority="P0"), lambda: work.work_list(limit=0),
    lambda: work.work_list(limit=201), lambda: work.work_list(assignee="Not An Agent"),
    lambda: work.work_list(label="x' OR 1=1"), lambda: work.work_get("../etc"), lambda: work.work_get(""),
])
def test_bad_read_arguments_raise_before_any_store_is_opened(clean_env, call):
    def refuse(*a, **k):
        raise AssertionError("a store was opened")
    clean_env.setattr(loops.sqlite3, "connect", refuse)
    with pytest.raises(ValueError):
        call()


def test_a_store_without_the_board_is_schema_unavailable_and_off_is_not_configured(clean_env, tmp_path):
    assert work.work_list() == {"available": False, "reason": "not_configured"}
    path = tmp_path / "runs-only.sqlite"
    con = sqlite3.connect(path)
    con.executescript("CREATE TABLE runs (run_id TEXT); CREATE TABLE steps (seq INT); CREATE TABLE events (e INT);")
    con.close()
    clean_env.setenv(LOOP_ENV, str(path))
    assert work.work_list() == {"available": False, "reason": "loop_schema_unavailable"}
    assert work.work_get("board-ui") == {"available": False, "reason": "loop_schema_unavailable"}


def test_the_reads_change_nothing_and_every_reason_is_a_fixed_code(lite):
    before = pathlib.Path(lite).read_bytes()
    work.work_list()
    work.work_get("board-ui")
    assert pathlib.Path(lite).read_bytes() == before
    assert work.REASONS <= loops.REASONS | {"task_not_found"} and "run_not_found" not in work.REASONS


def test_the_server_lists_and_calls_the_read_tools(lite):
    async def run():
        tools = {t.name for t in await server.mcp.list_tools()}
        assert {"work_list", "work_get", *CONTROL} <= tools
        res = await server.mcp.call_tool("work_get", {"task_id": "mcp-tools"})
        content = res[0] if isinstance(res, tuple) else res.content
        return json.loads("".join(c.text for c in content if c.type == "text"))

    assert asyncio.run(run())["task"]["claimed_by"] == "neon"


# ---------- the reads, from PostgreSQL 16 ----------

ADMIN_DSN = os.environ.get("TEST_PG_DSN", "").strip()
ROLES = ("work_reader",)  # its own role, never another module's, so their fixtures cannot drop each other's
PREFIX = "hubmcp_work_"


@pytest.fixture(scope="module")
def pg_board(tmp_path_factory):
    """A database with tests/loop_schema.sql applied twice, the rows above, and SELECT on the task board (and nothing
    else of schema loop) for a read-only login role."""
    if not ADMIN_DSN:
        if os.environ.get("HUB_MCP_REQUIRE_PG") == "1":
            pytest.fail("HUB_MCP_REQUIRE_PG=1 but TEST_PG_DSN is not set")
        pytest.skip("TEST_PG_DSN is not set (no PostgreSQL 16 server)")
    keys = conninfo_to_dict(ADMIN_DSN)
    host, port = keys.get("host", "127.0.0.1"), str(keys.get("port", "5432"))
    password = secrets.token_hex(12)
    pgpass = tmp_path_factory.mktemp("work-pg") / "pgpass"
    pgpass.write_text(f"{host}:*:*:work_reader:{password}\n")
    pgpass.chmod(0o600)
    db = PREFIX + secrets.token_hex(4)

    def admin(name="postgres"):
        return psycopg.connect(ADMIN_DSN, dbname=name, autocommit=True)

    with admin() as con:
        assert con.info.server_version // 10000 == 16
        con.execute("DROP ROLE IF EXISTS work_reader")
        con.execute(sql.SQL("CREATE ROLE work_reader LOGIN PASSWORD {}").format(sql.Literal(password)))
        con.execute("ALTER ROLE work_reader SET default_transaction_read_only = on")
        con.execute(sql.SQL("CREATE DATABASE {} TEMPLATE template0 ENCODING 'UTF8'").format(sql.Identifier(db)))
        con.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO work_reader").format(sql.Identifier(db)))
    try:
        with admin(db) as con:
            con.execute(LOOP_SCHEMA)
            con.execute(LOOP_SCHEMA)
            casts = {"labels": "::jsonb", "acceptance": "::jsonb", "meta": "::jsonb", "claimed_at": "::timestamptz",
                     "created_at": "::timestamptz", "updated_at": "::timestamptz"}
            for table, columns, values in rows():
                marks = ", ".join("%s" + casts.get(c, "") for c in columns)
                con.execute(f"INSERT INTO loop.{table} ({', '.join(columns)}) VALUES ({marks})", values)
            con.execute("GRANT USAGE ON SCHEMA loop TO work_reader")
            con.execute("GRANT SELECT ON loop.work_tasks, loop.work_events TO work_reader")
        yield {"dsn": f"host={host} port={port} dbname={db} user=work_reader sslmode=disable", "pgpass": pgpass,
               "admin": lambda: admin(db)}
    finally:
        with admin() as con:
            con.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(db)))
            con.execute("DROP ROLE IF EXISTS work_reader")


@pytest.fixture
def on_pg(pg_board, clean_env):
    clean_env.setenv("PGPASSFILE", str(pg_board["pgpass"]))
    clean_env.setenv(DSN_ENV, pg_board["dsn"])
    return pg_board


PG_CASES = [
    lambda: work.work_list(), lambda: work.work_list(label="ui"), lambda: work.work_list(status="done"),
    lambda: work.work_list(assignee="neon", limit=1), lambda: work.work_get("board-ui"),
    lambda: work.work_get("mcp-tools"), lambda: work.work_get("ghost"),
]


@pytest.mark.parametrize("case", range(len(PG_CASES)))
def test_pg_answers_equal_sqlite_for_the_same_rows(on_pg, clean_env, tmp_path, case):
    from_pg = PG_CASES[case]()
    twin = tmp_path / "twin.sqlite"
    build_sqlite(twin)
    clean_env.delenv(DSN_ENV)
    clean_env.setenv(LOOP_ENV, str(twin))
    from_sqlite = PG_CASES[case]()
    if from_pg.get("available"):
        assert from_pg.pop("store") == "postgres" and from_sqlite.pop("store") == "sqlite"
    assert from_pg == from_sqlite


def test_pg_reader_reads_the_board_but_cannot_write_it_and_reads_change_nothing(on_pg):
    def snapshot():
        with on_pg["admin"]() as con:
            return [con.execute(f"SELECT md5(string_agg(t::text, ',' ORDER BY t::text)) FROM loop.{t} AS t").fetchone()
                    for t in ("work_tasks", "work_events")]

    before = snapshot()
    for case in PG_CASES:
        case()
    assert snapshot() == before
    with psycopg.connect(on_pg["dsn"], autocommit=True) as con:
        for statement in ("UPDATE loop.work_tasks SET title = 'x'",
                          "INSERT INTO loop.work_events (task_id, kind, actor) VALUES ('notes', 'comment', 'x')"):
            with pytest.raises(psycopg.Error):
                con.execute(statement)
    assert loops.runs() == {"available": False, "reason": "loop_schema_unreadable"}  # no grant on loop.runs
    assert os.environ[DSN_ENV] not in json.dumps(work.work_get("board-ui"))


# ---------- the changes, through loop-engine ----------

class MockTasks:
    """loop-engine serve's /workbench/tasks/*, scripted: one task whose holder and version move as the real ones do."""

    def __init__(self, token: str = LOOP_TOKEN):
        self.token, self.requests, self.task = token, [], None
        mock = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def _answer(self, method):
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0") or 0))
                body = json.loads(raw) if raw else None
                mock.requests.append({"method": method, "path": self.path, "headers": dict(self.headers),
                                      "body": body})
                status, answer = (401, {"error": "unauthorized"}) if self.headers.get(
                    "Authorization") != f"Bearer {mock.token}" else mock.route(method, self.path, body)
                data = json.dumps(answer).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):  # noqa: N802
                self._answer("GET")

            def do_POST(self):  # noqa: N802
                self._answer("POST")

            def do_PATCH(self):  # noqa: N802
                self._answer("PATCH")

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def route(self, method, path, body):
        parts = path.split("/")[1:]
        if parts == ["workbench", "tasks"] and method == "POST":
            if body.get("title") == "leaky":
                return 400, {"error": f"echo {LOOP_TOKEN} at {self.url}"}
            self.task = {"id": body.get("id", "made-1"), "version": 1, "claimed_by": None, "status": "ready",
                         "assignee_agent_id": None}
            return 201, {"task": dict(self.task), "events": [{"kind": "created"}]}
        if self.task is None or parts[2] != self.task["id"]:
            return 404, {"error": "no such task"}
        action = parts[3] if len(parts) == 4 else None
        expected = (body or {}).get("expected_version")
        if expected is not None and expected != self.task["version"]:
            return 409, {"error": "the task changed since the version you read; read it again"}
        if action == "claim":
            if self.task["claimed_by"] not in (None, body["actor"]) and not body.get("force"):
                return 409, {"error": "the task is claimed by another agent; claim it with force and a force_reason"}
            self.task.update(claimed_by=body["actor"], status="in_progress", version=self.task["version"] + 1)
            return 200, {"task": dict(self.task), "events": [{"kind": "claimed"}]}
        if action == "handoff":
            self.task.update(claimed_by=None, assignee_agent_id=body["to_agent"], version=self.task["version"] + 1)
            return 200, {"task": dict(self.task), "events": [{"kind": "handoff", "from_agent": body["actor"],
                                                              "to_agent": body["to_agent"]}]}
        if action == "release":
            self.task.update(claimed_by=None, version=self.task["version"] + 1)
            return 200, {"task": dict(self.task), "events": [{"kind": "released"}]}
        if action == "comment":
            return 201, {"task": dict(self.task), "events": [{"kind": "comment"}]}
        if method == "PATCH":
            self.task.update({k: v for k, v in body.items() if k in ("status", "run_id")},
                             version=self.task["version"] + 1)
            return 200, {"task": dict(self.task), "events": [{"kind": "status_changed"}]}
        return 404, {"error": "not found"}

    def __enter__(self):
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def tasks_api(clean_env, tmp_path):
    token_file = tmp_path / "loop-token"
    token_file.write_text(LOOP_TOKEN + "\n")
    with MockTasks() as mock:
        clean_env.setenv(loop_control.URL_ENV, mock.url)
        clean_env.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        yield mock


def test_unconfigured_control_tools_answer_not_configured_and_make_no_call(clean_env):
    clean_env.setattr(loop_control, "_opener", lambda: pytest.fail("no call may be made"))
    for name in CONTROL:
        assert CALLS[name](SAMPLE[name]) == {"available": False, "reason": "loop_control_not_configured"}


def test_create_claim_update_handoff_release_comment_lifecycle_over_loopback(tasks_api):
    made = work.create("Build the board", task_id="board-ui", labels=["ui"], acceptance=[{"text": "Kanban"}])
    assert (made["ok"], made["status"], made["result"]["task"]["id"]) == (True, 201, "board-ui")
    claimed = work.claim("board-ui", "rex", expected_version=1)
    assert claimed["ok"] is True and claimed["result"]["task"]["claimed_by"] == "rex"
    taken = work.claim("board-ui", "codex")
    assert (taken["ok"], taken["status"], taken["reason"]) == (False, 409, "conflict")
    assert "claimed by another agent" in taken["detail"]
    stale = work.update("board-ui", expected_version=1, status="review")
    assert (stale["status"], stale["reason"]) == (409, "conflict")
    updated = work.update("board-ui", expected_version=2, status="review", run_id="run-7", actor="rex")
    assert updated["ok"] is True and updated["result"]["task"]["run_id"] == "run-7"
    handed = work.handoff("board-ui", "rex", "codex", "please review", status="review")
    assert handed["result"]["events"][0] == {"kind": "handoff", "from_agent": "rex", "to_agent": "codex"}
    assert work.release("board-ui", "codex", note="done for today")["ok"] is True
    assert work.comment("board-ui", "neon", "looks good")["status"] == 201
    forced = work.claim("board-ui", "neon", force=True, force_reason="codex is offline")
    assert forced["ok"] is True
    assert [(r["method"], r["path"], r["body"]) for r in tasks_api.requests] == [
        ("POST", "/workbench/tasks", {"title": "Build the board", "labels": ["ui"], "acceptance": [{"text": "Kanban"}],
                                      "id": "board-ui"}),
        ("POST", "/workbench/tasks/board-ui/claim", {"actor": "rex", "expected_version": 1}),
        ("POST", "/workbench/tasks/board-ui/claim", {"actor": "codex"}),
        ("PATCH", "/workbench/tasks/board-ui", {"expected_version": 1, "status": "review"}),
        ("PATCH", "/workbench/tasks/board-ui", {"expected_version": 2, "status": "review", "run_id": "run-7",
                                                "actor": "rex"}),
        ("POST", "/workbench/tasks/board-ui/handoff", {"actor": "rex", "to_agent": "codex", "note": "please review",
                                                       "status": "review"}),
        ("POST", "/workbench/tasks/board-ui/release", {"actor": "codex", "note": "done for today"}),
        ("POST", "/workbench/tasks/board-ui/comment", {"actor": "neon", "body": "looks good"}),
        ("POST", "/workbench/tasks/board-ui/claim", {"actor": "neon", "force_reason": "codex is offline",
                                                     "force": True}),
    ]
    assert all(r["headers"]["Authorization"] == f"Bearer {LOOP_TOKEN}" for r in tasks_api.requests)


@pytest.mark.parametrize("call", [
    lambda: work.create(""), lambda: work.create("x", status="done"), lambda: work.create("a\nb"),
    lambda: work.create("x", labels=["UI"]), lambda: work.create("x", acceptance=[{"text": "a", "who": "b"}]),
    lambda: work.create("x", task_id="Bad Id"), lambda: work.claim("board-ui", "Rex"),
    lambda: work.claim("board-ui", "rex", force=True), lambda: work.claim("board-ui", "rex", force_reason="x"),
    lambda: work.update("board-ui", expected_version=0, status="review"),
    lambda: work.update("board-ui", expected_version=1), lambda: work.update("board-ui", 1, status="doing"),
    lambda: work.handoff("board-ui", "rex", "rex", "me"), lambda: work.handoff("board-ui", "rex", "codex", ""),
    lambda: work.handoff("board-ui", "rex", "codex", "n", status="done"),
    lambda: work.comment("board-ui", "neon", "x\x00"), lambda: work.comment("../x", "neon", "x"),
])
def test_bad_arguments_are_refused_before_any_call(tasks_api, call):
    with pytest.raises(ValueError):
        call()
    assert tasks_api.requests == []


def test_a_refusal_echoing_the_token_or_url_is_redacted(tasks_api):
    answer = work.create("leaky")
    assert (answer["ok"], answer["status"], answer["reason"]) == (False, 400, "bad_request")
    assert LOOP_TOKEN not in json.dumps(answer) and tasks_api.url not in json.dumps(answer)


def test_a_viewer_is_refused_every_change_but_reads_over_oidc(tasks_api, lite):
    app = server.build_http_app(oidc=_config(), key_resolver=lambda token: KEY.public_key())
    calls = [("work_list", {"limit": 2}), ("work_get", {"task_id": "board-ui"})] + [(n, SAMPLE[n]) for n in CONTROL]
    with _Uvicorn(app) as base:
        viewer = asyncio.run(asyncio.wait_for(_session_calls(base, _token(groups=["lab-viewers"]), calls), 60))
        admin = asyncio.run(asyncio.wait_for(_session_calls(base, _token(groups=["lab-admins"]), calls), 60))
    assert viewer[0][1]["count"] == 2 and viewer[1][1]["task"]["id"] == "board-ui"
    for is_error, answer in viewer[2:]:
        assert is_error is False and answer == {"available": False, "reason": "forbidden_admin_required"}
    answers = [a for _, a in admin[2:]]
    assert all(a["available"] is True and a["ok"] is True for a in answers), answers
    assert [r["path"] for r in tasks_api.requests] == [
        "/workbench/tasks", "/workbench/tasks/board-ui/claim", "/workbench/tasks/board-ui",
        "/workbench/tasks/board-ui/handoff", "/workbench/tasks/board-ui/release", "/workbench/tasks/board-ui/comment"]


# ---------- spec 0040: the task organization graph ----------

def test_reads_derive_blocked_by_and_dag_ready_from_depends_on(clean_env, tmp_path):
    path = tmp_path / "dag.sqlite"
    build_sqlite(path)
    con = sqlite3.connect(path)
    con.execute("UPDATE work_tasks SET depends_on = ? WHERE id = 'notes'", (json.dumps(["schema", "mcp-tools"]),))
    con.execute("UPDATE work_tasks SET depends_on = ? WHERE id = 'board-ui'", (json.dumps(["schema"]),))
    con.commit()
    con.close()
    clean_env.setenv(LOOP_ENV, str(path))
    tasks = {t["id"]: t for t in work.work_list()["tasks"]}
    assert (tasks["notes"]["depends_on"], tasks["notes"]["blocked_by"], tasks["notes"]["dag_ready"]) == (
        ["schema", "mcp-tools"], ["mcp-tools"], False)
    assert (tasks["board-ui"]["blocked_by"], tasks["board-ui"]["dag_ready"]) == ([], False)  # in review, not ready
    assert (tasks["schema"]["depends_on"], tasks["schema"]["blocked_by"]) == ([], [])
    one = work.work_get("notes")["task"]
    assert (one["blocked_by"], one["dag_ready"]) == (["mcp-tools"], False)


def test_create_and_update_send_depends_on_and_refuse_a_bad_one_before_any_call(tasks_api):
    work.create("Wire the DAG", task_id="dag", depends_on=["schema", "board-ui"])
    work.update("dag", expected_version=1, depends_on=[])
    assert [(r["method"], r["body"].get("depends_on")) for r in tasks_api.requests] == [
        ("POST", ["schema", "board-ui"]), ("PATCH", [])]
    for bad in (lambda: work.create("x", depends_on="schema"), lambda: work.create("x", depends_on=["Bad Id"]),
                lambda: work.update("dag", 1, depends_on=[f"t{i}" for i in range(21)])):
        with pytest.raises(ValueError):
            bad()
    assert len(tasks_api.requests) == 2
