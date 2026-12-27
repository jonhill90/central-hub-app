"""Tests for W54-S1a production Event-to-Graph Trigger Subscribers.

Uses REAL SQLite WAL ``TriggerBus``, REAL ``Dispatcher`` + ``CheckpointStore`` over bundled
``services/loop-engine/graphs/*.json``, and REAL ``StepTimingStore`` — zero mocked dispatch
proof for end-to-end execution!
"""

from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Any

import pytest

from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import Dispatcher
from loop_engine.step_timing import StepTimingStore
from loop_engine.trigger_bus import TriggerBus, TriggerBusInvalid
from loop_engine.trigger_subscribers import (
    PRODUCTION_EVENT_TYPES,
    PRODUCTION_SUBSCRIPTIONS,
    SubscriptionSpec,
    TriggerSubscriberManager,
    build_graph_inputs,
    build_run_id,
    register_production_subscribers,
)

GRAPHS_DIR = Path(__file__).resolve().parent.parent / "graphs"


def _make_live_stack(tmp_path: Path, *, max_concurrent: int = 4):
    bus = TriggerBus(tmp_path / "triggers.sqlite")
    ckpt_path = tmp_path / "checkpoints.sqlite"
    timing = StepTimingStore(tmp_path / "timings.sqlite")
    dispatcher = Dispatcher(
        lambda: CheckpointStore(ckpt_path),
        GRAPHS_DIR,
        max_concurrent=max_concurrent,
    )
    return bus, ckpt_path, timing, dispatcher


def test_production_registration_binds_all_five_events_and_is_idempotent(tmp_path: Path) -> None:
    bus, ckpt_path, timing, dispatcher = _make_live_stack(tmp_path)
    try:
        mgr = register_production_subscribers(
            bus,
            dispatcher=dispatcher,
            timing_store=timing,
            max_concurrent=4,
        )
        # Calling register_all() again must NOT duplicate callbacks on TriggerBus.
        second = mgr.register_all()
        assert len(second) == 5

        listing = mgr.list_subscriptions()
        assert listing["count"] == 5
        assert listing["max_concurrent"] == 4
        assert listing["in_flight"] == 0
        assert {s["event_type"] for s in listing["subscriptions"]} == set(PRODUCTION_EVENT_TYPES)
        assert all(s["registered"] is True for s in listing["subscriptions"])
        for spec in PRODUCTION_SUBSCRIPTIONS:
            assert (GRAPHS_DIR / spec.graph).is_file(), f"Missing bundled graph {spec.graph}"
    finally:
        dispatcher.join(timeout=5.0)
        bus.close()
        timing.close()


def test_real_end_to_end_test_fire_dispatches_graph_and_records_timing_span(tmp_path: Path) -> None:
    bus, ckpt_path, timing, dispatcher = _make_live_stack(tmp_path)
    try:
        mgr = register_production_subscribers(
            bus,
            dispatcher=dispatcher,
            timing_store=timing,
            max_concurrent=4,
        )

        # Fire a real production event through TriggerBus -> Subscriber -> Dispatcher -> CheckpointStore.
        res = mgr.test_fire(
            "pr.merged",
            {"repo": "central-hub-app", "pr_number": 204, "sha": "deadbeef1234"},
            actor="ci-bot",
        )
        assert res["event_type"] == "pr.merged"
        assert res["event_id"].startswith("tevt-")
        assert res["event"]["dispatched_subscribers"] == 1
        assert res["event"]["failed_subscribers"] == 0
        assert res["matched_subscriptions"] == ["sub-pr-merged"]
        assert res["dispatched_count"] == 1
        assert res["deduplicated_count"] == 0
        assert res["failed_count"] == 0

        dispatch = res["dispatches"][0]
        assert dispatch["status"] == "dispatched"
        assert dispatch["graph"] == "pr-review-loop.json"
        assert dispatch["run_id"].startswith("trig-sub-pr-merged-")
        assert dispatch["span_id"] is not None
        assert dispatch["duration_ms"] >= 0

        # Wait for the real background graph thread to settle and verify real CheckpointStore row!
        dispatcher.join(timeout=10.0)
        store = CheckpointStore(ckpt_path)
        try:
            run = store.get_run(dispatch["run_id"])
            assert run is not None
            assert run.graph_id == "pr-review-loop/v1"
            assert run.inputs["repo"] == "central-hub-app"
            assert run.inputs["pr_number"] == "204"
            assert run.inputs["trigger_event_id"] == res["event_id"]
        finally:
            store.close()

        # Verify real timing span recorded in StepTimingStore!
        summary = timing.get_summary(run_id=dispatch["run_id"])
        assert summary["measured_spans"] == 1
        assert summary["by_category"]["ci"]["span_count"] == 1

        # Verify event persisted in TriggerBus history too.
        recent_events = bus.list_recent(event_type="pr.merged", limit=5)
        assert recent_events["count"] == 1
        assert recent_events["events"][0]["event_id"] == res["event_id"]
    finally:
        dispatcher.join(timeout=5.0)
        bus.close()
        timing.close()


