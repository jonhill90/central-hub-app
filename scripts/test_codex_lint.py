"""Unit tests for scripts/codex_lint.py."""

from __future__ import annotations

import shutil
import tempfile
import unittest
from pathlib import Path

import codex_lint


REPO_ROOT = Path(__file__).resolve().parents[1]


class CodexLintTests(unittest.TestCase):
    def _make_copy(self) -> Path:
        tmp = Path(tempfile.mkdtemp(prefix="codex-lint-test-"))
        self.addCleanup(shutil.rmtree, tmp, True)
        for rel in (
            "CODEX.md",
            "preferences.yaml",
            "glossary.yaml",
            "AGENTS.md",
            "docs/glossary.md",
            "docs/architecture.md",
            "docs/architecture/central-hub.likec4",
            "docs/standards/0001-components.md",
            "docs/decisions/README.md",
            "services/loop-engine/src/loop_engine/glossary.py",
            "services/web/.dependency-cruiser.cjs",
            "services/loop-engine/.importlinter",
        ):
            src = REPO_ROOT / rel
            if src.is_file():
                dst = tmp / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
        for pattern in ("docs/specs/0106-*.md", "docs/decisions/0029-*.md"):
            for src in REPO_ROOT.glob(pattern):
                dst = tmp / src.relative_to(REPO_ROOT)
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
        return tmp

    def test_repo_passes(self) -> None:
        self.assertEqual(codex_lint.lint_repo(REPO_ROOT), [])

    def test_oversized_codex_fails(self) -> None:
        tmp = self._make_copy()
        codex = tmp / "CODEX.md"
        codex.write_text(codex.read_text(encoding="utf-8") + ("x" * 10_500), encoding="utf-8")
        errs = codex_lint.lint_repo(tmp)
        self.assertTrue(any("CODEX.md exceeds" in e for e in errs), errs)

    def test_oversized_preferences_slice_fails(self) -> None:
        tmp = self._make_copy()
        prefs = tmp / "preferences.yaml"
        extra = "\n  - id: like-huge\n    text: " + ("a" * 2100) + "\n    scope: global\n"
        text = prefs.read_text(encoding="utf-8").replace("dislikes:", extra + "\ndislikes:")
        prefs.write_text(text, encoding="utf-8")
        errs = codex_lint.lint_repo(tmp)
        self.assertTrue(any("active preferences slice exceeds" in e for e in errs), errs)

    def test_drifted_glossary_fails(self) -> None:
        tmp = self._make_copy()
        g = tmp / "glossary.yaml"
        g.write_text(
            g.read_text(encoding="utf-8").replace("live fact", "stale fact", 1),
            encoding="utf-8",
        )
        errs = codex_lint.lint_repo(tmp)
        self.assertTrue(any("drifted from" in e for e in errs), errs)

    def test_pop_culture_alias_fails(self) -> None:
        tmp = self._make_copy()
        codex = tmp / "CODEX.md"
        banned = "j" + "arvis"
        codex.write_text(codex.read_text(encoding="utf-8") + f"\nDo not say {banned}.\n", encoding="utf-8")
        errs = codex_lint.lint_repo(tmp)
        self.assertTrue(any("banned pop-culture alias" in e for e in errs), errs)

    def test_broken_link_fails(self) -> None:
        tmp = self._make_copy()
        codex = tmp / "CODEX.md"
        codex.write_text(
            codex.read_text(encoding="utf-8") + "\nSee [missing](docs/does-not-exist.md).\n",
            encoding="utf-8",
        )
        errs = codex_lint.lint_repo(tmp)
        self.assertTrue(any("broken relative link" in e for e in errs), errs)

    def test_d0013_leak_fails(self) -> None:
        tmp = self._make_copy()
        c4 = tmp / "docs/architecture/central-hub.likec4"
        leak_ip = "100" + ".64.1.2"
        c4.write_text(
            c4.read_text(encoding="utf-8") + f"\n// leak {leak_ip}\n",
            encoding="utf-8",
        )
        errs = codex_lint.lint_repo(tmp)
        self.assertTrue(any("D-0013 leak" in e for e in errs), errs)

    def test_d0013_rfc1918_172_leak_fails(self) -> None:
        tmp = self._make_copy()
        c4 = tmp / "docs/architecture/central-hub.likec4"
        leak_ip = "172" + ".16.0.1"
        c4.write_text(
            c4.read_text(encoding="utf-8") + f"\n// leak {leak_ip}\n",
            encoding="utf-8",
        )
        errs = codex_lint.lint_repo(tmp)
        self.assertTrue(any("172.16-31" in e for e in errs), errs)


if __name__ == "__main__":
    unittest.main()
