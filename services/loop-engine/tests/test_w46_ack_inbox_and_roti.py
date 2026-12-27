"""Tests for W46-S1c Needs Your Ack inbox, durable thread acks, wave by_stage, and ROTI timing."""

from __future__ import annotations

from pathlib import Path

import pytest

from loop_engine.harness_events import HarnessEventInvalid, HarnessEventsStore
from loop_engine.pr_roti import PrRotiStore, attach_wave_timing
from loop_engine.step_timing import StepTimingStore
from loop_engine.wave_spans import get_wave_spans_summary, record_wave_span


def test_list_threads_groups_and_orders_chronologically(tmp_path: Path) -> None:
    store = HarnessEventsStore(tmp_path / "events.sqlite")
    try:
        store.record_event(
            {
                "event_id": "e1",
                "harness": "antigravity",
                "session_id": "sess-alpha",
                "event_type": "turn_start",
                "summary": "Started task",
                "occurred_at": "2026-12-27T01:00:00Z",
            }
        )
        store.record_event(
            {
                "event_id": "e2",
                "harness": "antigravity",
                "session_id": "sess-alpha",
                "event_type": "tool_call",
                "tool_name": "pytest",
                "summary": "Running tests",
                "occurred_at": "2026-12-27T01:00:05Z",
            }
        )
        store.record_event(
            {
                "event_id": "e3",
                "harness": "claude-code",
                "session_id": "sess-beta",
                "event_type": "stop",
                "summary": "Finished review",
                "occurred_at": "2026-12-27T02:00:00Z",
            }
        )

        result = store.list_threads()
        assert result["count"] == 2
        assert result["needs_ack_count"] == 2
        # Newest thread first
        assert result["threads"][0]["thread_id"] == "sess-beta"
        assert result["threads"][1]["thread_id"] == "sess-alpha"
        # Inside a thread, events are oldest-first for replay scrubbing
        alpha_events = result["threads"][1]["events"]
        assert [e["event_id"] for e in alpha_events] == ["e1", "e2"]
        assert result["threads"][1]["needs_ack"] is True
    finally:
        store.close()


def test_ack_reply_and_spawn_fresh_scrub_secrets_and_update_needs_ack(tmp_path: Path) -> None:
    store = HarnessEventsStore(tmp_path / "acks.sqlite")
    try:
        store.record_event(
            {
                "event_id": "ev1",
                "harness": "codex",
                "session_id": "sess-1",
                "event_type": "stop",
                "summary": "Ready for check",
                "occurred_at": "2026-12-27T01:00:00Z",
            }
        )

        # Acknowledge clears needs_ack
        ack = store.ack_thread("sess-1", action="ack", actor="owner")
        assert ack["action"] == "ack"
        assert ack["last_event_id"] == "ev1"
        assert ack["event"] is None

        threads = store.list_threads()
        assert threads["needs_ack_count"] == 0
        assert threads["threads"][0]["needs_ack"] is False
        assert threads["threads"][0]["ack"]["action"] == "ack"

        # Reply appends scrubbed note event and keeps needs_ack False
        reply = store.ack_thread(
            "sess-1",
            action="reply",
            note="Bearer sk-secret-token-1234567890 proceed",
            actor="owner",
        )
        assert reply["action"] == "reply"
        assert "sk-secret-token-1234567890" not in (reply["note"] or "")
        assert reply["event"] is not None
        assert reply["event"]["event_type"] == "note"

        after_reply = store.list_threads(needs_ack_only=True)
        assert after_reply["count"] == 0
        assert after_reply["needs_ack_count"] == 0

        # New external event re-opens needs_ack
        store.record_event(
            {
                "event_id": "ev2",
                "harness": "codex",
                "session_id": "sess-1",
                "event_type": "stop",
                "summary": "Follow-up ready",
                "occurred_at": "2099-01-01T00:00:00Z",
            }
        )
        reopened = store.list_threads(needs_ack_only=True)
        assert reopened["count"] == 1
        assert reopened["threads"][0]["thread_id"] == "sess-1"

        # spawn_fresh clears needs_ack again
        spawn = store.ack_thread("sess-1", action="spawn_fresh", note="Fresh context")
        assert spawn["action"] == "spawn_fresh"
        assert store.list_threads(needs_ack_only=True)["count"] == 0
    finally:
        store.close()


