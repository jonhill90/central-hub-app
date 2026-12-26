"""Tests for W38-S1: live 19-pack probes, pack telemetry ingest, expanded harnesses, and remote agy routing."""

from __future__ import annotations

import http.client
import json
import subprocess
import threading
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

import pytest

from loop_engine import api, harness_dispatch, harness_worker, pack_probes, pack_telemetry, packs
from loop_engine.checkpoint import CheckpointStore
from loop_engine.workbench import SqliteWorkbenchStore

ADMIN_TOKEN = "admin-token-0123456789abcdef"
WORKER_TOKEN = "worker-token-0123456789abcdef"


def _http(port: int, method: str, path: str, body: dict | None = None, token: str | None = None) -> tuple[int, dict | None]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    headers: dict[str, str] = {"Accept": "application/json"}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    conn.request(method, path, body=data, headers=headers)
    resp = conn.getresponse()
    raw = resp.read()
    conn.close()
    parsed = json.loads(raw.decode("utf-8")) if raw else None
    return resp.status, parsed


def _write_pack(root: Path, pack_id: str) -> None:
    pack_dir = root / pack_id
    pack_dir.mkdir(parents=True, exist_ok=True)
    manifest = {
        "schema_version": "1",
        "id": pack_id,
        "name": f"{pack_id.title()} Pack",
        "version": "1.0.0",
        "license": "MIT",
        "description": f"Test pack for {pack_id}.",
        "connector": {
            "mode": "connect-existing",
            "probe": {"method": "GET", "path": "/health"},
            "auth": {"type": "none"},
            "actions": [{"id": "status", "summary": "Read status", "read_only": True}],
        },
        "widgets": [{"id": "w1", "primitive": "stat-strip", "title": "Stats"}],
    }
    (pack_dir / "pack.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")


def test_pack_probes_covers_all_19_packs_and_never_fabricates_live(monkeypatch) -> None:
    monkeypatch.setattr(pack_probes.shutil, "which", lambda _name: None)
    for var in ("OPENCLAW_URL", "PAPERCLIP_URL", "QDRANT_URL", "PROXMOX_API_URL", "LOCAL_GPU_URL", "OPENBAO_ADDR", "KEYCLOAK_URL", "OBSIDIAN_NOTEBOOK_DIR"):
        monkeypatch.delenv(var, raising=False)

    snapshot = pack_probes.run_all_probes(timeout=0.5)
    assert snapshot["count"] == 19
    ids = [p["pack_id"] for p in snapshot["packs"]]
    assert ids == list(pack_probes.PACK_IDS)
    assert len(set(ids)) == 19
    for entry in snapshot["packs"]:
        assert entry["status"] in ("offline", "unconfigured")
        assert isinstance(entry["latency_ms"], int)
        assert isinstance(entry["summary"], str)
        assert isinstance(entry["metrics"], list)
        assert isinstance(entry["items"], list)
    assert snapshot["summary"]["live"] == 0


def test_pack_probes_scrubs_secrets_from_cli_output(monkeypatch) -> None:
    monkeypatch.setattr(pack_probes.shutil, "which", lambda name: "/usr/bin/claude" if name == "claude" else None)
    fake = subprocess.CompletedProcess(
        args=["/usr/bin/claude", "--version"],
        returncode=0,
        stdout="claude 2.0 token=sk-supersecretvalue123456 dev@example.com\n",
        stderr="",
    )
    with patch.object(pack_probes.subprocess, "run", return_value=fake) as mock_run:
        res = pack_probes._probe_claude_code(1.0)
        assert mock_run.call_args.kwargs["shell"] is False
    assert res["status"] == "live"
    assert "sk-supersecretvalue123456" not in res["summary"]
    assert "dev@example.com" not in res["summary"]
    assert "[REDACTED]" in res["summary"]


