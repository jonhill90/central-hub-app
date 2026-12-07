"""Spec 0046: an agent's live box (box_live.py) against a loopback HTTPS mock of the Kubernetes API (NetworkPolicy and
Job created, the pod watched and its log read, a command run through the exec WebSocket, the box stopped), connectors
bound to agents and listed in their prompts, and GitHub and Obsidian actions (connector_exec.py) against a loopback
HTTPS mock with a key from the workbench's vault: never leaked, a path that climbs refused, a private address refused,
every run on the change trail. The schema on SQLite and PostgreSQL 16 (conftest's `pg_server`): the upgrade from spec
0045's file, box_events append-only, facts_reader reading the boxes and never their events.
"""

import base64
import datetime
import hashlib
import json
import re
import shutil
import sqlite3
import ssl
import subprocess
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg
import pytest
from test_workbench import Client
from test_workbench_chat import HELLO, REPLIES, Recorder, seed, turn, wb  # noqa: F401 - wb is a fixture

from conftest import SERVICE

from loop_engine import api
from loop_engine.box_live import (BoxController, BoxError, BoxRefused, K8sClient, get_box, job_name, manifests_for_box,
                                  parse_command, scrub_private_keys)
from loop_engine.box_runner import box_spec
from loop_engine.checkpoint import CheckpointStore
from loop_engine.connector_exec import ConnectorExecutor, ConnectorRefused, check_path
from loop_engine.context_builder import bound_connectors, build_context
from loop_engine.secret_vault import FileVault
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchConflict, WorkbenchInvalid

TOKEN = "spec46-" + "t" * 24 + "-not-a-real-token"
SA_TOKEN = "sa-jwt-box-" + "j" * 24
GH_KEY = "ghp_" + "G" * 30 + "spec46"
def _pem(edge: str, label: str = "") -> str:
    """Build synthetic PEM/PGP key markers without putting a literal key header in source."""
    mid = f"{label} " if label else ""
    return f"-----{edge} {mid}" + "PRIVATE " + "KEY" + (" BLOCK" if label == "PGP" else "") + "-----"


PEM_BODY = ["MIIEowIBAAKCAQEAs3cr3tB0dyL1neOne", "c2Vjb25kU2VjcmV0Qm9keUxpbmVUd28=", "dGhpcmQ="]
PEM_LINES = "\n".join([_pem("BEGIN", "RSA"), *PEM_BODY, _pem("END", "RSA"), "after"]) + "\n"
OB_KEY = "obsidian-local-rest-" + "k" * 24 + "46"
NOW = datetime.datetime(2026, 12, 6, 12, 0, tzinfo=datetime.timezone.utc)
PUBLIC_IP = "93.184.216.34"  # what the injected resolver says a public name is; the connector dials loopback instead
AGENT = {"agent_id": "builder", "display_name": "Builder", "role": "Builds specs", "skills": ["tdd"]}


def clock():
    return NOW


# --- a throwaway CA'd certificate and the two loopback mocks -----------------------------------------------------------------


@pytest.fixture(scope="module")
def tls(tmp_path_factory):
    """A self-signed certificate for loopback and the test's made-up public names, made now and never kept."""
    openssl = shutil.which("openssl")
    if openssl is None:
        pytest.skip("openssl is not installed")
    where = tmp_path_factory.mktemp("tls46")
    cert, key = where / "cert.pem", where / "key.pem"
    subprocess.run([openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(key), "-out", str(cert),
                    "-days", "1", "-subj", "/CN=localhost",
                    "-addext", "subjectAltName=DNS:localhost,DNS:api.github.test,IP:127.0.0.1"],
                   check=True, capture_output=True, timeout=60)
    return str(cert), str(key)


