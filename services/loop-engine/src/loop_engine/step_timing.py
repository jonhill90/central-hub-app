"""End-to-end step timing telemetry and automatic bottleneck detection (W28-S2).

Pure Python stdlib + SQLite (WAL mode). Records execution spans across run/wave/slice steps
and summarizes wall-clock shares per category with strict honesty invariants:

- Allowed categories: ``intake``, ``build``, ``ci``, ``review``, ``deploy``, ``wait``.
- If ``started_at`` or ``ended_at`` is missing (open/in-progress or unmeasured span) and no
  explicit ``duration_ms`` is supplied, ``duration_ms`` MUST remain ``None`` (never coerced to ``0``).
- ``bottleneck: true`` is flagged only when a category's share of measured completed wall-clock
  time is ``>= 40.0%``. Open and unmeasured spans are counted separately and never corrupt
  category percentages.
"""

from __future__ import annotations

import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ALLOWED_CATEGORIES: tuple[str, ...] = ("intake", "build", "ci", "review", "deploy", "wait")
ALLOWED_STATUSES: tuple[str, ...] = ("in_progress", "completed", "failed", "cancelled", "unmeasured")
BOTTLENECK_THRESHOLD_PCT = 40.0
MAX_DURATION_MS = 31_536_000_000  # 365 days


class StepTimingInvalid(ValueError):
    """Raised when a step timing span payload fails validation."""


