"""SPEC-0130: the ephemeral in-memory CLI sign-in broker, through real loop-engine HTTP and a real child CLI."""
import http.client
import json
import sys
import textwrap
import threading
from pathlib import Path

import pytest

from loop_engine import api, harness_auth_broker as hab
from loop_engine.checkpoint import CheckpointStore
from loop_engine.harness_auth_broker import AuthBrokerError, AuthSessionBroker, check_auth_url, extract_auth_url
from loop_engine.harness_worker import HarnessWorker, HubClient
from test_pack_telemetry_e2e import ADMIN_TOKEN, WORKER_TOKEN, _http

MCP_TOKEN = "mcp-token-for-auth-broker-tests-0123456789"
BASE = "/workbench/harness/auth-sessions"
URL = "https://accounts.example.com/o/oauth2/auth?client_id=x&redirect_uri=urn%3Aietf%3Awg%3Aoauth%3A2.0%3Aoob"
CODE = "4/0Ab-SECRET-one-time-CODE_xyz"
WORKER = {"worker_id": "agent-box-1", "harnesses": ["antigravity"]}


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def engine(tmp_path):
    clock = Clock()
    broker = AuthSessionBroker(clock=clock)
    server = api.make_server(lambda: CheckpointStore(str(tmp_path / "c.sqlite")), "127.0.0.1", 0, ADMIN_TOKEN,
                             quiet=False, worker_token=WORKER_TOKEN, mcp_token=MCP_TOKEN, auth_broker=broker)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port, broker, clock
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


def _start(port, harness="antigravity"):
    assert _http(port, "POST", BASE + "/claim", WORKER | {"harnesses": [harness]}, WORKER_TOKEN)[0] == 204
    status, body = _http(port, "POST", BASE, {"harness": harness}, ADMIN_TOKEN)
    assert status == 201, body
    return body["session"]


def test_full_brokered_flow_never_returns_or_logs_the_code(engine, capfd):
    port, broker, _ = engine
    s = _start(port)
    assert set(s) == {"session_id", "harness", "state", "auth_url", "expires_in_s"}
    assert s["state"] == "pending" and s["auth_url"] is None and s["expires_in_s"] == 180
    sid = s["session_id"]
    status, claimed = _http(port, "POST", BASE + "/claim", WORKER, WORKER_TOKEN)
    assert status == 200 and claimed["session"]["command"] == ["agy", "login", "--no-browser"]
    assert _http(port, "POST", f"{BASE}/{sid}/poll", {"worker_id": "agent-box-1"}, WORKER_TOKEN)[0] == 204
    assert _http(port, "POST", f"{BASE}/{sid}/url", {"worker_id": "agent-box-1", "auth_url": URL}, WORKER_TOKEN)[0] == 200
    view = _http(port, "GET", f"{BASE}/{sid}", token=ADMIN_TOKEN)[1]["session"]
    assert view["state"] == "awaiting_code" and view["auth_url"] == URL
    status, body = _http(port, "POST", f"{BASE}/{sid}/code", {"code": CODE}, ADMIN_TOKEN)
    assert status == 202 and CODE not in json.dumps(body)
    assert CODE not in json.dumps(_http(port, "GET", f"{BASE}/{sid}", token=ADMIN_TOKEN)[1])
    assert _http(port, "POST", f"{BASE}/{sid}/code", {"code": CODE}, ADMIN_TOKEN)[0] == 409  # once only
    status, body = _http(port, "POST", f"{BASE}/{sid}/poll", {"worker_id": "agent-box-1"}, WORKER_TOKEN)
    assert status == 200 and body == {"code": CODE}
    # Handed over exactly once, then gone from memory.
    assert _http(port, "POST", f"{BASE}/{sid}/poll", {"worker_id": "agent-box-1"}, WORKER_TOKEN)[0] == 204
    assert all(s._code is None for s in broker._sessions.values())
    assert CODE not in repr(broker) and CODE not in repr(list(broker._sessions.values()))
    view = _http(port, "GET", f"{BASE}/{sid}", token=ADMIN_TOKEN)[1]["session"]
    assert view["state"] == "verifying" and CODE not in json.dumps(view)
    done = _http(port, "POST", f"{BASE}/{sid}/complete", {"worker_id": "agent-box-1", "state": "signed_in"},
                 WORKER_TOKEN)[1]["session"]
    assert done["state"] == "signed_in" and done["auth_url"] is None
    log = capfd.readouterr().err
    assert "loop-engine serve:" in log  # the server did log its request lines
    assert CODE not in log and sid not in log and "accounts.example.com" not in log


