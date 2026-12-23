"""Opt-in pure-stdlib read-only AST code graph tools (`code_graph_query`, `code_graph_neighbors`).

Off by default: `server.py` registers these two tools only when `HUB_MCP_CODE_GRAPH_DIR` is set to a non-empty value,
preserving `hub-mcp`'s exact default 39-tool inventory.

Reads deterministic `graphifyy` node-link JSON snapshots (`nodes` + `links`/`edges`) from either:
  - `<HUB_MCP_CODE_GRAPH_DIR>/<repo>/latest/graphify-out/graph.json`
  - `<HUB_MCP_CODE_GRAPH_DIR>/<repo>/graph.json`

Security invariants:
- Pure Python 3 standard library only (STD-0006).
- Read-only (`admin=False`, any signed-in caller; unknown HTTP callers receive `forbidden_sign_in_required`).
- Strict `repo` allowlist (`^[a-zA-Z0-9._-]+$`, max 128 chars, rejecting `.`, `..`, `/`, `\\`, and control chars).
- Strict containment via descriptor-relative (`dir_fd`) traversal with `O_DIRECTORY | O_NOFOLLOW` at every hop:
  symlinked repo entries, symlinked `graphify-out`, symlinked `graph.json`, chained/looping symlinks, and escaping
  symlinks are refused; only a single-component relative `latest -> <commit>` directory symlink inside `<repo>` is
  resolved via `os.readlink(..., dir_fd=repo_fd)` and opened with `O_DIRECTORY | O_NOFOLLOW`.
- Final file opened with `O_NOFOLLOW | O_NONBLOCK`, regular-file verified via `fstat`, and bounded by `MAX_GRAPH_BYTES`
  (default 64 MiB, configurable up to 256 MiB via `HUB_MCP_CODE_GRAPH_MAX_BYTES`).
- Thread-safe bounded LRU cache keyed by `(st_dev, st_ino)` and invalidated automatically on `(mtime_ns, size, ino, dev)`.
- Fixed reason codes on failure; never leaks host filesystem paths or raw exception messages.
"""

from __future__ import annotations

import errno
import hashlib
import json
import os
import re
import stat
import threading
from collections import Counter, OrderedDict
from dataclasses import dataclass
from typing import Any

from hub_mcp import loop_control

CODE_GRAPH_DIR_ENV = "HUB_MCP_CODE_GRAPH_DIR"
MAX_BYTES_ENV = "HUB_MCP_CODE_GRAPH_MAX_BYTES"
TOOLS = ("code_graph_query", "code_graph_neighbors")

REPO_RE = re.compile(r"^[a-zA-Z0-9._-]+$")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]")
_DIGEST_SUFFIX_RE = re.compile(r"~[0-9a-f]{16}$")

REPO_MAX = 128
QUERY_MAX = 256
NODE_ID_MAX = 512
LIMIT_MIN = 1
LIMIT_MAX = 50
DEPTH_MIN = 1
DEPTH_MAX = 2
DEFAULT_QUERY_LIMIT = 15
DEFAULT_NEIGHBORS_LIMIT = 25

DEFAULT_MAX_BYTES = 64 * 1024 * 1024  # 64 MiB (real repos are ~11-22 MiB)
MIN_MAX_BYTES = 1024  # 1 KiB floor for env override
HARD_MAX_BYTES = 256 * 1024 * 1024  # 256 MiB ceiling
MAX_CACHED_GRAPHS = 8
MAX_FIELD_CHARS = 256
MAX_FRONTIER_NODES = 50
MAX_AMBIGUOUS_MATCHES = 10

NOT_CONFIGURED = "code_graph_not_configured"
DIR_UNAVAILABLE = "code_graph_dir_unavailable"
PATH_REFUSED = "code_graph_path_refused"
GRAPH_NOT_FOUND = "code_graph_not_found"
TOO_LARGE = "code_graph_too_large"
INVALID_GRAPH = "code_graph_invalid"
NODE_NOT_FOUND = "node_not_found"

