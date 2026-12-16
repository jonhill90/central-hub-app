"""Spec 0059: hub-mcp's Paperclip read tools, registered only with HUB_MCP_PAPERCLIP_ENABLED=1. A default server keeps
exactly its 39 tools (37 before ASK-25, 35 before spec 0080, 29 before spec 0078); with the switch on, paperclip_status and paperclip_tasks are listed too and each is one GET to a
stub loop-engine (never the network) with the bearer token, behind the readers' group gate."""

import asyncio
import importlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from test_tool_inventory import ORDER

from hub_mcp import auth, loop_control, paperclip, server

TOKEN = "stub-loop-token-0123456789abcdef"


def _names() -> list[str]:
    return [t.name for t in asyncio.run(server.mcp.list_tools())]


@pytest.fixture
def reload_server(monkeypatch):
    """Reload hub_mcp.server under a switch value, and reload it once more with the switch unset afterwards."""

    def load(value: str | None):
        if value is None:
            monkeypatch.delenv(paperclip.ENABLED_ENV, raising=False)
        else:
            monkeypatch.setenv(paperclip.ENABLED_ENV, value)
        importlib.reload(server)
        return server

    yield load
    monkeypatch.delenv(paperclip.ENABLED_ENV, raising=False)
    importlib.reload(server)


@pytest.mark.parametrize("value", [None, "", "0", "true", "yes", " 1"])
def test_off_by_default_the_server_keeps_its_39_tools(reload_server, value):
    reload_server(value)
    names = _names()
    assert tuple(names) == ORDER and len(names) == 39
    assert not set(paperclip.TOOLS) & set(names)


def test_on_the_two_paperclip_tools_are_registered_after_the_39(reload_server):
    reload_server("1")
    names = _names()
    assert tuple(names) == ORDER + paperclip.TOOLS and len(names) == 41
    docs = {t.name: t.description or "" for t in asyncio.run(server.mcp.list_tools())}
    assert all("Admin only" not in docs[n] for n in paperclip.TOOLS)


class _Stub:
    """A loopback loop-engine that records each request and answers from `answers` (path -> (status, body))."""

    def __init__(self, answers: dict):
        seen = self.seen = []

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                seen.append((self.command, self.path, self.headers.get("Authorization")))
                status, body = answers.get(self.path.split("?")[0], (404, {"error": "not found"}))
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *a):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


STATUS = {"enabled": True, "proxy": {"configured": True, "hosts": 1},
          "c1_egress": {"status": "reachable", "reason": "through the vps-egress proxy"},
          "actions": [{"action": "paperclip_health", "summary": "health", "params": [], "writes": False}],
          "connectors": ["paperclip-vps"]}
TASKS = {"connector_id": "paperclip-vps", "kind": "paperclip", "action": "paperclip_list_tasks", "status": "ok",
         "http_status": 200, "latency_ms": 4, "reason": None, "data": {"items": [], "count": 0}, "truncated": False}


@pytest.fixture
def stub(monkeypatch, tmp_path):
    def make(answers: dict) -> _Stub:
        s = _Stub(answers)
        token_file = tmp_path / "token"
        token_file.write_text(TOKEN)
        monkeypatch.setenv(loop_control.URL_ENV, s.url)
        monkeypatch.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        made.append(s)
        return s

    made: list[_Stub] = []
    yield make
    for s in made:
        s.close()


def _as(groups):
    return auth._caller.set(groups)


def test_each_tool_is_one_get_to_loop_engine_with_the_bearer_token(reload_server, stub):
    reload_server("1")
    s = stub({"/workbench/paperclip/status": (200, STATUS), "/workbench/paperclip/tasks": (200, TASKS)})
    token = _as(frozenset({"lab-viewers"}))  # a reader: no admin group needed
    try:
        got = server.paperclip_status()
        assert got["ok"] is True and got["result"]["enabled"] is True and got["result"]["connectors"] == ["paperclip-vps"]
        got = server.paperclip_tasks("paperclip-vps", "open", 5)
        assert got["ok"] is True and got["result"]["action"] == "paperclip_list_tasks"
    finally:
        auth._caller.reset(token)
    assert s.seen == [
        ("GET", "/workbench/paperclip/status", f"Bearer {TOKEN}"),
        ("GET", "/workbench/paperclip/tasks?connector_id=paperclip-vps&limit=5&status=open", f"Bearer {TOKEN}"),
    ]
    assert TOKEN not in json.dumps(got)


def test_loop_engines_switch_off_is_passed_on_honestly(reload_server, stub):
    reload_server("1")
    stub({"/workbench/paperclip/tasks": (503, {"error": "Paperclip is off in loop-engine", "code": "paperclip_disabled"})})
    token = _as(frozenset({"lab-viewers"}))
    try:
        got = server.paperclip_tasks("paperclip-vps")
    finally:
        auth._caller.reset(token)
    assert got["ok"] is False and got["status"] == 503 and got["code"] == "paperclip_disabled"
    assert got["reason"] == "loop_api_unavailable"


def test_an_unknown_caller_of_the_http_app_is_refused_before_any_call(reload_server, stub, monkeypatch):
    reload_server("1")
    s = stub({"/workbench/paperclip/status": (200, STATUS)})
    monkeypatch.setattr(auth, "http_app_built", lambda: True)
    token = _as(None)
    try:
        assert server.paperclip_status() == {"available": False, "reason": "forbidden_sign_in_required"}
        assert server.paperclip_tasks("paperclip-vps") == {"available": False, "reason": "forbidden_sign_in_required"}
    finally:
        auth._caller.reset(token)
    assert s.seen == []


def test_off_without_the_loop_api_url_and_arguments_checked_before_any_call(reload_server, stub, monkeypatch):
    reload_server("1")
    monkeypatch.delenv(loop_control.URL_ENV, raising=False)
    assert server.paperclip_status() == {"available": False, "reason": "loop_control_not_configured"}
    s = stub({})
    token = _as(frozenset({"lab-viewers"}))
    try:
        for args in (("Bad/Id",), ("ok", "Open!"), ("ok", None, 0), ("ok", None, 21), ("ok", None, True),
                     ("ok", None, 10, "-acme"), ("ok", None, 10, "a/b"), ("ok", None, 10, "x" * 65)):
            with pytest.raises(ValueError):
                server.paperclip_tasks(*args)
    finally:
        auth._caller.reset(token)
    assert s.seen == []


def test_a_status_answer_without_enabled_is_a_bad_response(reload_server, stub):
    reload_server("1")
    stub({"/workbench/paperclip/status": (200, {"proxy": {}})})
    token = _as(auth.LOCAL_CALLER)  # the unauthenticated loopback app's caller
    try:
        assert server.paperclip_status() == {"available": False, "reason": "loop_api_bad_response"}
    finally:
        auth._caller.reset(token)


def test_company_is_passed_as_a_query_param_only_when_given(reload_server, stub):
    reload_server("1")
    s = stub({"/workbench/paperclip/tasks": (200, TASKS)})
    token = _as(frozenset({"lab-viewers"}))
    try:
        assert server.paperclip_tasks("paperclip-vps", None, 3, "Acme_co-1")["ok"] is True
        assert server.paperclip_tasks("paperclip-vps", None, 3)["ok"] is True
    finally:
        auth._caller.reset(token)
    assert [p for _, p, _ in s.seen] == [
        "/workbench/paperclip/tasks?connector_id=paperclip-vps&limit=3&company=Acme_co-1",
        "/workbench/paperclip/tasks?connector_id=paperclip-vps&limit=3",
    ]
