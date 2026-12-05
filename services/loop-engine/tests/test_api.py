"""Spec 0021: loop-engine's read and control API (`loop-engine serve`), on loopback, over a SQLite checkpoint file and
over PostgreSQL 16 (conftest's `pg_server`). Each test talks HTTP to a real server; none reaches beyond loopback.
"""

import http.client
import json
import os
import re
import subprocess
import sys
import threading

import pytest
from conftest import SERVICE, starter
from fakes import artifact, fakes

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.cli import main
from loop_engine.pg_checkpoint import PgCheckpointStore
from loop_engine.runner import run_graph

PR = starter("pr-review-loop")
TOKEN = "t0k-" + "x" * 28 + "-not-a-real-token"


def seed(store) -> dict:
    """A delivered run, a run paused at its ask, and a run still RUNNING."""
    _, _, _, ex = fakes(judges={"code_review": ["FAIL", "PASS"]})
    done = run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="done-1")
    _, _, _, ex = fakes(judges={"security": "ESCALATE"})
    paused = run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="ask-1")
    store.create_run("live-1", "pr-review-loop/v1", "b" * 64, {"brief": "x"})
    assert (done["status"], paused["status"]) == ("DELIVERED", "PAUSED_ASK")
    return {"done": done, "paused": paused}


class Client:
    def __init__(self, port: int, token: str | None = None) -> None:
        self.port, self.token = port, token

    def call(self, method: str, path: str, body=None, headers=None, raw: bytes | None = None):
        con = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        hdrs = dict(headers or {})
        if self.token is not None:
            hdrs.setdefault("Authorization", f"Bearer {self.token}")
        data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
        if data is not None:
            hdrs.setdefault("Content-Type", "application/json")
        con.request(method, path, body=data, headers=hdrs)
        res = con.getresponse()
        text = res.read().decode()
        con.close()
        return res.status, json.loads(text), dict(res.getheaders())

    def get(self, path):
        status, body, _ = self.call("GET", path)
        return status, body

    def post(self, path, body):
        status, body, _ = self.call("POST", path, body)
        return status, body


@pytest.fixture
def served():
    """Start make_server on a free loopback port over `factory`; stop it after the test."""
    servers = []

    def start(factory, token=None):
        server = api.make_server(factory, "127.0.0.1", 0, token, quiet=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], token)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


@pytest.fixture
def sqlite_file(tmp_path):
    path = str(tmp_path / "runs.sqlite")
    with CheckpointStore(path) as store:
        runs = seed(store)
    return path, runs


# --- the routes, on SQLite ---------------------------------------------------------------------------------------------


def test_healthz_runs_and_detail(served, sqlite_file):
    path, runs = sqlite_file
    c = served(lambda: CheckpointStore(path))
    assert c.get("/healthz") == (200, {"status": "ok", "live_enabled": False})
    status, body = c.get("/runs")
    assert status == 200 and body["count"] == 3 and body["limit"] == 20
    assert [r["run_id"] for r in body["runs"]] == ["live-1", "ask-1", "done-1"]  # last changed first
    assert set(body["runs"][0]) == {"run_id", "graph_id", "status", "final_node", "receipt_sha256", "created_at",
                                    "updated_at"}
    assert c.get("/runs?status=DELIVERED&limit=1")[1]["runs"][0]["receipt_sha256"] == runs["done"]["receipt_sha256"]
    assert c.get("/runs?status=FAILED")[1]["runs"] == []

    status, detail = c.get("/runs/done-1")
    assert status == 200
    assert detail["run"]["status"] == "DELIVERED" and detail["receipt"] == runs["done"]
    assert detail["steps_total"] == len(detail["steps"]) and detail["steps"][0]["node_id"] == "build"
    assert "output" not in detail["steps"][0] and "inputs" not in detail["run"]
    assert [e["kind"] for e in detail["events"]] == ["created", "finished"]
    assert detail["frontier"]["settled_steps"] == len(runs["done"]["steps"])
    assert detail["pending_ask"] is None

    ask = c.get("/runs/ask-1")[1]
    assert ask["pending_ask"]["node_id"] == "escalate" and ask["pending_ask"]["question"]


