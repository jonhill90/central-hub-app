#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright (c) 2026 Central Hub Contributors
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
"""Pure-stdlib CLI output compactor for Central Hub subagents & Hermes workers.

Wraps noisy CLI commands (git status, git diff, git log, pytest, npm test,
gh pr checks, kubectl get, and generic commands) to cut agent token overhead
while strictly preserving 100% of failure lines, exit codes, tracebacks,
warnings, security alerts, and file paths.

On any non-zero exit code, the 100% raw unfiltered stdout+stderr stream is
always persisted to a 0600 temp tee log file and referenced in the output.
"""

from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
import re
import subprocess
import sys
import tempfile
from typing import Dict, List, Optional, Sequence, Tuple

DEFAULT_TEE_DIR = os.path.join(tempfile.gettempdir(), "compact_cmd_logs")

# ANSI escape sequence regexes (CSI, OSC, and 2-byte ESC sequences)
_ANSI_CSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_ANSI_OSC_RE = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
_ANSI_ESC_RE = re.compile(r"\x1b[@-Z\\-_]")

# Pure spinner / progress-bar lines with no diagnostic meaning
_SPINNER_ONLY_RE = re.compile(
    r"^\s*(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷|/\\\-]+|\.{2,}|\[\s*[=#>\-\s]*\]\s*\d*%?)\s*$"
)

# Critical diagnostic patterns that MUST NEVER be dropped on failure or warning
_CRITICAL_LINE_RE = re.compile(
    r"(?:"
    r"Traceback \(most recent call last\):"
    r"|^\s*File \".*\", line \d+"
    r"|^\s*E\s+\S"
    r"|^\s*at\s+.*(?:\(|:\d+:\d+)"
    r"|^\s*[❯✗×]\s+"
    r"|\b(?:FAILED|FAIL|ERROR|CRITICAL|FATAL|SECURITY|WARNING|CONFLICT)\b"
    r"|\b[A-Za-z_][A-Za-z0-9_]*(?:Error|Exception|Warning)\b:"
    r"|\b(?:CrashLoopBackOff|ImagePullBackOff|ErrImagePull|OOMKilled|Evicted|"
    r"CreateContainerConfigError|Init:Error|NotReady|BackOff|Unhealthy)\b"
    r"|^\s*(?:Expected|Received|AssertionError|Actual|Diff)\b"
    r"|^\s*={3,}\s*(?:FAILURES|ERRORS|warnings summary|short test summary info)\s*={3,}"
    r"|^\s*!{3,}\s*Interrupted:"
    r"|both modified:|both added:|deleted by us:|deleted by them:"
    r")"
)

_SUPPORTED_FAMILIES = (
    "auto",
    "git-status",
    "git-diff",
    "git-log",
    "pytest",
    "npm-test",
    "gh-pr-checks",
    "kubectl-get",
    "generic",
)


@dataclass
class CompactionResult:
    family: str
    exit_code: int
    raw_text: str
    compacted_text: str
    raw_bytes: int
    compacted_bytes: int
    raw_chars: int
    compacted_chars: int
    raw_words: int
    compacted_words: int
    raw_lines: int
    compacted_lines: int
    tee_log_path: Optional[str] = None
    retained_extra_lines: int = 0

    def to_metrics(self) -> Dict[str, object]:
        raw_tok = round(self.raw_chars / 4.0, 1)
        cmp_tok = round(self.compacted_chars / 4.0, 1)
        byte_red = (
            round((1.0 - self.compacted_bytes / self.raw_bytes) * 100.0, 2)
            if self.raw_bytes > 0
            else 0.0
        )
        tok_red = (
            round((1.0 - cmp_tok / raw_tok) * 100.0, 2)
            if raw_tok > 0
            else 0.0
        )
        word_red = (
            round((1.0 - self.compacted_words / self.raw_words) * 100.0, 2)
            if self.raw_words > 0
            else 0.0
        )
        return {
            "family": self.family,
            "exit_code": self.exit_code,
            "raw_bytes": self.raw_bytes,
            "compacted_bytes": self.compacted_bytes,
            "byte_reduction_pct": byte_red,
            "raw_chars": self.raw_chars,
            "compacted_chars": self.compacted_chars,
            "raw_tokens_est": raw_tok,
            "compacted_tokens_est": cmp_tok,
            "token_reduction_pct": tok_red,
            "raw_words": self.raw_words,
            "compacted_words": self.compacted_words,
            "word_reduction_pct": word_red,
            "raw_lines": self.raw_lines,
            "compacted_lines": self.compacted_lines,
            "tee_log_path": self.tee_log_path,
            "retained_extra_lines": self.retained_extra_lines,
        }