def test_all_five_production_events_dispatch_real_bundled_graphs(tmp_path: Path) -> None:
    bus, ckpt_path, timing, dispatcher = _make_live_stack(tmp_path, max_concurrent=8)
    try:
        mgr = register_production_subscribers(
            bus,
            dispatcher=dispatcher,
            timing_store=timing,
            max_concurrent=4,
        )
        run_ids: list[str] = []
        for idx, ev_type in enumerate(PRODUCTION_EVENT_TYPES):
            out = mgr.test_fire(ev_type, {"seq": idx, "source": "w54-smoke"}, actor="smoke-tester")
            assert out["dispatched_count"] == 1, f"{ev_type} failed: {out}"
            run_ids.append(out["dispatches"][0]["run_id"])

        dispatcher.join(timeout=15.0)
        store = CheckpointStore(ckpt_path)
        try:
            for rid in run_ids:
                assert store.get_run(rid) is not None, f"Missing checkpoint row for {rid}"
        finally:
            store.close()

        listing = mgr.list_subscriptions()
        assert listing["totals"]["dispatched"] == 5
        assert listing["totals"]["failed"] == 0
        assert len(listing["recent_dispatches"]) == 5
    finally:
        dispatcher.join(timeout=5.0)
        bus.close()
        timing.close()


def test_idempotent_deduplication_by_event_id_and_idempotency_key(tmp_path: Path) -> None:
    bus = TriggerBus(tmp_path / "triggers.sqlite")
    dispatched_calls: list[dict[str, Any]] = []

    def fake_dispatch(body: dict[str, Any], actor: str | None) -> dict[str, Any]:
        dispatched_calls.append(body)
        return {"run_id": body["run_id"], "graph_id": body["graph"], "status": "RUNNING"}

    try:
        mgr = register_production_subscribers(bus, dispatch_fn=fake_dispatch)
        spec = PRODUCTION_SUBSCRIPTIONS[0]

        # 1. Replaying the exact same event_id directly is deduplicated.
        rec = {"event_id": "tevt-fixed-0001", "event_type": "pr.merged", "payload": {"pr": 1}, "actor": "bot"}
        first = mgr.handle_event(spec, rec)
        second = mgr.handle_event(spec, rec)
        assert first["status"] == "dispatched"
        assert first["deduplicated"] is False
        assert second["status"] == "deduplicated"
        assert second["deduplicated"] is True
        assert second["run_id"] == first["run_id"]
        assert len(dispatched_calls) == 1

        # 2. Two separate bus events with the same idempotency_key only dispatch once.
        r1 = mgr.test_fire("signal.created", {"title": "New signal"}, idempotency_key="sig-42")
        r2 = mgr.test_fire("signal.created", {"title": "New signal"}, idempotency_key="sig-42")
        assert r1["dispatched_count"] == 1
        assert r2["dispatched_count"] == 0
        assert r2["deduplicated_count"] == 1
        assert r2["dispatches"][0]["run_id"] == r1["dispatches"][0]["run_id"]
        assert len(dispatched_calls) == 2  # 1 from pr.merged + 1 from signal.created
    finally:
        bus.close()


