import json
import os
import subprocess
import sys
from pathlib import Path

from loop_engine import pack_probe_daemon as probes
from test_harness_dispatch import engine  # noqa: F401
from test_pack_telemetry_e2e import WORKER_TOKEN


def test_real_once(engine):
    port, store = engine
    url = f"http://127.0.0.1:{port}"
    env = dict(os.environ, TEST_PUBLISH=WORKER_TOKEN, PACK_DNS_DOMAIN="example.invalid")
    for pack in probes.HTTPS:
        env["PACK_URL_" + pack.upper().replace("-", "_")] = url + "/healthz"
    env["PACK_URL_MCP"] = url + "/workbench/harness/workers"
    run = subprocess.run([sys.executable, "-m", "loop_engine", "probe-packs", "--once", "--api-url", url,
                          "--bearer-token-env", "TEST_PUBLISH"], env=env, capture_output=True, text=True, timeout=15)
    assert run.returncode == 0, run.stderr
    saved = store.snapshot_all()
    from test_pack_telemetry_e2e import ADMIN_TOKEN, _http
    status, response = _http(port, "GET", "/api/v1/packs/probe-status", token=ADMIN_TOKEN)
    assert status == 200 and {row["pack_id"] for row in response["probes"]} == set(saved)
    manifests = {json.loads(p.read_text())["id"] for p in (Path(__file__).parents[1] / "packs").glob("*/pack.json")}
    assert manifests == set(saved) - {"hub", "mcp", "apps-host"}
    assert saved["hub"]["status"] == "live"
    assert saved["mcp"]["status"] == "auth_needed"
    assert all(0 <= item["latency_ms"] < 3300 for item in saved.values())
    assert WORKER_TOKEN not in run.stdout + run.stderr + json.dumps(saved)


def test_cli_auth_and_sanitization(monkeypatch):
    # Exercise real subprocess exit codes without requiring a workstation subscription.
    monkeypatch.setitem(probes.CLI, "antigravity", [sys.executable, "--version"])
    monkeypatch.setenv("PATH", str(Path(sys.executable).parent))
    assert probes.measure("antigravity", "")["status"] == "offline"
    monkeypatch.setattr(probes, "AGY_STATUS", [sys.executable, "-c", "raise SystemExit(1)"])
    assert probes.measure("antigravity", "")["status"] == "auth_needed"
    monkeypatch.setitem(probes.CLI, "codex", [sys.executable, "-c", "print('private-output 1.2.3')"])
    assert probes.measure("codex", "")["summary"] == "Version 1.2.3"


def test_reject_cleartext():
    import pytest
    from loop_engine.harness_worker import WorkerError
    with pytest.raises(WorkerError):
        probes.publish("http://example.invalid", "unused", {})
