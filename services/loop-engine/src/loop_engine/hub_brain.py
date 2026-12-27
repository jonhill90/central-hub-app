"""SQLite WAL + FTS5 knowledge & search engine with optional dense RRF fusion (W52).

Standard library only (plus existing ``loop_engine`` scrubbing and embedding helpers).
$0 extra dependencies, strict ``profile/Jon/`` privacy exclusion, 0600 DB permissions,
incremental SHA-256 indexing, graceful BM25 fallback, and Contradiction & Staleness Radar.
"""

from __future__ import annotations

import array
import dataclasses
import datetime
import fnmatch
import hashlib
import json
import math
import os
import re
import sqlite3
import stat
import sys
import time
from pathlib import Path
from typing import Any, Mapping, Sequence

from .agy_adapter import scrub_text
from .box_live import scrub_private_keys
from .embeddings import (
    BATCH_MAX,
    HUB_DEFAULT_MODEL,
    HUB_MODEL_ENV,
    HUB_URL_ENV,
    EmbeddingError,
    EmbeddingProducer,
    producer_from_env,
)

MAX_FILE_BYTES = 512 * 1024  # 512 KiB
RRF_K = 60
EMBEDDINGS_URL_ENV = "EMBEDDINGS_URL"
DEFAULT_EMBEDDING_MODEL = HUB_DEFAULT_MODEL

EXCLUDED_DIRS = frozenset(
    {
        ".git",
        "node_modules",
        ".venv",
        "venv",
        "__pycache__",
        ".next",
        "dist",
        "build",
        ".pytest_cache",
        ".ruff_cache",
        ".mypy_cache",
        ".obsidian",
        ".ssh",
        ".aws",
        ".gnupg",
        ".kube",
    }
)

EXCLUDED_NAME_PATTERNS = (
    ".ds_store",
    ".env",
    ".env.*",
    "secrets.env",
    "*credentials*",
    "*id_rsa*",
    "*id_ed25519*",
    "*.token",
    "*.sqlite",
    "*.sqlite-*",
    "*.db",
    "*.db-*",
    "*.pem",
    "*.key",
    "*.p12",
    "*.png",
    "*.jpg",
    "*.jpeg",
    "*.gif",
    "*.webp",
    "*.pdf",
    "*.zip",
    "*.tar",
    "*.tar.*",
    "*.tgz",
    "*.gz",
    "*.woff",
    "*.woff2",
    "*.ico",
    "*.mp4",
    "*.mov",
)

INDEXABLE_EXTENSIONS = frozenset(
    {
        ".md",
        ".mdx",
        ".txt",
        ".rst",
        ".yaml",
        ".yml",
        ".json",
        ".toml",
        ".py",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".sh",
        ".sql",
        ".tf",
        ".hcl",
    }
)

TRANSCRIPT_EXTENSIONS = frozenset({".jsonl", ".md", ".txt"})

_HEADING_RE = re.compile(r"^\s*#\s+(.+?)\s*$", re.MULTILINE)
_FRONTMATTER_RE = re.compile(r"\A---\s*\r?\n(.*?)\r?\n---\s*(?:\r?\n|\Z)", re.DOTALL)
_FM_KV_RE = re.compile(r"^([A-Za-z0-9_-]+)\s*:\s*(.+?)\s*$", re.MULTILINE)
_ADR_ID_RE = re.compile(r"\bD-\d{4}\b")
_SPEC_ID_RE = re.compile(r"\bSPEC-\d{4}\b")
_HEX_SHA_RE = re.compile(r"\b[0-9a-f]{7,40}\b", re.IGNORECASE)
_EXPIRY_LINE_RE = re.compile(
    r"(?:^|\n)\s*[-*]?\s*(expires(?:_at)?|valid_until|due)\s*[:=]\s*['\"]?(\d{4}-\d{2}-\d{2})",
    re.IGNORECASE,
)
_STATUS_HEADER_RE = re.compile(
    r"(?:^|\n)\s*[-*]?\s*(?:\*{0,2}status\*{0,2})\s*[:=]\s*['\"`]?([A-Za-z][A-Za-z0-9_-]{1,31})['\"`]?",
    re.IGNORECASE,
)
_REPO_SHA_RE = re.compile(
    r"\b(central-hub-app|central-hub|agent-notebook)\b"
    r"(?:[^\n]{0,40}?)"
    r"(?:`|\bcommit\s*[:=]\s*|\borigin/main\s+|\bmain\s+@?\s*|\bsha\s*[:=]\s*|\b|\()([0-9a-f]{7,40})\b",
    re.IGNORECASE,
)
_QUERY_TOKEN_RE = re.compile(r"[A-Za-z0-9_]+")


def _utc_now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _normalize_parts(path_str: str) -> list[str]:
    normalized = path_str.replace("\\", "/")
    return [part.lower() for part in normalized.split("/") if part]


def _is_profile_jon_string(path_str: str) -> bool:
    if not path_str:
        return False
    parts = _normalize_parts(path_str)
    for idx in range(len(parts) - 1):
        if parts[idx] == "profile" and parts[idx + 1] == "jon":
            return True
    return False


