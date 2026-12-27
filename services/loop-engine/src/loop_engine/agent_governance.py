"""Durable A11 Agent Governance store (W58-S1a).

Pure Python stdlib + SQLite (WAL mode). PostgreSQL 16 backing lives in `pg_stores.py`
(`PgAgentGovernanceStore`) with identical validation rules and response shapes.

Stores:
- ``agent_anti_resume``: failure modes and hard exclusions per agent
- ``agent_peer_reviews``: artifact-hash verified peer reviews per agent
- ``agent_channel_bindings``: per-agent channel bindings (Slack/Discord/Matrix/GitHub/CLI/etc.)
- ``agent_stop_states``: persisted emergency-stop state per agent
- ``agent_governance_events``: append-only audit log for emergency-stop, preflight,
  scope escalation, channel updates, anti-resume and peer-review mutations
"""

from __future__ import annotations

import json
import re
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

AGENT_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
ARTIFACT_HASH_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/#-]{3,127}$")
VALID_VERDICTS = ("PASS", "WARN", "FLAG", "FAIL")
VALID_CHANNEL_MODES = ("read_only", "approval_gated", "notify", "full")
VALID_STOP_STATES = ("running", "pause", "paused", "draining", "drain", "kill_all", "killed", "hard_kill", "quarantined")
_STOP_CANONICAL = {
    "running": "running",
    "pause": "pause",
    "paused": "paused",
    "drain": "draining",
    "draining": "draining",
    "kill_all": "kill_all",
    "killed": "killed",
    "hard_kill": "hard_kill",
    "quarantined": "quarantined",
}
_HALTING_STATES = frozenset({"pause", "paused", "draining", "kill_all", "killed", "hard_kill", "quarantined"})


class AgentGovernanceInvalid(ValueError):
    """Raised when an A11 governance payload fails validation."""


