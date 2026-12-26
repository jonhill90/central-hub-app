"""Tests for opt-in `timing_summary` MCP tool (W28-S2)."""

from __future__ import annotations

from unittest.mock import patch

from hub_mcp import step_timing


def test_enabled_requires_exact_one(monkeypatch) -> None:
    monkeypatch.delenv(step_timing.ENABLED_ENV, raising=False)
    assert step_timing.enabled() is False
    monkeypatch.setenv(step_timing.ENABLED_ENV, "true")
    assert step_timing.enabled() is False
    monkeypatch.setenv(step_timing.ENABLED_ENV, "1")
    assert step_timing.enabled() is True


def test_timing_summary_calls_loop_control_with_filters() -> None:
    captured: dict = {}

    def fake_control(check, path_fn, *, admin: bool = False):
        check()
        captured["path"], captured["body"] = path_fn()
        captured["admin"] = admin
        return {"ok": True, "result": {"total_measured_ms": 1000, "bottlenecks": ["build"], "by_category": {}}}

    with patch("hub_mcp.loop_control._control", side_effect=fake_control):
        res = step_timing.timing_summary(run_id="r1", wave_id="w28", slice_id="s2")
    assert res["ok"] is True
    assert captured["admin"] is False
    assert captured["path"] == "/api/v1/timings/summary?run_id=r1&wave_id=w28&slice_id=s2"