def is_excluded_path(path: Path | str) -> bool:
    """Return True if ``path`` (raw or resolved) must be excluded from indexing.

    Hard-blocks ``profile/Jon`` (any casing, direct or via symlink) plus noise and secret files.
    """
    raw = str(path)
    if _is_profile_jon_string(raw):
        return True
    try:
        resolved = os.path.realpath(raw)
    except OSError:
        resolved = raw
    if _is_profile_jon_string(resolved):
        return True

    parts = Path(raw).parts
    for part in parts:
        lower = part.lower()
        if lower in EXCLUDED_DIRS:
            return True

    name_lower = Path(raw).name.lower()
    for pattern in EXCLUDED_NAME_PATTERNS:
        if fnmatch.fnmatch(name_lower, pattern):
            return True

    resolved_name = Path(resolved).name.lower()
    if resolved_name != name_lower:
        for pattern in EXCLUDED_NAME_PATTERNS:
            if fnmatch.fnmatch(resolved_name, pattern):
                return True

    return False


def _is_indexable_file(path: Path, *, allowed_extensions: frozenset[str] = INDEXABLE_EXTENSIONS) -> bool:
    if is_excluded_path(path):
        return False
    return path.suffix.lower() in allowed_extensions


def scrub_document_text(text: str) -> str:
    """Strip PEM/PGP private key blocks and redact secrets, tokens, and emails."""
    if not text:
        return ""
    lines = scrub_private_keys(text.splitlines())
    return scrub_text("\n".join(lines))


def _infer_doc_type(rel_path: str, content: str, *, source_label: str = "") -> str:
    lower = rel_path.lower().replace("\\", "/")
    name = Path(lower).name
    if source_label == "transcripts" or lower.endswith(".jsonl"):
        return "transcript"
    if "/decisions/" in lower or "/adr/" in lower or re.match(r"^(?:d-\d{4}|adr[-_]\d+)", name):
        return "adr"
    if "/specs/" in lower or re.match(r"^spec[-_]\d{4}", name):
        return "spec"
    if any(tok in lower for tok in ("ledger", "handoff", "coordinator_state", "queue")):
        return "ledger"
    ext = Path(lower).suffix
    if ext in {".py", ".ts", ".tsx", ".js", ".jsx", ".sh", ".sql"}:
        return "code"
    if ext in {".yaml", ".yml", ".json", ".toml", ".tf", ".hcl"}:
        return "config"
    if lower.startswith(("01-notes/", "02-", "03-areas/", "04-resources/")):
        return "note"
    if ext in {".md", ".mdx", ".rst", ".txt"}:
        return "doc"
    return "doc"


def _extract_title(rel_path: str, text: str) -> str:
    m = _HEADING_RE.search(text)
    if m:
        return m.group(1).strip()[:200]
    fm = _FRONTMATTER_RE.match(text)
    if fm:
        for km in _FM_KV_RE.finditer(fm.group(1)):
            if km.group(1).lower() == "title":
                return km.group(2).strip().strip("'\"").strip()[:200]
    return Path(rel_path).name


def _extract_metadata(rel_path: str, doc_type: str, text: str) -> dict[str, Any]:
    meta: dict[str, Any] = {}
    fm_match = _FRONTMATTER_RE.match(text)
    if fm_match:
        fm_body = fm_match.group(1)
        for km in _FM_KV_RE.finditer(fm_body):
            key = km.group(1).lower()
            val = km.group(2).strip().strip("'\"").strip()
            if key in {"status", "date", "expires", "expires_at", "valid_until", "due", "id", "owner", "type"}:
                meta[key] = val[:120]
    if "status" not in meta and doc_type in {"adr", "spec"}:
        sm = _STATUS_HEADER_RE.search(text[:2000])
        if sm:
            meta["status"] = sm.group(1).lower()

    adr_ids = sorted(set(_ADR_ID_RE.findall(rel_path) + _ADR_ID_RE.findall(text[:4000])))[:20]
    spec_ids = sorted(set(_SPEC_ID_RE.findall(rel_path) + _SPEC_ID_RE.findall(text[:4000])))[:20]
    if adr_ids:
        meta["adr_ids"] = adr_ids
    if spec_ids:
        meta["spec_ids"] = spec_ids

    shas = []
    for cand in _HEX_SHA_RE.findall(text[:8000]):
        low = cand.lower()
        if any(c.isdigit() for c in low) and low not in shas:
            shas.append(low)
        if len(shas) >= 20:
            break
    if shas:
        meta["shas"] = shas

    return meta


def _pack_vector(vec: Sequence[float]) -> bytes:
    arr = array.array("f", (float(x) for x in vec))
    if sys.byteorder != "little":
        arr.byteswap()
    return arr.tobytes()


def _unpack_vector(blob: bytes) -> list[float]:
    arr = array.array("f")
    arr.frombytes(blob)
    if sys.byteorder != "little":
        arr.byteswap()
    return list(arr)


