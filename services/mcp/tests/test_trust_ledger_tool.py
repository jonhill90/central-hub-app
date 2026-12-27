"""Unit tests for the opt-in `trust_ledger` hub-mcp tool (W51-S1a)."""

from __future__ import annotations

from unittest.mock import patch

from hub_mcp import trust_ledger


def test_enabled_env_gate(monkeypatch):
    monkeypatch.delenv(trust_ledger.ENABLED_ENV, raising=False)
    assert trust_ledger.enabled() is False
    monkeypatch.setenv(trust_ledger.ENABLED_ENV, "true")
    assert trust_ledger.enabled() is False
    monkeypatch.setenv(trust_ledger.ENABLED_ENV, "1")
    assert trust_ledger.enabled() is True


def test_get_trust_ledger_calls_loop_engine_http():
    sample_payload = {
        "evaluated_at_utc": "2026-12-27T09:30:00Z",
        "subsystems": [{"id": "hub-mcp-routes", "status": "TRUSTED"}],
        "counts": {"TRUSTED": 1, "STALE": 0, "UNVERIFIED": 0, "total": 1},
        "stale_ids": [],
        "unverified_ids": [],
        "trusted_ids": ["hub-mcp-routes"],
        "has_stale": False,
    }
    captured = {}

    def fake_control(check, make_path, *, admin):
        check()
        path, body = make_path()
        captured["path"] = path
        captured["body"] = body
        captured["admin"] = admin
        return {"ok": True, "result": sample_payload}

    with patch.object(trust_ledger.loop_control, "_control", side_effect=fake_control):
        out = trust_ledger.get_trust_ledger()

    assert captured == {"path": "/api/v1/trust/ledger", "body": None, "admin": False}
    assert out["ok"] is True
    assert out["result"]["counts"]["total"] == 1
    assert out["result"]["has_stale"] is False


def test_get_trust_ledger_rejects_malformed_response():
    with patch.object(
        trust_ledger.loop_control,
        "_control",
        return_value={"ok": True, "result": {"counts": {}}},
    ):
        out = trust_ledger.get_trust_ledger()
    assert out == trust_ledger.loop_control._absent(trust_ledger.loop_control.BAD_RESPONSE)