def strip_ansi(text: str) -> str:
    """Remove ANSI CSI/OSC/ESC terminal escape sequences."""
    text = _ANSI_OSC_RE.sub("", text)
    text = _ANSI_CSI_RE.sub("", text)
    text = _ANSI_ESC_RE.sub("", text)
    return text


def normalize_terminal_output(raw_text: str) -> List[str]:
    """Strip ANSI codes, resolve CR spinner overwrites, and drop pure spinner noise."""
    cleaned = strip_ansi(raw_text).replace("\r\n", "\n")
    out: List[str] = []
    for phys_line in cleaned.split("\n"):
        if "\r" in phys_line:
            parts = [p for p in phys_line.split("\r") if p.strip()]
            if not parts:
                continue
            # Keep any overwritten segment that carried a critical warning/error,
            # plus the final visible segment.
            kept: List[str] = []
            for seg in parts[:-1]:
                if is_critical_line(seg) and seg not in kept:
                    kept.append(seg)
            final_seg = parts[-1]
            if not _SPINNER_ONLY_RE.match(final_seg) or is_critical_line(final_seg):
                kept.append(final_seg)
            out.extend(line.rstrip() for line in kept)
        else:
            stripped = phys_line.rstrip()
            if _SPINNER_ONLY_RE.match(stripped):
                continue
            out.append(stripped)
    return out


def is_critical_line(line: str) -> bool:
    """Return True if a line carries diagnostic/error/warning/security info."""
    return bool(_CRITICAL_LINE_RE.search(line))


def detect_family(argv: Sequence[str]) -> str:
    """Auto-detect CLI command family from argv."""
    if not argv:
        return "generic"
    # Skip leading env assignments like FOO=bar or 'env'
    idx = 0
    while idx < len(argv) and (
        argv[idx] == "env" or ("=" in argv[idx] and not argv[idx].startswith("-"))
    ):
        idx += 1
    if idx >= len(argv):
        return "generic"

    cmd = os.path.basename(argv[idx]).lower()
    rest = [a.lower() for a in argv[idx + 1 :]]

    if cmd == "git":
        # Find first non-flag git subcommand (skipping -C <dir>, -c k=v, etc.)
        i = 0
        while i < len(rest):
            tok = rest[i]
            if tok in ("-c", "--git-dir", "--work-tree", "--namespace"):
                i += 2
                continue
            if tok.startswith("-"):
                i += 1
                continue
            if tok == "status":
                return "git-status"
            if tok == "diff":
                return "git-diff"
            if tok == "log":
                return "git-log"
            break
        return "generic"

    if cmd in ("pytest", "py.test"):
        return "pytest"
    if cmd.startswith("python") and "-m" in rest:
        m_idx = rest.index("-m")
        if m_idx + 1 < len(rest) and rest[m_idx + 1] in ("pytest", "py.test"):
            return "pytest"

    if cmd in ("vitest", "jest", "mocha"):
        return "npm-test"
    if cmd in ("npm", "pnpm", "yarn", "npx"):
        joined = " ".join(rest[:3])
        if (
            (rest and rest[0] == "test")
            or "run test" in joined
            or "vitest" in joined
            or "jest" in joined
        ):
            return "npm-test"

    if cmd == "gh" and len(rest) >= 2 and rest[0] == "pr" and rest[1] == "checks":
        return "gh-pr-checks"

    if cmd == "kubectl":
        i = 0
        while i < len(rest):
            tok = rest[i]
            if tok in ("-n", "--namespace", "--context", "--kubeconfig", "--cluster", "--user"):
                i += 2
                continue
            if tok.startswith("-"):
                i += 1
                continue
            if tok == "get":
                return "kubectl-get"
            break

    return "generic"