def test_pack_telemetry_store_ttl_and_persistence(tmp_path: Path) -> None:
    now = [1000.0]
    store_path = tmp_path / "telemetry.json"
    store = pack_telemetry.PackTelemetryStore(path=store_path, ttl_seconds=60.0, clock=lambda: now[0])

    receipt = store.record_snapshot({
        "worker_id": "workstation-1",
        "collected_at": "2026-12-26T12:00:00Z",
        "packs": [
            {
                "pack_id": "docker",
                "status": "live",
                "latency_ms": 12,
                "summary": "Docker ready token=secret999 alice@example.com",
                "metrics": [{"label": "Running", "value": "3", "tone": "ok"}],
                "items": [{"name": "app", "status": "Up"}],
            }
        ],
    })
    assert receipt["accepted"] == 1
    assert store_path.is_file()

    reloaded = pack_telemetry.PackTelemetryStore(path=store_path, ttl_seconds=60.0, clock=lambda: now[0])
    item = reloaded.get_pack_telemetry("docker")
    assert item is not None
    assert item["status"] == "live"
    assert "secret999" not in item["summary"]
    assert "alice@example.com" not in item["summary"]
    assert item["fresh"] is True

    now[0] += 61.0
    assert reloaded.get_pack_telemetry("docker") is None


def test_harness_worker_invocations_for_official_harnesses() -> None:
    assert harness_worker.command_for(harness_worker.DEFAULT_TEMPLATE, "claude-acpx") == [
        "acpx", "--approve-reads", "claude", "exec"
    ]
    argv, stdin_text = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE, "antigravity", "Check status", model_hint="gemini-4-helium"
    )
    assert argv == ["agy", "--model", "gemini-4-helium", "--prompt", "Check status"]
    assert stdin_text is None

    argv, stdin_text = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE, "claude-code", "Review diff", model_hint="claude-sonnet-4"
    )
    assert argv == ["claude", "-p", "--model", "claude-sonnet-4"]
    assert stdin_text == "Review diff"

    argv, stdin_text = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE, "codex", "Run tests"
    )
    assert argv == ["codex", "exec", "-"]
    assert stdin_text == "Run tests"

    argv, stdin_text = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE, "hermes", "Summarize"
    )
    assert argv == ["hermes", "chat", "-q"]
    assert stdin_text == "Summarize"


