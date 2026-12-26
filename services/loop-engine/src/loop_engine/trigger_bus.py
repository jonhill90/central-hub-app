"""Event-Driven Instant Trigger Bus (W27-S2).

Lightweight SQLite-backed event log (WAL mode) + in-process synchronous subscriber
registry for fast (<50ms) event dispatch without cron polling.
"""

from __future__ import annotations

import json
import re
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

CORE_EVENT_TYPES = (
    "worker.stopped",
    "gate.passed",
    "verifier.passed",
    "intake.created",
)

EVENT_TYPE_RE = re.compile(r"^[a-z][a-z0-9_.-]{1,63}$")
LIST_DEFAULT = 50
LIST_MAX = 200
PAYLOAD_MAX_BYTES = 16 * 1024

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS trigger_events (
    event_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    actor TEXT,
    dispatched_subscribers INTEGER NOT NULL DEFAULT 0,
    failed_subscribers INTEGER NOT NULL DEFAULT 0,
    dispatch_ms REAL NOT NULL DEFAULT 0.0,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trigger_events_created
    ON trigger_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trigger_events_type_created
    ON trigger_events(event_type, created_at DESC);
"""

Subscriber = Callable[[dict[str, Any]], Any]


class TriggerBusInvalid(ValueError):
    """Raised when an event emit or query payload fails validation."""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def validate_event_type(event_type: Any) -> str:
    if not isinstance(event_type, str) or not EVENT_TYPE_RE.fullmatch(event_type.strip()):
        raise TriggerBusInvalid("event_type must match [a-z][a-z0-9_.-]{1,63}")
    return event_type.strip()


def validate_emit_payload(body: Any) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise TriggerBusInvalid("body must be a JSON object")
    unknown = set(body) - {"event_type", "payload"}
    if unknown:
        raise TriggerBusInvalid("unknown fields are not allowed")
    event_type = validate_event_type(body.get("event_type"))
    payload = body.get("payload", {})
    if payload is None:
        payload = {}
    elif not isinstance(payload, dict):
        raise TriggerBusInvalid("payload must be a JSON object")
    try:
        encoded = json.dumps(payload, separators=(",", ":"), allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise TriggerBusInvalid(f"payload is not strictly JSON serializable: {exc}") from None
    if len(encoded.encode("utf-8")) > PAYLOAD_MAX_BYTES:
        raise TriggerBusInvalid(f"payload exceeds {PAYLOAD_MAX_BYTES} bytes")
    return {"event_type": event_type, "payload": payload, "payload_json": encoded}


class TriggerBus:
    """SQLite-backed event log with in-process synchronous subscriber dispatch."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = str(db_path)
        self._lock = threading.RLock()
        self._subscribers: dict[str, list[Subscriber]] = {}
        self._conn = sqlite3.connect(self.db_path, timeout=5.0, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.executescript(_SCHEMA_SQL)
        self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def subscribe(self, event_type: str, callback: Subscriber) -> None:
        """Register an in-process synchronous subscriber for ``event_type`` (or ``'*'``)."""
        if event_type != "*":
            event_type = validate_event_type(event_type)
        if not callable(callback):
            raise TriggerBusInvalid("subscriber callback must be callable")
        with self._lock:
            self._subscribers.setdefault(event_type, []).append(callback)

    def emit(
        self,
        event_type: str,
        payload: dict[str, Any] | None = None,
        *,
        actor: str | None = None,
    ) -> dict[str, Any]:
        """Persist event to SQLite first, then synchronously invoke registered subscribers."""
        clean = validate_emit_payload({"event_type": event_type, "payload": payload})
        ev_type = clean["event_type"]
        ev_payload = clean["payload"]
        ev_json = clean["payload_json"]
        event_id = f"tevt-{uuid.uuid4().hex[:16]}"
        created_at = _utc_now()

        start = time.perf_counter()

        # Persist BEFORE invoking subscribers so raising callbacks never lose the event.
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO trigger_events (
                    event_id, event_type, payload_json, actor,
                    dispatched_subscribers, failed_subscribers, dispatch_ms, created_at
                ) VALUES (?, ?, ?, ?, 0, 0, 0.0, ?)
                """,
                (event_id, ev_type, ev_json, actor, created_at),
            )

        with self._lock:
            callbacks = list(self._subscribers.get(ev_type, ())) + list(self._subscribers.get("*", ()))

        record = {
            "event_id": event_id,
            "event_type": ev_type,
            "payload": ev_payload,
            "actor": actor,
            "created_at": created_at,
        }

        dispatched = 0
        failed = 0
        for cb in callbacks:
            try:
                cb(record)
                dispatched += 1
            except Exception:  # noqa: BLE001 - isolate subscriber errors so event & siblings succeed
                failed += 1

        dispatch_ms = round((time.perf_counter() - start) * 1000.0, 3)

        with self._lock, self._conn:
            self._conn.execute(
                """
                UPDATE trigger_events
                SET dispatched_subscribers = ?, failed_subscribers = ?, dispatch_ms = ?
                WHERE event_id = ?
                """,
                (dispatched, failed, dispatch_ms, event_id),
            )

        return {
            "event_id": event_id,
            "event_type": ev_type,
            "dispatched_subscribers": dispatched,
            "failed_subscribers": failed,
            "dispatch_ms": dispatch_ms,
            "created_at": created_at,
        }

    def list_recent(self, *, event_type: str | None = None, limit: int = LIST_DEFAULT) -> dict[str, Any]:
        """Return recent persisted events, newest first, filterable by ``event_type`` and ``limit``."""
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LIST_MAX:
            raise TriggerBusInvalid(f"limit must be an integer from 1 to {LIST_MAX}")
        clauses: list[str] = []
        params: list[Any] = []
        if event_type is not None:
            event_type = validate_event_type(event_type)
            clauses.append("event_type = ?")
            params.append(event_type)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(limit)

        with self._lock:
            rows = self._conn.execute(
                f"""
                SELECT event_id, event_type, payload_json, actor,
                       dispatched_subscribers, failed_subscribers, dispatch_ms, created_at
                FROM trigger_events
                {where}
                ORDER BY created_at DESC, rowid DESC
                LIMIT ?
                """,
                params,
            ).fetchall()

        events = [
            {
                "event_id": row["event_id"],
                "event_type": row["event_type"],
                "payload": json.loads(row["payload_json"]),
                "actor": row["actor"],
                "dispatched_subscribers": row["dispatched_subscribers"],
                "failed_subscribers": row["failed_subscribers"],
                "dispatch_ms": row["dispatch_ms"],
                "created_at": row["created_at"],
            }
            for row in rows
        ]
        return {
            "events": events,
            "count": len(events),
            "limit": limit,
            "filters": {"event_type": event_type},
        }
