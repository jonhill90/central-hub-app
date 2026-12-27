"""Passive real-PR Return on Token Investment (ROTI) telemetry store (W36-S1).

Pure Python stdlib + SQLite (WAL mode). Records passive per-PR ROTI metrics from real
merged PRs and aggregates by ``(harness, model, effort)`` with strict honesty invariants:

- Missing telemetry fields (``wall_seconds``, ``input_tokens``, ``output_tokens``,
  ``pass_at_1``, ``human_intervention_min``, ``accepted_human_min_saved``, ``roti_score``)
  MUST remain ``None`` (JSON ``null``) and are never coerced to ``0``.
- ``roti_score = accepted_human_min_saved / max(1, (input_tokens + output_tokens) / 1000)``
  and is ``None`` whenever ``accepted_human_min_saved``, ``input_tokens``, or
  ``output_tokens`` is ``None``.
"""

from __future__ import annotations

import json
import math
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MAX_TOKENS = 1_000_000_000_000
MAX_WALL_SECONDS = 31_536_000.0
MAX_MINUTES = 1_000_000.0
MAX_SKILLS = 32
MAX_SKILL_LEN = 128


class PrRotiInvalid(ValueError):
    """Raised when a passive PR ROTI payload fails validation."""


_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS pr_roti_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    record_id TEXT NOT NULL UNIQUE,
    pr_id TEXT NOT NULL UNIQUE,
    repo TEXT,
    pr_number INTEGER,
    wall_seconds REAL,
    input_tokens INTEGER,
    output_tokens INTEGER,
    pass_at_1 INTEGER,
    human_intervention_min REAL,
    accepted_human_min_saved REAL,
    harness TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    memory TEXT,
    skills_json TEXT,
    roti_score REAL,
    actor TEXT,
    recorded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pr_roti_combo
    ON pr_roti_records(harness, model, effort);
CREATE INDEX IF NOT EXISTS idx_pr_roti_recorded_at
    ON pr_roti_records(recorded_at DESC);
"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _optional_str(value: Any, field_name: str, *, max_len: int = 200) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise PrRotiInvalid(f"{field_name} must be a non-empty string or null")
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > max_len or "\x00" in cleaned:
        raise PrRotiInvalid(f"{field_name} must be 1 to {max_len} characters with no NUL byte")
    return cleaned


def _require_str(value: Any, field_name: str, *, max_len: int = 200) -> str:
    cleaned = _optional_str(value, field_name, max_len=max_len)
    if cleaned is None:
        raise PrRotiInvalid(f"{field_name} must be a non-empty string")
    return cleaned


def _optional_non_neg_float(value: Any, field_name: str, *, max_val: float) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise PrRotiInvalid(f"{field_name} must be a non-negative number or null")
    try:
        parsed = float(value)
    except OverflowError as exc:
        raise PrRotiInvalid(f"{field_name} overflows finite float") from exc
    if not math.isfinite(parsed) or parsed < 0.0 or parsed > max_val:
        raise PrRotiInvalid(f"{field_name} must be a finite number between 0 and {int(max_val)}, or null")
    return parsed


def _optional_non_neg_int(value: Any, field_name: str, *, max_val: int) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > max_val:
        raise PrRotiInvalid(f"{field_name} must be an integer between 0 and {max_val}, or null")
    return value


def _optional_bool(value: Any, field_name: str) -> bool | None:
    if value is None:
        return None
    if not isinstance(value, bool):
        raise PrRotiInvalid(f"{field_name} must be a boolean or null")
    return value


def _optional_skills(value: Any) -> list[str] | None:
    if value is None:
        return None
    if isinstance(value, str):
        if "\x00" in value:
            raise PrRotiInvalid("skills entries must not contain NUL bytes")
        cleaned = value.strip()
        if not cleaned:
            return None
        raw_items = [s.strip() for s in cleaned.split(",") if s.strip()]
    elif isinstance(value, list):
        raw_items = []
        for entry in value:
            if not isinstance(entry, str) or "\x00" in entry:
                raise PrRotiInvalid("skills entries must be strings without NUL bytes")
            stripped = entry.strip()
            if stripped:
                raw_items.append(stripped)
    else:
        raise PrRotiInvalid("skills must be a list of strings, a comma-separated string, or null")

    if len(raw_items) > MAX_SKILLS:
        raise PrRotiInvalid(f"skills must contain at most {MAX_SKILLS} entries")
    for item in raw_items:
        if len(item) > MAX_SKILL_LEN:
            raise PrRotiInvalid(f"each skill entry must be at most {MAX_SKILL_LEN} characters")
    return raw_items or None


