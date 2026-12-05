"""Spec 0042: the three copies of the pinned skills catalog are the same bytes, and the catalog holds what the pages and
loop-engine rely on. Run by CI's docs job: python3 -m unittest discover -s scripts -p 'test_*.py'."""
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COPIES = (
    ROOT / "services/loop-engine/schemas/skills_catalog.json",
    ROOT / "services/loop-engine/src/loop_engine/skills_catalog.json",
    ROOT / "services/web/src/lib/skills-catalog.json",
)
PRIVATE = re.compile(r"\b10\.\d+\.\d+\.\d+\b|\b100\.\d+\.\d+\.\d+\b|ts\.net|/Users/|/home/[a-z]", re.IGNORECASE)


class SkillsCatalogCopies(unittest.TestCase):
    def test_the_three_copies_are_byte_for_byte_the_same(self):
        first = COPIES[0].read_bytes()
        for p in COPIES[1:]:
            self.assertEqual(p.read_bytes(), first, p.relative_to(ROOT))

    def test_the_catalog_pins_44_skills_each_hashed_categorised_and_public(self):
        d = json.loads(COPIES[0].read_text(encoding="utf-8"))
        self.assertEqual(d["format"], "central-hub-skills-catalog/v1")
        self.assertEqual(d["source_repo"], "jonhill90/skills")
        self.assertEqual(d["pinned_ref"], "8f57ba5")
        self.assertTrue(d["pinned_commit"].startswith(d["pinned_ref"]))
        self.assertEqual(len(d["skills"]), 44)
        cats = {c["id"] for c in d["categories"]}
        slugs = [s["slug"] for s in d["skills"]]
        self.assertEqual(slugs, sorted(set(slugs)))
        for s in d["skills"]:
            self.assertEqual(s["id"], f"skill:{s['slug']}")
            self.assertRegex(s["sha256"], r"^[0-9a-f]{64}$")
            self.assertIn(s["category"], cats)
            self.assertTrue(1 <= len(s["description"]) <= 500)
            self.assertIsNone(PRIVATE.search(json.dumps(s)))
        self.assertEqual([p["id"] for p in d["plugins"]],
                         ["plugin:chrome-devtools", "mcp_bundle:hub-mcp", "plugin:agent-box-k8s"])


if __name__ == "__main__":
    unittest.main()
