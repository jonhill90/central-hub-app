"""Spec 0060: scripts/import_dictionary_visuals.py's lexer, its port of a drawing script, its paper-term matches and --check.

The notebook's scripts are private and not in this repository, so the port runs here on a small script of the same
shape; --check runs on the packs the repository holds. Standard library only:
python3 -m unittest discover -s scripts -p 'test_*.py'.
"""
from __future__ import annotations

import importlib.util
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/import_dictionary_visuals.py"
spec = importlib.util.spec_from_file_location("import_dictionary_visuals", SCRIPT)
imp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(imp)
TEN = f"{5 * 2}."

# A drawing script of the notebook's shape: a page helper per kind, two cards, comments that must go. TEN. stands for
# the private prefix, spelled at run time so this file holds no private address.
SAMPLE = r'''// Words 1 to 2: Alex's ask, see 00-inbox/00w-words/x.md
const PAGE = input?.page ?? "one";
const REDUCE = (() => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; } })();
function el(parent, tag, cls, text) { const e = parent.createEl(tag, cls ? {cls} : {}); if (text !== undefined) e.setText(String(text)); return e; }
const SRC = { A: "Alex's notes, 01-notes/01h-handbook/abc.md" };
let probe, C = null;
function rgb(name) { probe.style.color = `var(${name})`; return [1, 2, 3]; }
const W = 220, H = 80, S = 2;
function canvas(box, draw) { const cv = box.createEl("canvas"); /* a block
comment */ live.push(draw); }
function tick() { requestAnimationFrame(tick); }
function style() { document.head.createEl("style"); }
const text = (g, s, x, y, c, size = 12, font = "var(--font-monospace)") => { g.font = `${size}px ${font}`; g.fillText(s, x, y); };
const url = "https://example.org/a//b"; // a URL keeps its slashes
const re = /\/\/ not a comment/g, half = 4 / 2;
function words() {
  return [["Ping", "who has TEN.0.0.1?", (g, t) => { text(g, `src ${"TEN.0.0.2"} · ${t / 2}`, 4, 9, "#fff"); text(g, "alex was here", 4, 20, "#fff"); }],
          ["Route", "to TEN.1.2.7", (g, t) => text(g, "TEN.0.0.0/8", 1, 1, "#000")]];
}
async function render() { style(); const alex = 1; for (const [n, m, ex] of words()) canvas(el(dv.container, "div", "w5-card"), ex); tick(); }
await render();
'''.replace("TEN.", f"{5 * 2}.")


class LexerTest(unittest.TestCase):
    def test_comments_go_and_strings_regexes_and_templates_stay(self):
        out = imp.join(imp.drop_comments(imp.lex(SAMPLE)))
        self.assertNotIn("// Words 1", out)
        self.assertNotIn("a block", out)
        self.assertNotIn("keeps its slashes", out)
        self.assertIn('"https://example.org/a//b"', out)
        self.assertIn(r"/\/\/ not a comment/g", out)
        self.assertIn("half = 4 / 2", out)
        self.assertIn('`src ${"' + TEN + '0.0.2"} · ${t / 2}`', out)

    def test_top_level_declarations_are_found_whole(self):
        toks = imp.drop_comments(imp.lex(SAMPLE))
        d = imp.top_level_decls(toks)
        for name in ("REDUCE", "el", "SRC", "rgb", "canvas", "tick", "style", "text", "words", "render"):
            self.assertIn(name, d)
        a, b = d["canvas"]
        self.assertTrue(imp.join(toks[a:b]).startswith("function canvas(box, draw) {"))
        self.assertTrue(imp.join(toks[a:b]).endswith("live.push(draw); }"))


