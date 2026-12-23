#!/usr/bin/env python3
# Vendored from jonhill90/skills@f2c6b8ab9b8f33117630e45eb69e006648c9cf27,
# skills/doc-standards/scripts/check_docs.py. To update it, copy that file again from a newer commit, change the
# commit here and keep the lines marked LOCAL. Run from the repository root: scripts/check_docs.py (see docs/README.md).
# LOCAL: this repository numbers its standards (STD-NNNN), aligns kind: adr with jonhill90/central-hub's full
# MADR 4 contract (decision-makers, proposed-by, date, waits-on, supersedes/superseded-by, revisit-when,
# accepted-evidence, Exit path, graph integrity, and docs/decisions/CORRECTIONS.md).
"""Check a repository's docs/ against the nine doc-standards kinds.

The kind of each document comes from its path (see KINDS). For every file
in a kind's path this checks the front matter contract, the status values,
the dates, the required sections, and the generated decisions index. For
every Markdown file under docs/ it checks that relative links resolve. A
file outside every kind's path is not this check's business beyond links.

Usage: check_docs.py [root] [--docs-dir docs] [--json] [--report-only] [--write-index]

Exit 0: no violations (or --report-only). 1: violations. 2: usage error.
Python standard library only, so a repository can vendor this one file.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from collections import Counter
from dataclasses import asdict, dataclass
from pathlib import Path
from urllib.parse import unquote

REQUIRED_FIELDS = ("id", "kind", "title", "status", "created", "updated")
CORE_STATUSES = ("draft", "proposed", "accepted", "superseded")


@dataclass(frozen=True)
class Kind:
    name: str
    pattern: re.Pattern
    extra_statuses: tuple[str, ...] = ()
    sections: tuple[str, ...] = ()
    allowed_statuses: tuple[str, ...] | None = None  # LOCAL: exact status set override (e.g. ADR lifecycle without draft)

    @property
    def statuses(self) -> tuple[str, ...]:
        if self.allowed_statuses is not None:
            return self.allowed_statuses
        return CORE_STATUSES + self.extra_statuses


# Paths are relative to the docs directory. Group 1, when present, is the
# leading number or date in the file name.
KINDS = (
    Kind("prd", re.compile(r"PRD\.md"), (),
         ("Problem", "Goals", "Non-goals", "Success criteria")),
    Kind("architecture", re.compile(r"architecture\.md"), (),
         ("Overview", "Components", "Data flow")),
    Kind("adr", re.compile(r"decisions/(\d{4})-[a-z0-9-]+\.md"), (),  # LOCAL: central-hub MADR 4 lifecycle & sections
         ("Context and Problem Statement", "Decision Drivers", "Considered Options",
          "Decision Outcome", "Pros and Cons of the Options", "More Information"),
         allowed_statuses=("proposed", "accepted", "rejected", "parked", "superseded", "deprecated")),
    Kind("spec", re.compile(r"specs/(\d{4}|\d{4}-(?:0[1-9]|1[0-2]))-[a-z][a-z0-9-]*\.md"), ("done", "dropped"),
         ("Context", "Approach", "Acceptance criteria")),
    Kind("reference", re.compile(r"reference/[a-z0-9-]+\.md")),
    Kind("runbook", re.compile(r"runbooks/[a-z0-9]+-[a-z0-9-]+\.md"), ("retired",),
         ("Prerequisites", "Steps", "If it fails", "Cleanup")),
    Kind("glossary", re.compile(r"glossary\.md"), (), ("Terms",)),
    Kind("standard", re.compile(r"standards/(\d{4})-[a-z0-9-]+\.md"), ("deprecated", "retired"),  # LOCAL: number required
         ("Rule", "Rationale", "How it is checked")),
    Kind("postmortem", re.compile(r"postmortems/(\d{4}-\d{2}-\d{2})-[a-z0-9-]+\.md"), (),
         ("Summary", "Impact", "Timeline", "Root cause", "Action items")),
)
# LOCAL: prefixes enforced per numbered kind, auxiliary files allowed in kind folders, and MADR 4 ADR contract.
ID_PREFIXES = {"adr": "D", "standard": "STD"}
FOLDER_AUX_FILES = {"decisions": {"README.md", "CORRECTIONS.md"}}
ADR_EVIDENCE_STATUSES = ("accepted", "superseded", "deprecated")
ADR_EVIDENCE_FIELDS = (
    "approved-by", "approved-at", "approved-commit", "approval-ref",
    "approval-names", "check", "merged",
)
ADR_ALLOWED_KEYS = frozenset({
    "id", "kind", "title", "status", "date", "created", "updated",
    "decision-makers", "proposed-by", "consulted", "informed",
    "waits-on", "supersedes", "superseded-by", "accepted-evidence", "revisit-when",
})
ADR_APPROVED_BY = ("owner", "agents")
ADR_OUTCOME_SUBSECTIONS = ("Consequences", "Confirmation", "Exit path")
DECISION_ID = re.compile(r"^D-\d{4}$")
WAITS_ON_ID = re.compile(r"^(D-\d{4}|TASK-\d{4})$")
UTC_TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
COMMIT_SHA40 = re.compile(r"^[0-9a-f]{40}$")
LEGACY_APPROVED_AT = re.compile(r"^(\d{4}-\d{2}-\d{2}), the date in the record; no time was recorded$")
LEGACY_APPROVED_COMMIT = "not recorded in this repository"
KIND_FOLDERS = {k.pattern.pattern.split("/")[0]: k.name for k in KINDS if "/" in k.pattern.pattern}

INDEX_START = "<!-- doc-standards:index:start -->"
INDEX_END = "<!-- doc-standards:index:end -->"
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
NUMBERED_ID = re.compile(r"^[A-Z][A-Z0-9]*-(\d{4})$")
KEY_LINE = re.compile(r"^([A-Za-z0-9_-]+):(?:\s+(.*?))?\s*$")
FENCE = re.compile(r"^\s*(```|~~~)")
INLINE_LINK = re.compile(r"\]\(\s*<?([^)\s>]+)>?(?:\s+[\"'][^)]*)?\)")
REF_LINK = re.compile(r"^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)")
CODE_SPAN = re.compile(r"`[^`]*`")
SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")


@dataclass
class Violation:
    path: str
    line: int
    rule: str
    message: str


class FrontMatterError(ValueError):
    def __init__(self, line: int, message: str) -> None:
        super().__init__(message)
        self.line = line


def _scalar(raw: str):
    raw = raw.strip()
    if raw[:1] in "\"'" and raw[-1:] == raw[:1] and len(raw) >= 2:
        return raw[1:-1]
    raw = re.sub(r"\s+#.*$", "", raw)
    if raw in ("", "~", "null", "Null", "NULL"):
        return None
    # LOCAL: complete YAML 1.2 Core Schema (§10.3.2) scalar typing so unquoted non-strings are not misread as strings.
    if raw in ("true", "True", "TRUE"):
        return True
    if raw in ("false", "False", "FALSE"):
        return False
    if re.fullmatch(r"[+-]?[0-9]+", raw):
        try:
            return int(raw)
        except ValueError:
            return 0
    if re.fullmatch(r"0o[0-7]+", raw):
        try:
            return int(raw, 8)
        except ValueError:
            return 0
    if re.fullmatch(r"0x[0-9a-fA-F]+", raw):
        try:
            return int(raw, 16)
        except ValueError:
            return 0
    if re.fullmatch(r"[+-]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][+-]?[0-9]+)?", raw):
        return float(raw)
    if re.fullmatch(r"[+-]?\.(?:inf|Inf|INF)", raw):
        return float("-inf") if raw.startswith("-") else float("inf")
    if re.fullmatch(r"\.(?:nan|NaN|NAN)", raw):
        return float("nan")
    return raw


def _parse_value(raw: str, label: str, number: int, depth: int = 0):
    if depth > 16:
        raise FrontMatterError(number, f"excessive nesting for {label}")
    raw = raw.strip()
    if raw.startswith("["):
        if not raw.endswith("]"):
            raise FrontMatterError(number, f"unclosed list for {label}")
        inner = raw[1:-1].strip()
        return [_parse_value(v, label, number, depth + 1) for v in inner.split(",")] if inner else []
    if raw.startswith("{"):
        if not raw.endswith("}"):
            raise FrontMatterError(number, f"unclosed mapping for {label}")
        return {}
    return _scalar(raw)


def parse_front_matter(text: str) -> tuple[dict | None, int]:
    """Return (front matter, line number where the body starts).

    A deliberately small YAML subset: flat `key: value` scalars, flow lists
    `[a, b]`, block lists of `- item`, and one-level nested `key: value`
    mappings (such as `accepted-evidence`). Front matter is None when the
    file does not open with `---`. Raises FrontMatterError on anything else.
    """
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return None, 1
    try:
        end = next(i for i in range(1, len(lines)) if lines[i].strip() == "---")
    except StopIteration:
        raise FrontMatterError(1, "front matter opened with --- but never closed") from None
    data: dict = {}
    key = None
    for n in range(1, end):
        line, number = lines[n], n + 1
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if line[0] in " \t" or line.startswith("- "):
            if key is None:
                raise FrontMatterError(number, "indented line with no key above it")
            item = line.strip()
            if item.startswith("- ") or item == "-":
                if data[key] is None:
                    data[key] = []
                if isinstance(data[key], list):
                    data[key].append(_parse_value(item[1:], f"{key!r}", number))
                    continue
            if data[key] is None or isinstance(data[key], dict):
                data[key] = data[key] or {}
                # LOCAL: parse one-level nested key: value mappings (e.g. accepted-evidence) and reject malformed lines.
                sub_m = KEY_LINE.match(item)
                if not sub_m:
                    raise FrontMatterError(number, f"not a nested `key: value` line under {key!r}: {item!r}")
                sub_key, sub_raw = sub_m.group(1), sub_m.group(2) or ""
                if sub_key in data[key]:
                    raise FrontMatterError(number, f"duplicate key {sub_key!r} under {key!r}")
                data[key][sub_key] = _parse_value(sub_raw, f"{sub_key!r} under {key!r}", number)
                continue
            raise FrontMatterError(number, f"cannot read nested value under {key!r}")
        m = KEY_LINE.match(line)
        if not m:
            raise FrontMatterError(number, f"not a `key: value` line: {line.strip()!r}")
        key, raw = m.group(1), m.group(2) or ""
        if key in data:
            raise FrontMatterError(number, f"duplicate key {key!r}")
        data[key] = _parse_value(raw, f"{key!r}", number)
    return data, end + 2


def classify(rel: str) -> tuple[Kind | None, str | None]:
    for kind in KINDS:
        m = kind.pattern.fullmatch(rel)
        if m:
            return kind, (m.group(1) if m.groups() else None)
    return None, None


def headings(lines: list[str]) -> list[str]:
    found, fenced = [], False
    for line in lines:
        if FENCE.match(line):
            fenced = not fenced
        elif not fenced and line.startswith("## "):
            found.append(line[3:].strip().rstrip("#").strip())
    return found


def section_body(lines: list[str], title: str) -> list[str]:
    body, inside, fenced = [], False, False
    for line in lines:
        if FENCE.match(line):
            fenced = not fenced
        if not fenced and line.startswith("## "):
            inside = line[3:].strip().lower() == title.lower()
            continue
        if inside:
            body.append(line)
    return body


# LOCAL: helpers for checking required ### subsections (e.g. Exit path under Decision Outcome).
def subheadings(lines: list[str]) -> list[str]:
    found, fenced = [], False
    for line in lines:
        if FENCE.match(line):
            fenced = not fenced
        elif not fenced and line.startswith("### "):
            found.append(line[4:].strip().rstrip("#").strip())
    return found


def subsection_body(lines: list[str], title: str) -> list[str]:
    body, inside, fenced = [], False, False
    for line in lines:
        if FENCE.match(line):
            fenced = not fenced
        if not fenced and (line.startswith("## ") or line.startswith("### ")):
            inside = line.startswith("### ") and line[4:].strip().rstrip("#").strip().lower() == title.lower()
            continue
        if inside:
            body.append(line)
    return body


def _date(value) -> dt.date | None:
    if not isinstance(value, str) or not DATE.match(value):
        return None
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        return None


def _valid_approved_at(value: str) -> bool:
    if UTC_TIMESTAMP.match(value):
        try:
            dt.datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")
            return True
        except ValueError:
            return False
    if _date(value) is not None:
        return True
    m = LEGACY_APPROVED_AT.match(value)
    return bool(m and _date(m.group(1)) is not None)


def _valid_approved_commit(value: str) -> bool:
    return bool(COMMIT_SHA40.match(value) or value == LEGACY_APPROVED_COMMIT)


def _check_adr(rel: str, fm: dict, body: list[str], body_line: int, present: set[str]) -> list[Violation]:
    """LOCAL: enforce jonhill90/central-hub's full MADR 4 contract on kind: adr records."""
    out: list[Violation] = []
    extra_top = sorted(set(fm) - ADR_ALLOWED_KEYS)
    if extra_top:
        out.append(Violation(rel, 1, "unexpected-field",
                             f"ADR front matter has unexpected key(s): {', '.join(extra_top)}"))

    if _date(fm.get("date")) is None:
        out.append(Violation(rel, 1, "bad-date", "ADR front matter needs `date` as a real YYYY-MM-DD date"))

    makers = fm.get("decision-makers")
    if not isinstance(makers, list) or not makers or any(not isinstance(m, str) or not m.strip() for m in makers):
        out.append(Violation(rel, 1, "missing-field", "ADR front matter needs non-empty list `decision-makers`"))

    for field in ("proposed-by", "revisit-when"):
        val = fm.get(field)
        if not isinstance(val, str) or not val.strip():
            out.append(Violation(rel, 1, "missing-field", f"ADR front matter needs non-empty `{field}`"))

    consulted = fm.get("consulted")
    if not isinstance(consulted, list) or any(not isinstance(c, str) or not c.strip() for c in consulted):
        out.append(Violation(rel, 1, "missing-field", "ADR front matter needs list `consulted` (use [] when none)"))

    if "informed" in fm:
        informed = fm.get("informed")
        if not isinstance(informed, list) or any(not isinstance(i, str) or not i.strip() for i in informed):
            out.append(Violation(rel, 1, "bad-field", "ADR front matter `informed` must be a list of strings"))

    waits = fm.get("waits-on")
    if not isinstance(waits, list):
        out.append(Violation(rel, 1, "missing-field", "ADR front matter needs list `waits-on` (use [] when none)"))
    else:
        seen_waits: set[str] = set()
        for ref in waits:
            if not isinstance(ref, str) or not WAITS_ON_ID.match(ref):
                out.append(Violation(rel, 1, "bad-waits-on",
                                     f"waits-on entry {ref!r} must match D-NNNN or TASK-NNNN"))
            elif ref in seen_waits:
                out.append(Violation(rel, 1, "duplicate-waits-on", f"duplicate waits-on entry {ref!r}"))
            else:
                seen_waits.add(ref)

    supersedes = fm.get("supersedes")
    if not isinstance(supersedes, list):
        out.append(Violation(rel, 1, "missing-field", "ADR front matter needs list `supersedes` (use [] when none)"))
    else:
        seen_sup: set[str] = set()
        for ref in supersedes:
            if not isinstance(ref, str) or not DECISION_ID.match(ref):
                out.append(Violation(rel, 1, "bad-supersedes",
                                     f"supersedes entry {ref!r} must match D-NNNN"))
            elif ref in seen_sup:
                out.append(Violation(rel, 1, "duplicate-supersedes", f"duplicate supersedes entry {ref!r}"))
            else:
                seen_sup.add(ref)

    if "superseded-by" not in fm:
        out.append(Violation(rel, 1, "missing-field", "ADR front matter needs `superseded-by` (leave empty when none)"))
    elif fm["superseded-by"] is not None:
        val = fm["superseded-by"]
        if not isinstance(val, str) or not DECISION_ID.match(val):
            out.append(Violation(rel, 1, "bad-superseded-by",
                                 f"superseded-by {val!r} must be empty or D-NNNN"))

    status = fm.get("status")
    ev = fm.get("accepted-evidence")
    has_ev = "accepted-evidence" in fm
    if status in ADR_EVIDENCE_STATUSES and (not isinstance(ev, dict) or not ev):
        out.append(Violation(rel, 1, "missing-accepted-evidence",
                             f"an ADR with status {status!r} requires an `accepted-evidence` mapping"))
    elif has_ev:
        if not isinstance(ev, dict) or not ev:
            out.append(Violation(rel, 1, "bad-accepted-evidence",
                                 "accepted-evidence must be a non-empty mapping when present"))
        else:
            extra_ev = sorted(set(ev) - set(ADR_EVIDENCE_FIELDS))
            if extra_ev:
                out.append(Violation(rel, 1, "bad-accepted-evidence",
                                     f"accepted-evidence has unexpected key(s): {', '.join(extra_ev)}"))
            for field in ADR_EVIDENCE_FIELDS:
                val = ev.get(field)
                if not isinstance(val, str) or not val.strip():
                    out.append(Violation(rel, 1, "incomplete-accepted-evidence",
                                         f"accepted-evidence needs non-empty `{field}`"))
            if ev.get("approved-by") not in ADR_APPROVED_BY:
                out.append(Violation(rel, 1, "bad-accepted-evidence",
                                     f"accepted-evidence.approved-by {ev.get('approved-by')!r} "
                                     f"must be one of: {', '.join(ADR_APPROVED_BY)}"))
            at_val = ev.get("approved-at")
            if isinstance(at_val, str) and at_val.strip() and not _valid_approved_at(at_val):
                out.append(Violation(rel, 1, "bad-accepted-evidence",
                                     f"accepted-evidence.approved-at {at_val!r} must be UTC YYYY-MM-DDTHH:MM:SSZ or YYYY-MM-DD"))
            commit_val = ev.get("approved-commit")
            if isinstance(commit_val, str) and commit_val.strip() and not _valid_approved_commit(commit_val):
                out.append(Violation(rel, 1, "bad-accepted-evidence",
                                     f"accepted-evidence.approved-commit {commit_val!r} must be a 40-char lowercase hex SHA"))

    if "decision outcome" in present:
        outcome = section_body(body, "Decision Outcome")
        subs = {h.lower() for h in subheadings(outcome)}
        for sub in ADR_OUTCOME_SUBSECTIONS:
            if sub.lower() not in subs:
                out.append(Violation(rel, body_line, "missing-subsection",
                                     f"ADR `## Decision Outcome` needs a `### {sub}` subsection"))
        if "exit path" in subs:
            exit_lines = [ln for ln in subsection_body(outcome, "Exit path") if ln.strip()]
            if not exit_lines:
                out.append(Violation(rel, body_line, "empty-exit-path",
                                     "ADR `### Exit path` subsection must explain how to leave or reverse the decision"))
    return out


