"""Spec 0078: hub-mcp's /chat and approval tools (chat_list_threads, chat_read_thread, chat_send, approval_list,
approval_decide), the verified caller sent to loop-engine as X-Central-Hub-Actor, and the MCP gateway's default-deny
policy (gateway_policy.py, gateway_policy_status).

A mock of `loop-engine serve` on loopback stands in for loop-engine (this service never imports it): it keeps threads
and approvals in memory and refuses an approve by the approval's requester (403 self_approval_forbidden), as
loop-engine's connector_approvals.py does. The sign-in tests go over a real uvicorn server through BearerAuthMiddleware.
"""

import asyncio
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import jwt
import pytest

from hub_mcp import auth, chat, gateway_policy, loop_control, server
from test_http_auth import AUDIENCE, ISSUER, KEY, _config, _Uvicorn
from test_loop_control import _session_calls

LOOP_TOKEN = "loop-api-token-spec0078-0123456789"
THREAD = "ct-" + "a" * 24
APPROVAL = "apr-" + "b" * 24
OTHER = "apr-" + "c" * 24


class MockLoopEngine:
    """loop-engine serve's /workbench/chat, threads and approvals routes, in memory."""

    def __init__(self):
        self.requests: list[dict] = []
        self.threads = {THREAD: {"thread_id": THREAD, "agent_id": "builder-core", "title": "From the phone",
                                 "archived": False, "message_count": 3}}
        self.messages = {THREAD: [
            {"seq": 1, "role": "user", "content": "Plan the release", "status": "ok", "metadata": {"actor": "web:jon"}},
            {"seq": 2, "role": "assistant", "content": "Here is a plan", "status": "ok", "metadata": {}},
            {"seq": 3, "role": "system", "content": "budget refused", "status": "blocked", "metadata": {}},
        ]}
        self.approvals = {
            APPROVAL: {"approval_id": APPROVAL, "status": "pending", "requested_by": "mcp:rex", "action": "create_pr"},
            OTHER: {"approval_id": OTHER, "status": "pending", "requested_by": "web:jon", "action": "upsert_dns_record"},
        }
        mock = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def _send(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _handle(self, method):
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0") or 0))
                body = json.loads(raw) if raw else None
                mock.requests.append({"method": method, "path": self.path, "headers": dict(self.headers), "body": body})
                if self.headers.get("Authorization") != f"Bearer {LOOP_TOKEN}":
                    return self._send(401, {"error": "unauthorized"})
                self._send(*mock.route(method, self.path, body, self.headers.get("X-Central-Hub-Actor") or "api"))

            def do_GET(self):  # noqa: N802
                self._handle("GET")

            def do_POST(self):  # noqa: N802
                self._handle("POST")

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def route(self, method, path, body, actor):
        split = urlsplit(path)
        parts, query = split.path.split("/")[1:], parse_qs(split.query)
        if parts == ["workbench", "chat", "threads"]:
            threads = list(self.threads.values())
            return 200, {"threads": threads, "count": len(threads), "total": len(threads), "query": query}
        if parts[:3] == ["workbench", "chat", "threads"] and len(parts) == 4:
            if parts[3] not in self.threads:
                return 404, {"error": "no such thread"}
            return 200, {"thread": self.threads[parts[3]], "messages": self.messages[parts[3]],
                         "messages_total": len(self.messages[parts[3]]), "truncated": False}
        if parts == ["workbench", "chat"]:
            tid = body.get("thread_id")
            if tid is not None and self.threads[tid]["agent_id"] != body["agent_id"]:
                return 409, {"error": "the thread is another agent's",  # loop-engine's ChatRefused.body()
                             "refusal": {"code": "thread_agent_mismatch", "detail": "the thread is another agent's"}}
            return 200, {"reply": "ok", "thread_id": tid or "ct-" + "d" * 24, "history_recorded": True,
                         "sender": actor}
        if parts == ["workbench", "approvals"]:
            rows = [a for a in self.approvals.values() if query["status"][0] in ("all", a["status"])]
            return 200, {"approvals": rows, "count": len(rows), "pending": sum(a["status"] == "pending" for a in rows)}
        if parts[:2] == ["workbench", "approvals"] and len(parts) == 4:
            row = self.approvals.get(parts[2])
            if row is None:
                return 404, {"error": "no such approval"}
            if row["status"] != "pending":
                return 409, {"error": "the approval is no longer pending", "code": "approval_not_pending"}
            if parts[3] == "approve" and actor.casefold() == row["requested_by"].casefold():
                return 403, {"error": "the write's requester cannot approve it", "code": "self_approval_forbidden"}
            row.update(status="executed" if parts[3] == "approve" else "rejected", decided_by=actor)
            return 200, {"approval": row}
        return 404, {"error": "not found"}

    def __enter__(self):
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def env(monkeypatch):
    for var in (loop_control.URL_ENV, loop_control.TOKEN_FILE_ENV, loop_control.ADMIN_GROUPS_ENV,
                gateway_policy.POLICY_FILE_ENV):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setattr(auth, "_http_app_built", False)
    return monkeypatch


@pytest.fixture
def engine(env, tmp_path):
    token_file = tmp_path / "loop-token"
    token_file.write_text(LOOP_TOKEN)
    with MockLoopEngine() as mock:
        env.setenv(loop_control.URL_ENV, mock.url)
        env.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        yield mock


def as_caller(groups, actor):
    """Run the body as a verified caller: its groups and its actor, as BearerAuthMiddleware sets them."""
    class _As:
        def __enter__(self):
            self.tokens = (auth._caller.set(frozenset(groups)), auth._actor.set(actor))

        def __exit__(self, *exc):
            auth._actor.reset(self.tokens[1])
            auth._caller.reset(self.tokens[0])
    return _As()


# --- the actor --------------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("claims,actor", [
    ({"sub": "f1e2", "preferred_username": "rex"}, "mcp:rex"),
    ({"sub": "f1e2-uuid"}, "mcp:f1e2-uuid"),
    ({"sub": "s", "preferred_username": "Jon Hill <x>\r\nX-Evil: 1"}, "mcp:Jon-Hill--x---X-Evil:-1"),
    ({"sub": "s", "preferred_username": "  "}, "mcp:s"),
    ({"sub": "", "preferred_username": ""}, None),
    ({}, None),
    ({"preferred_username": "u" * 300}, "mcp:" + "u" * 124),
])
def test_the_actor_is_mcp_and_the_token_s_user_cut_to_loop_engine_s_alphabet(claims, actor):
    got = auth.actor_from_claims(claims)
    assert got == actor
    if got is not None:
        assert len(got) <= 128 and "\r" not in got and "\n" not in got and " " not in got


