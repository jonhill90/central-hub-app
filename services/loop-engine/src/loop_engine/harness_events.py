"""Secret-scrubbed live conversation telemetry store (W44-S1c).

Pure Python stdlib + SQLite (WAL mode). Receives sanitized lifecycle/tool/turn events from
local harness Stop hooks and transcript emitters (`scripts/harness-telemetry-emit.py`) for
`POST/GET /api/v1/workbench/harness/events`.

Every free-text field (`summary`, `message`, `tool_name`, and string values inside `metadata`)
is scrubbed through `agy_adapter.scrub_text()` before persistence so tokens, API keys, bearer
headers, and email addresses never land in SQLite.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .agy_adapter import scrub_text

ALLOWED_HARNESSES: tuple[str, ...] = (
    "antigravity",
    "hermes",
    "openclaw",
    "claude-code",
    "codex",
    "claude-acpx",
    "codex-acpx",
    "gemini-acpx",
    "rex",
    "t3",
    "grok",
    "unknown",
)
ALLOWED_EVENT_TYPES: tuple[str, ...] = (
    "turn_start",
    "turn_end",
    "tool_call",
    "tool_result",
    "stop",
    "error",
    "heartbeat",
    "note",
)

ALLOWED_ACK_ACTIONS: tuple[str, ...] = ("ack", "reply", "spawn_fresh")

MAX_SUMMARY_LEN = 500
MAX_MESSAGE_LEN = 2000
MAX_TOOL_LEN = 128
MAX_ID_LEN = 128
MAX_METADATA_KEYS = 24
MAX_METADATA_STR_LEN = 500
DEFAULT_LIMIT = 50
MAX_LIMIT = 200


class HarnessEventInvalid(ValueError):
    """Raised when a harness telemetry event payload fails validation."""


_TIMING_FIELDS: tuple[str, ...] = (
    "brief",
    "build",
    "review",
    "ci",
    "tokens_per_sec",
)
_CONTEXT_STR_FIELDS: tuple[str, ...] = ("host", "model")
MAX_CONTEXT_STR_LEN = 128

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS harness_events (
    event_id TEXT PRIMARY KEY,
    harness TEXT NOT NULL,
    session_id TEXT,
    event_type TEXT NOT NULL,
    tool_name TEXT,
    summary TEXT,
    message TEXT,
    metadata_json TEXT,
    actor TEXT,
    brief REAL,
    build REAL,
    review REAL,
    ci REAL,
    tokens_per_sec REAL,
    host TEXT,
    model TEXT,
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_harness_events_harness ON harness_events(harness);
CREATE INDEX IF NOT EXISTS idx_harness_events_session ON harness_events(session_id);
CREATE INDEX IF NOT EXISTS idx_harness_events_recorded ON harness_events(recorded_at DESC);

CREATE TABLE IF NOT EXISTS harness_thread_acks (
    thread_id TEXT PRIMARY KEY,
    action TEXT NOT NULL CHECK(action IN ('ack', 'reply', 'spawn_fresh')),
    note TEXT,
    actor TEXT,
    acked_at TEXT NOT NULL,
    last_event_id TEXT
);
"""

_MIGRATION_COLUMNS: tuple[tuple[str, str], ...] = (
    ("brief", "REAL"),
    ("build", "REAL"),
    ("review", "REAL"),
    ("ci", "REAL"),
    ("tokens_per_sec", "REAL"),
    ("host", "TEXT"),
    ("model", "TEXT"),
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _clean_optional_str(
    value: Any,
    field_name: str,
    *,
    max_len: int,
    scrub: bool = False,
) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise HarnessEventInvalid(f"{field_name} must be a string or null")
    cleaned = value.replace("\x00", "").strip()
    if not cleaned:
        return None
    if scrub:
        cleaned = scrub_text(cleaned)
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len]
    return cleaned


def _clean_optional_number(value: Any, field_name: str) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise HarnessEventInvalid(f"{field_name} must be a non-negative number or null")
    num = float(value)
    if num != num or num in (float("inf"), float("-inf")) or num < 0:
        raise HarnessEventInvalid(f"{field_name} must be a finite non-negative number")
    return num