def check_document(rel: str, text: str, kind: Kind, number: str | None) -> tuple[list[Violation], dict]:
    out: list[Violation] = []
    try:
        fm, body_line = parse_front_matter(text)
    except FrontMatterError as exc:
        return [Violation(rel, exc.line, "front-matter-syntax", str(exc))], {}
    if fm is None:
        return [Violation(rel, 1, "no-front-matter", "file does not open with a --- front matter block")], {}

    for field in REQUIRED_FIELDS:
        val = fm.get(field)
        if val in (None, "", []) or not isinstance(val, str):
            out.append(Violation(rel, 1, "missing-field", f"front matter needs string `{field}`"))
    if fm.get("kind") and fm["kind"] != kind.name:
        out.append(Violation(rel, 1, "kind-mismatch", f"kind is {fm['kind']!r} but the path makes it {kind.name!r}"))
    status = fm.get("status")
    if status and status not in kind.statuses:
        out.append(Violation(rel, 1, "bad-status", f"status {status!r} is not one of: {', '.join(kind.statuses)}"))
    dates = {}
    for field in ("created", "updated"):
        if fm.get(field) is not None:
            dates[field] = _date(fm[field])
            if dates[field] is None:
                out.append(Violation(rel, 1, "bad-date", f"{field} {fm[field]!r} is not a real YYYY-MM-DD date"))
    if dates.get("created") and dates.get("updated") and dates["updated"] < dates["created"]:
        out.append(Violation(rel, 1, "bad-date", "updated is earlier than created"))
    if status == "superseded" and not fm.get("superseded-by"):
        out.append(Violation(rel, 1, "missing-successor", "a superseded document names its successor in `superseded-by`"))
    if number and len(number) == 4 and fm.get("id"):
        m = NUMBERED_ID.match(str(fm["id"]))
        if not m or m.group(1) != number:
            out.append(Violation(rel, 1, "id-mismatch", f"id {fm['id']!r} should be <PREFIX>-{number} to match the file name"))
        elif kind.name in ID_PREFIXES and fm["id"] != f"{ID_PREFIXES[kind.name]}-{number}":  # LOCAL
            out.append(Violation(rel, 1, "id-prefix", f"id {fm['id']!r} should be {ID_PREFIXES[kind.name]}-{number}"))

    body = text.splitlines()[body_line - 1:]
    present = {h.lower() for h in headings(body)}
    for section in kind.sections:
        if section.lower() not in present:
            out.append(Violation(rel, body_line, "missing-section", f"needs a `## {section}` section"))
    if kind.name == "spec" and "acceptance criteria" in present:
        items = [ln for ln in section_body(body, "Acceptance criteria") if re.match(r"^\s*(?:[-*+]|\d+\.)\s+\S", ln)]
        if not items:
            out.append(Violation(rel, body_line, "empty-acceptance-criteria",
                                 "list each acceptance criterion, naming the test that proves it"))
    if kind.name == "adr":  # LOCAL
        out.extend(_check_adr(rel, fm, body, body_line, present))
    return out, fm