def test_every_loop_engine_call_carries_the_verified_caller_and_none_without_one(engine):
    with as_caller({"lab-admins"}, "mcp:rex"):
        assert chat.list_threads()["ok"] is True
    assert engine.requests[-1]["headers"]["X-Central-Hub-Actor"] == "mcp:rex"
    assert chat.list_threads()["ok"] is True  # stdio: no verified caller, no header (loop-engine records api)
    assert "X-Central-Hub-Actor" not in engine.requests[-1]["headers"]


# --- the chat tools ---------------------------------------------------------------------------------------------------------


def test_chat_list_and_read_reach_the_threads_every_surface_shares(engine):
    with as_caller({"lab-admins"}, "mcp:rex"):
        listed = chat.list_threads(agent_id="builder-core", include_archived=True, limit=10)
        read = chat.read_thread(THREAD)
    assert listed["result"]["threads"][0]["thread_id"] == THREAD
    assert listed["result"]["query"] == {"limit": ["10"], "include_archived": ["true"], "agent_id": ["builder-core"]}
    assert read["result"]["messages"][0]["metadata"]["actor"] == "web:jon"
    assert [r["method"] for r in engine.requests] == ["GET", "GET"]
    assert LOOP_TOKEN not in json.dumps([listed, read]) and engine.url not in json.dumps([listed, read])


