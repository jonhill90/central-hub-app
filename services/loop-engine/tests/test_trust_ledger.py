"""Tests for loop_engine.trust_ledger and scripts/audit_trust_ledger.py."""

from __future__ import annotations

import copy
import json
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from loop_engine.trust_ledger import (
    DEFAULT_LEDGER_PATH,
    REQUIRED_FIELDS,
    apply_staleness,
    evaluate_entry,
    evaluate_ledger,
    format_utc,
    load_ledger,
    validate_ledger,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
AUDIT_SCRIPT = REPO_ROOT / "scripts" / "audit_trust_ledger.py"

EXPECTED_IDS = {
    "hub-mcp-routes",
    "box-exec-runner",
    "loop-engine-pg-stores",
    "pack-telemetry-e2e",
    "screens-4mode",
    "wave-graph-runner",
    "studio-unified-editor",
    "codex-static-guards",
    "hub-brain-recall",
    "c1-gitops-sync",
}


def _sample_entry(**overrides):
    entry = {
        "id": "sample-sub",
        "status": "TRUSTED",
        "audited_at_utc": "2026-12-27T09:00:00Z",
        "ttl_hours": 24,
        "proof_cmd": "python3 -c \"print('ok')\"",
        "last_exit_code": 0,
        "provenance": "unit-test",
    }
    entry.update(overrides)
    return entry


def test_real_ledger_loads_and_has_expected_subsystems():
    ledger = load_ledger(DEFAULT_LEDGER_PATH)
    entries = ledger["subsystems"]
    assert {e["id"] for e in entries} == EXPECTED_IDS
    for entry in entries:
        assert set(entry.keys()) == set(REQUIRED_FIELDS)

    evaluation = evaluate_ledger(ledger, now=datetime(2026, 12, 27, 9, 15, tzinfo=timezone.utc))
    assert evaluation.has_stale is False
    assert evaluation.counts["total"] == 10


def test_fresh_trusted_entry_stays_trusted():
    now = datetime(2026, 12, 27, 10, 0, tzinfo=timezone.utc)
    result = evaluate_entry(_sample_entry(audited_at_utc="2026-12-27T09:00:00Z", ttl_hours=24), now=now)
    assert result.status == "TRUSTED"
    assert result.is_expired is False
    assert result.stale_reason is None


def test_expired_ttl_flips_trusted_to_stale():
    now = datetime(2026, 12, 29, 9, 0, tzinfo=timezone.utc)
    ledger = {"schema_version": "1.0", "updated_at_utc": "2026-12-27T09:00:00Z", "subsystems": [_sample_entry()]}
    evaluation = evaluate_ledger(ledger, now=now)
    assert evaluation.has_stale is True
    assert evaluation.stale_ids == ("sample-sub",)
    assert evaluation.subsystems[0].is_expired is True

    updated, flipped = apply_staleness(ledger, now=now)
    assert flipped == ["sample-sub"]
    assert updated["subsystems"][0]["status"] == "STALE"
    assert ledger["subsystems"][0]["status"] == "TRUSTED"  # original untouched

    # 1 second past boundary
    audited = datetime(2026, 12, 27, 9, 0, 0, tzinfo=timezone.utc)
    one_sec_past = audited + timedelta(hours=24, seconds=1)
    boundary = evaluate_entry(_sample_entry(audited_at_utc=format_utc(audited), ttl_hours=24), now=one_sec_past)
    assert boundary.status == "STALE"
    assert boundary.is_expired is True


def test_nonzero_exit_code_flips_trusted_to_stale():
    now = datetime(2026, 12, 27, 10, 0, tzinfo=timezone.utc)
    result = evaluate_entry(_sample_entry(last_exit_code=2), now=now)
    assert result.status == "STALE"
    assert result.is_expired is False
    assert "last_exit_code=2" in (result.stale_reason or "")


def test_unverified_stays_unverified():
    now = datetime(2026, 12, 29, 10, 0, tzinfo=timezone.utc)
    result = evaluate_entry(
        _sample_entry(status="UNVERIFIED", audited_at_utc=None, last_exit_code=None),
        now=now,
    )
    assert result.status == "UNVERIFIED"
    assert result.is_expired is False


@pytest.mark.parametrize(
    "mutator",
    [
        lambda d: d["subsystems"][0].pop("provenance"),
        lambda d: d["subsystems"][0].__setitem__("status", "UNKNOWN"),
        lambda d: d["subsystems"].append(copy.deepcopy(d["subsystems"][0])),
        lambda d: d["subsystems"][0].__setitem__("ttl_hours", 0),
    ],
)
def test_invalid_schema_raises_value_error(mutator):
    ledger = {"schema_version": "1.0", "updated_at_utc": "2026-12-27T09:00:00Z", "subsystems": [_sample_entry()]}
    mutator(ledger)
    with pytest.raises(ValueError):
        validate_ledger(ledger)


def test_audit_cli_check_only_json_and_table():
    res_json = subprocess.run(
        [sys.executable, str(AUDIT_SCRIPT), "--check-only", "--format", "json"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res_json.returncode == 0
    payload = json.loads(res_json.stdout)
    assert payload["counts"]["total"] == 10
    assert payload["has_stale"] is False

    res_table = subprocess.run(
        [sys.executable, str(AUDIT_SCRIPT), "--check-only", "--format", "table"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res_table.returncode == 0
    assert "TOTAL=10" in res_table.stdout


def test_audit_cli_check_only_write_persists_stale(tmp_path: Path):
    ledger_path = tmp_path / "ledger.json"
    old_ts = format_utc(datetime.now(timezone.utc) - timedelta(hours=72))
    ledger_path.write_text(
        json.dumps(
            {
                "schema_version": "1.0",
                "updated_at_utc": old_ts,
                "subsystems": [_sample_entry(audited_at_utc=old_ts, ttl_hours=24)],
            }
        ),
        encoding="utf-8",
    )
    res = subprocess.run(
        [sys.executable, str(AUDIT_SCRIPT), "--ledger", str(ledger_path), "--check-only", "--write"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 1
    persisted = json.loads(ledger_path.read_text(encoding="utf-8"))
    assert persisted["subsystems"][0]["status"] == "STALE"


def test_audit_cli_run_proofs_write(tmp_path: Path):
    ledger_path = tmp_path / "ledger.json"
    ledger_path.write_text(
        json.dumps(
            {
                "schema_version": "1.0",
                "updated_at_utc": "2026-12-27T09:00:00Z",
                "subsystems": [
                    _sample_entry(
                        id="pass-sub",
                        status="UNVERIFIED",
                        audited_at_utc=None,
                        last_exit_code=None,
                        proof_cmd="python3 -c \"print('ok')\"",
                    ),
                    _sample_entry(
                        id="fail-sub",
                        status="TRUSTED",
                        audited_at_utc="2026-12-27T09:00:00Z",
                        last_exit_code=0,
                        proof_cmd="python3 -c \"raise SystemExit(2)\"",
                    ),
                ],
            }
        ),
        encoding="utf-8",
    )
    res = subprocess.run(
        [
            sys.executable,
            str(AUDIT_SCRIPT),
            "--ledger",
            str(ledger_path),
            "--run-proofs",
            "--write",
            "--format",
            "json",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 1
    payload = json.loads(res.stdout)
    assert payload["has_stale"] is True
    persisted = json.loads(ledger_path.read_text(encoding="utf-8"))
    by_id = {entry["id"]: entry for entry in persisted["subsystems"]}
    assert by_id["pass-sub"]["status"] == "TRUSTED"
    assert by_id["pass-sub"]["last_exit_code"] == 0
    assert by_id["fail-sub"]["status"] == "STALE"
    assert by_id["fail-sub"]["last_exit_code"] == 2


def test_mcp_route_allowed_for_trust_ledger():
    from loop_engine.api import _mcp_route_allowed

    assert _mcp_route_allowed("GET", ["api", "v1", "trust", "ledger"]) == (True, False)
    assert _mcp_route_allowed("POST", ["api", "v1", "trust", "ledger"]) == (False, False)


def test_api_get_trust_ledger_http_200(tmp_path: Path, monkeypatch):
    import threading
    import urllib.request

    from loop_engine.api import make_server
    from loop_engine.checkpoint import CheckpointStore

    ledger_path = tmp_path / "ledger.json"
    ledger_path.write_text(
        json.dumps(
            {
                "schema_version": "1.0",
                "updated_at_utc": "2026-12-27T09:00:00Z",
                "subsystems": [_sample_entry(audited_at_utc=format_utc(datetime.now(timezone.utc)))],
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setenv("HUB_TRUST_LEDGER_PATH", str(ledger_path))

    db_path = tmp_path / "loop.db"
    server = make_server(
        lambda: CheckpointStore(db_path),
        host="127.0.0.1",
        port=0,
        token="test-token-1234567890",
        quiet=True,
    )
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/v1/trust/ledger",
            headers={"Authorization": "Bearer test-token-1234567890"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            assert resp.status == 200
            body = json.loads(resp.read().decode("utf-8"))
        for key in (
            "evaluated_at_utc",
            "subsystems",
            "counts",
            "stale_ids",
            "unverified_ids",
            "trusted_ids",
            "has_stale",
        ):
            assert key in body
        assert body["counts"]["total"] == 1
        assert body["has_stale"] is False
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
