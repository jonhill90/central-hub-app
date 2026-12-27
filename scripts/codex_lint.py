#!/usr/bin/env python3
"""Pure-stdlib static linter for CODEX.md, preferences.yaml, glossary.yaml, and architecture docs.

Enforces:
1. CODEX.md exists and is <= 10,240 bytes.
2. Active preferences slice (likes, dislikes, active_constraints; excluding retired_constraints)
   compiled from preferences.yaml is <= 2,048 bytes and matches CODEX.md's delimited block.
3. glossary.yaml exists, parses cleanly, has schema_version: 1, deprecated_terms,
   plain_engineering_blocklist, pop_culture_blocklist, and stays in exact sync with
   docs/glossary.md and services/loop-engine/src/loop_engine/glossary.py.
4. No banned pop-culture assistant aliases, RPG terms, or D-0013 private leaks in governed docs.
5. Every relative Markdown link in CODEX.md resolves to an existing file.
"""

from __future__ import annotations

import ast
import re
import sys
from pathlib import Path

CODEX_MAX_BYTES = 10_240
PREFS_SLICE_MAX_BYTES = 2_048
PREFS_START = "<!-- preferences:start -->"
PREFS_END = "<!-- preferences:end -->"

LINK_RE = re.compile(r"\[[^\]]+\]\(([^)#]+)(?:#[^)]*)?\)")
PRIVATE_LEAK_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("private hostname", re.compile(r"\bhill" + r"90\.com\b", re.IGNORECASE)),
    ("private tailnet hostname", re.compile(r"\bts\." + r"net\b", re.IGNORECASE)),
    ("local macOS home path", re.compile("/" + "Users/")),
    ("RFC1918 10.x address", re.compile(r"(?<![\d.])10\.\d{1,3}\.\d{1,3}\.\d{1,3}(?![\d.])")),
    ("RFC1918 172.16-31.x address", re.compile(r"(?<![\d.])172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}(?![\d.])")),
    ("CGNAT 100.x address", re.compile(r"(?<![\d.])100\.\d{1,3}\.\d{1,3}\.\d{1,3}(?![\d.])")),
    ("RFC1918 192.168.x address", re.compile(r"(?<![\d.])192\.168\.\d{1,3}\.\d{1,3}(?![\d.])")),
)


