#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright (c) 2026 Central Hub Contributors
"""Stdlib unittest suite for scripts/compact_cmd.py.

Run from repository root:
    python3 -m unittest discover -s scripts -p 'test_compact_cmd.py' -v
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import compact_cmd  # noqa: E402


class TestDetectFamily(unittest.TestCase):
    def test_auto_detects_all_supported_families(self) -> None:
        cases = [
            (["git", "status"], "git-status"),
            (["git", "-C", "/tmp/repo", "diff", "--stat"], "git-diff"),
            (["git", "-c", "color.ui=never", "log", "-n", "5"], "git-log"),
            (["pytest", "-v"], "pytest"),
            (["python3", "-m", "pytest", "tests/"], "pytest"),
            (["npm", "test"], "npm-test"),
            (["npm", "run", "test"], "npm-test"),
            (["npx", "vitest", "run"], "npm-test"),
            (["gh", "pr", "checks", "42"], "gh-pr-checks"),
            (["kubectl", "-n", "default", "get", "pods"], "kubectl-get"),
            (["env", "CI=1", "pytest"], "pytest"),
            (["ls", "-la"], "generic"),
            ([], "generic"),
        ]
        for argv, expected in cases:
            with self.subTest(argv=argv):
                self.assertEqual(compact_cmd.detect_family(argv), expected)


class TestTerminalNormalization(unittest.TestCase):
    def test_strips_ansi_csi_osc_esc_and_spinners_while_keeping_cr_warnings(self) -> None:
        raw = (
            "\x1b]0;build-title\x07"
            "\x1b[32mPASS\x1b[0m suite\n"
            "⠋\n"
            "[====>   ] 45%\n"
            "loading...\rWARNING: deprecated config key\rfinal status line\n"
            "step1\rstep2\rdone\n"
        )
        lines = compact_cmd.normalize_terminal_output(raw)
        self.assertIn("PASS suite", lines)
        self.assertIn("WARNING: deprecated config key", lines)
        self.assertIn("final status line", lines)
        self.assertIn("done", lines)
        self.assertNotIn("⠋", lines)
        self.assertNotIn("[====>   ] 45%", lines)
        self.assertNotIn("step1", lines)
        for line in lines:
            self.assertNotIn("\x1b", line)


class TestPytestCompaction(unittest.TestCase):
    def test_pytest_pass_compacts_verbose_passing_items(self) -> None:
        raw = (
            "============================= test session starts ==============================\n"
            "platform linux -- Python 3.12.0, pytest-8.3.0\n"
            "rootdir: /workspace/app\n"
            "plugins: anyio-4.0.0\n"
            "collected 4 items\n\n"
            "tests/test_alpha.py::test_one PASSED [ 25%]\n"
            "tests/test_alpha.py::test_two PASSED [ 50%]\n"
            "tests/test_beta.py::test_three SKIPPED [ 75%]\n"
            "tests/test_beta.py::test_four PASSED [100%]\n\n"
            "========================= 3 passed, 1 skipped in 0.42s =========================\n"
        )
        res = compact_cmd.compact_output(raw, exit_code=0, family="pytest", tee_dir=None)
        self.assertEqual(res.exit_code, 0)
        self.assertIsNone(res.tee_log_path)
        self.assertIn("pytest: PASS (exit=0)", res.compacted_text)
        self.assertIn("3 passed, 1 skipped in 0.42s", res.compacted_text)
        self.assertIn("2 passing files compacted", res.compacted_text)
        self.assertNotIn("tests/test_alpha.py::test_one", res.compacted_text)
        self.assertLess(res.compacted_bytes, res.raw_bytes)

    def test_pytest_fail_retains_100_pct_failures_tracebacks_and_writes_0600_tee(self) -> None:
        raw = (
            "============================= test session starts ==============================\n"
            "platform linux -- Python 3.12.0, pytest-8.3.0\n"
            "collected 3 items\n\n"
            "tests/test_ok.py::test_a PASSED [ 33%]\n"
            "tests/test_ok.py::test_b PASSED [ 66%]\n"
            "tests/test_fail.py::test_boom FAILED [100%]\n\n"
            "=================================== FAILURES ===================================\n"
            "__________________________________ test_boom ___________________________________\n"
            "    def test_boom():\n"
            ">       assert compute(2) == 5\n"
            "E       AssertionError: assert 4 == 5\n"
            "E        +  where 4 = compute(2)\n\n"
            "tests/test_fail.py:12: AssertionError\n"
            "=========================== short test summary info ============================\n"
            "FAILED tests/test_fail.py::test_boom - AssertionError: assert 4 == 5\n"
            "========================= 1 failed, 2 passed in 0.19s ==========================\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            res = compact_cmd.compact_output(raw, exit_code=1, family="pytest", tee_dir=tmp)
            self.assertEqual(res.exit_code, 1)
            self.assertIn("pytest: FAIL (exit=1)", res.compacted_text)
            self.assertIn("=================================== FAILURES ===================================", res.compacted_text)
            self.assertIn("E       AssertionError: assert 4 == 5", res.compacted_text)
            self.assertIn("FAILED tests/test_fail.py::test_boom", res.compacted_text)
            self.assertIsNotNone(res.tee_log_path)
            assert res.tee_log_path is not None
            self.assertIn(f"raw_log={res.tee_log_path}", res.compacted_text)
            self.assertEqual(stat.S_IMODE(os.stat(res.tee_log_path).st_mode), 0o600)
            self.assertEqual(Path(res.tee_log_path).read_text(encoding="utf-8"), raw)


class TestNpmTestCompaction(unittest.TestCase):
    def test_npm_test_pass_compacts_passing_lines_and_keeps_summary(self) -> None:
        raw = (
            "> web@0.1.0 test\n"
            "> vitest run\n\n"
            " RUN  v2.1.0 /workspace/web\n\n"
            " ✓ tests/a.test.ts (12 tests) 14ms\n"
            " ✓ tests/b.test.ts (8 tests) 9ms\n"
            " PASS tests/c.test.ts\n\n"
            " Test Files  3 passed (3)\n"
            "      Tests  21 passed (21)\n"
            "   Start at  12:00:00\n"
            "   Duration  410ms\n"
        )
        res = compact_cmd.compact_output(raw, exit_code=0, family="npm-test", tee_dir=None)
        self.assertIn("npm-test: PASS (exit=0) | 3 passing lines compacted", res.compacted_text)
        self.assertIn("Test Files 3 passed (3)", res.compacted_text)
        self.assertIn("Tests 21 passed (21)", res.compacted_text)
        self.assertNotIn("Start at", res.compacted_text)
        self.assertNotIn("tests/a.test.ts", res.compacted_text)

    def test_npm_test_fail_preserves_error_and_stack(self) -> None:
        raw = (
            "> web@0.1.0 test\n"
            " ✓ tests/ok.test.ts (5 tests) 4ms\n"
            " ❯ tests/bad.test.ts (1 test | 1 failed)\n"
            "   × renders header\n"
            "     AssertionError: expected 'A' to be 'B'\n"
            "     at Object.<anonymous> (tests/bad.test.ts:14:9)\n"
            " Test Files  1 failed | 1 passed (2)\n"
        )
        res = compact_cmd.compact_output(raw, exit_code=1, family="npm-test", tee_dir=None)
        self.assertIn("npm-test: FAIL (exit=1)", res.compacted_text)
        self.assertIn("AssertionError: expected 'A' to be 'B'", res.compacted_text)
        self.assertIn("at Object.<anonymous> (tests/bad.test.ts:14:9)", res.compacted_text)
        self.assertIn("Test Files 1 failed | 1 passed (2)", res.compacted_text)


class TestGitCompaction(unittest.TestCase):
    def test_git_status_compacts_hints_and_keeps_all_file_sections(self) -> None:
        raw = (
            "On branch feat/demo\n"
            "Your branch is ahead of 'origin/main' by 1 commit.\n"
            '  (use "git push" to publish your local commits)\n\n'
            "Changes to be committed:\n"
            '  (use "git restore --staged <file>..." to unstage)\n'
            "\tmodified:   src/app.py\n\n"
            "Changes not staged for commit:\n"
            '  (use "git add <file>..." to update what will be committed)\n'
            "\tmodified:   README.md\n\n"
            "Untracked files:\n"
            '  (use "git add <file>..." to include in what will be committed)\n'
            "\tnotes/scratch.txt\n"
        )
        res = compact_cmd.compact_output(raw, exit_code=0, family="git-status", tee_dir=None)
        self.assertIn("On branch feat/demo", res.compacted_text)
        self.assertIn("[staged (1)]", res.compacted_text)
        self.assertIn("modified:   src/app.py", res.compacted_text)
        self.assertIn("[modified (1)]", res.compacted_text)
        self.assertIn("modified:   README.md", res.compacted_text)
        self.assertIn("[untracked (1)]", res.compacted_text)
        self.assertIn("notes/scratch.txt", res.compacted_text)
        self.assertNotIn('(use "git ', res.compacted_text)

    def test_git_log_compacts_commits_to_single_lines_and_keeps_warnings(self) -> None:
        raw = (
            "commit 1234567890abcdef1234567890abcdef12345678 (HEAD -> main)\n"
            "Author: Dev Engineer <dev@example.com>\n"
            "Date:   Wed Dec 9 14:38:42 2026 -0500\n\n"
            "    feat: add compact runner\n\n"
            "    Extra body detail.\n"
            "    WARNING: check config before rollout\n\n"
            "commit fedcba0987654321fedcba0987654321fedcba09\n"
            "Author: Another Dev <other@example.com>\n"
            "Date:   2026-12-08 10:00:00 +0000\n\n"
            "    fix: handle empty stream\n"
        )
        res = compact_cmd.compact_output(raw, exit_code=0, family="git-log", tee_dir=None)
        self.assertIn("1234567890 (HEAD -> main) | 2026-12-09 | Dev Engineer | feat: add compact runner", res.compacted_text)
        self.assertIn("WARNING: check config before rollout", res.compacted_text)
        self.assertIn("fedcba0987 | 2026-12-08 | Another Dev | fix: handle empty stream", res.compacted_text)

    def test_git_diff_never_drops_any_added_or_removed_lines(self) -> None:
        raw = (
            "diff --git a/pkg/calc.py b/pkg/calc.py\n"
            "index 1111111..2222222 100644\n"
            "--- a/pkg/calc.py\n"
            "+++ b/pkg/calc.py\n"
            "@@ -1,12 +1,13 @@\n"
            " def calc(x):\n"
            "     a = 1\n"
            "     b = 2\n"
            "     c = 3\n"
            "     d = 4\n"
            "-    return x + a\n"
            "+    # updated formula\n"
            "+    return x + a + b\n"
            " # footer 1\n"
            " # footer 2\n"
            " # footer 3\n"
            " # footer 4\n"
            "-old_tail = 0\n"
            "+new_tail = 1\n"
        )
        res = compact_cmd.compact_output(raw, exit_code=0, family="git-diff", tee_dir=None)
        raw_changed = [
            line
            for line in raw.splitlines()
            if (line.startswith("+") and not line.startswith("+++ "))
            or (line.startswith("-") and not line.startswith("--- "))
        ]
        compacted_lines = res.compacted_text.splitlines()
        for changed in raw_changed:
            self.assertIn(changed, compacted_lines)
        self.assertIn("diff: pkg/calc.py", compacted_lines)
        self.assertIn("  ... (3 unchanged context lines)", compacted_lines)
        self.assertNotIn("index 1111111..2222222 100644", compacted_lines)

    def test_git_diff_stat_compacts_ascii_bars(self) -> None:
        raw = (
            " src/a.py | 42 +++++++++++++++++++++---------------------\n"
            " assets/logo.png | Bin 0 -> 1024 bytes\n"
            " 2 files changed, 21 insertions(+), 21 deletions(-)\n"
        )
        res = compact_cmd.compact_output(raw, exit_code=0, family="git-diff", tee_dir=None)
        self.assertIn("src/a.py | 42 +-", res.compacted_text)
        self.assertIn("assets/logo.png | Bin 0 -> 1024 bytes", res.compacted_text)
        self.assertIn("2 files changed, 21 insertions(+), 21 deletions(-)", res.compacted_text)


class TestGhPrChecksCompaction(unittest.TestCase):
    def test_gh_pr_checks_compacts_passes_and_keeps_failures_and_pending(self) -> None:
        raw = (
            "docs\tpass\t12s\thttps://example.com/runs/1\n"
            "lint\tpass\t18s\thttps://example.com/runs/2\n"
            "unit-tests\tfail\t45s\thttps://example.com/runs/3\t2 assertions failed\n"
            "build\tpending\t5s\thttps://example.com/runs/4\n"
        )
        res = compact_cmd.compact_output(raw, exit_code=1, family="gh-pr-checks", tee_dir=None)
        self.assertIn("gh-pr-checks: exit=1 | pass=2 | non-pass/other=2", res.compacted_text)
        self.assertIn("unit-tests | fail | 45s | https://example.com/runs/3 | 2 assertions failed", res.compacted_text)
        self.assertIn("build | pending | 5s | https://example.com/runs/4", res.compacted_text)
        self.assertNotIn("https://example.com/runs/1", res.compacted_text)


class TestKubectlGetCompaction(unittest.TestCase):
    def test_kubectl_get_compacts_healthy_rows_and_keeps_unhealthy_rows(self) -> None:
        raw = (
            "NAMESPACE   NAME            READY   STATUS             RESTARTS   AGE\n"
            "core        api-0           1/1     Running            0          3d\n"
            "core        worker-0        1/1     Running            0          3d\n"
            "batch       migrate-1       0/1     Completed          0          1d\n"
            "core        broken-pod      0/1     CrashLoopBackOff   5          12m\n"
            "core        restarted-pod   1/1     Running            2          4h\n"
            "core        notready-pod    0/1     Running            0          2m\n"
        )
        res = compact_cmd.compact_output(raw, exit_code=0, family="kubectl-get", tee_dir=None)
        self.assertIn("healthy_compacted=3 (Completed=1, Running=2) across 2 namespaces", res.compacted_text)
        self.assertIn("attention_rows=3", res.compacted_text)
        self.assertIn("broken-pod", res.compacted_text)
        self.assertIn("CrashLoopBackOff", res.compacted_text)
        self.assertIn("restarted-pod", res.compacted_text)
        self.assertIn("notready-pod", res.compacted_text)
        self.assertNotIn("api-0", res.compacted_text)
        self.assertNotIn("worker-0", res.compacted_text)


class TestCriticalRetentionAndCli(unittest.TestCase):
    def test_traceback_and_exit_code_100_pct_retained_and_0600_tee_written_via_cli(self) -> None:
        raw_tb = (
            "starting job\n"
            "Traceback (most recent call last):\n"
            '  File "/workspace/app/main.py", line 42, in run\n'
            "    execute_step()\n"
            "RuntimeError: downstream connection refused\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            stdout_buf = io.StringIO()
            stderr_buf = io.StringIO()
            stdin_buf = io.StringIO(raw_tb)
            old_stdin = sys.stdin
            try:
                sys.stdin = stdin_buf
                with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
                    code = compact_cmd.main(
                        [
                            "--family",
                            "generic",
                            "--tee-dir",
                            tmp,
                            "--stdin-exit-code",
                            "2",
                            "--json-metrics",
                        ]
                    )
            finally:
                sys.stdin = old_stdin

            self.assertEqual(code, 2)
            out = stdout_buf.getvalue()
            self.assertIn("Traceback (most recent call last):", out)
            self.assertIn('File "/workspace/app/main.py", line 42, in run', out)
            self.assertIn("execute_step()", out)
            self.assertIn("RuntimeError: downstream connection refused", out)
            self.assertIn("exit=2", out)

            metrics = json.loads(stderr_buf.getvalue().strip())
            self.assertEqual(metrics["exit_code"], 2)
            tee_path = metrics["tee_log_path"]
            self.assertIsNotNone(tee_path)
            self.assertEqual(stat.S_IMODE(os.stat(tee_path).st_mode), 0o600)
            self.assertEqual(Path(tee_path).read_text(encoding="utf-8"), raw_tb)

    def test_run_and_compact_preserves_nonzero_exit_and_writes_0600_tee(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = compact_cmd.run_and_compact(
                [sys.executable, "-c", "import sys; print('ERROR: boom'); sys.exit(3)"],
                tee_dir=tmp,
            )
            self.assertEqual(res.exit_code, 3)
            self.assertIn("ERROR: boom", res.compacted_text)
            self.assertIsNotNone(res.tee_log_path)
            assert res.tee_log_path is not None
            self.assertEqual(stat.S_IMODE(os.stat(res.tee_log_path).st_mode), 0o600)
            self.assertEqual(Path(res.tee_log_path).read_text(encoding="utf-8"), "ERROR: boom\n")

    def test_no_tee_log_on_zero_exit_unless_always_tee(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res0 = compact_cmd.compact_output("all good\n", exit_code=0, family="generic", tee_dir=tmp)
            self.assertIsNone(res0.tee_log_path)
            self.assertEqual(list(Path(tmp).iterdir()), [])

            res_tee = compact_cmd.compact_output(
                "all good\n", exit_code=0, family="generic", tee_dir=tmp, always_tee=True
            )
            self.assertIsNotNone(res_tee.tee_log_path)
            assert res_tee.tee_log_path is not None
            self.assertEqual(stat.S_IMODE(os.stat(res_tee.tee_log_path).st_mode), 0o600)


if __name__ == "__main__":
    unittest.main()