def test_ttl_expiry_scrubs_and_drops_the_session(engine):
    port, broker, clock = engine
    sid = _start(port)["session_id"]
    _http(port, "POST", BASE + "/claim", WORKER, WORKER_TOKEN)
    _http(port, "POST", f"{BASE}/{sid}/url", {"worker_id": "agent-box-1", "auth_url": URL}, WORKER_TOKEN)
    _http(port, "POST", f"{BASE}/{sid}/code", {"code": CODE}, ADMIN_TOKEN)
    clock.now += 120
    assert _http(port, "GET", f"{BASE}/{sid}", token=ADMIN_TOKEN)[1]["session"]["expires_in_s"] == 60
    clock.now += 61
    view = _http(port, "GET", f"{BASE}/{sid}", token=ADMIN_TOKEN)[1]["session"]
    assert view["state"] == "expired" and view["auth_url"] is None and view["expires_in_s"] == 0
    assert broker._sessions[sid]._code is None  # scrubbed at expiry, never handed out late
    assert _http(port, "POST", f"{BASE}/{sid}/poll", {"worker_id": "agent-box-1"}, WORKER_TOKEN)[0] == 409
    clock.now += 31
    assert _http(port, "GET", f"{BASE}/{sid}", token=ADMIN_TOKEN)[0] == 404
    assert broker._sessions == {}


def test_admin_and_worker_surfaces_are_separate(engine):
    port, _, _ = engine
    sid = _start(port)["session_id"]
    admin = [("POST", BASE, {"harness": "codex"}), ("GET", f"{BASE}/{sid}", None),
             ("POST", f"{BASE}/{sid}/code", {"code": CODE})]
    worker = [("POST", BASE + "/claim", WORKER), ("POST", f"{BASE}/{sid}/url", {"worker_id": "w", "auth_url": URL}),
              ("POST", f"{BASE}/{sid}/poll", {"worker_id": "w"}),
              ("POST", f"{BASE}/{sid}/complete", {"worker_id": "w", "state": "failed"})]
    for method, path, body in admin + worker:
        assert _http(port, method, path, body)[0] == 401
        assert _http(port, method, path, body, "wrong-token-0123456789abcdef")[0] == 401
        assert _http(port, method, path, body, MCP_TOKEN)[0] == 403
    for method, path, body in admin:
        assert _http(port, method, path, body, WORKER_TOKEN)[0] == 403
    for method, path, body in worker:
        assert _http(port, method, path, body, ADMIN_TOKEN)[0] == 403
    # Another worker cannot take a session it did not claim.
    _http(port, "POST", BASE + "/claim", WORKER, WORKER_TOKEN)
    assert _http(port, "POST", f"{BASE}/{sid}/poll", {"worker_id": "intruder"}, WORKER_TOKEN)[0] == 409
    assert _http(port, "GET", f"{BASE}/{sid}?x=1", token=ADMIN_TOKEN)[0] == 400
    assert _http(port, "PUT", f"{BASE}/{sid}", {}, ADMIN_TOKEN)[0] in (405, 501)
    assert _http(port, "GET", f"{BASE}/{'0' * 32}", token=ADMIN_TOKEN)[0] == 404
    assert _http(port, "GET", f"{BASE}/not-an-id", token=ADMIN_TOKEN)[0] == 404


def test_harness_allowlist_and_honest_503_without_a_worker(engine):
    port, _, clock = engine
    for bad in ({"harness": "hermes"}, {"harness": "github"}, {"harness": "antigravity", "x": 1}, {}):
        assert _http(port, "POST", BASE, bad, ADMIN_TOKEN)[0] == 400
    status, body = _http(port, "POST", BASE, {"harness": "codex"}, ADMIN_TOKEN)
    assert status == 503 and "no harness worker" in body["error"]
    assert _http(port, "POST", BASE + "/claim", WORKER | {"harnesses": ["openclaw"]}, WORKER_TOKEN)[0] == 400
    _start(port, "codex")
    clock.now += 31  # the worker went quiet: stale
    assert _http(port, "POST", BASE, {"harness": "codex"}, ADMIN_TOKEN)[0] == 503


