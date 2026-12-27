"""Tests for hub-mcp pack_list and pack_inspect tools gated by HUB_MCP_CONNECTORS_ENABLED=1."""

from __future__ import annotations

import asyncio
import importlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from test_tool_inventory import ORDER

from hub_mcp import auth, connector_bridge, loop_control, server

TOKEN = "stub-loop-token-0123456789abcdef"
PACK = {
    "schema_version": "1",
    "id": "demo-pack",
    "name": "Demo Pack",
    "version": "1.0.0",
    "license": "MIT",
    "description": "Demo integration pack.",
    "connector": {"mode": "connect-existing", "read_only": True, "probe": {}, "auth": {}, "actions": []},
    "widgets": [{"id": "w1", "primitive": "stat-strip", "title": "Health"}],
}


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
            def do_GET(self):  # noqa: N802
                seen.append((self.command, self.path, self.headers.get("Authorization")))
                status, out = answers.get(self.path.split("?")[0], (404, {"error": "not found"}))
                data = json.dumps(out).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length") or "0")
                if length:
                    self.rfile.read(length)
                seen.append((self.command, self.path, self.headers.get("Authorization")))
                status, out = answers.get(self.path.split("?")[0], (404, {"error": "not found"}))
                data = json.dumps(out).encode()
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


def test_pack_tools_absent_when_connectors_disabled(reload_server):
    reload_server(None)
    names = _names()
    assert tuple(names) == ORDER
    assert "pack_list" not in names
    assert "pack_inspect" not in names
    assert "pack_action" not in names


def test_pack_tools_registered_and_read_only_when_enabled(reload_server, stub):
    reload_server("1")
    names = _names()
    assert "pack_list" in names
    assert "pack_inspect" in names
    assert "pack_action" in names

    s = stub({
        "/api/v1/packs": (200, {"packs": [PACK], "count": 1}),
        "/api/v1/packs/demo-pack": (200, {"pack": PACK}),
        "/api/v1/packs/obsidian-notebook/actions/notebook_stats": (
            200,
            {"receipt_id": "pact-1234", "status": "ok", "ok": True, "data": {"notes": 5}},
        ),
    })
    tok = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        listed = server.pack_list()
        assert listed["ok"] is True
        assert listed["result"]["count"] == 1

        inspected = server.pack_inspect("demo-pack")
        assert inspected["ok"] is True
        assert inspected["result"]["pack"]["id"] == "demo-pack"

        acted = server.pack_action("obsidian-notebook", "notebook_stats", {})
        assert acted["ok"] is True
        assert acted["result"]["receipt_id"] == "pact-1234"

        with pytest.raises(ValueError, match="pack_id must be a lowercase slug"):
            server.pack_inspect("../etc")
        with pytest.raises(ValueError, match="action must be lowercase snake_case"):
            server.pack_action("obsidian-notebook", "bad-action!")
    finally:
        auth._caller.reset(tok)

    assert [p for _, p, _ in s.seen] == [
        "/api/v1/packs",
        "/api/v1/packs/demo-pack",
        "/api/v1/packs/obsidian-notebook/actions/notebook_stats",
    ]