# Semantic ordering for AST edge relations when ranking neighbors.
_RELATION_PRIORITY: dict[str, int] = {
    "calls": 0,
    "inherits": 1,
    "imports": 2,
    "imports_from": 3,
    "re_exports": 4,
    "defines": 5,
    "method": 6,
    "contains": 7,
    "references": 8,
    "uses": 9,
    "indirect_call": 10,
    "dynamic_import": 11,
    "declares": 12,
    "invokes": 13,
    "rationale_for": 14,
    "cites": 15,
}


class _GraphError(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(slots=True, frozen=True)
class _IndexedNode:
    id: str
    label: str
    norm_label: str
    node_type: str
    file_type: str
    source_file: str
    source_location: str
    community: int | str | None
    community_name: str
    in_degree: int
    out_degree: int
    # Pre-lowercased fields for fast query scoring.
    id_l: str
    label_l: str
    norm_label_l: str
    type_l: str
    file_type_l: str
    source_file_l: str
    community_name_l: str

    @property
    def degree(self) -> int:
        return self.in_degree + self.out_degree


@dataclass(slots=True, frozen=True)
class _IndexedEdge:
    source: str
    target: str
    relation: str
    confidence: str
    source_file: str
    source_location: str


@dataclass(slots=True, frozen=True)
class _CodeGraph:
    stamp: tuple[int, int, int, int]  # (st_mtime_ns, st_size, st_ino, st_dev)
    built_at_commit: str | None
    schema_version: Any
    graphify_version: str | None
    node_count: int
    edge_count: int
    community_count: int
    nodes: tuple[_IndexedNode, ...]
    nodes_by_id: dict[str, _IndexedNode]
    nodes_by_label: dict[str, tuple[str, ...]]
    nodes_by_norm_label: dict[str, tuple[str, ...]]
    out_edges: dict[str, tuple[_IndexedEdge, ...]]
    in_edges: dict[str, tuple[_IndexedEdge, ...]]


_CACHE_LOCK = threading.Lock()
_CACHE: OrderedDict[tuple[int, int], _CodeGraph] = OrderedDict()


def enabled() -> bool:
    """Whether `HUB_MCP_CODE_GRAPH_DIR` is set to a non-empty value."""
    return bool(os.environ.get(CODE_GRAPH_DIR_ENV, "").strip())


def clear_cache() -> None:
    """Clear the in-memory parsed graph cache."""
    with _CACHE_LOCK:
        _CACHE.clear()


def _absent(reason: str, **extra: Any) -> dict[str, Any]:
    out: dict[str, Any] = {"available": False, "reason": reason}
    out.update(extra)
    return out


def _clip(value: Any, limit: int = MAX_FIELD_CHARS) -> str:
    if not isinstance(value, str):
        return ""
    if len(value) <= limit:
        return value
    return value[: limit - 3] + "..."


def _normalize_id(raw_id: str) -> str:
    """Bound and sanitize node/edge IDs injectively so query -> neighbors always round-trips without collisions."""
    if (
        len(raw_id) <= NODE_ID_MAX
        and raw_id == raw_id.strip()
        and not _CONTROL_RE.search(raw_id)
        and not _DIGEST_SUFFIX_RE.search(raw_id)
    ):
        return raw_id
    cleaned = _CONTROL_RE.sub("_", raw_id).strip() or "node"
    digest = hashlib.sha256(raw_id.encode("utf-8")).hexdigest()[:16]
    return f"{cleaned[: NODE_ID_MAX - 17]}~{digest}"


def _max_bytes() -> int:
    raw = os.environ.get(MAX_BYTES_ENV, "").strip()
    if not raw:
        return DEFAULT_MAX_BYTES
    try:
        parsed = int(raw)
    except ValueError:
        return DEFAULT_MAX_BYTES
    return max(MIN_MAX_BYTES, min(HARD_MAX_BYTES, parsed))


def _check_repo(repo: object) -> str:
    if (
        not isinstance(repo, str)
        or not repo
        or len(repo) > REPO_MAX
        or not REPO_RE.fullmatch(repo)
        or repo in (".", "..")
        or ".." in repo
    ):
        raise ValueError(f"repo must match ^[a-zA-Z0-9._-]+$ (1 to {REPO_MAX} characters, no '..')")
    return repo


def _check_query(query: object) -> str:
    if not isinstance(query, str) or _CONTROL_RE.search(query):
        raise ValueError(f"query must be a string of 1 to {QUERY_MAX} characters with no control characters")
    cleaned = query.strip()
    if not cleaned or len(cleaned) > QUERY_MAX:
        raise ValueError(f"query must be 1 to {QUERY_MAX} non-whitespace characters")
    return cleaned


def _check_node_id(node_id: object) -> str:
    if not isinstance(node_id, str) or _CONTROL_RE.search(node_id):
        raise ValueError(f"node_id must be a string of 1 to {NODE_ID_MAX} characters with no control characters")
    cleaned = node_id.strip()
    if not cleaned or len(cleaned) > NODE_ID_MAX:
        raise ValueError(f"node_id must be 1 to {NODE_ID_MAX} non-whitespace characters")
    return cleaned


def _check_limit(limit: object) -> int:
    if isinstance(limit, bool) or not isinstance(limit, int) or not (LIMIT_MIN <= limit <= LIMIT_MAX):
        raise ValueError(f"limit must be an integer between {LIMIT_MIN} and {LIMIT_MAX}")
    return limit


def _check_depth(depth: object) -> int:
    if isinstance(depth, bool) or not isinstance(depth, int) or not (DEPTH_MIN <= depth <= DEPTH_MAX):
        raise ValueError(f"depth must be an integer between {DEPTH_MIN} and {DEPTH_MAX}")
    return depth


def _close_quiet(fd: int | None) -> None:
    if fd is not None and fd >= 0:
        try:
            os.close(fd)
        except OSError:
            pass


def _open_root_fd() -> int:
    raw = os.environ.get(CODE_GRAPH_DIR_ENV, "").strip()
    if not raw:
        raise _GraphError(NOT_CONFIGURED)
    try:
        return os.open(raw, os.O_RDONLY | os.O_DIRECTORY)
    except OSError:
        raise _GraphError(DIR_UNAVAILABLE) from None


def _open_dir_nofollow(parent_fd: int, name: str, *, allow_single_rel_symlink: bool = False) -> int | None:
    """Open child directory `name` relative to `parent_fd` with O_DIRECTORY | O_NOFOLLOW (TOCTOU-safe).

    Returns an open directory fd, None if `name` does not exist (or is a plain non-directory), or raises
    _GraphError(PATH_REFUSED) on symlink escape / disallowed symlink.
    When `allow_single_rel_symlink` is True (only for `latest -> <commit>`), a single-component relative symlink
    targeting a real sibling directory inside `parent_fd` is resolved once via `os.readlink(..., dir_fd=parent_fd)`
    and opened with `O_DIRECTORY | O_NOFOLLOW`.
    """
    flags = os.O_RDONLY | os.O_DIRECTORY | getattr(os, "O_NOFOLLOW", 0)
    try:
        return os.open(name, flags, dir_fd=parent_fd)
    except FileNotFoundError:
        return None
    except OSError as exc:
        if exc.errno not in (errno.ELOOP, errno.ENOTDIR, errno.EMLINK):
            raise _GraphError(PATH_REFUSED) from None
        try:
            lst = os.lstat(name, dir_fd=parent_fd)
        except FileNotFoundError:
            return None
        except OSError:
            raise _GraphError(PATH_REFUSED) from None
        if not stat.S_ISLNK(lst.st_mode):
            return None
        if not allow_single_rel_symlink:
            raise _GraphError(PATH_REFUSED) from None
        try:
            target = os.readlink(name, dir_fd=parent_fd)
        except OSError:
            raise _GraphError(PATH_REFUSED) from None
        if (
            not target
            or len(target) > REPO_MAX
            or target.startswith("/")
            or "/" in target
            or "\\" in target
            or target in (".", "..")
            or ".." in target
            or not REPO_RE.fullmatch(target)
        ):
            raise _GraphError(PATH_REFUSED)
        try:
            return os.open(target, flags, dir_fd=parent_fd)
        except FileNotFoundError:
            return None
        except OSError:
            raise _GraphError(PATH_REFUSED) from None


def _open_regular_nofollow(parent_fd: int, name: str) -> tuple[int, os.stat_result] | None:
    """Open `name` strictly relative to `parent_fd` with O_NOFOLLOW | O_NONBLOCK and verify regular file."""
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    try:
        fd = os.open(name, flags, dir_fd=parent_fd)
    except FileNotFoundError:
        return None
    except OSError as exc:
        if exc.errno in (errno.ELOOP, errno.EMLINK):
            raise _GraphError(PATH_REFUSED) from None
        raise _GraphError(INVALID_GRAPH) from None
    try:
        try:
            st = os.fstat(fd)
        except OSError:
            raise _GraphError(INVALID_GRAPH) from None
        if not stat.S_ISREG(st.st_mode):
            raise _GraphError(INVALID_GRAPH)
        return fd, st
    except Exception:
        _close_quiet(fd)
        raise


def _open_graph_fd(repo: str) -> tuple[int, os.stat_result]:
    """Descriptor-relative TOCTOU-safe open of `<root>/<repo>/latest/graphify-out/graph.json` or `graph.json`."""
    root_fd = _open_root_fd()
    repo_fd: int | None = None
    try:
        repo_fd = _open_dir_nofollow(root_fd, repo, allow_single_rel_symlink=False)
        if repo_fd is None:
            raise _GraphError(GRAPH_NOT_FOUND)

        # Candidate 1: <repo>/latest/graphify-out/graph.json (allows single intra-repo symlink `latest -> <commit>`).
        latest_fd = _open_dir_nofollow(repo_fd, "latest", allow_single_rel_symlink=True)
        if latest_fd is not None:
            out_fd: int | None = None
            try:
                out_fd = _open_dir_nofollow(latest_fd, "graphify-out", allow_single_rel_symlink=False)
                if out_fd is not None:
                    opened = _open_regular_nofollow(out_fd, "graph.json")
                    if opened is not None:
                        return opened
            finally:
                _close_quiet(out_fd)
                _close_quiet(latest_fd)

        # Candidate 2: <repo>/graph.json
        opened = _open_regular_nofollow(repo_fd, "graph.json")
        if opened is not None:
            return opened

        raise _GraphError(GRAPH_NOT_FOUND)
    finally:
        _close_quiet(repo_fd)
        _close_quiet(root_fd)


def _derive_node_type(raw: dict[str, Any]) -> str:
    explicit = raw.get("type")
    if isinstance(explicit, str) and explicit.strip():
        return _clip(explicit.strip(), 64)
    if raw.get("_callable_class") is True:
        return "class"
    if raw.get("_callable") is True:
        return "callable"
    file_type = raw.get("file_type")
    if isinstance(file_type, str) and file_type.strip():
        return _clip(file_type.strip(), 64)
    return "unknown"


def _build_index(raw_data: Any, stamp: tuple[int, int, int, int]) -> _CodeGraph:
    if not isinstance(raw_data, dict):
        raise _GraphError(INVALID_GRAPH)
    raw_nodes = raw_data.get("nodes")
    raw_links = raw_data.get("links")
    if raw_links is None and "edges" in raw_data:
        raw_links = raw_data.get("edges")
    if not isinstance(raw_nodes, list) or not isinstance(raw_links, list):
        raise _GraphError(INVALID_GRAPH)

    # First pass over links: validate and build adjacency + degree counts.
    out_map: dict[str, list[_IndexedEdge]] = {}
    in_map: dict[str, list[_IndexedEdge]] = {}
    in_deg: Counter[str] = Counter()
    out_deg: Counter[str] = Counter()
    edge_count = 0

    for item in raw_links:
        if not isinstance(item, dict):
            continue
        raw_src = item.get("source")
        raw_tgt = item.get("target")
        if not isinstance(raw_src, str) or not raw_src or not isinstance(raw_tgt, str) or not raw_tgt:
            continue
        src = _normalize_id(raw_src)
        tgt = _normalize_id(raw_tgt)
        rel_raw = item.get("relation") or item.get("type") or "related"
        relation = _clip(str(rel_raw).strip() or "related", 64)
        confidence = _clip(item.get("confidence"), 32)
        src_file = _clip(item.get("source_file"))
        src_loc = _clip(item.get("source_location"), 64)
        edge = _IndexedEdge(
            source=src,
            target=tgt,
            relation=relation,
            confidence=confidence,
            source_file=src_file,
            source_location=src_loc,
        )
        out_map.setdefault(src, []).append(edge)
        in_map.setdefault(tgt, []).append(edge)
        out_deg[src] += 1
        in_deg[tgt] += 1
        edge_count += 1

    # Second pass over nodes: build indexed records and lookup tables.
    indexed_nodes: list[_IndexedNode] = []
    nodes_by_id: dict[str, _IndexedNode] = {}
    by_label: dict[str, list[str]] = {}
    by_norm_label: dict[str, list[str]] = {}
    communities: set[int | str] = set()

    for item in raw_nodes:
        if not isinstance(item, dict):
            continue
        raw_id = item.get("id")
        if not isinstance(raw_id, str) or not raw_id:
            continue
        node_id = _normalize_id(raw_id)
        if node_id in nodes_by_id:
            continue
        raw_label = item.get("label")
        label = _clip(raw_label if isinstance(raw_label, str) and raw_label else node_id)
        raw_norm = item.get("norm_label")
        norm_label = _clip(raw_norm if isinstance(raw_norm, str) and raw_norm else label.lower())
        node_type = _derive_node_type(item)
        file_type = _clip(item.get("file_type"), 64)
        source_file = _clip(item.get("source_file"))
        source_location = _clip(item.get("source_location"), 64)
        comm_val = item.get("community")
        community: int | str | None
        if isinstance(comm_val, int) and not isinstance(comm_val, bool):
            community = comm_val
        elif isinstance(comm_val, str):
            community = _clip(comm_val, 128)
        else:
            community = None
        if community is not None:
            communities.add(community)
        community_name = _clip(item.get("community_name"), 128)

        node = _IndexedNode(
            id=node_id,
            label=label,
            norm_label=norm_label,
            node_type=node_type,
            file_type=file_type,
            source_file=source_file,
            source_location=source_location,
            community=community,
            community_name=community_name,
            in_degree=in_deg.get(node_id, 0),
            out_degree=out_deg.get(node_id, 0),
            id_l=node_id.lower(),
            label_l=label.lower(),
            norm_label_l=norm_label.lower(),
            type_l=node_type.lower(),
            file_type_l=file_type.lower(),
            source_file_l=source_file.lower(),
            community_name_l=community_name.lower(),
        )
        indexed_nodes.append(node)
        nodes_by_id[node_id] = node
        by_label.setdefault(label, []).append(node_id)
        by_norm_label.setdefault(norm_label.lower(), []).append(node_id)
        if label.lower() != norm_label.lower():
            by_norm_label.setdefault(label.lower(), []).append(node_id)

    # Sort label buckets deterministically by (-degree, id) so highest-degree match is first.
    def _sort_ids(ids: list[str]) -> tuple[str, ...]:
        seen = dict.fromkeys(ids)
        return tuple(sorted(seen, key=lambda nid: (-nodes_by_id[nid].degree, nid)))

    nodes_by_label = {k: _sort_ids(v) for k, v in by_label.items()}
    nodes_by_norm_label = {k: _sort_ids(v) for k, v in by_norm_label.items()}

    graph_meta = raw_data.get("graph") if isinstance(raw_data.get("graph"), dict) else {}
    built_at = raw_data.get("built_at_commit")
    built_at_commit = _clip(built_at, 64) if isinstance(built_at, str) and built_at.strip() else None
    g_ver = graph_meta.get("graphify_version")
    graphify_version = _clip(g_ver, 32) if isinstance(g_ver, str) and g_ver.strip() else None

    return _CodeGraph(
        stamp=stamp,
        built_at_commit=built_at_commit,
        schema_version=graph_meta.get("schema_version"),
        graphify_version=graphify_version,
        node_count=len(indexed_nodes),
        edge_count=edge_count,
        community_count=len(communities),
        nodes=tuple(indexed_nodes),
        nodes_by_id=nodes_by_id,
        nodes_by_label=nodes_by_label,
        nodes_by_norm_label=nodes_by_norm_label,
        out_edges={k: tuple(v) for k, v in out_map.items()},
        in_edges={k: tuple(v) for k, v in in_map.items()},
    )


def _load_graph(repo: str) -> _CodeGraph:
    max_bytes = _max_bytes()
    fd, st = _open_graph_fd(repo)

    try:
        if st.st_size > max_bytes:
            raise _GraphError(TOO_LARGE)
        stamp = (st.st_mtime_ns, st.st_size, st.st_ino, st.st_dev)
        cache_key = (st.st_dev, st.st_ino)

        with _CACHE_LOCK:
            cached = _CACHE.get(cache_key)
            if cached is not None and cached.stamp == stamp:
                _CACHE.move_to_end(cache_key)
                return cached

        # Cache miss: read bounded bytes from the already-opened regular file descriptor.
        chunks: list[bytes] = []
        total = 0
        with os.fdopen(fd, "rb") as fh:
            fd = -1  # owned by fh now
            while True:
                chunk = fh.read(min(1024 * 1024, (max_bytes + 1) - total))
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise _GraphError(TOO_LARGE)
                chunks.append(chunk)
        raw_bytes = b"".join(chunks)
    except _GraphError:
        raise
    except OSError:
        raise _GraphError(INVALID_GRAPH) from None
    finally:
        _close_quiet(fd)

    try:
        data = json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError, RecursionError):
        raise _GraphError(INVALID_GRAPH) from None

    built = _build_index(data, stamp)
    with _CACHE_LOCK:
        _CACHE[cache_key] = built
        _CACHE.move_to_end(cache_key)
        while len(_CACHE) > MAX_CACHED_GRAPHS:
            _CACHE.popitem(last=False)
    return built


