"""Unmocked end-to-end tests for real pack_probes.run_all_probes() -> PackTelemetryStore -> HTTP API."""

from __future__ import annotations

import http.client
import json
import threading
from pathlib import Path

from loop_engine import api, pack_probes, pack_telemetry
from loop_engine.checkpoint import CheckpointStore
from loop_engine.workbench import SqliteWorkbenchStore

ADMIN_TOKEN = "admin-token-e2e-0123456789abcdef"
WORKER_TOKEN = "worker-token-e2e-0123456789abcdef"


def _http(
    port: int,
    method: str,
    path: str,
    body: dict | None = None,
    token: str | None = None,
) -> tuple[int, dict | None]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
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


def test_real_run_all_probes_ingests_into_store_and_http_api(tmp_path: Path) -> None:
    """Real unmocked run_all_probes() output must be accepted with HTTP 200 and zero rejections."""
    snapshot = pack_probes.run_all_probes(timeout=1.5)
    assert snapshot["count"] >= 1
    assert len(snapshot["packs"]) == snapshot["count"]

    store = pack_telemetry.PackTelemetryStore(path=tmp_path / "telemetry.json", ttl_seconds=300.0)
    payload = {
        "worker_id": "e2e-workstation-1",
        "collected_at": snapshot["collected_at"],
        "packs": snapshot["packs"],
    }
    receipt = store.record_snapshot(payload)
    assert receipt["accepted"] == snapshot["count"]
    ingested = store.snapshot_all()
    assert len(ingested) == snapshot["count"]
    live_count = sum(1 for entry in ingested.values() if entry.get("status") == "live")
    assert live_count >= 1

    # Post the exact same unmocked probe payload to the real loop-engine HTTP API.
    db = str(tmp_path / "loop.sqlite")
    server = api.make_server(
        lambda: CheckpointStore(db),
        "127.0.0.1",
        0,
        ADMIN_TOKEN,
        quiet=True,
        workbench_factory=lambda: SqliteWorkbenchStore(db),
        worker_token=WORKER_TOKEN,
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        port = server.server_address[1]
        status, body = _http(port, "POST", "/workbench/harness/packs/telemetry", payload, token=WORKER_TOKEN)
        assert status == 200, f"expected 200, got {status}: {body}"
        assert body is not None
        assert body["accepted"] == snapshot["count"]
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_unknown_future_status_degrades_per_pack_instead_of_dropping_batch(tmp_path: Path) -> None:
    """An unrecognized future status string degrades only that pack to 'degraded'."""
    store = pack_telemetry.PackTelemetryStore(path=tmp_path / "telemetry.json", ttl_seconds=300.0)
    receipt = store.record_snapshot({
        "worker_id": "e2e-workstation-1",
        "collected_at": "2026-12-27T05:00:00Z",
        "packs": [
            {"pack_id": "docker", "status": "live", "latency_ms": 5, "summary": "ok"},
            {"pack_id": "rex", "status": "future_custom_state", "latency_ms": 7, "summary": "pending"},
        ],
    })
    assert receipt["accepted"] == 2
    snap = store.snapshot_all()
    assert snap["docker"]["status"] == "live"
    assert snap["rex"]["status"] == "degraded"
    assert "future_custom_state" in snap["rex"]["summary"]