def check_links(root: Path, path: Path, rel: str, text: str) -> list[Violation]:
    out, fenced = [], False
    for number, line in enumerate(text.splitlines(), 1):
        if FENCE.match(line):
            fenced = not fenced
            continue
        if fenced:
            continue
        line = CODE_SPAN.sub("", line)
        targets = INLINE_LINK.findall(line) + REF_LINK.findall(line)
        for raw in targets:
            if raw.startswith("#") or SCHEME.match(raw):
                continue
            target = unquote(raw.split("#", 1)[0].split("?", 1)[0])
            if not target:
                continue
            resolved = root / target.lstrip("/") if target.startswith("/") else path.parent / target
            if not resolved.exists():
                out.append(Violation(rel, number, "broken-link", f"relative link does not resolve: {raw}"))
    return out


def _cell(value) -> str:
    return str(value if value is not None else "").replace("|", "\\|")


def render_index(records: list[tuple[str, dict]]) -> str:
    # LOCAL: match jonhill90/central-hub's generated decisions table columns (ID | Title | Status | Waits on | Date).
    rows = ["| ID | Title | Status | Waits on | Date |", "|---|---|---|---|---|"]
    for name, fm in sorted(records):
        waits = fm.get("waits-on") or []
        waits_str = ", ".join(str(x) for x in waits) if isinstance(waits, list) and waits else "—"
        date_val = fm.get("date") or fm.get("updated") or ""
        rows.append(f"| [{_cell(fm.get('id'))}]({name}) | {_cell(fm.get('title'))} | "
                    f"{_cell(fm.get('status'))} | {_cell(waits_str)} | {_cell(date_val)} |")
    return f"{INDEX_START}\n\nGenerated by `check_docs.py --write-index`; do not hand-edit.\n\n" \
           + "\n".join(rows) + f"\n\n{INDEX_END}"