def _compact_node(node: _IndexedNode, *, score: float | None = None, hop: int | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": node.id,
        "label": node.label,
        "type": node.node_type,
    }
    if node.file_type:
        out["file_type"] = node.file_type
    if node.source_file:
        out["source_file"] = node.source_file
    if node.source_location:
        out["source_location"] = node.source_location
    if node.community is not None:
        out["community"] = node.community
    if node.community_name:
        out["community_name"] = node.community_name
    out["degree"] = node.degree
    out["in_degree"] = node.in_degree
    out["out_degree"] = node.out_degree
    if score is not None:
        out["score"] = round(score, 2)
    if hop is not None:
        out["hop"] = hop
    return out


def _score_node(node: _IndexedNode, q_lower: str, terms: tuple[str, ...]) -> float:
    """Return a positive relevance score if node matches query, else 0.0."""
    score = 0.0

    # Exact / prefix / full-phrase matches.
    if node.label_l == q_lower or node.norm_label_l == q_lower or node.id_l == q_lower:
        score += 100.0
    elif node.label_l.startswith(q_lower) or node.norm_label_l.startswith(q_lower):
        score += 60.0
    elif q_lower in node.label_l or q_lower in node.norm_label_l:
        score += 45.0

    if q_lower in node.source_file_l:
        score += 35.0
    if q_lower in node.id_l:
        score += 25.0
    if q_lower == node.type_l or q_lower == node.file_type_l:
        score += 20.0
    elif q_lower in node.type_l or q_lower in node.file_type_l or q_lower in node.community_name_l:
        score += 15.0

    if len(terms) > 1:
        term_score = 0.0
        for term in terms:
            hit = 0.0
            if term in node.label_l or term in node.norm_label_l:
                hit += 18.0
            if term in node.source_file_l:
                hit += 12.0
            if term in node.id_l:
                hit += 8.0
            if term in node.type_l or term in node.file_type_l:
                hit += 6.0
            if term in node.community_name_l:
                hit += 4.0
            if hit == 0.0:
                return 0.0  # AND semantics across multi-term queries
            term_score += hit
        score += term_score

    if score <= 0.0:
        return 0.0
    # Slight degree tie-breaker (max +2.5) so hub symbols edge out equal-scoring leaf matches.
    return score + min(node.degree, 50) * 0.05


