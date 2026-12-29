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
    for var in ("OPENCLAW_URL", "PAPERCLIP_URL", "QDRANT_URL", "PROXMOX_API_URL", "LOCAL_GPU_URL", "OPENBAO_ADDR", "KEYCLOAK_URL", "OBSIDIAN_NOTEBOOK_DIR", "TTYD_URL", "NEKO_URL", "NOVNC_URL"):
        monkeypatch.delenv(var, raising=False)

    snapshot = pack_probes.run_all_probes(timeout=0.5)
    assert snapshot["count"] == 35
    ids = [p["pack_id"] for p in snapshot["packs"]]
    assert ids == list(pack_probes.PACK_IDS)
    assert len(set(ids)) == 35
    for entry in snapshot["packs"]:
        if entry["pack_id"] == "memory-providers":
            assert entry["status"] == "live"
        else:
            assert entry["status"] in ("offline", "unconfigured", "not_configured", "cluster_side", "remote_probe")
        assert isinstance(entry["latency_ms"], int)
        assert isinstance(entry["summary"], str)
        assert isinstance(entry["metrics"], list)
        assert isinstance(entry["items"], list)
    assert snapshot["summary"]["live"] == 1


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
    assert argv == [
        "agy",
        "--output-format",
        "stream-json",
        "--model",
        "gemini-4-helium",
        "--print=Check status",
    ]
    assert stdin_text is None

    argv, stdin_text = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE, "claude-code", "Review diff", model_hint="claude-sonnet-4"
    )
    assert argv == ["claude", "-p", "--model", "claude-sonnet-4"]
    assert stdin_text == "Review diff"

    argv, stdin_text = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE, "codex", "Run tests"
    )
    assert argv == ["codex", "exec", "--skip-git-repo-check", "-"]
    assert stdin_text == "Run tests"

    argv, stdin_text = harness_worker.build_harness_invocation(
        harness_worker.DEFAULT_TEMPLATE, "hermes", "Summarize"
    )
    assert argv == ["hermes", "chat", "--query-file", "-", "--oneshot", "-Q"]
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

        # Strict credential separation:
        # - ADMIN_TOKEN rejected (401) on worker route /workbench/harness/packs/telemetry
        assert _http(
            port,
            "POST",
            "/workbench/harness/packs/telemetry",
            {"worker_id": "workstation-1", "packs": []},
            token=ADMIN_TOKEN,
        )[0] == 401
        # - WORKER_TOKEN rejected (401) on API route /api/v1/packs/telemetry
        assert _http(
            port,
            "POST",
            "/api/v1/packs/telemetry",
            {"worker_id": "workstation-1", "packs": []},
            token=WORKER_TOKEN,
        )[0] == 401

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

        # API bearer token accepted on POST /api/v1/packs/telemetry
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
            token=ADMIN_TOKEN,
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
        assert docker_pack["stale"] is False
        assert docker_pack["ttl_seconds"] > 0
        assert docker_pack["updated_at"]
        assert docker_pack["expires_at"]
        assert isinstance(docker_pack["metrics"], list)
        assert isinstance(docker_pack["records"], list)
        assert isinstance(docker_pack["events"], list)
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

        # Status switches to remote-worker connected WITHOUT fabricating models or measured=True
        status, data = _http(port, "GET", "/api/v1/harnesses/agy/status", token=ADMIN_TOKEN)
        assert status == 200 and data is not None
        assert data["connected"] is True
        assert data["measured"] is False
        assert data["models"] == []
        assert data["mode"] == "remote-worker"
        assert data["worker_id"] == "ws-agy-1"

        # Pushing probed antigravity telemetry populates measured=True and probed models
        tel_status, _ = _http(
            port,
            "POST",
            "/workbench/harness/packs/telemetry",
            {
                "worker_id": "ws-agy-1",
                "packs": [
                    {
                        "pack_id": "antigravity",
                        "status": "live",
                        "latency_ms": 18,
                        "summary": "agy ready",
                        "items": [{"kind": "model", "name": "probed-model-1"}],
                    }
                ],
            },
            token=WORKER_TOKEN,
        )
        assert tel_status == 200
        status, data = _http(port, "GET", "/api/v1/harnesses/agy/status", token=ADMIN_TOKEN)
        assert status == 200 and data is not None
        assert data["measured"] is True
        assert data["models"] == ["probed-model-1"]

        # Prompt containing NUL byte rejected with HTTP 400
        nul_status, _ = _http(
            port,
            "POST",
            "/api/v1/harnesses/agy/conversations",
            {"prompt": "hello\x00world"},
            token=ADMIN_TOKEN,
        )
        assert nul_status == 400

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