def _scrub_metadata(raw: Any) -> dict[str, Any] | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise HarnessEventInvalid("metadata must be a JSON object or null")
    out: dict[str, Any] = {}
    for idx, (k, v) in enumerate(raw.items()):
        if idx >= MAX_METADATA_KEYS:
            break
        key = scrub_text(str(k).replace("\x00", "")).strip()[:64]
        if not key or "\x00" in key:
            continue
        if isinstance(v, str):
            out[key] = scrub_text(v.replace("\x00", ""))[:MAX_METADATA_STR_LEN]
        elif isinstance(v, (bool, int, float)) or v is None:
            out[key] = v
        elif isinstance(v, list):
            items: list[Any] = []
            for entry in v[:16]:
                if isinstance(entry, str):
                    items.append(scrub_text(entry.replace("\x00", ""))[:MAX_METADATA_STR_LEN])
                elif isinstance(entry, (bool, int, float)) or entry is None:
                    items.append(entry)
            out[key] = items
        else:
            out[key] = scrub_text(str(v).replace("\x00", ""))[:MAX_METADATA_STR_LEN]
    return out or None


def validate_harness_event(payload: Any) -> dict[str, Any]:
    """Validate and secret-scrub a harness telemetry event payload."""
    if not isinstance(payload, dict):
        raise HarnessEventInvalid("body must be a JSON object")

    raw_harness = payload.get("harness", "unknown")
    if not isinstance(raw_harness, str) or not raw_harness.strip():
        raise HarnessEventInvalid("harness must be a non-empty string")
    harness = raw_harness.strip().lower()
    if harness not in ALLOWED_HARNESSES:
        raise HarnessEventInvalid(
            f"harness must be one of {', '.join(ALLOWED_HARNESSES)}; got {harness!r}"
        )

    raw_type = payload.get("event_type", "note")
    if not isinstance(raw_type, str) or not raw_type.strip():
        raise HarnessEventInvalid("event_type must be a non-empty string")
    event_type = raw_type.strip().lower()
    if event_type not in ALLOWED_EVENT_TYPES:
        raise HarnessEventInvalid(
            f"event_type must be one of {', '.join(ALLOWED_EVENT_TYPES)}; got {event_type!r}"
        )

    event_id = _clean_optional_str(payload.get("event_id"), "event_id", max_len=MAX_ID_LEN) or f"he_{uuid.uuid4().hex[:14]}"
    session_id = _clean_optional_str(payload.get("session_id"), "session_id", max_len=MAX_ID_LEN, scrub=True)
    tool_name = _clean_optional_str(payload.get("tool_name"), "tool_name", max_len=MAX_TOOL_LEN, scrub=True)
    summary = _clean_optional_str(payload.get("summary"), "summary", max_len=MAX_SUMMARY_LEN, scrub=True)
    message = _clean_optional_str(payload.get("message"), "message", max_len=MAX_MESSAGE_LEN, scrub=True)
    metadata = _scrub_metadata(payload.get("metadata"))
    timings = {
        field: _clean_optional_number(payload.get(field), field)
        for field in _TIMING_FIELDS
    }
    host = _clean_optional_str(payload.get("host"), "host", max_len=MAX_CONTEXT_STR_LEN, scrub=True)
    model = _clean_optional_str(payload.get("model"), "model", max_len=MAX_CONTEXT_STR_LEN, scrub=True)

    occurred_raw = _clean_optional_str(payload.get("occurred_at"), "occurred_at", max_len=64)
    if occurred_raw is None:
        occurred_at = _utc_now()
    else:
        normalized = occurred_raw[:-1] + "+00:00" if occurred_raw.endswith("Z") else occurred_raw
        try:
            parsed = datetime.fromisoformat(normalized)
        except ValueError as exc:
            raise HarnessEventInvalid("occurred_at must be a valid ISO-8601 timestamp") from exc
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        else:
            parsed = parsed.astimezone(timezone.utc)
        occurred_at = parsed.isoformat().replace("+00:00", "Z")

    return {
        "event_id": event_id,
        "harness": harness,
        "session_id": session_id,
        "event_type": event_type,
        "tool_name": tool_name,
        "summary": summary,
        "message": message,
        "metadata": metadata,
        **timings,
        "host": host,
        "model": model,
        "occurred_at": occurred_at,
    }


