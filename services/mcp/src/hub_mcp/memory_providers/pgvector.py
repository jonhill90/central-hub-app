"""`PgVectorMemoryProvider`: strict-FOSS PostgreSQL / pgvector memory provider.

Selected with `HUB_MCP_MEMORY_PROVIDER=pgvector` + `HUB_MCP_MEMORY_PGVECTOR_DSN=postgresql://...`.
Uses the existing `psycopg` dependency (imported lazily so importing this module never fails when `psycopg`
is absent). `search` and `stats` are read-only; `remember` is enabled only when
`HUB_MCP_MEMORY_PGVECTOR_WRITE=1`.

Invariants: table name validated against `^[a-z][a-z0-9_]{0,62}$`; all SQL values parameterized; stored text
and metadata are credential-scrubbed before writing; DSN and parsed password are always included in the
redaction secrets tuple; fixed reason codes on failure, never leaking DSNs, SQL errors, or stack traces.
"""

from __future__ import annotations

import json
import os
import re
import urllib.parse
from contextlib import closing
from typing import Any

MAX_TEXT_CHARS = 2000
MAX_ROWS = 100_000
DEFAULT_TABLE = "hub_memories"

_TABLE_RE = re.compile(r"^[a-z][a-z0-9_]{0,62}$")
_CTRL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


def _dsn_secrets(dsn: str) -> tuple[str, ...]:
    items = [dsn]
    try:
        parsed = urllib.parse.urlsplit(dsn)
        if parsed.password:
            items.append(parsed.password)
            items.append(urllib.parse.unquote(parsed.password))
        if parsed.username:
            items.append(parsed.username)
    except ValueError:
        pass
    return tuple(sorted({s for s in items if s}, key=len, reverse=True))