def _cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    if len(a) != len(b) or not a:
        return 0.0
    dot = 0.0
    na = 0.0
    nb = 0.0
    for x, y in zip(a, b):
        dot += x * y
        na += x * x
        nb += y * y
    denom = math.sqrt(na) * math.sqrt(nb)
    if denom == 0.0:
        return 0.0
    return dot / denom


def _build_fts_queries(raw_query: str) -> tuple[str | None, str | None]:
    tokens = [t for t in _QUERY_TOKEN_RE.findall(raw_query) if t]
    if not tokens:
        return None, None
    quoted = [f'"{tok}"' for tok in tokens[:16]]
    and_q = " AND ".join(quoted)
    or_q = " OR ".join(quoted) if len(quoted) > 1 else None
    return and_q, or_q


def _make_snippet(content: str, query_tokens: Sequence[str], max_len: int = 240) -> str:
    if not content:
        return ""
    flat = " ".join(content.split())
    if len(flat) <= max_len:
        return flat
    pos = -1
    lower = flat.lower()
    for tok in query_tokens:
        idx = lower.find(tok.lower())
        if idx != -1:
            pos = idx
            break
    if pos == -1:
        return flat[:max_len].rstrip() + "..."
    start = max(0, pos - max_len // 3)
    end = min(len(flat), start + max_len)
    if start > 0:
        sp = flat.find(" ", start)
        if sp != -1 and sp < pos:
            start = sp + 1
    snippet = flat[start:end].strip()
    if start > 0:
        snippet = "..." + snippet
    if end < len(flat):
        snippet = snippet + "..."
    return snippet


def resolve_embedding_producer(
    env: Mapping[str, str] | None = None,
) -> tuple[EmbeddingProducer | None, str | None]:
    """Resolve an optional embedding producer from env without ever raising."""
    source_env = dict(os.environ if env is None else env)
    if not source_env.get(HUB_URL_ENV, "").strip():
        alt = source_env.get(EMBEDDINGS_URL_ENV, "").strip()
        if alt:
            source_env[HUB_URL_ENV] = alt
    if not source_env.get(HUB_MODEL_ENV, "").strip():
        source_env[HUB_MODEL_ENV] = DEFAULT_EMBEDDING_MODEL
    try:
        producer = producer_from_env(source_env)
    except Exception as exc:  # noqa: BLE001 - graceful fallback
        return None, f"{exc.__class__.__name__}: {exc}"
    return producer, None


def _ensure_0600(db_path: str) -> None:
    if db_path == ":memory:":
        return
    p = Path(db_path)
    if p.exists():
        try:
            mode = stat.S_IMODE(p.stat().st_mode)
            if mode != 0o600:
                os.chmod(p, 0o600)
        except OSError:
            pass


@dataclasses.dataclass
class IndexStats:
    total_docs: int = 0
    indexed: int = 0
    updated: int = 0
    skipped_unchanged: int = 0
    deleted: int = 0
    excluded: int = 0
    errors: int = 0
    elapsed_ms: float = 0.0
    embedded_count: int = 0
    embedding_error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return dataclasses.asdict(self)


@dataclasses.dataclass
class SearchHit:
    doc_id: str
    source: str
    rel_path: str
    title: str
    doc_type: str
    score: float
    bm25_rank: int | None
    dense_rank: int | None
    snippet: str
    metadata: dict[str, Any] = dataclasses.field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return dataclasses.asdict(self)


@dataclasses.dataclass
class SearchResponse:
    query: str
    mode: str
    results: list[SearchHit]
    total_candidates: int
    latency_ms: float
    embedding_error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "query": self.query,
            "mode": self.mode,
            "results": [hit.to_dict() for hit in self.results],
            "total_candidates": self.total_candidates,
            "latency_ms": round(self.latency_ms, 3),
            "embedding_error": self.embedding_error,
        }


@dataclasses.dataclass
class RadarReport:
    expired_ledger_items: list[dict[str, Any]]
    stale_shas: list[dict[str, Any]]
    proposed_adrs: list[dict[str, Any]]
    contradictions: list[dict[str, Any]]
    summary: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {
            "expired_ledger_items": self.expired_ledger_items,
            "stale_shas": self.stale_shas,
            "proposed_adrs": self.proposed_adrs,
            "contradictions": self.contradictions,
            "summary": self.summary,
        }


