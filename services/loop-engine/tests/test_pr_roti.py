"""Tests for passive real-PR ROTI telemetry store and HTTP endpoints (W36-S1 / SPEC-0101)."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from loop_engine.api import make_server
from loop_engine.pr_roti import PrRotiInvalid, PrRotiStore, compute_roti_score


def test_compute_roti_score_null_safe() -> None:
    assert compute_roti_score(None, 1000, 1000) is None
    assert compute_roti_score(10.0, None, 1000) is None
    assert compute_roti_score(10.0, 1000, None) is None
    # total_tokens = 2000 -> denom = 2.0 -> 10.0 / 2.0 = 5.0
    assert compute_roti_score(10.0, 1200, 800) == 5.0
    # total_tokens = 500 -> max(1, 0.5) = 1.0 -> 10.0 / 1.0 = 10.0
    assert compute_roti_score(10.0, 300, 200) == 10.0


def test_store_preserves_nulls_and_aggregates(tmp_path: Path) -> None:
    store = PrRotiStore(tmp_path / "roti.sqlite")
    try:
        r1 = store.record(
            {
                "repo": "central-hub-app",
                "pr_number": 180,
                "harness": "agy",
                "model": "gemini-helium-low",
                "effort": "low",
                "wall_seconds": 120.5,
                "input_tokens": 1500,
                "output_tokens": 500,
                "pass_at_1": True,
                "human_intervention_min": 0.0,
                "accepted_human_min_saved": 20.0,
                "memory": "fts5",
                "skills": ["prompt-context-compiler"],
            },
            actor="builder-a",
        )
        assert r1["pr_id"] == "central-hub-app#180"
        assert r1["roti_score"] == 10.0
        assert r1["skills"] == ["prompt-context-compiler"]

        # Record with missing telemetry — MUST stay None, never coerced to 0
        r2 = store.record(
            {
                "pr_id": "central-hub-app#181",
                "harness": "agy",
                "model": "gemini-helium-low",
                "effort": "low",
            }
        )
        assert r2["wall_seconds"] is None
        assert r2["input_tokens"] is None
        assert r2["output_tokens"] is None
        assert r2["pass_at_1"] is None
        assert r2["human_intervention_min"] is None
        assert r2["accepted_human_min_saved"] is None
        assert r2["roti_score"] is None

        data = store.query(harness="agy")
        assert len(data["records"]) == 2
        assert len(data["summary"]) == 1
        s = data["summary"][0]
        assert s["pr_count"] == 2
        assert s["pass_at_1_rate"] == 1.0
        assert s["avg_roti_score"] == 10.0
        assert s["avg_wall_seconds"] == 120.5
        assert s["missing_telemetry_count"] == 1
    finally:
        store.close()


def test_store_validation_rejects_bad_payloads(tmp_path: Path) -> None:
    store = PrRotiStore(tmp_path / "roti.sqlite")
    try:
        with pytest.raises(PrRotiInvalid):
            store.record({"harness": "agy", "model": "m", "effort": "low"})
        with pytest.raises(PrRotiInvalid):
            store.record(
                {
                    "pr_id": "r#1",
                    "harness": "agy",
                    "model": "m",
                    "effort": "low",
                    "input_tokens": -5,
                }
            )
        with pytest.raises(PrRotiInvalid):
            store.record(
                {
                    "pr_id": "r#2",
                    "harness": "agy",
                    "model": "m",
                    "effort": "low",
                    "pass_at_1": "yes",
                }
            )
        with pytest.raises(PrRotiInvalid):
            store.record(
                {
                    "pr_id": "r#3",
                    "harness": "agy",
                    "model": "m",
                    "effort": "low",
                    "skills": "good,bad\x00skill",
                }
            )
        with pytest.raises(PrRotiInvalid):
            store.record(
                {
                    "pr_id": "r#4",
                    "harness": "agy",
                    "model": "m",
                    "effort": "low",
                    "skills": ["x" * 129],
                }
            )
        with pytest.raises(PrRotiInvalid):
            store.record(
                {
                    "pr_id": "r#5",
                    "harness": "agy",
                    "model": "m",
                    "effort": "low",
                    "skills": [f"s{i}" for i in range(33)],
                }
            )
    finally:
        store.close()


def test_store_upsert_merges_non_null_fields(tmp_path: Path) -> None:
    store = PrRotiStore(tmp_path / "roti.sqlite")
    try:
        store.record(
            {
                "pr_id": "central-hub-app#190",
                "harness": "agy",
                "model": "gemini-helium-low",
                "effort": "low",
                "wall_seconds": 95.0,
                "input_tokens": 1000,
                "output_tokens": 1000,
                "accepted_human_min_saved": 20.0,
            }
        )
        merged = store.record(
            {
                "pr_id": "central-hub-app#190",
                "harness": "agy",
                "model": "gemini-helium-low",
                "effort": "low",
                "pass_at_1": True,
            }
        )
        assert merged["wall_seconds"] == 95.0
        assert merged["input_tokens"] == 1000
        assert merged["roti_score"] == 10.0
        assert merged["pass_at_1"] is True

        # Re-posting updated token count must recompute roti_score from merged row
        updated = store.record(
            {
                "pr_id": "central-hub-app#190",
                "harness": "agy",
                "model": "gemini-helium-low",
                "effort": "low",
                "input_tokens": 9000,
            }
        )
        assert updated["input_tokens"] == 9000
        assert updated["output_tokens"] == 1000
        assert updated["accepted_human_min_saved"] == 20.0
        assert updated["roti_score"] == 2.0

        # Posting tokens first, then minutes saved second must compute roti_score once complete
        first = store.record(
            {
                "pr_id": "central-hub-app#191",
                "harness": "agy",
                "model": "gemini-helium-low",
                "effort": "low",
                "input_tokens": 1500,
                "output_tokens": 500,
            }
        )
        assert first["roti_score"] is None
        second = store.record(
            {
                "pr_id": "central-hub-app#191",
                "harness": "agy",
                "model": "gemini-helium-low",
                "effort": "low",
                "accepted_human_min_saved": 10.0,
            }
        )
        assert second["roti_score"] == 5.0
    finally:
        store.close()


def test_http_telemetry_roti_endpoints(tmp_path: Path) -> None:
    roti_db = tmp_path / "roti.sqlite"
    server = make_server(
        store_factory=lambda: None,  # type: ignore[arg-type,return-value]
        host="127.0.0.1",
        port=0,
        pr_roti_factory=lambda: PrRotiStore(roti_db),
    )
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/v1/telemetry/roti",
            data=json.dumps(
                {
                    "pr_id": "central-hub-app#182",
                    "harness": "codex",
                    "model": "gpt-6.3-astra",
                    "effort": "low",
                    "input_tokens": 1000,
                    "output_tokens": 1000,
                    "accepted_human_min_saved": 30.0,
                    "pass_at_1": False,
                }
            ).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            assert resp.status == 201
            created = json.loads(resp.read().decode("utf-8"))
        assert created["roti_score"] == 15.0
        assert created["wall_seconds"] is None

        with urllib.request.urlopen(
            f"http://127.0.0.1:{port}/api/v1/telemetry/roti?harness=codex"
        ) as resp:
            assert resp.status == 200
            body = json.loads(resp.read().decode("utf-8"))
        assert len(body["records"]) == 1
        assert body["summary"][0]["avg_roti_score"] == 15.0
        assert body["summary"][0]["pass_at_1_rate"] == 0.0
        assert body["summary"][0]["avg_wall_seconds"] is None
        assert body["summary"][0]["missing_telemetry_count"] == 1

        # Unknown query param -> 400
        with pytest.raises(urllib.error.HTTPError) as exc:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/telemetry/roti?bogus=1")
        assert exc.value.code == 400
    finally:
        server.shutdown()
        server.server_close()