def test_steer_queues_a_message_for_the_next_worker(served, sqlite_file):
    path, _ = sqlite_file
    c = served(lambda: CheckpointStore(path))
    status, body = c.post("/runs/live-1/steer", {"message": "keep the change small"})
    assert status == 202 and body["queued"] is True and isinstance(body["steer_id"], int)
    with CheckpointStore(path) as store:
        assert store.consume_steer("live-1", 0) == ["keep the change small"]
        assert [e["kind"] for e in store.events("live-1")][-1] == "steer"
    # A finished run takes no steer; an unknown run is 404.
    assert c.post("/runs/done-1/steer", {"message": "late"})[0] == 409
    assert c.post("/runs/nope-1/steer", {"message": "x"})[0] == 404


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"message": ""},
        {"message": "x" * 4001},
        {"message": 7},
        {"message": "ok", "extra": 1},
        {"message": "nul\x00"},
        ["message"],
    ],
)
def test_steer_bodies_are_strict(served, sqlite_file, body):
    path, _ = sqlite_file
    c = served(lambda: CheckpointStore(path))
    assert c.post("/runs/live-1/steer", body)[0] == 400
    with CheckpointStore(path) as store:
        assert store.consume_steer("live-1", 0) == []


def test_steer_needs_json_and_a_bounded_length(served, sqlite_file):
    path, _ = sqlite_file
    c = served(lambda: CheckpointStore(path))
    assert c.call("POST", "/runs/live-1/steer", raw=b"message=hi", headers={"Content-Type": "text/plain"})[0] == 415
    assert c.call("POST", "/runs/live-1/steer", raw=b"{not json")[0] == 400
    assert c.call("POST", "/runs/live-1/steer", raw=b"x" * (api.MAX_BODY + 1))[0] == 413


def test_answer_records_yes_or_no_for_a_paused_run_and_a_resume_delivers(served, sqlite_file):
    path, _ = sqlite_file
    c = served(lambda: CheckpointStore(path))
    assert c.post("/runs/ask-1/answer", {"answer": "MAYBE"})[0] == 400
    assert c.post("/runs/ask-1/answer", {"answer": "YES", "why": "x"})[0] == 400
    assert c.post("/runs/live-1/answer", {"answer": "YES"})[0] == 409  # no question waiting
    assert c.post("/runs/done-1/answer", {"answer": "YES"})[0] == 409
    status, body = c.post("/runs/ask-1/answer", {"answer": "YES"})
    assert (status, body) == (202, {"run_id": "ask-1", "answer": "YES", "recorded": True})
    assert c.post("/runs/ask-1/answer", {"answer": "NO"})[0] == 409  # answered once
    with CheckpointStore(path) as store:
        _, _, _, ex = fakes(judges={"security": "ESCALATE"})
        receipt = run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="ask-1", resume=True)
    assert (receipt["status"], receipt["final_node"]) == ("DELIVERED", "deliver_pr")


@pytest.mark.parametrize(
    "method,path,status",
    [
        ("GET", "/runs/bad%20id", 400),
        ("GET", "/runs/..%2Fetc", 400),
        ("GET", "/runs/nope-1", 404),
        ("GET", "/runs?limit=0", 400),
        ("GET", "/runs?limit=51", 400),
        ("GET", "/runs?limit=x", 400),
        ("GET", "/runs?status=DONE", 400),
        ("GET", "/runs?other=1", 400),
        ("GET", "/nothing", 404),
        ("GET", "/runs/done-1/steer", 405),
        ("DELETE", "/runs/done-1", 405),
        ("POST", "/runs/done-1/other", 404),
    ],
)
def test_bad_requests_are_refused_with_fixed_json(served, sqlite_file, method, path, status):
    db, _ = sqlite_file
    c = served(lambda: CheckpointStore(db))
    got, body, headers = c.call(method, path)
    assert got == status and set(body) == {"error"}
    assert headers["Content-Type"] == "application/json" and headers["Cache-Control"] == "no-store"


# --- fail closed -------------------------------------------------------------------------------------------------------