def compute_roti_score(
    accepted_human_min_saved: float | None,
    input_tokens: int | None,
    output_tokens: int | None,
) -> float | None:
    """Compute ``accepted_human_min_saved / max(1, total_tokens / 1000)`` or ``None`` if incomplete."""
    if accepted_human_min_saved is None or input_tokens is None or output_tokens is None:
        return None
    total_tokens = input_tokens + output_tokens
    denom = max(1.0, total_tokens / 1000.0)
    return round(accepted_human_min_saved / denom, 4)


def validate_roti_payload(payload: Any) -> dict[str, Any]:
    """Validate and normalize an incoming ``POST /api/v1/telemetry/roti`` payload."""
    if not isinstance(payload, dict):
        raise PrRotiInvalid("body must be a JSON object")

    repo = _optional_str(payload.get("repo"), "repo", max_len=200)
    pr_number = _optional_non_neg_int(payload.get("pr_number"), "pr_number", max_val=100_000_000)
    raw_pr_id = _optional_str(payload.get("pr_id"), "pr_id", max_len=200)
    if raw_pr_id is not None:
        pr_id = raw_pr_id
    elif repo is not None and pr_number is not None:
        pr_id = f"{repo}#{pr_number}"
    else:
        raise PrRotiInvalid("pr_id (or both repo and pr_number) is required")

    harness = _require_str(payload.get("harness"), "harness", max_len=128)
    model = _require_str(payload.get("model"), "model", max_len=128)
    effort = _require_str(payload.get("effort"), "effort", max_len=64)
    memory = _optional_str(payload.get("memory"), "memory", max_len=128)
    skills = _optional_skills(payload.get("skills"))

    wall_seconds = _optional_non_neg_float(payload.get("wall_seconds"), "wall_seconds", max_val=MAX_WALL_SECONDS)
    input_tokens = _optional_non_neg_int(payload.get("input_tokens"), "input_tokens", max_val=MAX_TOKENS)
    output_tokens = _optional_non_neg_int(payload.get("output_tokens"), "output_tokens", max_val=MAX_TOKENS)
    pass_at_1 = _optional_bool(payload.get("pass_at_1"), "pass_at_1")
    human_intervention_min = _optional_non_neg_float(
        payload.get("human_intervention_min"), "human_intervention_min", max_val=MAX_MINUTES
    )
    accepted_human_min_saved = _optional_non_neg_float(
        payload.get("accepted_human_min_saved"), "accepted_human_min_saved", max_val=MAX_MINUTES
    )

    roti_score = compute_roti_score(accepted_human_min_saved, input_tokens, output_tokens)

    return {
        "pr_id": pr_id,
        "repo": repo,
        "pr_number": pr_number,
        "wall_seconds": wall_seconds,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "pass_at_1": pass_at_1,
        "human_intervention_min": human_intervention_min,
        "accepted_human_min_saved": accepted_human_min_saved,
        "harness": harness,
        "model": model,
        "effort": effort,
        "memory": memory,
        "skills": skills,
        "roti_score": roti_score,
    }


def _has_missing_telemetry(row: dict[str, Any]) -> bool:
    return any(
        row[k] is None
        for k in (
            "wall_seconds",
            "input_tokens",
            "output_tokens",
            "pass_at_1",
            "human_intervention_min",
            "accepted_human_min_saved",
            "roti_score",
        )
    )