def write_tee_log(raw_text: str, family: str, tee_dir: str = DEFAULT_TEE_DIR) -> str:
    """Atomically write unfiltered raw output to a 0600 file and return its path."""
    os.makedirs(tee_dir, mode=0o700, exist_ok=True)
    safe_family = re.sub(r"[^a-zA-Z0-9_-]", "_", family)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    prefix = f"{ts}_{os.getpid()}_{safe_family}_"
    fd, path = tempfile.mkstemp(prefix=prefix, suffix=".log", dir=tee_dir)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as fh:
            fh.write(raw_text.encode("utf-8", errors="replace"))
    except Exception:
        try:
            os.close(fd)
        except OSError:
            pass
        raise
    return path


def _compact_git_status(lines: List[str], exit_code: int) -> List[str]:
    if exit_code != 0:
        return [l for l in lines if l.strip()]

    branch_lines: List[str] = []
    sections: Dict[str, List[str]] = {
        "unmerged": [],
        "staged": [],
        "modified": [],
        "untracked": [],
        "other": [],
    }
    current: Optional[str] = None

    for line in lines:
        s = line.strip()
        if not s:
            continue
        if s.startswith('(use "git ') or s.startswith("no changes added to commit") or s.startswith("nothing added to commit"):
            continue
        if s.startswith("On branch ") or s.startswith("HEAD detached") or s.startswith("Your branch ") or s.startswith("nothing to commit"):
            branch_lines.append(s)
            continue
        if s.startswith("Unmerged paths:"):
            current = "unmerged"
            continue
        if s.startswith("Changes to be committed:"):
            current = "staged"
            continue
        if s.startswith("Changes not staged for commit:"):
            current = "modified"
            continue
        if s.startswith("Untracked files:"):
            current = "untracked"
            continue
        if s.startswith("You have unmerged paths") or s.startswith("All conflicts fixed"):
            sections["unmerged"].append(s)
            continue

        if current is not None:
            sections[current].append(s)
        else:
            sections["other"].append(s)

    out: List[str] = []
    if branch_lines:
        out.append(" | ".join(branch_lines))
    for key in ("unmerged", "staged", "modified", "untracked", "other"):
        items = sections[key]
        if items:
            out.append(f"[{key} ({len(items)})]")
            for item in items:
                out.append(f"  {item}")
    return out or ["git-status: clean"]


_DIFF_STAT_LINE_RE = re.compile(r"^\s*(.+?)\s+\|\s+(\d+)\s*([+-]*)\s*$")
_DIFF_STAT_BIN_RE = re.compile(r"^\s*(.+?)\s+\|\s+(Bin\s+.*)$")
_DIFF_SUMMARY_RE = re.compile(r"^\s*\d+\s+files?\s+changed")


def _compact_git_diff(lines: List[str], exit_code: int) -> List[str]:
    if exit_code != 0:
        return [l for l in lines if l.strip()]

    non_empty = [l for l in lines if l.strip()]
    if not non_empty:
        return ["git-diff: empty"]

    # Detect git diff --stat format
    stat_matches = sum(
        1 for l in non_empty if _DIFF_STAT_LINE_RE.match(l) or _DIFF_STAT_BIN_RE.match(l)
    )
    if stat_matches > 0 and (
        stat_matches >= len(non_empty) - 2
        or any(_DIFF_SUMMARY_RE.match(l) for l in non_empty[-2:])
    ):
        out: List[str] = []
        for l in non_empty:
            m = _DIFF_STAT_LINE_RE.match(l)
            if m:
                path, count, signs = m.group(1).strip(), m.group(2), m.group(3)
                sign_tag = ""
                if "+" in signs and "-" in signs:
                    sign_tag = " +-"
                elif "+" in signs:
                    sign_tag = " +"
                elif "-" in signs:
                    sign_tag = " -"
                out.append(f"{path} | {count}{sign_tag}")
                continue
            mb = _DIFF_STAT_BIN_RE.match(l)
            if mb:
                out.append(f"{mb.group(1).strip()} | {mb.group(2).strip()}")
                continue
            out.append(l.strip())
        return out

    # Unified git diff compaction: strip index lines and collapse long unchanged context runs
    out = []
    ctx_buf: List[str] = []

    def flush_ctx() -> None:
        nonlocal ctx_buf
        if not ctx_buf:
            return
        if len(ctx_buf) <= 2:
            out.extend(ctx_buf)
        else:
            out.append(ctx_buf[0])
            out.append(f"  ... ({len(ctx_buf) - 2} unchanged context lines)")
            out.append(ctx_buf[-1])
        ctx_buf = []

    for l in lines:
        if l.startswith("index ") and ".." in l:
            continue
        if l.startswith(" ") and not is_critical_line(l):
            ctx_buf.append(l)
            continue
        flush_ctx()
        if l.startswith("diff --git "):
            # Compact 'diff --git a/foo b/foo' -> 'diff: foo' when paths match
            parts = l.split()
            if len(parts) == 4 and parts[2].startswith("a/") and parts[3].startswith("b/"):
                a_p, b_p = parts[2][2:], parts[3][2:]
                out.append(f"diff: {a_p}" if a_p == b_p else f"diff: {a_p} -> {b_p}")
            else:
                out.append(l)
        elif l.startswith("--- a/") or l.startswith("+++ b/"):
            # Redundant when diff header already named the file; skip unless /dev/null
            continue
        elif l.startswith("--- ") or l.startswith("+++ "):
            out.append(l)
        elif l.strip():
            out.append(l)
    flush_ctx()
    return out


