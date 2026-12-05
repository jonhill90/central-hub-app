"""The skills and plugins marketplace (spec 0042): the pinned catalog merged with what is installed. Standard library only.

`skills_catalog.json`, beside this file, is jonhill90/skills at one commit (scripts/sync_skills_catalog.py builds it
from that commit, read-only): each skill's slug, category, first sentence and the sha256 of its SKILL.md, and the
plugins offered beside them. `schemas/skills_catalog.json` and the web app's `src/lib/skills-catalog.json` are the same
bytes (scripts/test_skills_catalog.py and CI's docs job compare them). Nothing here fetches anything: the catalog
changes only when that script is run again and its output reviewed.

`marketplace(installed)` answers every catalog item with what `loop.workbench_plugins` says of it: installed or not,
enabled or not, and whether the installed row's pinned_ref and sha256 are the catalog's (`pin_matches`). An installed
row the catalog does not name is listed too, as `listed: false`, so nothing installed is hidden.
"""

from __future__ import annotations

import functools
import json
from importlib import resources
from typing import Any, Iterable

CATALOG_FILE = "skills_catalog.json"
CATALOG_FORMAT = "central-hub-skills-catalog/v1"


@functools.lru_cache(maxsize=1)
def catalog_text() -> str:
    return resources.files(__package__).joinpath(CATALOG_FILE).read_text(encoding="utf-8")


def catalog() -> dict:
    """The pinned catalog, parsed afresh each time so no caller can change another's copy."""
    data = json.loads(catalog_text())
    if data.get("format") != CATALOG_FORMAT:
        raise ValueError("the bundled skills catalog is not central-hub-skills-catalog/v1")
    return data


def catalog_items(data: dict | None = None) -> list[dict]:
    """Every skill and plugin of the catalog as one list of marketplace items, skills first."""
    data = catalog() if data is None else data
    items = []
    for s in data["skills"]:
        items.append({
            "id": s["id"], "kind": "skill", "name": s["name"], "slug": s["slug"], "category": s["category"],
            "description": s["description"], "source_repo": data["source_repo"], "pinned_ref": data["pinned_ref"],
            "sha256": s["sha256"], "path": s["path"],
        })
    for p in data["plugins"]:
        items.append({
            "id": p["id"], "kind": p["kind"], "name": p["name"], "slug": p["id"].split(":", 1)[1],
            "category": p["category"], "description": p["description"], "source_repo": p["source_repo"],
            "pinned_ref": p["pinned_ref"], "sha256": p["sha256"], "license": p.get("license"),
        })
    return items


def marketplace(installed: Iterable[dict]) -> dict:
    """The catalog merged with the installed rows (`WorkbenchStore.list_plugins()`)."""
    data = catalog()
    rows = {r["id"]: r for r in installed}
    items = []
    for item in catalog_items(data):
        row = rows.pop(item["id"], None)
        items.append({**item, "listed": True, **_state(item, row)})
    for row in sorted(rows.values(), key=lambda r: r["id"]):
        item = {"id": row["id"], "kind": row["kind"], "name": row["name"], "slug": row["id"].split(":", 1)[1],
                "category": row["category"], "description": row["description"], "source_repo": row["source_repo"],
                "pinned_ref": row["pinned_ref"], "sha256": row["sha256"]}
        items.append({**item, "listed": False, **_state(None, row)})
    return {
        "format": data["format"], "source_repo": data["source_repo"], "pinned_ref": data["pinned_ref"],
        "pinned_commit": data["pinned_commit"], "categories": data["categories"],
        "items": items, "count": len(items),
        "skills": sum(1 for i in items if i["listed"] and i["kind"] == "skill"),
        "installed": sum(1 for i in items if i["installed"]),
        "enabled": sum(1 for i in items if i["enabled"]),
    }


def _state(item: dict | None, row: dict | None) -> dict[str, Any]:
    if row is None:
        return {"installed": False, "enabled": False, "installed_version": None, "installed_ref": None,
                "pin_matches": None}
    matches = None if item is None else (row["pinned_ref"] == item["pinned_ref"] and row["sha256"] == item["sha256"])
    return {"installed": True, "enabled": bool(row["enabled"]), "installed_version": row["version"],
            "installed_ref": row["pinned_ref"], "pin_matches": matches}