def test_sqlite_migrates_old_3_harness_jobs_check(tmp_path: Path) -> None:
    import sqlite3

    db = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(db))
    conn.execute(
        """
        CREATE TABLE harness_jobs (
          job_id           TEXT PRIMARY KEY CHECK (length(job_id) BETWEEN 11 AND 67),
          job_kind         TEXT NOT NULL CHECK (job_kind IN ('chat', 'loop_step')),
          harness          TEXT NOT NULL CHECK (harness IN ('claude-acpx', 'codex-acpx', 'gemini-acpx')),
          agent_id         TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 64),
          thread_id        TEXT,
          run_id           TEXT,
          step_id          TEXT CHECK (step_id IS NULL OR length(step_id) BETWEEN 1 AND 128),
          status           TEXT NOT NULL DEFAULT 'queued'
                           CHECK (status IN ('queued', 'claimed', 'running', 'completed', 'failed', 'cancelled', 'expired')),
          prompt_text      TEXT NOT NULL CHECK (length(prompt_text) BETWEEN 1 AND 400000),
          context_json     TEXT NOT NULL DEFAULT '{}' CHECK (json_type(context_json) = 'object'),
          result_text      TEXT CHECK (result_text IS NULL OR length(result_text) <= 64000),
          error_text       TEXT CHECK (error_text IS NULL OR length(error_text) <= 1000),
          tokens_in        INTEGER NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
          tokens_out       INTEGER NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
          duration_ms      INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
          claimed_by       TEXT,
          lease_expires_at TEXT,
          heartbeat_at     TEXT,
          created_at       TEXT NOT NULL,
          updated_at       TEXT NOT NULL,
          completed_at     TEXT,
          CHECK ((status IN ('queued', 'expired', 'cancelled')) OR claimed_by IS NOT NULL),
          CHECK ((status IN ('completed', 'failed', 'cancelled', 'expired')) = (completed_at IS NOT NULL))
        )
        """
    )
    conn.execute(
        """
        INSERT INTO harness_jobs (
          job_id, job_kind, harness, agent_id, status, prompt_text, created_at, updated_at
        ) VALUES ('hj-00000001', 'chat', 'claude-acpx', 'legacy-agent', 'queued', 'keep me',
                  '2026-01-01T00:00:00.000000+00:00', '2026-01-01T00:00:00.000000+00:00')
        """
    )
    conn.commit()
    conn.close()

    store = SqliteWorkbenchStore(db)
    try:
        # Existing row preserved (including prompt_text in DB, which get_job omits)
        preserved = harness_dispatch.get_job(store, "hj-00000001")
        assert preserved["harness"] == "claude-acpx"
        assert preserved["agent_id"] == "legacy-agent"
        raw_row = store._db.execute(
            "SELECT prompt_text FROM harness_jobs WHERE job_id = 'hj-00000001'"
        ).fetchone()
        assert raw_row is not None and raw_row["prompt_text"] == "keep me"
        idx_row = store._db.execute(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'harness_jobs_queue'"
        ).fetchone()
        assert idx_row is not None
        # New harness antigravity succeeds
        created = harness_dispatch.enqueue_job(
            store,
            job_kind="chat",
            harness="antigravity",
            agent_id="agy-remote",
            prompt_text="migrated ok",
            context={},
        )
        assert created["harness"] == "antigravity"
    finally:
        store.close()


def test_harness_worker_execute_rejects_nul_byte(tmp_path: Path) -> None:
    worker = harness_worker.HarnessWorker(
        client=None,  # type: ignore[arg-type]
        worker_id="w-test",
        harnesses=["antigravity"],
        template=harness_worker.DEFAULT_TEMPLATE,
        workdir=str(tmp_path),
    )
    status, result, error = worker._execute(
        {"job_id": "hj-00000002", "harness": "antigravity", "prompt_text": "bad\x00prompt"},
        threading.Event(),
    )
    assert status == "failed"
    assert result is None
    assert error is not None and "NUL" in error