def test_a_token_is_required_on_every_path_but_healthz(served, sqlite_file):
    path, _ = sqlite_file
    c = served(lambda: CheckpointStore(path), token=TOKEN)
    assert c.get("/runs")[0] == 200
    anon = Client(c.port)
    assert anon.get("/healthz") == (200, {"status": "ok", "live_enabled": False})
    for method, route, body in (("GET", "/runs", None), ("GET", "/runs/done-1", None),
                                ("POST", "/runs/live-1/steer", {"message": "x"}),
                                ("POST", "/runs/ask-1/answer", {"answer": "YES"})):
        for headers in ({}, {"Authorization": "Bearer wrong-" + TOKEN}, {"Authorization": TOKEN},
                        {"Authorization": "Basic " + TOKEN}):
            status, answer, hdrs = anon.call(method, route, body, headers=headers)
            assert (status, answer) == (401, {"error": "unauthorized"})
            assert hdrs["WWW-Authenticate"] == 'Bearer realm="loop-engine"'
            assert TOKEN not in json.dumps(answer) + json.dumps(hdrs)
    with CheckpointStore(path) as store:  # nothing was written by the refused calls
        assert store.consume_steer("live-1", 0) == [] and store.pending_ask("ask-1") is not None


@pytest.mark.parametrize("host", ["0.0.0.0", "::", "192.0.2.10"])
def test_a_host_other_than_loopback_needs_a_token(host):
    with pytest.raises(api.StartupError, match="needs --bearer-token-env"):
        api.make_server(lambda: CheckpointStore(), host, 0, None)
    with pytest.raises(api.StartupError, match="at least 16"):
        api.check_bind(host, "short")
    api.check_bind(host, TOKEN)  # allowed with a token; this test binds nothing there


def test_store_failures_and_crashes_leak_nothing(served, sqlite_file):
    secret = "host=db.internal.example password=hunter2"

    def broken():
        raise RuntimeError(f"cannot connect: {secret}")

    c = served(broken)
    for path in ("/runs", "/runs/done-1"):
        status, body, _ = c.call("GET", path)
        assert (status, body) == (500, {"error": "internal error"})
    from loop_engine.checkpoint import CheckpointError

    def refused():
        raise CheckpointError(f"the checkpoint database refused the request {secret}")

    c2 = served(refused)
    assert c2.call("GET", "/runs")[:2] == (503, {"error": "the checkpoint store is unavailable"})


# --- the command, as a process -----------------------------------------------------------------------------------------