class PrRotiStore:
    """Thread-safe SQLite (WAL) store for passive real-PR ROTI telemetry."""

    def __init__(self, db_path: str | Path) -> None:
        self._db_path = str(db_path)
        if self._db_path != ":memory:":
            Path(self._db_path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self._db_path, check_same_thread=False, timeout=5.0)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.executescript(_SCHEMA_SQL)
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        skills_raw = row["skills_json"]
        skills = json.loads(skills_raw) if skills_raw else None
        pass_val = row["pass_at_1"]
        return {
            "record_id": row["record_id"],
            "pr_id": row["pr_id"],
            "repo": row["repo"],
            "pr_number": row["pr_number"],
            "wall_seconds": row["wall_seconds"],
            "input_tokens": row["input_tokens"],
            "output_tokens": row["output_tokens"],
            "pass_at_1": None if pass_val is None else bool(pass_val),
            "human_intervention_min": row["human_intervention_min"],
            "accepted_human_min_saved": row["accepted_human_min_saved"],
            "harness": row["harness"],
            "model": row["model"],
            "effort": row["effort"],
            "memory": row["memory"],
            "skills": skills,
            "roti_score": row["roti_score"],
            "actor": row["actor"],
            "recorded_at": row["recorded_at"],
        }

    def record(self, payload: Any, *, actor: str | None = None) -> dict[str, Any]:
        """Validate and atomically upsert a passive PR ROTI record."""
        clean = validate_roti_payload(payload)
        record_id = f"roti-{uuid.uuid4().hex[:16]}"
        recorded_at = _utc_now()
        skills_json = json.dumps(clean["skills"]) if clean["skills"] is not None else None
        pass_int = None if clean["pass_at_1"] is None else int(clean["pass_at_1"])

        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                self._conn.execute(
                    """
                    INSERT INTO pr_roti_records (
                        record_id, pr_id, repo, pr_number,
                        wall_seconds, input_tokens, output_tokens, pass_at_1,
                        human_intervention_min, accepted_human_min_saved,
                        harness, model, effort, memory, skills_json, roti_score,
                        actor, recorded_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(pr_id) DO UPDATE SET
                        repo = COALESCE(excluded.repo, pr_roti_records.repo),
                        pr_number = COALESCE(excluded.pr_number, pr_roti_records.pr_number),
                        wall_seconds = COALESCE(excluded.wall_seconds, pr_roti_records.wall_seconds),
                        input_tokens = COALESCE(excluded.input_tokens, pr_roti_records.input_tokens),
                        output_tokens = COALESCE(excluded.output_tokens, pr_roti_records.output_tokens),
                        pass_at_1 = COALESCE(excluded.pass_at_1, pr_roti_records.pass_at_1),
                        human_intervention_min = COALESCE(excluded.human_intervention_min, pr_roti_records.human_intervention_min),
                        accepted_human_min_saved = COALESCE(excluded.accepted_human_min_saved, pr_roti_records.accepted_human_min_saved),
                        harness = excluded.harness,
                        model = excluded.model,
                        effort = excluded.effort,
                        memory = COALESCE(excluded.memory, pr_roti_records.memory),
                        skills_json = COALESCE(excluded.skills_json, pr_roti_records.skills_json),
                        roti_score = COALESCE(excluded.roti_score, pr_roti_records.roti_score),
                        actor = COALESCE(excluded.actor, pr_roti_records.actor),
                        recorded_at = excluded.recorded_at
                    """,
                    (
                        record_id,
                        clean["pr_id"],
                        clean["repo"],
                        clean["pr_number"],
                        clean["wall_seconds"],
                        clean["input_tokens"],
                        clean["output_tokens"],
                        pass_int,
                        clean["human_intervention_min"],
                        clean["accepted_human_min_saved"],
                        clean["harness"],
                        clean["model"],
                        clean["effort"],
                        clean["memory"],
                        skills_json,
                        clean["roti_score"],
                        actor,
                        recorded_at,
                    ),
                )
                row = self._conn.execute(
                    "SELECT * FROM pr_roti_records WHERE pr_id = ?",
                    (clean["pr_id"],),
                ).fetchone()
                recomputed = compute_roti_score(
                    row["accepted_human_min_saved"],
                    row["input_tokens"],
                    row["output_tokens"],
                )
                if recomputed != row["roti_score"]:
                    self._conn.execute(
                        "UPDATE pr_roti_records SET roti_score = ? WHERE pr_id = ?",
                        (recomputed, clean["pr_id"]),
                    )
                    row = self._conn.execute(
                        "SELECT * FROM pr_roti_records WHERE pr_id = ?",
                        (clean["pr_id"],),
                    ).fetchone()
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise
        return self._row_to_dict(row)

    def query(
        self,
        *,
        harness: str | None = None,
        model: str | None = None,
        effort: str | None = None,
    ) -> dict[str, Any]:
        """Return passive PR ROTI records and aggregated summary by (harness, model, effort)."""
        clauses: list[str] = []
        args: list[str] = []
        if harness is not None:
            clauses.append("harness = ?")
            args.append(harness)
        if model is not None:
            clauses.append("model = ?")
            args.append(model)
        if effort is not None:
            clauses.append("effort = ?")
            args.append(effort)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        with self._lock:
            rows = self._conn.execute(
                f"SELECT * FROM pr_roti_records {where} ORDER BY recorded_at DESC, id DESC",
                args,
            ).fetchall()

        records = [self._row_to_dict(r) for r in rows]

        buckets: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
        for rec in records:
            key = (rec["harness"], rec["model"], rec["effort"])
            buckets.setdefault(key, []).append(rec)

        summary: list[dict[str, Any]] = []
        for (h, m, e), items in sorted(buckets.items()):
            pass_vals = [i["pass_at_1"] for i in items if i["pass_at_1"] is not None]
            roti_vals = [i["roti_score"] for i in items if i["roti_score"] is not None]
            wall_vals = [i["wall_seconds"] for i in items if i["wall_seconds"] is not None]
            missing_count = sum(1 for i in items if _has_missing_telemetry(i))

            summary.append(
                {
                    "harness": h,
                    "model": m,
                    "effort": e,
                    "pr_count": len(items),
                    "pass_at_1_rate": round(sum(1 for v in pass_vals if v) / len(pass_vals), 4)
                    if pass_vals
                    else None,
                    "avg_roti_score": round(sum(roti_vals) / len(roti_vals), 4) if roti_vals else None,
                    "avg_wall_seconds": round(sum(wall_vals) / len(wall_vals), 2) if wall_vals else None,
                    "missing_telemetry_count": missing_count,
                }
            )

        return {"records": records, "summary": summary}


