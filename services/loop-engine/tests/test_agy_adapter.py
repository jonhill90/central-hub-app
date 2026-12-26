"""Tests for the pure-stdlib Antigravity (agy) CLI/ACP/Conversations adapter and HTTP routes."""

from __future__ import annotations

import json
import subprocess
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

import pytest

from loop_engine import agy_adapter, api


class _StubConversationsServer:
    def __init__(self, payload: dict, status: int = 200):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                if self.path != "/v1/conversations":
                    self.send_response(404)
                    self.end_headers()
                    return
                body = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def test_conversations_offline_returns_not_connected():
    res = agy_adapter.get_conversations(url="http://127.0.0.1:1", timeout=0.2)
    assert res["status"] == "not_connected"
    assert res["measured"] is False
    assert res["conversations"] == []
    assert res["count"] == 0


def test_conversations_rejects_non_loopback_ssrf():
    for bad in ("http://example.com:42424", "https://169.254.169.254", "ftp://127.0.0.1:42424"):
        res = agy_adapter.get_conversations(url=bad)
        assert res["status"] == "invalid_url"
        assert res["measured"] is False


def test_conversations_http_success_and_scrubbing():
    stub = _StubConversationsServer({
        "conversations": [
            {
                "id": "conv-1",
                "title": "Debug user alice@example.com token=secret123",
                "status": "active",
                "updated_at": "2026-12-26T00:00:00Z",
            }
        ]
    })
    try:
        res = agy_adapter.get_conversations(url=stub.url)
        assert res["status"] == "connected"
        assert res["measured"] is True
        assert res["count"] == 1
        title = res["conversations"][0]["title"]
        assert "alice@example.com" not in title
        assert "secret123" not in title
        assert "[EMAIL_REDACTED]" in title
        assert "[REDACTED]" in title
    finally:
        stub.close()


def test_usage_not_installed(monkeypatch):
    monkeypatch.setattr(agy_adapter.shutil, "which", lambda _name: None)
    res = agy_adapter.get_usage()
    assert res["status"] == "not_installed"
    assert res["measured"] is False
    assert res["summary"] is None


def test_usage_parses_and_scrubs_email_and_secrets(monkeypatch):
    monkeypatch.setattr(agy_adapter.shutil, "which", lambda _name: "/usr/bin/agy")
    fake_proc = subprocess.CompletedProcess(
        args=["/usr/bin/agy", "usage"],
        returncode=0,
        stdout="Account: dev@example.com\nAuthorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc\nQuota: 80% remaining\n",
        stderr="",
    )
    with patch.object(agy_adapter.subprocess, "run", return_value=fake_proc) as mock_run:
        res = agy_adapter.get_usage()
        mock_run.assert_called_once()
        assert mock_run.call_args.kwargs["shell"] is False

    assert res["status"] == "ok"
    assert res["measured"] is True
    assert "dev@example.com" not in res["summary"]
    assert "eyJhbGciOiJIUzI1NiJ9" not in res["summary"]
    assert "[EMAIL_REDACTED]" in res["summary"]
    assert "[REDACTED]" in res["summary"]
    assert "80% remaining" in res["summary"]


def test_build_agy_command_allowlist_and_injection_rejection():
    cmd = agy_adapter.build_agy_command(
        acp=True,
        model="gemini-2.5-flash",
        cwd="/workspace/repo",
        prompt="Summarize status",
    )
    assert cmd == [
        "agy",
        "--acp",
        "--model",
        "gemini-2.5-flash",
        "--cwd",
        "/workspace/repo",
        "--prompt",
        "Summarize status",
    ]

    with pytest.raises(ValueError, match="disallowed agy flag"):
        agy_adapter.build_agy_command(extra_flags={"--unsafe-exec": "true"})

    with pytest.raises(ValueError, match="invalid --model"):
        agy_adapter.build_agy_command(model="--inject")

    with pytest.raises(ValueError, match="invalid --cwd"):
        agy_adapter.build_agy_command(cwd="/tmp/a;rm -rf /")

    with pytest.raises(ValueError, match="invalid --cwd"):
        agy_adapter.build_agy_command(cwd="/tmp/../etc")

    with pytest.raises(ValueError, match="invalid --prompt"):
        agy_adapter.build_agy_command(prompt="-h")


def test_http_routes_status_and_conversations(monkeypatch):
    stub = _StubConversationsServer({
        "conversations": [{"id": "c-1", "title": "Loop check", "status": "idle"}]
    })
    monkeypatch.setenv(agy_adapter.CONVERSATIONS_URL_ENV, stub.url)
    monkeypatch.setattr(agy_adapter.shutil, "which", lambda _name: None)

    handler = api.make_handler(lambda: None, token=None, quiet=True)  # type: ignore[arg-type,return-value]
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/harnesses/agy/status") as resp:
            assert resp.status == 200
            data = json.loads(resp.read().decode("utf-8"))
            assert data["harness"] == "antigravity"
            assert data["status"] == "connected"
            assert data["conversations_api"]["count"] == 1
            assert data["usage"]["status"] == "not_installed"

        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/harnesses/agy/conversations") as resp:
            assert resp.status == 200
            data = json.loads(resp.read().decode("utf-8"))
            assert data["status"] == "connected"
            assert data["count"] == 1
            assert data["conversations"][0]["id"] == "c-1"
    finally:
        httpd.shutdown()
        httpd.server_close()
        stub.close()