def test_openbao_and_local_gpu_status_honesty(monkeypatch) -> None:
    monkeypatch.setenv("OPENBAO_ADDR", "http://127.0.0.1:8200")
    with patch.object(pack_probes, "_http_get_json", return_value=(503, None, "http_503", 5)):
        assert pack_probes._probe_openbao(1.0)["status"] == "degraded"
    for code in (200, 429, 472, 473):
        with patch.object(pack_probes, "_http_get_json", return_value=(code, {"sealed": False}, "", 5)):
            assert pack_probes._probe_openbao(1.0)["status"] == "live"

    monkeypatch.setenv("LOCAL_GPU_URL", "http://127.0.0.1:8080")
    for bad_body in (
        "<html>login</html>",
        {"error": "not models"},
        {"data": "not-a-list"},
        [],
        {"data": [None]},
        {"data": [{"id": ""}]},
        {"data": [123]},
    ):
        with patch.object(pack_probes, "_http_get_json", return_value=(200, bad_body, "", 7)):
            assert pack_probes._probe_local_gpu(1.0)["status"] == "degraded"
    with patch.object(pack_probes, "_http_get_json", return_value=(200, {"data": [{"id": "m1"}]}, "", 7)):
        ok = pack_probes._probe_local_gpu(1.0)
        assert ok["status"] == "live"
        assert "1 model" in ok["summary"]


def test_pack_probes_scrubs_paths_and_private_hostnames(monkeypatch) -> None:
    ts_host = "gpu." + "ts" + ".net"
    monkeypatch.setattr(pack_probes.shutil, "which", lambda name: "/usr/bin/claude" if name == "claude" else None)
    raw = (
        "err /Users/alice/secret /home/bob/key C:\\Users\\carol\\cfg "
        f"host=node1.internal app.local box.lan {ts_host} router.home.arpa"
    )
    fake = subprocess.CompletedProcess(args=["/usr/bin/claude", "--version"], returncode=1, stdout="", stderr=raw)
    with patch.object(pack_probes.subprocess, "run", return_value=fake):
        res = pack_probes._probe_claude_code(1.0)
    summary = res["summary"]
    for leaked in ("/Users/alice", "/home/bob", "C:\\Users\\carol", "node1.internal", "app.local", "box.lan", ts_host, "router.home.arpa"):
        assert leaked not in summary
    assert "[PATH_REDACTED]" in summary or "[HOST_REDACTED]" in summary


def test_obsidian_notebook_enforces_timeout(tmp_path: Path, monkeypatch) -> None:
    (tmp_path / "a.md").write_text("# a\n", encoding="utf-8")
    sub = tmp_path / "sub"
    sub.mkdir()
    (sub / "b.md").write_text("# b\n", encoding="utf-8")
    monkeypatch.setenv("OBSIDIAN_NOTEBOOK_DIR", str(tmp_path))

    ticks = iter([0.0, 0.0, 0.5, 1.0, 2.0])
    with patch.object(pack_probes.time, "monotonic", side_effect=lambda: next(ticks, 5.0)):
        res = pack_probes._probe_obsidian_notebook(0.1)
    assert res["status"] == "degraded"
    assert "truncated" in res["summary"].lower()

    # Single-directory scan that crosses deadline right after walk completes
    single = tmp_path / "single"
    single.mkdir()
    (single / "only.md").write_text("# only\n", encoding="utf-8")
    monkeypatch.setenv("OBSIDIAN_NOTEBOOK_DIR", str(single))
    # started=0.0, walk check=0.01, file check=0.02, post-walk now=0.5 >= deadline 0.1
    ticks2 = iter([0.0, 0.01, 0.02, 0.5])
    with patch.object(pack_probes.time, "monotonic", side_effect=lambda: next(ticks2, 0.5)):
        res2 = pack_probes._probe_obsidian_notebook(0.1)
    assert res2["status"] == "degraded"
    assert "truncated" in res2["summary"].lower()

    # Cap at 5000 notes reports live 5000+ indexed (W43-S1c)
    capped_dir = tmp_path / "capped"
    capped_dir.mkdir()
    monkeypatch.setenv("OBSIDIAN_NOTEBOOK_DIR", str(capped_dir))
    fake_walk = [(str(capped_dir), [], [f"n{i}.md" for i in range(5005)])]
    with patch.object(pack_probes.os, "walk", return_value=fake_walk):
        res3 = pack_probes._probe_obsidian_notebook(5.0)
    assert res3["status"] == "live"
    assert res3["summary"] == "5000+ notes indexed"
    assert any(m["label"] == "Notes" and m["value"] == "5000+" for m in res3["metrics"])