class PortTest(unittest.TestCase):
    def setUp(self):
        imp.OWNER = re.compile("alex", re.I)
        imp.OWNER_WORD = re.compile(r"\balex\b", re.I)

    def tearDown(self):
        imp.OWNER = imp.OWNER_WORD = None

    def test_page_helpers_become_stubs_and_the_drawing_code_stays(self):
        body = imp.port("sample", SAMPLE)
        self.assertIn("function canvas(box, draw) { __hub.card(box, draw, W, H); }", body)
        self.assertIn("function rgb(name) { return __hub.rgb(name); }", body)
        self.assertIn("function tick() {}", body)
        self.assertIn("function style() {}", body)
        self.assertIn("const REDUCE = false;", body)
        self.assertIn("const SRC = {};", body)
        self.assertIn('canvas(el(dv.container, "div", "w5-card"), ex)', body)
        self.assertIn(f'font = "{imp.MONO}"', body)

    def test_strings_lose_paths_private_addresses_and_the_owners_name(self):
        body = imp.port("sample", SAMPLE)
        self.assertEqual(imp.scan("sample", body), [])
        self.assertNotIn("01-notes/", body)
        self.assertIn('"who has 192.0.2.1?"', body)
        self.assertIn('${"192.0.2.2"}', body)
        self.assertIn('"to 192.0.2.7"', body)
        self.assertIn('"10/8"', body)
        self.assertIn('"the owner was here"', body)
        self.assertIn("const theOwner = 1", body)
        self.assertNotRegex(body, re.compile("alex", re.I))
        mod = imp.module("sample", body, "0" * 64)
        self.assertTrue(mod.startswith("// Spec 0060: generated"))
        self.assertIn("export default async function run(__hub: PackScope, input: { page?: string }): Promise<void> {", mod)
        self.assertTrue(mod.rstrip().endswith("}"))

    def test_a_script_without_its_canvas_helper_is_refused(self):
        with self.assertRaisesRegex(ValueError, "no top-level canvas"):
            imp.port("broken", SAMPLE.replace("function canvas(", "function kanvas("))


class MatchTest(unittest.TestCase):
    def test_a_term_matches_a_words_term_before_another_name_and_one_word_names_never(self):
        words = [
            {"word_id": 5, "term": "Context window", "aka": "the window", "draw_key": "vocabulary-words/agents#5"},
            {"word_id": 9, "term": "C4 diagram", "aka": "context, containers", "draw_key": "round-two-words/tables#9"},
            {"word_id": 12, "term": "Harness engineering", "aka": "", "draw_key": "agent-design-words/default#12"},
            {"word_id": 13, "term": "Harness engineering", "aka": "", "draw_key": "vocabulary-words/agents#13"},
            {"word_id": 1, "term": "Bento grid", "aka": "", "draw_key": "try/words#1"},
        ]
        terms = [{"id": "a", "term": "Harness Engineering", "normalized": "harness engineering"},
                 {"id": "b", "term": "context", "normalized": "context"},
                 {"id": "c", "term": "Context windows", "normalized": "context windows"},
                 {"id": "d", "term": "bento grid", "normalized": "bento grid"}]
        got = imp.pdf_matches(words, terms, {"vocabulary-words", "round-two-words", "agent-design-words"})
        self.assertEqual(got, {"a": 12, "c": 5})


class CheckTest(unittest.TestCase):
    def test_check_passes_on_the_repository_packs(self):
        r = subprocess.run([sys.executable, "-I", str(SCRIPT), "--check"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("ok: 13 ported packs and 1 drawn by hand; 1453 of 1453 words and 99 of 996 PDF terms drawn by their own routine", r.stdout)

    def test_check_fails_on_a_changed_pack_or_a_private_address(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "v"
            shutil.copytree(imp.OUT, out)
            pack = out / "packs" / "words.ts"
            pack.write_text(pack.read_text(encoding="utf-8") + f"\n// {TEN}0.0.9\n", encoding="utf-8")
            errs = imp.check_files(out)
            self.assertTrue(any("sha256" in e for e in errs), errs)
            self.assertTrue(any("10.x private address" in e for e in errs), errs)


if __name__ == "__main__":
    unittest.main()
