"""Tests for passive real-PR Agent Box Score ledger (W27-S4)."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from loop_engine.api import make_server
from loop_engine.box_score import BoxScoreStore
from loop_engine.checkpoint import CheckpointStore


def _base_receipt(**overrides) -> dict:
    payload = {
        "agent_id": "helium-builder",
        "config_hash": "cfg-v1",
        "task_class": "bugfix",
        "claimed_done": True,
        "verified_done": True,
        "first_pass_ci": True,
        "builder_family": "gemini",
        "verifier_family": "openai",
        "verifier_verdict": "PASS",
        "wall_clock_sec": 42.5,
        "tokens_used": 1200,
        "cost_usd": None,
    }
    payload.update(overrides)
    return payload


def _start_api(tmp_path: Path):
    ckpt_db = tmp_path / "ckpt.db"
    bs_db = tmp_path / "box_score.db"
    token = "test-bearer-token-1234567890"
    server = make_server(
        lambda: CheckpointStore(str(ckpt_db)),
        "127.0.0.1",
        0,
        token=token,
        quiet=True,
        box_score_factory=lambda: BoxScoreStore(bs_db),
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address
    return server, f"http://{host}:{port}", token


def _http_json(url: str, *, method: str = "GET", body: dict | None = None, token: str | None = None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


def test_sample_size_below_50_returns_null_pct_with_exact_counts(tmp_path: Path):
    store = BoxScoreStore(tmp_path / "bs.db")
    try:
        for i in range(49):
            store.record_receipt(_base_receipt(first_pass_ci=(i % 2 == 0)))
        res = store.get_box_scores(agent_id="helium-builder", task_class="bugfix")
        assert res["count"] == 1
        bucket = res["buckets"][0]
        assert bucket["sample_size"] == 49
        assert bucket["claimed_done_count"] == 49
        assert bucket["verified_done_count"] == 49
        assert bucket["first_pass_ci_count"] == 25
        assert bucket["verifier_pass_count"] == 49
        assert bucket["first_pass_ci_pct"] is None
        assert bucket["verifier_pass_pct"] is None
    finally:
        store.close()


def test_sample_size_at_least_50_computes_accurate_pct(tmp_path: Path):
    store = BoxScoreStore(tmp_path / "bs.db")
    try:
        for i in range(50):
            ci_ok = i < 40  # 80.0%
            verdict = "PASS" if i < 45 else "FAIL"  # 90.0%
            store.record_receipt(_base_receipt(first_pass_ci=ci_ok, verifier_verdict=verdict))
        bucket = store.get_box_scores()["buckets"][0]
        assert bucket["sample_size"] == 50
        assert bucket["first_pass_ci_pct"] == 80.0
        assert bucket["verifier_pass_pct"] == 90.0
    finally:
        store.close()


def test_cost_usd_stays_null_when_unreported(tmp_path: Path):
    store = BoxScoreStore(tmp_path / "bs.db")
    try:
        rec = store.record_receipt(_base_receipt(cost_usd=None, tokens_used=None))
        assert rec["receipt"]["cost_usd"] is None
        assert rec["receipt"]["tokens_used"] is None
        bucket = rec["bucket"]
        assert bucket["total_cost_usd"] is None
        assert bucket["avg_cost_usd"] is None
        assert bucket["cost_reported_count"] == 0
        assert bucket["total_tokens_used"] is None
        assert bucket["tokens_reported_count"] == 0

        # Adding a reported cost computes aggregates over reported rows only.
        store.record_receipt(_base_receipt(cost_usd=0.25, tokens_used=500))
        bucket2 = store.get_box_scores()["buckets"][0]
        assert bucket2["total_cost_usd"] == 0.25
        assert bucket2["avg_cost_usd"] == 0.25
        assert bucket2["cost_reported_count"] == 1
        assert bucket2["total_tokens_used"] == 500
        assert bucket2["tokens_reported_count"] == 1
    finally:
        store.close()


def test_config_hash_change_marks_prior_buckets_stale(tmp_path: Path):
    store = BoxScoreStore(tmp_path / "bs.db")
    try:
        store.record_receipt(_base_receipt(config_hash="cfg-v1"))
        store.record_receipt(_base_receipt(config_hash="cfg-v2"))
        store.record_receipt(_base_receipt(config_hash="cfg-v3"))

        all_buckets = store.get_box_scores(include_stale=True)["buckets"]
        by_hash = {b["config_hash"]: b for b in all_buckets}
        assert by_hash["cfg-v3"]["stale"] is False
        assert by_hash["cfg-v2"]["stale"] is True
        assert by_hash["cfg-v1"]["stale"] is True

        fresh_only = store.get_box_scores(include_stale=False)["buckets"]
        assert [b["config_hash"] for b in fresh_only] == ["cfg-v3"]
    finally:
        store.close()


def test_same_family_self_verification_rejected(tmp_path: Path):
    store = BoxScoreStore(tmp_path / "bs.db")
    try:
        with pytest.raises(ValueError, match="same-family self-verification rejected"):
            store.record_receipt(_base_receipt(builder_family="Gemini", verifier_family=" gemini "))
    finally:
        store.close()


def test_api_receipts_run_and_box_score_roundtrip(tmp_path: Path):
    server, base_url, token = _start_api(tmp_path)
    try:
        # Same-family guard returns HTTP 422
        status, err = _http_json(
            f"{base_url}/api/v1/receipts/run",
            method="POST",
            body=_base_receipt(builder_family="openai", verifier_family="OpenAI"),
            token=token,
        )
        assert status == 422
        assert "same-family" in err["error"]

        # Valid receipt v1 then v2
        s1, r1 = _http_json(
            f"{base_url}/api/v1/receipts/run",
            method="POST",
            body=_base_receipt(config_hash="h1", cost_usd=None),
            token=token,
        )
        assert s1 == 201
        assert r1["receipt"]["cost_usd"] is None
        assert r1["bucket"]["first_pass_ci_pct"] is None

        s2, _ = _http_json(
            f"{base_url}/api/v1/receipts/run",
            method="POST",
            body=_base_receipt(config_hash="h2", cost_usd=0.1),
            token=token,
        )
        assert s2 == 201

        s3, res = _http_json(
            f"{base_url}/api/v1/agents/box-score?agent_id=helium-builder&include_stale=true",
            token=token,
        )
        assert s3 == 200
        assert res["count"] == 2
        by_hash = {b["config_hash"]: b for b in res["buckets"]}
        assert by_hash["h1"]["stale"] is True
        assert by_hash["h1"]["total_cost_usd"] is None
        assert by_hash["h2"]["stale"] is False
        assert by_hash["h2"]["total_cost_usd"] == 0.1

        s4, fresh = _http_json(
            f"{base_url}/api/v1/agents/box-score?agent_id=helium-builder&include_stale=false",
            token=token,
        )
        assert s4 == 200
        assert fresh["count"] == 1
        assert fresh["buckets"][0]["config_hash"] == "h2"
    finally:
        server.shutdown()
        server.server_close()


def test_numeric_bounds_and_overflow_rejected(tmp_path: Path):
    store = BoxScoreStore(tmp_path / "bs.db")
    try:
        for bad in (
            {"tokens_used": 1_000_000_000_001},
            {"wall_clock_sec": 31_536_001},
            {"wall_clock_sec": float("inf")},
            {"wall_clock_sec": float("nan")},
            {"wall_clock_sec": 10**400},
            {"cost_usd": 1_000_001},
            {"cost_usd": float("inf")},
            {"cost_usd": float("nan")},
            {"cost_usd": 10**400},
        ):
            with pytest.raises(ValueError):
                store.record_receipt(_base_receipt(**bad))
    finally:
        store.close()


def test_run_id_idempotent_dedupe(tmp_path: Path):
    store = BoxScoreStore(tmp_path / "bs.db")
    try:
        r1 = store.record_receipt(_base_receipt(run_id="run-abc-123"))
        r2 = store.record_receipt(_base_receipt(run_id="run-abc-123", first_pass_ci=False))
        assert r1["deduplicated"] is False
        assert r2["deduplicated"] is True
        assert r2["receipt"]["receipt_id"] == r1["receipt"]["receipt_id"]
        assert r2["bucket"]["sample_size"] == 1
    finally:
        store.close()


def test_cli_box_score_factory_wires_store(tmp_path: Path, monkeypatch):
    import argparse
    from loop_engine import cli

    db_file = tmp_path / "cli_bs.sqlite"
    monkeypatch.setenv("LOOP_ENGINE_BOX_SCORE_DB", str(db_file))
    factory = cli._box_score_factory(argparse.Namespace(db=None))
    store = factory()
    try:
        res = store.record_receipt(_base_receipt(run_id="cli-run-1"))
        assert res["bucket"]["sample_size"] == 1
    finally:
        store.close()

