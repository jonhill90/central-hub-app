"""Pure-stdlib store for latest per-pack live telemetry pushed by workstation bridges.

Design guarantees:
- Pure Python standard library only (zero extra dependencies).
- Thread-safe in-memory store with optional atomic JSON persistence (``HUB_PACK_TELEMETRY_PATH``).
- TTL expiration (default 300s, configurable via ``HUB_PACK_TELEMETRY_TTL_SECONDS``) so stale
  snapshots never masquerade as live data.
- Secret/email scrubbing on all stored text fields via ``agy_adapter.scrub_text``.
- No PostgreSQL schema migration required.
"""

from __future__ import annotations

import datetime
import json
import os
import re
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

from .agy_adapter import scrub_text
from .pack_probes import _scrub_private_refs

TELEMETRY_PATH_ENV = "HUB_PACK_TELEMETRY_PATH"
TELEMETRY_TTL_ENV = "HUB_PACK_TELEMETRY_TTL_SECONDS"
DEFAULT_TTL_SECONDS = 300.0
ALLOWED_STATUSES = frozenset({
    "auth_needed",
    "live",
    "degraded",
    "offline",
    "unconfigured",
    "not_configured",
    "remote_probe",
    "cluster_side",
})
ALLOWED_TONES = frozenset({"ok", "warn", "error", "muted"})
PACK_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
WORKER_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
_PRIVATE_HOST_SUFFIX_RE = re.compile(r"\.(?:internal|local|lan|ts\.net|home\.arpa)\.?$", re.I)
MAX_PACKS = 64
MAX_METRICS = 12
MAX_ITEMS = 25
MAX_TEXT = 240
MAX_LABEL = 64


class PackTelemetryError(ValueError):
    """Raised when a pack telemetry payload fails validation."""


def _iso_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def _clean_text(value: Any, limit: int = MAX_TEXT) -> str:
    raw = str(value) if value is not None else ""
    cleaned = _scrub_private_refs(scrub_text(" ".join(raw.split())))
    return cleaned[:limit]


def _sanitize_value(value: Any, depth: int = 0) -> Any:
    if depth > 3:
        return None
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return _clean_text(value, MAX_TEXT)
    if isinstance(value, list):
        return [_sanitize_value(item, depth + 1) for item in value[:MAX_ITEMS]]
    if isinstance(value, dict):
        return {
            _clean_text(k, MAX_LABEL): _sanitize_value(v, depth + 1)
            for k, v in list(value.items())[:16]
        }
    return _clean_text(value, MAX_TEXT)