_GIT_COMMIT_RE = re.compile(r"^commit\s+([0-9a-f]{7,40})(.*)$")
_GIT_AUTHOR_RE = re.compile(r"^Author:\s*(.+?)(?:\s*<[^>]+>)?\s*$")
_GIT_DATE_RE = re.compile(r"^Date:\s*(.+?)\s*$")


def _parse_short_date(raw_date: str) -> str:
    # Typical git date: 'Wed Dec 9 14:38:42 2026 -0500' or ISO '2026-12-09 ...'
    m_iso = re.match(r"^(\d{4}-\d{2}-\d{2})", raw_date)
    if m_iso:
        return m_iso.group(1)
    try:
        dt = datetime.strptime(raw_date, "%a %b %d %H:%M:%S %Y %z")
        return dt.strftime("%Y-%m-%d")
    except ValueError:
        return raw_date[:16]


def _compact_git_log(lines: List[str], exit_code: int) -> List[str]:
    if exit_code != 0:
        return [l for l in lines if l.strip()]

    entries: List[str] = []
    sha = ""
    refs = ""
    author = ""
    date_s = ""
    subject = ""
    in_commit = False

    def flush() -> None:
        nonlocal sha, refs, author, date_s, subject, in_commit
        if not in_commit:
            return
        ref_str = f" {refs.strip()}" if refs.strip() else ""
        entries.append(f"{sha[:10]}{ref_str} | {date_s} | {author} | {subject}")
        sha = refs = author = date_s = subject = ""
        in_commit = False

    for l in lines:
        mc = _GIT_COMMIT_RE.match(l)
        if mc:
            flush()
            in_commit = True
            sha = mc.group(1)
            refs = mc.group(2)
            continue
        if not in_commit:
            if l.strip():
                entries.append(l.strip())
            continue
        ma = _GIT_AUTHOR_RE.match(l)
        if ma and not author:
            author = ma.group(1).strip()
            continue
        md = _GIT_DATE_RE.match(l)
        if md and not date_s:
            date_s = _parse_short_date(md.group(1).strip())
            continue
        if l.startswith("Merge:"):
            continue
        if l.startswith("    ") and not subject:
            s = l.strip()
            if s:
                subject = s
            continue
        # Keep security/breaking warnings if present in body
        if is_critical_line(l) and "WARNING" in l:
            entries.append(f"  ! {l.strip()}")

    flush()
    return entries or [l for l in lines if l.strip()]


_PYTEST_HEADER_PREFIXES = (
    "platform ",
    "cachedir:",
    "rootdir:",
    "configfile:",
    "testpaths:",
    "plugins:",
    "asyncio:",
    "collecting ...",
)
_PYTEST_PASS_ITEM_RE = re.compile(r"^(.+?::.+?)\s+(PASSED|SKIPPED|XFAIL)(?:\s+\[\s*\d+%\])?\s*$")
_PYTEST_DOTS_RE = re.compile(r"^[^\s:]+\.py\s+[.sxFEX]+(?:\s+\[\s*\d+%\])?\s*$")
_PYTEST_FINAL_SUMMARY_RE = re.compile(r"^=+\s+.*\bin\s+\d+(?:\.\d+)?s.*=+$")
_PYTEST_SECTION_RE = re.compile(
    r"^={3,}\s*(FAILURES|ERRORS|warnings summary|short test summary info|test session starts)\s*={3,}$"
)