def _serve_tls(handler, tls):
    cert, key = tls
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class _Base(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    state: dict = {}

    def log_message(self, *args):
        pass

    def _answer(self, status, body=None, ctype="application/json"):
        data = body if isinstance(body, bytes) else b"" if body is None else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        return json.loads(self.rfile.read(length)) if length else None

    def do_GET(self):  # noqa: N802
        self._handle("GET")

    def do_POST(self):  # noqa: N802
        self._handle("POST")

    def do_DELETE(self):  # noqa: N802
        self._handle("DELETE")


def _frame(payload: bytes, opcode=0x2) -> bytes:
    n = len(payload)
    head = bytes([0x80 | opcode]) + (bytes([n]) if n < 126 else bytes([126]) + n.to_bytes(2, "big"))
    return head + payload


class _K8s(_Base):
    """The Kubernetes API's NetworkPolicy, Job, Pod, log and exec routes for namespace hub-agents, in memory."""

    def _handle(self, method):
        s = self.state
        url = urllib.parse.urlsplit(self.path)
        body = self._body() if method in ("POST", "DELETE") else None
        s["seen"].append((method, url.path, url.query))
        if self.headers.get("Authorization") != f"Bearer {SA_TOKEN}":
            return self._answer(401, {"kind": "Status", "message": "Unauthorized"})
        ns = "/namespaces/hub-agents/"
        if method == "POST" and url.path == f"/apis/networking.k8s.io/v1{ns}networkpolicies":
            s["policies"][body["metadata"]["name"]] = body
            return self._answer(201, body)
        if method == "POST" and url.path == f"/apis/batch/v1{ns}jobs":
            if s.get("refuse_job"):
                return self._answer(403, {"kind": "Status", "message": "jobs.batch is forbidden: secret detail"})
            name = body["metadata"]["name"]
            s["jobs"][name] = body
            labels = body["spec"]["template"]["metadata"]["labels"]
            pod = f"{name}-x7k2p"
            s["pods"][pod] = {"metadata": {"name": pod, "labels": labels, "creationTimestamp": "2026-12-06T12:00:01Z"},
                              "status": {"phase": s.get("phase", "Running"),
                                         "containerStatuses": [{"name": "box", "state": {"running": {}}}]}}
            s["logs"][pod] = s.get("log", "box: starting\nbox: workspace ready\n")
            return self._answer(201, body)
        if method == "GET" and url.path == f"/api/v1{ns}pods":
            want = dict(p.split("=", 1) for p in urllib.parse.parse_qs(url.query)["labelSelector"][0].split(","))
            items = [p for p in s["pods"].values() if all(p["metadata"]["labels"].get(k) == v for k, v in want.items())]
            return self._answer(200, {"kind": "PodList", "items": items})
        m = re.fullmatch(rf"/apis/batch/v1{ns}jobs/([a-z0-9-]+)", url.path)
        if m:
            if method == "DELETE":
                if m.group(1) not in s["jobs"]:
                    return self._answer(404, {"kind": "Status"})
                s["deleted"].append(("job", m.group(1), body.get("propagationPolicy")))
                s["jobs"].pop(m.group(1))
                for pod in [p for p in s["pods"] if p.startswith(m.group(1))]:
                    s["pods"].pop(pod)
                return self._answer(200, {"kind": "Status", "status": "Success"})
            return self._answer(200 if m.group(1) in s["jobs"] else 404, {})
        m = re.fullmatch(rf"/apis/networking.k8s.io/v1{ns}networkpolicies/([a-z0-9-]+)", url.path)
        if m and method == "DELETE":
            s["deleted"].append(("networkpolicy", m.group(1), None))
            return self._answer(200 if s["policies"].pop(m.group(1), None) else 404, {})
        m = re.fullmatch(rf"/api/v1{ns}pods/([a-z0-9.-]+)/log", url.path)
        if m and method == "GET":
            assert urllib.parse.parse_qs(url.query)["container"] == ["box"]
            return self._answer(200, s["logs"][m.group(1)].encode(), "text/plain")
        m = re.fullmatch(rf"/api/v1{ns}pods/([a-z0-9.-]+)/exec", url.path)
        if m and method == "GET":
            return self._exec(urllib.parse.parse_qs(url.query))
        return self._answer(404, {})

    def _exec(self, query):
        assert self.headers.get("Upgrade", "").lower() == "websocket"
        assert self.headers.get("Sec-WebSocket-Protocol") == "v4.channel.k8s.io"
        argv = query["command"]
        self.state["commands"].append(argv)
        accept = base64.b64encode(hashlib.sha1((self.headers["Sec-WebSocket-Key"]
                                                + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", accept)
        self.send_header("Sec-WebSocket-Protocol", "v4.channel.k8s.io")
        self.end_headers()
        out = b""
        if argv[0] == "ls":
            out += _frame(b"\x01README.md\nsrc\n") + _frame(b"", 0x9) + _frame(b"\x01tests\n")
            out += _frame(b"\x03" + json.dumps({"status": "Success"}).encode())
        elif argv[0] == "cat":
            out += _frame(b"\x02cat: /workspace/missing: No such file or directory\n")
            out += _frame(b"\x03" + json.dumps({"status": "Failure", "reason": "NonZeroExitCode", "details": {
                "causes": [{"reason": "ExitCode", "message": "1"}]}}).encode())
        elif argv[0] == "whoami":
            out += _frame(b"\x01box\nauth " + SA_TOKEN.encode() + b"\n" + PEM_LINES.encode())
            out += _frame(b"\x03" + json.dumps({"status": "Success"}).encode())
        elif argv[0] == "echo":
            out += _frame(b"\x01token=" + GH_KEY.encode() + b"\n")
            out += _frame(b"\x03" + json.dumps({"status": "Success"}).encode())
        self.wfile.write(out + _frame(b"", 0x8))
        self.wfile.flush()
        self.close_connection = True


@pytest.fixture
def sa(tmp_path):
    path = tmp_path / "sa"
    path.mkdir()
    (path / "token").write_text(SA_TOKEN + "\n")
    return path


@pytest.fixture
def k8s(tls, sa):
    cert, _ = tls
    (sa / "ca.crt").write_text(open(cert).read())
    _K8s.state = {"seen": [], "policies": {}, "jobs": {}, "pods": {}, "logs": {}, "deleted": [], "commands": []}
    server = _serve_tls(_K8s, tls)
    url = f"https://127.0.0.1:{server.server_address[1]}"
    yield url, sa, _K8s.state
    server.shutdown()
    server.server_close()


def controller(k8s, **options):
    url, sa, _ = k8s
    client = K8sClient(url, token_file=str(sa / "token"), ca_file=str(sa / "ca.crt"))
    return BoxController(live=True, client=client, clock=clock, **options)


@pytest.fixture(params=["sqlite", "pg"])
def factory(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "wb46.sqlite")
        made = lambda: SqliteWorkbenchStore(path, clock=clock)  # noqa: E731
        made.kind, made.where = "sqlite", path
        return made
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    dsn = request.getfixturevalue("pg_db")
    made = lambda: PgWorkbenchStore(dsn, clock=clock)  # noqa: E731
    made.kind, made.where = "pg", dsn
    return made


def pg(dsn: str, statement, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(statement, params or None)
        return cur.fetchall() if cur.description else []


@pytest.fixture
def serve():
    servers = []

    def start(factory, **options):
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=options.pop("quiet", True),
                                 workbench_factory=factory, **options)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], TOKEN)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


# --- the schema ------------------------------------------------------------------------------------------------------------


def test_migrating_a_spec_0045_database_keeps_every_row_and_runs_twice(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        pg(dsn, (SERVICE / "tests" / "loop_schema_before_0046.sql").read_text(encoding="utf-8"))
        pg(dsn, "INSERT INTO loop.workbench_agents (agent_id, display_name, handle) VALUES ('kept', 'Kept', '@kept')")
        pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('agent', 'kept', 'created', 'api')")
        with pytest.raises(psycopg.errors.CheckViolation):  # before 0046: no executed op
            pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('connector', 'x', 'executed', 'api')")
        assert pg(dsn, "SELECT to_regclass('loop.box_executions') IS NULL") == [(True,)]
        for _ in range(2):
            pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        assert pg(dsn, "SELECT agent_id, connector_ids_json FROM loop.workbench_agents") == [("kept", "[]")]
        assert pg(dsn, "SELECT count(*) FROM loop.workbench_changes") == [(1,)]
        pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('connector', 'x', 'executed', 'api')")
        pg(dsn, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('box', 'bx-0123abcd', 'created', 'api')")
        with pytest.raises(psycopg.errors.CheckViolation):
            pg(dsn, "UPDATE loop.workbench_agents SET connector_ids_json = '{}'")
        from loop_engine.pg_checkpoint import PgWorkbenchStore

        with PgWorkbenchStore(dsn) as store:
            assert store.get_agent("kept")["connector_ids"] == []
            assert BoxController().launch(store, {"agent_id": "kept", "dry_run": True})["box"]["status"] == "succeeded"
    finally:
        pg_server.drop_db(name)


def test_box_events_are_append_only_and_a_box_with_events_is_never_deleted(pg_db, tmp_path):
    pg(pg_db, "INSERT INTO loop.box_executions (box_id, agent_id, target, k8s_namespace, k8s_job_name, created_by)"
              " VALUES ('bx-00000001', 'builder', 'c1', 'hub-agents', 'hub-box-builder-00000001', 'api')")
    pg(pg_db, "INSERT INTO loop.box_events (box_id, kind, line) VALUES ('bx-00000001', 'lifecycle', 'queued')")
    for statement in ("UPDATE loop.box_events SET line = 'changed'", "DELETE FROM loop.box_events",
                      "TRUNCATE loop.box_events CASCADE"):
        with pytest.raises(psycopg.errors.RaiseException, match="append-only"):
            pg(pg_db, statement)
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        pg(pg_db, "DELETE FROM loop.box_executions WHERE box_id = 'bx-00000001'")
    for bad in ("INSERT INTO loop.box_events (box_id, kind, line) VALUES ('bx-00000001', 'debug', 'x')",
                f"INSERT INTO loop.box_events (box_id, kind, line) VALUES ('bx-00000001', 'stdout', '{'x' * 4001}')",
                "UPDATE loop.box_executions SET status = 'stopped'",  # a final status needs finished_at
                "UPDATE loop.box_executions SET target = 'mars'"):
        with pytest.raises(psycopg.errors.CheckViolation):
            pg(pg_db, bad)
    with SqliteWorkbenchStore(str(tmp_path / "a.sqlite")) as store:
        store.upsert_agent(AGENT, mode="create")
        box = BoxController(clock=clock).launch(store, {"agent_id": "builder", "dry_run": True})["box"]
        for statement in ("UPDATE box_events SET line = 'x'", "DELETE FROM box_events"):
            with pytest.raises(sqlite3.IntegrityError, match="append-only"):
                store._db.execute(statement)
        with pytest.raises(sqlite3.IntegrityError):
            store._db.execute("DELETE FROM box_executions WHERE box_id = ?", (box["box_id"],))


def test_the_grants_give_facts_reader_the_boxes_and_never_their_events(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        with pg_server.admin() as con:
            for role in ("facts_reader", "facts_loader"):
                con.execute(f"DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN"
                            f" CREATE ROLE {role} NOLOGIN; END IF; END $$")
        pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        pg(dsn, "GRANT USAGE ON SCHEMA loop TO facts_reader, facts_loader")  # the platform's grant, made here

        def rights(role, table):
            return pg(dsn, "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) FROM"
                           " information_schema.role_table_grants WHERE grantee = %s AND table_schema = 'loop'"
                           " AND table_name = %s", role, table)[0][0]

        assert rights("facts_reader", "box_executions") == "SELECT"
        assert rights("facts_reader", "box_events") is None
        assert rights("facts_loader", "box_executions") == "INSERT,SELECT,UPDATE"
        assert rights("facts_loader", "box_events") == "INSERT,SELECT"
        with psycopg.connect(dsn, autocommit=True) as con:  # as loop-engine (facts_loader) would write them
            con.execute("SET ROLE facts_loader")
            con.execute("INSERT INTO loop.box_executions (box_id, agent_id, target, k8s_namespace, k8s_job_name,"
                        " created_by) VALUES ('bx-0000aaaa', 'builder', 'c1', 'hub-agents', 'hub-box-b-0000aaaa', 'api')")
            con.execute("INSERT INTO loop.box_events (box_id, kind, line) VALUES ('bx-0000aaaa', 'stdout', 'hello')")
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                con.execute("DELETE FROM loop.box_executions")
        with psycopg.connect(dsn, autocommit=True) as con:
            con.execute("SET ROLE facts_reader")
            assert con.execute("SELECT box_id, status FROM loop.box_executions").fetchall() == [("bx-0000aaaa", "queued")]
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                con.execute("SELECT line FROM loop.box_events")
    finally:
        pg_server.drop_db(name)


def test_sqlite_an_old_file_gains_connector_ids_the_box_tables_and_the_executed_op(tmp_path):
    path = str(tmp_path / "old.sqlite")
    with SqliteWorkbenchStore(path) as store:
        store.upsert_agent(AGENT, mode="create")
    con = sqlite3.connect(path)  # the file as spec 0045 left it
    old = con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_changes'").fetchone()[0]
    con.executescript("PRAGMA legacy_alter_table = ON; DROP TABLE box_events; DROP TABLE box_executions;"
                      " ALTER TABLE workbench_agents DROP COLUMN connector_ids_json;"
                      " ALTER TABLE workbench_changes RENAME TO wc_old;"
                      + old.replace(", 'box'", "").replace(", 'executed'", "")
                      + "; INSERT INTO workbench_changes SELECT * FROM wc_old; DROP TABLE wc_old;")
    con.close()
    with SqliteWorkbenchStore(path) as store:
        assert store.get_agent("builder")["connector_ids"] == []
        store.create_connector({"id": "github", "name": "GitHub", "kind": "git_forge", "endpoint_url": "https://api.github.com"})
        store.record_connector_execution("github", "action repo_info; status ok; http 200; 5 ms")
        assert [(c["entity_kind"], c["op"]) for c in store.list_changes()["changes"]][:2] == [
            ("connector", "executed"), ("connector", "created")]
        assert BoxController().launch(store, {"agent_id": "builder", "dry_run": True})["box"]["dry_run"] is True


# --- connectors bound to agents ------------------------------------------------------------------------------------------------


GITHUB = {"id": "github", "name": "GitHub", "kind": "git_forge", "endpoint_url": "https://api.github.com",
          "secret_ref": "vault:connectors/github"}
OBSIDIAN = {"id": "notes", "name": "Obsidian vault", "kind": "obsidian", "endpoint_url": "https://127.0.0.1:27124",
            "secret_ref": "vault:connectors/notes", "access_mode": "approval_gated"}


def test_an_agent_binds_saved_connectors_only_and_a_bound_connector_cannot_be_deleted(factory):
    with factory() as store:
        store.create_connector(GITHUB)
        store.create_connector(OBSIDIAN)
        with pytest.raises(WorkbenchInvalid, match="not saved"):
            store.upsert_agent({**AGENT, "connector_ids": ["github", "jira"]}, mode="create")
        made = store.upsert_agent({**AGENT, "connector_ids": ["github"]}, mode="create")
        assert made["connector_ids"] == ["github"]
        for bad in (["github", "github"], ["Bad"], "github", ["x"] * 33):
            with pytest.raises(WorkbenchInvalid):
                store.upsert_agent({"agent_id": "builder", "connector_ids": bad}, mode="update")
        after = store.upsert_agent({"agent_id": "builder", "connector_ids": ["github", "notes"], "version": 1}, mode="update")
        assert (after["connector_ids"], after["version"]) == (["github", "notes"], 2)
        assert store.list_changes(entity_kind="agent")["changes"][0]["changed_fields"] == ["connector_ids"]
        assert store.bound_agents("notes") == ["builder"]
        with pytest.raises(WorkbenchConflict, match="bound to an agent"):
            store.delete_connector("notes")
        store.upsert_agent({"agent_id": "builder", "connector_ids": ["github"]}, mode="update")
        store.delete_connector("notes")
        assert [c["id"] for c in bound_connectors(store, store.get_agent("builder"))] == ["github"]


def test_the_context_lists_the_bound_connectors_and_their_actions_never_their_endpoint_or_key(tmp_path):
    with SqliteWorkbenchStore(str(tmp_path / "c.sqlite")) as store:
        store.create_connector(GITHUB)
        store.create_connector({**OBSIDIAN, "enabled": False})
        store.create_connector({"id": "grafana", "name": "Grafana", "kind": "grafana", "endpoint_url": "https://grafana.example.com"})
        agent = store.upsert_agent({**AGENT, "connector_ids": ["github", "notes", "grafana"]}, mode="create")
        bundle = build_context(agent, "list the open pull requests", facts=[], connectors=bound_connectors(store, agent))
    text = bundle.text
    assert "### Connectors bound to this agent" in text
    assert "- GitHub (github): git_forge, read_only, not tested; actions repo_info, list_prs, list_issues, read_file;" \
           " writes (comment_issue, create_pr) are queued for a person's approval and run only once approved" in text
    assert "- Obsidian vault (notes): obsidian, approval_gated, switched off: not to be used;" in text
    # Spec 0059: Grafana has reads now; a kind without actions (an MCP server, say) is still a probe only.
    assert "- Grafana (grafana): grafana, read_only, not tested; actions health, list_dashboards, list_alerts" in text
    for hidden in ("api.github.com", "127.0.0.1", "vault:connectors", "grafana.example.com"):
        assert hidden not in text
    assert bundle.meta["connectors"] == ["github", "notes", "grafana"] and bundle.meta["connectors_injected"] == 3
    assert "- none bound" in build_context({**AGENT, "agent_id": "x"}, "hi", facts=[]).text


def test_a_chat_turn_s_system_prompt_names_the_agent_s_bound_connectors(wb):  # noqa: F811 - the fixture
    store, gate, _ = wb
    store.create_connector(GITHUB)
    seed(store, connector_ids=["github"])
    transport = Recorder(body=REPLIES["openai"])
    turn(store, gate, transport)
    sent = json.loads(transport.calls[0].body)
    system = sent["messages"][0]["content"]
    assert "### Connectors bound to this agent" in system and "- GitHub (github): git_forge" in system
    assert "api.github.com" not in system


# --- the live box against the mock Kubernetes API -----------------------------------------------------------------------------


@pytest.fixture
def store(tmp_path):
    with SqliteWorkbenchStore(str(tmp_path / "boxes.sqlite"), clock=clock) as made:
        made.upsert_agent(AGENT, mode="create")
        yield made


def test_a_job_name_and_manifests_are_the_box_s_own_and_keep_every_check(store):
    assert job_name("builder", "bx-0123456789abcdef") == "hub-box-builder-01234567"
    long = job_name("a" * 64, "bx-0123456789abcdef")
    assert len(long) <= 63 and re.fullmatch(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?", long)
    spec = box_spec(store.get_agent("builder"))
    job, policy = manifests_for_box(spec["manifests"], "hub-box-builder-01234567", "bx-0123456789abcdef", "hub-agents", "builder")
    assert job["metadata"]["labels"]["hub-box/box-id"] == "bx-0123456789abcdef"
    assert policy["spec"]["podSelector"] == {"matchLabels": {"hub-box/box-id": "bx-0123456789abcdef"}}
    pod = job["spec"]["template"]["spec"]
    assert pod["automountServiceAccountToken"] is False and pod["containers"][0]["securityContext"]["readOnlyRootFilesystem"]
    assert spec["manifests"]["job"]["metadata"]["name"] == "hub-box-builder"  # the preview is untouched


def test_a_live_launch_creates_the_networkpolicy_then_the_job_and_follows_the_pod_and_its_log(k8s, store):
    _, _, state = k8s
    boxes = controller(k8s)
    made = boxes.launch(store, {"agent_id": "builder", "run_id": "run-1"}, actor="web:jon")
    box = made["box"]
    assert box["status"] == "running" and box["pod_name"].endswith("-x7k2p") and box["run_id"] == "run-1"
    assert [m for m, p, _ in state["seen"][:2]] == ["POST", "POST"]
    assert state["seen"][0][1].endswith("/networkpolicies") and state["seen"][1][1].endswith("/jobs")
    job = state["jobs"][box["k8s_job_name"]]
    assert job["spec"]["template"]["spec"]["automountServiceAccountToken"] is False
    lines = [(e["kind"], e["line"]) for e in made["events"]]
    assert lines[0][1].startswith("queued by web:jon: agent builder, target c1, namespace hub-agents")
    assert ("stdout", "box: starting") in lines and ("stdout", "box: workspace ready") in lines
    assert box["log_lines_read"] == 2
    state["logs"][box["pod_name"]] += "box: step 3\nbox: half a li"  # a line still being written is not kept yet
    after = boxes.detail(store, box["box_id"], after_seq=made["last_seq"])
    assert [e["line"] for e in after["events"]] == ["box: step 3"] and after["box"]["log_lines_read"] == 3
    again = boxes.detail(store, box["box_id"], after_seq=after["last_seq"])
    assert again["events"] == [] and again["last_seq"] == after["last_seq"]
    pod = state["pods"][box["pod_name"]]
    pod["status"] = {"phase": "Succeeded", "containerStatuses": [{"name": "box", "state": {"terminated": {"exitCode": 0}}}]}
    state["logs"][box["pod_name"]] += "ne\n"
    done = boxes.detail(store, box["box_id"], after_seq=again["last_seq"])
    assert [e["line"] for e in done["events"]] == [f"pod {box['pod_name']} is succeeded, exit 0", "box: half a line"]
    assert (done["box"]["status"], done["box"]["exit_code"]) == ("succeeded", 0) and done["box"]["finished_at"]
    trail = store.list_changes(entity_kind="box")["changes"]
    assert [(c["op"], c["summary"]) for c in trail] == [("created", "agent builder; target c1; live")]
    assert boxes.status(store) == {"live_enabled": True, "target": "c1", "target_namespace": "hub-agents",
                                   "active_count": 0, "max_active": 3, "box_tokens_enabled": False,
                                   "watch_default_enabled": False, "watch_available": False}  # spec 0058


def test_two_readers_at_once_never_append_a_log_line_twice(k8s, store):
    boxes = controller(k8s)
    box = boxes.launch(store, {"agent_id": "builder"})["box"]
    k8s[2]["logs"][box["pod_name"]] += "line three\n"
    stale = get_box(store, box["box_id"])
    boxes._refresh(store, stale)
    boxes._refresh(store, stale)  # the same read again: its compare-and-set finds the row moved on
    lines = [r["line"] for r in store._rows("SELECT line FROM box_events WHERE kind = 'stdout'", ())]
    assert lines == ["box: starting", "box: workspace ready", "line three"]


def test_a_command_runs_over_the_exec_websocket_and_its_output_is_kept_redacted(k8s, store):
    _, _, state = k8s
    boxes = controller(k8s)
    box = boxes.launch(store, {"agent_id": "builder"})["box"]
    ran = boxes.exec(store, box["box_id"], {"command": "ls -la /workspace"}, actor="web:jon")
    assert state["commands"] == [["ls", "-la", "/workspace"]]
    assert [(e["kind"], e["line"]) for e in ran["events"]][:4] == [
        ("terminal", "$ ls -la /workspace"), ("stdout", "README.md"), ("stdout", "src"), ("stdout", "tests")]
    assert ran["exit_code"] == 0 and ran["events"][-1]["line"].startswith("exit 0 · ")
    failed = boxes.exec(store, box["box_id"], {"command": "cat /workspace/missing"})
    assert failed["exit_code"] == 1
    assert ("stderr", "cat: /workspace/missing: No such file or directory") in [(e["kind"], e["line"]) for e in failed["events"]]
    leaked = boxes.exec(store, box["box_id"], {"command": "echo hello"})
    assert GH_KEY not in json.dumps(leaked) and "[redacted]" in json.dumps(leaked)
    stored = json.dumps(store._rows("SELECT line FROM box_events", ()))
    assert GH_KEY not in stored
    note = boxes.exec(store, box["box_id"], {"note": "checking the workspace"})
    assert [(e["kind"], e["line"]) for e in note["events"]] == [("terminal", "# checking the workspace")]
    assert [c["summary"] for c in store.list_changes(entity_kind="box")["changes"]][:4] == [
        "note", "command echo", "command cat", "command ls"]


def test_a_multi_line_private_key_is_one_redacted_line_even_split_across_reads():
    pgp = [_pem("BEGIN", "PGP"), "", "lQOYBGVzZWNyZXQ=", "=abcd", _pem("END", "PGP")]
    assert scrub_private_keys(["before", *PEM_LINES.splitlines(), *pgp, "done"]) == [
        "before", "<redacted private key>", "after", "<redacted private key>", "done"]
    assert scrub_private_keys([f"k={_pem('BEGIN', 'OPENSSH')}abc{_pem('END', 'OPENSSH')} ok"]) == [
        "k=<redacted private key> ok"]
    assert scrub_private_keys([_pem("BEGIN", "EC"), "Zm9v", "still key"]) == ["<redacted private key>"]
    assert scrub_private_keys(["Zm9v", _pem("END"), "out"], inside=True) == ["out"]
    assert scrub_private_keys(["-----BEGIN CERTIFICATE-----", "TUlJ", ""]) == ["-----BEGIN CERTIFICATE-----", "TUlJ", ""]


def test_a_box_s_log_and_commands_never_keep_the_sa_token_a_runtime_secret_or_a_key_body(k8s, store):
    _, _, state = k8s
    state["log"] = f"box: up\n{_pem('BEGIN')}\n" + "\n".join(PEM_BODY[:2]) + "\n"
    boxes = controller(k8s, secrets=("serve-bearer-" + "b" * 20,))
    box = boxes.launch(store, {"agent_id": "builder"})["box"]
    assert box["log_lines_read"] == 4  # read inside the key: its body is counted, never kept
    pod = box["pod_name"]
    state["logs"][pod] += f"{PEM_BODY[2]}\n{_pem('END')}\nsa {SA_TOKEN}\n"
    after = boxes.detail(store, box["box_id"])
    assert after["box"]["log_lines_read"] == 7
    assert [e["line"] for e in after["events"] if e["kind"] == "stdout"] == [
        "box: up", "<redacted private key>", "sa [redacted]"]
    ran = boxes.exec(store, box["box_id"], {"command": "whoami"})
    assert [e["line"] for e in ran["events"] if e["kind"] == "stdout"] == [
        "box", "auth [redacted]", "<redacted private key>", "after"]
    boxes.exec(store, box["box_id"], {"note": "bearer is serve-bearer-" + "b" * 20})
    stored = json.dumps(store._rows("SELECT line FROM box_events", ()))
    for secret in (SA_TOKEN, "serve-bearer-" + "b" * 20, *PEM_BODY):
        assert secret not in stored
    refused = boxes._refused(502, BoxError("k8s_unreachable", f"failed with {SA_TOKEN}"))
    assert SA_TOKEN not in json.dumps(refused.body()) and "[redacted]" in refused.detail
    (k8s[1] / "token").write_text("rotated-sa-token-" + "r" * 20)  # a rotated token is redacted once it is read
    boxes.detail(store, box["box_id"])
    assert "rotated-sa-token-" + "r" * 20 in boxes._secrets() and SA_TOKEN in boxes._secrets()
    built = BoxController.from_env(environ={"LOOP_ENGINE_PG_DSN": "postgresql://u:pw@db/hub"}, secrets=("tok-" + "t" * 8,))
    assert set(built._secrets()) == {"postgresql://u:pw@db/hub", "tok-" + "t" * 8}


@pytest.mark.parametrize("command, rule", [
    ("rm -rf /workspace", "one of"), ("ls; cat /etc/passwd", "no shell"), ("cat /etc/passwd", "under /workspace"),
    ("ls ../..", "climbs"), ("cat /workspace/../etc/shadow", "climbs"), ("ls $HOME", "no shell"), ("echo `id`", "no shell"),
    ("git push origin main", "git runs only"), ("git -c core.pager=sh log", "git runs only"),
    ("git log --output=/tmp/x", "runs a program or writes"), ("ls 'open", "quotes"), ("", "1 to 500"), ("ls ~", "under"),
    ("cat --file=/etc/hosts", "under /workspace"),
])
def test_a_command_off_the_list_or_with_a_shell_s_reach_is_refused_before_any_call(command, rule):
    with pytest.raises(BoxRefused) as caught:
        parse_command(command)
    assert caught.value.code == "command_refused" and rule in caught.value.detail
    assert parse_command("git log --oneline -n 5") == ["git", "log", "--oneline", "-n", "5"]
    assert parse_command("cat '/workspace/my notes.md'") == ["cat", "/workspace/my notes.md"]


def test_a_refused_command_or_a_box_not_running_never_reaches_the_api(k8s, store):
    _, _, state = k8s
    boxes = controller(k8s)
    box = boxes.launch(store, {"agent_id": "builder"})["box"]
    with pytest.raises(BoxRefused):
        boxes.exec(store, box["box_id"], {"command": "rm -rf /"})
    for body in ({}, {"command": "ls", "note": "x"}, {"note": "a\nb"}, {"shell": "ls"}):
        with pytest.raises(BoxRefused) as caught:
            boxes.exec(store, box["box_id"], body)
        assert caught.value.code == "invalid_body"
    assert state["commands"] == []
    dry = BoxController(clock=clock).launch(store, {"agent_id": "builder", "dry_run": True})["box"]
    with pytest.raises(BoxRefused) as caught:
        boxes.exec(store, dry["box_id"], {"command": "ls"})
    assert caught.value.code == "box_not_running"


def test_stop_deletes_the_job_and_networkpolicy_and_ends_the_box_stopped(k8s, store):
    _, _, state = k8s
    boxes = controller(k8s)
    box = boxes.launch(store, {"agent_id": "builder"})["box"]
    stopped = boxes.stop(store, box["box_id"], actor="web:jon")
    assert stopped["box"]["status"] == "stopped" and stopped["box"]["finished_at"]
    assert state["deleted"] == [("job", box["k8s_job_name"], "Background"),
                                ("networkpolicy", f"{box['k8s_job_name']}-egress", None)]
    assert state["jobs"] == {} and state["policies"] == {} and state["pods"] == {}
    assert stopped["events"][-1]["line"].startswith("stopped by web:jon: Job ")
    with pytest.raises(BoxRefused) as caught:
        boxes.stop(store, box["box_id"])
    assert caught.value.code == "box_ended"
    assert boxes.status(store)["active_count"] == 0


def test_a_refused_job_ends_the_box_failed_and_takes_its_networkpolicy_back(k8s, store):
    _, _, state = k8s
    state["refuse_job"] = True
    made = controller(k8s).launch(store, {"agent_id": "builder"})
    assert made["box"]["status"] == "failed" and made["box"]["finished_at"]
    assert made["events"][-1]["line"] == "the Kubernetes API refused the Job (403); its NetworkPolicy was removed again"
    assert "secret detail" not in json.dumps(made) and state["policies"] == {}


def test_a_job_that_is_gone_ends_the_box_failed(k8s, store):
    _, _, state = k8s
    boxes = controller(k8s)
    box = boxes.launch(store, {"agent_id": "builder"})["box"]
    state["jobs"].clear()
    state["pods"].clear()
    after = boxes.detail(store, box["box_id"])
    assert after["box"]["status"] == "failed" and "is gone" in after["events"][-1]["line"]


def test_the_client_trusts_only_its_ca_reads_the_token_each_call_and_wants_https(k8s, tmp_path):
    url, sa, state = k8s
    other = tmp_path / "other-ca.pem"
    subprocess.run([shutil.which("openssl"), "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout",
                    str(tmp_path / "k.pem"), "-out", str(other), "-days", "1", "-subj", "/CN=localhost"],
                   check=True, capture_output=True, timeout=60)
    with pytest.raises(BoxError) as caught:
        K8sClient(url, token_file=str(sa / "token"), ca_file=str(other)).json("GET", "/api/v1/namespaces/hub-agents/pods")
    assert caught.value.code == "k8s_unreachable" and SA_TOKEN not in caught.value.detail
    client = K8sClient(url, token_file=str(sa / "token"), ca_file=str(sa / "ca.crt"))
    (sa / "token").write_text("rotated-token-" + "r" * 20)
    assert client.json("GET", "/api/v1/namespaces/hub-agents/pods?labelSelector=a%3Db")[0] == 401  # read again
    for bad in ("http://127.0.0.1:1", "https://", "https://u:p@host"):
        with pytest.raises(BoxError):
            K8sClient(bad, token_file=str(sa / "token"), ca_file=None)
    with pytest.raises(BoxError):
        K8sClient(url, token_file=str(tmp_path / "missing"), ca_file=None)


def test_the_target_the_limit_and_a_box_less_agent_are_refused(k8s, store):
    store.upsert_agent({"agent_id": "talos-agent", "display_name": "T", "box_target": "talos"}, mode="create")
    store.upsert_agent({"agent_id": "engine-only", "display_name": "E", "box_runtime": "none"}, mode="create")
    boxes = controller(k8s, max_active=1)
    with pytest.raises(BoxRefused) as caught:
        boxes.launch(store, {"agent_id": "talos-agent"})
    assert (caught.value.status, caught.value.code) == (409, "target_not_attached")
    assert controller(k8s, target="local").launch(store, {"agent_id": "talos-agent"})["box"]["target"] == "local"
    with pytest.raises(BoxRefused) as caught:
        boxes.launch(store, {"agent_id": "builder"})
    assert caught.value.code == "too_many_boxes"
    with pytest.raises(BoxRefused) as caught:
        boxes.launch(store, {"agent_id": "engine-only", "dry_run": True})
    assert caught.value.code == "no_box_configured"
    for body in ({"agent_id": "builder", "image": "x"}, {"agent_id": "builder", "dry_run": "yes"}, {"run_id": "r"}):
        with pytest.raises(BoxRefused):
            boxes.launch(store, body)
    with pytest.raises(BoxError):
        BoxController(live=True)
    with pytest.raises(BoxError):
        BoxController.from_env(environ={"LOOP_ENGINE_ALLOW_LIVE_BOXES": "1", "LOOP_ENGINE_BOX_SA_DIR": "/nonexistent"})
    assert BoxController.from_env(environ={}).live is False


# --- the routes, through serve -------------------------------------------------------------------------------------------------


def test_boxes_are_off_by_default_and_a_dry_run_builds_and_applies_nothing(serve, factory):
    with factory() as store:
        store.upsert_agent(AGENT, mode="create")
    call = serve(factory)
    status, body, _ = call("GET", "/workbench/boxes/status")
    assert status == 200 and body["live_enabled"] is False and body["active_count"] == 0
    status, body, _ = call("POST", "/workbench/boxes", {"agent_id": "builder"})
    assert (status, body["code"]) == (503, "boxes_disabled")
    status, made, headers = call("POST", "/workbench/boxes", {"agent_id": "builder", "dry_run": True},
                                 headers={"X-Central-Hub-Actor": "web:jon"})
    assert status == 201 and headers["Location"] == f"/workbench/boxes/{made['box']['box_id']}"
    assert (made["box"]["status"], made["box"]["dry_run"], made["box"]["created_by"]) == ("succeeded", True, "web:jon")
    assert "nothing was applied to a cluster" in made["events"][-1]["line"]
    status, body, _ = call("POST", f"/workbench/boxes/{made['box']['box_id']}/exec", {"command": "ls"})
    assert (status, body["code"]) == (409, "box_not_running")
    status, body, _ = call("GET", "/workbench/boxes?agent_id=builder&limit=5")
    assert status == 200 and [b["box_id"] for b in body["boxes"]] == [made["box"]["box_id"]] and body["live_enabled"] is False
    for method, path, payload, code in [
        ("GET", "/workbench/boxes/bx-nothex", None, 400), ("GET", "/workbench/boxes/bx-00000000", None, 404),
        ("DELETE", "/workbench/boxes", None, 405), ("GET", "/workbench/boxes?colour=red", None, 400),
        ("POST", "/workbench/boxes/status", {}, 405), ("GET", "/workbench/boxes/bx-00000000/logs", None, 404),
        ("POST", "/workbench/boxes", {"agent_id": "nobody", "dry_run": True}, 404),
    ]:
        assert call(method, path, payload)[0] == code, (method, path)
    assert Client(call.port, None)("GET", "/workbench/boxes")[0] == 401


def test_the_box_routes_launch_watch_exec_and_stop_against_the_mock_cluster(serve, factory, k8s, capsys):
    with factory() as store:
        store.upsert_agent(AGENT, mode="create")
    call = serve(factory, box_controller=controller(k8s), quiet=False)
    status, made, _ = call("POST", "/workbench/boxes", {"agent_id": "builder"}, headers={"X-Central-Hub-Actor": "web:jon"})
    assert status == 201 and made["box"]["status"] == "running" and made["live_enabled"] is True
    box_id = made["box"]["box_id"]
    status, ran, _ = call("POST", f"/workbench/boxes/{box_id}/exec", {"command": "ls /workspace"})
    assert status == 200 and ran["exit_code"] == 0 and ran["events"][0]["line"] == "$ ls /workspace"
    status, follow, _ = call("GET", f"/workbench/boxes/{box_id}?after_seq={made['last_seq']}")
    assert [e["kind"] for e in follow["events"]][:2] == ["terminal", "stdout"]
    assert all(e["seq"] > made["last_seq"] for e in follow["events"])
    status, stopped, _ = call("POST", f"/workbench/boxes/{box_id}/stop", {})
    assert status == 200 and stopped["box"]["status"] == "stopped"
    assert call("POST", f"/workbench/boxes/{box_id}/stop", {})[1]["code"] == "box_ended"
    assert call("POST", f"/workbench/boxes/{box_id}/stop", {"force": True})[0] == 400
    with factory() as store:
        assert [c["actor"] for c in store.list_changes(entity_kind="box")["changes"]][-1] == "web:jon"
    logged = capsys.readouterr().err
    assert "/workbench/boxes/*/exec" in logged and "/workbench/boxes/*/stop" in logged
    assert box_id not in logged and SA_TOKEN not in logged and TOKEN not in logged


# --- connector actions against the mock GitHub and Obsidian --------------------------------------------------------------------


NOTE = "# Hub plan\n\nShip spec 0046. The key " + OB_KEY + " must never show.\n"


class _Apis(_Base):
    """GitHub's repository routes and the Obsidian Local REST API's vault and search routes, in memory."""

    def _handle(self, method):
        s = self.state
        url = urllib.parse.urlsplit(self.path)
        query = urllib.parse.parse_qs(url.query)
        s["seen"].append((method, url.path, url.query, self.headers.get("Authorization"), self.headers.get("Host")))
        if url.path.startswith("/repos/"):
            if self.headers.get("Authorization") != f"Bearer {GH_KEY}":
                return self._answer(401, {"message": "Bad credentials"})
            if url.path == "/repos/octo/hello":
                return self._answer(200, {"full_name": "octo/hello", "description": "x" * 900, "default_branch": "main",
                                          "private": False, "visibility": "public", "stargazers_count": 7,
                                          "forks_count": 1, "open_issues_count": 2, "html_url": "https://github.com/octo/hello",
                                          "owner": {"login": "octo"}, "secret_field": "never passed on"})
            if url.path == "/repos/octo/hello/pulls":
                return self._answer(200, [{"number": n, "title": f"PR {n}", "state": query["state"][0], "draft": n == 2,
                                           "user": {"login": "jon"}, "head": {"ref": f"feat/{n}"}, "base": {"ref": "main"},
                                           "html_url": f"https://github.com/octo/hello/pull/{n}"}
                                          for n in range(1, int(query["per_page"][0]) + 3)])
            if url.path == "/repos/octo/hello/issues":
                return self._answer(200, [{"number": 9, "title": "A bug", "state": "open", "labels": [{"name": "bug"}],
                                           "user": {"login": "jon"}, "comments": 3},
                                          {"number": 8, "title": "A PR", "pull_request": {}}])
            if url.path == "/repos/octo/hello/contents/docs/README.md":
                content = base64.b64encode(("# Hello\n" + "a" * 40_000).encode()).decode()
                return self._answer(200, {"type": "file", "encoding": "base64", "content": content, "path": "docs/README.md",
                                          "sha": "f" * 40, "ref": query.get("ref")})
            if url.path == "/repos/octo/hello/contents/logo.png":
                return self._answer(200, {"type": "file", "encoding": "base64",
                                          "content": base64.b64encode(b"\x89PNG\x00\x00").decode(), "path": "logo.png"})
            if url.path == "/repos/octo/hello/contents/docs":
                return self._answer(200, [{"type": "file", "name": "README.md"}])
            if url.path == "/repos/octo/moved":
                self.send_response(301)
                self.send_header("Location", "https://example.com/")
                self.send_header("Content-Length", "0")
                return self.end_headers()
            return self._answer(404, {"message": "Not Found: " + GH_KEY})
        if self.headers.get("Authorization") != f"Bearer {OB_KEY}":
            return self._answer(401, {"errorCode": 40101, "message": "Authorization required"})
        if url.path == "/vault/":
            return self._answer(200, {"files": ["Projects/", "Inbox.md"]})
        if url.path == "/vault/Projects/":
            return self._answer(200, {"files": ["Hub Plan.md", "Ideas.md"]})
        if url.path == "/vault/Projects/Hub%20Plan.md":
            assert self.headers.get("Accept") == "text/markdown"
            return self._answer(200, NOTE.encode(), "text/markdown")
        if url.path == "/search/simple/" and method == "POST":
            return self._answer(200, [{"filename": f"Note {i}.md", "score": -i,
                                       "matches": [{"match": {"start": 0, "end": 3}, "context": f"hub context {i}"}]}
                                      for i in range(5)])
        return self._answer(404, {"message": "not found"})


@pytest.fixture
def apis(tls):
    _Apis.state = {"seen": []}
    server = _serve_tls(_Apis, tls)
    yield server.server_address[1], _Apis.state
    server.shutdown()
    server.server_close()


@pytest.fixture
def connectors(apis, tls, tmp_path):
    """A store with a GitHub connector on a public name (pinned to the mock) and an Obsidian one on loopback, their keys
    in a file vault, and an executor that trusts the test's CA."""
    port, state = apis
    vault = FileVault(tmp_path / "vault")
    vault.put("connectors", "github", GH_KEY)
    vault.put("connectors", "notes", OB_KEY)
    store = SqliteWorkbenchStore(str(tmp_path / "cx.sqlite"), clock=clock)
    store.create_connector({**GITHUB, "endpoint_url": f"https://api.github.test:{port}"})
    store.create_connector({**OBSIDIAN, "endpoint_url": f"https://127.0.0.1:{port}"})
    resolved = {"api.github.test": [PUBLIC_IP]}

    def resolver(host, _port):
        return resolved[host]

    def connector(ip, _port, timeout):
        import socket

        assert ip == PUBLIC_IP  # the address the check passed, dialled as loopback in the test
        return socket.create_connection(("127.0.0.1", port), timeout=timeout)

    executor = ConnectorExecutor(vault=vault, resolver=resolver, connector=connector, ca_file=tls[0])
    yield store, executor, state, resolved, vault
    store.close()


def test_github_actions_run_with_the_vault_key_and_answer_bounded_data(connectors):
    store, executor, state, _, _ = connectors
    info = executor.execute(store, "github", {"action": "repo_info", "params": {"owner": "octo", "repo": "hello"}},
                            actor="web:jon")
    assert (info["status"], info["http_status"], info["kind"]) == ("ok", 200, "git_forge")
    assert info["data"]["full_name"] == "octo/hello" and len(info["data"]["description"]) == 500
    assert "secret_field" not in info["data"] and isinstance(info["latency_ms"], int)
    assert state["seen"][-1][3] == f"Bearer {GH_KEY}" and state["seen"][-1][4].startswith("api.github.test")
    prs = executor.execute(store, "github", {"action": "list_prs", "params": {"owner": "octo", "repo": "hello", "limit": 3}})
    assert [p["number"] for p in prs["data"]["items"]] == [1, 2, 3] and prs["data"]["items"][1]["draft"] is True
    assert "state=open" in state["seen"][-1][2] and "per_page=3" in state["seen"][-1][2]
    issues = executor.execute(store, "github", {"action": "list_issues", "params": {"owner": "octo", "repo": "hello",
                                                                                     "state": "all"}})
    assert [i["number"] for i in issues["data"]["items"]] == [9] and issues["data"]["items"][0]["labels"] == ["bug"]
    readme = executor.execute(store, "github", {"action": "read_file", "params": {"owner": "octo", "repo": "hello",
                                                                                   "path": "docs/README.md", "ref": "main"}})
    assert readme["data"]["text"].startswith("# Hello\n") and len(readme["data"]["text"].encode()) == 32_768
    assert readme["truncated"] is True and readme["data"]["size"] > 40_000 and "ref=main" in state["seen"][-1][2]
    logo = executor.execute(store, "github", {"action": "read_file", "params": {"owner": "octo", "repo": "hello", "path": "logo.png"}})
    assert (logo["status"], logo["reason"], logo["data"]) == ("unsupported", "binary_file", None)
    folder = executor.execute(store, "github", {"action": "read_file", "params": {"owner": "octo", "repo": "hello", "path": "docs"}})
    assert (folder["status"], folder["reason"]) == ("unsupported", "not_a_file")
    trail = store.list_changes(entity_kind="connector", entity_id="github")["changes"]
    assert [c["op"] for c in trail[:6]] == ["executed"] * 6 and trail[-1]["op"] == "created"
    assert trail[5]["actor"] == "web:jon" and re.fullmatch(r"action repo_info; status ok; http 200; \d+ ms", trail[5]["summary"])
    everything = json.dumps([info, prs, issues, readme, logo, trail])
    assert GH_KEY not in everything and "octo" not in json.dumps(trail)


def test_obsidian_actions_reach_a_loopback_vault_and_its_key_never_shows(connectors):
    store, executor, state, _, _ = connectors
    root = executor.execute(store, "notes", {"action": "list_folder"})
    assert root["data"] == {"path": "", "files": ["Projects/", "Inbox.md"], "count": 2, "truncated": False}
    folder = executor.execute(store, "notes", {"action": "list_folder", "params": {"path": "Projects/"}})
    assert folder["data"]["files"] == ["Hub Plan.md", "Ideas.md"]
    note = executor.execute(store, "notes", {"action": "read_note", "params": {"path": "Projects/Hub Plan.md"}})
    assert note["status"] == "ok" and note["data"]["text"].startswith("# Hub plan")
    assert OB_KEY not in json.dumps(note) and "[redacted]" in note["data"]["text"]
    found = executor.execute(store, "notes", {"action": "search_notes", "params": {"query": "hub", "limit": 2}})
    assert [i["filename"] for i in found["data"]["items"]] == ["Note 0.md", "Note 1.md"] and found["data"]["total"] == 5
    assert found["truncated"] is True
    method, path, query, auth, _ = state["seen"][-1]
    assert (method, path, auth) == ("POST", "/search/simple/", f"Bearer {OB_KEY}") and "query=hub" in query


@pytest.mark.parametrize("connector_id, action, params, rule", [
    ("notes", "read_note", {"path": "../secrets.md"}, "no empty, '.' or '..' segment"),
    ("notes", "read_note", {"path": "Projects/../../etc"}, "no empty, '.' or '..' segment"),
    ("notes", "read_note", {"path": "/etc/passwd"}, "relative"),
    ("notes", "read_note", {"path": "a\\b"}, "relative"),
    ("notes", "list_folder", {"path": "a//b"}, "no empty"),
    ("notes", "read_note", {"path": "a\nb"}, "control character"),
    ("notes", "search_notes", {"query": ""}, "1 to 200"),
    ("notes", "search_notes", {"query": "hub", "limit": 21}, "limit"),
    ("notes", "read_note", {"path": "%2e%2e/secret"}, "percent-encoded"),
    ("notes", "read_note", {"path": "%252e%252e/secret"}, "percent-encoded"),
    ("notes", "read_note", {"path": "a%2f..%2fb"}, "percent-encoded"),
    ("notes", "list_folder", {"path": "%2E%2E/"}, "percent-encoded"),
    ("github", "read_file", {"owner": "octo", "repo": "hello", "path": "%2e%2e/secret"}, "percent-encoded"),
    ("github", "read_file", {"owner": "octo", "repo": "hello", "path": "%252e%252e/secret"}, "percent-encoded"),
    ("github", "read_file", {"owner": "octo", "repo": "hello", "path": "a%2f..%2fb"}, "percent-encoded"),
    ("github", "read_file", {"owner": "octo", "repo": "hello", "path": "a%5cb"}, "percent-encoded"),
    ("github", "read_file", {"owner": "octo", "repo": "hello", "path": "../../x"}, "'..'"),
    ("github", "read_file", {"owner": "octo", "repo": "hello", "path": "x", "ref": "../main"}, "ref"),
    ("github", "repo_info", {"owner": "octo/evil", "repo": "hello"}, "owner"),
    ("github", "repo_info", {"owner": "octo", "repo": ".."}, "repo"),
    ("github", "list_prs", {"owner": "octo", "repo": "hello", "state": "merged"}, "state"),
    ("github", "repo_info", {"owner": "octo", "repo": "hello", "url": "https://example.com"}, "unknown param"),
])
def test_a_path_that_climbs_or_a_bad_param_is_refused_before_any_call(connectors, connector_id, action, params, rule):
    store, executor, state, _, _ = connectors
    with pytest.raises(ConnectorRefused) as caught:
        executor.execute(store, connector_id, {"action": action, "params": params})
    assert caught.value.code == "invalid_params" and rule in caught.value.detail
    assert state["seen"] == [] and store.list_changes(entity_kind="connector")["changes"][0]["op"] == "created"


def test_a_public_name_that_resolves_to_a_private_or_loopback_address_is_refused(connectors):
    store, executor, state, resolved, _ = connectors
    for address in ("169.254.169.254", "127.0.0.1", "192.168.1.20", "::1"):
        resolved["api.github.test"] = [address]
        with pytest.raises(ConnectorRefused) as caught:
            executor.execute(store, "github", {"action": "repo_info", "params": {"owner": "octo", "repo": "hello"}})
        assert (caught.value.status, caught.value.code) == (403, "ssrf_blocked")
    resolved["api.github.test"] = [PUBLIC_IP, "169.254.169.254"]  # every address is checked, not only the first
    with pytest.raises(ConnectorRefused):
        executor.execute(store, "github", {"action": "repo_info", "params": {"owner": "octo", "repo": "hello"}})
    assert state["seen"] == []
    assert check_path("Projects/Hub Plan.md") == ["Projects", "Hub Plan.md"]


def test_a_path_decoded_once_twice_or_three_times_still_never_climbs():
    for path in ("%2e%2e/secret", "%252e%252e/secret", "%25252e%25252e/secret", "a%2f..%2fb", "%2fetc", "a%00b",
                 "%25%32%65%25%32%65/x", "a/%2E/b"):
        with pytest.raises(ConnectorRefused):
            check_path(path)
    assert check_path("100% done.md") == ["100% done.md"]  # a '%' that encodes nothing is a name's own
    assert check_path("a%20b/c.md") == ["a%20b", "c.md"]  # kept as written; _quoted sends it literally


def test_writes_off_switches_and_missing_keys_are_refused_by_mode_and_never_called(connectors, tmp_path):
    store, executor, state, _, vault = connectors
    refused = []
    for connector_id, body in [("github", {"action": "comment_issue", "params": {}}),
                               ("notes", {"action": "append_note", "params": {}}),
                               ("github", {"action": "delete_repo"}), ("github", {"action": "repo_info", "extra": 1})]:
        with pytest.raises(ConnectorRefused) as caught:
            executor.execute(store, connector_id, body)
        refused.append((caught.value.status, caught.value.code))
    # Spec 0059: an approval-gated write is checked before it is queued, so empty params are refused and nothing queued.
    assert refused == [(403, "read_only_connector"), (400, "invalid_params"), (400, "unknown_action"), (400, "invalid_params")]
    assert store._rows("SELECT * FROM connector_approvals", ()) == []
    store.create_connector({"id": "grafana", "name": "Grafana", "kind": "grafana", "endpoint_url": "https://grafana.example.com"})
    with pytest.raises(ConnectorRefused) as caught:
        executor.execute(store, "grafana", {"action": "repo_info"})
    assert caught.value.code == "unknown_action"
    store.create_connector({"id": "mcp", "name": "MCP", "kind": "mcp_server", "endpoint_url": "https://mcp.example.com"})
    with pytest.raises(ConnectorRefused) as caught:
        executor.execute(store, "mcp", {"action": "repo_info"})
    assert caught.value.code == "action_not_supported"
    store.update_connector({"id": "github", "enabled": False})
    with pytest.raises(ConnectorRefused) as caught:
        executor.execute(store, "github", {"action": "repo_info", "params": {"owner": "octo", "repo": "hello"}})
    assert caught.value.code == "connector_disabled"
    vault.delete("connectors", "notes")
    with pytest.raises(ConnectorRefused) as caught:
        executor.execute(store, "notes", {"action": "list_folder"})
    assert (caught.value.status, caught.value.code) == (409, "secret_not_mounted") and OB_KEY not in caught.value.detail
    store.update_connector({"id": "notes", "secret_ref": None})
    with pytest.raises(ConnectorRefused) as caught:
        executor.execute(store, "notes", {"action": "list_folder"})
    assert caught.value.code == "secret_ref_missing"
    assert state["seen"] == []


def test_an_upstream_refusal_is_a_status_never_its_text_and_a_redirect_is_never_followed(connectors):
    store, executor, state, _, vault = connectors
    gone = executor.execute(store, "github", {"action": "repo_info", "params": {"owner": "octo", "repo": "missing"}})
    assert (gone["status"], gone["http_status"], gone["reason"], gone["data"]) == ("not_found", 404, "http_404", None)
    assert GH_KEY not in json.dumps(gone)
    moved = executor.execute(store, "github", {"action": "repo_info", "params": {"owner": "octo", "repo": "moved"}})
    assert (moved["status"], moved["reason"]) == ("unreachable", "redirect_refused")
    vault.put("connectors", "github", "ghp_" + "W" * 36)
    wrong = executor.execute(store, "github", {"action": "repo_info", "params": {"owner": "octo", "repo": "hello"}})
    assert (wrong["status"], wrong["http_status"]) == ("auth_required", 401)
    assert [s[1] for s in state["seen"]] == ["/repos/octo/missing", "/repos/octo/moved", "/repos/octo/hello"]
    assert len(store.list_changes(entity_kind="connector", entity_id="github")["changes"]) == 4


def test_the_execute_route_runs_an_action_admin_only_and_keeps_the_key_out_of_answers_rows_and_logs(serve, connectors, capsys):
    store, executor, _, _, _ = connectors
    path = store._db.execute("PRAGMA database_list").fetchone()[2]
    call = serve(lambda: SqliteWorkbenchStore(path, clock=clock), connector_executor=executor, quiet=False)
    status, ran, _ = call("POST", "/workbench/connectors/github/execute",
                          {"action": "list_prs", "params": {"owner": "octo", "repo": "hello", "limit": 2}},
                          headers={"X-Central-Hub-Actor": "web:jon"})
    assert status == 200 and ran["status"] == "ok" and ran["data"]["count"] == 2
    status, body, _ = call("POST", "/workbench/connectors/github/execute", {"action": "read_file",
                                                                            "params": {"owner": "octo", "repo": "hello", "path": "../x"}})
    assert (status, body["code"]) == (400, "invalid_params")
    assert call("GET", "/workbench/connectors/github/execute")[0] == 405
    assert call("POST", "/workbench/connectors/nobody/execute", {"action": "repo_info"})[0] == 404
    assert Client(call.port, None)("POST", "/workbench/connectors/github/execute", {"action": "repo_info"})[0] == 401
    logged = capsys.readouterr().err
    assert "/workbench/connectors/*/execute" in logged and "octo" not in logged and GH_KEY not in logged
    rows = json.dumps(store._rows("SELECT * FROM workbench_changes", ()))
    assert GH_KEY not in rows and "octo" not in rows


def test_the_keyless_probe_of_a_loopback_https_connector_trusts_the_connector_ca(connectors, tls, monkeypatch):
    store, _, state, _, _ = connectors
    from loop_engine.workbench import probe_connector

    assert probe_connector(store, "notes")["status"] == "unreachable"  # the system's CAs only: a self-signed cert fails
    monkeypatch.setenv("LOOP_ENGINE_CONNECTOR_CA_FILE", tls[0])
    probed = probe_connector(store, "notes")
    assert (probed["status"], probed["http_status"]) == ("auth_required", 401)  # reached over TLS; it wants the key
    assert state["seen"][-1][3] is None  # the probe sends no key
