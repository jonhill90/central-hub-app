"""Tests for stateless-node wave execution graph and checkpoint replay (W46-S1b)."""

from __future__ import annotations

from pathlib import Path

from loop_engine.graph_replay import (
    WAVE_GRAPH_ID,
    WAVE_NODE_ORDER,
    build_demo_wave_replay,
    build_run_replay,
    record_node_transition_span,
)
from loop_engine.step_timing import StepTimingStore
from loop_engine.validator import validate_file

GRAPH_PATH = Path(__file__).resolve().parents[1] / "src" / "loop_engine" / "graphs" / "wave-intake-parallel.json"


def test_wave_intake_parallel_graph_is_valid() -> None:
    assert GRAPH_PATH.is_file(), f"missing graph file: {GRAPH_PATH}"
    errors = validate_file(GRAPH_PATH)
    assert errors == [], f"validation errors: {[str(e) for e in errors]}"


def test_build_run_replay_orders_nodes_scrubs_secrets_and_measures_duration() -> None:
    run = {
        "run_id": "run_w46_test",
        "graph_id": WAVE_GRAPH_ID,
        "status": "running",
    }
    steps = [
        {
            "index": 2,
            "step_id": "st_build",
            "node_id": "parallel_build",
            "status": "in_progress",
            "started_at": "2026-12-27T04:00:10Z",
            "ended_at": None,
            "summary": "Running builder for user alice@example.com with api_key=sk-1234567890abcdef",
        },
        {
            "index": 0,
            "step_id": "st_intake",
            "node_id": "intake",
            "status": "completed",
            "started_at": "2026-12-27T04:00:00Z",
            "ended_at": "2026-12-27T04:00:02Z",
            "summary": "Accepted wave signals Bearer supersecrettokenvalue12345",
        },
        {
            "index": 1,
            "step_id": "st_brief",
            "node_id": "brief",
            "status": "completed",
            "started_at": "2026-12-27T04:00:02Z",
            "ended_at": "2026-12-27T04:00:07Z",
            "summary": "Compiled wave brief",
        },
    ]
    events = [
        {
            "step_id": "st_intake",
            "node_id": "intake",
            "message": "Token ghp_abcdefghijklmnopqrstuv123456 leaked by bob@example.com",
        }
    ]

    replay = build_run_replay(run, steps, events)
    assert replay["run_id"] == "run_w46_test"
    assert replay["graph_id"] == WAVE_GRAPH_ID
    assert replay["status"] == "running"
    assert replay["measured"] is True
    assert replay["total_duration_ms"] == 7000
    assert replay["active_node_id"] == "parallel_build"
    assert [n["node_id"] for n in replay["nodes"]] == ["intake", "brief", "parallel_build"]
    assert replay["nodes"][0]["duration_ms"] == 2000
    assert replay["nodes"][1]["duration_ms"] == 5000
    assert replay["nodes"][2]["duration_ms"] is None

    # Secret and email scrubbing on both checkpoint summaries and events
    intake_node = replay["nodes"][0]
    assert "supersecrettokenvalue" not in intake_node["checkpoint_summary"]
    assert "REDACTED" in intake_node["checkpoint_summary"]
    assert len(intake_node["scrubbed_events"]) == 1
    ev_msg = intake_node["scrubbed_events"][0]["message"]
    assert "ghp_" not in ev_msg
    assert "bob@example.com" not in ev_msg
    assert "[REDACTED]" in ev_msg
    assert "[EMAIL_REDACTED]" in ev_msg

    build_summary = replay["nodes"][2]["checkpoint_summary"]
    assert "alice@example.com" not in build_summary
    assert "sk-1234567890abcdef" not in build_summary


def test_record_node_transition_span_and_demo_replay_use_real_spans(tmp_path: Path) -> None:
    store = StepTimingStore(tmp_path / "timings.db")
    try:
        # Unmeasured before any spans are recorded
        empty = build_demo_wave_replay("run_demo_1", timing_store=store)
        assert empty["status"] == "unmeasured"
        assert empty["measured"] is False
        assert empty["total_duration_ms"] is None
        assert [n["node_id"] for n in empty["nodes"]] == list(WAVE_NODE_ORDER)
        assert all(n["duration_ms"] is None and n["status"] == "unmeasured" for n in empty["nodes"])

        span = record_node_transition_span(
            store,
            run_id="run_demo_1",
            wave_id="wave-46",
            node_id="static_gate",
            started_at="2026-12-27T04:10:00Z",
            ended_at="2026-12-27T04:10:04.500Z",
            status="completed",
            actor="tester",
        )
        assert span["stage"] == "local-gate"
        assert span["duration_ms"] == 4500

        measured = build_demo_wave_replay("run_demo_1", timing_store=store)
        assert measured["measured"] is True
        assert measured["total_duration_ms"] == 4500
        by_id = {n["node_id"]: n for n in measured["nodes"]}
        assert by_id["static_gate"]["duration_ms"] == 4500
        assert by_id["static_gate"]["status"] == "completed"
        assert by_id["intake"]["duration_ms"] is None
        assert by_id["intake"]["status"] == "unmeasured"
    finally:
        store.close()
