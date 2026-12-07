"""Spec 0053's two copies across services, which only a repository-level check may read (AGENTS.md rule 9):

- services/web/src/lib/bundled-graphs.json is scripts/sync_bundled_graphs.py's copy of services/loop-engine/graphs;
- the web app's starter blueprints (services/web/src/lib/starter-blueprints.ts) are the planner, reviewer and builder
  loop-engine's seed-starter writes (services/loop-engine/src/loop_engine/starter_seed.py), with the same skills and tools.

Standard library only: python3 -m unittest discover -s scripts -p 'test_*.py'.
"""
from __future__ import annotations

import ast
import json
import re
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SEED = ROOT / "services/loop-engine/src/loop_engine/starter_seed.py"
BLUEPRINTS = ROOT / "services/web/src/lib/starter-blueprints.ts"
BUNDLED = ROOT / "services/web/src/lib/bundled-graphs.json"


def seed_agents() -> list[dict]:
    """starter_seed.AGENTS, read as a literal (the module imports loop-engine's package, which this check must not)."""
    tree = ast.parse(SEED.read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "AGENTS" for t in node.targets):
            return list(ast.literal_eval(node.value))
    raise AssertionError("starter_seed.py has no AGENTS literal")


def blueprints() -> list[dict]:
    """Each blueprint's id, handle, skills and tools, from the TypeScript literal."""
    text = BLUEPRINTS.read_text(encoding="utf-8")
    out = []
    for m in re.finditer(r"\{ id: '([a-z]+)', name: '[^']+', handle: '(@[a-z]+)'.*?skills: \[([^\]]*)\], tools: \[([^\]]*)\]", text, re.S):
        words = lambda s: re.findall(r"'([^']+)'", s)  # noqa: E731
        out.append({"id": m[1], "handle": m[2], "skills": words(m[3]), "tools": words(m[4])})
    return out


class BundledGraphs(unittest.TestCase):
    def test_the_web_copy_is_the_graphs(self) -> None:
        r = subprocess.run([sys.executable, "-I", str(ROOT / "scripts/sync_bundled_graphs.py"), "--check"],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_nineteen_graphs_and_no_connection(self) -> None:  # sixteen at spec 0053, nineteen since spec 0057
        data = json.loads(BUNDLED.read_text(encoding="utf-8"))
        self.assertEqual(len(data["graphs"]), len(list((ROOT / "services/loop-engine/graphs").glob("*.json"))))
        self.assertEqual(len(data["graphs"]), 19)
        text = BUNDLED.read_text(encoding="utf-8")
        self.assertNotIn('"connection"', text)
        self.assertNotIn('"connections"', text)


class StarterBlueprints(unittest.TestCase):
    def test_the_web_blueprints_are_the_seeds_agents(self) -> None:
        seeds = {a["agent_id"]: a for a in seed_agents()}
        prints = blueprints()
        # Spec 0062: six, every agent a bundled graph names.
        self.assertEqual([b["id"] for b in prints], ["planner", "reviewer", "builder", "researcher", "synthesizer", "operator"])
        self.assertEqual(sorted(seeds), sorted(b["id"] for b in prints))
        for b in prints:
            s = seeds[b["id"]]
            self.assertEqual(b["handle"], f"@{b['id']}")
            self.assertEqual(b["skills"], s["skills"], b["id"])
            self.assertEqual(b["tools"], s["tools"], b["id"])


if __name__ == "__main__":
    unittest.main()