def attach_wave_timing(
    roti_summary: dict[str, Any],
    wave_spans_summary: dict[str, Any] | None,
) -> dict[str, Any]:
    """Attach real measured stage timing spans and bottleneck % onto a ROTI response."""
    if not wave_spans_summary:
        return {
            **roti_summary,
            "stage_timing": {
                "total_measured_ms": None,
                "measured": False,
                "measured_spans": 0,
                "open_spans": 0,
                "unmeasured_spans": 0,
                "bottlenecks": [],
                "by_stage": {},
                "by_category": {},
                "bottleneck_details": [],
            },
        }

    measured_spans = int(wave_spans_summary.get("measured_spans") or 0)
    raw_total = wave_spans_summary.get("total_measured_ms")
    total_ms = int(raw_total) if raw_total is not None else 0
    is_measured = bool(wave_spans_summary.get("measured", measured_spans > 0 and total_ms > 0))
    return {
        **roti_summary,
        "stage_timing": {
            "total_measured_ms": total_ms if is_measured else None,
            "measured": is_measured,
            "measured_spans": measured_spans,
            "open_spans": int(wave_spans_summary.get("open_spans") or 0),
            "unmeasured_spans": int(wave_spans_summary.get("unmeasured_spans") or 0),
            "bottlenecks": list(wave_spans_summary.get("bottlenecks") or []),
            "by_stage": dict(wave_spans_summary.get("by_stage") or {}),
            "by_category": dict(wave_spans_summary.get("by_category") or {}),
            "bottleneck_details": list(wave_spans_summary.get("bottleneck_details") or []),
        },
    }