def test_http_pack_telemetry_and_widget_enrichment(tmp_path: Path, monkeypatch) -> None:
    _write_pack(tmp_path / "packs", "docker")
    monkeypatch.setenv(packs.PACKS_DIR_ENV, str(tmp_path / "packs"))

    db = tmp_path / "hub.db"
    server = api.make_server(
        lambda: CheckpointStore(db),
        "127.0.0.1",
        0,
        ADMIN_TOKEN,
        quiet=True,
        workbench_factory=lambda: SqliteWorkbenchStore(db),
        worker_token=WORKER_TOKEN,
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    try:
        # Unauthenticated rejected on both primary and alias endpoints
        assert _http(port, "POST", "/workbench/harness/packs/telemetry", {"worker_id": "w1", "packs": []})[0] == 401
        assert _http(port, "POST", "/api/v1/packs/telemetry", {"worker_id": "w1", "packs": []})[0] == 401

        # Worker bearer token accepted on primary c1 HTTPRoute path POST /workbench/harness/packs/telemetry
        status, body = _http(
            port,
            "POST",
            "/workbench/harness/packs/telemetry",
            {
                "worker_id": "workstation-1",
                "packs": [
                    {
                        "pack_id": "docker",
                        "status": "live",
                        "latency_ms": 15,
                        "summary": "2 running containers",
                        "metrics": [{"label": "Running", "value": "2", "tone": "ok"}],
                    }
                ],
            },
            token=WORKER_TOKEN,
        )
        assert status == 200
        assert body is not None and body["accepted"] == 1

        # Worker bearer token also accepted on alias POST /api/v1/packs/telemetry
        alias_status, alias_body = _http(
            port,
            "POST",
            "/api/v1/packs/telemetry",
            {
                "worker_id": "workstation-1",
                "packs": [
                    {
                        "pack_id": "docker",
                        "status": "live",
                        "latency_ms": 12,
                        "summary": "3 running containers",
                        "metrics": [{"label": "Running", "value": "3", "tone": "ok"}],
                    }
                ],
            },
            token=WORKER_TOKEN,
        )
        assert alias_status == 200
        assert alias_body is not None and alias_body["accepted"] == 1

        # Worker token still denied on other routes
        assert _http(port, "GET", "/api/v1/packs/widgets", token=WORKER_TOKEN)[0] == 403

        # Admin GET /api/v1/packs/widgets includes live telemetry
        status, widgets = _http(port, "GET", "/api/v1/packs/widgets", token=ADMIN_TOKEN)
        assert status == 200
        assert widgets is not None
        docker_pack = widgets["packs"][0]
        assert docker_pack["pack_id"] == "docker"
        assert docker_pack["status"] == "manifest_ready"
        assert docker_pack["telemetry"]["status"] == "live"
        assert docker_pack["telemetry"]["summary"] == "3 running containers"
    finally:
        server.shutdown()
        server.server_close()


def test_http_remote_agy_status_dispatch_and_job_read(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("AGY_CONVERSATIONS_URL", "http://127.0.0.1:1")
    monkeypatch.setattr("loop_engine.agy_adapter.shutil.which", lambda _name: None)

    db = tmp_path / "hub.db"
    server = api.make_server(
        lambda: CheckpointStore(db),
        "127.0.0.1",
        0,
        ADMIN_TOKEN,
        quiet=True,
        workbench_factory=lambda: SqliteWorkbenchStore(db),
        worker_token=WORKER_TOKEN,
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    try:
        # No worker online -> offline & 503 on POST
        status, data = _http(port, "GET", "/api/v1/harnesses/agy/status", token=ADMIN_TOKEN)
        assert status == 200 and data is not None and data["connected"] is False and data["mode"] == "offline"
        assert _http(port, "POST", "/api/v1/harnesses/agy/conversations", {"prompt": "hi"}, token=ADMIN_TOKEN)[0] == 503

        # Register remote antigravity worker
        reg_status, _ = _http(
            port,
            "POST",
            "/workbench/harness/workers/register",
            {"worker_id": "ws-agy-1", "harnesses": ["antigravity"], "host_label": "workstation"},
            token=WORKER_TOKEN,
        )
        assert reg_status == 200

        # Status switches to remote-worker connected
        status, data = _http(port, "GET", "/api/v1/harnesses/agy/status", token=ADMIN_TOKEN)
        assert status == 200 and data is not None
        assert data["connected"] is True
        assert data["mode"] == "remote-worker"
        assert data["worker_id"] == "ws-agy-1"

        # Enqueue prompt
        status, queued = _http(
            port,
            "POST",
            "/api/v1/harnesses/agy/conversations",
            {"prompt": "Summarize cluster health", "model": "gemini-4-helium"},
            token=ADMIN_TOKEN,
        )
        assert status == 202 and queued is not None
        job_id = queued["job_id"]
        assert queued["harness"] == "antigravity"
        assert queued["mode"] == "remote-worker"

        # Poll & complete via worker
        poll_status, polled = _http(
            port,
            "POST",
            "/workbench/harness/poll",
            {"worker_id": "ws-agy-1", "harnesses": ["antigravity"]},
            token=WORKER_TOKEN,
        )
        assert poll_status == 200 and polled is not None
        assert polled["job"]["prompt_text"] == "Summarize cluster health"

        comp_status, _ = _http(
            port,
            "POST",
            f"/workbench/harness/jobs/{job_id}/complete",
            {"worker_id": "ws-agy-1", "status": "completed", "result_text": "All healthy", "duration_ms": 42},
            token=WORKER_TOKEN,
        )
        assert comp_status == 200

        # Read job via /api/v1/harnesses/agy/jobs/{job_id} — never exposes prompt_text
        job_status, job_data = _http(port, "GET", f"/api/v1/harnesses/agy/jobs/{job_id}", token=ADMIN_TOKEN)
        assert job_status == 200 and job_data is not None
        assert job_data["status"] == "completed"
        assert job_data["result_text"] == "All healthy"
        assert "prompt_text" not in job_data
    finally:
        server.shutdown()
        server.server_close()
