"""Spec 0061: docs/reference/images/build.py's strict checker, its live counts and, since spec 0065, the brand marks it draws."""
import importlib.util
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
BUILD = ROOT / "docs" / "reference" / "images" / "build.py"


def load():
    spec = importlib.util.spec_from_file_location("reference_images_build", BUILD)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class ReferenceImagesTest(unittest.TestCase):
    def setUp(self):
        self.b = load()

    def test_check_passes_on_the_committed_svgs_and_marks(self):
        run = subprocess.run([sys.executable, "-I", str(BUILD), "--check"], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("3 SVGs and brand_marks.json match build.py", run.stdout)

    def test_every_figure_is_at_most_1000_px_wide_with_text_of_13_px_or_more_and_arrowheads(self):
        for name in ("central-hub-app-overview", "loop-engine-lifecycle", "facts-bitemporal-model"):
            svg = (BUILD.parent / f"{name}.svg").read_text()
            width = int(re.search(r'<svg [^>]*width="(\d+)"', svg).group(1))
            self.assertLessEqual(width, 1000, name)
            self.assertGreaterEqual(min(float(s) for s in re.findall(r'font-size="([0-9.]+)"', svg)), 13, name)
            for path in re.findall(r'<path [^>]*stroke-width="3.5"[^>]*>', svg):
                if "M" in path and "url(#ah-" not in path and "h30" not in path:
                    self.fail(f"{name}: a directed connector without an arrowhead: {path[:80]}")

    def test_live_counts_come_from_the_source(self):
        c = self.b.live_counts()
        graphs = list((ROOT / "services" / "loop-engine" / "graphs").glob("*.json"))
        self.assertEqual(c["graphs"], len(graphs))
        self.assertEqual(c["delivery"] + c["operational"], c["graphs"])
        server = (ROOT / "services" / "mcp" / "src" / "hub_mcp" / "server.py").read_text()
        self.assertEqual(c["tools"], len(re.findall(r"^@mcp\.tool\(\)", server, re.M)))
        self.assertEqual(c["read"] + c["admin"], c["tools"])
        self.assertEqual(c["cards"], c["words"] + c["terms"])
        svg = (BUILD.parent / "central-hub-app-overview.svg").read_text()
        self.assertIn(f"{c['graphs']} loop definitions", svg)
        self.assertIn(f"Admin-gated tools: {c['admin']}", svg)

    def test_the_checker_rejects_overflow_overlap_width_small_text_and_retired_counts(self):
        def problems(**changes):
            spec = dict(file="t.svg", title="T", size=(1000, 400), sub="s", desc="d",
                        nodes={"a": dict(x=30, y=120, w=200, h=64, t="A", s="one", glyph="doc"),
                               "b": dict(x=400, y=120, w=200, h=64, t="B", s="two", glyph="doc")},
                        edges=[("a", "R", "b", "L", "net", "", {})])
            spec.update(changes)
            out = []
            self.b.draw(spec, out)
            return out
        self.assertEqual(problems(), [])
        self.assertTrue(any("more than 1000" in p for p in problems(size=(1200, 400))))
        self.assertTrue(any("overflows" in p for p in problems(nodes={
            "a": dict(x=30, y=120, w=90, h=64, t="A very long title", glyph="doc"),
            "b": dict(x=400, y=120, w=200, h=64, t="B", glyph="doc")})))
        self.assertTrue(any("overlaps" in p for p in problems(nodes={
            "a": dict(x=30, y=120, w=200, h=64, t="A", glyph="doc"),
            "b": dict(x=100, y=130, w=200, h=64, t="B", glyph="doc")}, edges=[])))
        self.assertTrue(any("retired count" in p for p in problems(desc="hub-mcp's 14 tools")))
        self.assertTrue(any("arrowhead" in p for p in problems(nodes={
            "a": dict(x=30, y=120, w=200, h=64, t="A", glyph="doc"),
            "b": dict(x=240, y=120, w=200, h=64, t="B", glyph="doc")})))

    def test_badge_and_text_contrast_is_at_least_4_5_to_1_in_both_themes(self):
        out = []
        self.b.check_contrast(out)
        self.assertEqual(out, [])
        self.assertGreaterEqual(self.b.contrast(self.b.DARK["on-risk"], self.b.DARK["risk"]), 4.5)

    def test_brand_marks_json_matches_brand_icons_ts(self):
        self.assertEqual((BUILD.parent / "brand_marks.json").read_bytes(), self.b.marks_from_ts())
        marks = self.b.load_marks()
        for slug in ("discord", "caddy", "traefik", "ansible", "podman", "cilium", "homeassistant", "nextjs", "python"):
            self.assertEqual((marks[slug]["source"], marks[slug]["licence"]), ("simple-icons", "CC0-1.0"), slug)
        self.assertTrue(marks["antigravity"]["stroke"])

    def test_spec0065_the_drawings_carry_cc0_or_mit_brand_marks_beside_the_names(self):
        marks = self.b.load_marks()
        want = {"central-hub-app-overview": {"nextjs", "python", "mcp", "claude", "codex", "postgres", "github"},
                "loop-engine-lifecycle": {"claude", "codex", "postgres"},
                "facts-bitemporal-model": {"postgres"}}
        for name, slugs in want.items():
            svg = (BUILD.parent / f"{name}.svg").read_text()
            used = set(re.findall(r'<use href="#bm-([a-z0-9-]+)"', svg))
            self.assertEqual(used, slugs, name)
            for s in used:
                self.assertIn(marks[s]["licence"], ("CC0-1.0", "MIT"), s)
                self.assertIn(f'<symbol id="bm-{s}"', svg)
            for size in re.findall(r'<use href="#bm-[^"]+" x="[^"]+" y="[^"]+" width="([0-9.]+)"', svg):
                self.assertTrue(14 <= float(size) <= 18, size)
        out = []
        self.b.draw(dict(file="t.svg", title="T", size=(1000, 400), sub="s", desc="d",
                         nodes={"a": dict(x=30, y=120, w=200, h=64, t="A", glyph="doc", b="keycloak"),
                                "b": dict(x=400, y=120, w=200, h=64, t="B", glyph="doc", b="nosuch")}, edges=[]), out, marks)
        self.assertTrue(any("'keycloak'" in p and "not CC0-1.0 or MIT" in p for p in out), out)
        self.assertTrue(any("no mark 'nosuch'" in p for p in out), out)
        out = []
        self.b.draw(dict(file="t.svg", title="T", size=(1000, 400), sub="s", desc="d",
                         nodes={"a": dict(x=30, y=120, w=150, h=64, t="A long title", glyph="doc", b=["claude", "codex"])},
                         edges=[]), out, marks)
        self.assertTrue(any("overflows" in p for p in out), out)

if __name__ == "__main__":
    unittest.main()
