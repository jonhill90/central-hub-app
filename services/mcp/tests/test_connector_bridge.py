"""W23-S2: hub-mcp's read-only connector tools, registered only with HUB_MCP_CONNECTORS_ENABLED=1. A default server keeps
its 39 tools; with the switch on, connector_list, connector_catalog and connector_read are listed and each goes to a
stub loop-engine (never the network). A write is refused before any connector call, fail-closed."""

import asyncio
import importlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from test_tool_inventory import ORDER

from hub_mcp import auth, connector_bridge, loop_control, server

TOKEN = "stub-loop-token-0123456789abcdef"
CATALOG = {"catalog": {"git_forge": [{"action": "list_prs", "summary": "PRs", "params": ["owner"], "writes": False}],
                       "obsidian": [{"action": "read_note", "summary": "note", "params": ["path"], "writes": False}]},
           "read_only": True}
LISTED = {"connectors": [{"id": "gh", "name": "GitHub", "kind": "git_forge", "access_mode": "read_only", "enabled": True,
                          "status": "ok", "key_hint": "…abcd", "secret_status": "ready",
                          "c1_egress": {"status": "reachable", "reason": "x"}, "read_actions": ["list_prs"]}], "count": 1}
RAN = {"connector_id": "gh", "kind": "git_forge", "action": "list_prs", "status": "ok", "http_status": 200,
       "data": {"items": []}, "truncated": False}


def _names() -> list[str]:
    return [t.name for t in asyncio.run(server.mcp.list_tools())]


@pytest.fixture
def reload_server(monkeypatch):
    def load(value):
        if value is None:
            monkeypatch.delenv(connector_bridge.ENABLED_ENV, raising=False)
        else:
            monkeypatch.setenv(connector_bridge.ENABLED_ENV, value)
        importlib.reload(server)
        return server

    yield load
    monkeypatch.delenv(connector_bridge.ENABLED_ENV, raising=False)
    importlib.reload(server)


class _Stub:
    def __init__(self, answers: dict):
        seen = self.seen = []

        class Handler(BaseHTTPRequestHandler):
            def _answer(self, body=None):
                seen.append((self.command, self.path, self.headers.get("Authorization"), body))
                status, out = answers.get(self.path.split("?")[0], (404, {"error": "not found"}))
                data = json.dumps(out).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):  # noqa: N802
                self._answer()

            def do_POST(self):  # noqa: N802
                self._answer(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))

            def log_message(self, *a):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()


@pytest.fixture
def stub(monkeypatch, tmp_path):
    made = []

    def make(answers):
        s = _Stub(answers)
        token_file = tmp_path / "token"
        token_file.write_text(TOKEN)
        monkeypatch.setenv(loop_control.URL_ENV, s.url)
        monkeypatch.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        made.append(s)
        return s

    yield make
    for s in made:
        s.httpd.shutdown()
        s.httpd.server_close()


def _reader():
    return auth._caller.set(frozenset({"lab-viewers"}))


@pytest.mark.parametrize("value", [None, "", "0", "true", " 1"])
def test_off_by_default_keeps_the_39_tools(reload_server, value):
    reload_server(value)
    assert tuple(_names()) == ORDER and not set(connector_bridge.TOOLS) & set(_names())


def test_on_registers_three_read_only_tools_after_the_39(reload_server):
    reload_server("1")
    assert tuple(_names()) == ORDER + connector_bridge.TOOLS
    docs = {t.name: t.description or "" for t in asyncio.run(server.mcp.list_tools())}
    assert all("Admin only" not in docs[n] for n in connector_bridge.TOOLS)


def test_list_and_catalog_are_one_get_each_with_the_bearer(reload_server, stub):
    reload_server("1")
    s = stub({"/workbench/connector-reads/connectors": (200, LISTED), "/workbench/connector-reads/catalog": (200, CATALOG)})
    t = _reader()
    try:
        assert server.connector_list()["result"]["connectors"][0]["id"] == "gh"
        assert "list_prs" in json.dumps(server.connector_catalog()["result"])
    finally:
        auth._caller.reset(t)
    assert s.seen == [("GET", "/workbench/connector-reads/connectors", f"Bearer {TOKEN}", None),
                      ("GET", "/workbench/connector-reads/catalog", f"Bearer {TOKEN}", None)]