def _resolve_start_node(graph: _CodeGraph, node_id: str) -> tuple[_IndexedNode, str, tuple[str, ...]]:
    direct = graph.nodes_by_id.get(node_id)
    if direct is not None:
        return direct, "id", (direct.id,)

    exact_label = graph.nodes_by_label.get(node_id)
    if exact_label:
        return graph.nodes_by_id[exact_label[0]], "label", exact_label

    norm = graph.nodes_by_norm_label.get(node_id.lower())
    if norm:
        return graph.nodes_by_id[norm[0]], "norm_label", norm

    raise _GraphError(NODE_NOT_FOUND)


def _relation_rank(relation: str) -> int:
    return _RELATION_PRIORITY.get(relation, 50)


# --- MCP tool entry points ----------------------------------------------------------------------------------


def query(repo: str, query: str, limit: int = DEFAULT_QUERY_LIMIT) -> dict[str, Any]:
    """Search AST code graph nodes by label, id, source_file, or type. Read-only."""
    try:
        loop_control._check_caller(admin=False)
    except loop_control._Absent as exc:
        return _absent(exc.reason)
    if not enabled():
        return _absent(NOT_CONFIGURED)

    repo_clean = _check_repo(repo)
    q_clean = _check_query(query)
    limit_clean = _check_limit(limit)

    try:
        graph = _load_graph(repo_clean)
    except _GraphError as exc:
        return _absent(exc.reason, repo=repo_clean)

    q_lower = q_clean.lower()
    terms = tuple(t for t in re.split(r"\s+", q_lower) if t)

    scored: list[tuple[float, int, str, _IndexedNode]] = []
    for node in graph.nodes:
        sc = _score_node(node, q_lower, terms)
        if sc > 0.0:
            scored.append((sc, node.degree, node.id, node))

    scored.sort(key=lambda item: (-item[0], -item[1], item[2]))
    total_matches = len(scored)
    shown = [_compact_node(node, score=sc) for sc, _, _, node in scored[:limit_clean]]

    return {
        "available": True,
        "repo": repo_clean,
        "query": q_clean,
        "built_at_commit": graph.built_at_commit,
        "graph_stats": {
            "node_count": graph.node_count,
            "edge_count": graph.edge_count,
            "community_count": graph.community_count,
        },
        "matched_count": total_matches,
        "returned_count": len(shown),
        "truncated": total_matches > limit_clean,
        "nodes": shown,
    }


