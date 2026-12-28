import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from loop_engine import pack_probe_daemon as probes
from test_harness_dispatch import engine  # noqa: F401
from test_pack_telemetry_e2e import WORKER_TOKEN


@pytest.mark.parametrize("source", ["env", "file"])
def test_real_once(engine, tmp_path, source):
    port, store = engine
    url = f"http://127.0.0.1:{port}"
    env = dict(os.environ, PACK_DNS_DOMAIN="example.invalid")
    if source == "file":
        path = tmp_path / "worker"
        path.touch(mode=0o600)
        path.write_text(WORKER_TOKEN + "\n")
        credential = ["--token-file", str(path)]
    else:
        env["TEST_PUBLISH"] = WORKER_TOKEN
        credential = ["--bearer-token-env", "TEST_PUBLISH"]
    for pack in probes.HTTPS:
        env["PACK_URL_" + pack.upper().replace("-", "_")] = url + "/healthz"
    env["PACK_URL_MCP"] = url + "/workbench/harness/workers"
    run = subprocess.run([sys.executable, "-m", "loop_engine", "probe-packs", "--once", "--api-url", url,
                          *credential], env=env, capture_output=True, text=True, timeout=15)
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
    from loop_engine.harness_worker import WorkerError
    with pytest.raises(WorkerError):
        probes.publish("http://example.invalid", "unused", {})


def test_publish_harness_route():
    from unittest.mock import patch
    with patch.object(probes.http.client, "HTTPSConnection") as connection:
        client = connection.return_value
        client.getresponse.return_value.status = 403
        assert not probes.publish("https://example.invalid/", "unused", {})
        assert client.request.call_args.args[:2] == ("POST", "/workbench/harness/packs/telemetry")


def test_credential_selection(tmp_path, capsys):
    parser = argparse.ArgumentParser()
    probes.add_arguments(parser)
    base = ["--once", "--api-url", "https://example.invalid", "--domain", "example.invalid"]
    path = tmp_path / "worker"
    file_args = [*base, "--token-file", str(path)]
    for argv in (base, [*file_args, "--bearer-token-env", "TEST_PUBLISH"]):
        with pytest.raises(SystemExit) as exc:
            parser.parse_args(argv)
        assert exc.value.code == 2
    path.touch()
    path.chmod(0o644)
    assert probes.main(parser.parse_args(file_args)) == 2
    assert "chmod 600" in capsys.readouterr().err


def test_probe_status_includes_agent_box_worker(engine):
    from test_pack_telemetry_e2e import ADMIN_TOKEN, _http

    port, _store = engine
    payload = {
        "worker_id": "agent-box-1",
        "packs": {
            "antigravity": {
                "status": "live",
                "latency_ms": 42,
                "summary": "agy v1.6.4",
            }
        },
    }
    post_status, post_body = _http(
        port,
        "POST",
        "/workbench/harness/packs/telemetry",
        body=payload,
        token=WORKER_TOKEN,
    )
    assert post_status == 200, post_body
    assert post_body["worker_id"] == "agent-box-1"

    get_status, get_body = _http(port, "GET", "/api/v1/packs/probe-status", token=ADMIN_TOKEN)
    assert get_status == 200, get_body
    rows = {row["pack_id"]: row for row in get_body["probes"]}
    assert "antigravity" in rows
    row = rows["antigravity"]
    assert row["status"] == "live"
    assert row["latency_ms"] == 42
    assert isinstance(row["age_seconds"], int) and row["age_seconds"] >= 0
    assert isinstance(row["expires_at"], str) and row["expires_at"].endswith("Z")

    # Expire the stored snapshot and verify probe-status drops it.
    with _store._lock:
        _ts, entry = _store._entries["antigravity"]
        _store._entries["antigravity"] = (_ts - _store._ttl_seconds - 5.0, entry)
    exp_status, exp_body = _http(port, "GET", "/api/v1/packs/probe-status", token=ADMIN_TOKEN)
    assert exp_status == 200, exp_body
    assert "antigravity" not in {r["pack_id"] for r in exp_body["probes"]}