def _compact_pytest(lines: List[str], exit_code: int) -> List[str]:
    out: List[str] = []
    passed_files: Counter[str] = Counter()
    passed_count = 0
    skipped_count = 0
    xfail_count = 0
    in_preserved_section = False
    summary_line: Optional[str] = None

    for l in lines:
        s = l.strip()
        msec = _PYTEST_SECTION_RE.match(s)
        if msec:
            sec_name = msec.group(1)
            if sec_name == "test session starts":
                in_preserved_section = False
                continue
            in_preserved_section = True
            out.append(l)
            continue

        if _PYTEST_FINAL_SUMMARY_RE.match(s):
            in_preserved_section = False
            summary_line = s.strip("= ").strip()
            continue

        if in_preserved_section:
            if s or (out and out[-1] != ""):
                out.append(l)
            continue

        # Outside preserved sections (header & live test progress)
        if not s:
            continue
        if any(s.startswith(p) for p in _PYTEST_HEADER_PREFIXES):
            continue
        if s.startswith("collected ") and "error" not in s.lower():
            continue

        m_item = _PYTEST_PASS_ITEM_RE.match(s)
        if m_item:
            test_file = m_item.group(1).split("::", 1)[0]
            status = m_item.group(2)
            passed_files[test_file] += 1
            if status == "PASSED":
                passed_count += 1
            elif status == "SKIPPED":
                skipped_count += 1
            elif status == "XFAIL":
                xfail_count += 1
            continue

        if _PYTEST_DOTS_RE.match(s) and "F" not in s.split()[1] and "E" not in s.split()[1]:
            test_file = s.split()[0]
            dots = s.split()[1]
            passed_files[test_file] += len(dots)
            passed_count += dots.count(".")
            skipped_count += dots.count("s")
            xfail_count += dots.count("x")
            continue

        # Keep failures, errors, warnings, or unexpected diagnostic lines
        if (
            is_critical_line(l)
            or " FAILED" in s
            or " ERROR" in s
            or s.startswith("FAILED ")
            or s.startswith("ERROR ")
            or exit_code != 0
        ):
            out.append(l)

    header_bits = [f"pytest: {'PASS' if exit_code == 0 else 'FAIL'} (exit={exit_code})"]
    if summary_line:
        header_bits.append(summary_line)
    elif passed_count or skipped_count or xfail_count:
        header_bits.append(f"{passed_count} passed, {skipped_count} skipped, {xfail_count} xfail")
    if passed_files:
        header_bits.append(f"{len(passed_files)} passing files compacted")

    result = [" | ".join(header_bits)]
    result.extend(out)
    return result


_NPM_PREAMBLE_RE = re.compile(r"^>\s+\S+")
_VITEST_PASS_LINE_RE = re.compile(r"^\s*[✓✔]\s+(.+?)(?:\s+\((\d+)\s+tests?.*?\))?(?:\s+\d+\s*m?s)?\s*$")
_JEST_PASS_LINE_RE = re.compile(r"^\s*PASS\s+\S+")
_VITEST_RUN_BANNER_RE = re.compile(r"^\s*RUN\s+v\d+\.\d+")
_VITEST_SUMMARY_RE = re.compile(
    r"^\s*(?:Test Files|Tests|Test Suites|Snapshots|Start at|Duration|Time:)\s+"
)


def _compact_npm_test(lines: List[str], exit_code: int) -> List[str]:
    out: List[str] = []
    summary_lines: List[str] = []
    passed_entries = 0

    for l in lines:
        s = l.strip()
        if not s:
            continue
        if _NPM_PREAMBLE_RE.match(s) or _VITEST_RUN_BANNER_RE.match(s):
            continue
        if _VITEST_SUMMARY_RE.match(l):
            if s.startswith("Start at "):
                continue
            summary_lines.append(re.sub(r"\s{2,}", " ", s))
            continue
        if _VITEST_PASS_LINE_RE.match(l) and not is_critical_line(l):
            passed_entries += 1
            continue
        if _JEST_PASS_LINE_RE.match(l) and not is_critical_line(l):
            passed_entries += 1
            continue

        # Preserve stderr, warnings, failure blocks, stack traces, and anything on failure
        if (
            is_critical_line(l)
            or s.startswith("stderr |")
            or s.startswith("stdout |")
            or s.startswith("⎯")
            or exit_code != 0
        ):
            out.append(l)

    header = f"npm-test: {'PASS' if exit_code == 0 else 'FAIL'} (exit={exit_code})"
    if passed_entries:
        header += f" | {passed_entries} passing lines compacted"
    result = [header]
    result.extend(out)
    if summary_lines:
        result.extend(summary_lines)
    return result