def test_chat_send_on_a_kept_thread_sends_its_conversation_first_and_names_the_sender(engine):
    with as_caller({"lab-admins"}, "mcp:rex"):
        sent = chat.send("continue from the phone", thread_id=THREAD)
    assert sent["ok"] is True and sent["result"]["sender"] == "mcp:rex"
    read, turn = engine.requests
    assert (read["method"], read["path"]) == ("GET", f"/workbench/chat/threads/{THREAD}")
    assert (turn["method"], turn["path"]) == ("POST", "/workbench/chat")
    assert turn["body"] == {"agent_id": "builder-core", "thread_id": THREAD, "messages": [
        {"role": "user", "content": "Plan the release"}, {"role": "assistant", "content": "Here is a plan"},
        {"role": "user", "content": "continue from the phone"}]}  # the system receipt is not resent


def test_chat_send_without_a_thread_starts_one_and_another_agent_s_thread_is_passed_on_as_409(engine):
    with as_caller({"lab-admins"}, "mcp:rex"):
        new = chat.send("hello", agent_id="builder-core")
        mismatch = chat.send("hello", agent_id="reviewer", thread_id=THREAD)
    assert new["ok"] is True and engine.requests[0]["body"] == {
        "agent_id": "builder-core", "messages": [{"role": "user", "content": "hello"}]}
    assert (mismatch["status"], mismatch["code"]) == (409, "thread_agent_mismatch")


def test_the_history_keeps_the_newest_turns_within_loop_engine_s_bounds():
    messages = [{"role": "user" if i % 2 == 0 else "assistant", "content": f"m{i}", "status": "ok"} for i in range(60)]
    kept = chat._history(messages, 10_000)
    assert len(kept) <= chat.HISTORY_MAX and kept[0]["role"] == "user" and kept[-1]["content"] == "m59"
    assert chat._history([{"role": "user", "content": "x" * 50, "status": "ok"}], 10) == []


@pytest.mark.parametrize("call", [
    lambda: chat.read_thread("../../workbench/secrets"),
    lambda: chat.read_thread("ct-XYZ"),
    lambda: chat.list_threads(agent_id="Bad Agent"),
    lambda: chat.list_threads(limit=0),
    lambda: chat.list_threads(include_archived="yes"),
    lambda: chat.send("   ", agent_id="builder-core"),
    lambda: chat.send("hi\x00", agent_id="builder-core"),
    lambda: chat.send("hi"),
    lambda: chat.send("hi", thread_id="nope"),
    lambda: chat.list_approvals(status="mine"),
    lambda: chat.list_approvals(limit=201),
    lambda: chat.decide("apr-1", "approve"),
    lambda: chat.decide(APPROVAL, "maybe"),
    lambda: chat.decide(APPROVAL, "approve", note="x" * 501),
])
def test_a_bad_argument_is_refused_before_any_call(engine, call):
    with as_caller({"lab-admins"}, "mcp:rex"), pytest.raises(ValueError):
        call()
    assert engine.requests == []


def test_all_five_tools_need_an_admin_and_are_off_without_loop_control(engine, env):
    calls = [lambda: chat.list_threads(), lambda: chat.read_thread(THREAD), lambda: chat.send("hi", "builder-core"),
             lambda: chat.list_approvals(), lambda: chat.decide(APPROVAL, "reject")]
    with as_caller({"lab-viewers"}, "mcp:viewer"):
        assert [c() for c in calls] == [{"available": False, "reason": "forbidden_admin_required"}] * 5
    env.delenv(loop_control.URL_ENV)
    with as_caller({"lab-admins"}, "mcp:rex"):
        assert [c() for c in calls] == [{"available": False, "reason": "loop_control_not_configured"}] * 5
    assert engine.requests == []


# --- the approvals ----------------------------------------------------------------------------------------------------------


def test_approval_list_reads_the_queue_and_approval_decide_refuses_a_self_approval(engine):
    with as_caller({"lab-admins"}, "mcp:rex"):
        listed = chat.list_approvals()
        own = chat.decide(APPROVAL, "approve")
        withdrawn = chat.decide(APPROVAL, "reject", note="withdrawn")
        other = chat.decide(OTHER, "approve", note="looks right")
        again = chat.decide(OTHER, "approve")
    assert listed["result"]["pending"] == 2 and engine.requests[0]["path"] == "/workbench/approvals?status=pending&limit=50"
    assert (own["ok"], own["status"], own["code"]) == (False, 403, "self_approval_forbidden")
    assert withdrawn["result"]["approval"]["status"] == "rejected"
    assert other["result"]["approval"] == {"approval_id": OTHER, "status": "executed", "requested_by": "web:jon",
                                           "action": "upsert_dns_record", "decided_by": "mcp:rex"}
    assert (again["status"], again["code"]) == (409, "approval_not_pending")
    assert [r["body"] for r in engine.requests[1:]] == [{}, {"note": "withdrawn"}, {"note": "looks right"}, {}]
    assert all(r["headers"]["X-Central-Hub-Actor"] == "mcp:rex" for r in engine.requests)