_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS agent_anti_resume (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    domain TEXT NOT NULL,
    reason TEXT NOT NULL,
    counter_check TEXT NOT NULL DEFAULT '',
    hard_exclusion INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_anti_resume_agent ON agent_anti_resume(agent_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_peer_reviews (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    reviewer_id TEXT NOT NULL,
    reviewer_family TEXT NOT NULL DEFAULT 'unknown',
    artifact_hash TEXT NOT NULL,
    verdict TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_peer_reviews_agent ON agent_peer_reviews(agent_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_channel_bindings (
    agent_id TEXT NOT NULL,
    channel_type TEXT NOT NULL,
    target TEXT NOT NULL,
    mode TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (agent_id, channel_type, target)
);

CREATE TABLE IF NOT EXISTS agent_stop_states (
    agent_id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    halted_boxes INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_governance_events (
    event_id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    detail_json TEXT NOT NULL,
    actor TEXT NOT NULL,
    recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gov_events_agent ON agent_governance_events(agent_id, recorded_at DESC);
"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _clean_str(value: Any, field_name: str, *, max_len: int = 300, allow_empty: bool = False) -> str:
    if value is None and allow_empty:
        return ""
    if not isinstance(value, str):
        raise AgentGovernanceInvalid(f"{field_name} must be a string")
    cleaned = value.strip()
    if "\x00" in cleaned or len(cleaned) > max_len:
        raise AgentGovernanceInvalid(f"{field_name} must be at most {max_len} characters with no NUL byte")
    if not allow_empty and not cleaned:
        raise AgentGovernanceInvalid(f"{field_name} must be a non-empty string")
    return cleaned


def validate_agent_id(agent_id: Any) -> str:
    cleaned = _clean_str(agent_id, "agent_id", max_len=64)
    if not AGENT_ID_RE.match(cleaned):
        raise AgentGovernanceInvalid("agent_id must be lowercase alphanumeric with '.', '_' or '-'")
    return cleaned


def validate_anti_resume_payload(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise AgentGovernanceInvalid("body must be a JSON object")
    raw_domain = payload.get("domain") if payload.get("domain") is not None else payload.get("failure_mode")
    domain = _clean_str(raw_domain, "domain", max_len=200)
    raw_reason = payload.get("reason")
    raw_cc = payload.get("counter_check")
    reason = _clean_str(
        raw_reason if raw_reason is not None else (raw_cc or domain),
        "reason",
        max_len=500,
    )
    counter_check = _clean_str(
        raw_cc if raw_cc is not None else "",
        "counter_check",
        max_len=500,
        allow_empty=True,
    )
    raw_hard = payload.get("hard_exclusion", False)
    if not isinstance(raw_hard, bool):
        raise AgentGovernanceInvalid("hard_exclusion must be a boolean")
    return {
        "domain": domain,
        "reason": reason,
        "counter_check": counter_check,
        "hard_exclusion": raw_hard,
    }


def validate_peer_review_payload(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise AgentGovernanceInvalid("body must be a JSON object")
    raw_reviewer = payload.get("reviewer_id") if payload.get("reviewer_id") is not None else payload.get("reviewer")
    reviewer_id = _clean_str(raw_reviewer, "reviewer_id", max_len=128)
    reviewer_family = _clean_str(
        payload.get("reviewer_family") if payload.get("reviewer_family") is not None else "unknown",
        "reviewer_family",
        max_len=64,
    )
    raw_hash = payload.get("artifact_hash") if payload.get("artifact_hash") is not None else payload.get("artifact_ref")
    artifact_hash = _clean_str(raw_hash, "artifact_hash", max_len=128)
    if not ARTIFACT_HASH_RE.match(artifact_hash):
        raise AgentGovernanceInvalid("artifact_hash must be a valid non-empty hex digest or artifact ref")
    raw_verdict = payload.get("verdict")
    if not isinstance(raw_verdict, str) or raw_verdict.strip().upper() not in VALID_VERDICTS:
        raise AgentGovernanceInvalid(f"verdict must be one of {', '.join(VALID_VERDICTS)}")
    verdict = raw_verdict.strip().upper()
    raw_summary = payload.get("summary") if payload.get("summary") is not None else payload.get("note")
    summary = _clean_str(raw_summary, "summary", max_len=1000)
    return {
        "reviewer_id": reviewer_id,
        "reviewer_family": reviewer_family,
        "artifact_hash": artifact_hash,
        "verdict": verdict,
        "summary": summary,
    }


def validate_channel_bindings_payload(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, dict):
        raise AgentGovernanceInvalid("body must be a JSON object")
    raw_channels = payload.get("channels")
    if not isinstance(raw_channels, list) or len(raw_channels) > 50:
        raise AgentGovernanceInvalid("channels must be a list of at most 50 bindings")
    cleaned: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for idx, entry in enumerate(raw_channels):
        if not isinstance(entry, dict):
            raise AgentGovernanceInvalid(f"channels[{idx}] must be an object")
        channel_type = _clean_str(entry.get("channel_type"), f"channels[{idx}].channel_type", max_len=64).lower()
        target = _clean_str(entry.get("target"), f"channels[{idx}].target", max_len=200)
        mode = _clean_str(entry.get("mode", "read_only"), f"channels[{idx}].mode", max_len=32).lower()
        if mode not in VALID_CHANNEL_MODES:
            raise AgentGovernanceInvalid(f"channels[{idx}].mode must be one of {', '.join(VALID_CHANNEL_MODES)}")
        enabled = entry.get("enabled", True)
        if not isinstance(enabled, bool):
            raise AgentGovernanceInvalid(f"channels[{idx}].enabled must be a boolean")
        key = (channel_type, target)
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(
            {
                "channel_type": channel_type,
                "target": target,
                "mode": mode,
                "enabled": enabled,
            }
        )
    return cleaned


def validate_stop_state_payload(payload: Any) -> str:
    if not isinstance(payload, dict):
        raise AgentGovernanceInvalid("body must be a JSON object")
    raw_state = payload.get("state")
    if not isinstance(raw_state, str):
        raise AgentGovernanceInvalid(f"state must be one of {', '.join(VALID_STOP_STATES)}")
    key = raw_state.strip().lower()
    if key not in _STOP_CANONICAL:
        raise AgentGovernanceInvalid(f"state must be one of {', '.join(VALID_STOP_STATES)}")
    return _STOP_CANONICAL[key]


def is_halting_state(state: str) -> bool:
    return state in _HALTING_STATES


def check_launch_allowed(
    store: Any,
    agent_id: str,
    *,
    domain: str | None = None,
) -> dict[str, Any] | None:
    """Return a structured rejection dict if governance blocks launching/dispatching ``agent_id``, else ``None``.

    Checks persisted stop state (``pause``, ``paused``, ``draining``, ``kill_all``, ``killed``, ``hard_kill``,
    ``quarantined`` -> HTTP ``409``) and ``hard_exclusion`` anti-resume rules (HTTP ``403``).
    Works with both SQLite ``AgentGovernanceStore`` and PostgreSQL ``PgAgentGovernanceStore``.
    """
    aid = validate_agent_id(agent_id)
    stop_info = store.get_stop_state(aid)
    state = str(stop_info.get("state") or "running")
    if is_halting_state(state):
        return {
            "status": 409,
            "error": "agent_stopped",
            "state": state,
            "agent_id": aid,
            "detail": f"agent {aid} is in state '{state}'; resume before launching",
        }
    anti_resume = store.list_anti_resume(aid)
    target_domain = domain.strip().lower() if isinstance(domain, str) and domain.strip() else None
    for item in anti_resume:
        if not item.get("hard_exclusion"):
            continue
        rule_domain = str(item.get("domain") or "").strip().lower()
        if target_domain is None or rule_domain in (target_domain, "*", "all"):
            rule = {
                "id": item.get("id"),
                "domain": item.get("domain"),
                "reason": item.get("reason"),
            }
            return {
                "status": 403,
                "error": "hard_exclusion",
                "rule": rule,
                "agent_id": aid,
                "detail": f"agent {aid} blocked by hard_exclusion rule '{item.get('domain')}': {item.get('reason')}",
            }
    return None


class AgentGovernanceStore:
    """SQLite-backed store for A11 agent governance data and audit events."""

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

    def _insert_event_locked(
        self,
        agent_id: str,
        event_type: str,
        detail: dict[str, Any],
        actor: str,
        recorded_at: str | None = None,
    ) -> dict[str, Any]:
        event_id = f"gov-{uuid.uuid4().hex[:16]}"
        ts = recorded_at or _utc_now()
        self._conn.execute(
            """
            INSERT INTO agent_governance_events (event_id, agent_id, event_type, detail_json, actor, recorded_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (event_id, agent_id, event_type, json.dumps(detail, sort_keys=True), actor, ts),
        )
        return {
            "event_id": event_id,
            "agent_id": agent_id,
            "event_type": event_type,
            "detail": detail,
            "actor": actor,
            "recorded_at": ts,
        }

    def record_event(
        self,
        agent_id: str,
        event_type: str,
        detail: dict[str, Any],
        *,
        actor: str = "system",
    ) -> dict[str, Any]:
        aid = validate_agent_id(agent_id)
        etype = _clean_str(event_type, "event_type", max_len=64)
        who = _clean_str(actor, "actor", max_len=128)
        with self._lock:
            with self._conn:
                return self._insert_event_locked(aid, etype, detail, who)

    def list_events(self, *, agent_id: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
        bounded = max(1, min(int(limit), 200))
        with self._lock:
            if agent_id is not None:
                aid = validate_agent_id(agent_id)
                rows = self._conn.execute(
                    """
                    SELECT event_id, agent_id, event_type, detail_json, actor, recorded_at
                    FROM agent_governance_events
                    WHERE agent_id = ?
                    ORDER BY recorded_at DESC, rowid DESC LIMIT ?
                    """,
                    (aid, bounded),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    """
                    SELECT event_id, agent_id, event_type, detail_json, actor, recorded_at
                    FROM agent_governance_events
                    ORDER BY recorded_at DESC, rowid DESC LIMIT ?
                    """,
                    (bounded,),
                ).fetchall()
        return [
            {
                "event_id": r["event_id"],
                "agent_id": r["agent_id"],
                "event_type": r["event_type"],
                "detail": json.loads(r["detail_json"]),
                "actor": r["actor"],
                "recorded_at": r["recorded_at"],
            }
            for r in rows
        ]

    # --- Anti-resume ---

    def list_anti_resume(self, agent_id: str) -> list[dict[str, Any]]:
        aid = validate_agent_id(agent_id)
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT id, agent_id, domain, reason, counter_check, hard_exclusion, created_by, created_at
                FROM agent_anti_resume
                WHERE agent_id = ?
                ORDER BY created_at DESC, rowid DESC
                """,
                (aid,),
            ).fetchall()
        return [
            {
                "id": r["id"],
                "agent_id": r["agent_id"],
                "domain": r["domain"],
                "failure_mode": r["domain"],
                "reason": r["reason"],
                "counter_check": r["counter_check"],
                "hard_exclusion": bool(r["hard_exclusion"]),
                "created_by": r["created_by"],
                "created_at": r["created_at"],
            }
            for r in rows
        ]

    def add_anti_resume(self, agent_id: str, payload: Any, *, actor: str = "operator") -> dict[str, Any]:
        aid = validate_agent_id(agent_id)
        clean = validate_anti_resume_payload(payload)
        who = _clean_str(actor, "actor", max_len=128)
        item_id = f"ar-{uuid.uuid4().hex[:16]}"
        created_at = _utc_now()
        with self._lock:
            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO agent_anti_resume (
                        id, agent_id, domain, reason, counter_check, hard_exclusion, created_by, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        item_id,
                        aid,
                        clean["domain"],
                        clean["reason"],
                        clean["counter_check"],
                        int(clean["hard_exclusion"]),
                        who,
                        created_at,
                    ),
                )
                self._insert_event_locked(
                    aid,
                    "anti_resume_added",
                    {"id": item_id, "domain": clean["domain"], "hard_exclusion": clean["hard_exclusion"]},
                    who,
                    created_at,
                )
        return {
            "id": item_id,
            "agent_id": aid,
            "domain": clean["domain"],
            "failure_mode": clean["domain"],
            "reason": clean["reason"],
            "counter_check": clean["counter_check"],
            "hard_exclusion": clean["hard_exclusion"],
            "created_by": who,
            "created_at": created_at,
        }

    # --- Peer reviews ---

    def list_peer_reviews(self, agent_id: str) -> list[dict[str, Any]]:
        aid = validate_agent_id(agent_id)
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT id, agent_id, reviewer_id, reviewer_family, artifact_hash, verdict, summary, created_at
                FROM agent_peer_reviews
                WHERE agent_id = ?
                ORDER BY created_at DESC, rowid DESC
                """,
                (aid,),
            ).fetchall()
        return [
            {
                "id": r["id"],
                "agent_id": r["agent_id"],
                "reviewer_id": r["reviewer_id"],
                "reviewer_family": r["reviewer_family"],
                "artifact_hash": r["artifact_hash"],
                "verdict": r["verdict"],
                "summary": r["summary"],
                "created_at": r["created_at"],
            }
            for r in rows
        ]

    def add_peer_review(self, agent_id: str, payload: Any, *, actor: str = "operator") -> dict[str, Any]:
        aid = validate_agent_id(agent_id)
        clean = validate_peer_review_payload(payload)
        who = _clean_str(actor, "actor", max_len=128)
        review_id = f"pr-{uuid.uuid4().hex[:16]}"
        created_at = _utc_now()
        with self._lock:
            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO agent_peer_reviews (
                        id, agent_id, reviewer_id, reviewer_family, artifact_hash, verdict, summary, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        review_id,
                        aid,
                        clean["reviewer_id"],
                        clean["reviewer_family"],
                        clean["artifact_hash"],
                        clean["verdict"],
                        clean["summary"],
                        created_at,
                    ),
                )
                self._insert_event_locked(
                    aid,
                    "peer_review_added",
                    {
                        "id": review_id,
                        "reviewer_id": clean["reviewer_id"],
                        "artifact_hash": clean["artifact_hash"],
                        "verdict": clean["verdict"],
                    },
                    who,
                    created_at,
                )
        return {
            "id": review_id,
            "agent_id": aid,
            "reviewer_id": clean["reviewer_id"],
            "reviewer_family": clean["reviewer_family"],
            "artifact_hash": clean["artifact_hash"],
            "verdict": clean["verdict"],
            "summary": clean["summary"],
            "created_at": created_at,
        }

    # --- Channel bindings ---

    def list_channels(self, agent_id: str) -> list[dict[str, Any]]:
        aid = validate_agent_id(agent_id)
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT agent_id, channel_type, target, mode, enabled, updated_at
                FROM agent_channel_bindings
                WHERE agent_id = ?
                ORDER BY channel_type ASC, target ASC
                """,
                (aid,),
            ).fetchall()
        return [
            {
                "agent_id": r["agent_id"],
                "channel_type": r["channel_type"],
                "target": r["target"],
                "mode": r["mode"],
                "enabled": bool(r["enabled"]),
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]

    def replace_channels(self, agent_id: str, payload: Any, *, actor: str = "operator") -> list[dict[str, Any]]:
        aid = validate_agent_id(agent_id)
        channels = validate_channel_bindings_payload(payload)
        who = _clean_str(actor, "actor", max_len=128)
        updated_at = _utc_now()
        with self._lock:
            with self._conn:
                self._conn.execute("DELETE FROM agent_channel_bindings WHERE agent_id = ?", (aid,))
                for ch in channels:
                    self._conn.execute(
                        """
                        INSERT INTO agent_channel_bindings (agent_id, channel_type, target, mode, enabled, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (aid, ch["channel_type"], ch["target"], ch["mode"], int(ch["enabled"]), updated_at),
                    )
                self._insert_event_locked(
                    aid,
                    "channels_updated",
                    {"count": len(channels)},
                    who,
                    updated_at,
                )
        return [
            {
                "agent_id": aid,
                "channel_type": ch["channel_type"],
                "target": ch["target"],
                "mode": ch["mode"],
                "enabled": ch["enabled"],
                "updated_at": updated_at,
            }
            for ch in channels
        ]

    # --- Emergency stop ---

    def get_stop_state(self, agent_id: str) -> dict[str, Any]:
        aid = validate_agent_id(agent_id)
        with self._lock:
            row = self._conn.execute(
                "SELECT agent_id, state, halted_boxes, updated_by, updated_at FROM agent_stop_states WHERE agent_id = ?",
                (aid,),
            ).fetchone()
        if row is None:
            return {"agent_id": aid, "state": "running", "halted_boxes": 0, "updated_by": None, "updated_at": None}
        return {
            "agent_id": row["agent_id"],
            "state": row["state"],
            "halted_boxes": int(row["halted_boxes"]),
            "updated_by": row["updated_by"],
            "updated_at": row["updated_at"],
        }

    def set_stop_state(
        self,
        agent_id: str,
        state: str,
        *,
        halted_boxes: int = 0,
        actor: str = "operator",
    ) -> dict[str, Any]:
        aid = validate_agent_id(agent_id)
        normalized = validate_stop_state_payload({"state": state})
        who = _clean_str(actor, "actor", max_len=128)
        recorded_at = _utc_now()
        halted = max(0, int(halted_boxes))
        with self._lock:
            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO agent_stop_states (agent_id, state, halted_boxes, updated_by, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(agent_id) DO UPDATE SET
                        state = excluded.state,
                        halted_boxes = excluded.halted_boxes,
                        updated_by = excluded.updated_by,
                        updated_at = excluded.updated_at
                    """,
                    (aid, normalized, halted, who, recorded_at),
                )
                ev = self._insert_event_locked(
                    aid,
                    "emergency_stop",
                    {"state": normalized, "halted_boxes": halted},
                    who,
                    recorded_at,
                )
        return {
            "agent_id": aid,
            "state": normalized,
            "halted_boxes": halted,
            "audit_id": ev["event_id"],
            "recorded_at": recorded_at,
        }