_GH_CHECK_PASS_STATUSES = {"pass", "passed", "success", "neutral"}
_GH_CHECK_TTY_BOILERPLATE_RE = re.compile(
    r"^(?:All checks were successful|Some checks were not successful|\d+ cancelled,|"
    r"NAME\s+DESCRIPTION\s+ELAPSED\s+URL)$"
)


def _compact_gh_pr_checks(lines: List[str], exit_code: int) -> List[str]:
    passed: List[str] = []
    kept: List[str] = []

    for l in lines:
        s = l.strip()
        if not s:
            continue
        if _GH_CHECK_TTY_BOILERPLATE_RE.match(s):
            if "not successful" in s or ("failing" in s and not s.startswith("0 cancelled, 0 failing")):
                kept.append(s)
            continue
        # gh pr checks lines are tab-separated (piped) or multi-space separated (TTY):
        # Piped: <name>\t<status>\t<duration>\t<url>[\t<description>]
        # TTY:   ✓  <name>  [description]  <duration>  <url>
        cols = [c.strip() for c in l.split("\t") if c.strip()]
        if len(cols) < 2:
            cols = [c.strip() for c in re.split(r"\s{2,}", s) if c.strip()]

        if len(cols) >= 2 and cols[1].lower() in _GH_CHECK_PASS_STATUSES and not is_critical_line(l):
            passed.append(cols[0])
        elif len(cols) >= 2 and cols[0].lower() in ("✓", "✔", "pass") and not is_critical_line(l):
            passed.append(cols[1])
        else:
            kept.append(" | ".join(cols) if len(cols) >= 2 else s)

    out: List[str] = [
        f"gh-pr-checks: exit={exit_code} | pass={len(passed)} | non-pass/other={len(kept)}"
    ]
    out.extend(kept)
    return out


_K8S_HEALTHY_STATUSES = {"Running", "Completed", "Succeeded", "Active", "Bound", "Ready"}


def _compact_kubectl_get(lines: List[str], exit_code: int) -> List[str]:
    non_empty = [l.strip() for l in lines if l.strip()]
    if not non_empty:
        return [f"kubectl-get: empty (exit={exit_code})"]
    if exit_code != 0 and not any("NAME" in l and ("STATUS" in l or "READY" in l) for l in non_empty[:3]):
        return non_empty

    header_idx = -1
    for i, l in enumerate(non_empty[:3]):
        if "NAME" in l.split():
            header_idx = i
            break

    if header_idx == -1:
        return [re.sub(r"\s{2,}", " | ", l) for l in non_empty]

    headers = re.split(r"\s{2,}", non_empty[header_idx])
    upper_h = [h.upper() for h in headers]
    has_status = "STATUS" in upper_h
    has_ready = "READY" in upper_h
    has_restarts = "RESTARTS" in upper_h
    has_ns = "NAMESPACE" in upper_h

    idx_status = upper_h.index("STATUS") if has_status else -1
    idx_ready = upper_h.index("READY") if has_ready else -1
    idx_restarts = upper_h.index("RESTARTS") if has_restarts else -1
    idx_ns = upper_h.index("NAMESPACE") if has_ns else -1

    healthy_counts: Counter[str] = Counter()
    ns_set = set()
    kept_rows: List[str] = []
    pre_header = non_empty[:header_idx]

    for row in non_empty[header_idx + 1 :]:
        if is_critical_line(row):
            kept_rows.append(re.sub(r"\s{2,}", " | ", row))
            continue
        cols = re.split(r"\s{2,}", row)
        if len(cols) < len(headers) - 1:
            kept_rows.append(re.sub(r"\s{2,}", " | ", row))
            continue

        is_healthy = False
        if has_status and idx_status < len(cols):
            st = cols[idx_status]
            if st in _K8S_HEALTHY_STATUSES:
                is_healthy = True
                if has_ready and idx_ready < len(cols) and "/" in cols[idx_ready]:
                    r_cur, r_des = cols[idx_ready].split("/", 1)
                    if r_cur.isdigit() and r_des.isdigit():
                        if st == "Running" and int(r_cur) < int(r_des):
                            is_healthy = False
                if has_restarts and idx_restarts < len(cols):
                    m_rst = re.match(r"^(\d+)", cols[idx_restarts])
                    if m_rst and int(m_rst.group(1)) > 0:
                        is_healthy = False
            if is_healthy:
                healthy_counts[st] += 1
                if has_ns and idx_ns < len(cols):
                    ns_set.add(cols[idx_ns])
                continue

        kept_rows.append(re.sub(r"\s{2,}", " | ", row))

    out: List[str] = list(pre_header)
    total_healthy = sum(healthy_counts.values())
    summary = f"kubectl-get: exit={exit_code} | healthy_compacted={total_healthy}"
    if healthy_counts:
        breakdown = ", ".join(f"{k}={v}" for k, v in sorted(healthy_counts.items()))
        summary += f" ({breakdown})"
    if ns_set:
        summary += f" across {len(ns_set)} namespaces"
    summary += f" | attention_rows={len(kept_rows)}"
    out.append(summary)
    if kept_rows:
        out.append(" | ".join(headers))
        out.extend(kept_rows)
    return out


