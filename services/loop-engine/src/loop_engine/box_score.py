"""Passive real-PR Agent Box Score ledger (W27-S4).

Pure Python stdlib + SQLite (WAL mode). Records run receipts from real PR/CI/verifier outcomes
and computes aggregate box-score buckets with code-enforced honesty invariants:

- ``first_pass_ci_pct`` and ``verifier_pass_pct`` are ``None`` whenever ``sample_size < 50``
  (raw counts are always returned).
- ``cost_usd`` (and aggregate ``total_cost_usd`` / ``avg_cost_usd``) remain ``None`` when
  unreported and are never coerced to ``0`` or ``0.0``.
- Auto-stale on ``config_hash`` change: for a given ``(agent_id, task_class)``, only the most
  recently recorded ``config_hash`` has ``stale=False``; all prior ``config_hash`` buckets have
  ``stale=True``.
- Same-family self-verification guard: receipts where ``builder_family`` and ``verifier_family``
  match (case-insensitive, stripped, non-empty) are rejected with ``ValueError``.
"""

from __future__ import annotations

import math
import sqlite3
import uuid
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MIN_SAMPLE_FOR_PCT = 50
ALLOWED_VERDICTS = ("PASS", "FAIL", "BLOCKED", "ESCALATE")

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS run_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_id TEXT NOT NULL UNIQUE,
    agent_id TEXT NOT NULL,
    config_hash TEXT NOT NULL,
    task_class TEXT NOT NULL,
    claimed_done INTEGER NOT NULL,
    verified_done INTEGER NOT NULL,
    first_pass_ci INTEGER NOT NULL,
    builder_family TEXT NOT NULL,
    verifier_family TEXT NOT NULL,
    verifier_verdict TEXT NOT NULL,
    wall_clock_sec REAL NOT NULL,
    tokens_used INTEGER,
    cost_usd REAL,
    actor TEXT,
    recorded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_run_receipts_bucket
    ON run_receipts(agent_id, task_class, config_hash, id);
CREATE INDEX IF NOT EXISTS idx_run_receipts_agent_task
    ON run_receipts(agent_id, task_class, id DESC);
"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _require_non_empty_str(value: Any, field_name: str, *, max_len: int = 200) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{field_name} must be a non-empty string")
    cleaned = value.strip()
    if not cleaned or len(cleaned) > max_len or "\x00" in cleaned:
        raise ValueError(f"{field_name} must be 1 to {max_len} characters with no NUL byte")
    return cleaned


