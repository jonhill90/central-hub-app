"""Unit tests for the opt-in `brain_search` and `brain_radar` hub-mcp tools (W52)."""

from __future__ import annotations

from unittest.mock import patch

from hub_mcp import brain


def test_enabled_env_gate(monkeypatch):
    monkeypatch.delenv(brain.ENABLED_ENV, raising=False)
    assert brain.enabled() is False
    monkeypatch.setenv(brain.ENABLED_ENV, "true")
    assert brain.enabled() is False
    monkeypatch.setenv(brain.ENABLED_ENV, "1")
    assert brain.enabled() is True


def test_brain_search_calls_loop_engine_http():
    sample_payload = {
        "query": "keycloak",
        "mode": "fts5",
        "results": [{"doc_id": "repo:docs/auth.md", "rel_path": "docs/auth.md", "score": 0.016}],
        "total_candidates": 1,
        "latency_ms": 1.2,
        "embedding_error": None,
    }
    captured = {}

    def fake_control(check, make_path, *, admin):
        err = check()
        assert err is None
        path, body = make_path()
        captured["path"] = path
        captured["body"] = body
        captured["admin"] = admin
        return {"ok": True, "result": sample_payload}

    with patch.object(brain.loop_control, "_control", side_effect=fake_control):
        out = brain.brain_search(q="keycloak", limit=5, doc_type="doc", source_repo="central-hub-app")

    assert captured["admin"] is False
    assert captured["body"] is None
    assert captured["path"].startswith("/api/v1/brain/search?")
    assert "q=keycloak" in captured["path"]
    assert "limit=5" in captured["path"]
    assert "doc_type=doc" in captured["path"]
    assert "source_repo=central-hub-app" in captured["path"]
    assert out["ok"] is True
    assert out["result"]["results"][0]["rel_path"] == "docs/auth.md"


def test_brain_search_validates_inputs():
    with patch.object(brain.loop_control, "_control") as mock_ctrl:
        mock_ctrl.side_effect = lambda check, make_path, admin: {"available": False, "reason": check()}
        assert brain.brain_search(q="   ")["reason"] == "query q is required"
        assert brain.brain_search(q="ok", limit=0)["reason"] == "limit must be an integer between 1 and 50"
        assert brain.brain_search(q="ok", limit=51)["reason"] == "limit must be an integer between 1 and 50"


def test_brain_search_rejects_malformed_response():
    with patch.object(brain.loop_control, "_control", return_value={"ok": True, "result": {"query": "x"}}):
        out = brain.brain_search(q="x")
    assert out == brain.loop_control._absent(brain.loop_control.BAD_RESPONSE)


def test_brain_radar_calls_loop_engine_http():
    sample_payload = {
        "expired_ledger_items": [],
        "stale_shas": [],
        "proposed_adrs": [],
        "contradictions": [],
        "summary": {
            "total_docs_scanned": 10,
            "expired_ledger_items": 0,
            "stale_shas": 0,
            "proposed_adrs": 0,
            "contradictions": 0,
            "live_heads": {},
        },
    }
    captured = {}

    def fake_control(check, make_path, *, admin):
        assert check() is None
        path, body = make_path()
        captured["path"] = path
        captured["body"] = body
        captured["admin"] = admin
        return {"ok": True, "result": sample_payload}

    with patch.object(brain.loop_control, "_control", side_effect=fake_control):
        out = brain.brain_radar()

    assert captured == {"path": "/api/v1/brain/radar", "body": None, "admin": False}
    assert out["ok"] is True
    assert out["result"]["summary"]["total_docs_scanned"] == 10


def test_brain_radar_rejects_malformed_response():
    with patch.object(brain.loop_control, "_control", return_value={"ok": True, "result": {}}):
        out = brain.brain_radar()
    assert out == brain.loop_control._absent(brain.loop_control.BAD_RESPONSE)
