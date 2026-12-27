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
import threading
import uuid
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MIN_SAMPLE_FOR_PCT = 50
ALLOWED_VERDICTS = ("PASS", "FAIL", "BLOCKED", "ESCALATE")
MAX_TOKENS_USED = 1_000_000_000_000
MAX_WALL_CLOCK_SEC = 31_536_000.0
MAX_COST_USD = 1_000_000.0


class BoxScoreInvalid(ValueError):
    """Raised when a run receipt payload fails validation or bounds checks."""


_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS run_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_id TEXT NOT NULL UNIQUE,
    run_id TEXT UNIQUE,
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

CREATE TABLE IF NOT EXISTS canary_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    canary_id TEXT NOT NULL UNIQUE,
    agent_id TEXT NOT NULL,
    task_class TEXT NOT NULL,
    previous_config_hash TEXT,
    config_hash TEXT NOT NULL,
    trigger_reason TEXT NOT NULL,
    status TEXT NOT NULL,
    sample_size INTEGER NOT NULL DEFAULT 0,
    recorded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_canary_runs_agent
    ON canary_runs(agent_id, id DESC);
"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _require_non_empty_str(value: Any, field_name: str, *, max_len: int = 200) -> str:
    if not isinstance(value, str):
        raise BoxScoreInvalid(f"{field_name} must be a non-empty string")
    cleaned = value.strip()
    if not cleaned or len(cleaned) > max_len or "\x00" in cleaned:
        raise BoxScoreInvalid(f"{field_name} must be 1 to {max_len} characters with no NUL byte")
    return cleaned


def _require_bool(value: Any, field_name: str) -> bool:
    if not isinstance(value, bool):
        raise BoxScoreInvalid(f"{field_name} must be a boolean")
    return value