def _normalize_pack_entry(pack_id: str, raw: Any, *, worker_id: str, collected_at: str) -> dict[str, Any]:
    if not isinstance(pack_id, str) or not PACK_ID_RE.fullmatch(pack_id):
        raise PackTelemetryError(f"invalid pack_id: {pack_id!r}")
    if not isinstance(raw, dict):
        raise PackTelemetryError(f"telemetry entry for {pack_id} must be an object")
    status_raw = raw.get("status", "unconfigured")
    if status_raw == "ok":
        status_raw = "live"
    unknown_status_note = ""
    if not isinstance(status_raw, str) or status_raw not in ALLOWED_STATUSES:
        unknown_status_note = f" (unknown status: {_clean_text(status_raw, 32)})"
        status = "degraded"
    else:
        status = status_raw
    latency_raw = raw.get("latency_ms", 0)
    if isinstance(latency_raw, bool) or not isinstance(latency_raw, (int, float)) or latency_raw < 0:
        raise PackTelemetryError(f"invalid latency_ms for {pack_id}")
    metrics_raw = raw.get("metrics", [])
    if not isinstance(metrics_raw, list):
        raise PackTelemetryError(f"metrics for {pack_id} must be a list")
    metrics: list[dict[str, str]] = []
    for entry in metrics_raw[:MAX_METRICS]:
        if not isinstance(entry, dict):
            continue
        tone = str(entry.get("tone", "muted"))
        if tone not in ALLOWED_TONES:
            tone = "muted"
        metrics.append({
            "label": _clean_text(entry.get("label", ""), MAX_LABEL),
            "value": _clean_text(entry.get("value", ""), MAX_LABEL),
            "tone": tone,
        })
    items_raw = raw.get("items", [])
    if not isinstance(items_raw, list):
        raise PackTelemetryError(f"items for {pack_id} must be a list")
    items = [_sanitize_value(item) for item in items_raw[:MAX_ITEMS]]
    records_raw = raw.get("records")
    records = [_sanitize_value(item) for item in records_raw[:MAX_ITEMS]] if isinstance(records_raw, list) else []
    events_raw = raw.get("events")
    events = [_sanitize_value(item) for item in events_raw[:MAX_ITEMS]] if isinstance(events_raw, list) else []
    checked_at = raw.get("checked_at")
    checked_at_str = _clean_text(checked_at, 64) if isinstance(checked_at, str) and checked_at.strip() else collected_at
    entry: dict[str, Any] = {
        "pack_id": pack_id,
        "status": status,
        "checked_at": checked_at_str,
        "updated_at": checked_at_str,
        "latency_ms": int(latency_raw),
        "summary": _clean_text(f"{raw.get('summary', '')}{unknown_status_note}", MAX_TEXT),
        "metrics": metrics,
        "items": items,
        "records": records,
        "events": events,
        "worker_id": worker_id,
        "source": "workstation-probe",
    }
    if isinstance(raw.get("session_active"), bool):
        entry["session_active"] = raw["session_active"]
    if isinstance(raw.get("active"), bool):
        entry["active"] = raw["active"]
    if isinstance(raw.get("cli_ready"), bool):
        entry["cli_ready"] = raw["cli_ready"]
    if isinstance(raw.get("service_live"), bool):
        entry["service_live"] = raw["service_live"]
    if isinstance(raw.get("mode"), str) and raw["mode"].strip():
        entry["mode"] = _clean_text(raw["mode"], 32)
    if isinstance(raw.get("sessions"), list):
        entry["sessions"] = [_sanitize_value(item) for item in raw["sessions"][:MAX_ITEMS]]
    if isinstance(raw.get("embed_url"), str) and raw["embed_url"].strip():
        entry["embed_url"] = _clean_text(raw["embed_url"], MAX_TEXT)
    return entry


def _resolve_ttl(ttl_seconds: float | None) -> float:
    if ttl_seconds is not None:
        return max(1.0, float(ttl_seconds))
    env = os.environ.get(TELEMETRY_TTL_ENV)
    if env:
        try:
            return max(1.0, float(env))
        except ValueError:
            return DEFAULT_TTL_SECONDS
    return DEFAULT_TTL_SECONDS