def test_ack_thread_validates_inputs(tmp_path: Path) -> None:
    store = HarnessEventsStore(tmp_path / "invalid.sqlite")
    try:
        with pytest.raises(HarnessEventInvalid, match="thread_id"):
            store.ack_thread("   ", action="ack")
        with pytest.raises(HarnessEventInvalid, match="action"):
            store.ack_thread("sess-x", action="delete")
    finally:
        store.close()


def test_wave_spans_by_stage_and_roti_attachment(tmp_path: Path) -> None:
    timing_store = StepTimingStore(tmp_path / "timing.sqlite")
    roti_store = PrRotiStore(tmp_path / "roti.sqlite")
    try:
        # Unmeasured state stays None (never fabricated 0)
        empty_spans = get_wave_spans_summary(timing_store, wave_id="w46")
        assert empty_spans["measured"] is False
        assert empty_spans["by_stage"]["github-ci"]["duration_ms"] is None
        assert empty_spans["by_stage"]["github-ci"]["share_pct"] is None

        roti_empty = attach_wave_timing(roti_store.query(), empty_spans)
        assert roti_empty["stage_timing"]["measured"] is False
        assert roti_empty["stage_timing"]["total_measured_ms"] is None

        # Record real stage spans: 5000ms github-ci (50%), 3000ms parallel-build (30%), 2000ms argocd-sync (20%)
        record_wave_span(
            timing_store,
            {
                "span_id": "ws-ci",
                "wave_id": "w46",
                "stage": "github-ci",
                "started_at": "2026-12-27T01:00:00Z",
                "ended_at": "2026-12-27T01:00:05Z",
            },
        )
        record_wave_span(
            timing_store,
            {
                "span_id": "ws-build",
                "wave_id": "w46",
                "stage": "parallel-build",
                "duration_ms": 3000,
            },
        )
        record_wave_span(
            timing_store,
            {
                "span_id": "ws-sync",
                "wave_id": "w46",
                "stage": "argocd-sync",
                "duration_ms": 2000,
            },
        )

        spans = get_wave_spans_summary(timing_store, wave_id="w46")
        assert spans["measured"] is True
        assert spans["total_measured_ms"] == 10000
        assert spans["by_stage"]["github-ci"]["duration_ms"] == 5000
        assert spans["by_stage"]["github-ci"]["share_pct"] == 50.0
        assert spans["by_stage"]["github-ci"]["bottleneck"] is True
        assert spans["by_stage"]["github-ci"]["started_at"] == "2026-12-27T01:00:00Z"
        assert spans["by_stage"]["parallel-build"]["duration_ms"] == 3000
        assert spans["by_stage"]["parallel-build"]["share_pct"] == 30.0
        assert spans["by_stage"]["argocd-sync"]["duration_ms"] == 2000
        assert spans["by_stage"]["argocd-sync"]["share_pct"] == 20.0
        assert spans["by_stage"]["browser-gate"]["duration_ms"] is None

        roti_store.record(
            {
                "pr_id": "central-hub-app#196",
                "harness": "antigravity",
                "model": "gemini-helium-low",
                "effort": "low",
                "input_tokens": 10000,
                "output_tokens": 2000,
                "accepted_human_min_saved": 30.0,
                "wall_seconds": 10.0,
                "pass_at_1": True,
            }
        )
        enriched = attach_wave_timing(roti_store.query(), spans)
        st = enriched["stage_timing"]
        assert st["measured"] is True
        assert st["total_measured_ms"] == 10000
        assert st["by_stage"]["github-ci"]["duration_ms"] == 5000
        assert st["by_stage"]["github-ci"]["share_pct"] == 50.0
        assert st["bottleneck_details"][0]["category"] == "ci"
    finally:
        timing_store.close()
        roti_store.close()