def _strip_quotes(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        return value[1:-1]
    return value


def parse_simple_yaml_sections(text: str) -> dict[str, object]:
    """Parse flat top-level scalars and lists of flat mappings from preferences.yaml / glossary.yaml."""
    data: dict[str, object] = {}
    current_key: str | None = None
    current_item: dict[str, str] | None = None

    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue

        if raw_line.startswith("  - "):
            if current_key is None:
                continue
            lst = data.setdefault(current_key, [])
            if not isinstance(lst, list):
                continue
            current_item = {}
            lst.append(current_item)
            rest = stripped[2:].strip()
            if ":" in rest:
                k, v = rest.split(":", 1)
                current_item[k.strip()] = _strip_quotes(v)
            continue

        if raw_line.startswith("    ") and current_item is not None and ":" in stripped:
            k, v = stripped.split(":", 1)
            current_item[k.strip()] = _strip_quotes(v)
            continue

        if ":" in raw_line and not raw_line.startswith(" "):
            current_item = None
            k, v = raw_line.split(":", 1)
            key = k.strip()
            val = v.strip()
            if val == "":
                current_key = key
                data[key] = []
            else:
                current_key = None
                data[key] = _strip_quotes(val)

    return data


def compile_active_preferences_slice(prefs: dict[str, object]) -> str:
    """Render the active preferences slice (likes, dislikes, active_constraints)."""
    sections: list[tuple[str, str, str]] = [
        ("likes", "Likes", "text"),
        ("dislikes", "Dislikes", "text"),
        ("active_constraints", "Active Constraints", "rule"),
    ]
    blocks: list[str] = []
    for key, heading, body_field in sections:
        items = prefs.get(key, [])
        lines = [f"### {heading}"]
        if isinstance(items, list):
            for item in items:
                if not isinstance(item, dict):
                    continue
                item_id = str(item.get("id", "")).strip()
                scope = str(item.get("scope", "global")).strip()
                body = str(item.get(body_field, "")).strip()
                if item_id and body:
                    lines.append(f"- (`{item_id}`, {scope}) {body}")
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


def _extract_python_pairs(glossary_py: Path, var_name: str) -> list[tuple[str, str]]:
    tree = ast.parse(glossary_py.read_text(encoding="utf-8"), filename=str(glossary_py))
    for node in tree.body:
        target = None
        value = None
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            target, value = node.target.id, node.value
        elif isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            target, value = node.targets[0].id, node.value
        if target == var_name and value is not None:
            parsed = ast.literal_eval(value)
            return [(str(a), str(b)) for a, b in parsed]
    raise ValueError(f"{var_name} not found in {glossary_py}")


def _parse_glossary_md_pairs(glossary_md: Path) -> list[tuple[str, str]]:
    row_re = re.compile(r"^\|(?P<cells>.+)\|\s*$")
    pairs: list[tuple[str, str]] = []
    term_col = instead_col = None
    for line in glossary_md.read_text(encoding="utf-8").splitlines():
        m = row_re.match(line.strip())
        if not m:
            continue
        cells = [c.strip() for c in m.group("cells").split("|")]
        lowered = [c.lower() for c in cells]
        if "term" in lowered and "instead of" in lowered:
            term_col, instead_col = lowered.index("term"), lowered.index("instead of")
            continue
        if term_col is None or instead_col is None or set(line.strip()) <= set("|-: "):
            continue
        if len(cells) <= max(term_col, instead_col):
            continue
        term = cells[term_col]
        for form in cells[instead_col].split(";"):
            form = form.strip()
            if form and "," not in form:
                pairs.append((form, term))
    return pairs


def _governed_files(repo_root: Path) -> list[Path]:
    files: list[Path] = []
    for rel in ("CODEX.md", "preferences.yaml", "docs/architecture/central-hub.likec4"):
        p = repo_root / rel
        if p.is_file():
            files.append(p)
    for pattern in ("docs/specs/0106-*.md", "docs/decisions/0029-*.md"):
        files.extend(sorted(repo_root.glob(pattern)))
    return files


def lint_repo(repo_root: Path) -> list[str]:
    errors: list[str] = []

    codex_path = repo_root / "CODEX.md"
    prefs_path = repo_root / "preferences.yaml"
    glossary_yaml_path = repo_root / "glossary.yaml"
    glossary_md_path = repo_root / "docs/glossary.md"
    glossary_py_path = repo_root / "services/loop-engine/src/loop_engine/glossary.py"

    # 1. CODEX.md existence and size cap
    codex_text = ""
    if not codex_path.is_file():
        errors.append("missing CODEX.md")
    else:
        codex_bytes = codex_path.read_bytes()
        if len(codex_bytes) > CODEX_MAX_BYTES:
            errors.append(f"CODEX.md exceeds {CODEX_MAX_BYTES} bytes (got {len(codex_bytes)})")
        codex_text = codex_bytes.decode("utf-8")

    # 2. Active preferences slice cap and parity with CODEX.md
    if not prefs_path.is_file():
        errors.append("missing preferences.yaml")
    elif codex_text:
        prefs = parse_simple_yaml_sections(prefs_path.read_text(encoding="utf-8"))
        compiled = compile_active_preferences_slice(prefs)
        compiled_bytes = len(compiled.encode("utf-8"))
        if compiled_bytes > PREFS_SLICE_MAX_BYTES:
            errors.append(
                f"active preferences slice exceeds {PREFS_SLICE_MAX_BYTES} bytes (got {compiled_bytes})"
            )
        if PREFS_START not in codex_text or PREFS_END not in codex_text:
            errors.append(f"CODEX.md missing {PREFS_START} / {PREFS_END} delimiters")
        else:
            start = codex_text.index(PREFS_START) + len(PREFS_START)
            end = codex_text.index(PREFS_END)
            if end < start:
                errors.append("CODEX.md preferences delimiters are reversed")
            else:
                actual = codex_text[start:end].strip()
                if actual != compiled.strip():
                    errors.append("CODEX.md active preferences slice is out of sync with preferences.yaml")

    # 3. glossary.yaml schema & parity
    pop_culture_patterns: list[tuple[re.Pattern[str], str]] = []
    if not glossary_yaml_path.is_file():
        errors.append("missing glossary.yaml")
    else:
        gdata = parse_simple_yaml_sections(glossary_yaml_path.read_text(encoding="utf-8"))
        if str(gdata.get("schema_version")) != "1":
            errors.append(f"glossary.yaml schema_version must be 1 (got {gdata.get('schema_version')!r})")

        for required_key in ("deprecated_terms", "plain_engineering_blocklist", "pop_culture_blocklist"):
            if not isinstance(gdata.get(required_key), list) or not gdata.get(required_key):
                errors.append(f"glossary.yaml missing non-empty list '{required_key}'")

        yaml_deprecated = [
            (str(i.get("deprecated", "")), str(i.get("use_instead", "")))
            for i in gdata.get("deprecated_terms", [])
            if isinstance(i, dict)
        ] if isinstance(gdata.get("deprecated_terms"), list) else []

        yaml_rpg = [
            (str(i.get("deprecated", "")), str(i.get("use_instead", "")))
            for i in gdata.get("plain_engineering_blocklist", [])
            if isinstance(i, dict)
        ] if isinstance(gdata.get("plain_engineering_blocklist"), list) else []

        if glossary_md_path.is_file():
            md_pairs = _parse_glossary_md_pairs(glossary_md_path)
            if yaml_deprecated != md_pairs:
                errors.append("glossary.yaml deprecated_terms drifted from docs/glossary.md")
        else:
            errors.append("missing docs/glossary.md")

        if glossary_py_path.is_file():
            py_pairs = _extract_python_pairs(glossary_py_path, "GLOSSARY_PAIRS")
            py_rpg = _extract_python_pairs(glossary_py_path, "PLAIN_ENGINEERING_BLOCKLIST")
            if yaml_deprecated != py_pairs:
                errors.append("glossary.yaml deprecated_terms drifted from glossary.py GLOSSARY_PAIRS")
            if yaml_rpg != py_rpg:
                errors.append(
                    "glossary.yaml plain_engineering_blocklist drifted from glossary.py PLAIN_ENGINEERING_BLOCKLIST"
                )
        else:
            errors.append("missing services/loop-engine/src/loop_engine/glossary.py")

        if isinstance(gdata.get("pop_culture_blocklist"), list):
            for entry in gdata["pop_culture_blocklist"]:
                if isinstance(entry, dict) and entry.get("pattern"):
                    pat_str = str(entry["pattern"])
                    pop_culture_patterns.append((re.compile(pat_str, re.IGNORECASE), pat_str))

    # 4. Scan governed files for pop-culture aliases and D-0013 private leaks
    for path in _governed_files(repo_root):
        rel = path.relative_to(repo_root)
        text = path.read_text(encoding="utf-8")
        for pat, raw in pop_culture_patterns:
            if pat.search(text):
                errors.append(f"{rel}: banned pop-culture alias matched {raw}")
        for label, pat in PRIVATE_LEAK_PATTERNS:
            if pat.search(text):
                errors.append(f"{rel}: D-0013 leak ({label})")

    # 5. Relative Markdown links in CODEX.md resolve to existing files
    if codex_text:
        for match in LINK_RE.finditer(codex_text):
            target = match.group(1).strip()
            if not target or target.startswith(("http://", "https://", "mailto:")):
                continue
            resolved = (repo_root / target).resolve()
            if not resolved.exists():
                errors.append(f"CODEX.md: broken relative link '{target}'")

    return errors


def main() -> int:
    repo_root = Path(__file__).resolve().parents[1]
    errors = lint_repo(repo_root)
    if errors:
        for err in errors:
            print(f"ERROR: {err}", file=sys.stderr)
        return 1
    print("codex_lint: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