def neighbors(
    repo: str,
    node_id: str,
    depth: int = 1,
    limit: int = DEFAULT_NEIGHBORS_LIMIT,
) -> dict[str, Any]:
    """Return 1-hop or 2-hop typed incoming/outgoing AST edges and neighboring nodes. Read-only."""
    try:
        loop_control._check_caller(admin=False)
    except loop_control._Absent as exc:
        return _absent(exc.reason)
    if not enabled():
        return _absent(NOT_CONFIGURED)

    repo_clean = _check_repo(repo)
    node_id_clean = _check_node_id(node_id)
    depth_clean = _check_depth(depth)
    limit_clean = _check_limit(limit)

    try:
        graph = _load_graph(repo_clean)
        root_node, matched_by, matched_ids = _resolve_start_node(graph, node_id_clean)
    except _GraphError as exc:
        extra: dict[str, Any] = {"repo": repo_clean}
        if exc.reason == NODE_NOT_FOUND:
            extra["node_id"] = node_id_clean
        return _absent(exc.reason, **extra)

    # Deduplicated edges keyed by (source, target, relation) -> (hop, direction, edge, neighbor_id).
    seen_edges: dict[tuple[str, str, str], tuple[int, str, _IndexedEdge, str]] = {}
    node_hops: dict[str, int] = {root_node.id: 0}

    def _collect_incident(cur_id: str, hop: int) -> list[str]:
        discovered: list[str] = []
        for edge in graph.out_edges.get(cur_id, ()):
            key = (edge.source, edge.target, edge.relation)
            direction = "self" if edge.target == cur_id else "outgoing"
            if key not in seen_edges or hop < seen_edges[key][0]:
                seen_edges[key] = (hop, direction, edge, edge.target)
            if edge.target not in node_hops:
                node_hops[edge.target] = hop
                discovered.append(edge.target)
        for edge in graph.in_edges.get(cur_id, ()):
            key = (edge.source, edge.target, edge.relation)
            direction = "self" if edge.source == cur_id else "incoming"
            if key not in seen_edges or hop < seen_edges[key][0]:
                seen_edges[key] = (hop, direction, edge, edge.source)
            if edge.source not in node_hops:
                node_hops[edge.source] = hop
                discovered.append(edge.source)
        return discovered

    frontier = _collect_incident(root_node.id, 1)

    if depth_clean >= 2 and frontier:
        # Cap frontier expansion on super-hubs so latency and memory stay bounded.
        frontier.sort(
            key=lambda nid: (
                -(graph.nodes_by_id[nid].degree if nid in graph.nodes_by_id else 0),
                nid,
            )
        )
        for next_id in frontier[:MAX_FRONTIER_NODES]:
            _collect_incident(next_id, 2)

    all_edges = list(seen_edges.values())
    rel_counts: Counter[str] = Counter(edge.relation for _, _, edge, _ in all_edges)

    def _edge_sort_key(item: tuple[int, str, _IndexedEdge, str]) -> tuple[int, int, int, str, str, str]:
        hop, direction, edge, nb_id = item
        nb_deg = graph.nodes_by_id[nb_id].degree if nb_id in graph.nodes_by_id else 0
        return (hop, _relation_rank(edge.relation), -nb_deg, direction, edge.source, edge.target)

    all_edges.sort(key=_edge_sort_key)
    total_edges = len(all_edges)
    selected = all_edges[:limit_clean]

    edges_out: list[dict[str, Any]] = []
    neighbor_ids_ordered: list[str] = []
    seen_nb: set[str] = {root_node.id}

    for hop, direction, edge, _ in selected:
        entry: dict[str, Any] = {
            "source": edge.source,
            "target": edge.target,
            "relation": edge.relation,
            "direction": direction,
            "hop": hop,
        }
        if edge.confidence:
            entry["confidence"] = edge.confidence
        if edge.source_file:
            entry["source_file"] = edge.source_file
        if edge.source_location:
            entry["source_location"] = edge.source_location
        edges_out.append(entry)

        for end_id in (edge.source, edge.target):
            if end_id not in seen_nb:
                seen_nb.add(end_id)
                neighbor_ids_ordered.append(end_id)

    neighbors_out: list[dict[str, Any]] = []
    for nid in neighbor_ids_ordered:
        nb_node = graph.nodes_by_id.get(nid)
        if nb_node is not None:
            neighbors_out.append(_compact_node(nb_node, hop=node_hops.get(nid, 1)))
        else:
            neighbors_out.append({
                "id": nid,
                "label": _clip(nid),
                "type": "external",
                "hop": node_hops.get(nid, 1),
            })

    result: dict[str, Any] = {
        "available": True,
        "repo": repo_clean,
        "built_at_commit": graph.built_at_commit,
        "depth": depth_clean,
        "matched_by": matched_by,
        "node": _compact_node(root_node),
        "total_edges": total_edges,
        "returned_edges": len(edges_out),
        "truncated": total_edges > limit_clean,
        "edge_counts_by_relation": dict(sorted(rel_counts.items())),
        "edges": edges_out,
        "neighbors": neighbors_out,
    }
    if len(matched_ids) > 1:
        result["ambiguous_label_matches"] = [
            {
                "id": mid,
                "label": graph.nodes_by_id[mid].label,
                "source_file": graph.nodes_by_id[mid].source_file,
                "degree": graph.nodes_by_id[mid].degree,
            }
            for mid in matched_ids[:MAX_AMBIGUOUS_MATCHES]
        ]
    return result
