"""Tests for pure-stdlib W44-S1c telemetry emitter CLI scripts."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HARNESS_EMIT = ROOT / "scripts" / "harness-telemetry-emit.py"
WAVE_SPAN_EMIT = ROOT / "scripts" / "emit-wave-span.py"


def test_harness_telemetry_emit_dry_run_scrubs_secrets(tmp_path: Path) -> None:
    secret = "sk-emitsecretvalue1234567890"
    transcript = tmp_path / "transcript.jsonl"
    transcript.write_text(
        json.dumps(
            {
                "type": "tool_call",
                "tool_name": "http",
                "summary": f"called endpoint with Bearer {secret} for bob@example.test",
                "metadata": {"api_key": secret},
            }
        )
        + "\n",
        encoding="utf-8",
    )
    proc = subprocess.run(
        [
            sys.executable,
            str(HARNESS_EMIT),
            "--harness",
            "hermes",
            "--session-id",
            "sess-dry",
            "--transcript",
            str(transcript),
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    event = json.loads(proc.stdout.strip())
    assert event["harness"] == "hermes"
    assert event["session_id"] == "sess-dry"
    assert secret not in event["summary"]
    assert "bob@example.test" not in event["summary"]
    assert secret not in event["metadata"]["api_key"]


def test_harness_telemetry_emit_summary_dry_run() -> None:
    proc = subprocess.run(
        [
            sys.executable,
            str(HARNESS_EMIT),
            "--harness",
            "openclaw",
            "--summary",
            "Stop hook fired cleanly",
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    event = json.loads(proc.stdout.strip())
    assert event["harness"] == "openclaw"
    assert event["event_type"] == "stop"
    assert event["summary"] == "Stop hook fired cleanly"


def test_emit_wave_span_dry_run_and_validation() -> None:
    proc = subprocess.run(
        [
            sys.executable,
            str(WAVE_SPAN_EMIT),
            "--wave-id",
            "w44",
            "--stage",
            "parallel-build",
            "--started-at",
            "2026-12-27T03:00:00Z",
            "--ended-at",
            "2026-12-27T03:05:00Z",
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    payload = json.loads(proc.stdout.strip())
    assert payload["wave_id"] == "w44"
    assert payload["stage"] == "parallel-build"
    assert payload["duration_ms"] == 300_000
    assert payload["status"] == "completed"

    bad = subprocess.run(
        [
            sys.executable,
            str(WAVE_SPAN_EMIT),
            "--wave-id",
            "w44",
            "--stage",
            "parallel-build",
            "--started-at",
            "2026-12-27T03:05:00Z",
            "--ended-at",
            "2026-12-27T03:00:00Z",
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad.returncode == 2


def test_emit_wave_span_token_resolution_and_actor_header(tmp_path: Path) -> None:
    import importlib.util
    import os

    spec = importlib.util.spec_from_file_location("emit_wave_span", WAVE_SPAN_EMIT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    cli_file = tmp_path / "cli.tok"
    cli_file.write_text("cli-token-123456\n", encoding="utf-8")
    os.chmod(cli_file, 0o600)

    env_file = tmp_path / "env.tok"
    env_file.write_text("env-file-token-123456\n", encoding="utf-8")
    os.chmod(env_file, 0o600)

    assert (
        mod.resolve_token(
            str(cli_file),
            {
                "LOOP_ENGINE_API_TOKEN_FILE": str(env_file),
                "LOOP_ENGINE_API_TOKEN": "loop-env-123456",
                "HUB_MCP_LOOP_TOKEN": "mcp-env-123456",
            },
        )
        == "cli-token-123456"
    )
    assert (
        mod.resolve_token(
            None,
            {
                "LOOP_ENGINE_API_TOKEN_FILE": str(env_file),
                "LOOP_ENGINE_API_TOKEN": "loop-env-123456",
                "HUB_MCP_LOOP_TOKEN": "mcp-env-123456",
            },
        )
        == "env-file-token-123456"
    )
    assert (
        mod.resolve_token(
            None,
            {
                "LOOP_ENGINE_API_TOKEN": "loop-env-123456",
                "HUB_MCP_LOOP_TOKEN": "mcp-env-123456",
            },
        )
        == "loop-env-123456"
    )
    assert mod.resolve_token(None, {"HUB_MCP_LOOP_TOKEN": "mcp-env-123456"}) == "mcp-env-123456"
    assert mod.resolve_token(None, {}) is None

    # Verify HTTP POST sends Bearer token + X-Central-Hub-Actor header
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    seen: dict[str, str] = {}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            seen["path"] = self.path
            seen["auth"] = self.headers.get("Authorization", "")
            seen["actor"] = self.headers.get("X-Central-Hub-Actor", "")
            length = int(self.headers.get("Content-Length", "0"))
            self.rfile.read(length)
            self.send_response(201)
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

    server = HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        status = mod.post_span(
            f"http://127.0.0.1:{port}",
            {"wave_id": "w49a", "stage": "brief", "status": "completed"},
            token="mcp-env-123456",
            actor="mcp:wave-span-emitter",
        )
        assert status == 201
        assert seen["path"] == "/api/v1/telemetry/spans"
        assert seen["auth"] == "Bearer mcp-env-123456"
        assert seen["actor"] == "mcp:wave-span-emitter"
    finally:
        server.shutdown()
        server.server_close()