class HubBrain:
    """SQLite WAL + FTS5 knowledge index with optional dense RRF search and radar."""

    def __init__(
        self,
        db_path: str | Path,
        *,
        embedding_producer: EmbeddingProducer | None = None,
        embedding_model: str = DEFAULT_EMBEDDING_MODEL,
        env: Mapping[str, str] | None = None,
    ) -> None:
        self.db_path = str(db_path)
        self.embedding_model = embedding_model
        self._env = env
        self._producer_injected = embedding_producer is not None
        self._embedding_producer: EmbeddingProducer | None = embedding_producer
        self._producer_init_error: str | None = None

        if self.db_path != ":memory:":
            Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(self.db_path)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()
        _ensure_0600(self.db_path)

    def _init_schema(self) -> None:
        cur = self._conn.cursor()
        if self.db_path != ":memory:":
            cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.execute("PRAGMA temp_store=MEMORY")
        cur.executescript(
            """
            CREATE TABLE IF NOT EXISTS documents (
                doc_id TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                rel_path TEXT NOT NULL,
                abs_path TEXT NOT NULL,
                title TEXT NOT NULL,
                doc_type TEXT NOT NULL,
                sha256 TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                mtime REAL NOT NULL,
                content TEXT NOT NULL,
                metadata_json TEXT NOT NULL,
                indexed_at TEXT NOT NULL
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
                doc_id UNINDEXED,
                title,
                rel_path,
                content,
                tokenize='porter unicode61'
            );

            CREATE TABLE IF NOT EXISTS embeddings (
                doc_id TEXT PRIMARY KEY,
                model TEXT NOT NULL,
                dims INTEGER NOT NULL,
                vector_blob BLOB NOT NULL,
                sha256 TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_documents_source ON documents(source);
            CREATE INDEX IF NOT EXISTS idx_documents_type ON documents(doc_type);
            """
        )
        self._conn.commit()

    def close(self) -> None:
        self._conn.close()

    def __enter__(self) -> "HubBrain":
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def _get_producer(self) -> tuple[EmbeddingProducer | None, str | None]:
        if self._producer_injected:
            return self._embedding_producer, None
        if self._embedding_producer is None and self._producer_init_error is None:
            self._embedding_producer, self._producer_init_error = resolve_embedding_producer(self._env)
        return self._embedding_producer, self._producer_init_error

    def index_roots(
        self,
        roots: Sequence[tuple[str, Path | str]],
        *,
        embed: bool = False,
        delete_missing: bool = True,
        allowed_extensions: frozenset[str] = INDEXABLE_EXTENSIONS,
    ) -> IndexStats:
        """Incrementally index all eligible text files under ``roots``."""
        t0 = time.perf_counter()
        stats = IndexStats()
        now_iso = _utc_now_iso()

        existing: dict[str, tuple[str, str]] = {
            row["doc_id"]: (row["sha256"], row["source"])
            for row in self._conn.execute("SELECT doc_id, sha256, source FROM documents").fetchall()
        }

        seen_doc_ids: set[str] = set()
        indexed_sources: set[str] = set()
        to_embed: list[tuple[str, str, str]] = []  # (doc_id, sha256, text)

        cur = self._conn.cursor()
        for source_label, root_path in roots:
            root = Path(root_path)
            if is_excluded_path(root):
                stats.excluded += 1
                continue
            if not root.exists():
                stats.errors += 1
                continue
            indexed_sources.add(source_label)
            root_real = Path(os.path.realpath(str(root)))

            for dirpath, dirnames, filenames in os.walk(root_real, followlinks=False):
                # Prune excluded directories in place
                kept_dirs = []
                for dname in sorted(dirnames):
                    dpath = Path(dirpath) / dname
                    if is_excluded_path(dpath):
                        stats.excluded += 1
                        continue
                    kept_dirs.append(dname)
                dirnames[:] = kept_dirs

                for fname in sorted(filenames):
                    fpath = Path(dirpath) / fname
                    if is_excluded_path(fpath):
                        stats.excluded += 1
                        continue
                    try:
                        fpath_real = Path(os.path.realpath(str(fpath)))
                        fpath_real.relative_to(root_real)
                    except (OSError, ValueError):
                        stats.excluded += 1
                        continue
                    if not _is_indexable_file(fpath, allowed_extensions=allowed_extensions):
                        stats.excluded += 1
                        continue
                    try:
                        st = fpath.stat()
                    except OSError:
                        stats.errors += 1
                        continue
                    if st.st_size > MAX_FILE_BYTES:
                        stats.excluded += 1
                        continue

                    try:
                        raw_bytes = fpath.read_bytes()
                    except OSError:
                        stats.errors += 1
                        continue
                    if b"\x00" in raw_bytes:
                        stats.excluded += 1
                        continue

                    digest = hashlib.sha256(raw_bytes).hexdigest()
                    rel_path = os.path.relpath(os.path.realpath(str(fpath)), str(root_real)).replace("\\", "/")
                    doc_id = f"{source_label}:{rel_path}"
                    seen_doc_ids.add(doc_id)

                    prev = existing.get(doc_id)
                    if prev is not None and prev[0] == digest:
                        stats.skipped_unchanged += 1
                        continue

                    try:
                        raw_text = raw_bytes.decode("utf-8", errors="replace")
                    except Exception:  # noqa: BLE001
                        stats.errors += 1
                        continue

                    scrubbed = scrub_document_text(raw_text)
                    doc_type = _infer_doc_type(rel_path, scrubbed, source_label=source_label)
                    title = scrub_document_text(_extract_title(rel_path, raw_text))
                    meta = _extract_metadata(rel_path, doc_type, scrubbed)

                    cur.execute(
                        """
                        INSERT INTO documents(
                            doc_id, source, rel_path, abs_path, title, doc_type,
                            sha256, size_bytes, mtime, content, metadata_json, indexed_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(doc_id) DO UPDATE SET
                            source=excluded.source,
                            rel_path=excluded.rel_path,
                            abs_path=excluded.abs_path,
                            title=excluded.title,
                            doc_type=excluded.doc_type,
                            sha256=excluded.sha256,
                            size_bytes=excluded.size_bytes,
                            mtime=excluded.mtime,
                            content=excluded.content,
                            metadata_json=excluded.metadata_json,
                            indexed_at=excluded.indexed_at
                        """,
                        (
                            doc_id,
                            source_label,
                            rel_path,
                            os.path.realpath(str(fpath)),
                            title,
                            doc_type,
                            digest,
                            len(raw_bytes),
                            st.st_mtime,
                            scrubbed,
                            json.dumps(meta, sort_keys=True),
                            now_iso,
                        ),
                    )
                    cur.execute("DELETE FROM documents_fts WHERE doc_id = ?", (doc_id,))
                    cur.execute(
                        "INSERT INTO documents_fts(doc_id, title, rel_path, content) VALUES (?, ?, ?, ?)",
                        (doc_id, title, rel_path, scrubbed),
                    )

                    if prev is None:
                        stats.indexed += 1
                    else:
                        stats.updated += 1

                    if embed:
                        to_embed.append((doc_id, digest, f"{title}\n{rel_path}\n{scrubbed[:4000]}"))

        if delete_missing and indexed_sources:
            stale_ids = [
                doc_id
                for doc_id, (_, src) in existing.items()
                if src in indexed_sources and doc_id not in seen_doc_ids
            ]
            for doc_id in stale_ids:
                cur.execute("DELETE FROM documents WHERE doc_id = ?", (doc_id,))
                cur.execute("DELETE FROM documents_fts WHERE doc_id = ?", (doc_id,))
                cur.execute("DELETE FROM embeddings WHERE doc_id = ?", (doc_id,))
                stats.deleted += 1

        if embed:
            producer, init_err = self._get_producer()
            if producer is None:
                stats.embedding_error = init_err or "no embedding producer configured"
            else:
                # Also backfill any existing docs missing an embedding for their current sha256.
                missing_rows = cur.execute(
                    """
                    SELECT d.doc_id, d.sha256, d.title, d.rel_path, d.content
                    FROM documents d
                    LEFT JOIN embeddings e ON e.doc_id = d.doc_id AND e.sha256 = d.sha256
                    WHERE e.doc_id IS NULL
                    """
                ).fetchall()
                queued_ids = {item[0] for item in to_embed}
                for row in missing_rows:
                    if row["doc_id"] not in queued_ids:
                        to_embed.append(
                            (
                                row["doc_id"],
                                row["sha256"],
                                f"{row['title']}\n{row['rel_path']}\n{row['content'][:4000]}",
                            )
                        )
                model_name = getattr(producer, "name", self.embedding_model)
                for start in range(0, len(to_embed), BATCH_MAX):
                    batch = to_embed[start : start + BATCH_MAX]
                    try:
                        vectors = producer.embed([item[2] for item in batch])
                    except EmbeddingError as exc:
                        stats.embedding_error = str(exc)
                        break
                    except Exception as exc:  # noqa: BLE001 - graceful fallback
                        stats.embedding_error = f"{exc.__class__.__name__}: {exc}"
                        break
                    for (doc_id, digest, _), vec in zip(batch, vectors):
                        if not vec:
                            continue
                        blob = _pack_vector(vec)
                        cur.execute(
                            """
                            INSERT INTO embeddings(doc_id, model, dims, vector_blob, sha256)
                            VALUES (?, ?, ?, ?, ?)
                            ON CONFLICT(doc_id) DO UPDATE SET
                                model=excluded.model,
                                dims=excluded.dims,
                                vector_blob=excluded.vector_blob,
                                sha256=excluded.sha256
                            """,
                            (doc_id, model_name, len(vec), blob, digest),
                        )
                        stats.embedded_count += 1

        cur.execute(
            "INSERT INTO meta(key, value) VALUES ('last_indexed_at', ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (now_iso,),
        )
        self._conn.commit()
        _ensure_0600(self.db_path)

        stats.total_docs = int(self._conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0])
        stats.elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return stats

    def get_stats(self) -> dict[str, Any]:
        """Return privacy-safe index statistics without exposing local filesystem paths."""
        total_docs = int(self._conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0])
        embedded_docs = int(self._conn.execute("SELECT COUNT(*) FROM embeddings").fetchone()[0])
        by_repo: dict[str, int] = {
            row["source"]: int(row["cnt"])
            for row in self._conn.execute(
                "SELECT source, COUNT(*) AS cnt FROM documents GROUP BY source ORDER BY source"
            ).fetchall()
        }
        by_type: dict[str, int] = {
            row["doc_type"]: int(row["cnt"])
            for row in self._conn.execute(
                "SELECT doc_type, COUNT(*) AS cnt FROM documents GROUP BY doc_type ORDER BY doc_type"
            ).fetchall()
        }
        meta_row = self._conn.execute(
            "SELECT value FROM meta WHERE key = 'last_indexed_at'"
        ).fetchone()
        last_indexed_at = str(meta_row["value"]) if meta_row and meta_row["value"] else None
        return {
            "total_docs": total_docs,
            "embedded_docs": embedded_docs,
            "by_repo": by_repo,
            "by_type": by_type,
            "mode": "hybrid" if embedded_docs > 0 else "fts5",
            "last_indexed_at": last_indexed_at,
        }

    def index_transcripts(
        self,
        transcripts_dir: Path | str,
        *,
        embed: bool = False,
        delete_missing: bool = True,
    ) -> IndexStats:
        """Incrementally index scrubbed local session transcripts (.jsonl/.md/.txt).

        Strictly excludes any ``profile/Jon`` path and private credential files,
        and scrubs all extracted text with ``scrub_document_text`` before storage.
        """
        root = Path(transcripts_dir)
        if is_excluded_path(root) or not root.exists():
            stats = IndexStats()
            stats.excluded += 1 if is_excluded_path(root) else 0
            stats.errors += 0 if root.exists() else 1
            stats.total_docs = int(self._conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0])
            return stats
        return self.index_roots(
            [("transcripts", root)],
            embed=embed,
            delete_missing=delete_missing,
            allowed_extensions=TRANSCRIPT_EXTENSIONS,
        )

    def index_paths(
        self,
        paths: Sequence[Path | str],
        *,
        source: str = "default",
        embed: bool = False,
    ) -> IndexStats:
        roots = [(source, p) for p in paths]
        return self.index_roots(roots, embed=embed, delete_missing=False)

    def _run_fts_query(
        self,
        fts_query: str,
        *,
        source: str | None,
        doc_type: str | None,
        cand_limit: int,
    ) -> list[sqlite3.Row]:
        where = ["documents_fts MATCH ?"]
        params: list[Any] = [fts_query]
        if source:
            where.append("d.source = ?")
            params.append(source)
        if doc_type:
            where.append("d.doc_type = ?")
            params.append(doc_type)
        params.append(cand_limit)
        sql = (
            "SELECT d.doc_id, d.source, d.rel_path, d.title, d.doc_type, d.content, d.metadata_json, "
            "bm25(documents_fts, 0.0, 3.0, 2.0, 1.0) AS bm25_score "
            "FROM documents_fts "
            "JOIN documents d ON d.doc_id = documents_fts.doc_id "
            f"WHERE {' AND '.join(where)} "
            "ORDER BY bm25_score ASC "
            "LIMIT ?"
        )
        return self._conn.execute(sql, params).fetchall()

    def search(
        self,
        query: str,
        *,
        limit: int = 10,
        source: str | None = None,
        doc_type: str | None = None,
        hybrid: bool = True,
    ) -> SearchResponse:
        """Search indexed documents using BM25 FTS5 and optional dense RRF fusion."""
        t0 = time.perf_counter()
        limit = max(1, min(int(limit), 100))
        cand_limit = max(limit * 5, 50)
        tokens = [t for t in _QUERY_TOKEN_RE.findall(query or "") if t]

        bm25_rows: list[sqlite3.Row] = []
        and_q, or_q = _build_fts_queries(query or "")
        if and_q:
            try:
                bm25_rows = self._run_fts_query(and_q, source=source, doc_type=doc_type, cand_limit=cand_limit)
                if not bm25_rows and or_q:
                    bm25_rows = self._run_fts_query(or_q, source=source, doc_type=doc_type, cand_limit=cand_limit)
            except sqlite3.OperationalError:
                bm25_rows = []

        bm25_ranks: dict[str, int] = {row["doc_id"]: idx for idx, row in enumerate(bm25_rows, start=1)}
        row_map: dict[str, sqlite3.Row] = {row["doc_id"]: row for row in bm25_rows}

        dense_ranks: dict[str, int] = {}
        mode = "fts5"
        embedding_error: str | None = None

        if hybrid and query and query.strip():
            has_embeddings = self._conn.execute("SELECT 1 FROM embeddings LIMIT 1").fetchone() is not None
            producer, init_err = self._get_producer()
            if has_embeddings and producer is not None:
                try:
                    q_vecs = producer.embed([query.strip()])
                    q_vec = q_vecs[0] if q_vecs else None
                    if q_vec:
                        where = []
                        params: list[Any] = []
                        if source:
                            where.append("d.source = ?")
                            params.append(source)
                        if doc_type:
                            where.append("d.doc_type = ?")
                            params.append(doc_type)
                        where_sql = f"WHERE {' AND '.join(where)}" if where else ""
                        emb_rows = self._conn.execute(
                            f"SELECT e.doc_id, e.vector_blob FROM embeddings e "
                            f"JOIN documents d ON d.doc_id = e.doc_id {where_sql}",
                            params,
                        ).fetchall()
                        scored: list[tuple[float, str]] = []
                        for er in emb_rows:
                            vec = _unpack_vector(er["vector_blob"])
                            sim = _cosine_similarity(q_vec, vec)
                            if sim > 0.0:
                                scored.append((sim, er["doc_id"]))
                        scored.sort(key=lambda item: item[0], reverse=True)
                        for idx, (_, doc_id) in enumerate(scored[:cand_limit], start=1):
                            dense_ranks[doc_id] = idx
                        if dense_ranks:
                            mode = "hybrid_rrf"
                except EmbeddingError as exc:
                    embedding_error = str(exc)
                except Exception as exc:  # noqa: BLE001 - graceful fallback
                    embedding_error = f"{exc.__class__.__name__}: {exc}"
            elif init_err:
                embedding_error = init_err

        all_ids = set(bm25_ranks) | set(dense_ranks)
        missing_ids = [doc_id for doc_id in all_ids if doc_id not in row_map]
        if missing_ids:
            placeholders = ",".join("?" for _ in missing_ids)
            fetched = self._conn.execute(
                "SELECT doc_id, source, rel_path, title, doc_type, content, metadata_json "
                f"FROM documents WHERE doc_id IN ({placeholders})",
                missing_ids,
            ).fetchall()
            for r in fetched:
                row_map[r["doc_id"]] = r

        ranked: list[tuple[float, str]] = []
        for doc_id in all_ids:
            if doc_id not in row_map:
                continue
            score = 0.0
            if doc_id in bm25_ranks:
                score += 1.0 / (RRF_K + bm25_ranks[doc_id])
            if doc_id in dense_ranks:
                score += 1.0 / (RRF_K + dense_ranks[doc_id])
            ranked.append((score, doc_id))

        ranked.sort(key=lambda item: (-item[0], bm25_ranks.get(item[1], 10**9), dense_ranks.get(item[1], 10**9)))

        hits: list[SearchHit] = []
        for score, doc_id in ranked[:limit]:
            row = row_map[doc_id]
            try:
                meta = json.loads(row["metadata_json"])
            except ValueError:
                meta = {}
            hits.append(
                SearchHit(
                    doc_id=doc_id,
                    source=row["source"],
                    rel_path=row["rel_path"],
                    title=row["title"],
                    doc_type=row["doc_type"],
                    score=round(score, 6),
                    bm25_rank=bm25_ranks.get(doc_id),
                    dense_rank=dense_ranks.get(doc_id),
                    snippet=_make_snippet(row["content"], tokens),
                    metadata=meta,
                )
            )

        latency_ms = (time.perf_counter() - t0) * 1000.0
        return SearchResponse(
            query=query,
            mode=mode,
            results=hits,
            total_candidates=len(all_ids),
            latency_ms=latency_ms,
            embedding_error=embedding_error,
        )

    def scan_radar(
        self,
        *,
        live_heads: Mapping[str, str] | None = None,
        now: datetime.datetime | None = None,
    ) -> RadarReport:
        """Scan indexed docs for expired ledger dates, stale SHAs, proposed ADRs, and contradictions."""
        current = now or datetime.datetime.now(datetime.timezone.utc)
        today = current.date()
        heads = {k.lower(): v.lower() for k, v in (live_heads or {}).items() if v}

        expired: list[dict[str, Any]] = []
        stale_shas: list[dict[str, Any]] = []
        proposed_adrs: list[dict[str, Any]] = []
        id_statuses: dict[str, dict[str, set[str]]] = {}

        rows = self._conn.execute(
            "SELECT doc_id, source, rel_path, title, doc_type, content, metadata_json FROM documents"
        ).fetchall()

        for row in rows:
            doc_id = row["doc_id"]
            source = row["source"]
            rel_path = row["rel_path"]
            title = row["title"]
            doc_type = row["doc_type"]
            content = row["content"]
            try:
                meta = json.loads(row["metadata_json"])
            except ValueError:
                meta = {}

            # 1. Expired ledger/note/handoff dates
            seen_exp: set[tuple[str, str]] = set()
            for field_name in ("expires", "expires_at", "valid_until", "due"):
                raw_val = meta.get(field_name)
                if isinstance(raw_val, str) and len(raw_val) >= 10:
                    seen_exp.add((field_name.lower(), raw_val[:10]))
            for m in _EXPIRY_LINE_RE.finditer(content[:8000]):
                seen_exp.add((m.group(1).lower(), m.group(2)))
            for field_name, date_str in sorted(seen_exp):
                try:
                    dt = datetime.date.fromisoformat(date_str)
                except ValueError:
                    continue
                if dt < today:
                    expired.append(
                        {
                            "doc_id": doc_id,
                            "source": source,
                            "rel_path": rel_path,
                            "field": field_name,
                            "date": date_str,
                            "days_overdue": (today - dt).days,
                        }
                    )

            # 2. Stale repo SHAs compared to live_heads
            if heads:
                for m in _REPO_SHA_RE.finditer(content[:12000]):
                    repo = m.group(1).lower()
                    sha = m.group(2).lower()
                    if repo not in heads or not any(c.isdigit() for c in sha):
                        continue
                    live = heads[repo]
                    if not (live.startswith(sha) or sha.startswith(live)):
                        stale_shas.append(
                            {
                                "doc_id": doc_id,
                                "source": source,
                                "rel_path": rel_path,
                                "repo": repo,
                                "mentioned_sha": sha,
                                "live_head": live,
                            }
                        )

            # 3. Proposed / draft ADRs & 4. ID status tracking for contradictions
            status = str(meta.get("status", "")).strip().lower()
            is_adr_doc = doc_type == "adr" or bool(_ADR_ID_RE.search(Path(rel_path).name))
            is_spec_doc = doc_type == "spec" or bool(_SPEC_ID_RE.search(Path(rel_path).name))

            if is_adr_doc and status in {"proposed", "draft"}:
                proposed_adrs.append(
                    {
                        "doc_id": doc_id,
                        "source": source,
                        "rel_path": rel_path,
                        "title": title,
                        "status": status,
                    }
                )

            if status and (is_adr_doc or is_spec_doc):
                for id_token in set(
                    _ADR_ID_RE.findall(Path(rel_path).name)
                    + _SPEC_ID_RE.findall(Path(rel_path).name)
                    + meta.get("adr_ids", [])
                    + meta.get("spec_ids", [])
                ):
                    # Only attribute status to IDs that appear in the filename/title or match a single ID.
                    if id_token in rel_path or id_token in title:
                        id_statuses.setdefault(id_token, {}).setdefault(status, set()).add(doc_id)

        contradictions: list[dict[str, Any]] = []
        for item_id, status_map in sorted(id_statuses.items()):
            if len(status_map) >= 2:
                contradictions.append(
                    {
                        "id": item_id,
                        "statuses": {st: sorted(docs) for st, docs in sorted(status_map.items())},
                    }
                )

        summary = {
            "total_docs_scanned": len(rows),
            "expired_ledger_items": len(expired),
            "stale_shas": len(stale_shas),
            "proposed_adrs": len(proposed_adrs),
            "contradictions": len(contradictions),
            "live_heads": dict(heads),
        }
        return RadarReport(
            expired_ledger_items=expired,
            stale_shas=stale_shas,
            proposed_adrs=proposed_adrs,
            contradictions=contradictions,
            summary=summary,
        )


