#!/usr/bin/env python3
"""Guards on how docs cite decision records and track services/ staleness.

Ported from jonhill90/central-hub's .github/docs-check/check_adr_guards.py for
jonhill90/central-hub-app, pure Python 3 standard library only.

Four gated checks over Markdown files under docs/ and root README.md, AGENTS.md, SECURITY.md:

  retired-ids    a live citation of a retired or folded local decision ID listed under
                 "## Folded and reused numbers" in docs/decisions/CORRECTIONS.md (a number
                 held again by a live record file passes). Skips CORRECTIONS.md, history lines
                 that say retired/folded, dated log entries ("- YYYY-MM-DD ..."), immutable
                 front-matter approval facts, and cross-repo citations ("platform D-NNNN" or
                 "central-hub D-NNNN"). Citations under services/ and .github/ are counted
                 and reported (not gated).
  slug-title     a decision record whose filename slug disagrees with its title (different
                 first word, or fewer than 85% of non-stop stemmed slug words in the title).
  decision-refs  a non-ADR file that cites an owner "Decision #N" without naming a live local
                 decision record (D-NNNN with a file) or a "No ADR: <reason>" line.
  service-paths  a concrete backticked `services/...` path cited in a decision record that no
                 longer exists on disk (staleness guard across services/).

Plus staleness telemetry across services/ (live hub-mcp tool count, loop-engine graph count,
web app page count, service folders unreferenced by ADRs, and retired-ID mentions in services/
and .github/), surfaced in stdout and structured JSON via --json-report.

A finding in a file listed for that check in adr_guards_allowlist.json is a warning, not an
error. Proposed records are never allowlisted. Stale allowlist entries fail the check.

Usage: check_adr_guards.py [root] [--allowlist PATH] [--json-report]
Exit 0 on pass (warnings allowed), 1 on errors. Standard library only.
"""
from __future__ import annotations

import argparse
import ast
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_ALLOWLIST = HERE / "adr_guards_allowlist.json"
OWN_NAMES = {"check_adr_guards.py", "adr_guards_allowlist.json", "test_check_adr_guards.py"}
CHECKS = ("retired-ids", "slug-title", "decision-refs", "service-paths")

# Match D-NNNN while ignoring cross-repo citations ("platform D-NNNN", "central-hub D-NNNN",
# but NOT "central-hub-app D-NNNN" which refers to this repository).
DID = re.compile(r"(?i)(?<!platform )(?<!central-hub )(?<![\w-])D-(\d{4})(?!\d)")
FOLDED_LINE = re.compile(r"^- (D-\d{4}) \((retired|folded)\)", re.M)
EXEMPT_RETIRED = {"docs/decisions/CORRECTIONS.md"}
HISTORY = re.compile(r"\b(retired|folded)\b", re.I)
FACT = re.compile(r"^\s+(?:approved-by|approved-at|approved-commit|approval-ref|approval-names):")
DATED = re.compile(r"^\s*[-*]\s+\d{4}-\d{2}-\d{2}\b")
STOP = set("a an the and or of to in on for with as by at from its it is be into that this their".split())
OWNER_DECISION = re.compile(r"\bDecision #\w+")
SERVICE_PATH = re.compile(r"`(services/[A-Za-z0-9_./\[\]-]+)`")
FENCE = re.compile(r"^\s*(```|~~~)")


def tokens(text: str) -> list[str]:
    text = text.lower().replace("'", "").replace("\u2019", "")
    return [t for t in re.split(r"[^a-z0-9]+", text) if t]


def stem(word: str) -> str:
    for suffix in ("ing", "ed", "es", "s"):
        if word.endswith(suffix) and len(word) - len(suffix) >= 3:
            return word[: -len(suffix)]
    return word


def front_field(text: str, field: str) -> str:
    m = re.search(rf"\A---\n.*?^{re.escape(field)}:\s*(.*?)\s*$.*?^---$", text, re.S | re.M)
    return m.group(1).strip().strip("\"'") if m else ""


def slug_mismatch(slug: str, title: str) -> str:
    """Return why the slug no longer says what the title says, or ''."""
    s, t = tokens(slug), tokens(title)
    if not s or not t:
        return "empty slug or title"
    if s[0] != t[0]:
        return f"the slug starts with {s[0]!r}, the title with {t[0]!r}"
    words = [stem(w) for w in s if w not in STOP]
    have = {stem(w) for w in t}
    missing = [w for w in words if w not in have]
    if words and 1 - len(missing) / len(words) < 0.85:
        return f"slug words missing from the title: {', '.join(missing)}"
    return ""


def retired_ids(root: Path) -> set[str]:
    """IDs listed as retired or folded in CORRECTIONS.md that no record file holds again."""
    corrections = root / "docs/decisions/CORRECTIONS.md"
    if not corrections.exists():
        return set()
    text = corrections.read_text(encoding="utf-8", errors="replace")
    if "## Folded and reused numbers" not in text:
        return set()
    part = text.split("## Folded and reused numbers", 1)[-1].split("\n## ", 1)[0]
    held = {f"D-{p.name[:4]}" for p in (root / "docs/decisions").glob("[0-9][0-9][0-9][0-9]-*.md")}
    return {m.group(1) for m in FOLDED_LINE.finditer(part)} - held


