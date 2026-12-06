"""Spec 0055: scripts/import_dictionary_data.py's family rules, its owner-name rewrite and its --check.

The notebook's manifests are private and not in this repository, so the import runs here on two small manifests of the
same shape; --check runs on the data the repository holds. Standard library only:
python3 -m unittest discover -s scripts -p 'test_*.py'.
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/import_dictionary_data.py"
spec = importlib.util.spec_from_file_location("import_dictionary_data", SCRIPT)
imp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(imp)


def word(i: int, term: str, cat: str = "Things", definition: str = "a thing", example: str = "") -> dict:
    return {"word_id": i, "term": term, "aka": "", "category": cat, "definition": definition, "example": example,
            "draw_key": f"x/y#{i}", "source_file": "00-inbox/00w-words/some-words.md", "links": ["https://x.com/a/status/1"],
            "sources": "Seen in: @someone"}


class ImportTest(unittest.TestCase):
    def test_family_is_picked_by_keywords_with_a_stable_tie_break(self):
        self.assertEqual(imp.family("k", "Firewall rule", "Security", "blocks packets"), "security_boundary")
        self.assertEqual(imp.family("k", "Leaderboard", "", ""), "benchmark_radar")
        self.assertEqual(imp.family("k", "Zyxx", "", "", "benchmark_radar"), "benchmark_radar")
        no_hit = imp.family("k1", "Zyxx", "", "")
        self.assertIn(no_hit, imp.FAMILY_IDS)
        self.assertEqual(no_hit, imp.family("k1", "Zyxx", "", ""))

    def test_words_keep_their_fields_drop_links_and_rewrite_the_owner(self):
        imp.OWNER = __import__("re").compile(r"\bAlex\b")
        try:
            rows = imp.words_entries({"entries": [word(2, "Search fan", definition="what Alex reads"), word(1436, "Verb tag")]})
        finally:
            imp.OWNER = None
        self.assertEqual([r["word_id"] for r in rows], [2, 1436])
        self.assertEqual(set(rows[0]), {"word_id", "term", "aka", "category", "definition", "when", "visual_family", "draw_key", "source_group"})
        self.assertEqual(rows[0]["definition"], "what the owner reads")
        self.assertEqual(rows[0]["source_group"], "some-words")
        self.assertEqual(rows[1]["visual_family"], imp.X_RESEARCH)
        self.assertNotIn("x.com", json.dumps(rows))

    def test_build_writes_the_four_files_and_check_finds_drift(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "w.json").write_text(json.dumps({"schema": "w/1", "entries": [word(1, "Bento grid")]}))
            (d / "p.json").write_text(json.dumps({"schema": "p/1", "source_pdf": {"arxiv_id": "1", "title": "T", "page_count": 3, "sha256": "0" * 64},
                                                  "terms": [{"id": "pdf-a", "term": "A", "normalized": "a", "category": "metric", "pages": [3, 1, 1], "frequency": 2, "definition": "d", "context_snippet": "c"}],
                                                  "raw_normalized_tokens_index": {"zeta": [2, 1], "alpha": [3]}}))
            out = d / "out"
            args = ["--words-manifest", str(d / "w.json"), "--pdf-manifest", str(d / "p.json"), "--out", str(out)]
            # The small manifests are not the spec's counts, so the parity check fails after writing; the files are written.
            self.assertEqual(imp.main(args), 1)
            self.assertEqual(json.loads((out / "pdf-terms.json").read_text())[0]["pages"], [1, 3])
            self.assertEqual(list(json.loads((out / "pdf-vocab-index.json").read_text())), ["alpha", "zeta"])
            meta = json.loads((out / "manifest-meta.json").read_text())
            self.assertEqual((meta["words"], meta["pdf_terms"], meta["pdf_vocab_tokens"], meta["total_cards"]), (1, 1, 2, 2))
            (out / "pdf-terms.json").write_text("[]\n")
            self.assertEqual(imp.main(["--check", *args]), 1)

    def test_check_passes_on_the_repository_data(self):
        r = subprocess.run([sys.executable, "-I", str(SCRIPT), "--check"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("1453 words + 996 PDF terms = 2449 cards, 5190 PDF words indexed", r.stdout)


if __name__ == "__main__":
    unittest.main()
