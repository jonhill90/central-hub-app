"""Tests for scripts/check_docs.py: it passes this repository's docs/ and fails broken ones.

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

GOOD_ADR = """---
id: D-0001
kind: adr
title: Pick one option
status: proposed
date: 2026-12-01
created: 2026-12-01
updated: 2026-12-01
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: requirements change
---

# Pick one option

## Context and Problem Statement

Context.

## Decision Drivers

- Simple.

## Considered Options

1. Option one.

## Decision Outcome

Chosen option: **1**.

### Consequences

- Good: clean.

### Confirmation

- Checked in CI.

### Exit path

Swap the module behind the seam.

## Pros and Cons of the Options

### Option 1

- Good: simple.

## More Information

- Related: none.
"""

ACCEPTED_EVIDENCE = """accepted-evidence:
  approved-by: owner
  approved-at: 2026-12-01
  approved-commit: 0123456789abcdef0123456789abcdef01234567
  approval-ref: PR #1
  approval-names: "PR #1 and head 0123456"
  check: "verified in CI"
  merged: "merged on main as 0123456"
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

    def test_a_stale_decisions_index_fails_until_written(self):
        self.write("decisions/0001-pick-one-option.md", GOOD_ADR)
        self.write("decisions/README.md", "# Decisions\n")
        code, out = run(self.root)
        self.assertEqual(code, 1)
        self.assertIn("index-stale", out)
        self.assertEqual(run(self.root, "--write-index")[0], 0)
        self.assertEqual(run(self.root)[0], 0)
        readme = (self.root / "docs" / "decisions" / "README.md").read_text()
        self.assertIn("| ID | Title | Status | Waits on | Date |", readme)

    def test_adr_requires_madr4_fields_and_exit_path(self):
        broken = (GOOD_ADR
                  .replace("decision-makers: [owner]\n", "")
                  .replace("proposed-by: drafting-agent\n", "")
                  .replace("consulted: []\n", "")
                  .replace("revisit-when: requirements change\n", "")
                  .replace("### Exit path\n\nSwap the module behind the seam.\n", ""))
        self.write("decisions/0001-pick-one-option.md", broken)
        self.write("decisions/README.md", "# Decisions\n")
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("decision-makers", out)
        self.assertIn("proposed-by", out)
        self.assertIn("consulted", out)
        self.assertIn("revisit-when", out)
        self.assertIn("missing-subsection", out)
        self.assertIn("Exit path", out)

    def test_adr_empty_decision_outcome_and_draft_status_fail(self):
        empty_outcome = (GOOD_ADR
                         .replace("status: proposed", "status: draft")
                         .replace(
                             "## Decision Outcome\n\nChosen option: **1**.\n\n### Consequences\n\n- Good: clean.\n\n"
                             "### Confirmation\n\n- Checked in CI.\n\n### Exit path\n\nSwap the module behind the seam.\n\n",
                             "## Decision Outcome\n",
                         ))
        self.write("decisions/0001-pick-one-option.md", empty_outcome)
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("bad-status", out)
        self.assertIn("Consequences", out)
        self.assertIn("Confirmation", out)
        self.assertIn("Exit path", out)

    def test_adr_self_supersession_and_supersedes_cycle_fail(self):
        self_sup = (GOOD_ADR
                    .replace("status: proposed", "status: superseded")
                    .replace("supersedes: []", "supersedes: [D-0001]")
                    .replace("superseded-by:", "superseded-by: D-0001")
                    .replace("revisit-when:", ACCEPTED_EVIDENCE + "revisit-when:"))
        self.write("decisions/0001-pick-one-option.md", self_sup)
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("supersedes-cycle", out)

        c1 = (GOOD_ADR
              .replace("status: proposed", "status: superseded")
              .replace("supersedes: []", "supersedes: [D-0002]")
              .replace("superseded-by:", "superseded-by: D-0002")
              .replace("revisit-when:", ACCEPTED_EVIDENCE + "revisit-when:"))
        c2 = (GOOD_ADR
              .replace("id: D-0001", "id: D-0002")
              .replace("status: proposed", "status: superseded")
              .replace("supersedes: []", "supersedes: [D-0001]")
              .replace("superseded-by:", "superseded-by: D-0001")
              .replace("revisit-when:", ACCEPTED_EVIDENCE + "revisit-when:"))
        self.write("decisions/0001-pick-one-option.md", c1)
        self.write("decisions/0002-pick-two-option.md", c2)
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("supersedes-cycle", out)

    def test_accepted_adr_requires_complete_accepted_evidence(self):
        accepted_missing = GOOD_ADR.replace("status: proposed", "status: accepted")
        self.write("decisions/0001-pick-one-option.md", accepted_missing)
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("missing-accepted-evidence", out)

        accepted_ok = accepted_missing.replace("revisit-when:", ACCEPTED_EVIDENCE + "revisit-when:")
        self.write("decisions/0001-pick-one-option.md", accepted_ok)
        self.assertEqual(run(self.root, "--write-index")[0], 0)

        accepted_partial = accepted_ok.replace("  merged: \"merged on main as 0123456\"\n", "")
        self.write("decisions/0001-pick-one-option.md", accepted_partial)
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("incomplete-accepted-evidence", out)
        self.assertIn("merged", out)

        accepted_garbage = (accepted_ok
                            .replace("  approved-at: 2026-12-01\n", "  approved-at: garbage\n")
                            .replace("  approved-commit: 0123456789abcdef0123456789abcdef01234567\n",
                                     "  approved-commit: garbage\n"))
        self.write("decisions/0001-pick-one-option.md", accepted_garbage)
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("approved-at", out)
        self.assertIn("approved-commit", out)
        self.assertIn("bad-accepted-evidence", out)

        accepted_utc = accepted_ok.replace("  approved-at: 2026-12-01\n", "  approved-at: 2026-12-01T12:34:56Z\n")
        self.write("decisions/0001-pick-one-option.md", accepted_utc)
        self.assertEqual(run(self.root, "--write-index")[0], 0)

        for bad_line, expected_rule in (
            ("  unexpected: garbage\n", "bad-accepted-evidence"),
            ("  unexpected.key: garbage\n", "front-matter-syntax"),
            ('  "unexpected": garbage\n', "front-matter-syntax"),
        ):
            self.write("decisions/0001-pick-one-option.md",
                       accepted_utc.replace("revisit-when:", bad_line + "revisit-when:"))
            code, out = run(self.root, "--write-index")
            self.assertEqual(code, 1, f"expected failure for {bad_line!r}")
            self.assertIn(expected_rule, out)

        # Non-string YAML 1.2 Core Schema literals inside string fields fail cleanly (no crash on non-list graph fields).
        for bad_check in ("[]", "{}", "false", "123", "0xFF", "0o17", ".inf", ".NaN"):
            self.write("decisions/0001-pick-one-option.md",
                       accepted_utc.replace('  check: "verified in CI"\n', f"  check: {bad_check}\n"))
            code, out = run(self.root, "--write-index")
            self.assertEqual(code, 1, f"expected failure for check: {bad_check}")
            self.assertIn("incomplete-accepted-evidence", out)

        self.write("decisions/0001-pick-one-option.md",
                   GOOD_ADR.replace("proposed-by: drafting-agent", "proposed-by: １２３"))
        self.assertEqual(run(self.root, "--write-index")[0], 0)

        self.write("decisions/0001-pick-one-option.md",
                   GOOD_ADR.replace("proposed-by: drafting-agent", "proposed-by: " + "9" * 4301))
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("proposed-by", out)

        for bad_makers in ("[{}]", "[[owner]]"):
            self.write("decisions/0001-pick-one-option.md",
                       GOOD_ADR.replace("decision-makers: [owner]", f"decision-makers: {bad_makers}"))
            code, out = run(self.root, "--write-index")
            self.assertEqual(code, 1, f"expected failure for decision-makers: {bad_makers}")
            self.assertIn("decision-makers", out)

        self.write("decisions/0001-pick-one-option.md",
                   GOOD_ADR.replace("proposed-by: drafting-agent", "proposed-by: {}")
                           .replace("waits-on: []", "waits-on: 123")
                           .replace("supersedes: []", "supersedes: true"))
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("proposed-by", out)
        self.assertIn("waits-on", out)
        self.assertIn("supersedes", out)

        self.write("decisions/0001-pick-one-option.md",
                   accepted_utc.replace("status: accepted", "status: proposed")
                               .replace("revisit-when:", "  unexpected: garbage\nrevisit-when:"))
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("bad-accepted-evidence", out)

        self.write("decisions/0001-pick-one-option.md",
                   GOOD_ADR.replace("kind: adr\n", "kind: adr\nunexpected: garbage\n"))
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("unexpected-field", out)

    def test_adr_parked_status_and_corrections_file_pass(self):
        self.write("decisions/0001-pick-one-option.md", GOOD_ADR.replace("status: proposed", "status: parked"))
        self.write("decisions/CORRECTIONS.md", "# Corrections log\n")
        self.assertEqual(run(self.root, "--write-index")[0], 0)
        self.write("decisions/stray.md", "# Stray\n")
        code, out = run(self.root)
        self.assertEqual(code, 1)
        self.assertIn("bad-path", out)

    def test_adr_waits_on_cycle_and_asymmetric_supersedes_fail(self):
        self.write("decisions/0001-pick-one-option.md", GOOD_ADR.replace("waits-on: []", "waits-on: [D-0001]"))
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("waits-on-cycle", out)

        # A second file with the same ADR id must fail duplicate-id and must not mask the first file's cycle.
        self.write("decisions/0001-select-an-option.md", GOOD_ADR.replace("Pick one option", "Select an option"))
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("duplicate-id", out)
        self.assertIn("waits-on-cycle", out)
        (self.root / "docs" / "decisions" / "0001-select-an-option.md").unlink()

        d1 = GOOD_ADR.replace("waits-on: []", "waits-on: [D-0002]")
        d2 = (GOOD_ADR
              .replace("id: D-0001", "id: D-0002")
              .replace("waits-on: []", "waits-on: [D-0001]")
              .replace("supersedes: []", "supersedes: [D-0001]"))
        self.write("decisions/0001-pick-one-option.md", d1)
        self.write("decisions/0002-pick-two-option.md", d2)
        code, out = run(self.root, "--write-index")
        self.assertEqual(code, 1)
        self.assertIn("waits-on-cycle", out)
        self.assertIn("asymmetric-supersedes", out)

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