def validate_receipt_payload(payload: Any) -> dict[str, Any]:
    """Validate and normalize an incoming ``POST /api/v1/receipts/run`` payload."""
    if not isinstance(payload, dict):
        raise BoxScoreInvalid("body must be a JSON object")

    raw_run_id = payload.get("run_id")
    run_id: str | None
    if raw_run_id is None:
        run_id = None
    else:
        run_id = _require_non_empty_str(raw_run_id, "run_id", max_len=128)

    agent_id = _require_non_empty_str(payload.get("agent_id"), "agent_id", max_len=128)
    config_hash = _require_non_empty_str(payload.get("config_hash"), "config_hash", max_len=128)
    task_class = _require_non_empty_str(payload.get("task_class"), "task_class", max_len=128)

    claimed_done = _require_bool(payload.get("claimed_done"), "claimed_done")
    verified_done = _require_bool(payload.get("verified_done"), "verified_done")
    first_pass_ci = _require_bool(payload.get("first_pass_ci"), "first_pass_ci")

    builder_family = _require_non_empty_str(payload.get("builder_family"), "builder_family", max_len=128)
    verifier_family = _require_non_empty_str(payload.get("verifier_family"), "verifier_family", max_len=128)

    if builder_family.strip().lower() == verifier_family.strip().lower():
        raise BoxScoreInvalid(
            f"same-family self-verification rejected: builder_family '{builder_family}' "
            f"cannot equal verifier_family '{verifier_family}'"
        )

    raw_verdict = payload.get("verifier_verdict")
    if not isinstance(raw_verdict, str) or raw_verdict.strip().upper() not in ALLOWED_VERDICTS:
        raise BoxScoreInvalid(f"verifier_verdict must be one of {', '.join(ALLOWED_VERDICTS)}")
    verifier_verdict = raw_verdict.strip().upper()

    raw_wall_clock = payload.get("wall_clock_sec")
    if isinstance(raw_wall_clock, bool) or not isinstance(raw_wall_clock, (int, float)):
        raise BoxScoreInvalid("wall_clock_sec must be a non-negative number")
    try:
        wall_clock_sec = float(raw_wall_clock)
    except OverflowError as exc:
        raise BoxScoreInvalid("wall_clock_sec overflows finite float") from exc
    if not math.isfinite(wall_clock_sec) or wall_clock_sec < 0.0 or wall_clock_sec > MAX_WALL_CLOCK_SEC:
        raise BoxScoreInvalid(f"wall_clock_sec must be a finite number between 0 and {int(MAX_WALL_CLOCK_SEC)}")

    raw_tokens = payload.get("tokens_used")
    tokens_used: int | None
    if raw_tokens is None:
        tokens_used = None
    elif isinstance(raw_tokens, bool) or not isinstance(raw_tokens, int) or raw_tokens < 0 or raw_tokens > MAX_TOKENS_USED:
        raise BoxScoreInvalid(f"tokens_used must be an integer between 0 and {MAX_TOKENS_USED}, or null")
    else:
        tokens_used = raw_tokens

    raw_cost = payload.get("cost_usd")
    cost_usd: float | None
    if raw_cost is None:
        cost_usd = None
    elif isinstance(raw_cost, bool) or not isinstance(raw_cost, (int, float)):
        raise BoxScoreInvalid("cost_usd must be a non-negative number or null")
    else:
        try:
            cost_val = float(raw_cost)
        except OverflowError as exc:
            raise BoxScoreInvalid("cost_usd overflows finite float") from exc
        if not math.isfinite(cost_val) or cost_val < 0.0 or cost_val > MAX_COST_USD:
            raise BoxScoreInvalid(f"cost_usd must be a finite number between 0 and {int(MAX_COST_USD)}, or null")
        cost_usd = cost_val

    return {
        "run_id": run_id,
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
    run_id: str | None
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
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.db_path, timeout=5.0)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.executescript(_SCHEMA_SQL)
        self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _row_to_receipt(self, row: sqlite3.Row) -> RunReceipt:
        return RunReceipt(
            receipt_id=row["receipt_id"],
            run_id=row["run_id"],
            agent_id=row["agent_id"],
            config_hash=row["config_hash"],
            task_class=row["task_class"],
            claimed_done=bool(row["claimed_done"]),
            verified_done=bool(row["verified_done"]),
            first_pass_ci=bool(row["first_pass_ci"]),
            builder_family=row["builder_family"],
            verifier_family=row["verifier_family"],
            verifier_verdict=row["verifier_verdict"],
            wall_clock_sec=float(row["wall_clock_sec"]),
            tokens_used=row["tokens_used"],
            cost_usd=row["cost_usd"],
            actor=row["actor"],
            recorded_at=row["recorded_at"],
        )

    def record_receipt(self, payload: dict[str, Any], *, actor: str | None = None) -> dict[str, Any]:
        """Validate and persist one run receipt, returning the receipt and its current bucket summary."""
        clean = validate_receipt_payload(payload)
        receipt_id = f"rcpt-{uuid.uuid4().hex[:16]}"
        recorded_at = _utc_now()
        deduplicated = False
        receipt = RunReceipt(
            receipt_id=receipt_id,
            run_id=clean["run_id"],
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
        canary_triggered: dict[str, Any] | None = None
        with self._lock:
            try:
                with self._conn:
                    prev_row = self._conn.execute(
                        """
                        SELECT config_hash FROM run_receipts
                        WHERE agent_id = ? AND task_class = ?
                        ORDER BY id DESC LIMIT 1
                        """,
                        (receipt.agent_id, receipt.task_class),
                    ).fetchone()
                    self._conn.execute(
                        """
                        INSERT INTO run_receipts (
                            receipt_id, run_id, agent_id, config_hash, task_class,
                            claimed_done, verified_done, first_pass_ci,
                            builder_family, verifier_family, verifier_verdict,
                            wall_clock_sec, tokens_used, cost_usd, actor, recorded_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            receipt.receipt_id,
                            receipt.run_id,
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
                    if prev_row is not None and prev_row["config_hash"] != receipt.config_hash:
                        canary_id = f"cnry-{uuid.uuid4().hex[:16]}"
                        self._conn.execute(
                            """
                            INSERT INTO canary_runs (
                                canary_id, agent_id, task_class, previous_config_hash,
                                config_hash, trigger_reason, status, sample_size, recorded_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                canary_id,
                                receipt.agent_id,
                                receipt.task_class,
                                prev_row["config_hash"],
                                receipt.config_hash,
                                "config_hash_changed",
                                "triggered",
                                0,
                                receipt.recorded_at,
                            ),
                        )
                        canary_triggered = {
                            "canary_id": canary_id,
                            "agent_id": receipt.agent_id,
                            "task_class": receipt.task_class,
                            "previous_config_hash": prev_row["config_hash"],
                            "config_hash": receipt.config_hash,
                            "trigger_reason": "config_hash_changed",
                            "status": "triggered",
                            "sample_size": 0,
                            "recorded_at": receipt.recorded_at,
                        }
            except sqlite3.IntegrityError:
                if receipt.run_id is None:
                    raise
                existing = self._conn.execute(
                    "SELECT * FROM run_receipts WHERE run_id = ?",
                    (receipt.run_id,),
                ).fetchone()
                if existing is None:
                    raise
                receipt = self._row_to_receipt(existing)
                deduplicated = True
        buckets = self.get_box_scores(
            agent_id=receipt.agent_id,
            task_class=receipt.task_class,
            include_stale=True,
        )["buckets"]
        current_bucket = next(b for b in buckets if b["config_hash"] == receipt.config_hash)
        result: dict[str, Any] = {
            "receipt": receipt.to_dict(),
            "bucket": current_bucket,
            "deduplicated": deduplicated,
        }
        if canary_triggered is not None:
            result["canary_run"] = canary_triggered
        return result

    def update_canary_status(
        self,
        canary_id: str,
        status: str,
        *,
        sample_size: int | None = None,
    ) -> dict[str, Any] | None:
        """Update a ``canary_runs`` row status (``triggered``, ``running``, ``passed``, ``failed``)."""
        allowed_statuses = ("triggered", "running", "passed", "failed")
        norm_status = str(status).strip().lower()
        if norm_status not in allowed_statuses:
            raise BoxScoreInvalid(f"canary status must be one of {', '.join(allowed_statuses)}")
        with self._lock:
            with self._conn:
                if sample_size is not None:
                    cur = self._conn.execute(
                        "UPDATE canary_runs SET status = ?, sample_size = ? WHERE canary_id = ?",
                        (norm_status, max(0, int(sample_size)), canary_id),
                    )
                else:
                    cur = self._conn.execute(
                        "UPDATE canary_runs SET status = ? WHERE canary_id = ?",
                        (norm_status, canary_id),
                    )
                if cur.rowcount == 0:
                    return None
                row = self._conn.execute(
                    """
                    SELECT canary_id, agent_id, task_class, previous_config_hash,
                           config_hash, trigger_reason, status, sample_size, recorded_at
                    FROM canary_runs WHERE canary_id = ?
                    """,
                    (canary_id,),
                ).fetchone()
        if row is None:
            return None
        return {
            "canary_id": row["canary_id"],
            "agent_id": row["agent_id"],
            "task_class": row["task_class"],
            "previous_config_hash": row["previous_config_hash"],
            "config_hash": row["config_hash"],
            "trigger_reason": row["trigger_reason"],
            "status": row["status"],
            "sample_size": int(row["sample_size"]),
            "recorded_at": row["recorded_at"],
        }

    def list_canary_runs(self, *, agent_id: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
        """List recent automatic canary calibration runs triggered by config_hash changes."""
        bounded = max(1, min(int(limit), 200))
        with self._lock:
            if agent_id is not None:
                rows = self._conn.execute(
                    """
                    SELECT canary_id, agent_id, task_class, previous_config_hash,
                           config_hash, trigger_reason, status, sample_size, recorded_at
                    FROM canary_runs
                    WHERE agent_id = ?
                    ORDER BY id DESC LIMIT ?
                    """,
                    (agent_id, bounded),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    """
                    SELECT canary_id, agent_id, task_class, previous_config_hash,
                           config_hash, trigger_reason, status, sample_size, recorded_at
                    FROM canary_runs
                    ORDER BY id DESC LIMIT ?
                    """,
                    (bounded,),
                ).fetchall()
        return [
            {
                "canary_id": r["canary_id"],
                "agent_id": r["agent_id"],
                "task_class": r["task_class"],
                "previous_config_hash": r["previous_config_hash"],
                "config_hash": r["config_hash"],
                "trigger_reason": r["trigger_reason"],
                "status": r["status"],
                "sample_size": int(r["sample_size"]),
                "recorded_at": r["recorded_at"],
            }
            for r in rows
        ]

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

        with self._lock:
            self._conn.execute("BEGIN")
            try:
                latest_rows = self._conn.execute(
                    f"""
                    SELECT agent_id, task_class, config_hash, MAX(id) AS latest_id
                    FROM run_receipts
                    {where}
                    GROUP BY agent_id, task_class
                    """,
                    params,
                ).fetchall()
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
                self._conn.execute("COMMIT")
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

        latest_config: dict[tuple[str, str], str] = {
            (r["agent_id"], r["task_class"]): r["config_hash"] for r in latest_rows
        }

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
            "canary_runs": self.list_canary_runs(agent_id=agent_id, limit=25),
            "filters": {
                "agent_id": agent_id,
                "task_class": task_class,
                "include_stale": include_stale,
            },
        }
