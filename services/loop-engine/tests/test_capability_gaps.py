"""Tests for Rule-of-3 Capability-Gap Logger (RB-0314 / SPEC-0108)."""

from __future__ import annotations

import pytest

from loop_engine.capability_gaps import (
    CapabilityGapInvalid,
    CapabilityGapStore,
    normalize_signature,
    scrub_secrets,
)


class _FakeIntakeStore:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    def submit(self, payload: dict, *, actor: str | None = None) -> dict:
        self.calls.append({"payload": payload, "actor": actor})
        return {"item": {"intake_id": f"intk-fake-{len(self.calls)}"}}


def test_normalize_signature():
    assert normalize_signature("  Playwright: Screenshot / Diff! ") == "playwright-screenshot-diff"
    long_cap = "cap " * 60
    sig = normalize_signature(long_cap)
    assert len(sig) <= 128
    with pytest.raises(CapabilityGapInvalid):
        normalize_signature("!!!")


def test_scrub_secrets():
    raw = "token=sk-1234567890abcdef and ghp_abcdefghijklmnopqrstuvwxyz1234"
    cleaned = scrub_secrets(raw)
    assert "sk-1234567890abcdef" not in cleaned
    assert "ghp_abcdefghijklmnopqrstuvwxyz1234" not in cleaned
    assert "[redacted]" in cleaned


def test_rule_of_three_promotes_exactly_once(tmp_path):
    store = CapabilityGapStore(tmp_path / "gaps.sqlite")
    intake = _FakeIntakeStore()
    try:
        r1 = store.report_gap(
            {"capability": "Box Exec Tail", "context": "hit 1", "source_harness": "codex"},
            actor="mcp:alice",
            intake_store=intake,
        )
        assert r1["hit_count"] == 1
        assert r1["promoted_to_intake"] is False
        assert r1["newly_promoted"] is False
        assert len(intake.calls) == 0

        r2 = store.report_gap(
            {"capability": "box exec: tail", "context": "hit 2", "source_harness": "claude"},
            actor="mcp:alice",
            intake_store=intake,
        )
        assert r2["hit_count"] == 2
        assert r2["signature"] == r1["signature"]
        assert r2["promoted_to_intake"] is False
        assert len(intake.calls) == 0

        r3 = store.report_gap(
            {
                "capability": "BOX_EXEC_TAIL",
                "context": "hit 3 with sk-1234567890abcdef1234",
                "source_harness": "agy",
                "suggested_solution": "add box_exec tail helper",
            },
            actor="mcp:alice",
            intake_store=intake,
        )
        assert r3["hit_count"] == 3
        assert r3["promoted_to_intake"] is True
        assert r3["newly_promoted"] is True
        assert r3["intake_id"] == "intk-fake-1"
        assert len(intake.calls) == 1
        assert "sk-1234567890abcdef1234" not in intake.calls[0]["payload"]["prompt"]

        r4 = store.report_gap(
            {"capability": "box exec tail", "context": "hit 4", "source_harness": "agy"},
            actor="mcp:bob",
            intake_store=intake,
        )
        assert r4["hit_count"] == 4
        assert r4["promoted_to_intake"] is True
        assert r4["newly_promoted"] is False
        assert r4["intake_id"] == "intk-fake-1"
        assert len(intake.calls) == 1

        listed = store.list_gaps(promoted_only=True)
        assert listed["total"] == 1
        assert listed["promoted_count"] == 1
        assert len(listed["gaps"]) == 1
    finally:
        store.close()


def test_rule_of_three_without_intake_store_defers_cleanly(tmp_path):
    store = CapabilityGapStore(tmp_path / "gaps.sqlite")
    try:
        for i in range(3):
            res = store.report_gap({"capability": "diff tool", "context": f"sample {i}"})
        assert res["hit_count"] == 3
        assert res["promoted_to_intake"] is False
        assert res["newly_promoted"] is False
        assert res["intake_id"] is None
        assert res["promotion_note"] == "deferred_no_intake_store"
    finally:
        store.close()


def test_samples_capped_at_five(tmp_path):
    store = CapabilityGapStore(tmp_path / "gaps.sqlite")
    try:
        for i in range(8):
            res = store.report_gap({"capability": "sample cap", "context": f"ctx-{i}"})
        assert res["hit_count"] == 8
        assert len(res["samples"]) == 5
        assert [s["context"] for s in res["samples"]] == [f"ctx-{i}" for i in range(3, 8)]
    finally:
        store.close()