def serve_process(args, env=None):
    proc = subprocess.Popen(
        [sys.executable, "-B", "-m", "loop_engine", "serve", *args],
        cwd=SERVICE,
        env={**os.environ, "PYTHONPATH": str(SERVICE / "src"), **(env or {})},
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    return proc


def test_the_serve_command_listens_on_loopback_and_never_logs_the_token(sqlite_file):
    path, runs = sqlite_file
    proc = serve_process(["--db", path, "--port", "0", "--bearer-token-env", "LE_TEST_TOKEN"],
                         {"LE_TEST_TOKEN": TOKEN})
    try:
        line = proc.stdout.readline()
        match = re.search(r"listening on http://127\.0\.0\.1:(\d+) \(bearer token required\)", line)
        assert match, line
        c = Client(int(match.group(1)), TOKEN)
        assert c.get("/healthz") == (200, {"status": "ok", "live_enabled": False})
        assert c.get("/runs/done-1")[1]["receipt"] == runs["done"]
        assert c.post("/runs/live-1/steer", {"message": "via the process"})[0] == 202
        assert Client(c.port).call("GET", "/runs", headers={"Authorization": "Bearer guess-" + TOKEN})[0] == 401
    finally:
        proc.terminate()
        out, err = proc.communicate(timeout=10)
    assert TOKEN not in line + out + err
    assert "GET /runs" in err  # the access log has the request line, and only it


@pytest.mark.parametrize(
    "args,env,words",
    [
        (["--host", "0.0.0.0"], {}, "needs --bearer-token-env"),
        (["--host", "0.0.0.0", "--bearer-token-env", "LE_UNSET_TOKEN"], {}, "LE_UNSET_TOKEN is not set"),
        (["--bearer-token-env", "LE_SHORT"], {"LE_SHORT": "abc"}, "at least 16"),
        (["--bearer-token-env", TOKEN], {}, "the name of an environment variable"),
        ([], {}, "needs --db FILE or --pg-dsn-env"),
    ],
)
def test_the_serve_command_refuses_to_start(sqlite_file, args, env, words, capsys, monkeypatch):
    path, _ = sqlite_file
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("LE_UNSET_TOKEN", raising=False)
    full = args + (["--db", path] if args else [])
    assert main(["serve", *full]) == 2
    err = capsys.readouterr().err
    assert words in err and TOKEN not in err


# --- on PostgreSQL 16 --------------------------------------------------------------------------------------------------


def test_the_api_over_postgres_answers_as_over_sqlite(served, pg_db, sqlite_file, monkeypatch, capsys):
    with PgCheckpointStore(pg_db) as store:
        runs = seed(store)
    c = served(lambda: PgCheckpointStore(pg_db))
    status, body = c.get("/runs")
    assert status == 200 and [r["run_id"] for r in body["runs"]] == ["live-1", "ask-1", "done-1"]
    detail = c.get("/runs/done-1")[1]
    assert detail["receipt"] == runs["done"]

    lite_path, _ = sqlite_file
    lite = served(lambda: CheckpointStore(lite_path)).get("/runs/done-1")[1]
    for key in ("receipt", "frontier", "steps_total", "pending_ask", "events_total"):
        assert detail[key] == lite[key], key
    # A panel's judges finish in any order, so rows are compared by step index, not by when they were written.
    assert sorted((s["step_index"], s["receipt_sha256"]) for s in detail["steps"]) == sorted(
        (s["step_index"], s["receipt_sha256"]) for s in lite["steps"]
    )

    assert c.post("/runs/live-1/steer", {"message": "from the API"})[0] == 202
    assert c.post("/runs/ask-1/answer", {"answer": "NO"})[0] == 202
    with PgCheckpointStore(pg_db) as store:
        assert store.consume_steer("live-1", 0) == ["from the API"]
        _, _, _, ex = fakes(judges={"security": "ESCALATE"})
        receipt = run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="ask-1", resume=True)
    assert (receipt["status"], receipt["final_node"]) == ("ABORTED", "rejected")


def test_an_answer_is_refused_while_a_controller_holds_the_run(served, pg_db):
    with PgCheckpointStore(pg_db) as store:
        seed(store)
    holder = PgCheckpointStore(pg_db)
    try:
        holder.lock_run("ask-1")
        c = served(lambda: PgCheckpointStore(pg_db))
        status, body = c.post("/runs/ask-1/answer", {"answer": "YES"})
        assert status == 409 and "holds the run" in body["error"]
        with PgCheckpointStore(pg_db) as store:
            assert store.pending_ask("ask-1") is not None  # nothing recorded
    finally:
        holder.close()


def test_serve_over_postgres_starts_and_never_shows_the_dsn(pg_db, monkeypatch):
    with PgCheckpointStore(pg_db) as store:
        seed(store)
    proc = serve_process(["--pg-dsn-env", "LE_API_DSN", "--port", "0"], {"LE_API_DSN": pg_db})
    try:
        line = proc.stdout.readline()
        port = int(re.search(r":(\d+) \(no token: loopback only\)", line).group(1))
        assert Client(port).get("/runs?limit=2")[1]["count"] == 2
    finally:
        proc.terminate()
        out, err = proc.communicate(timeout=10)
    assert pg_db not in line + out + err and "passfile" not in line + out + err


def test_serve_with_an_unreachable_database_refuses_to_start_without_the_dsn(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("LE_API_DSN", f"host={tmp_path} port=1 user=nobody-here dbname=none connect_timeout=2")
    assert main(["serve", "--pg-dsn-env", "LE_API_DSN", "--port", "0"]) == 2
    err = capsys.readouterr().err
    assert "cannot be reached" in err and "nobody-here" not in err and str(tmp_path) not in err
