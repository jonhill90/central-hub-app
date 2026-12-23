"""Tests for scripts/check_adr_guards.py.

Run from the repository root: python3 -m unittest discover -s scripts -p 'test_check_adr_guards.py'
Standard library only.
"""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import check_adr_guards

REPO = Path(__file__).resolve().parent.parent

CORRECTIONS = """# Corrections log

## Folded and reused numbers

- D-0008 (reused) · first held another record; now held by a new one
- D-0042 (retired) · held a retired record
- D-0058 (folded) · folded into D-0001
"""


def make_record(number, slug, title, status="proposed", body="", extra=""):
    return number, slug, f"""---
id: D-{number}
kind: adr
title: {title}
status: {status}
date: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
decision-makers: [owner]
proposed-by: drafting-agent
waits-on: []
supersedes: []
superseded-by:
{extra}revisit-when: never
---

# {title}

{body}
"""


class RepositoryGuards(unittest.TestCase):
    def test_this_repository_passes_and_emits_json_report(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = check_adr_guards.main([str(REPO), "--json-report"])
        self.assertEqual(rc, 0, out.getvalue())
        data = json.loads(out.getvalue())
        self.assertTrue(data["ok"])
        self.assertGreaterEqual(len(data["records"]), 12)
        self.assertEqual(data["staleness"]["missing_service_paths_in_adrs"], [])
        self.assertGreater(data["staleness"]["live_counts"]["hub_mcp_tools"], 0)
        self.assertGreater(data["staleness"]["live_counts"]["loop_graphs"], 0)


class TempRepo:
    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.allow = self.root / "allow.json"
        self.write("docs/decisions/CORRECTIONS.md", CORRECTIONS)
        self.add(*make_record("0001", "record-decisions", "Record decisions as files"))
        self.add(*make_record("0008", "run-pickup-loop", "Run pickup loop"))
        self.write("services/web/src/app/page.tsx", "export default function Page() {}\n")
        self.write("services/loop-engine/graphs/a.json", "{}\n")
        self.allowlist({})

    def write(self, rel, text):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def add(self, number, slug, text):
        self.write(f"docs/decisions/{number}-{slug}.md", text)

    def allowlist(self, data):
        self.allow.write_text(json.dumps(data))

    def run(self, json_report=False):
        argv = [str(self.root), "--allowlist", str(self.allow)]
        if json_report:
            argv.append("--json-report")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = check_adr_guards.main(argv)
        return rc, out.getvalue()


class GuardChecks(unittest.TestCase):
    def setUp(self):
        self.repo = TempRepo()
        self.addCleanup(self.repo.tmp.cleanup)

    def assertPass(self):
        rc, out = self.repo.run()
        self.assertEqual(rc, 0, out)
        return out

    def assertFail(self, needle):
        rc, out = self.repo.run()
        self.assertEqual(rc, 1, out)
        self.assertIn(needle, out)
        return out

    # retired-ids
    def test_clean_repo_passes(self):
        self.assertPass()

    def test_retired_id_in_runbook_fails(self):
        self.repo.write("docs/runbooks/a.md", "Follow D-0042 here.\n")
        self.assertFail("docs/runbooks/a.md:1: cites D-0042")

    def test_folded_id_fails(self):
        self.repo.write("docs/reference/a.md", "See D-0058.\n")
        self.assertFail("cites D-0058")

    def test_platform_cross_repo_id_is_not_flagged_as_local_retired(self):
        self.repo.write("docs/reference/a.md", "See platform D-0042 and central-hub D-0058.\n")
        self.assertPass()

    def test_reused_number_with_live_file_passes(self):
        self.repo.write("docs/runbooks/a.md", "See D-0008 and D-0001.\n")
        self.assertPass()

    def test_history_and_dated_log_lines_pass(self):
        self.repo.write("docs/specs/0003-a.md", "- D-0042, retired on 2026-12-01.\n- 2026-12-01: built under D-0042.\n")
        self.assertPass()

    def test_approval_fact_passes_but_check_field_fails(self):
        evidence = ("accepted-evidence:\n  approved-by: owner\n  approval-names: \"naming D-0042\"\n"
                    "  check: approved under D-0042\n")
        self.repo.add(*make_record("0009", "keep-layout", "Keep layout", status="accepted", extra=evidence))
        out = self.assertFail("0009-keep-layout.md:")
        self.assertIn("cites D-0042", out)
        self.assertEqual(out.count("cites D-0042"), 1)

    def test_services_retired_citations_are_reported_not_gated(self):
        self.repo.write("services/web/note.ts", "// D-0042 old ref\n")
        out = self.assertPass()
        self.assertIn("report: 1 citations", out)

    def test_allowlisted_accepted_warns_but_proposed_unfinished_arbitrary_and_stale_fail(self):
        self.repo.add(*make_record("0002", "use-seam", "Use seam", status="accepted", body="See D-0042."))
        self.repo.allowlist({"retired-ids": {"docs/decisions/0002-use-seam.md": "pending owner"}})
        out = self.assertPass()
        self.assertIn("warning: docs/decisions/0002-use-seam.md", out)

        # Proposed ADR >= 1000 must also be rejected when allowlisted
        self.repo.add(*make_record("1000", "use-other", "Use other", status="proposed", body="See D-0042."))
        self.repo.allowlist({"retired-ids": {
            "docs/decisions/0002-use-seam.md": "pending owner",
            "docs/decisions/1000-use-other.md": "cannot allowlist proposed",
        }})
        self.assertFail("a proposed record is fixed in place")
        (self.repo.root / "docs/decisions/1000-use-other.md").unlink()

        # Unfinished spec cannot be allowlisted; done spec can
        self.repo.write("docs/specs/0010-open.md", "---\nid: SPEC-0010\nstatus: proposed\n---\nDecision #2A.\n")
        self.repo.allowlist({
            "retired-ids": {"docs/decisions/0002-use-seam.md": "pending owner"},
            "decision-refs": {"docs/specs/0010-open.md": "unfinished spec"},
        })
        self.assertFail("only done specs may be allowlisted")

        self.repo.write("docs/specs/0010-open.md", "---\nid: SPEC-0010\nstatus: done\n---\nDecision #2A.\n")
        self.assertPass()

        # Arbitrary non-ADR/spec/standard docs cannot be allowlisted
        self.repo.write("docs/runbooks/a.md", "See D-0042.\n")
        self.repo.allowlist({
            "retired-ids": {
                "docs/decisions/0002-use-seam.md": "pending owner",
                "docs/runbooks/a.md": "runbook cannot be allowlisted",
            },
            "decision-refs": {"docs/specs/0010-open.md": "done spec"},
        })
        self.assertFail("only accepted decision records, done specs, and active/accepted standards may be allowlisted")
        (self.repo.root / "docs/runbooks/a.md").unlink()

        self.repo.allowlist({"retired-ids": {"docs/runbooks/gone.md": "stale entry"}})
        self.assertFail("which has no finding now")

    # slug-title
    def test_slug_mismatch_fails(self):
        self.repo.add(*make_record("0002", "adopt-layout", "Lay the repo out differently"))
        self.assertFail("the slug starts with 'adopt', the title with 'lay'")

    def test_slug_missing_words_fails(self):
        self.repo.add(*make_record("0002", "run-apps-in-podman-rootless", "Run apps in Docker Compose"))
        self.assertFail("slug words missing from the title")

    # decision-refs
    def test_owner_decision_requires_local_adr_or_no_adr_line(self):
        self.repo.write("docs/specs/0010-a.md", "Follows Decision #2A.\n")
        self.assertFail("names no local decision record")

        self.repo.write("docs/specs/0010-a.md", "Follows Decision #2A (D-0001).\n")
        self.assertPass()

        self.repo.write("docs/specs/0010-a.md", "Follows Decision #2A.\n\nNo ADR: platform decision.\n")
        self.assertPass()

    # service-paths & --json-report staleness
    def test_missing_service_path_in_adr_fails_and_appears_in_json_report(self):
        self.repo.add(*make_record(
            "0002", "use-web-module", "Use web module",
            body="Implemented in `services/web/src/app/page.tsx` and `services/web/src/missing.ts`.",
        ))
        rc, out = self.repo.run(json_report=True)
        self.assertEqual(rc, 1)
        data = json.loads(out)
        self.assertFalse(data["ok"])
        self.assertEqual(len(data["staleness"]["missing_service_paths_in_adrs"]), 1)
        self.assertEqual(data["staleness"]["missing_service_paths_in_adrs"][0]["target"], "services/web/src/missing.ts")
        self.assertEqual(data["staleness"]["live_counts"]["web_pages"], 1)
        self.assertEqual(data["staleness"]["live_counts"]["loop_graphs"], 1)
        self.assertIn("loop-engine", data["staleness"]["unreferenced_services"])


if __name__ == "__main__":
    unittest.main()