def scanned(root: Path) -> list[Path]:
    files = sorted(root.glob("docs/**/*.md"))
    files += [root / n for n in ("README.md", "AGENTS.md", "SECURITY.md") if (root / n).is_file()]
    return [p for p in files if p.is_file() and not p.is_symlink()]


def collect_live_counts(root: Path) -> dict[str, int | None]:
    """Read live counts directly from services/ (pure stdlib, no side effects)."""
    counts: dict[str, int | None] = {
        "hub_mcp_tools": None,
        "hub_mcp_read_tools": None,
        "hub_mcp_admin_tools": None,
        "loop_graphs": None,
        "web_pages": None,
    }
    server_py = root / "services/mcp/src/hub_mcp/server.py"
    if server_py.is_file():
        try:
            tree = ast.parse(server_py.read_text(encoding="utf-8", errors="replace"))
            tools = admin = 0
            for node in tree.body:
                if isinstance(node, ast.FunctionDef) and any(
                    isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "tool"
                    for d in node.decorator_list
                ):
                    tools += 1
                    if re.search(r"Admins? only|admin-only|forbidden_admin_required", ast.get_docstring(node) or ""):
                        admin += 1
            counts["hub_mcp_tools"] = tools
            counts["hub_mcp_admin_tools"] = admin
            counts["hub_mcp_read_tools"] = tools - admin
        except (SyntaxError, OSError):
            pass

    graphs_dir = root / "services/loop-engine/graphs"
    if graphs_dir.is_dir():
        counts["loop_graphs"] = len(list(graphs_dir.glob("*.json")))

    web_app_dir = root / "services/web/src/app"
    if web_app_dir.is_dir():
        root_page = 1 if (web_app_dir / "page.tsx").is_file() else 0
        counts["web_pages"] = root_page + len(list(web_app_dir.glob("*/page.tsx")))

    return counts


def allowlist_ineligible_reason(root: Path, rel: str) -> str | None:
    """Return why rel may not be allowlisted, or None if it is eligible.

    Only accepted/settled decision records, done specs, and active/accepted standards
    may be allowlisted. Proposed/parked ADRs, unfinished specs, and all other files
    must be fixed in place.
    """
    path = root / rel
    text = path.read_text(encoding="utf-8", errors="replace") if path.is_file() else ""
    status = front_field(text, "status")
    if re.match(r"^docs/decisions/\d{4}-", rel):
        if status in ("accepted", "rejected", "superseded", "deprecated"):
            return None
        return f"a {status or 'non-accepted'} record is fixed in place, never allowlisted"
    if re.match(r"^docs/specs/\d{4}-", rel):
        if status == "done":
            return None
        return f"a spec with status {status or 'unknown'!r} is fixed in place; only done specs may be allowlisted"
    if re.match(r"^docs/standards/\d{4}-", rel):
        if status in ("active", "accepted"):
            return None
        return f"a standard with status {status or 'unknown'!r} is fixed in place; only active/accepted standards may be allowlisted"
    return "only accepted decision records, done specs, and active/accepted standards may be allowlisted"


