#!/usr/bin/env python3
"""Copy loop-engine's bundled loop graphs into the web app as drawings (spec 0053).

    python3 -I scripts/sync_bundled_graphs.py           # write services/web/src/lib/bundled-graphs.json
    python3 -I scripts/sync_bundled_graphs.py --check   # exit 1 when that file differs from the graphs

The web app never reads loop-engine's files (AGENTS.md rule 9), so /harness and /runs draw the bundled graphs from their
own copy: each services/loop-engine/graphs/*.json kept to the fields loop-engine's GET /graphs/<name> answers (the
graph's id, format, description, entry, nodes, panels and edges, and a worker's or judge's model alias, never its
connection), in file-name order. CI's docs job runs --check, so a graph changed without this copy fails. Standard
library only.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GRAPHS = ROOT / "services/loop-engine/graphs"
OUT = ROOT / "services/web/src/lib/bundled-graphs.json"
FORMAT = "central-hub-bundled-graphs/v1"
# loop-engine's dispatch.py NODE_FIELDS and PANEL_FIELDS: what GET /graphs/<name> keeps of a node and a panel.
NODE_FIELDS = ("id", "kind", "description", "check", "criteria", "question", "deadline_days", "action", "reason",
               "condition", "agent", "engine")
PANEL_FIELDS = ("id", "description", "judges", "join", "quorum")


def pick(item: dict, keys: tuple[str, ...]) -> dict:
    out = {k: item[k] for k in keys if k in item}
    if isinstance(item.get("runner"), dict) and "model" in item["runner"]:
        out["model"] = item["runner"]["model"]
    return out


def drawing(path: Path) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    edges = [{"from": e["from"], "to": e["to"], "on": e.get("on"), **pick(e, ("max_rounds", "on_exhausted"))}
             for e in data["edges"]]
    out = {"name": path.name, "valid": True, "id": data["graph"], "format": data["format"], "entry": data["entry"],
           "max_rounds": max((e.get("max_rounds", 0) for e in data["edges"]), default=0),
           "nodes": [pick(n, NODE_FIELDS) for n in data["nodes"]],
           "panels": [pick(p, PANEL_FIELDS) for p in data.get("panels", [])], "edges": edges}
    if data.get("description"):
        out["description"] = data["description"]
    return out


def build() -> str:
    graphs = [drawing(p) for p in sorted(GRAPHS.glob("*.json"))]
    return json.dumps({"format": FORMAT, "source": "services/loop-engine/graphs", "graphs": graphs},
                      indent=1, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--check", action="store_true", help="compare, never write; exit 1 when they differ")
    args = parser.parse_args(argv)
    text = build()
    if args.check:
        same = OUT.is_file() and OUT.read_text(encoding="utf-8") == text
        if not same:
            print(f"{OUT.relative_to(ROOT)} is not the graphs' copy: run python3 -I scripts/sync_bundled_graphs.py",
                  file=sys.stderr)
        return 0 if same else 1
    OUT.write_text(text, encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(json.loads(text)['graphs'])} graphs")
    return 0


if __name__ == "__main__":
    sys.exit(main())
