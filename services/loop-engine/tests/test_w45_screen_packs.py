"""Unit tests for W45 SPEC-0087 core slots and strict-FOSS screen provider packs."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

SRC_ROOT = Path(__file__).resolve().parents[1] / "src"
REPO_ROOT = Path(__file__).resolve().parents[3]
PACKS_DIR = REPO_ROOT / "packs"
if str(SRC_ROOT) not in sys.path:
    sys.path.insert(0, str(SRC_ROOT))

from loop_engine import pack_probes  # noqa: E402
from loop_engine.packs import (  # noqa: E402
    CORE_SLOTS,
    PackValidationError,
    list_packs,
    list_packs_by_slot,
    validate_pack,
)

EXPECTED_SCREEN_PACKS = {
    "ttyd-terminal": "MIT",
    "neko-browser": "Apache-2.0",
    "novnc-desktop": "MPL-2.0",
}


def _minimal_pack(**overrides):
    base = {
        "schema_version": "1",
        "id": "sample-pack",
        "name": "Sample Pack",
        "version": "1.0.0",
        "license": "MIT",
        "description": "Minimal valid pack for slot testing.",
        "connector": {
            "mode": "connect-existing",
            "read_only": True,
            "probe": {"type": "http"},
            "auth": {"type": "none"},
            "actions": [],
        },
        "widgets": [],
    }
    base.update(overrides)
    return base


def test_core_slots_accept_all_four_values_and_reject_invalid():
    expected = {"compute-provider", "screen-provider", "browser-zone", "identity-zone"}
    assert CORE_SLOTS == expected
    for slot in expected:
        validated = validate_pack(_minimal_pack(core_slot=slot, trust_zone="zone-1-agent-box"))
        assert validated["core_slot"] == slot
        assert validated["trust_zone"] == "zone-1-agent-box"

    with pytest.raises(PackValidationError, match="core_slot"):
        validate_pack(_minimal_pack(core_slot="invalid-slot"))

    with pytest.raises(PackValidationError, match="trust_zone"):
        validate_pack(_minimal_pack(trust_zone="   "))

    with pytest.raises(PackValidationError, match="core_slot"):
        list_packs_by_slot("invalid-slot", packs_dir=PACKS_DIR)


def test_screen_provider_packs_valid_and_strict_foss():
    all_packs = {p["id"]: p for p in list_packs(PACKS_DIR)}
    for pack_id, expected_license in EXPECTED_SCREEN_PACKS.items():
        assert pack_id in all_packs, f"missing pack {pack_id}"
        pack = all_packs[pack_id]
        assert pack["license"] == expected_license
        assert pack["core_slot"] == "screen-provider"
        assert pack["trust_zone"] == "zone-1-agent-box"


def test_list_packs_by_slot_returns_all_three_screen_providers():
    screen_packs = list_packs_by_slot("screen-provider", packs_dir=PACKS_DIR)
    assert [p["id"] for p in screen_packs] == sorted(EXPECTED_SCREEN_PACKS.keys())


def test_tech_tree_registers_screen_provider_packs():
    tree = json.loads((PACKS_DIR / "tech-tree.json").read_text(encoding="utf-8"))
    node_pack_ids = {n["pack_id"] for n in tree["nodes"]}
    for pack_id in EXPECTED_SCREEN_PACKS:
        assert pack_id in node_pack_ids
    valid_pack_ids = {p["id"] for p in list_packs(PACKS_DIR)}
    assert node_pack_ids <= valid_pack_ids


def test_pack_probes_report_unconfigured_when_env_unset(monkeypatch):
    for env_var in ("TTYD_URL", "NEKO_URL", "NOVNC_URL"):
        monkeypatch.delenv(env_var, raising=False)
    monkeypatch.setattr(pack_probes.shutil, "which", lambda _name: None)

    for pack_id in EXPECTED_SCREEN_PACKS:
        assert pack_id in pack_probes.PACK_IDS
        assert pack_id in pack_probes.PROBES
        result = pack_probes.PROBES[pack_id](1.0)
        assert result["pack_id"] == pack_id
        assert result["status"] == "unconfigured"
