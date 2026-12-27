"""Tests for W58 passive real-PR ROTI collector and OpenAPI->OPA Pack Forge."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPTS_DIR = REPO_ROOT / "scripts"
LOOP_SRC = REPO_ROOT / "services" / "loop-engine" / "src"
if str(LOOP_SRC) not in sys.path:
    sys.path.insert(0, str(LOOP_SRC))

from loop_engine.pack_admission import evaluate_pack_admission  # noqa: E402


def test_record_pr_roti_offline_noop() -> None:
    env = {k: v for k, v in os.environ.items() if k not in {"HUB_API_URL", "HUB_API_TOKEN"}}
    proc = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS_DIR / "record_pr_roti.py"),
            "--repo",
            "jonhill90/central-hub-app",
            "--pr-number",
            "209",
            "--ci-duration-seconds",
            "42.5",
            "--tests-passed",
            "12",
            "--tests-failed",
            "0",
        ],
        env=env,
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    data = json.loads(proc.stdout)
    assert data["mode"] == "offline_noop"
    assert data["pr_id"] == "jonhill90/central-hub-app#209"
    assert data["roti_payload"]["wall_seconds"] == 42.5
    assert data["tests_passed"] == 12
    assert data["tests_failed"] == 0


def test_record_pr_roti_posts_to_live_server() -> None:
    received: dict[str, dict[str, Any]] = {}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            received[self.path] = body
            resp = json.dumps({"ok": True, "path": self.path}).encode("utf-8")
            self.send_response(201)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        proc = subprocess.run(
            [
                sys.executable,
                str(SCRIPTS_DIR / "record_pr_roti.py"),
                "--hub-url",
                f"http://127.0.0.1:{port}",
                "--repo",
                "jonhill90/central-hub-app",
                "--pr-number",
                "210",
                "--ci-duration-seconds",
                "19.0",
                "--pass-at-1",
                "true",
                "--input-tokens",
                "1000",
                "--output-tokens",
                "500",
            ],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
    finally:
        server.shutdown()
        server.server_close()

    assert proc.returncode == 0, proc.stderr
    out = json.loads(proc.stdout)
    assert out["mode"] == "live_post"
    assert out["roti_post"]["ok"] is True
    assert out["receipt_post"]["ok"] is True
    assert "/api/v1/telemetry/roti" in received
    assert "/api/v1/receipts/run" in received
    assert received["/api/v1/telemetry/roti"]["pr_id"] == "jonhill90/central-hub-app#210"
    assert received["/api/v1/receipts/run"]["tokens_used"] == 1500


def test_pack_scaffold_from_openapi_passes_admission(tmp_path: Path) -> None:
    openapi_spec = {
        "openapi": "3.0.3",
        "info": {"title": "Sample Status API", "version": "1.2.3", "description": "Read-only status service."},
        "paths": {
            "/v1/status": {
                "get": {"operationId": "getStatus", "summary": "Read service status"},
                "delete": {"operationId": "deleteStatus", "summary": "Should be skipped"},
            },
            "/v1/items": {
                "get": {"operationId": "listItems", "summary": "List items"},
                "post": {"operationId": "createItem", "summary": "Should be skipped"},
            },
        },
    }
    spec_file = tmp_path / "openapi.json"
    spec_file.write_text(json.dumps(openapi_spec), encoding="utf-8")
    out_dir = tmp_path / "packs"

    proc = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS_DIR / "pack_scaffold.py"),
            "--from-openapi",
            str(spec_file),
            "--id",
            "sample-status",
            "--license",
            "MIT",
            "--out-dir",
            str(out_dir),
        ],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr

    pack_dir = out_dir / "sample-status"
    manifest = json.loads((pack_dir / "pack.json").read_text(encoding="utf-8"))
    action_ids = [a["id"] for a in manifest["connector"]["actions"]]
    assert action_ids == ["listitems", "getstatus"]
    assert all(a["method"] in {"GET", "HEAD"} for a in manifest["connector"]["actions"])

    skill_lines = (pack_dir / "SKILL.md").read_text(encoding="utf-8").splitlines()
    assert len(skill_lines) <= 80

    rego = (pack_dir / "admission.rego").read_text(encoding="utf-8")
    assert "package central_hub.packs.sample_status" in rego
    assert "default allow := false" in rego
    assert '"getstatus"' in rego
    assert '"listitems"' in rego
    assert "deletestatus" not in rego
    assert "createitem" not in rego

    admission = evaluate_pack_admission(pack_dir)
    assert admission["status"] == "admitted", admission["violations"]
