"""Read-only search/read over the clean subtrees of the agent notebook."""

from __future__ import annotations

import os
from pathlib import Path, PurePosixPath

# No default: the checkout's location is the deployer's (AGENTS.md rule 3), set in HUB_MCP_NOTEBOOK_DIR.
NOTEBOOK_DIR_ENV = "HUB_MCP_NOTEBOOK_DIR"

# Clean subtrees -> source_kind. Everything else (01t-tasks, 01w-worklogs,
# 01i-incidents, 99-meta, 05-archive, 00-inbox/00d-dashboards, ...) is
# excluded simply by never being listed here.
ALLOWED_SUBTREES: dict[str, str] = {
    "01-notes/01r-research": "authoritative-note",
    "01-notes/01h-handbook": "authoritative-note",
    "03-areas": "authoritative-note",
    "01-notes/01a-atomic": "authoritative-note",
    "04-resources/04r-repos": "link-note-only",
}

SEARCH_LIMIT_MAX = 25
READ_LINES_MAX = 250
SNIPPET_CHARS = 200
META_KEYS = ("id", "title", "updated", "status")


def notebook_root() -> Path:
    value = os.environ.get(NOTEBOOK_DIR_ENV, "").strip()
    if not value:
        raise ValueError(f"the notebook is not configured ({NOTEBOOK_DIR_ENV} is not set)")
    return Path(value)


def parse_frontmatter(text: str) -> tuple[dict[str, str], int]:
    """Minimal stdlib parser for top-level `key: value` YAML frontmatter.

    Returns (fields, body_start_line_index). Nested/list values are kept as raw
    strings; anything unparseable is ignored rather than raising.
    """
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}, 0
    fields: dict[str, str] = {}
    for i, line in enumerate(lines[1:], start=1):
        if line.strip() == "---":
            return fields, i + 1
        if not line or line[0] in " \t-#" or ":" not in line:
            continue
        key, _, value = line.partition(":")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        fields[key.strip()] = value
    # No closing fence: treat as no frontmatter.
    return {}, 0


def _subtree_for(rel: PurePosixPath) -> str | None:
    for subtree in ALLOWED_SUBTREES:
        parts = PurePosixPath(subtree).parts
        if rel.parts[: len(parts)] == parts:
            return subtree
    return None


def _real_inside_allowed(root: Path, real: Path) -> bool:
    # root is already resolved; the subtree base is deliberately NOT resolved, so a
    # symlinked subtree (or intermediate dir) pointing elsewhere never counts as allowed.
    for subtree in ALLOWED_SUBTREES:
        base = root / subtree
        if real == base or base in real.parents:
            return True
    return False


def _validate_rel(rel_path: str) -> PurePosixPath:
    if not isinstance(rel_path, str) or not rel_path or "\x00" in rel_path:
        raise ValueError("rel_path must be a non-empty string")
    if rel_path.startswith(("/", "\\", "~")) or os.path.isabs(rel_path):
        raise ValueError("absolute paths are not allowed")
    rel = PurePosixPath(rel_path.replace("\\", "/"))
    if any(p in ("..", ".") for p in rel.parts):
        raise ValueError("'..' and '.' path components are not allowed")
    if _subtree_for(rel) is None:
        raise ValueError(f"path is outside the allowed subtrees: {sorted(ALLOWED_SUBTREES)}")
    return rel


def _meta(root: Path, path: Path, fields: dict[str, str]) -> dict[str, str]:
    rel = PurePosixPath(path.relative_to(root).as_posix())
    subtree = _subtree_for(rel)
    meta = {"path": rel.as_posix()}
    for key in META_KEYS:
        meta[key] = fields.get(key, "")
    meta["source_kind"] = ALLOWED_SUBTREES[subtree] if subtree else ""
    return meta


def resolve_note(rel_path: str, root: Path | None = None) -> Path:
    """Validate rel_path and return its real path, or raise ValueError."""
    root = (root or notebook_root()).resolve()
    rel = _validate_rel(rel_path)
    real = (root / rel).resolve()
    if not _real_inside_allowed(root, real):
        raise ValueError("path resolves outside the allowed subtrees")
    if not real.is_file():
        raise ValueError(f"not a file: {rel.as_posix()}")
    if real.suffix != ".md":
        raise ValueError("only .md notes can be read")
    return real


def _iter_notes(root: Path, folder: str | None):
    if folder:
        rel = _validate_rel(folder.rstrip("/"))
        real = (root / rel).resolve()
        if not _real_inside_allowed(root, real) or not real.is_dir():
            raise ValueError(f"folder is not an allowed directory: {folder}")
        starts = [root / rel]
    else:
        starts = [root / s for s in ALLOWED_SUBTREES]
    for start in starts:
        if start.is_symlink() or not start.is_dir() or not _real_inside_allowed(root, start.resolve()):
            continue
        for dirpath, dirnames, filenames in os.walk(start, followlinks=False):
            if not _real_inside_allowed(root, Path(dirpath).resolve()):
                dirnames.clear()
                continue
            dirnames.sort()
            for name in sorted(filenames):
                if not name.endswith(".md"):
                    continue
                path = Path(dirpath) / name
                if not _real_inside_allowed(root, path.resolve()):
                    continue
                yield path


def _snippet(lines: list[str], terms: list[str]) -> str:
    for line in lines:
        low = line.lower()
        for term in terms:
            idx = low.find(term)
            if idx >= 0:
                start = max(0, idx - SNIPPET_CHARS // 2)
                return line[start : start + SNIPPET_CHARS].strip()
    return ""


def search(query: str, folder: str | None = None, limit: int = 10, root: Path | None = None) -> list[dict]:
    """Case-insensitive AND-of-terms search over the allowed subtrees."""
    terms = [t for t in (query or "").lower().split() if t]
    if not terms:
        raise ValueError("query must not be empty")
    limit = max(1, min(int(limit), SEARCH_LIMIT_MAX))
    root = (root or notebook_root()).resolve()

    hits: list[tuple[int, dict]] = []
    for path in _iter_notes(root, folder):
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        low = text.lower()
        if not all(t in low for t in terms):
            continue
        fields, body_start = parse_frontmatter(text)
        title = fields.get("title", "").lower()
        score = sum(low.count(t) for t in terms) + 10 * sum(t in title for t in terms)
        hit = _meta(root, path, fields)
        body = text.splitlines()[body_start:]
        hit["snippet"] = _snippet(body, terms) or _snippet(text.splitlines(), terms)
        hits.append((score, hit))

    hits.sort(key=lambda h: (-h[0], h[1]["path"]))
    return [h for _, h in hits[:limit]]


def read(rel_path: str, start_line: int = 1, end_line: int = 120, root: Path | None = None) -> dict:
    """Return frontmatter metadata plus numbered lines [start_line, end_line]."""
    root = (root or notebook_root()).resolve()
    real = resolve_note(rel_path, root)
    text = real.read_text(encoding="utf-8", errors="replace")
    fields, _ = parse_frontmatter(text)
    all_lines = text.splitlines()

    start = max(1, int(start_line))
    end = max(start, int(end_line))
    end = min(end, start + READ_LINES_MAX - 1, len(all_lines))

    result = {"path": _validate_rel(rel_path).as_posix()}
    result.update({k: fields.get(k, "") for k in META_KEYS})
    result["source_kind"] = ALLOWED_SUBTREES[_subtree_for(PurePosixPath(result["path"]))]
    result["total_lines"] = len(all_lines)
    result["start_line"] = start
    result["end_line"] = end
    result["lines"] = "\n".join(f"{n}: {all_lines[n - 1]}" for n in range(start, end + 1))
    return result
