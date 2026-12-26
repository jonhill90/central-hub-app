"""Tests for W28-S2 end-to-end step timing telemetry and bottleneck detection."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from loop_engine import api
from loop_engine.step_timing import (
    ALLOWED_CATEGORIES,
    BOTTLENECK_THRESHOLD_PCT,
    StepTimingInvalid,
    StepTimingStore,
    validate_span_payload,
)


def test_validate_span_rejects_unknown_category() -> None:
    with pytest.raises(StepTimingInvalid, match="category"):
        validate_span_payload({"step_name": "compile", "category": "magic"})


def test_validate_span_rejects_negative_duration_or_inverted_timestamps() -> None:
    with pytest.raises(StepTimingInvalid, match="duration_ms"):
        validate_span_payload({"step_name": "compile", "category": "build", "duration_ms": -5})
    with pytest.raises(StepTimingInvalid, match="earlier"):
        validate_span_payload(
            {
                "step_name": "compile",
                "category": "build",
                "started_at": "2026-12-26T01:00:10Z",
                "ended_at": "2026-12-26T01:00:05Z",
            }
        )


def test_validate_span_honesty_open_and_unmeasured_never_coerce_to_zero() -> None:
    open_span = validate_span_payload(
        {
            "step_name": "ci_wait",
            "category": "ci",
            "started_at": "2026-12-26T01:00:00Z",
        }
    )
    assert open_span["duration_ms"] is None
    assert open_span["status"] == "in_progress"

    unmeasured = validate_span_payload({"step_name": "unknown", "category": "wait"})
    assert unmeasured["duration_ms"] is None
    assert unmeasured["status"] == "unmeasured"


def test_validate_span_computes_duration_from_timestamps() -> None:
    span = validate_span_payload(
        {
            "step_name": "build_pkg",
            "category": "build",
            "started_at": "2026-12-26T01:00:00Z",
            "ended_at": "2026-12-26T01:00:12.500Z",
        }
    )
    assert span["duration_ms"] == 12500
    assert span["status"] == "completed"


def test_store_summary_flags_bottleneck_at_40_pct_and_excludes_open_spans(tmp_path: Path) -> None:
    store = StepTimingStore(tmp_path / "timing.sqlite")
    try:
        # 5000ms build (50%), 3000ms ci (30%), 2000ms review (20%) => total 10000ms
        store.upsert_span(
            {"span_id": "s1", "run_id": "r1", "wave_id": "w28", "slice_id": "s2", "step_name": "b", "category": "build", "duration_ms": 5000}
        )
        store.upsert_span(
            {"span_id": "s2", "run_id": "r1", "wave_id": "w28", "slice_id": "s2", "step_name": "c", "category": "ci", "duration_ms": 3000}
        )
        store.upsert_span(
            {"span_id": "s3", "run_id": "r1", "wave_id": "w28", "slice_id": "s2", "step_name": "r", "category": "review", "duration_ms": 2000}
        )
        # Open span must not corrupt percentages
        store.upsert_span(
            {"span_id": "s4", "run_id": "r1", "wave_id": "w28", "slice_id": "s2", "step_name": "d", "category": "deploy", "started_at": "2026-12-26T01:00:00Z"}
        )

        summary = store.get_summary(run_id="r1", wave_id="w28", slice_id="s2")
        assert summary["total_measured_ms"] == 10000
        assert summary["measured_spans"] == 3
        assert summary["open_spans"] == 1
        assert summary["unmeasured_spans"] == 0
        assert summary["bottleneck_threshold_pct"] == BOTTLENECK_THRESHOLD_PCT
        assert summary["bottlenecks"] == ["build"]
        assert summary["by_category"]["build"]["share_pct"] == 50.0
        assert summary["by_category"]["build"]["bottleneck"] is True
        assert summary["by_category"]["ci"]["share_pct"] == 30.0
        assert summary["by_category"]["ci"]["bottleneck"] is False
        assert summary["by_category"]["deploy"]["open_span_count"] == 1
        assert summary["by_category"]["deploy"]["duration_ms"] is None
        assert summary["by_category"]["deploy"]["share_pct"] is None
        assert summary["by_category"]["deploy"]["bottleneck"] is False
        assert set(summary["by_category"].keys()) == set(ALLOWED_CATEGORIES)
    finally:
        store.close()


def test_bottleneck_uses_unrounded_share(tmp_path: Path) -> None:
    store = StepTimingStore(tmp_path / "rounding.sqlite")
    try:
        # 39995 / 100000 = 39.995% -> rounds to 40.0%, must NOT be flagged as bottleneck
        store.upsert_span({"span_id": "a", "step_name": "b", "category": "build", "duration_ms": 39995})
        store.upsert_span({"span_id": "b", "step_name": "c", "category": "ci", "duration_ms": 60005})
        summary = store.get_summary()
        assert summary["by_category"]["build"]["share_pct"] == 40.0
        assert summary["by_category"]["build"]["bottleneck"] is False
        assert summary["bottlenecks"] == ["ci"]
    finally:
        store.close()


def test_cli_step_timing_factory_wiring(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import argparse
    from loop_engine import cli

    db_path = tmp_path / "cli_timing.sqlite"
    monkeypatch.setenv("LOOP_ENGINE_STEP_TIMING_DB", str(db_path))
    factory = cli._step_timing_factory(argparse.Namespace(db=None))
    store = factory()
    try:
        store.upsert_span({"span_id": "c1", "step_name": "build", "category": "build", "duration_ms": 1200})
        assert store.get_summary()["total_measured_ms"] == 1200
    finally:
        store.close()


def test_cli_serve_passes_step_timing_factory(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from loop_engine import cli

    captured: dict = {}

    class _DummyServer:
        server_address = ("127.0.0.1", 0)

        def serve_forever(self) -> None:
            raise KeyboardInterrupt

        def server_close(self) -> None:
            pass

    def _fake_make_server(*args, **kwargs):
        captured["step_timing_factory"] = kwargs.get("step_timing_factory")
        return _DummyServer()

    cp_db = tmp_path / "cp.sqlite"
    cp_db.touch()
    monkeypatch.setenv("LOOP_ENGINE_STEP_TIMING_DB", str(tmp_path / "serve_timing.sqlite"))
    monkeypatch.setattr(api, "make_server", _fake_make_server)
    rc = cli.main(["serve", "--host", "127.0.0.1", "--port", "0", "--db", str(cp_db)])
    assert rc == 0
    assert captured.get("step_timing_factory") is not None
    store = captured["step_timing_factory"]()
    try:
        assert store.get_summary()["total_measured_ms"] == 0
    finally:
        store.close()


def test_http_timing_routes(tmp_path: Path) -> None:
    db_path = tmp_path / "http_timing.sqlite"

    def make_store() -> StepTimingStore:
        return StepTimingStore(db_path)

    server = api.make_server(
        store_factory=lambda: None,  # type: ignore[arg-type,return-value]
        host="127.0.0.1",
        port=0,
        step_timing_factory=make_store,
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        # POST valid span
        req = urllib.request.Request(
            f"{base}/api/v1/timings/span",
            data=json.dumps({"span_id": "sp1", "run_id": "r9", "step_name": "lint", "category": "ci", "duration_ms": 4000}).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            assert resp.status == 201
            body = json.loads(resp.read().decode())
            assert body["span_id"] == "sp1"
            assert body["duration_ms"] == 4000

        # POST invalid category -> 400
        bad = urllib.request.Request(
            f"{base}/api/v1/timings/span",
            data=json.dumps({"step_name": "oops", "category": "bogus"}).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with pytest.raises(urllib.error.HTTPError) as exc:
            urllib.request.urlopen(bad)
        assert exc.value.code == 400

        # GET summary
        with urllib.request.urlopen(f"{base}/api/v1/timings/summary?run_id=r9") as resp:
            assert resp.status == 200
            summary = json.loads(resp.read().decode())
            assert summary["total_measured_ms"] == 4000
            assert summary["bottlenecks"] == ["ci"]
            assert summary["by_category"]["ci"]["bottleneck"] is True
    finally:
        server.shutdown()
        server.server_close()


def test_speedrun_includes_timing_summary(tmp_path: Path) -> None:
    db_path = tmp_path / "speedrun_timing.sqlite"

    class _FakeIntake:
        def speedrun_summary(self) -> dict:
            return {"intake_count": 0}

        def close(self) -> None:
            pass

    def make_store() -> StepTimingStore:
        return StepTimingStore(db_path)

    server = api.make_server(
        store_factory=lambda: None,  # type: ignore[arg-type,return-value]
        host="127.0.0.1",
        port=0,
        intake_factory=lambda: _FakeIntake(),  # type: ignore[arg-type,return-value]
        step_timing_factory=make_store,
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        for span in (
            {"span_id": "s1", "step_name": "compile", "category": "build", "duration_ms": 6000},
            {"span_id": "s2", "step_name": "test", "category": "ci", "duration_ms": 4000},
        ):
            req = urllib.request.Request(
                f"{base}/api/v1/timings/span",
                data=json.dumps(span).encode(),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req) as resp:
                assert resp.status == 201

        with urllib.request.urlopen(f"{base}/api/v1/speedrun") as resp:
            assert resp.status == 200
            data = json.loads(resp.read().decode())
            assert data["intake_count"] == 0
            ts = data["timing_summary"]
            assert ts["total_measured_ms"] == 10000
            assert ts["bottlenecks"] == ["build", "ci"]
            assert ts["by_category"]["build"]["share_pct"] == 60.0
            assert ts["by_category"]["build"]["bottleneck"] is True
            assert ts["by_category"]["ci"]["share_pct"] == 40.0
            assert ts["by_category"]["ci"]["bottleneck"] is True
    finally:
        server.shutdown()
        server.server_close()
