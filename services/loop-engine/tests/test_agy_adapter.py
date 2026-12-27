"""Tests for the pure-stdlib Antigravity (agy) CLI/ACP/Conversations adapter and HTTP routes."""

from __future__ import annotations

import http.client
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
    )
    assert cmd == [
        "agy",
        "acp",
        "--model",
        "gemini-2.5-flash",
    ]
    assert "--acp" not in cmd
    assert "--cwd" not in cmd

    argv, stdin_text, validated_cwd = agy_adapter.build_agy_invocation(
        prompt="Summarize status",
        model="gemini-2.5-flash",
        cwd="/workspace/repo",
        stream_json=True,
    )
    assert argv == [
        "agy",
        "--output-format",
        "stream-json",
        "--model",
        "gemini-2.5-flash",
        "--print=Summarize status",
    ]
    assert stdin_text is None
    assert validated_cwd == "/workspace/repo"

    acp_argv, acp_stdin, acp_cwd = agy_adapter.build_agy_invocation(
        prompt="Summarize status",
        model="gemini-2.5-flash",
        cwd="/workspace/repo",
        acp=True,
    )
    assert acp_argv == ["agy", "acp", "--model", "gemini-2.5-flash"]
    assert acp_stdin == "Summarize status"
    assert acp_cwd == "/workspace/repo"

    with pytest.raises(ValueError, match="disallowed agy flag"):
        agy_adapter.build_agy_command(extra_flags={"--unsafe-exec": "true"})

    with pytest.raises(ValueError, match="--acp"):
        agy_adapter.build_agy_command(extra_flags={"--acp": "true"})

    with pytest.raises(ValueError, match="--cwd"):
        agy_adapter.build_agy_command(cwd="/workspace/repo")

    with pytest.raises(ValueError, match="invalid --model"):
        agy_adapter.build_agy_command(model="--inject")

    with pytest.raises(ValueError, match="invalid cwd"):
        agy_adapter.validate_cwd("/tmp/a;rm -rf /")

    with pytest.raises(ValueError, match="invalid cwd"):
        agy_adapter.validate_cwd("/tmp/../etc")

    with pytest.raises(ValueError, match="invalid --prompt"):
        agy_adapter.build_agy_command(prompt="-h")


def test_extract_stream_json_text_and_harness_worker_antigravity():
    from loop_engine import harness_worker

    ndjson = '\n'.join([
        json.dumps({"type": "status", "message": "thinking"}),
        json.dumps({"type": "delta", "text": "Hello "}),
        json.dumps({"type": "delta", "text": "world"}),
        json.dumps({"type": "done", "result": "Final answer"}),
    ])
    assert agy_adapter.extract_stream_json_text(ndjson) == "Final answer"
    assert agy_adapter.extract_stream_json_text("plain stdout text") == "plain stdout text"

    live_ndjson = '\n'.join([
        json.dumps({"event": "step_update", "step_update": {"step_type": "agent_response", "text_delta": "W40_LIVE_OK"}}),
        json.dumps({"event": "result", "result": {"status": "SUCCESS", "response": "W40_LIVE_OK\n"}}),
    ])
    assert agy_adapter.extract_stream_json_text(live_ndjson) == "W40_LIVE_OK"

    argv, stdin_text = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE,
        "antigravity",
        "Check status",
        model_hint="gemini-2.5-flash",
    )
    assert argv == [
        "agy",
        "--output-format",
        "stream-json",
        "--model",
        "gemini-2.5-flash",
        "--print=Check status",
    ]
    assert stdin_text is None


def test_verifier_regressions_url_userinfo_redirect_and_bad_status():
    res = agy_adapter.get_conversations(url="http://user:pass@127.0.0.1:42424")
    assert res["status"] == "invalid_url"
    assert res["measured"] is False
    assert "pass" not in str(res)

    class _RedirectHandler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            self.send_response(302)
            self.send_header("Location", "http://example.com/steal")
            self.end_headers()

        def log_message(self, *args):
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), _RedirectHandler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        r = agy_adapter.get_conversations(url=f"http://127.0.0.1:{port}", timeout=0.5)
        assert r["status"] == "not_connected"
        assert r["measured"] is False
    finally:
        httpd.shutdown()
        httpd.server_close()

    with patch.object(agy_adapter, "_fetch_json", side_effect=http.client.BadStatusLine("garbage")):
        r = agy_adapter.get_conversations(url="http://127.0.0.1:42424")
        assert r["status"] == "not_connected"
        assert r["measured"] is False


def test_verifier_regressions_json_scrubbing_and_conversation_fields():
    raw = '{"access_token": "tok_abc123", "refresh_token": "ref_xyz789", "api_key": "key_999"}'
    scrubbed = agy_adapter.scrub_text(raw)
    assert "tok_abc123" not in scrubbed
    assert "ref_xyz789" not in scrubbed
    assert "key_999" not in scrubbed

    stub = _StubConversationsServer({
        "conversations": [
            {
                "id": "conv-alice@example.com",
                "title": "Hello",
                "status": "token=supersecret",
                "updated_at": "bob@example.com",
            }
        ]
    })
    try:
        res = agy_adapter.get_conversations(url=stub.url)
        item = res["conversations"][0]
        assert "alice@example.com" not in item["id"]
        assert "supersecret" not in item["status"]
        assert "bob@example.com" not in (item["updated_at"] or "")
    finally:
        stub.close()


def test_verifier_regressions_extra_flags_validation():
    with pytest.raises(ValueError, match="duplicate agy flag"):
        agy_adapter.build_agy_command(model="gemini-2.5-flash", extra_flags={"--model": "other"})

    with pytest.raises(ValueError, match="boolean flag --no-server does not accept a value"):
        agy_adapter.build_agy_command(extra_flags={"--no-server": "true"})

    with pytest.raises(ValueError, match="--cwd"):
        agy_adapter.build_agy_command(extra_flags={"--cwd": "/tmp/../etc"})


def test_build_agy_command_rejects_sandbox_with_skip_permissions_rb0317():
    with pytest.raises(ValueError, match="RB-0317"):
        agy_adapter.build_agy_command(
            extra_flags={"--sandbox": "true", "--dangerously-skip-permissions": "true"}
        )
    with pytest.raises(ValueError, match="RB-0317"):
        agy_adapter.validate_no_sandbox_skip_permissions(
            ["--sandbox", "--dangerously-skip-permissions"]
        )
    # Single flag alone does not trigger the combo guard
    agy_adapter.validate_no_sandbox_skip_permissions(["--sandbox"])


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