class PackTelemetryStore:
    """Thread-safe store keeping the latest TTL-bounded live probe snapshot per pack."""

    def __init__(
        self,
        *,
        path: str | Path | None = None,
        ttl_seconds: float | None = None,
        clock: Any = time.time,
    ) -> None:
        env_path = os.environ.get(TELEMETRY_PATH_ENV) if path is None else str(path)
        self._path: Path | None = Path(env_path) if env_path else None
        self._ttl_seconds = _resolve_ttl(ttl_seconds)
        self._clock = clock
        self._lock = threading.Lock()
        self._entries: dict[str, tuple[float, dict[str, Any]]] = {}
        if self._path is not None:
            self._load()

    def _load(self) -> None:
        assert self._path is not None
        if not self._path.is_file():
            return
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(data, dict):
            return
        loaded: dict[str, tuple[float, dict[str, Any]]] = {}
        for pack_id, record in data.items():
            if not isinstance(record, dict):
                continue
            received_at = record.get("received_at")
            entry = record.get("telemetry")
            if isinstance(received_at, (int, float)) and isinstance(entry, dict) and PACK_ID_RE.fullmatch(pack_id):
                sanitized_entry = dict(entry)
                if "worker_id" in sanitized_entry:
                    sanitized_entry["worker_id"] = _scrub_private_refs(str(sanitized_entry["worker_id"]))
                loaded[pack_id] = (float(received_at), sanitized_entry)
        self._entries = loaded

    def _save_locked(self) -> None:
        if self._path is None:
            return
        self._path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            pack_id: {"received_at": received_at, "telemetry": entry}
            for pack_id, (received_at, entry) in self._entries.items()
        }
        fd, tmp_name = tempfile.mkstemp(prefix=".pack-telemetry-", suffix=".json", dir=str(self._path.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(payload, handle, separators=(",", ":"))
            os.replace(tmp_name, self._path)
        except OSError:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass

    def record_snapshot(self, payload: Any) -> dict[str, Any]:
        """Validate, scrub, and store a workstation telemetry snapshot."""
        if not isinstance(payload, dict):
            raise PackTelemetryError("payload must be a JSON object")
        worker_id = payload.get("worker_id")
        if not isinstance(worker_id, str) or not WORKER_ID_RE.fullmatch(worker_id):
            raise PackTelemetryError("worker_id is 1 to 64 lower-case letters, digits, '.', '_' or '-'")
        if _PRIVATE_HOST_SUFFIX_RE.search(worker_id):
            raise PackTelemetryError("worker_id must not be a private hostname")
        collected_raw = payload.get("collected_at")
        collected_at = _clean_text(collected_raw, 64) if isinstance(collected_raw, str) and collected_raw.strip() else _iso_now()
        packs_raw = payload.get("packs")
        normalized: list[dict[str, Any]] = []
        if isinstance(packs_raw, list):
            if len(packs_raw) > MAX_PACKS:
                raise PackTelemetryError(f"packs holds at most {MAX_PACKS} entries")
            for item in packs_raw:
                if not isinstance(item, dict) or "pack_id" not in item:
                    raise PackTelemetryError("each pack telemetry entry must be an object with pack_id")
                normalized.append(
                    _normalize_pack_entry(str(item["pack_id"]), item, worker_id=worker_id, collected_at=collected_at)
                )
        elif isinstance(packs_raw, dict):
            if len(packs_raw) > MAX_PACKS:
                raise PackTelemetryError(f"packs holds at most {MAX_PACKS} entries")
            for pack_id, item in packs_raw.items():
                normalized.append(
                    _normalize_pack_entry(str(pack_id), item, worker_id=worker_id, collected_at=collected_at)
                )
        else:
            raise PackTelemetryError("packs must be a list or object")

        now = float(self._clock())
        with self._lock:
            self._prune_expired_locked(now)
            for entry in normalized:
                self._entries[entry["pack_id"]] = (now, entry)
            self._save_locked()

        return {
            "accepted": len(normalized),
            "worker_id": worker_id,
            "collected_at": collected_at,
            "pack_ids": [entry["pack_id"] for entry in normalized],
            "ttl_seconds": int(self._ttl_seconds),
        }

    def _prune_expired_locked(self, now: float) -> None:
        expired = [pid for pid, (ts, _entry) in self._entries.items() if now - ts > self._ttl_seconds]
        for pid in expired:
            del self._entries[pid]

    def get_pack_telemetry(self, pack_id: str) -> dict[str, Any] | None:
        """Return fresh live telemetry for ``pack_id``, or ``None`` if absent or expired."""
        now = float(self._clock())
        with self._lock:
            record = self._entries.get(pack_id)
            if record is None:
                return None
            received_at, entry = record
            age = max(0, int(now - received_at))
            if now - received_at > self._ttl_seconds:
                del self._entries[pack_id]
                self._save_locked()
                return None
            safe_entry = dict(entry)
            if "worker_id" in safe_entry:
                safe_entry["worker_id"] = _scrub_private_refs(str(safe_entry["worker_id"]))
            ttl_sec = int(self._ttl_seconds)
            try:
                expires_at: str | None = datetime.datetime.fromtimestamp(
                    received_at + self._ttl_seconds, tz=datetime.timezone.utc
                ).isoformat().replace("+00:00", "Z")
            except (OverflowError, OSError, ValueError):
                expires_at = None
            updated_at = safe_entry.get("updated_at") or safe_entry.get("checked_at")
            return {
                **safe_entry,
                "age_seconds": age,
                "ttl_seconds": ttl_sec,
                "updated_at": updated_at,
                "expires_at": expires_at,
                "stale": False,
                "fresh": True,
            }

    def snapshot_all(self) -> dict[str, dict[str, Any]]:
        """Return all fresh live telemetry snapshots keyed by ``pack_id``."""
        now = float(self._clock())
        with self._lock:
            self._prune_expired_locked(now)
            return {
                pack_id: {
                    **{
                        **entry,
                        **({"worker_id": _scrub_private_refs(str(entry["worker_id"]))} if "worker_id" in entry else {}),
                    },
                    "age_seconds": max(0, int(now - ts)),
                    "fresh": True,
                }
                for pack_id, (ts, entry) in self._entries.items()
            }