def write_index(readme: Path, block: str) -> None:
    if not readme.exists():
        readme.write_text(f"# Decisions\n\n{block}\n")
        return
    text = readme.read_text()
    if INDEX_START in text and INDEX_END in text:
        head, rest = text.split(INDEX_START, 1)
        text = head + block + rest.split(INDEX_END, 1)[1]
    else:
        text = text.rstrip("\n") + f"\n\n{block}\n"
    readme.write_text(text)


def _check_adr_graph(decisions: dict[str, tuple[str, dict]]) -> list[Violation]:
    """LOCAL: verify waits-on and supersedes/superseded-by links resolve, are symmetric, and have no cycles."""
    out: list[Violation] = []
    for did, (shown, fm) in sorted(decisions.items()):
        waits_list = fm.get("waits-on") if isinstance(fm.get("waits-on"), list) else []
        for ref in waits_list:
            if isinstance(ref, str) and ref.startswith("D-") and ref not in decisions:
                out.append(Violation(shown, 1, "unresolved-waits-on", f"waits-on {ref} has no record"))
        supersedes_list = fm.get("supersedes") if isinstance(fm.get("supersedes"), list) else []
        for ref in supersedes_list:
            if not isinstance(ref, str):
                continue
            if ref == did:
                out.append(Violation(shown, 1, "supersedes-cycle", f"supersedes cannot reference itself ({did})"))
                continue
            other = decisions.get(ref)
            if not other:
                out.append(Violation(shown, 1, "unresolved-supersedes", f"supersedes {ref} has no record"))
                continue
            if other[1].get("superseded-by") != did:
                out.append(Violation(other[0], 1, "asymmetric-supersedes",
                                     f"superseded-by should be {did} ({shown} says supersedes {ref})"))
        back = fm.get("superseded-by")
        if isinstance(back, str) and back:
            if back == did:
                out.append(Violation(shown, 1, "supersedes-cycle", f"superseded-by cannot reference itself ({did})"))
            else:
                other = decisions.get(back)
                other_sup = other[1].get("supersedes") if other and isinstance(other[1].get("supersedes"), list) else []
                if not other or did not in other_sup:
                    out.append(Violation(shown, 1, "asymmetric-supersedes",
                                         f"superseded-by {back}, but that record does not list {did} in supersedes"))

    def check_cycles(edge_key: str, rule: str, skip_self: bool = False) -> None:
        graph = {
            d: [
                r for r in (fm.get(edge_key) if isinstance(fm.get(edge_key), list) else [])
                if isinstance(r, str) and r in decisions and (not skip_self or r != d)
            ]
            for d, (_, fm) in decisions.items()
        }
        state: dict[str, int] = {}

        def visit(node: str, trail: list[str]) -> None:
            state[node] = 1
            for nxt in graph.get(node, []):
                if state.get(nxt) == 1:
                    cycle = " -> ".join(trail + [node, nxt])
                    out.append(Violation(decisions[node][0], 1, rule, f"{edge_key} cycle: {cycle}"))
                elif not state.get(nxt):
                    visit(nxt, trail + [node])
            state[node] = 2

        for d in sorted(graph):
            if not state.get(d):
                visit(d, [])

    check_cycles("waits-on", "waits-on-cycle")
    check_cycles("supersedes", "supersedes-cycle", skip_self=True)
    return out


