"""Tests for opt-in `agent_box_score` MCP tool (W27-S4)."""

from __future__ import annotations

import pytest

from hub_mcp import box_score, loop_control


def test_agent_box_score_disabled_by_default(monkeypatch):
    monkeypatch.delenv(box_score.ENABLED_ENV, raising=False)
    assert box_score.enabled() is False
    monkeypatch.setenv(box_score.ENABLED_ENV, "1")
    assert box_score.enabled() is True


def test_agent_box_score_queries_endpoint_with_filters(monkeypatch):
    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:9")
    captured: list[tuple[str, object]] = []

    def fake_call(path, body=None, **kwargs):
        captured.append((path, body))
        return {
            "ok": True,
            "result": {
                "buckets": [
                    {
                        "agent_id": "helium-builder",
                        "task_class": "bugfix",
                        "config_hash": "cfg-v2",
                        "stale": False,
                        "sample_size": 12,
                        "first_pass_ci_pct": None,
                        "verifier_pass_pct": None,
                        "total_cost_usd": None,
                    }
                ],
                "count": 1,
            },
        }

    monkeypatch.setattr(loop_control, "_call", fake_call)
    res = box_score.agent_box_score(agent_id="helium-builder", task_class="bugfix", include_stale=False)
    assert res["ok"] is True
    assert res["result"]["buckets"][0]["first_pass_ci_pct"] is None
    assert res["result"]["buckets"][0]["total_cost_usd"] is None
    assert captured == [
        ("/api/v1/agents/box-score?include_stale=false&agent_id=helium-builder&task_class=bugfix", None)
    ]


def test_agent_box_score_rejects_bad_args(monkeypatch):
    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:9")
    with pytest.raises(ValueError, match="agent_id must be a non-empty string or null"):
        box_score.agent_box_score(agent_id="   ")
