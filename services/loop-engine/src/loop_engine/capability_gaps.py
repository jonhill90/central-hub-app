"""Rule-of-3 Capability-Gap Logger for loop-engine (RB-0314 / SPEC-0108).

Pure Python stdlib + SQLite (WAL mode). Records missing capability reports deduplicated by a
normalized signature. When a signature reaches ``hit_count == 3`` and has not yet been promoted,
it automatically submits one item to ``intake_store.submit(...)`` (if provided) and records the
resulting ``intake_id`` idempotently. Subsequent hits (``>= 4``) never re-submit.
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SIGNATURE_MAX = 128
CAPABILITY_MAX = 200
CONTEXT_MAX = 2000
SOLUTION_MAX = 1000
SAMPLES_MAX = 5
RULE_OF_THREE = 3
HARNESS_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")
CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

_SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bsk-[A-Za-z0-9_-]{12,}"),
    re.compile(r"\bghp_[A-Za-z0-9]{16,}"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{16,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"),
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}"),
    re.compile(r"(?i)\b(bearer\s+)[A-Za-z0-9._\-]{16,}"),
)

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS capability_gaps (
    gap_id TEXT PRIMARY KEY,
    signature TEXT NOT NULL UNIQUE,
    capability TEXT NOT NULL,
    source_harness TEXT NOT NULL,
    suggested_solution TEXT,
    samples_json TEXT NOT NULL DEFAULT '[]',
    hit_count INTEGER NOT NULL DEFAULT 1,
    promoted_to_intake INTEGER NOT NULL DEFAULT 0,
    intake_id TEXT,
    promotion_note TEXT,
    actor TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_capability_gaps_last_seen
    ON capability_gaps(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_capability_gaps_promoted
    ON capability_gaps(promoted_to_intake, last_seen_at DESC);
"""


class CapabilityGapInvalid(ValueError):
    """Raised when a capability-gap payload or query fails validation."""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def normalize_signature(capability: str) -> str:
    """Lowercase, collapse whitespace/punctuation to ``-``, strip, and bound to <= 128 chars."""
    if not isinstance(capability, str):
        raise CapabilityGapInvalid("capability must be a string")
    collapsed = re.sub(r"[^a-z0-9]+", "-", capability.lower()).strip("-")
    if not collapsed:
        raise CapabilityGapInvalid("capability must contain at least one alphanumeric character")
    return collapsed[:SIGNATURE_MAX].strip("-")


def scrub_secrets(text: str) -> str:
    """Replace secret-like literals with ``[redacted]`` before persistence."""
    out = text
    for pattern in _SECRET_PATTERNS:
        out = pattern.sub("[redacted]", out)
    return out


def _validate_payload(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise CapabilityGapInvalid("body must be a JSON object")

    capability = payload.get("capability")
    if not isinstance(capability, str) or not 1 <= len(capability.strip()) <= CAPABILITY_MAX or CONTROL_RE.search(capability):
        raise CapabilityGapInvalid(f"capability must be 1 to {CAPABILITY_MAX} characters with no control characters")
    capability = capability.strip()

    context = payload.get("context")
    if not isinstance(context, str) or not 1 <= len(context.strip()) <= CONTEXT_MAX or "\x00" in context:
        raise CapabilityGapInvalid(f"context must be 1 to {CONTEXT_MAX} characters with no NUL byte")
    context = scrub_secrets(context.strip())

    raw_harness = payload.get("source_harness", "unknown")
    if raw_harness is None:
        raw_harness = "unknown"
    if not isinstance(raw_harness, str) or not HARNESS_RE.fullmatch(raw_harness.strip()):
        raise CapabilityGapInvalid("source_harness must match [a-zA-Z0-9._-]{1,64}")
    source_harness = raw_harness.strip()

    suggested_solution = payload.get("suggested_solution")
    if suggested_solution is not None:
        if not isinstance(suggested_solution, str) or len(suggested_solution.strip()) > SOLUTION_MAX or "\x00" in suggested_solution:
            raise CapabilityGapInvalid(f"suggested_solution must be at most {SOLUTION_MAX} characters")
        suggested_solution = scrub_secrets(suggested_solution.strip()) or None

    return {
        "capability": capability,
        "signature": normalize_signature(capability),
        "context": context,
        "source_harness": source_harness,
        "suggested_solution": suggested_solution,
    }


def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "gap_id": row["gap_id"],
        "signature": row["signature"],
        "capability": row["capability"],
        "source_harness": row["source_harness"],
        "suggested_solution": row["suggested_solution"],
        "samples": json.loads(row["samples_json"]),
        "hit_count": int(row["hit_count"]),
        "promoted_to_intake": bool(row["promoted_to_intake"]),
        "intake_id": row["intake_id"],
        "promotion_note": row["promotion_note"],
        "actor": row["actor"],
        "first_seen_at": row["first_seen_at"],
        "last_seen_at": row["last_seen_at"],
    }