def evaluate(root: Path, allowlist: Path | None = DEFAULT_ALLOWLIST) -> dict:
    """Run all ADR guards and services/ staleness checks, returning a structured report."""
    root = root.resolve()
    allow = json.loads(allowlist.read_text(encoding="utf-8")) if allowlist and allowlist.exists() else {}
    retired = retired_ids(root)
    record_paths = sorted((root / "docs/decisions").glob("[0-9][0-9][0-9][0-9]-*.md")) if (root / "docs/decisions").is_dir() else []
    records = {f"D-{p.name[:4]}" for p in record_paths}

    findings: list[tuple[str, str, str]] = []
    missing_service_paths: list[dict[str, object]] = []
    referenced_services: set[str] = set()
    files_checked = scanned(root)

    for path in files_checked:
        rel = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        is_record = bool(re.match(r"docs/decisions/\d{4}-", rel))

        front = re.match(r"\A---\n.*?\n---\n", text, re.S)
        front_end = front.group(0).count("\n") if front else 0

        if rel not in EXEMPT_RETIRED:
            for n, line in enumerate(text.splitlines(), 1):
                if HISTORY.search(line) or DATED.match(line) or (n <= front_end and FACT.match(line)):
                    continue
                cited = {f"D-{m.group(1)}" for m in DID.finditer(line)}
                for did in sorted(cited & retired):
                    findings.append((
                        "retired-ids",
                        rel,
                        f"{rel}:{n}: cites {did}, which is retired or folded "
                        "(docs/decisions/CORRECTIONS.md); name the record and rule that hold it now",
                    ))

        if is_record:
            title = front_field(text, "title")
            why = slug_mismatch(path.stem[5:], title)
            if why:
                findings.append((
                    "slug-title",
                    rel,
                    f"{rel}: file name and title disagree: {why}; rename the "
                    "file or fix the title, and update the links",
                ))
            fenced = False
            for n, line in enumerate(text.splitlines(), 1):
                if FENCE.match(line):
                    fenced = not fenced
                    continue
                if fenced:
                    continue
                for m in SERVICE_PATH.finditer(line):
                    target = m.group(1).rstrip("/")
                    parts = target.split("/")
                    if len(parts) >= 2:
                        referenced_services.add(parts[1])
                    if any(ch in target for ch in ("*", "<", ">", "{", "}")):
                        continue
                    if not (root / target).exists():
                        missing_service_paths.append({"path": rel, "line": n, "target": target})
                        findings.append((
                            "service-paths",
                            rel,
                            f"{rel}:{n}: references `{target}`, which does not exist on disk",
                        ))

        if not is_record and OWNER_DECISION.search(text):
            named = {f"D-{m.group(1)}" for m in DID.finditer(text)} & records
            if not named and not re.search(r"^No ADR: \S", text, re.M):
                findings.append((
                    "decision-refs",
                    rel,
                    f"{rel}: cites an owner \"Decision #\" but names no local "
                    "decision record; cite the D-NNNN that records it, or add a 'No ADR: <reason>' line",
                ))

    errors: list[dict[str, str]] = []
    warnings: list[dict[str, str]] = []
    used: set[tuple[str, str]] = set()
    errored_keys: set[tuple[str, str]] = set()

    for check, rel, message in findings:
        entry = allow.get(check, {}).get(rel)
        if entry:
            ineligible = allowlist_ineligible_reason(root, rel)
            if ineligible:
                errored_keys.add((check, rel))
                errors.append({
                    "check": check,
                    "path": rel,
                    "message": f"{message} [allowlisted, but {ineligible}]",
                })
            else:
                used.add((check, rel))
                warnings.append({
                    "check": check,
                    "path": rel,
                    "message": f"{message} [allowlisted: {entry}]",
                    "allowlist_reason": entry,
                })
        else:
            errored_keys.add((check, rel))
            errors.append({"check": check, "path": rel, "message": message})

    allow_name = allowlist.name if allowlist else "allowlist"
    for check in CHECKS:
        for rel in allow.get(check, {}):
            if (check, rel) not in used and (check, rel) not in errored_keys:
                errors.append({
                    "check": check,
                    "path": rel,
                    "message": f"{allow_name}: {check} lists {rel}, which has no finding now; remove the entry",
                })

    # Non-gating staleness telemetry across services/ and .github/.
    services_dir = root / "services"
    services_found = sorted(p.name for p in services_dir.iterdir() if p.is_dir() and not p.name.startswith(".")) if services_dir.is_dir() else []
    unreferenced_services = sorted(set(services_found) - referenced_services)

    service_ci_mentions = 0
    service_ci_files: list[str] = []
    if retired:
        for base in ("services", ".github"):
            base_dir = root / base
            if not base_dir.is_dir():
                continue
            for path in sorted(base_dir.rglob("*")):
                if not path.is_file() or path.is_symlink() or path.name in OWN_NAMES:
                    continue
                if "node_modules" in path.parts or ".venv" in path.parts or "__pycache__" in path.parts:
                    continue
                try:
                    hits = sum(1 for m in DID.finditer(path.read_text(encoding="utf-8")) if f"D-{m.group(1)}" in retired)
                except (UnicodeDecodeError, OSError):
                    continue
                if hits:
                    service_ci_mentions += hits
                    service_ci_files.append(path.relative_to(root).as_posix())

    return {
        "ok": not errors,
        "checked_files": len(files_checked),
        "records": sorted(records),
        "retired_ids": sorted(retired),
        "errors": errors,
        "warnings": warnings,
        "staleness": {
            "live_counts": collect_live_counts(root),
            "services_found": services_found,
            "unreferenced_services": unreferenced_services,
            "missing_service_paths_in_adrs": missing_service_paths,
            "retired_id_mentions_in_services_and_ci": service_ci_mentions,
            "retired_id_mention_files": service_ci_files,
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Check ADR guards and services/ staleness.")
    parser.add_argument("root", nargs="?", default=".", help="repository root (default: .)")
    parser.add_argument("--allowlist", default=None, help="JSON allowlist path (default: scripts/adr_guards_allowlist.json)")
    parser.add_argument("--json-report", action="store_true", help="print structured JSON report including services/ staleness")
    args = parser.parse_args(argv)

    allowlist = Path(args.allowlist) if args.allowlist else DEFAULT_ALLOWLIST
    report = evaluate(Path(args.root), allowlist)

    if args.json_report:
        print(json.dumps(report, indent=2))
    else:
        for w in report["warnings"]:
            print(f"warning: {w['message']}")
        for e in report["errors"]:
            print(f"error: {e['message']}")
        stale = report["staleness"]
        print(
            f"report: {stale['retired_id_mentions_in_services_and_ci']} citations of retired or folded IDs "
            f"under services/ and .github/ (not gated); services without ADR mention: "
            f"{', '.join(stale['unreferenced_services']) or 'none'}"
        )
        print(
            f"adr guards: {report['checked_files']} files checked, "
            f"{len(report['errors'])} errors, {len(report['warnings'])} warnings"
        )
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