def test_auth_url_must_be_https_dns_without_credentials(engine):
    port, _, _ = engine
    sid = _start(port)["session_id"]
    _http(port, "POST", BASE + "/claim", WORKER, WORKER_TOKEN)
    for bad in ("http://accounts.example.com/x", "https://192.0.2.5/auth", "https://[::1]/auth", "https://user:pw@a.example.com/x",
                "javascript:alert(1)", "https://localhost/x", "https://a.example.com:8443/x", "https://a.example.com/\nx", 42):
        assert _http(port, "POST", f"{BASE}/{sid}/url", {"worker_id": "agent-box-1", "auth_url": bad}, WORKER_TOKEN)[0] == 400
    for bad in ("x", "has space here", "a" * 513, 7):
        assert _http(port, "POST", f"{BASE}/{sid}/code", {"code": bad}, ADMIN_TOKEN)[0] in (400, 409)
    assert check_auth_url(URL) == URL
    assert extract_auth_url(f"Open this link: {URL}.\n") == URL
    assert extract_auth_url("go to http://insecure.example.com and https://1.2.3.4/x") is None
    with pytest.raises(AuthBrokerError):
        check_auth_url("https://203.0.113.9/auth")


def test_open_session_cap(engine):
    port, _, _ = engine
    _start(port)
    for _ in range(hab.MAX_OPEN_SESSIONS - 1):
        assert _http(port, "POST", BASE, {"harness": "antigravity"}, ADMIN_TOKEN)[0] == 201
    assert _http(port, "POST", BASE, {"harness": "antigravity"}, ADMIN_TOKEN)[0] == 429


FAKE_CLI = textwrap.dedent("""
    import sys
    print("Visit this URL to sign in:", flush=True)
    print("  %s", flush=True)
    print("Paste the authorization code: ", end="", flush=True)
    code = sys.stdin.readline().strip()
    sys.exit(0 if code == %r else 3)
""")


@pytest.mark.parametrize("pasted,final", [(CODE, "signed_in"), ("4/wrong-code", "failed")])
def test_worker_drives_a_real_cli_child_to_its_outcome(engine, tmp_path: Path, capfd, pasted, final):
    port, broker, _ = engine
    script = tmp_path / "fake_agy.py"
    script.write_text(FAKE_CLI % (URL, CODE))
    client = HubClient(f"http://127.0.0.1:{port}", WORKER_TOKEN)
    logs: list[str] = []
    worker = HarnessWorker(client, "agent-box-1", ["antigravity"], auth_broker=True, log=logs.append)
    worker.login_command = lambda harness: [sys.executable, str(script)]  # type: ignore[method-assign]
    assert worker.auth_once() is None  # nothing waiting; the worker is now seen as fresh
    sid = _http(port, "POST", BASE, {"harness": "antigravity"}, ADMIN_TOKEN)[1]["session"]["session_id"]
    outcome: list[str | None] = []
    t = threading.Thread(target=lambda: outcome.append(worker.auth_once()))
    t.start()
    view = {}
    for _ in range(100):
        view = _http(port, "GET", f"{BASE}/{sid}", token=ADMIN_TOKEN)[1]["session"]
        if view["state"] == "awaiting_code":
            break
        threading.Event().wait(0.05)
    assert view["state"] == "awaiting_code" and view["auth_url"] == URL
    assert _http(port, "POST", f"{BASE}/{sid}/code", {"code": pasted}, ADMIN_TOKEN)[0] == 202
    t.join(30)
    assert outcome == [final]
    view = _http(port, "GET", f"{BASE}/{sid}", token=ADMIN_TOKEN)[1]["session"]
    assert view["state"] == final
    text = capfd.readouterr().err + "\n".join(logs)
    assert pasted not in text and CODE not in text and URL not in text
    assert all(s._code is None for s in broker._sessions.values())


def test_no_persistence_anywhere(tmp_path: Path):
    broker = AuthSessionBroker()
    assert not any(hasattr(broker, a) for a in ("_db", "_path", "_conn"))
    src = Path(hab.__file__).read_text()
    import re
    for forbidden in (r"sqlite3", r"psycopg", r"pg_stores", r"(?<![\w.])open\(", r"\blogging\b", r"\bprint\(",
                      r"stderr\.write"):
        assert not re.search(forbidden, src), forbidden


def test_http_helper_reaches_a_raw_route(engine):
    # A body on GET closes the connection rather than being read as the next request.
    port, _, _ = engine
    sid = _start(port)["session_id"]
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    conn.request("GET", f"{BASE}/{sid}", body=b"{}", headers={"Authorization": f"Bearer {ADMIN_TOKEN}",
                                                             "Content-Type": "application/json"})
    resp = conn.getresponse()
    assert resp.status == 200 and resp.getheader("Connection") in (None, "close")
    conn.close()