class PgVectorMemoryProvider:
    name = "pgvector"
    writable = True

    # -- configuration -------------------------------------------------------------------------------------
    def _dsn(self) -> str:
        from hub_mcp import memory_bridge as mb

        raw = os.environ.get("HUB_MCP_MEMORY_PGVECTOR_DSN", "")
        if mb._CONTROL_RE.search(raw):
            raise mb._BridgeError(mb.MISCONFIGURED)
        dsn = raw.strip()
        if not dsn or not (dsn.startswith("postgresql://") or dsn.startswith("postgres://")):
            raise mb._BridgeError(mb.MISCONFIGURED)
        return dsn

    def _table(self) -> str:
        from hub_mcp import memory_bridge as mb

        raw = os.environ.get("HUB_MCP_MEMORY_PGVECTOR_TABLE", "").strip()
        table = raw or DEFAULT_TABLE
        if not _TABLE_RE.fullmatch(table):
            raise mb._BridgeError(mb.MISCONFIGURED)
        return table

    def _write_enabled(self) -> bool:
        return os.environ.get("HUB_MCP_MEMORY_PGVECTOR_WRITE", "") == "1"

    def _connect(self, dsn: str) -> Any:
        from hub_mcp import memory_bridge as mb

        try:
            import psycopg  # type: ignore[import-not-found]
        except ImportError:
            raise mb._BridgeError(mb.MISCONFIGURED) from None
        try:
            return psycopg.connect(dsn, connect_timeout=5)
        except Exception:  # noqa: BLE001
            raise mb._BridgeError(mb.STORE_ERROR) from None

    def _ensure_schema(self, conn: Any, table: str) -> None:
        conn.execute(
            f"CREATE TABLE IF NOT EXISTS {table} ("
            "id BIGSERIAL PRIMARY KEY, "
            "collection TEXT NOT NULL, "
            "text TEXT NOT NULL, "
            "metadata JSONB NOT NULL DEFAULT '{}'::jsonb, "
            "created_at TIMESTAMPTZ NOT NULL DEFAULT now()"
            ")"
        )

    # -- provider protocol ---------------------------------------------------------------------------------
    def search(self, query: str, collection: str, limit: int, allowed: tuple[str, ...]) -> dict[str, Any]:
        from hub_mcp import memory_bridge as mb

        try:
            dsn = self._dsn()
            table = self._table()
        except mb._BridgeError as exc:
            return mb._absent(exc.reason)
        secrets = _dsn_secrets(dsn)
        rows: list[tuple[Any, ...]] = []
        try:
            conn = self._connect(dsn)
            with closing(conn):
                rows = conn.execute(
                    f"SELECT id, text, metadata, created_at, "
                    f"ts_rank(to_tsvector('english', text), plainto_tsquery('english', %s)) AS score "
                    f"FROM {table} "
                    f"WHERE collection = %s AND to_tsvector('english', text) @@ plainto_tsquery('english', %s) "
                    f"ORDER BY score DESC, id ASC LIMIT %s",
                    (query, collection, query, limit + 1),
                ).fetchall()
        except mb._BridgeError as exc:
            if exc.reason == mb.STORE_ERROR:
                return mb._failure(mb.STORE_ERROR, collection=collection)
            return mb._absent(exc.reason)
        except Exception:  # noqa: BLE001
            return mb._failure(mb.STORE_ERROR, collection=collection)

        allowed_set = frozenset(allowed)
        hits: list[dict[str, Any]] = []
        has_more = False
        for rid, text, meta_raw, created_at, score in rows:
            if isinstance(meta_raw, str):
                try:
                    meta = json.loads(meta_raw)
                except ValueError:
                    meta = {}
            elif isinstance(meta_raw, dict):
                meta = meta_raw
            else:
                meta = {}
            ts = created_at.isoformat() if hasattr(created_at, "isoformat") else (created_at if isinstance(created_at, str) else "")
            hit = mb._normalize_hit(
                {
                    "id": rid,
                    "snippet": text,
                    "score": float(score) if score is not None else 0.0,
                    "collection": collection,
                    "created_at": ts,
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
            dsn = self._dsn()
            table = self._table()
        except mb._BridgeError as exc:
            return mb._absent(exc.reason)
        secrets = _dsn_secrets(dsn)
        counts: dict[str, int] = {}
        try:
            conn = self._connect(dsn)
            with closing(conn):
                rows = conn.execute(f"SELECT collection, COUNT(*) FROM {table} GROUP BY collection").fetchall()
                counts = {str(col): int(cnt) for col, cnt in rows}
        except mb._BridgeError as exc:
            if exc.reason == mb.STORE_ERROR:
                return mb._failure(mb.STORE_ERROR)
            return mb._absent(exc.reason)
        except Exception:  # noqa: BLE001
            return mb._failure(mb.STORE_ERROR)

        names = (collection,) if collection is not None else allowed
        collections = [
            mb._normalize_collection_stat(
                n,
                {"status": "green", "backend": "pgvector", "points_count": int(counts.get(n, 0)), "healthy": True},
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
            "backend": "pgvector",
            "healthy": True,
            "total_points": sum(c["points_count"] for c in collections),
        }

    def remember(self, text: str, collection: str, metadata: dict[str, Any] | None) -> dict[str, Any]:
        from hub_mcp import memory_bridge as mb

        if not self._write_enabled():
            return mb._absent(mb.WRITE_DISABLED)
        if not isinstance(text, str) or not text.strip() or _CTRL_RE.search(text):
            raise ValueError(f"text must be a string of 1 to {MAX_TEXT_CHARS} characters with no control characters")
        if metadata is not None and not isinstance(metadata, dict):
            raise ValueError("metadata must be an object or null")
        try:
            dsn = self._dsn()
            table = self._table()
        except mb._BridgeError as exc:
            return mb._absent(exc.reason)
        secrets = _dsn_secrets(dsn)
        original = text.strip()
        if len(original) > MAX_TEXT_CHARS:
            raise ValueError(f"text must be at most {MAX_TEXT_CHARS} characters")
        clean = mb.scrub_text(original, secrets)
        meta = mb._sanitize_metadata(metadata or {}, secrets)
        try:
            conn = self._connect(dsn)
            with closing(conn):
                self._ensure_schema(conn, table)
                row = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()
                count = int(row[0]) if row else 0
                if count >= MAX_ROWS:
                    return mb._failure(mb.STORE_FULL, collection=collection)
                inserted = conn.execute(
                    f"INSERT INTO {table}(collection, text, metadata) VALUES(%s, %s, %s::jsonb) RETURNING id",
                    (collection, clean, json.dumps(meta, separators=(",", ":"))),
                ).fetchone()
                conn.commit()
                rid = inserted[0] if inserted else ""
        except mb._BridgeError as exc:
            if exc.reason == mb.STORE_ERROR:
                return mb._failure(mb.STORE_ERROR, collection=collection)
            return mb._absent(exc.reason)
        except Exception:  # noqa: BLE001
            return mb._failure(mb.STORE_ERROR, collection=collection)
        return {
            "available": True,
            "ok": True,
            "id": str(rid),
            "collection": collection,
            "stored_chars": len(clean),
            "redacted": clean != original,
        }