def check(root: Path, docs_dir: str = "docs", write: bool = False) -> tuple[int, list[Violation]]:
    docs = root / docs_dir
    out: list[Violation] = []
    checked = 0
    records: list[tuple[str, dict]] = []
    decisions: dict[str, tuple[str, dict]] = {}
    prefixes: dict[str, list[tuple[str, str]]] = {}

    # LOCAL: docs/decisions/ must stay flat (no subfolders, matching central-hub D-0016).
    decisions_dir = docs / "decisions"
    if decisions_dir.is_dir():
        for sub in sorted(decisions_dir.iterdir()):
            if sub.is_dir():
                out.append(Violation(sub.relative_to(root).as_posix(), 1, "bad-path",
                                     "decisions/ must not contain subfolders"))

    for path in sorted(docs.rglob("*.md")):
        rel = path.relative_to(docs).as_posix()
        shown = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        out.extend(check_links(root, path, shown, text))
        kind, number = classify(rel)
        if kind and kind.name == "postmortem" and _date(number) is None:
            kind = None
        if kind is None:
            folder = rel.partition("/")[0]
            allowed_aux = FOLDER_AUX_FILES.get(folder, {"README.md"})
            if folder in KIND_FOLDERS and not (
                path.name == "README.md" or (path.parent == docs / folder and path.name in allowed_aux)
            ):
                out.append(Violation(shown, 1, "bad-path",
                                     f"{folder}/ is flat and its files follow the {KIND_FOLDERS[folder]} naming rule"))
            continue
        checked += 1
        found, fm = check_document(shown, text, kind, number)
        out.extend(found)
        m = NUMBERED_ID.match(str(fm.get("id", "")))
        if number and len(number) == 4 and m:
            prefixes.setdefault(kind.name, []).append((fm["id"][: -len(m.group(1)) - 1], shown))
        if kind.name == "adr" and fm:
            records.append((path.name, fm))
            if fm.get("id"):
                did = str(fm["id"])
                if did in decisions:
                    out.append(Violation(shown, 1, "duplicate-id",
                                         f"duplicate ADR id {did} (already used by {decisions[did][0]})"))
                else:
                    decisions[did] = (shown, fm)

    if decisions:
        out.extend(_check_adr_graph(decisions))

    # Numbered IDs of one kind share one prefix, whichever the repository chose.
    for name, seen in prefixes.items():
        counts = Counter(prefix for prefix, _ in seen)
        usual = min(counts, key=lambda p: (-counts[p], p))
        for prefix, shown in seen:
            if prefix != usual:
                out.append(Violation(shown, 1, "id-prefix",
                                     f"{name} ids in this repository use {usual}-NNNN, not {prefix}-NNNN"))

    if records:
        readme = docs / "decisions" / "README.md"
        block = render_index(records)
        if write:
            write_index(readme, block)
        shown = readme.relative_to(root).as_posix()
        if not readme.exists():
            out.append(Violation(shown, 1, "index-missing", "decisions need a generated README.md index; run --write-index"))
        elif block not in readme.read_text():
            out.append(Violation(shown, 1, "index-stale", "decisions index differs from the records; run --write-index"))
    return checked, out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("root", nargs="?", default=".", help="repository root (default: .)")
    parser.add_argument("--docs-dir", default="docs", help="docs directory relative to root (default: docs)")
    parser.add_argument("--json", action="store_true", help="print a JSON report")
    parser.add_argument("--report-only", action="store_true", help="report violations but exit 0")
    parser.add_argument("--write-index", action="store_true", help="rewrite docs/decisions/README.md's index first")
    args = parser.parse_args(argv)

    root = Path(args.root)
    if not (root / args.docs_dir).is_dir():
        print(f"error: {root / args.docs_dir} is not a directory", file=sys.stderr)
        return 2
    checked, violations = check(root, args.docs_dir, write=args.write_index)
    if args.json:
        print(json.dumps({"checked": checked, "ok": not violations,
                          "violations": [asdict(v) for v in violations]}, indent=2))
    else:
        for v in violations:
            print(f"{v.path}:{v.line}: {v.rule}: {v.message}")
        print(f"{checked} documents checked, {len(violations)} violations")
    return 0 if args.report_only or not violations else 1


if __name__ == "__main__":
    sys.exit(main())
