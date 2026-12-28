from loop_engine.pack_probe_daemon import publish
from test_harness_dispatch import engine  # noqa: F401
from test_pack_telemetry_e2e import ADMIN_TOKEN, WORKER_TOKEN, _http


def test_worker_snapshot_contract(engine):
    port, store = engine
    url = f"http://127.0.0.1:{port}"
    payload = {"worker_id": "publisher", "packs": {
        "antigravity": {"status": "auth_needed", "latency_ms": 12},
        "codex": {"status": "ok", "latency_ms": 10},
    }}
    assert not publish(url, ADMIN_TOKEN, payload)
    assert publish(url, WORKER_TOKEN, payload)
    assert store.get_pack_telemetry("antigravity")["status"] == "auth_needed"
    assert store.get_pack_telemetry("codex")["status"] == "live"
    assert store.get_pack_telemetry("codex")["latency_ms"] == 10
    assert _http(port, "POST", "/workbench/pack-telemetry", {}, WORKER_TOKEN)[0] == 400
