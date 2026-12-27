"""Tests for the declarative 4X/ATM pack tech tree and API endpoint."""

from __future__ import annotations

from pathlib import Path

import pytest

from loop_engine.packs import list_packs
from loop_engine.tech_tree import TechTreeError, evaluate_tech_tree, load_tech_tree


def _repo_packs_dir() -> Path:
    return Path(__file__).resolve().parents[3] / "packs"


def test_repo_tech_tree_matches_all_19_real_packs() -> None:
    packs_dir = _repo_packs_dir()
    tree = load_tech_tree(packs_dir)
    assert tree["schema_version"] == "1"
    assert len(tree["tiers"]) == 4

    real_pack_ids = {p["id"] for p in list_packs(packs_dir)}
    node_pack_ids = {n["pack_id"] for n in tree["nodes"]}
    assert len(real_pack_ids) == 19
    assert node_pack_ids == real_pack_ids


def test_evaluate_tech_tree_caps_next_available_at_two() -> None:
    packs_dir = _repo_packs_dir()
    result = evaluate_tech_tree(packs_dir, installed_pack_ids=set())
    assert result["counts"]["unlocked"] == 0
    assert result["counts"]["next_available"] == 2
    assert len(result["next_available"]) == 2
    assert all(n["tier"] == 0 for n in result["next_available"])


def test_evaluate_tech_tree_unlocks_next_tier_after_prereqs() -> None:
    packs_dir = _repo_packs_dir()
    result = evaluate_tech_tree(
        packs_dir,
        installed_pack_ids={"docker", "local-gpu", "obsidian-notebook", "tailscale-dns"},
    )
    assert result["counts"]["unlocked"] == 4
    assert result["counts"]["next_available"] == 2
    next_ids = [n["id"] for n in result["next_available"]]
    assert all(nid in {"github", "keycloak", "memory-providers", "proxmox"} for nid in next_ids)


def test_load_tech_tree_rejects_unknown_prerequisite(tmp_path: Path) -> None:
    bad = tmp_path / "tech-tree.json"
    bad.write_text(
        '{"schema_version":"1","tiers":[{"id":"t0","order":0,"title":"T0"}],'
        '"nodes":[{"id":"a","pack_id":"a","tier":0,"title":"A","requires":["missing"]}]}',
        encoding="utf-8",
    )
    with pytest.raises(TechTreeError, match="unknown node"):
        load_tech_tree(tmp_path)


def test_evaluate_tech_tree_defaults_to_empty_connected_set() -> None:
    packs_dir = _repo_packs_dir()
    result = evaluate_tech_tree(packs_dir)
    assert result["counts"]["unlocked"] == 0
    assert result["counts"]["next_available"] == 2
    assert all(n["tier"] == 0 for n in result["next_available"])


def test_load_tech_tree_rejects_unhashable_tier_type(tmp_path: Path) -> None:
    bad = tmp_path / "tech-tree.json"
    bad.write_text(
        '{"schema_version":"1","tiers":[{"id":"t0","order":0,"title":"T0"}],'
        '"nodes":[{"id":"a","pack_id":"a","tier":[0],"title":"A","requires":[]}]}',
        encoding="utf-8",
    )
    with pytest.raises(TechTreeError, match="unknown tier"):
        load_tech_tree(tmp_path)
