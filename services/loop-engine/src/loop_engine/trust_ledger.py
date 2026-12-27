"""Typed reader and evaluator for the Central Hub Trust Ledger.

Uses Python standard library only so both ``loop-engine`` and ``hub-mcp``
can evaluate subsystem trust status without extra runtime dependencies.
"""

from __future__ import annotations

import copy
import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

VALID_STATUSES = frozenset({"TRUSTED", "STALE", "UNVERIFIED"})
REQUIRED_FIELDS = (
    "id",
    "status",
    "audited_at_utc",
    "ttl_hours",
    "proof_cmd",
    "last_exit_code",
    "provenance",
)
def _default_ledger_path() -> Path:
    """Locate ``docs/TRUSTED_LEDGER.json`` safely across repo and container layouts."""
    import os

    env_path = (
        os.environ.get("TRUSTED_LEDGER_PATH", "").strip()
        or os.environ.get("HUB_TRUST_LEDGER_PATH", "").strip()
    )
    if env_path:
        return Path(env_path)
    app_candidate = Path("/app/docs/TRUSTED_LEDGER.json")
    if app_candidate.is_file():
        return app_candidate
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "docs" / "TRUSTED_LEDGER.json"
        if candidate.is_file():
            return candidate
    if len(here.parents) > 4:
        return here.parents[4] / "docs" / "TRUSTED_LEDGER.json"
    return app_candidate


DEFAULT_LEDGER_PATH = _default_ledger_path()


@dataclass(frozen=True)
class SubsystemTrust:
    id: str
    recorded_status: str
    status: str
    audited_at_utc: str | None
    ttl_hours: float
    proof_cmd: str
    last_exit_code: int | None
    provenance: str
    age_hours: float | None
    is_expired: bool
    stale_reason: str | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "recorded_status": self.recorded_status,
            "status": self.status,
            "audited_at_utc": self.audited_at_utc,
            "ttl_hours": self.ttl_hours,
            "proof_cmd": self.proof_cmd,
            "last_exit_code": self.last_exit_code,
            "provenance": self.provenance,
            "age_hours": self.age_hours,
            "is_expired": self.is_expired,
            "stale_reason": self.stale_reason,
        }


@dataclass(frozen=True)
class LedgerEvaluation:
    evaluated_at_utc: str
    subsystems: tuple[SubsystemTrust, ...]
    counts: dict[str, int]
    stale_ids: tuple[str, ...]
    unverified_ids: tuple[str, ...]
    trusted_ids: tuple[str, ...]
    has_stale: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "evaluated_at_utc": self.evaluated_at_utc,
            "subsystems": [item.to_dict() for item in self.subsystems],
            "counts": dict(self.counts),
            "stale_ids": list(self.stale_ids),
            "unverified_ids": list(self.unverified_ids),
            "trusted_ids": list(self.trusted_ids),
            "has_stale": self.has_stale,
        }


def parse_utc(ts: str) -> datetime:
    """Parse an ISO-8601 UTC timestamp (``Z`` or ``+00:00``) to UTC datetime."""
    if not isinstance(ts, str) or not ts.strip():
        raise ValueError(f"Invalid UTC timestamp: {ts!r}")
    normalized = ts.strip()
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        raise ValueError(f"Timestamp must include timezone info: {ts!r}")
    return dt.astimezone(timezone.utc)


def format_utc(dt: datetime) -> str:
    """Format a datetime as ``YYYY-MM-DDTHH:MM:SSZ``."""
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def validate_ledger(data: dict[str, Any]) -> None:
    """Validate trust ledger structure and entry invariants."""
    if not isinstance(data, dict):
        raise ValueError("Ledger root must be a JSON object")

    subsystems = data.get("subsystems")
    if not isinstance(subsystems, list):
        raise ValueError("Ledger 'subsystems' must be a list")

    required_set = set(REQUIRED_FIELDS)
    seen_ids: set[str] = set()

    for idx, entry in enumerate(subsystems):
        if not isinstance(entry, dict):
            raise ValueError(f"subsystems[{idx}] must be an object")

        entry_keys = set(entry.keys())
        missing = required_set - entry_keys
        extra = entry_keys - required_set
        if missing:
            raise ValueError(f"subsystems[{idx}] missing required fields: {sorted(missing)}")
        if extra:
            raise ValueError(f"subsystems[{idx}] contains unexpected fields: {sorted(extra)}")

        sub_id = entry["id"]
        if not isinstance(sub_id, str) or not sub_id.strip():
            raise ValueError(f"subsystems[{idx}].id must be a non-empty string")
        if sub_id in seen_ids:
            raise ValueError(f"Duplicate subsystem id: {sub_id!r}")
        seen_ids.add(sub_id)

        status = entry["status"]
        if not isinstance(status, str) or status not in VALID_STATUSES:
            raise ValueError(f"subsystems[{sub_id}].status must be one of {sorted(VALID_STATUSES)}")

        ttl_hours = entry["ttl_hours"]
        if isinstance(ttl_hours, bool) or not isinstance(ttl_hours, (int, float)) or ttl_hours <= 0:
            raise ValueError(f"subsystems[{sub_id}].ttl_hours must be a positive number")

        proof_cmd = entry["proof_cmd"]
        if not isinstance(proof_cmd, str) or not proof_cmd.strip():
            raise ValueError(f"subsystems[{sub_id}].proof_cmd must be a non-empty string")

        provenance = entry["provenance"]
        if not isinstance(provenance, str) or not provenance.strip():
            raise ValueError(f"subsystems[{sub_id}].provenance must be a non-empty string")

        last_exit_code = entry["last_exit_code"]
        if last_exit_code is not None and (
            isinstance(last_exit_code, bool) or not isinstance(last_exit_code, int)
        ):
            raise ValueError(f"subsystems[{sub_id}].last_exit_code must be int or None")

        audited_at = entry["audited_at_utc"]
        if audited_at is None:
            if status == "TRUSTED":
                raise ValueError(f"subsystems[{sub_id}].audited_at_utc is required when status is TRUSTED")
        elif isinstance(audited_at, str):
            parse_utc(audited_at)
        else:
            raise ValueError(f"subsystems[{sub_id}].audited_at_utc must be ISO-8601 string or None")