_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS step_timing_spans (
    span_id TEXT PRIMARY KEY,
    run_id TEXT,
    wave_id TEXT,
    slice_id TEXT,
    step_name TEXT NOT NULL,
    category TEXT NOT NULL,
    started_at TEXT,
    ended_at TEXT,
    duration_ms INTEGER,
    status TEXT NOT NULL,
    actor TEXT,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_step_timing_run ON step_timing_spans(run_id);
CREATE INDEX IF NOT EXISTS idx_step_timing_wave ON step_timing_spans(wave_id);
CREATE INDEX IF NOT EXISTS idx_step_timing_slice ON step_timing_spans(slice_id);
CREATE INDEX IF NOT EXISTS idx_step_timing_category ON step_timing_spans(category);
"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _optional_str(value: Any, field_name: str, *, max_len: int = 128) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise StepTimingInvalid(f"{field_name} must be a non-empty string or null")
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > max_len or "\x00" in cleaned:
        raise StepTimingInvalid(f"{field_name} must be 1 to {max_len} characters with no NUL byte")
    return cleaned


def _require_str(value: Any, field_name: str, *, max_len: int = 200) -> str:
    cleaned = _optional_str(value, field_name, max_len=max_len)
    if cleaned is None:
        raise StepTimingInvalid(f"{field_name} must be a non-empty string")
    return cleaned


def _parse_iso8601(value: Any, field_name: str) -> tuple[str, datetime] | None:
    raw = _optional_str(value, field_name, max_len=64)
    if raw is None:
        return None
    normalized = raw[:-1] + "+00:00" if raw.endswith("Z") else raw
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise StepTimingInvalid(f"{field_name} must be a valid ISO-8601 timestamp") from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    else:
        parsed = parsed.astimezone(timezone.utc)
    return parsed.isoformat().replace("+00:00", "Z"), parsed


def validate_span_payload(payload: Any) -> dict[str, Any]:
    """Validate and normalize an incoming ``POST /api/v1/timings/span`` payload."""
    if not isinstance(payload, dict):
        raise StepTimingInvalid("body must be a JSON object")

    span_id = _optional_str(payload.get("span_id"), "span_id", max_len=128) or f"sp_{uuid.uuid4().hex[:12]}"
    run_id = _optional_str(payload.get("run_id"), "run_id", max_len=128)
    wave_id = _optional_str(payload.get("wave_id"), "wave_id", max_len=128)
    slice_id = _optional_str(payload.get("slice_id"), "slice_id", max_len=128)
    step_name = _require_str(payload.get("step_name"), "step_name", max_len=200)

    raw_category = _require_str(payload.get("category"), "category", max_len=32).lower()
    if raw_category not in ALLOWED_CATEGORIES:
        raise StepTimingInvalid(
            f"category must be one of {', '.join(ALLOWED_CATEGORIES)}; got {raw_category!r}"
        )

    started = _parse_iso8601(payload.get("started_at"), "started_at")
    ended = _parse_iso8601(payload.get("ended_at"), "ended_at")
    started_at = started[0] if started is not None else None
    ended_at = ended[0] if ended is not None else None

    if started is not None and ended is not None and ended[1] < started[1]:
        raise StepTimingInvalid("ended_at must not be earlier than started_at")

    raw_duration = payload.get("duration_ms")
    duration_ms: int | None
    if raw_duration is None:
        if started is not None and ended is not None:
            duration_ms = max(0, int((ended[1] - started[1]).total_seconds() * 1000))
        else:
            duration_ms = None
    else:
        if isinstance(raw_duration, bool) or not isinstance(raw_duration, int):
            raise StepTimingInvalid("duration_ms must be a non-negative integer or null")
        if raw_duration < 0 or raw_duration > MAX_DURATION_MS:
            raise StepTimingInvalid(f"duration_ms must be between 0 and {MAX_DURATION_MS}")
        duration_ms = raw_duration

    raw_status = _optional_str(payload.get("status"), "status", max_len=32)
    if raw_status is not None:
        status = raw_status.lower()
        if status not in ALLOWED_STATUSES:
            raise StepTimingInvalid(
                f"status must be one of {', '.join(ALLOWED_STATUSES)}; got {status!r}"
            )
    else:
        if started_at is not None and ended_at is None and duration_ms is None:
            status = "in_progress"
        elif duration_ms is None:
            status = "unmeasured"
        else:
            status = "completed"

    return {
        "span_id": span_id,
        "run_id": run_id,
        "wave_id": wave_id,
        "slice_id": slice_id,
        "step_name": step_name,
        "category": raw_category,
        "started_at": started_at,
        "ended_at": ended_at,
        "duration_ms": duration_ms,
        "status": status,
    }


class StepTimingStore:
    """Thread-safe SQLite (WAL) store for step timing spans and bottleneck summaries."""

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
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def upsert_span(self, payload: Any, *, actor: str | None = None) -> dict[str, Any]:
        """Validate and upsert a step timing span."""
        span = validate_span_payload(payload)
        updated_at = _utc_now()
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO step_timing_spans (
                    span_id, run_id, wave_id, slice_id, step_name, category,
                    started_at, ended_at, duration_ms, status, actor, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(span_id) DO UPDATE SET
                    run_id = excluded.run_id,
                    wave_id = excluded.wave_id,
                    slice_id = excluded.slice_id,
                    step_name = excluded.step_name,
                    category = excluded.category,
                    started_at = excluded.started_at,
                    ended_at = excluded.ended_at,
                    duration_ms = excluded.duration_ms,
                    status = excluded.status,
                    actor = excluded.actor,
                    updated_at = excluded.updated_at
                """,
                (
                    span["span_id"],
                    span["run_id"],
                    span["wave_id"],
                    span["slice_id"],
                    span["step_name"],
                    span["category"],
                    span["started_at"],
                    span["ended_at"],
                    span["duration_ms"],
                    span["status"],
                    actor,
                    updated_at,
                ),
            )
            self._conn.commit()
        return span

    def get_summary(
        self,
        *,
        run_id: str | None = None,
        wave_id: str | None = None,
        slice_id: str | None = None,
    ) -> dict[str, Any]:
        """Compute per-category wall-clock shares and flag bottlenecks (>= 40%)."""
        clauses: list[str] = []
        args: list[str] = []
        if run_id is not None:
            clauses.append("run_id = ?")
            args.append(run_id)
        if wave_id is not None:
            clauses.append("wave_id = ?")
            args.append(wave_id)
        if slice_id is not None:
            clauses.append("slice_id = ?")
            args.append(slice_id)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        with self._lock:
            rows = self._conn.execute(
                f"SELECT category, duration_ms, status, ended_at FROM step_timing_spans {where}",
                args,
            ).fetchall()

        cat_ms: dict[str, int] = {cat: 0 for cat in ALLOWED_CATEGORIES}
        cat_count: dict[str, int] = {cat: 0 for cat in ALLOWED_CATEGORIES}
        cat_open: dict[str, int] = {cat: 0 for cat in ALLOWED_CATEGORIES}
        measured_spans = 0
        open_spans = 0
        unmeasured_spans = 0
        total_measured_ms = 0

        for row in rows:
            cat = row["category"]
            dur = row["duration_ms"]
            status = row["status"]
            if dur is None or status in ("in_progress", "unmeasured"):
                if status == "in_progress":
                    open_spans += 1
                else:
                    unmeasured_spans += 1
                cat_open[cat] = cat_open.get(cat, 0) + 1
                continue
            measured_spans += 1
            total_measured_ms += int(dur)
            cat_ms[cat] = cat_ms.get(cat, 0) + int(dur)
            cat_count[cat] = cat_count.get(cat, 0) + 1

        by_category: dict[str, dict[str, Any]] = {}
        bottlenecks: list[str] = []
        for cat in ALLOWED_CATEGORIES:
            count = cat_count[cat]
            if count == 0:
                ms: int | None = None
                share_pct: float | None = None
                is_bottleneck = False
            else:
                ms = cat_ms[cat]
                raw_share = (ms / total_measured_ms) * 100.0 if total_measured_ms > 0 else None
                share_pct = round(raw_share, 2) if raw_share is not None else None
                is_bottleneck = bool(raw_share is not None and raw_share >= BOTTLENECK_THRESHOLD_PCT)
            if is_bottleneck:
                bottlenecks.append(cat)
            by_category[cat] = {
                "duration_ms": ms,
                "span_count": count,
                "open_span_count": cat_open[cat],
                "share_pct": share_pct,
                "bottleneck": is_bottleneck,
            }

        bottlenecks.sort(key=lambda c: by_category[c]["share_pct"] or 0.0, reverse=True)

        return {
            "filters": {
                "run_id": run_id,
                "wave_id": wave_id,
                "slice_id": slice_id,
            },
            "total_measured_ms": total_measured_ms,
            "measured_spans": measured_spans,
            "open_spans": open_spans,
            "unmeasured_spans": unmeasured_spans,
            "bottleneck_threshold_pct": BOTTLENECK_THRESHOLD_PCT,
            "bottlenecks": bottlenecks,
            "by_category": by_category,
        }
