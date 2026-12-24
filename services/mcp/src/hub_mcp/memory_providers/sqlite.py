"""`LocalSQLiteMemoryProvider`: zero-infra local memory (SQLite + FTS5, Python stdlib only).

Selected with `HUB_MCP_MEMORY_PROVIDER=sqlite` + `HUB_MCP_MEMORY_SQLITE_PATH=<absolute file path>`.
`search` and `stats` are read-only; `remember` exists only when `HUB_MCP_MEMORY_SQLITE_WRITE=1` (admin callers).

Invariants: database file created `0600`; stored text and metadata are credential-scrubbed before writing; returned
hits go through the same normalization/scrubbing as the HTTP provider; FTS queries are built only from quoted
`\\w` tokens (no FTS operator injection); fixed reason codes, no host path or SQLite error text is returned.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import time
import urllib.parse
from contextlib import closing
from typing import Any

_TOKEN_RE = re.compile(r"\w+")
MAX_QUERY_TOKENS = 16
MAX_TEXT_CHARS = 2000
MAX_ROWS = 100_000
_CTRL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")

_SCHEMA = (
    "CREATE TABLE IF NOT EXISTS memories("
    "id INTEGER PRIMARY KEY, collection TEXT NOT NULL, text TEXT NOT NULL, "
    "metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS memories_collection ON memories(collection)",
    "CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(text, content='memories', content_rowid='id')",
)


class LocalSQLiteMemoryProvider:
    name = "sqlite"
    writable = True

    # -- configuration -------------------------------------------------------------------------------------
    def _path(self) -> str:
        from hub_mcp import memory_bridge as mb

        raw = os.environ.get("HUB_MCP_MEMORY_SQLITE_PATH", "")
        if mb._CONTROL_RE.search(raw):
            raise mb._BridgeError(mb.MISCONFIGURED)
        path = raw.strip()
        if not path or not os.path.isabs(path) or path.endswith(os.sep) or ".." in path.split(os.sep):
            raise mb._BridgeError(mb.MISCONFIGURED)
        if not os.path.isdir(os.path.dirname(path)):
            raise mb._BridgeError(mb.MISCONFIGURED)
        if os.path.exists(path) and not os.path.isfile(path):
            raise mb._BridgeError(mb.MISCONFIGURED)
        return path

    def _connect(self, path: str, *, create: bool) -> sqlite3.Connection | None:
        from hub_mcp import memory_bridge as mb

        if not os.path.exists(path):
            if not create:
                return None
            try:
                os.close(os.open(path, os.O_RDWR | os.O_CREAT, 0o600))
            except OSError:
                raise mb._BridgeError(mb.MISCONFIGURED) from None
        conn: sqlite3.Connection | None = None
        try:
            if create:
                conn = sqlite3.connect(path, timeout=5.0)
            else:
                # mode=ro: a file removed after the exists() check fails to open instead of being recreated.
                conn = sqlite3.connect("file://" + urllib.parse.quote(path) + "?mode=ro", uri=True, timeout=5.0)
                conn.execute("PRAGMA query_only = ON")
            if create:
                for stmt in _SCHEMA:
                    conn.execute(stmt)
                conn.commit()
            else:
                conn.execute("SELECT 1 FROM memories_fts LIMIT 0")
            return conn
        except sqlite3.Error:
            if conn is not None:
                conn.close()
            if not create:
                return None  # unreadable/uninitialized store reads as empty
            raise mb._BridgeError(mb.MISCONFIGURED) from None

    # -- provider protocol ---------------------------------------------------------------------------------
    def search(self, query: str, collection: str, limit: int, allowed: tuple[str, ...]) -> dict[str, Any]:
        from hub_mcp import memory_bridge as mb

        try:
            path = self._path()
        except mb._BridgeError as exc:
            return mb._absent(exc.reason)
        secrets = (path,)
        tokens = _TOKEN_RE.findall(query)[:MAX_QUERY_TOKENS]
        rows: list[tuple[Any, ...]] = []
        if tokens:
            match = " ".join(f'"{t}"' for t in tokens)
            try:
                conn = self._connect(path, create=False)
                if conn is not None:
                    with closing(conn):
                        rows = conn.execute(
                            "SELECT m.id, m.text, m.metadata, m.created_at, bm25(memories_fts) "
                            "FROM memories_fts JOIN memories m ON m.id = memories_fts.rowid "
                            "WHERE memories_fts MATCH ? AND m.collection = ? ORDER BY bm25(memories_fts), m.id "
                            "LIMIT ?",
                            (match, collection, limit + 1),
                        ).fetchall()
            except mb._BridgeError as exc:
                return mb._absent(exc.reason)
            except sqlite3.Error:
                return mb._failure(mb.STORE_ERROR, collection=collection)

        allowed_set = frozenset(allowed)
        hits: list[dict[str, Any]] = []
        has_more = False
        for rid, text, meta_json, created_at, rank in rows:
            try:
                meta = json.loads(meta_json)
            except ValueError:
                meta = {}
            hit = mb._normalize_hit(
                {
                    "id": rid,
                    "snippet": text,
                    "score": -float(rank),
                    "collection": collection,
                    "created_at": created_at,
                    "metadata": meta,
                },
                collection,
                allowed_set,
                secrets,
            )
            if hit is None:
                continue
            if len(hits) < limit:
                hits.append(hit)
            else:
                has_more = True
        return {
            "available": True,
            "ok": True,
            "collection": collection,
            "query": mb.scrub_text(query, secrets),
            "limit": limit,
            "count": len(hits),
            "truncated": has_more,
            "hits": hits,
        }

    def stats(self, collection: str | None, allowed: tuple[str, ...]) -> dict[str, Any]:
        from hub_mcp import memory_bridge as mb

        try:
            path = self._path()
        except mb._BridgeError as exc:
            return mb._absent(exc.reason)
        secrets = (path,)
        counts: dict[str, int] = {}
        try:
            conn = self._connect(path, create=False)
            if conn is not None:
                with closing(conn):
                    counts = dict(conn.execute("SELECT collection, COUNT(*) FROM memories GROUP BY collection"))
        except mb._BridgeError as exc:
            return mb._absent(exc.reason)
        except sqlite3.Error:
            return mb._failure(mb.STORE_ERROR)
        names = (collection,) if collection is not None else allowed
        collections = [
            mb._normalize_collection_stat(
                n,
                {"status": "green", "backend": "sqlite_fts5", "points_count": int(counts.get(n, 0)), "healthy": True},
                secrets,
            )
            for n in names
        ]
        return {
            "available": True,
            "ok": True,
            "collection": collection,
            "allowed_collections": list(allowed),
            "collections": collections,
            "status": "green",
            "backend": "sqlite_fts5",
            "healthy": True,
            "total_points": sum(c["points_count"] for c in collections),
        }

    def remember(self, text: str, collection: str, metadata: dict[str, Any] | None) -> dict[str, Any]:
        from hub_mcp import memory_bridge as mb

        if not isinstance(text, str) or not text.strip() or _CTRL_RE.search(text):
            raise ValueError(f"text must be a string of 1 to {MAX_TEXT_CHARS} characters with no control characters")
        if metadata is not None and not isinstance(metadata, dict):
            raise ValueError("metadata must be an object or null")
        try:
            path = self._path()
        except mb._BridgeError as exc:
            return mb._absent(exc.reason)
        secrets = (path,)
        original = text.strip()
        clean = mb.scrub_text(original, secrets)
        if len(original) > MAX_TEXT_CHARS:
            raise ValueError(f"text must be at most {MAX_TEXT_CHARS} characters")
        meta = mb._sanitize_metadata(metadata or {}, secrets)
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        try:
            conn = self._connect(path, create=True)
            assert conn is not None
            with closing(conn), conn:  # `with conn` commits on exit and rolls back on any exception
                # Take the write lock before counting, so no other writer can pass MAX_ROWS in between.
                conn.execute("BEGIN IMMEDIATE")
                (n,) = conn.execute("SELECT COUNT(*) FROM memories").fetchone()
                if n >= MAX_ROWS:
                    return mb._failure(mb.STORE_FULL, collection=collection)
                cur = conn.execute(
                    "INSERT INTO memories(collection, text, metadata, created_at) VALUES(?,?,?,?)",
                    (collection, clean, json.dumps(meta, separators=(",", ":")), now),
                )
                conn.execute("INSERT INTO memories_fts(rowid, text) VALUES(?, ?)", (cur.lastrowid, clean))
                rid = cur.lastrowid
        except mb._BridgeError as exc:
            return mb._absent(exc.reason)
        except sqlite3.Error:
            return mb._failure(mb.STORE_ERROR, collection=collection)
        return {
            "available": True,
            "ok": True,
            "id": str(rid),
            "collection": collection,
            "stored_chars": len(clean),
            "redacted": clean != original,
        }