def _compact_generic(lines: List[str], exit_code: int) -> List[str]:
    out: List[str] = []
    prev: Optional[str] = None
    repeat_count = 0

    def flush_repeat() -> None:
        nonlocal repeat_count
        if repeat_count > 1:
            out.append(f"  [repeated {repeat_count}x]")
        elif repeat_count == 1 and prev is not None:
            out.append(prev)
        repeat_count = 0

    for l in lines:
        if not l.strip():
            flush_repeat()
            if out and out[-1] != "":
                out.append("")
            prev = None
            continue
        if l == prev and not is_critical_line(l):
            repeat_count += 1
            continue
        flush_repeat()
        out.append(l)
        prev = l
    flush_repeat()
    return [l for l in out if l != "" or exit_code != 0]


def enforce_critical_retention(
    normalized_raw: List[str], compacted: List[str], exit_code: int
) -> Tuple[List[str], int]:
    """Guarantee 100% of critical diagnostic lines & traceback tails are preserved."""
    compacted_set = {l.strip() for l in compacted}
    missing: List[str] = []
    in_traceback = False

    for l in normalized_raw:
        s = l.strip()
        if not s:
            if in_traceback:
                in_traceback = False
            continue
        if "Traceback (most recent call last):" in l:
            in_traceback = True
        must_keep = is_critical_line(l) or (in_traceback and exit_code != 0)
        if must_keep and s not in compacted_set:
            missing.append(l)
            compacted_set.add(s)

    if not missing:
        return compacted, 0

    augmented = list(compacted)
    augmented.append("[retained-diagnostics]")
    augmented.extend(missing)
    return augmented, len(missing)