def test_a_read_checks_the_catalog_then_posts_the_read(reload_server, stub):
    reload_server("1")
    s = stub({"/workbench/connector-reads/catalog": (200, CATALOG), "/workbench/connector-reads/gh/read": (200, RAN)})
    t = _reader()
    try:
        got = server.connector_read("gh", "list_prs", {"owner": "x", "limit": 3})
    finally:
        auth._caller.reset(t)
    assert got["ok"] is True and got["result"]["action"] == "list_prs"
    assert s.seen[-1][:3] == ("POST", "/workbench/connector-reads/gh/read", f"Bearer {TOKEN}")
    assert s.seen[-1][3] == {"action": "list_prs", "params": {"owner": "x", "limit": 3}}


def test_writes_true_is_refused_with_no_request(reload_server, stub):
    reload_server("1")
    s = stub({})
    t = _reader()
    try:
        got = server.connector_read("gh", "list_prs", None, True)
    finally:
        auth._caller.reset(t)
    assert got["ok"] is False and got["code"] == "write_action_refused" and s.seen == []


@pytest.mark.parametrize("action", ["comment_issue", "create_pr", "append_note", "no_such_action"])
def test_a_write_or_unknown_action_is_never_posted(reload_server, stub, action):
    reload_server("1")
    s = stub({"/workbench/connector-reads/catalog": (200, CATALOG)})
    t = _reader()
    try:
        got = server.connector_read("gh", action, {})
    finally:
        auth._caller.reset(t)
    assert got["ok"] is False and got["code"] == "write_action_refused"
    assert [r[0] for r in s.seen] == ["GET"]  # the catalog only: no POST


def test_loop_engines_own_write_refusal_is_passed_on(reload_server, stub):
    reload_server("1")
    stub({"/workbench/connector-reads/catalog": (200, CATALOG),
          "/workbench/connector-reads/gh/read": (403, {"error": "connector_read runs read actions only",
                                                       "code": "write_action_refused"})})
    t = _reader()
    try:
        got = server.connector_read("gh", "list_prs")
    finally:
        auth._caller.reset(t)
    assert got["ok"] is False and got["status"] == 403 and got["code"] == "write_action_refused"


@pytest.mark.parametrize("args", [("Bad Id", "list_prs"), ("gh", "List-Prs"), ("gh", "list_prs", {"Bad": 1}),
                                  ("gh", "list_prs", {"a": [1]}), ("gh", "list_prs", {"a": "x" * 3000}),
                                  ("gh", "list_prs", {f"k{i}": 1 for i in range(17)})])
def test_bad_arguments_are_refused_before_any_request(reload_server, stub, args):
    reload_server("1")
    s = stub({"/workbench/connector-reads/catalog": (200, CATALOG)})
    t = _reader()
    try:
        with pytest.raises(ValueError):
            server.connector_read(*args)
    finally:
        auth._caller.reset(t)
    assert not any(r[0] == "POST" for r in s.seen)


def test_not_configured_and_unknown_callers_are_passed_on(reload_server, monkeypatch):
    reload_server("1")
    monkeypatch.delenv(loop_control.URL_ENV, raising=False)
    assert server.connector_list() == {"available": False, "reason": "loop_control_not_configured"}


def test_scrub_hides_secret_named_keys_and_token_shaped_strings_but_keeps_the_masked_hint():
    out = connector_bridge.scrub({"key_hint": "…abcd", "secret_status": "ready", "api_key": "abc", "nested": [
        {"Authorization": "Bearer abcdefghijklmnopqrstuv"}, {"note": "ghp_" + "a" * 30}]})
    text = json.dumps(out)
    assert out["key_hint"] == "…abcd" and out["secret_status"] == "ready" and out["api_key"] == "[redacted]"
    assert "abcdefghijklmnopqrstuv" not in text and "ghp_" not in text


def test_the_answer_is_scrubbed_even_if_loop_engine_leaked(reload_server, stub):
    reload_server("1")
    stub({"/workbench/connector-reads/connectors": (200, {"connectors": [{"id": "gh", "token": "zzz", "x": "ghp_" + "b" * 30}]})})
    t = _reader()
    try:
        text = json.dumps(server.connector_list())
    finally:
        auth._caller.reset(t)
    assert "zzz" not in text and "ghp_" not in text