def _require_bool(value: Any, field_name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{field_name} must be a boolean")
    return value


def validate_receipt_payload(payload: Any) -> dict[str, Any]:
    """Validate and normalize an incoming ``POST /api/v1/receipts/run`` payload."""
    if not isinstance(payload, dict):
        raise ValueError("body must be a JSON object")

    agent_id = _require_non_empty_str(payload.get("agent_id"), "agent_id", max_len=128)
    config_hash = _require_non_empty_str(payload.get("config_hash"), "config_hash", max_len=128)
    task_class = _require_non_empty_str(payload.get("task_class"), "task_class", max_len=128)

    claimed_done = _require_bool(payload.get("claimed_done"), "claimed_done")
    verified_done = _require_bool(payload.get("verified_done"), "verified_done")
    first_pass_ci = _require_bool(payload.get("first_pass_ci"), "first_pass_ci")

    builder_family = _require_non_empty_str(payload.get("builder_family"), "builder_family", max_len=128)
    verifier_family = _require_non_empty_str(payload.get("verifier_family"), "verifier_family", max_len=128)

    if builder_family.strip().lower() == verifier_family.strip().lower():
        raise ValueError(
            f"same-family self-verification rejected: builder_family '{builder_family}' "
            f"cannot equal verifier_family '{verifier_family}'"
        )

    raw_verdict = payload.get("verifier_verdict")
    if not isinstance(raw_verdict, str) or raw_verdict.strip().upper() not in ALLOWED_VERDICTS:
        raise ValueError(f"verifier_verdict must be one of {', '.join(ALLOWED_VERDICTS)}")
    verifier_verdict = raw_verdict.strip().upper()

    raw_wall_clock = payload.get("wall_clock_sec")
    if isinstance(raw_wall_clock, bool) or not isinstance(raw_wall_clock, (int, float)):
        raise ValueError("wall_clock_sec must be a non-negative number")
    wall_clock_sec = float(raw_wall_clock)
    if not math.isfinite(wall_clock_sec) or wall_clock_sec < 0.0:
        raise ValueError("wall_clock_sec must be a finite non-negative number")

    raw_tokens = payload.get("tokens_used")
    tokens_used: int | None
    if raw_tokens is None:
        tokens_used = None
    elif isinstance(raw_tokens, bool) or not isinstance(raw_tokens, int) or raw_tokens < 0:
        raise ValueError("tokens_used must be a non-negative integer or null")
    else:
        tokens_used = raw_tokens

    raw_cost = payload.get("cost_usd")
    cost_usd: float | None
    if raw_cost is None:
        cost_usd = None
    elif isinstance(raw_cost, bool) or not isinstance(raw_cost, (int, float)):
        raise ValueError("cost_usd must be a non-negative number or null")
    else:
        cost_val = float(raw_cost)
        if not math.isfinite(cost_val) or cost_val < 0.0:
            raise ValueError("cost_usd must be a finite non-negative number or null")
        cost_usd = cost_val

    return {
        "agent_id": agent_id,
        "config_hash": config_hash,
        "task_class": task_class,
        "claimed_done": claimed_done,
        "verified_done": verified_done,
        "first_pass_ci": first_pass_ci,
        "builder_family": builder_family,
        "verifier_family": verifier_family,
        "verifier_verdict": verifier_verdict,
        "wall_clock_sec": wall_clock_sec,
        "tokens_used": tokens_used,
        "cost_usd": cost_usd,
    }


@dataclass(frozen=True)
class RunReceipt:
    """Persisted passive run receipt."""

    receipt_id: str
    agent_id: str
    config_hash: str
    task_class: str
    claimed_done: bool
    verified_done: bool
    first_pass_ci: bool
    builder_family: str
    verifier_family: str
    verifier_verdict: str
    wall_clock_sec: float
    tokens_used: int | None
    cost_usd: float | None
    actor: str | None
    recorded_at: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _compute_pct(count: int, sample_size: int) -> float | None:
    if sample_size < MIN_SAMPLE_FOR_PCT:
        return None
    return round((count * 100.0) / sample_size, 2)


class BoxScoreStore:
    """SQLite-backed store for passive run receipts and honest box-score aggregations."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = str(db_path)
        self._conn = sqlite3.connect(self.db_path, timeout=5.0)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.executescript(_SCHEMA_SQL)
        self._conn.commit()

    def close(self) -> None:
        self._conn.close()

    def record_receipt(self, payload: dict[str, Any], *, actor: str | None = None) -> dict[str, Any]:
        """Validate and persist one run receipt, returning the receipt and its current bucket summary."""
        clean = validate_receipt_payload(payload)
        receipt_id = f"rcpt-{uuid.uuid4().hex[:16]}"
        recorded_at = _utc_now()
        receipt = RunReceipt(
            receipt_id=receipt_id,
            agent_id=clean["agent_id"],
            config_hash=clean["config_hash"],
            task_class=clean["task_class"],
            claimed_done=clean["claimed_done"],
            verified_done=clean["verified_done"],
            first_pass_ci=clean["first_pass_ci"],
            builder_family=clean["builder_family"],
            verifier_family=clean["verifier_family"],
            verifier_verdict=clean["verifier_verdict"],
            wall_clock_sec=clean["wall_clock_sec"],
            tokens_used=clean["tokens_used"],
            cost_usd=clean["cost_usd"],
            actor=actor,
            recorded_at=recorded_at,
        )
        with self._conn:
            self._conn.execute(
                """
                INSERT INTO run_receipts (
                    receipt_id, agent_id, config_hash, task_class,
                    claimed_done, verified_done, first_pass_ci,
                    builder_family, verifier_family, verifier_verdict,
                    wall_clock_sec, tokens_used, cost_usd, actor, recorded_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    receipt.receipt_id,
                    receipt.agent_id,
                    receipt.config_hash,
                    receipt.task_class,
                    int(receipt.claimed_done),
                    int(receipt.verified_done),
                    int(receipt.first_pass_ci),
                    receipt.builder_family,
                    receipt.verifier_family,
                    receipt.verifier_verdict,
                    receipt.wall_clock_sec,
                    receipt.tokens_used,
                    receipt.cost_usd,
                    receipt.actor,
                    receipt.recorded_at,
                ),
            )
        buckets = self.get_box_scores(
            agent_id=receipt.agent_id,
            task_class=receipt.task_class,
            include_stale=True,
        )["buckets"]
        current_bucket = next(b for b in buckets if b["config_hash"] == receipt.config_hash)
        return {"receipt": receipt.to_dict(), "bucket": current_bucket}

    def get_box_scores(
        self,
        *,
        agent_id: str | None = None,
        task_class: str | None = None,
        include_stale: bool = True,
    ) -> dict[str, Any]:
        """Aggregate run receipts into ``(agent_id, task_class, config_hash)`` box-score buckets."""
        clauses: list[str] = []
        params: list[Any] = []
        if agent_id is not None:
            clauses.append("agent_id = ?")
            params.append(agent_id)
        if task_class is not None:
            clauses.append("task_class = ?")
            params.append(task_class)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        latest_rows = self._conn.execute(
            f"""
            SELECT agent_id, task_class, config_hash, MAX(id) AS latest_id
            FROM run_receipts
            {where}
            GROUP BY agent_id, task_class
            """,
            params,
        ).fetchall()
        latest_config: dict[tuple[str, str], str] = {
            (r["agent_id"], r["task_class"]): r["config_hash"] for r in latest_rows
        }

        rows = self._conn.execute(
            f"""
            SELECT
                agent_id,
                task_class,
                config_hash,
                COUNT(*) AS sample_size,
                SUM(claimed_done) AS claimed_done_count,
                SUM(verified_done) AS verified_done_count,
                SUM(first_pass_ci) AS first_pass_ci_count,
                SUM(CASE WHEN verifier_verdict = 'PASS' THEN 1 ELSE 0 END) AS verifier_pass_count,
                AVG(wall_clock_sec) AS avg_wall_clock_sec,
                SUM(tokens_used) AS total_tokens_used,
                COUNT(tokens_used) AS tokens_reported_count,
                SUM(cost_usd) AS total_cost_usd,
                COUNT(cost_usd) AS cost_reported_count,
                MIN(recorded_at) AS first_recorded_at,
                MAX(recorded_at) AS last_recorded_at,
                MAX(id) AS max_id
            FROM run_receipts
            {where}
            GROUP BY agent_id, task_class, config_hash
            ORDER BY agent_id ASC, task_class ASC, max_id DESC
            """,
            params,
        ).fetchall()

        buckets: list[dict[str, Any]] = []
        for row in rows:
            key = (row["agent_id"], row["task_class"])
            stale = latest_config.get(key) != row["config_hash"]
            if stale and not include_stale:
                continue
            sample_size = int(row["sample_size"])
            first_pass_ci_count = int(row["first_pass_ci_count"])
            verifier_pass_count = int(row["verifier_pass_count"])
            cost_reported_count = int(row["cost_reported_count"])
            tokens_reported_count = int(row["tokens_reported_count"])

            if cost_reported_count > 0:
                total_cost = round(float(row["total_cost_usd"]), 6)
                avg_cost = round(total_cost / cost_reported_count, 6)
            else:
                total_cost = None
                avg_cost = None

            total_tokens = int(row["total_tokens_used"]) if tokens_reported_count > 0 else None

            buckets.append(
                {
                    "agent_id": row["agent_id"],
                    "task_class": row["task_class"],
                    "config_hash": row["config_hash"],
                    "stale": stale,
                    "sample_size": sample_size,
                    "claimed_done_count": int(row["claimed_done_count"]),
                    "verified_done_count": int(row["verified_done_count"]),
                    "first_pass_ci_count": first_pass_ci_count,
                    "verifier_pass_count": verifier_pass_count,
                    "first_pass_ci_pct": _compute_pct(first_pass_ci_count, sample_size),
                    "verifier_pass_pct": _compute_pct(verifier_pass_count, sample_size),
                    "avg_wall_clock_sec": round(float(row["avg_wall_clock_sec"]), 3),
                    "total_tokens_used": total_tokens,
                    "tokens_reported_count": tokens_reported_count,
                    "total_cost_usd": total_cost,
                    "avg_cost_usd": avg_cost,
                    "cost_reported_count": cost_reported_count,
                    "first_recorded_at": row["first_recorded_at"],
                    "last_recorded_at": row["last_recorded_at"],
                }
            )

        return {
            "buckets": buckets,
            "count": len(buckets),
            "min_sample_for_pct": MIN_SAMPLE_FOR_PCT,
            "filters": {
                "agent_id": agent_id,
                "task_class": task_class,
                "include_stale": include_stale,
            },
        }