def test_pack_telemetry_rejects_and_scrubs_private_worker_id(tmp_path: Path) -> None:
    ts_suffix = "ts" + ".net"
    store_path = tmp_path / "worker.json"
    store = pack_telemetry.PackTelemetryStore(path=store_path, ttl_seconds=60.0)
    for bad_id in ("box.internal", "mac.local", "box.local.", "dev.lan", f"gpu.{ts_suffix}", f"node.test.{ts_suffix}.", "gw.home.arpa"):
        with pytest.raises(pack_telemetry.PackTelemetryError, match="private hostname"):
            store.record_snapshot({"worker_id": bad_id, "packs": []})

    # Persisted file with a legacy private hostname worker_id is scrubbed on load/read
    store_path.write_text(
        json.dumps(
            {
                "docker": {
                    "received_at": 10**12,
                    "telemetry": {
                        "pack_id": "docker",
                        "status": "live",
                        "checked_at": "2026-12-26T00:00:00Z",
                        "latency_ms": 1,
                        "summary": "ok",
                        "metrics": [],
                        "items": [],
                        "worker_id": f"node1.{ts_suffix}",
                        "source": "workstation-probe",
                    },
                }
            }
        ),
        encoding="utf-8",
    )
    reloaded = pack_telemetry.PackTelemetryStore(path=store_path, ttl_seconds=60.0, clock=lambda: 10**12 + 1)
    entry = reloaded.get_pack_telemetry("docker")
    assert entry is not None
    assert ts_suffix not in entry["worker_id"]
    assert entry["worker_id"] == "[HOST_REDACTED]"
    all_entries = reloaded.snapshot_all()
    assert all_entries["docker"]["worker_id"] == "[HOST_REDACTED]"


def test_pack_telemetry_fails_closed_when_tokens_unconfigured(tmp_path: Path) -> None:
    db = tmp_path / "unauth.db"
    server = api.make_server(
        lambda: CheckpointStore(db),
        "127.0.0.1",
        0,
        None,
        quiet=True,
        workbench_factory=lambda: SqliteWorkbenchStore(db),
        worker_token=None,
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    try:
        assert _http(port, "POST", "/workbench/harness/packs/telemetry", {"worker_id": "w1", "packs": []})[0] == 401
        assert _http(port, "POST", "/api/v1/packs/telemetry", {"worker_id": "w1", "packs": []})[0] == 401
    finally:
        server.shutdown()
        server.server_close()


def test_pack_telemetry_scrubs_private_paths_and_hostnames(tmp_path: Path) -> None:
    ts_suffix = "ts" + ".net"
    gpu_ts = f"gpu.{ts_suffix}"
    box_ts = f"box.{ts_suffix}"
    store = pack_telemetry.PackTelemetryStore(path=tmp_path / "t.json", ttl_seconds=60.0)
    store.record_snapshot({
        "worker_id": "ws-1",
        "packs": [
            {
                "pack_id": "docker",
                "status": "live",
                "latency_ms": 5,
                "summary": f"cfg /Users/alice/x /home/bob/y C:\\Users\\carol\\z on node.lan app.internal box.local {gpu_ts} gw.home.arpa",
                "metrics": [{"label": "host", "value": "node.internal", "tone": "ok"}],
                "items": [{"path": "/Users/alice/secret", "host": box_ts}],
            }
        ],
    })
    item = store.get_pack_telemetry("docker")
    assert item is not None
    blob = json.dumps(item)
    for leaked in ("/Users/alice", "/home/bob", "C:\\Users\\carol", "node.lan", "app.internal", "box.local", gpu_ts, "gw.home.arpa", "node.internal", box_ts):
        assert leaked not in blob


def test_remote_agy_does_not_attribute_other_worker_telemetry(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("AGY_CONVERSATIONS_URL", "http://127.0.0.1:1")
    monkeypatch.setattr("loop_engine.agy_adapter.shutil.which", lambda _name: None)

    db = tmp_path / "hub-mismatch.db"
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
        assert _http(
            port,
            "POST",
            "/workbench/harness/workers/register",
            {"worker_id": "ws-a", "harnesses": ["antigravity"], "host_label": "workstation"},
            token=WORKER_TOKEN,
        )[0] == 200
        assert _http(
            port,
            "POST",
            "/workbench/harness/packs/telemetry",
            {
                "worker_id": "ws-b",
                "packs": [
                    {
                        "pack_id": "antigravity",
                        "status": "live",
                        "latency_ms": 10,
                        "summary": "other worker",
                        "items": [{"kind": "model", "name": "wrong-worker-model"}],
                    }
                ],
            },
            token=WORKER_TOKEN,
        )[0] == 200
        status, data = _http(port, "GET", "/api/v1/harnesses/agy/status", token=ADMIN_TOKEN)
        assert status == 200 and data is not None
        assert data["worker_id"] == "ws-a"
        assert data["measured"] is False
        assert data["models"] == []
        assert data["live_telemetry"] is None
    finally:
        server.shutdown()
        server.server_close()
