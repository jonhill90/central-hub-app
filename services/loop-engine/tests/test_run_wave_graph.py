"""Tests for scripts/run-wave-graph.py against an in-process HTTP server."""

from __future__ import annotations

import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
RUNNER = ROOT / "scripts" / "run-wave-graph.py"


def test_run_wave_graph_dry_run() -> None:
    proc = subprocess.run(
        [sys.executable, str(RUNNER), "--wave-id", "w49a-dry", "--dry-run"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    summary = json.loads(proc.stdout.strip())
    assert summary["run_id"] == "wave-w49a-dry"
    assert summary["dry_run"] is True
    assert "intake" in summary["nodes_executed"]
    assert "wave_delivered" in summary["nodes_executed"]
    assert summary["spans_emitted"] == 0
    assert summary["replay_verified"] is False


def test_run_wave_graph_live_against_http_server() -> None:
    recorded_spans: list[dict[str, object]] = []
    seen_replay_paths: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            if self.path == "/api/v1/telemetry/spans":
                recorded_spans.append(body)
                self.send_response(201)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"ok": true}')
                return
            self.send_response(404)
            self.end_headers()

        def do_GET(self) -> None:
            if self.path.startswith("/api/v1/runs/") and self.path.endswith("/replay"):
                seen_replay_paths.append(self.path)
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(
                    json.dumps(
                        {
                            "run_id": "wave-w49a-live",
                            "steps": [{"node": s.get("stage")} for s in recorded_spans],
                        }
                    ).encode("utf-8")
                )
                return
            self.send_response(404)
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

    server = HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        proc = subprocess.run(
            [
                sys.executable,
                str(RUNNER),
                "--wave-id",
                "w49a-live",
                "--hub-url",
                f"http://127.0.0.1:{port}",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, proc.stderr
        summary = json.loads(proc.stdout.strip())
        assert summary["run_id"] == "wave-w49a-live"
        assert summary["spans_emitted"] == len(summary["nodes_executed"])
        assert summary["spans_emitted"] >= 7
        assert summary["replay_verified"] is True
        assert seen_replay_paths == ["/api/v1/runs/wave-w49a-live/replay"]
        assert all(s.get("wave_id") == "w49a-live" for s in recorded_spans)
        assert all(s.get("run_id") == "wave-w49a-live" for s in recorded_spans)
        assert all(s.get("duration_ms") is not None for s in recorded_spans)
    finally:
        server.shutdown()
        server.server_close()
