"""Persistent human screen takeover lease store (F-12 / delegate_human).

Supports both SQLite (local/tests) and PostgreSQL 16 (``loop.screen_takeovers`` on ``c1``).
Pure standard library for SQLite; lazy ``psycopg`` import for PostgreSQL.
"""

from __future__ import annotations

import re
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

TILE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
DEFAULT_TTL_SECONDS = 900
MIN_TTL_SECONDS = 30
MAX_TTL_SECONDS = 86400
MAX_REASON_LEN = 500
MAX_ACTOR_LEN = 128

SQLITE_SCHEMA = """
CREATE TABLE IF NOT EXISTS screen_takeovers (
    tile_id TEXT PRIMARY KEY,
    actor TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    acquired_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_screen_takeovers_expires_at ON screen_takeovers(expires_at);
"""

PG_SCHEMA = """
CREATE TABLE IF NOT EXISTS loop.screen_takeovers (
    tile_id TEXT PRIMARY KEY,
    actor TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    acquired_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_screen_takeovers_expires_at ON loop.screen_takeovers(expires_at);
"""


class ScreenTakeoverInvalid(ValueError):
    """Raised when takeover tile_id, actor, reason, or ttl fails validation."""


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _format_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _parse_utc(value: Any) -> datetime:
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)
    raw = str(value or "").strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    dt = datetime.fromisoformat(raw)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def validate_tile_id(tile_id: Any) -> str:
    if not isinstance(tile_id, str) or not TILE_ID_RE.fullmatch(tile_id.strip()):
        raise ScreenTakeoverInvalid("tile_id must match [A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
    return tile_id.strip()


def validate_takeover_args(
    tile_id: Any,
    actor: Any,
    reason: Any = "",
    ttl_seconds: Any = DEFAULT_TTL_SECONDS,
) -> tuple[str, str, str, int]:
    tid = validate_tile_id(tile_id)
    if not isinstance(actor, str) or not actor.strip():
        act = "operator"
    else:
        act = actor.strip()[:MAX_ACTOR_LEN]
    if reason is None:
        rsn = ""
    elif not isinstance(reason, str):
        raise ScreenTakeoverInvalid("reason must be a string")
    else:
        rsn = reason.strip()[:MAX_REASON_LEN]
    if ttl_seconds is None:
        ttl = DEFAULT_TTL_SECONDS
    elif isinstance(ttl_seconds, bool) or not isinstance(ttl_seconds, int):
        raise ScreenTakeoverInvalid("ttl_seconds must be an integer")
    elif not (MIN_TTL_SECONDS <= ttl_seconds <= MAX_TTL_SECONDS):
        raise ScreenTakeoverInvalid(f"ttl_seconds must be between {MIN_TTL_SECONDS} and {MAX_TTL_SECONDS}")
    else:
        ttl = ttl_seconds
    return tid, act, rsn, ttl


def _row_to_dict(row: tuple[Any, ...]) -> dict[str, Any]:
    tile_id, actor, reason, acquired_at, expires_at = row
    return {
        "tile_id": str(tile_id),
        "actor": str(actor),
        "reason": str(reason or ""),
        "acquired_at": _format_utc(_parse_utc(acquired_at)),
        "expires_at": _format_utc(_parse_utc(expires_at)),
    }


class ScreenTakeoverStore:
    """SQLite-backed ``screen_takeovers`` lease store."""

    def __init__(self, path: str | Path) -> None:
        self.path = str(path)
        self._lock = threading.Lock()
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.executescript(SQLITE_SCHEMA)
        self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def __enter__(self) -> ScreenTakeoverStore:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def _prune_expired(self, now_iso: str) -> None:
        self._conn.execute("DELETE FROM screen_takeovers WHERE expires_at <= ?", (now_iso,))

    def list_active(self) -> list[dict[str, Any]]:
        now_iso = _format_utc(_utc_now())
        with self._lock:
            self._prune_expired(now_iso)
            rows = self._conn.execute(
                "SELECT tile_id, actor, reason, acquired_at, expires_at "
                "FROM screen_takeovers WHERE expires_at > ? ORDER BY tile_id ASC",
                (now_iso,),
            ).fetchall()
            self._conn.commit()
        return [_row_to_dict(r) for r in rows]

    def get(self, tile_id: str) -> dict[str, Any] | None:
        tid = validate_tile_id(tile_id)
        now_iso = _format_utc(_utc_now())
        with self._lock:
            self._prune_expired(now_iso)
            row = self._conn.execute(
                "SELECT tile_id, actor, reason, acquired_at, expires_at "
                "FROM screen_takeovers WHERE tile_id = ? AND expires_at > ?",
                (tid, now_iso),
            ).fetchone()
            self._conn.commit()
        return _row_to_dict(row) if row else None

    def acquire(
        self,
        tile_id: str,
        actor: str,
        reason: str = "",
        ttl_seconds: int = DEFAULT_TTL_SECONDS,
    ) -> dict[str, Any]:
        tid, act, rsn, ttl = validate_takeover_args(tile_id, actor, reason, ttl_seconds)
        now = _utc_now()
        acq_iso = _format_utc(now)
        exp_iso = _format_utc(now + timedelta(seconds=ttl))
        with self._lock:
            self._prune_expired(acq_iso)
            self._conn.execute(
                "INSERT INTO screen_takeovers (tile_id, actor, reason, acquired_at, expires_at) "
                "VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(tile_id) DO UPDATE SET "
                "actor = excluded.actor, reason = excluded.reason, "
                "acquired_at = excluded.acquired_at, expires_at = excluded.expires_at",
                (tid, act, rsn, acq_iso, exp_iso),
            )
            self._conn.commit()
        return {
            "tile_id": tid,
            "actor": act,
            "reason": rsn,
            "acquired_at": acq_iso,
            "expires_at": exp_iso,
        }

    def release(self, tile_id: str) -> dict[str, Any] | None:
        tid = validate_tile_id(tile_id)
        now_iso = _format_utc(_utc_now())
        with self._lock:
            self._prune_expired(now_iso)
            row = self._conn.execute(
                "SELECT tile_id, actor, reason, acquired_at, expires_at "
                "FROM screen_takeovers WHERE tile_id = ?",
                (tid,),
            ).fetchone()
            self._conn.execute("DELETE FROM screen_takeovers WHERE tile_id = ?", (tid,))
            self._conn.commit()
        return _row_to_dict(row) if row else None


class PgScreenTakeoverStore:
    """PostgreSQL 16 backing for ``loop.screen_takeovers``."""

    def __init__(self, dsn: str, *, env_name: str | None = None) -> None:
        self._dsn = dsn
        self._env_name = env_name
        self._lock = threading.Lock()
        self._schema_ready = False

    def close(self) -> None:
        return None

    def __enter__(self) -> PgScreenTakeoverStore:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def _connect(self) -> Any:
        import psycopg

        return psycopg.connect(self._dsn, autocommit=True)

    def _ensure_schema(self, conn: Any) -> None:
        if self._schema_ready:
            return
        try:
            with conn.cursor() as cur:
                cur.execute(PG_SCHEMA)
        except Exception as exc:  # noqa: BLE001 - least-privilege role may lack DDL grant (SQLSTATE 42501)
            sqlstate = getattr(exc, "sqlstate", None)
            if sqlstate != "42501":
                raise
        self._schema_ready = True

    def list_active(self) -> list[dict[str, Any]]:
        now = _utc_now()
        with self._lock, self._connect() as conn:
            self._ensure_schema(conn)
            with conn.cursor() as cur:
                cur.execute(
                    "DELETE FROM loop.screen_takeovers WHERE expires_at <= %s",
                    (now,),
                )
                cur.execute(
                    "SELECT tile_id, actor, reason, acquired_at, expires_at "
                    "FROM loop.screen_takeovers WHERE expires_at > %s ORDER BY tile_id ASC",
                    (now,),
                )
                rows = cur.fetchall()
        return [_row_to_dict(r) for r in rows]

    def get(self, tile_id: str) -> dict[str, Any] | None:
        tid = validate_tile_id(tile_id)
        now = _utc_now()
        with self._lock, self._connect() as conn:
            self._ensure_schema(conn)
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT tile_id, actor, reason, acquired_at, expires_at "
                    "FROM loop.screen_takeovers WHERE tile_id = %s AND expires_at > %s",
                    (tid, now),
                )
                row = cur.fetchone()
        return _row_to_dict(row) if row else None

    def acquire(
        self,
        tile_id: str,
        actor: str,
        reason: str = "",
        ttl_seconds: int = DEFAULT_TTL_SECONDS,
    ) -> dict[str, Any]:
        tid, act, rsn, ttl = validate_takeover_args(tile_id, actor, reason, ttl_seconds)
        now = _utc_now()
        exp = now + timedelta(seconds=ttl)
        with self._lock, self._connect() as conn:
            self._ensure_schema(conn)
            with conn.cursor() as cur:
                cur.execute(
                    "DELETE FROM loop.screen_takeovers WHERE expires_at <= %s",
                    (now,),
                )
                cur.execute(
                    "INSERT INTO loop.screen_takeovers (tile_id, actor, reason, acquired_at, expires_at) "
                    "VALUES (%s, %s, %s, %s, %s) "
                    "ON CONFLICT (tile_id) DO UPDATE SET "
                    "actor = EXCLUDED.actor, reason = EXCLUDED.reason, "
                    "acquired_at = EXCLUDED.acquired_at, expires_at = EXCLUDED.expires_at",
                    (tid, act, rsn, now, exp),
                )
        return {
            "tile_id": tid,
            "actor": act,
            "reason": rsn,
            "acquired_at": _format_utc(now),
            "expires_at": _format_utc(exp),
        }

    def release(self, tile_id: str) -> dict[str, Any] | None:
        tid = validate_tile_id(tile_id)
        with self._lock, self._connect() as conn:
            self._ensure_schema(conn)
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT tile_id, actor, reason, acquired_at, expires_at "
                    "FROM loop.screen_takeovers WHERE tile_id = %s",
                    (tid,),
                )
                row = cur.fetchone()
                cur.execute("DELETE FROM loop.screen_takeovers WHERE tile_id = %s", (tid,))
        return _row_to_dict(row) if row else None