def resolve_brain_db_path(env: Mapping[str, str] | None = None) -> Path:
    """Resolve the HubBrain SQLite path from ``HUB_BRAIN_DB_PATH`` or cache default."""
    source_env = os.environ if env is None else env
    raw = source_env.get("HUB_BRAIN_DB_PATH", "").strip()
    if raw:
        return Path(raw).expanduser()
    return Path.home() / ".cache" / "central-hub" / "hub-brain.sqlite"


def resolve_brain_roots(env: Mapping[str, str] | None = None) -> list[tuple[str, Path]]:
    """Resolve default index roots from ``HUB_BRAIN_ROOTS`` (JSON list/dict or ``repo=path`` CSV)."""
    source_env = os.environ if env is None else env
    raw = source_env.get("HUB_BRAIN_ROOTS", "").strip()
    if not raw:
        return []
    roots: list[tuple[str, Path]] = []
    if raw.startswith(("[", "{")):
        try:
            parsed = json.loads(raw)
        except ValueError:
            return []
        if isinstance(parsed, list):
            for entry in parsed:
                if isinstance(entry, dict):
                    name = str(entry.get("name") or "").strip()
                    path_str = str(entry.get("path") or "").strip()
                    if name and path_str:
                        roots.append((name, Path(path_str).expanduser()))
        elif isinstance(parsed, dict):
            for name, path_val in parsed.items():
                name_str = str(name).strip()
                path_str = str(path_val).strip()
                if name_str and path_str:
                    roots.append((name_str, Path(path_str).expanduser()))
        return roots
    for item in raw.split(","):
        item = item.strip()
        if not item:
            continue
        if "=" in item:
            name, path_str = item.split("=", 1)
            name = name.strip()
            path_str = path_str.strip()
            if name and path_str:
                roots.append((name, Path(path_str).expanduser()))
        else:
            p = Path(item).expanduser()
            roots.append((p.name or "default", p))
    return roots


__all__ = [
    "DEFAULT_EMBEDDING_MODEL",
    "EMBEDDINGS_URL_ENV",
    "HubBrain",
    "IndexStats",
    "MAX_FILE_BYTES",
    "RRF_K",
    "RadarReport",
    "SearchHit",
    "SearchResponse",
    "is_excluded_path",
    "resolve_brain_db_path",
    "resolve_brain_roots",
    "resolve_embedding_producer",
    "scrub_document_text",
]