def compact_output(
    raw_text: str,
    exit_code: int = 0,
    family: str = "generic",
    *,
    tee_dir: Optional[str] = DEFAULT_TEE_DIR,
    always_tee: bool = False,
) -> CompactionResult:
    """Compact raw CLI output while enforcing 100% error/warning retention."""
    tee_log_path: Optional[str] = None
    if (exit_code != 0 or always_tee) and tee_dir:
        tee_log_path = write_tee_log(raw_text, family, tee_dir=tee_dir)

    normalized = normalize_terminal_output(raw_text)

    if family == "git-status":
        compacted_lines = _compact_git_status(normalized, exit_code)
    elif family == "git-diff":
        compacted_lines = _compact_git_diff(normalized, exit_code)
    elif family == "git-log":
        compacted_lines = _compact_git_log(normalized, exit_code)
    elif family == "pytest":
        compacted_lines = _compact_pytest(normalized, exit_code)
    elif family == "npm-test":
        compacted_lines = _compact_npm_test(normalized, exit_code)
    elif family == "gh-pr-checks":
        compacted_lines = _compact_gh_pr_checks(normalized, exit_code)
    elif family == "kubectl-get":
        compacted_lines = _compact_kubectl_get(normalized, exit_code)
    else:
        compacted_lines = _compact_generic(normalized, exit_code)

    compacted_lines, extra_retained = enforce_critical_retention(
        normalized, compacted_lines, exit_code
    )

    if tee_log_path is not None:
        compacted_lines.append(
            f"[compact_cmd] family={family} exit={exit_code} raw_log={tee_log_path}"
        )

    compacted_text = "\n".join(compacted_lines) + ("\n" if compacted_lines else "")

    raw_bytes = len(raw_text.encode("utf-8", errors="replace"))
    compacted_bytes = len(compacted_text.encode("utf-8", errors="replace"))

    return CompactionResult(
        family=family,
        exit_code=exit_code,
        raw_text=raw_text,
        compacted_text=compacted_text,
        raw_bytes=raw_bytes,
        compacted_bytes=compacted_bytes,
        raw_chars=len(raw_text),
        compacted_chars=len(compacted_text),
        raw_words=len(raw_text.split()),
        compacted_words=len(compacted_text.split()),
        raw_lines=len(raw_text.splitlines()),
        compacted_lines=len(compacted_text.splitlines()),
        tee_log_path=tee_log_path,
        retained_extra_lines=extra_retained,
    )


def run_and_compact(
    cmd: Sequence[str],
    *,
    cwd: Optional[str] = None,
    env: Optional[Dict[str, str]] = None,
    family: str = "auto",
    tee_dir: Optional[str] = DEFAULT_TEE_DIR,
    always_tee: bool = False,
    timeout: Optional[int] = 180,
) -> CompactionResult:
    """Execute cmd, capture combined stdout+stderr, and return CompactionResult."""
    resolved_family = detect_family(cmd) if family == "auto" else family
    proc = subprocess.run(
        list(cmd),
        cwd=cwd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
        timeout=timeout,
    )
    return compact_output(
        proc.stdout,
        exit_code=proc.returncode,
        family=resolved_family,
        tee_dir=tee_dir,
        always_tee=always_tee,
    )


def _parse_args(argv: Sequence[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Strict-FOSS (Apache-2.0) stdlib CLI output compactor.",
        usage="compact_cmd.py [options] -- <command> [args...]",
    )
    parser.add_argument(
        "--family",
        choices=_SUPPORTED_FAMILIES,
        default="auto",
        help="Command family parser (default: auto).",
    )
    parser.add_argument(
        "--tee-dir",
        default=DEFAULT_TEE_DIR,
        help=f"Directory for raw unfiltered logs on non-zero exit (default: {DEFAULT_TEE_DIR}).",
    )
    parser.add_argument(
        "--always-tee",
        action="store_true",
        help="Always save raw unfiltered output even when exit code is 0.",
    )
    parser.add_argument(
        "--json-metrics",
        action="store_true",
        help="Emit JSON metrics summary to stderr.",
    )
    parser.add_argument(
        "--stdin-exit-code",
        type=int,
        default=None,
        help="Read raw output from stdin instead of executing a command, using this exit code.",
    )
    parser.add_argument(
        "cmd",
        nargs=argparse.REMAINDER,
        help="Command to execute (prefix with --).",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = _parse_args(sys.argv[1:] if argv is None else argv)

    if args.stdin_exit_code is not None:
        raw_text = sys.stdin.read()
        family = "generic" if args.family == "auto" else args.family
        res = compact_output(
            raw_text,
            exit_code=args.stdin_exit_code,
            family=family,
            tee_dir=args.tee_dir,
            always_tee=args.always_tee,
        )
    else:
        cmd = list(args.cmd)
        if cmd and cmd[0] == "--":
            cmd = cmd[1:]
        if not cmd:
            sys.stderr.write("compact_cmd.py: missing command after --\n")
            return 2
        res = run_and_compact(
            cmd,
            family=args.family,
            tee_dir=args.tee_dir,
            always_tee=args.always_tee,
        )

    sys.stdout.write(res.compacted_text)
    if args.json_metrics:
        sys.stderr.write(json.dumps(res.to_metrics(), sort_keys=True) + "\n")
    return res.exit_code


if __name__ == "__main__":
    raise SystemExit(main())