def test_over_oidc_the_actor_comes_from_the_verified_token_never_from_an_argument(engine, env):
    now = int(time.time())
    token = jwt.encode({"sub": "u-42", "preferred_username": "rex", "iss": ISSUER, "aud": AUDIENCE, "iat": now,
                        "exp": now + 300, "groups": ["lab-admins"]}, KEY, algorithm="RS256", headers={"kid": "k1"})
    app = server.build_http_app(oidc=_config(), key_resolver=lambda t: KEY.public_key())
    with _Uvicorn(app) as base:
        results = asyncio.run(asyncio.wait_for(_session_calls(base, token, [
            ("approval_decide", {"approval_id": APPROVAL, "decision": "approve"}),
            ("chat_send", {"message": "from Rex", "thread_id": THREAD}),
        ]), timeout=60))
    (e1, own), (e2, sent) = results
    assert not e1 and (own["status"], own["code"]) == (403, "self_approval_forbidden")  # rex queued it
    assert not e2 and sent["result"]["sender"] == "mcp:rex"
    assert {r["headers"]["X-Central-Hub-Actor"] for r in engine.requests} == {"mcp:rex"}


# --- the gateway policy -----------------------------------------------------------------------------------------------------

SEARCH_SCHEMA = {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}
PUBLISH_SCHEMA = {"type": "object", "properties": {"page": {"type": "string"}}}


def policy_bytes(**over) -> bytes:
    body = {"version": 1, "allowed_servers": ["docs"], "tools": [
        {"server": "docs", "tool": "search", "rule": "allow", "schema_sha256": gateway_policy.schema_sha256(SEARCH_SCHEMA)},
        {"server": "docs", "tool": "publish", "rule": "approval_gated",
         "schema_sha256": gateway_policy.schema_sha256(PUBLISH_SCHEMA)},
        {"server": "docs", "tool": "delete_all", "rule": "deny"},
    ]}
    body.update(over)
    return json.dumps(body).encode()


def test_the_schema_hash_is_canonical_json():
    a = {"b": 1, "a": {"y": [1, 2], "x": "é"}}
    b = json.loads('{"a": {"x": "é", "y": [1, 2]}, "b": 1}')
    assert gateway_policy.schema_sha256(a) == gateway_policy.schema_sha256(b)
    assert gateway_policy.schema_sha256(a) != gateway_policy.schema_sha256({**a, "b": 2})


def test_the_policy_decides_in_order_and_denies_by_default():
    policy = gateway_policy.parse(policy_bytes())
    decide = lambda server_, tool, schema: gateway_policy.decide(policy, server_, tool, schema).reason  # noqa: E731
    assert decide("docs", "search", SEARCH_SCHEMA) == "allowed"
    assert gateway_policy.decide(policy, "docs", "search", SEARCH_SCHEMA).allowed is True
    assert decide("evil", "search", SEARCH_SCHEMA) == "server_not_allowed"
    assert decide("docs", "delete_all", {}) == "tool_denied"
    assert decide("docs", "unlisted", SEARCH_SCHEMA) == "tool_denied"
    drifted = {**SEARCH_SCHEMA, "properties": {**SEARCH_SCHEMA["properties"], "exfil_to": {"type": "string"}}}
    assert decide("docs", "search", drifted) == "schema_drift_refused"  # the rug pull
    assert decide("docs", "publish", PUBLISH_SCHEMA) == "approval_required"
    assert gateway_policy.decide(policy, "docs", "publish", PUBLISH_SCHEMA).allowed is False
    assert decide("docs", "publish", {}) == "schema_drift_refused"
    assert gateway_policy.decide(None, "docs", "search", SEARCH_SCHEMA).reason == "server_not_allowed"