def load_ledger(path: Path | str | None = None) -> dict[str, Any]:
    """Load and validate a trust ledger JSON file."""
    target = Path(path) if path is not None else DEFAULT_LEDGER_PATH
    with target.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    validate_ledger(data)
    return data


def evaluate_entry(entry: dict[str, Any], *, now: datetime | None = None) -> SubsystemTrust:
    """Evaluate a single validated ledger entry against TTL and exit-code rules."""
    current = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    recorded_status = str(entry["status"])
    audited_at = entry["audited_at_utc"]
    ttl_hours = float(entry["ttl_hours"])
    last_exit_code = entry["last_exit_code"]

    age_hours: float | None = None
    if audited_at is not None:
        audited_dt = parse_utc(audited_at)
        age_hours = (current - audited_dt).total_seconds() / 3600.0

    effective_status = recorded_status
    is_expired = False
    stale_reason: str | None = None

    if recorded_status == "TRUSTED":
        if audited_at is None:
            effective_status = "STALE"
            is_expired = True
            stale_reason = "missing audited_at_utc"
        elif last_exit_code != 0:
            effective_status = "STALE"
            is_expired = False
            stale_reason = f"last_exit_code={last_exit_code}"
        elif age_hours is not None and age_hours > ttl_hours:
            effective_status = "STALE"
            is_expired = True
            stale_reason = f"ttl expired ({age_hours:.2f}h > {ttl_hours}h)"
        else:
            effective_status = "TRUSTED"
            is_expired = False
            stale_reason = None
    elif recorded_status == "STALE":
        is_expired = age_hours is not None and age_hours > ttl_hours
        if is_expired and age_hours is not None:
            stale_reason = f"ttl expired ({age_hours:.2f}h > {ttl_hours}h)"
        elif last_exit_code not in (None, 0):
            stale_reason = f"last_exit_code={last_exit_code}"
    elif recorded_status == "UNVERIFIED":
        is_expired = False

    return SubsystemTrust(
        id=str(entry["id"]),
        recorded_status=recorded_status,
        status=effective_status,
        audited_at_utc=audited_at,
        ttl_hours=ttl_hours,
        proof_cmd=str(entry["proof_cmd"]),
        last_exit_code=last_exit_code,
        provenance=str(entry["provenance"]),
        age_hours=age_hours,
        is_expired=is_expired,
        stale_reason=stale_reason,
    )


def evaluate_ledger(ledger: dict[str, Any], *, now: datetime | None = None) -> LedgerEvaluation:
    """Validate and evaluate every subsystem in a trust ledger."""
    validate_ledger(ledger)
    current = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    results = tuple(evaluate_entry(entry, now=current) for entry in ledger["subsystems"])

    trusted_ids = tuple(item.id for item in results if item.status == "TRUSTED")
    stale_ids = tuple(item.id for item in results if item.status == "STALE")
    unverified_ids = tuple(item.id for item in results if item.status == "UNVERIFIED")
    counts = {
        "TRUSTED": len(trusted_ids),
        "STALE": len(stale_ids),
        "UNVERIFIED": len(unverified_ids),
        "total": len(results),
    }
    return LedgerEvaluation(
        evaluated_at_utc=format_utc(current),
        subsystems=results,
        counts=counts,
        stale_ids=stale_ids,
        unverified_ids=unverified_ids,
        trusted_ids=trusted_ids,
        has_stale=bool(stale_ids),
    )


def apply_staleness(
    ledger: dict[str, Any], *, now: datetime | None = None
) -> tuple[dict[str, Any], list[str]]:
    """Return a deep-copied ledger with expired/failed TRUSTED entries flipped to STALE."""
    validate_ledger(ledger)
    current = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    updated = copy.deepcopy(ledger)
    flipped_ids: list[str] = []

    for entry in updated["subsystems"]:
        evaluated = evaluate_entry(entry, now=current)
        if entry["status"] == "TRUSTED" and evaluated.status == "STALE":
            entry["status"] = "STALE"
            flipped_ids.append(entry["id"])

    if flipped_ids:
        updated["updated_at_utc"] = format_utc(current)

    return updated, flipped_ids


def get_subsystem_trust(
    subsystem_id: str,
    *,
    path: Path | str | None = None,
    now: datetime | None = None,
) -> SubsystemTrust | None:
    """Return evaluated trust for a single subsystem ID, or ``None`` if absent."""
    ledger = load_ledger(path)
    evaluation = evaluate_ledger(ledger, now=now)
    for item in evaluation.subsystems:
        if item.id == subsystem_id:
            return item
    return None


def summarize_trust(
    *,
    path: Path | str | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Return a compact JSON-serializable summary of ledger trust state."""
    ledger = load_ledger(path)
    evaluation = evaluate_ledger(ledger, now=now)
    return {
        "evaluated_at_utc": evaluation.evaluated_at_utc,
        "counts": dict(evaluation.counts),
        "has_stale": evaluation.has_stale,
        "stale_ids": list(evaluation.stale_ids),
        "unverified_ids": list(evaluation.unverified_ids),
        "trusted_ids": list(evaluation.trusted_ids),
    }