class CapabilityGapStore:
    """SQLite-backed Rule-of-3 capability-gap store."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = str(db_path)
        self._conn = sqlite3.connect(self.db_path, timeout=30.0, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA busy_timeout=30000")
        for attempt in range(5):
            try:
                self._conn.execute("PRAGMA journal_mode=WAL")
                break
            except sqlite3.OperationalError as exc:
                if "locked" not in str(exc).lower() or attempt == 4:
                    raise
                time.sleep(0.05 * (attempt + 1))
        self._conn.executescript(_SCHEMA_SQL)

    def close(self) -> None:
        self._conn.close()

    def report_gap(
        self,
        payload: dict[str, Any],
        *,
        actor: str | None = None,
        intake_store: Any | None = None,
    ) -> dict[str, Any]:
        """Record one capability gap hit; auto-submit to intake exactly once on hit_count == 3."""
        clean = _validate_payload(payload)
        now = _utc_now()
        sample = {
            "context": clean["context"],
            "source_harness": clean["source_harness"],
            "seen_at": now,
        }

        self._conn.execute("BEGIN IMMEDIATE")
        try:
            existing = self._conn.execute(
                "SELECT * FROM capability_gaps WHERE signature = ?",
                (clean["signature"],),
            ).fetchone()
            if existing is None:
                gap_id = f"gap-{uuid.uuid4().hex[:16]}"
                samples = [sample]
                self._conn.execute(
                    """
                    INSERT INTO capability_gaps (
                        gap_id, signature, capability, source_harness, suggested_solution,
                        samples_json, hit_count, promoted_to_intake, intake_id, promotion_note,
                        actor, first_seen_at, last_seen_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 1, 0, NULL, NULL, ?, ?, ?)
                    """,
                    (
                        gap_id,
                        clean["signature"],
                        clean["capability"],
                        clean["source_harness"],
                        clean["suggested_solution"],
                        json.dumps(samples),
                        actor,
                        now,
                        now,
                    ),
                )
            else:
                gap_id = existing["gap_id"]
                samples = json.loads(existing["samples_json"])
                samples.append(sample)
                samples = samples[-SAMPLES_MAX:]
                hit_count = int(existing["hit_count"]) + 1
                suggested = clean["suggested_solution"] or existing["suggested_solution"]
                self._conn.execute(
                    """
                    UPDATE capability_gaps
                    SET hit_count = ?,
                        last_seen_at = ?,
                        samples_json = ?,
                        source_harness = ?,
                        suggested_solution = ?,
                        actor = COALESCE(?, actor)
                    WHERE gap_id = ?
                    """,
                    (hit_count, now, json.dumps(samples), clean["source_harness"], suggested, actor, gap_id),
                )
            self._conn.execute("COMMIT")
        except Exception:
            self._conn.execute("ROLLBACK")
            raise

        row = self._conn.execute("SELECT * FROM capability_gaps WHERE gap_id = ?", (gap_id,)).fetchone()
        newly_promoted = False
        if row is not None and int(row["hit_count"]) >= RULE_OF_THREE and row["intake_id"] is None and not row["promoted_to_intake"]:
            if intake_store is None:
                self._conn.execute(
                    """
                    UPDATE capability_gaps
                    SET promotion_note = 'deferred_no_intake_store'
                    WHERE gap_id = ?
                      AND promoted_to_intake = 0
                      AND (promotion_note IS NULL OR promotion_note != 'promoting')
                    """,
                    (gap_id,),
                )
                row = self._conn.execute("SELECT * FROM capability_gaps WHERE gap_id = ?", (gap_id,)).fetchone()
            else:
                self._conn.execute("BEGIN IMMEDIATE")
                try:
                    cur = self._conn.execute(
                        """
                        UPDATE capability_gaps
                        SET promotion_note = 'promoting'
                        WHERE gap_id = ?
                          AND promoted_to_intake = 0
                          AND intake_id IS NULL
                          AND hit_count >= ?
                          AND (promotion_note IS NULL OR promotion_note != 'promoting')
                        """,
                        (gap_id, RULE_OF_THREE),
                    )
                    claimed = cur.rowcount == 1
                    self._conn.execute("COMMIT")
                except Exception:
                    self._conn.execute("ROLLBACK")
                    raise

                if claimed:
                    title = f"Capability gap: {row['capability']}"[:200]
                    prompt_lines = [
                        f"Signature: {row['signature']}",
                        f"Hit count: {row['hit_count']}",
                        f"Source harness: {row['source_harness']}",
                    ]
                    if row["suggested_solution"]:
                        prompt_lines.append(f"Suggested solution: {row['suggested_solution']}")
                    samples_list = json.loads(row["samples_json"])
                    if samples_list:
                        prompt_lines.append("Recent context: " + samples_list[-1]["context"])
                    try:
                        res = intake_store.submit(
                            {
                                "title": title,
                                "prompt": "\n".join(prompt_lines),
                                "source_harness": row["source_harness"],
                                "priority": "p2",
                                "tags": ["capability-gap", "rule-of-3"],
                            },
                            actor=actor,
                        )
                    except Exception:
                        self._conn.execute(
                            "UPDATE capability_gaps SET promotion_note = NULL WHERE gap_id = ? AND promoted_to_intake = 0",
                            (gap_id,),
                        )
                        raise
                    item = res.get("item") if isinstance(res, dict) else None
                    intake_id = item.get("intake_id") if isinstance(item, dict) else None
                    self._conn.execute(
                        """
                        UPDATE capability_gaps
                        SET promoted_to_intake = 1,
                            intake_id = ?,
                            promotion_note = 'auto_promoted_rule_of_3'
                        WHERE gap_id = ?
                        """,
                        (intake_id, gap_id),
                    )
                    newly_promoted = True
                row = self._conn.execute("SELECT * FROM capability_gaps WHERE gap_id = ?", (gap_id,)).fetchone()

        result = _row_to_dict(row)
        result["newly_promoted"] = newly_promoted
        return result

    def list_gaps(self, limit: int = 50, promoted_only: bool = False) -> dict[str, Any]:
        """List recorded capability gaps newest first."""
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 200:
            raise CapabilityGapInvalid("limit must be an integer from 1 to 200")
        where = "WHERE promoted_to_intake = 1" if promoted_only else ""
        rows = self._conn.execute(
            f"SELECT * FROM capability_gaps {where} ORDER BY last_seen_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
        total = int(self._conn.execute("SELECT COUNT(*) FROM capability_gaps").fetchone()[0])
        promoted_count = int(
            self._conn.execute("SELECT COUNT(*) FROM capability_gaps WHERE promoted_to_intake = 1").fetchone()[0]
        )
        return {
            "gaps": [_row_to_dict(r) for r in rows],
            "total": total,
            "promoted_count": promoted_count,
        }
