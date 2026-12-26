"""Pure-stdlib loader and progression evaluator for the declarative pack tech tree."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .packs import default_packs_dir

TECH_TREE_FILENAME = "tech-tree.json"
MAX_NEXT_AVAILABLE = 2


class TechTreeError(Exception):
    """Raised when tech-tree.json is missing or fails validation."""


def load_tech_tree(packs_dir: Path | str | None = None) -> dict[str, Any]:
    """Load and validate ``packs/tech-tree.json``."""
    root = Path(packs_dir) if packs_dir is not None else default_packs_dir()
    path = root / TECH_TREE_FILENAME
    if not path.is_file():
        raise TechTreeError(f"tech tree file not found: {path.name}")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise TechTreeError(f"invalid tech tree JSON: {exc}") from exc

    if not isinstance(data, dict) or data.get("schema_version") != "1":
        raise TechTreeError("tech-tree.json must be an object with schema_version '1'")
    tiers = data.get("tiers")
    nodes = data.get("nodes")
    if not isinstance(tiers, list) or not isinstance(nodes, list):
        raise TechTreeError("tech-tree.json must define 'tiers' and 'nodes' arrays")

    tier_orders: set[int] = set()
    for t in tiers:
        if not isinstance(t, dict):
            raise TechTreeError("every tech tree tier must be an object")
        order = t.get("order")
        if isinstance(order, bool) or not isinstance(order, int):
            raise TechTreeError(f"tier order must be an integer: {order!r}")
        tier_orders.add(order)
    seen_ids: set[str] = set()
    for node in nodes:
        if not isinstance(node, dict):
            raise TechTreeError("every tech tree node must be an object")
        node_id = node.get("id")
        pack_id = node.get("pack_id")
        tier = node.get("tier")
        requires = node.get("requires", [])
        if not isinstance(node_id, str) or not node_id or node_id in seen_ids:
            raise TechTreeError(f"invalid or duplicate node id: {node_id!r}")
        if not isinstance(pack_id, str) or not pack_id:
            raise TechTreeError(f"invalid pack_id for node: {node_id!r}")
        if not isinstance(tier, int) or isinstance(tier, bool) or tier not in tier_orders:
            raise TechTreeError(f"node {node_id!r} references unknown tier: {tier!r}")
        if not isinstance(requires, list) or not all(isinstance(r, str) for r in requires):
            raise TechTreeError(f"node {node_id!r} requires must be a list of strings")
        seen_ids.add(node_id)

    for node in nodes:
        for req in node.get("requires", []):
            if req not in seen_ids:
                raise TechTreeError(f"node {node['id']!r} requires unknown node {req!r}")
    return data


def evaluate_tech_tree(
    packs_dir: Path | str | None = None,
    *,
    installed_pack_ids: set[str] | None = None,
    max_next: int = MAX_NEXT_AVAILABLE,
) -> dict[str, Any]:
    """Compute unlocked nodes and up to ``max_next`` next available nodes."""
    tree = load_tech_tree(packs_dir=packs_dir)
    if installed_pack_ids is None:
        installed: set[str] = set()
    else:
        installed = set(installed_pack_ids)

    unlocked_ids: set[str] = set()
    nodes_out: list[dict[str, Any]] = []
    for node in tree["nodes"]:
        is_unlocked = node["pack_id"] in installed
        if is_unlocked:
            unlocked_ids.add(node["id"])
        nodes_out.append({**node, "unlocked": is_unlocked})

    candidates: list[dict[str, Any]] = []
    for node in nodes_out:
        if node["unlocked"]:
            continue
        reqs = node.get("requires", [])
        if all(r in unlocked_ids for r in reqs):
            candidates.append(node)

    candidates.sort(key=lambda n: (n["tier"], n["id"]))
    next_available = candidates[:max(0, max_next)]
    next_ids = {n["id"] for n in next_available}
    for node in nodes_out:
        if node["unlocked"]:
            node["status"] = "unlocked"
        elif node["id"] in next_ids:
            node["status"] = "next_available"
        elif all(r in unlocked_ids for r in node.get("requires", [])):
            node["status"] = "available"
        else:
            node["status"] = "locked"

    return {
        "schema_version": tree["schema_version"],
        "title": tree.get("title", "Tech Tree"),
        "tiers": tree["tiers"],
        "nodes": nodes_out,
        "unlocked": [n["id"] for n in nodes_out if n["unlocked"]],
        "next_available": next_available,
        "counts": {
            "total": len(nodes_out),
            "unlocked": len(unlocked_ids),
            "next_available": len(next_available),
        },
    }