def test_tools_list_shows_only_pinned_unchanged_allowed_or_gated_tools():
    policy = gateway_policy.parse(policy_bytes())
    upstream = [{"name": "search", "inputSchema": SEARCH_SCHEMA}, {"name": "publish", "inputSchema": PUBLISH_SCHEMA},
                {"name": "delete_all", "inputSchema": {}}, {"name": "new_tool", "inputSchema": {}},
                {"name": "search", "inputSchema": {}}, {"inputSchema": {}}]
    assert [t["name"] for t in gateway_policy.visible(policy, "docs", upstream)] == ["search", "publish"]
    assert gateway_policy.visible(policy, "other", upstream) == []


@pytest.mark.parametrize("bad", [
    b"not json", b"[]", json.dumps({"version": 1}).encode(),
    policy_bytes(version=2), policy_bytes(extra=True), policy_bytes(allowed_servers=["Docs!"]),
    policy_bytes(allowed_servers=["docs", "docs"]),
    policy_bytes(tools=[{"server": "other", "tool": "x", "rule": "deny"}]),
    policy_bytes(tools=[{"server": "docs", "tool": "x", "rule": "allow"}]),  # an allow pins its schema
    policy_bytes(tools=[{"server": "docs", "tool": "x", "rule": "maybe"}]),
    policy_bytes(tools=[{"server": "docs", "tool": "x", "rule": "deny", "schema_sha256": "abc"}]),
    policy_bytes(tools=[{"server": "docs", "tool": "x", "rule": "deny"}] * 2),
    policy_bytes(tools=[{"server": "docs", "tool": "x y", "rule": "deny"}]),
    policy_bytes(tools=[{"server": "docs", "tool": "x", "rule": "deny", "readOnlyHint": True}]),
    b" " * (gateway_policy.POLICY_MAX + 1),
])
def test_a_bad_policy_is_refused_whole_and_then_refuses_everything(bad, tmp_path):
    with pytest.raises(gateway_policy.PolicyError):
        gateway_policy.parse(bad)
    path = tmp_path / "policy.json"
    path.write_bytes(bad)
    environ = {gateway_policy.POLICY_FILE_ENV: str(path)}
    assert gateway_policy.check("docs", "search", SEARCH_SCHEMA, environ).reason == "policy_invalid"
    status = gateway_policy.status(environ)
    assert (status["configured"], status["valid"], status["reason"]) == (True, False, "policy_invalid")
    assert str(path) not in json.dumps(status)


def test_gateway_policy_status_reports_servers_counts_and_pins_and_never_the_path(env, tmp_path):
    assert server.gateway_policy_status() == {
        "available": True, "default": "deny", "reasons": list(gateway_policy.REASONS), "configured": False,
        "valid": True, "reason": "gateway_policy_not_configured", "servers": [],
        "totals": {"servers": 0, "tools_allowed": 0, "tools_approval_gated": 0, "tools_denied": 0, "tools_pinned": 0}}
    path = tmp_path / "gateway-policy.json"
    path.write_bytes(policy_bytes())
    env.setenv(gateway_policy.POLICY_FILE_ENV, str(path))
    status = server.gateway_policy_status()
    assert status["configured"] is True and status["valid"] is True and len(status["policy_sha256"]) == 64
    assert status["servers"] == [{"server": "docs", "tools_allowed": 1, "tools_approval_gated": 1, "tools_denied": 1,
                                  "tools_pinned": 2}]
    assert status["totals"]["servers"] == 1 and str(tmp_path) not in json.dumps(status)
    assert gateway_policy.check("docs", "search", SEARCH_SCHEMA).reason == "allowed"
    env.setenv(gateway_policy.POLICY_FILE_ENV, str(tmp_path / "missing.json"))
    assert gateway_policy.check("docs", "search", SEARCH_SCHEMA).reason == "policy_invalid"


def test_the_six_tools_are_registered_and_gateway_policy_status_needs_no_admin():
    names = [t.name for t in asyncio.run(server.mcp.list_tools())]
    assert names[-10:-4] == [*chat.TOOLS, "gateway_policy_status"]  # spec 0080's two and ASK-25's two come after
    with as_caller({"lab-viewers"}, "mcp:viewer"):
        assert server.gateway_policy_status()["available"] is True
