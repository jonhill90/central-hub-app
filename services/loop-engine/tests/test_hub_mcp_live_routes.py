"""Unmocked token-scoped E2E test for W44 hub-mcp control-plane routes (W49A-S1a)."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import pytest

from loop_engine.api import make_server
from loop_engine.checkpoint import CheckpointStore
from loop_engine.harness_dispatch import MULTI_HARNESS_ORDER
from loop_engine.trigger_bus import TriggerBus
from loop_engine.workbench import SqliteWorkbenchStore

ADMIN_TOKEN = "admin-token-for-w49a-e2e-0123456789abcdef"
MCP_TOKEN = "mcp-token-for-w49a-e2e-fedcba9876543210"
MCP_ACTOR = "mcp:test-agent"


def _req(
    base_url: str,
    method: str,
    path: str,
    *,
    token: str | None = MCP_TOKEN,
    actor: str | None = MCP_ACTOR,
    body: dict[str, Any] | None = None,
) -> tuple[int, dict[str, Any]]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers: dict[str, str] = {"Accept": "application/json"}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    if actor is not None:
        headers["X-Central-Hub-Actor"] = actor
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{base_url}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8")
        return exc.code, json.loads(raw) if raw else {}


@pytest.fixture()
def live_mcp_server(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("LOOP_ENGINE_DATA_DIR", str(tmp_path))
    ckpt_db = tmp_path / "ckpt.sqlite"
    wb_db = tmp_path / "wb.sqlite"

    # Seed one running box in workbench store via a minimal get_box subclass
    class _TestWorkbenchStore(SqliteWorkbenchStore):
        def get_box(self, box_id: str) -> dict[str, Any] | None:
            if box_id == "sandbox-1":
                return {"box_id": "sandbox-1", "state": "running"}
            return None

    def _stub_box_runner(
        box_id: str,
        argv: list[str],
        timeout_seconds: float,
        max_output_bytes: int,
        cwd: str | None,
    ) -> dict[str, Any]:
        return {
            "exit_code": 0,
            "stdout": f"stub:{box_id}:{' '.join(argv)}\n",
            "stderr": "",
            "timed_out": False,
        }

    # Initialize schemas once
    CheckpointStore(ckpt_db).close()
    _TestWorkbenchStore(wb_db).close()

    server = make_server(
        lambda: CheckpointStore(ckpt_db),
        host="127.0.0.1",
        port=0,
        token=ADMIN_TOKEN,
        mcp_token=MCP_TOKEN,
        quiet=True,
        workbench_factory=lambda: _TestWorkbenchStore(wb_db),
        trigger_bus=TriggerBus(tmp_path / "triggers.sqlite"),
        box_exec_runner=_stub_box_runner,
    )
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}", tmp_path
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_w44_hub_mcp_routes_allowed_with_mcp_token(live_mcp_server: tuple[str, Path]) -> None:
    base_url, _ = live_mcp_server

    # 1. tech-tree (read, no actor needed)
    code, body = _req(base_url, "GET", "/api/v1/tech-tree", actor=None)
    assert code == 200, (code, body)

    # 2. events emit + recent
    code, body = _req(
        base_url,
        "POST",
        "/api/v1/events/emit",
        body={"event_type": "agent.heartbeat", "payload": {"ok": True}},
    )
    assert code in (200, 201), (code, body)
    code, body = _req(base_url, "GET", "/api/v1/events/recent?limit=10", actor=None)
    assert code == 200, (code, body)

    # 3. preferences GET/POST
    code, body = _req(base_url, "GET", "/api/v1/preferences", actor=None)
    assert code == 200, (code, body)

    # 4. decisions/cards GET
    code, body = _req(base_url, "GET", "/api/v1/decisions/cards", actor=None)
    assert code == 200, (code, body)

    # 5. harnesses/status includes all 5 harnesses including claude-code and codex
    code, body = _req(base_url, "GET", "/api/v1/harnesses/status", actor=None)
    assert code == 200, (code, body)
    ids = {h["id"] for h in body["harnesses"]}
    assert {"antigravity", "hermes", "openclaw", "claude-code", "codex"}.issubset(ids)
    assert set(MULTI_HARNESS_ORDER) == {"antigravity", "hermes", "openclaw", "claude-code", "codex"}

    # 6. capability-gaps GET
    code, body = _req(base_url, "GET", "/api/v1/capability-gaps", actor=None)
    assert code == 200, (code, body)

    # 7. telemetry/spans POST + GET
    code, body = _req(
        base_url,
        "POST",
        "/api/v1/telemetry/spans",
        body={
            "wave_id": "w49a",
            "run_id": "wave-49a",
            "slice_id": "s1a",
            "stage": "build",
            "duration_ms": 120,
            "status": "completed",
        },
    )
    assert code in (200, 201), (code, body)
    code, body = _req(base_url, "GET", "/api/v1/telemetry/spans?wave_id=w49a", actor=None)
    assert code == 200, (code, body)

    # 8. runs/wave-49a/replay GET
    code, body = _req(base_url, "GET", "/api/v1/runs/wave-49a/replay", actor=None)
    assert code == 200, (code, body)

    # 9. boxes/sandbox-1/exec POST with sandboxed stub runner
    code, body = _req(
        base_url,
        "POST",
        "/api/v1/boxes/sandbox-1/exec",
        body={"argv": ["echo", "hello"]},
    )
    assert code == 200, (code, body)
    assert body["stdout"].strip() == "stub:sandbox-1:echo hello"
    assert body["exit_code"] == 0

    # 10. boxes/unknown/exec fails closed (403)
    code, body = _req(
        base_url,
        "POST",
        "/api/v1/boxes/unknown-box/exec",
        body={"argv": ["echo", "hello"]},
    )
    assert code == 403, (code, body)

    # 11. mutating route without verified mcp:* actor is rejected (403 verified_actor_required)
    code, body = _req(
        base_url,
        "POST",
        "/api/v1/events/emit",
        actor=None,
        body={"event_type": "agent.heartbeat", "payload": {}},
    )
    assert code == 403, (code, body)
    assert body.get("code") == "verified_actor_required"


def test_box_exec_fails_closed_without_runner(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOOP_ENGINE_DATA_DIR", str(tmp_path))
    ckpt_db = tmp_path / "ckpt.sqlite"
    wb_db = tmp_path / "wb.sqlite"

    class _TestWorkbenchStore(SqliteWorkbenchStore):
        def get_box(self, box_id: str) -> dict[str, Any] | None:
            return {"box_id": box_id, "state": "running"} if box_id == "sandbox-1" else None

    CheckpointStore(ckpt_db).close()
    _TestWorkbenchStore(wb_db).close()

    server = make_server(
        lambda: CheckpointStore(ckpt_db),
        host="127.0.0.1",
        port=0,
        token=ADMIN_TOKEN,
        mcp_token=MCP_TOKEN,
        quiet=True,
        workbench_factory=lambda: _TestWorkbenchStore(wb_db),
    )
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        code, body = _req(
            f"http://127.0.0.1:{port}",
            "POST",
            "/api/v1/boxes/sandbox-1/exec",
            body={"argv": ["echo", "nope"]},
        )
        assert code == 403, (code, body)
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_box_exec_controller_adapter_uses_command_payload(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOOP_ENGINE_DATA_DIR", str(tmp_path))
    ckpt_db = tmp_path / "ckpt.sqlite"
    wb_db = tmp_path / "wb.sqlite"
    captured: list[dict[str, Any]] = []
    real_box_id = "bx-0123456789abcdef"

    class _FakeBoxController:
        tokens = None

        def exec(self, store: Any, box_id: str, body: Any, *, actor: str | None = None) -> dict[str, Any]:
            assert isinstance(body, dict)
            assert set(body) == {"command"}
            assert isinstance(body["command"], str)
            captured.append({"box_id": box_id, "body": body, "actor": actor})
            return {
                "exit_code": 0,
                "events": [
                    {"kind": "lifecycle", "line": "starting"},
                    {"kind": "stdout", "line": "line1"},
                    {"kind": "stdout", "line": "line2"},
                    {"kind": "stderr", "line": "warn1"},
                ],
                "timed_out": False,
            }

    CheckpointStore(ckpt_db).close()
    wb = SqliteWorkbenchStore(wb_db)
    wb._db.execute(
        """
        INSERT INTO box_executions (
            box_id, agent_id, run_id, target, k8s_namespace, k8s_job_name, pod_name,
            status, exit_code, command_summary, created_by, dry_run, log_lines_read,
            started_at, finished_at, created_at, updated_at
        ) VALUES (?, 'a1', NULL, 'c1', 'hub', 'job-1', 'pod-1',
                  'running', NULL, 'sh', 'owner', 0, 0,
                  '2026-12-27T00:00:00Z', NULL, '2026-12-27T00:00:00Z', '2026-12-27T00:00:00Z')
        """,
        (real_box_id,),
    )
    wb._db.commit()
    wb.close()

    server = make_server(
        lambda: CheckpointStore(ckpt_db),
        host="127.0.0.1",
        port=0,
        token=ADMIN_TOKEN,
        mcp_token=MCP_TOKEN,
        quiet=True,
        workbench_factory=lambda: SqliteWorkbenchStore(wb_db),
        box_controller=_FakeBoxController(),  # type: ignore[arg-type]
    )
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        code, body = _req(
            f"http://127.0.0.1:{port}",
            "POST",
            f"/api/v1/boxes/{real_box_id}/exec",
            body={"argv": ["echo", "hello world"]},
        )
        assert code == 200, (code, body)
        assert body["stdout"] == "line1\nline2"
        assert body["stderr"] == "warn1"
        assert captured == [
            {"box_id": real_box_id, "body": {"command": "echo 'hello world'"}, "actor": MCP_ACTOR}
        ]
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