class HarnessEventsStore:
    """Thread-safe SQLite (WAL) store for secret-scrubbed live harness events."""

    def __init__(self, db_path: str | Path) -> None:
        self._db_path = str(db_path)
        if self._db_path != ":memory:":
            Path(self._db_path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self._db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.executescript(_SCHEMA_SQL)
            existing_cols = {
                row["name"]
                for row in self._conn.execute("PRAGMA table_info(harness_events)").fetchall()
            }
            for col_name, col_type in _MIGRATION_COLUMNS:
                if col_name not in existing_cols:
                    self._conn.execute(
                        f"ALTER TABLE harness_events ADD COLUMN {col_name} {col_type}"
                    )
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        raw_meta = row["metadata_json"]
        metadata = json.loads(raw_meta) if raw_meta else None
        keys = set(row.keys())
        return {
            "id": int(row["rowid"]) if "rowid" in keys else None,
            "event_id": row["event_id"],
            "harness": row["harness"],
            "session_id": row["session_id"],
            "event_type": row["event_type"],
            "tool_name": row["tool_name"],
            "summary": row["summary"],
            "message": row["message"],
            "metadata": metadata,
            "actor": row["actor"],
            "brief": row["brief"] if "brief" in keys else None,
            "build": row["build"] if "build" in keys else None,
            "review": row["review"] if "review" in keys else None,
            "ci": row["ci"] if "ci" in keys else None,
            "tokens_per_sec": row["tokens_per_sec"] if "tokens_per_sec" in keys else None,
            "host": row["host"] if "host" in keys else None,
            "model": row["model"] if "model" in keys else None,
            "occurred_at": row["occurred_at"],
            "recorded_at": row["recorded_at"],
        }

    def record_event(self, payload: Any, *, actor: str | None = None) -> dict[str, Any]:
        """Validate, scrub secrets, and store one harness telemetry event."""
        event = validate_harness_event(payload)
        recorded_at = _utc_now()
        metadata_json = json.dumps(event["metadata"]) if event["metadata"] is not None else None
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO harness_events (
                    event_id, harness, session_id, event_type, tool_name,
                    summary, message, metadata_json, actor,
                    brief, build, review, ci, tokens_per_sec, host, model,
                    occurred_at, recorded_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(event_id) DO UPDATE SET
                    harness = excluded.harness,
                    session_id = excluded.session_id,
                    event_type = excluded.event_type,
                    tool_name = excluded.tool_name,
                    summary = excluded.summary,
                    message = excluded.message,
                    metadata_json = excluded.metadata_json,
                    actor = excluded.actor,
                    brief = excluded.brief,
                    build = excluded.build,
                    review = excluded.review,
                    ci = excluded.ci,
                    tokens_per_sec = excluded.tokens_per_sec,
                    host = excluded.host,
                    model = excluded.model,
                    occurred_at = excluded.occurred_at,
                    recorded_at = excluded.recorded_at
                """,
                (
                    event["event_id"],
                    event["harness"],
                    event["session_id"],
                    event["event_type"],
                    event["tool_name"],
                    event["summary"],
                    event["message"],
                    metadata_json,
                    actor,
                    event["brief"],
                    event["build"],
                    event["review"],
                    event["ci"],
                    event["tokens_per_sec"],
                    event["host"],
                    event["model"],
                    event["occurred_at"],
                    recorded_at,
                ),
            )
            row = self._conn.execute(
                "SELECT rowid FROM harness_events WHERE event_id = ?",
                (event["event_id"],),
            ).fetchone()
            self._conn.commit()
        cursor_id = int(row["rowid"]) if row else None
        return {**event, "id": cursor_id, "actor": actor, "recorded_at": recorded_at}

    def list_events(
        self,
        *,
        harness: str | None = None,
        session_id: str | None = None,
        after_id: int | None = None,
        limit: int = DEFAULT_LIMIT,
    ) -> dict[str, Any]:
        """Return scrubbed harness telemetry events.

        When ``after_id`` is provided, returns events with monotonic ``id > after_id``
        ordered ascending so callers can paginate without missing events.
        Otherwise returns newest-first events (preserving legacy callers).
        """
        bounded_limit = max(1, min(int(limit), MAX_LIMIT))
        clauses: list[str] = []
        args: list[Any] = []
        if harness is not None and harness.strip():
            clauses.append("harness = ?")
            args.append(harness.strip().lower())
        if session_id is not None and session_id.strip():
            clauses.append("session_id = ?")
            args.append(session_id.strip())
        if after_id is not None:
            if isinstance(after_id, bool) or int(after_id) < 0:
                raise HarnessEventInvalid("after_id must be a non-negative integer")
            clauses.append("rowid > ?")
            args.append(int(after_id))
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        order = "ORDER BY rowid ASC" if after_id is not None else "ORDER BY recorded_at DESC, rowid DESC"
        args.append(bounded_limit)
        with self._lock:
            rows = self._conn.execute(
                f"SELECT rowid, * FROM harness_events {where} {order} LIMIT ?",
                args,
            ).fetchall()
        events = [self._row_to_dict(r) for r in rows]
        if events:
            next_after_id: int | None = (
                events[-1]["id"]
                if after_id is not None
                else max(ev["id"] for ev in events if ev["id"] is not None)
            )
        else:
            next_after_id = int(after_id) if after_id is not None else None
        return {
            "events": events,
            "count": len(events),
            "next_after_id": next_after_id,
            "filters": {
                "harness": harness.strip().lower() if harness and harness.strip() else None,
                "session_id": session_id.strip() if session_id and session_id.strip() else None,
                "after_id": int(after_id) if after_id is not None else None,
                "limit": bounded_limit,
            },
        }

    def _ack_row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "thread_id": row["thread_id"],
            "action": row["action"],
            "note": row["note"],
            "actor": row["actor"],
            "acked_at": row["acked_at"],
            "last_event_id": row["last_event_id"],
        }

    def ack_thread(
        self,
        thread_id: str,
        *,
        action: str = "ack",
        note: str | None = None,
        actor: str | None = None,
    ) -> dict[str, Any]:
        """Durably acknowledge, reply to, or spawn a fresh thread from a harness session."""
        cleaned_thread_id = _clean_optional_str(
            thread_id, "thread_id", max_len=MAX_ID_LEN, scrub=True
        )
        if not cleaned_thread_id:
            raise HarnessEventInvalid("thread_id must be a non-empty string")

        if not isinstance(action, str) or not action.strip():
            raise HarnessEventInvalid("action must be a non-empty string")
        cleaned_action = action.strip().lower()
        if cleaned_action not in ALLOWED_ACK_ACTIONS:
            raise HarnessEventInvalid(
                f"action must be one of {', '.join(ALLOWED_ACK_ACTIONS)}; got {cleaned_action!r}"
            )

        cleaned_note = _clean_optional_str(
            note, "note", max_len=MAX_MESSAGE_LEN, scrub=True
        )
        acked_at = _utc_now()

        with self._lock:
            latest_row = self._conn.execute(
                """
                SELECT event_id, harness FROM harness_events
                WHERE session_id = ? OR event_id = ?
                ORDER BY recorded_at DESC, rowid DESC
                LIMIT 1
                """,
                (cleaned_thread_id, cleaned_thread_id),
            ).fetchone()
            last_event_id = latest_row["event_id"] if latest_row else None
            harness = latest_row["harness"] if latest_row else "unknown"

            self._conn.execute(
                """
                INSERT INTO harness_thread_acks (
                    thread_id, action, note, actor, acked_at, last_event_id
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(thread_id) DO UPDATE SET
                    action = excluded.action,
                    note = excluded.note,
                    actor = excluded.actor,
                    acked_at = excluded.acked_at,
                    last_event_id = excluded.last_event_id
                """,
                (
                    cleaned_thread_id,
                    cleaned_action,
                    cleaned_note,
                    actor,
                    acked_at,
                    last_event_id,
                ),
            )
            self._conn.commit()

        appended_event: dict[str, Any] | None = None
        if cleaned_action in ("reply", "spawn_fresh"):
            summary_text = (
                f"{cleaned_action}: {cleaned_note}" if cleaned_note else cleaned_action
            )
            appended_event = self.record_event(
                {
                    "harness": harness,
                    "session_id": cleaned_thread_id,
                    "event_type": "note",
                    "summary": summary_text[:MAX_SUMMARY_LEN],
                    "message": cleaned_note,
                    "metadata": {"ack_action": cleaned_action},
                    "occurred_at": acked_at,
                },
                actor=actor,
            )

        return {
            "thread_id": cleaned_thread_id,
            "action": cleaned_action,
            "note": cleaned_note,
            "actor": actor,
            "acked_at": acked_at,
            "last_event_id": last_event_id,
            "event": appended_event,
        }

    def list_threads(
        self,
        limit: int = DEFAULT_LIMIT,
        *,
        needs_ack_only: bool = False,
    ) -> dict[str, Any]:
        """Group harness events into ordered threads with durable ack state."""
        bounded_limit = max(1, min(int(limit), MAX_LIMIT))
        fetch_limit = min(max(bounded_limit * 20, 200), 2000)

        with self._lock:
            event_rows = list(
                reversed(
                    self._conn.execute(
                        "SELECT rowid, * FROM harness_events ORDER BY recorded_at DESC, rowid DESC LIMIT ?",
                        (fetch_limit,),
                    ).fetchall()
                )
            )
            ack_rows = self._conn.execute(
                "SELECT * FROM harness_thread_acks"
            ).fetchall()

        acks_by_thread: dict[str, dict[str, Any]] = {
            row["thread_id"]: self._ack_row_to_dict(row) for row in ack_rows
        }

        grouped: dict[str, list[dict[str, Any]]] = {}
        for row in event_rows:
            ev = self._row_to_dict(row)
            tid = ev["session_id"] or ev["event_id"]
            grouped.setdefault(tid, []).append(ev)

        threads: list[dict[str, Any]] = []
        needs_ack_count = 0
        for tid, ev_list in grouped.items():
            last_event = ev_list[-1]
            ack = acks_by_thread.get(tid)

            # Ignore self-generated reply/spawn_fresh note events when deciding
            # whether new external activity arrived since the last ack.
            external_events = [
                ev
                for ev in ev_list
                if not (
                    isinstance(ev.get("metadata"), dict)
                    and ev["metadata"].get("ack_action") in ("reply", "spawn_fresh")
                )
            ]
            last_external = external_events[-1] if external_events else None

            if ack is None:
                needs_ack = True
            elif not external_events:
                needs_ack = False
            else:
                has_newer_arrival = any(
                    ev["event_id"] != ack["last_event_id"]
                    and ev["recorded_at"] > ack["acked_at"]
                    for ev in external_events
                )
                needs_ack = has_newer_arrival

            if needs_ack:
                needs_ack_count += 1

            summary = (
                last_event["summary"]
                or last_event["message"]
                or last_event["tool_name"]
                or last_event["event_type"]
            )
            threads.append(
                {
                    "thread_id": tid,
                    "harness": last_event["harness"],
                    "event_count": len(ev_list),
                    "last_event_at": last_event["occurred_at"],
                    "last_event_type": last_event["event_type"],
                    "last_summary": summary,
                    "needs_ack": needs_ack,
                    "ack": ack,
                    "events": ev_list,
                }
            )

        threads.sort(key=lambda t: t["last_event_at"], reverse=True)
        if needs_ack_only:
            threads = [t for t in threads if t["needs_ack"]]
        threads = threads[:bounded_limit]

        return {
            "threads": threads,
            "count": len(threads),
            "needs_ack_count": needs_ack_count,
        }
