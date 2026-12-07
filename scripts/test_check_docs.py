"""Tests for scripts/check_docs.py: it passes this repository's docs/ and fails a broken one.

Run from the repository root: python3 -m unittest discover -s scripts -p 'test_*.py'
Standard library only, like the checker.
"""
import contextlib
import io
import tempfile
import unittest
from pathlib import Path

import check_docs

REPO = Path(__file__).resolve().parent.parent

GOOD_SPEC = """---
id: SPEC-0001
kind: spec
title: A good spec
status: proposed
created: 2026-12-01
updated: 2026-12-02
---
# Spec 0001: a good spec

## Context

Why.

## Approach

How.

## Acceptance criteria

1. It works. Test that proves it: `tests/x.test.ts`.
"""


def run(*argv):
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        code = check_docs.main([str(a) for a in argv])
    return code, out.getvalue()


class RepositoryDocs(unittest.TestCase):
    def test_this_repositorys_docs_pass(self):
        code, out = run(REPO)
        self.assertEqual(code, 0, out)
        self.assertRegex(out, r"^[1-9]\d* documents checked, 0 violations$")


class BrokenDocs(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / "docs" / "specs").mkdir(parents=True)

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, rel, text):
        path = self.root / "docs" / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def test_a_good_spec_passes(self):
        self.write("specs/0001-good.md", GOOD_SPEC)
        self.assertEqual(run(self.root), (0, "1 documents checked, 0 violations\n"))

    def test_a_spec_without_front_matter_fails(self):
        self.write("specs/0001-good.md", GOOD_SPEC.split("---\n", 2)[2])
        code, out = run(self.root)
        self.assertEqual(code, 1)
        self.assertIn("no-front-matter", out)

    def test_report_only_exits_0_but_still_reports(self):
        self.write("specs/0001-good.md", GOOD_SPEC.replace("status: proposed", "status: shipped"))
        code, out = run(self.root, "--report-only")
        self.assertEqual(code, 0)
        self.assertIn("bad-status", out)

    def test_bad_dates_ids_sections_and_links_fail(self):
        self.write("specs/0001-good.md", GOOD_SPEC.replace("updated: 2026-12-02", "updated: 2026-11-30")
                   .replace("SPEC-0001", "SPEC-0002").replace("## Approach", "## How")
                   .replace("How.", "See [missing](missing.md)."))
        code, out = run(self.root)
        self.assertEqual(code, 1)
        for rule in ("bad-date", "id-mismatch", "missing-section", "broken-link"):
            self.assertIn(rule, out)

    def test_decisions_keep_their_readme_only_and_any_record_fails_the_single_home_guard(self):
        # Spec 0061: every decision record lives in jonhill90/central-hub's register (platform D-0008).
        self.write("decisions/README.md", "# Decisions\n\nThey live in the platform's register.\n")
        self.assertEqual(run(self.root), (0, "0 documents checked, 0 violations\n"))
        self.write("decisions/D-9999-test.md", "# A synthetic record\n")
        code, out = run(self.root)
        self.assertEqual(code, 1)
        self.assertIn("docs/decisions/D-9999-test.md:1: decision-outside-register", out)
        (self.root / "docs" / "decisions" / "D-9999-test.md").unlink()
        self.write("decisions/0001-pick-one.md", "\n".join([
            "---", "id: D-0001", "kind: adr", "title: Pick one", "status: proposed",
            "created: 2026-12-01", "updated: 2026-12-01", "---", "# Pick one", "",
            "## Context and Problem Statement", "", "## Considered Options", "", "## Decision Outcome", ""]))
        self.write("decisions/notes/draft.txt", "not a record either\n")
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)  # writing an index never makes a record allowed here
        self.assertIn("docs/decisions/0001-pick-one.md:1: decision-outside-register", out)
        self.assertIn("docs/decisions/notes/draft.txt:1: decision-outside-register", out)

    def test_the_repositorys_own_decisions_folder_holds_its_readme_only(self):
        folder = Path(__file__).resolve().parent.parent / "docs" / "decisions"
        self.assertEqual(sorted(p.name for p in folder.rglob("*") if p.is_file()), ["README.md"])

    def test_a_standard_is_numbered_with_an_std_id(self):
        body = ["kind: standard", "title: A rule", "status: accepted", "created: 2026-12-01", "updated: 2026-12-01",
                "---", "# A rule", "", "## Rule", "", "## Rationale", "", "## How it is checked", ""]
        self.write("standards/README.md", "# Standards\n")
        self.write("standards/0001-a-rule.md", "\n".join(["---", "id: STD-0001"] + body))
        self.assertEqual(run(self.root), (0, "1 documents checked, 0 violations\n"))
        self.write("standards/0001-a-rule.md", "\n".join(["---", "id: RULE-0001"] + body))
        code, out = run(self.root)
        self.assertEqual(code, 1)
        self.assertIn("id-prefix", out)
        (self.root / "docs" / "standards" / "0001-a-rule.md").unlink()
        self.write("standards/a-rule.md", "\n".join(["---", "id: STD-a-rule"] + body))
        code, out = run(self.root)
        self.assertEqual(code, 1)
        self.assertIn("bad-path", out)

    def test_a_missing_docs_directory_is_a_usage_error(self):
        self.assertEqual(run(self.root / "nowhere")[0], 2)


if __name__ == "__main__":
    unittest.main()