def test_bounded_concurrency_throttles_excess_without_poisoning_dedup(tmp_path: Path) -> None:
    bus = TriggerBus(tmp_path / "triggers.sqlite")
    entered = threading.Event()
    release = threading.Event()
    active_count = 0
    peak_active = 0
    lock = threading.Lock()

    def slow_dispatch(body: dict[str, Any], actor: str | None) -> dict[str, Any]:
        nonlocal active_count, peak_active
        with lock:
            active_count += 1
            peak_active = max(peak_active, active_count)
            if active_count >= 2:
                entered.set()
        release.wait(timeout=5.0)
        with lock:
            active_count -= 1
        return {"run_id": body["run_id"], "graph_id": body["graph"], "status": "RUNNING"}

    try:
        mgr = register_production_subscribers(bus, dispatch_fn=slow_dispatch, max_concurrent=2)
        results: list[dict[str, Any]] = []

        def worker(idx: int) -> None:
            res = mgr.test_fire("pack.degraded", {"pack": f"p-{idx}"}, idempotency_key=f"deg-{idx}")
            results.append(res)

        t1 = threading.Thread(target=worker, args=(1,))
        t2 = threading.Thread(target=worker, args=(2,))
        t1.start()
        t2.start()
        assert entered.wait(timeout=3.0), "Expected 2 concurrent dispatches in flight"

        # 3rd concurrent event must be cleanly throttled!
        throttled = mgr.test_fire("pack.degraded", {"pack": "p-3"}, idempotency_key="deg-3")
        assert throttled["throttled_count"] == 1
        assert throttled["dispatched_count"] == 0
        assert throttled["dispatches"][0]["status"] == "throttled"

        release.set()
        t1.join(timeout=5.0)
        t2.join(timeout=5.0)
        assert peak_active == 2

        # Retrying the previously throttled idempotency_key MUST succeed (not poisoned in dedup cache!).
        retried = mgr.test_fire("pack.degraded", {"pack": "p-3"}, idempotency_key="deg-3")
        assert retried["dispatched_count"] == 1
        assert retried["throttled_count"] == 0
    finally:
        release.set()
        bus.close()


def test_dispatch_failure_is_isolated_scrubbed_and_recorded(tmp_path: Path) -> None:
    bus = TriggerBus(tmp_path / "triggers.sqlite")
    timing = StepTimingStore(tmp_path / "timings.sqlite")

    def failing_dispatch(body: dict[str, Any], actor: str | None) -> dict[str, Any]:
        raise RuntimeError("upstream rejected token sk-secretvalue12345678901234 for user@example.com")

    try:
        mgr = register_production_subscribers(bus, dispatch_fn=failing_dispatch, timing_store=timing)
        res = mgr.test_fire("trust.expired", {"subsystem": "hub-brain"})
        assert res["failed_count"] == 1
        assert res["dispatched_count"] == 0
        err = res["dispatches"][0]["error"]
        assert "sk-secretvalue" not in err
        assert "user@example.com" not in err
        assert "[REDACTED]" in err

        # Failure also recorded a timing span without crashing bus.emit.
        assert res["event"]["failed_subscribers"] == 0
        assert timing.get_summary()["measured_spans"] == 1

        # Filter subscriptions by event_type works.
        filtered = mgr.list_subscriptions(event_type="trust.expired")
        assert filtered["count"] == 1
        assert filtered["subscriptions"][0]["failed_count"] == 1
    finally:
        bus.close()
        timing.close()


def test_input_sanitization_and_validation_guards(tmp_path: Path) -> None:
    bus = TriggerBus(tmp_path / "triggers.sqlite")
    try:
        mgr = TriggerSubscriberManager(bus)
        with pytest.raises(TriggerBusInvalid):
            mgr.test_fire("INVALID EVENT TYPE!")
        with pytest.raises(TriggerBusInvalid):
            mgr.test_fire("pr.merged", "not-a-dict")  # type: ignore[arg-type]

        spec = PRODUCTION_SUBSCRIPTIONS[0]
        inputs = build_graph_inputs(
            spec,
            {
                "event_id": "tevt-123",
                "event_type": "pr.merged",
                "actor": "alice",
                "payload": {
                    "Valid-Key": "Bearer supersecretvalue123",
                    "count": 42,
                    "flag": True,
                    "nested": {"a": 1},
                },
            },
        )
        assert inputs["trigger_event_id"] == "tevt-123"
        assert inputs["count"] == "42"
        assert inputs["flag"] == "true"
        assert "supersecretvalue123" not in inputs["valid_key"]
        assert build_run_id("sub-pr-merged", "evt:tevt-123") == build_run_id("sub-pr-merged", "evt:tevt-123")

        # Dynamic custom subscription works cleanly.
        custom = SubscriptionSpec(
            subscription_id="sub-custom-wave",
            event_type="wave.completed",
            graph="zeroshot-loop.json",
            description="Custom wave completion trigger",
        )
        added = mgr.register_subscription(custom)
        assert added["subscription_id"] == "sub-custom-wave"
    finally:
        bus.close()
