"""Taste & Constraint Ledger (``preferences.yaml`` -> SQLite projection) and Visual A/B Decision Cards.

Pure Python stdlib + SQLite (WAL mode). Reads and writes ``preferences.yaml`` without requiring
external YAML libraries so it runs in minimal worker and container environments.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import tempfile
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

try:
    import yaml as _pyyaml  # type: ignore[import-untyped]
except ImportError:  # pragma: no cover - stdlib fallback always works
    _pyyaml = None

PREFERENCES_PATH_ENV = "HUB_PREFERENCES_PATH"
PREFERENCES_DB_ENV = "HUB_PREFERENCES_DB_PATH"
COMPILED_SLICE_MAX_BYTES = 2048
DEFAULT_TTL_DAYS = 30
VALID_BUCKETS = ("likes", "dislikes", "active_constraints", "retired_constraints")
VALID_DECISIONS = ("approve_a", "approve_b", "reject")
_ID_SAFE_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS loop_preferences (
    id TEXT PRIMARY KEY,
    bucket TEXT NOT NULL,
    text TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'global',
    last_triggered_at TEXT,
    ttl_days INTEGER NOT NULL DEFAULT 30,
    created_at TEXT,
    retired_at TEXT,
    reason TEXT,
    element TEXT,
    route TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop_decision_cards (
    card_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    context TEXT NOT NULL,
    option_a_json TEXT NOT NULL,
    option_b_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    decision TEXT,
    rationale TEXT,
    decided_by TEXT,
    created_at TEXT NOT NULL,
    decided_at TEXT
);
"""

_SEED_DECISION_CARDS: tuple[dict[str, Any], ...] = (
    {
        "card_id": "card-studio-density",
        "title": "Studio Layout Density",
        "context": "Choose the default information density for Studio Mode control cards on desktop viewports.",
        "option_a": {
            "label": "Compact Grid",
            "summary": "Show 3 cards per row with tighter padding to fit more telemetry above the fold.",
            "tradeoffs": {"cost": "$0", "risk": "Low", "speed": "Fast scan"},
        },
        "option_b": {
            "label": "Spacious Split",
            "summary": "Show 2 wider cards per row with expanded rationale and inline trade-off bars.",
            "tradeoffs": {"cost": "$0", "risk": "Low", "speed": "More scroll"},
        },
    },
    {
        "card_id": "card-worker-dispatch",
        "title": "Worker Dispatch Default",
        "context": "Select the default routing preference when queuing routine background harness jobs.",
        "option_a": {
            "label": "Outbound Pull Worker",
            "summary": "Dispatch through registered outbound-polling workstation workers with zero inbound ports.",
            "tradeoffs": {"cost": "$0", "risk": "Minimal", "speed": "Poll interval"},
        },
        "option_b": {
            "label": "Local Loopback Only",
            "summary": "Restrict dispatches to loopback-connected sessions on the same host only.",
            "tradeoffs": {"cost": "$0", "risk": "Minimal", "speed": "Immediate"},
        },
    },
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts or not isinstance(ts, str):
        return None
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _default_preferences_path() -> Path:
    env_path = os.environ.get(PREFERENCES_PATH_ENV)
    if env_path:
        return Path(env_path)
    # Repo root relative to services/loop-engine/src/loop_engine/preferences.py
    # Safe on shallow container paths (e.g. /app/src/loop_engine/preferences.py).
    here = Path(__file__).resolve()
    if len(here.parents) > 4:
        repo_root_candidate = here.parents[4] / "preferences.yaml"
        if repo_root_candidate.is_file():
            return repo_root_candidate
    for parent in reversed(here.parents):
        candidate = parent / "preferences.yaml"
        if candidate.is_file():
            return candidate
    if len(here.parents) > 4:
        return here.parents[4] / "preferences.yaml"
    return Path("/app/preferences.yaml")


def _default_db_path(pref_path: Path) -> Path:
    env_db = os.environ.get(PREFERENCES_DB_ENV)
    if env_db:
        return Path(env_db)
    return pref_path.parent / ".loop-preferences.sqlite"


def _unquote(val: str) -> str:
    val = val.strip()
    if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
        inner = val[1:-1]
        if val[0] == '"':
            return inner.replace('\\"', '"').replace("\\\\", "\\")
        return inner.replace("''", "'")
    return val


def _minimal_yaml_load(raw: str) -> dict[str, Any]:
    """Minimal stdlib parser for the flat structured ``preferences.yaml`` schema."""
    data: dict[str, Any] = {
        "schema_version": 1,
        "updated_at": _utc_now(),
        "likes": [],
        "dislikes": [],
        "active_constraints": [],
        "retired_constraints": [],
    }
    current_bucket: str | None = None
    current_item: dict[str, Any] | None = None
    for raw_line in raw.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(raw_line) - len(raw_line.lstrip(" "))
        if indent == 0 and ":" in stripped:
            key, val = stripped.split(":", 1)
            key = key.strip()
            val = val.strip()
            if key in VALID_BUCKETS:
                current_bucket = key
                current_item = None
            else:
                current_bucket = None
                current_item = None
                if key == "schema_version":
                    try:
                        data[key] = int(val)
                    except ValueError:
                        data[key] = 1
                elif val:
                    data[key] = _unquote(val)
        elif current_bucket is not None and stripped.startswith("- "):
            current_item = {}
            data[current_bucket].append(current_item)
            rest = stripped[2:].strip()
            if ":" in rest:
                k, v = rest.split(":", 1)
                current_item[k.strip()] = _coerce_scalar(v.strip())
        elif current_bucket is not None and current_item is not None and ":" in stripped:
            k, v = stripped.split(":", 1)
            current_item[k.strip()] = _coerce_scalar(v.strip())
    return data


def _coerce_scalar(val: str) -> Any:
    u = _unquote(val)
    if re.fullmatch(r"-?\d+", u):
        return int(u)
    return u


def _yaml_quote(val: str) -> str:
    escaped = val.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")
    return f'"{escaped}"'


def _dump_preferences_yaml(data: dict[str, Any]) -> str:
    if _pyyaml is not None:
        return str(_pyyaml.safe_dump(data, sort_keys=False, allow_unicode=True))
    lines: list[str] = [
        f"schema_version: {int(data.get('schema_version', 1))}",
        f"updated_at: {_yaml_quote(str(data.get('updated_at', _utc_now())))}",
        "",
    ]
    for bucket in VALID_BUCKETS:
        items = data.get(bucket) or []
        if not items:
            lines.append(f"{bucket}: []")
            lines.append("")
            continue
        lines.append(f"{bucket}:")
        for item in items:
            first = True
            for k, v in item.items():
                if v is None:
                    continue
                rendered = str(v) if isinstance(v, (int, float)) else _yaml_quote(str(v))
                prefix = "  - " if first else "    "
                lines.append(f"{prefix}{k}: {rendered}")
                first = False
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def _load_yaml_file(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {
            "schema_version": 1,
            "updated_at": _utc_now(),
            "likes": [],
            "dislikes": [],
            "active_constraints": [],
            "retired_constraints": [],
        }
    raw = path.read_text(encoding="utf-8")
    if _pyyaml is not None:
        loaded = _pyyaml.safe_load(raw)
        if isinstance(loaded, dict):
            for b in VALID_BUCKETS:
                loaded.setdefault(b, [])
            return loaded
    return _minimal_yaml_load(raw)


def _atomic_write_yaml(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    content = _dump_preferences_yaml(data)
    fd, tmp_name = tempfile.mkstemp(prefix=".prefs-", suffix=".yaml", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(content)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _enrich_constraint(item: dict[str, Any], now: datetime) -> dict[str, Any]:
    ttl_days = item.get("ttl_days", DEFAULT_TTL_DAYS)
    try:
        ttl_days = max(1, int(ttl_days))
    except (TypeError, ValueError):
        ttl_days = DEFAULT_TTL_DAYS
    last_triggered = item.get("last_triggered_at") or item.get("created_at")
    dt = _parse_iso(last_triggered)
    age_days = max(0, int((now - dt).total_seconds() // 86400)) if dt else 0
    return {
        **item,
        "rule": str(item.get("rule") or item.get("text") or ""),
        "scope": str(item.get("scope") or "global"),
        "ttl_days": ttl_days,
        "last_triggered_at": last_triggered,
        "age_days": age_days,
        "stale": age_days > ttl_days,
    }


def compile_preferences_slice(
    likes: list[dict[str, Any]],
    dislikes: list[dict[str, Any]],
    active_constraints: list[dict[str, Any]],
    *,
    max_bytes: int = COMPILED_SLICE_MAX_BYTES,
) -> tuple[str, int]:
    """Compile a deterministic UTF-8 prompt context slice capped strictly at ``max_bytes``."""
    lines: list[str] = ["# Operator Preferences & Active Constraints"]

    def _append_section(title: str, entries: list[str]) -> None:
        if not entries:
            return
        header = f"\n## {title}"
        candidate = "\n".join(lines) + header + "\n"
        if len(candidate.encode("utf-8")) > max_bytes:
            return
        lines.append(header)
        for entry in entries:
            next_text = "\n".join(lines + [entry])
            if len(next_text.encode("utf-8")) > max_bytes:
                break
            lines.append(entry)

    # Active constraints first (highest priority, fresh before stale).
    sorted_constraints = sorted(
        active_constraints,
        key=lambda c: (bool(c.get("stale")), str(c.get("id", ""))),
    )
    _append_section(
        "Active Constraints",
        [f"- [{c.get('scope', 'global')}] {c.get('rule', '')}" for c in sorted_constraints],
    )
    _append_section(
        "Likes",
        [f"- [{i.get('scope', 'global')}] {i.get('text', '')}" for i in likes],
    )
    _append_section(
        "Dislikes",
        [f"- [{i.get('scope', 'global')}] {i.get('text', '')}" for i in dislikes],
    )

    compiled = "\n".join(lines)
    encoded = compiled.encode("utf-8")
    if len(encoded) > max_bytes:
        compiled = encoded[:max_bytes].decode("utf-8", errors="ignore").rstrip()
        encoded = compiled.encode("utf-8")
    return compiled, len(encoded)


class PreferencesStore:
    """Thread-safe SQLite projection backed by ``preferences.yaml``."""

    def __init__(self, yaml_path: str | Path | None = None, db_path: str | Path | None = None) -> None:
        self.yaml_path = Path(yaml_path) if yaml_path is not None else _default_preferences_path()
        self.db_path = Path(db_path) if db_path is not None else _default_db_path(self.yaml_path)
        self._lock = threading.Lock()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False, isolation_level=None)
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
        self._sync_from_yaml()
        if os.environ.get("HUB_DEMO_SEED") == "1":
            self._seed_decision_cards()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _sync_from_yaml(self) -> None:
        data = _load_yaml_file(self.yaml_path)
        now_iso = _utc_now()
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                self._conn.execute("DELETE FROM loop_preferences")
                for bucket in VALID_BUCKETS:
                    for item in data.get(bucket) or []:
                        if not isinstance(item, dict):
                            continue
                        item_id = str(item.get("id") or f"{bucket[:4]}-{uuid.uuid4().hex[:8]}")
                        text = str(item.get("rule") if "constraints" in bucket else item.get("text") or item.get("rule") or "")
                        self._conn.execute(
                            """
                            INSERT OR REPLACE INTO loop_preferences
                            (id, bucket, text, scope, last_triggered_at, ttl_days, created_at, retired_at, reason, element, route, updated_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                item_id,
                                bucket,
                                text,
                                str(item.get("scope") or "global"),
                                item.get("last_triggered_at"),
                                int(item.get("ttl_days") or DEFAULT_TTL_DAYS),
                                item.get("created_at") or now_iso,
                                item.get("retired_at"),
                                item.get("reason"),
                                item.get("element"),
                                item.get("route"),
                                now_iso,
                            ),
                        )
                self._conn.execute("COMMIT")
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

    def _persist_to_yaml(self) -> None:
        rows = self._conn.execute("SELECT * FROM loop_preferences ORDER BY rowid ASC").fetchall()
        out: dict[str, Any] = {
            "schema_version": 1,
            "updated_at": _utc_now(),
            "likes": [],
            "dislikes": [],
            "active_constraints": [],
            "retired_constraints": [],
        }
        for row in rows:
            bucket = row["bucket"]
            if bucket in ("likes", "dislikes"):
                entry: dict[str, Any] = {
                    "id": row["id"],
                    "text": row["text"],
                    "scope": row["scope"],
                    "created_at": row["created_at"],
                }
                if row["element"]:
                    entry["element"] = row["element"]
                if row["route"]:
                    entry["route"] = row["route"]
            elif bucket == "active_constraints":
                entry = {
                    "id": row["id"],
                    "rule": row["text"],
                    "scope": row["scope"],
                    "last_triggered_at": row["last_triggered_at"],
                    "ttl_days": row["ttl_days"],
                }
            else:
                entry = {
                    "id": row["id"],
                    "rule": row["text"],
                    "scope": row["scope"],
                    "last_triggered_at": row["last_triggered_at"],
                    "ttl_days": row["ttl_days"],
                    "retired_at": row["retired_at"],
                }
                if row["reason"]:
                    entry["reason"] = row["reason"]
            out[bucket].append(entry)
        _atomic_write_yaml(self.yaml_path, out)

    def _seed_decision_cards(self) -> None:
        now_iso = _utc_now()
        with self._lock:
            count = self._conn.execute("SELECT COUNT(*) FROM loop_decision_cards").fetchone()[0]
            if count > 0:
                return
            for card in _SEED_DECISION_CARDS:
                self._conn.execute(
                    """
                    INSERT OR IGNORE INTO loop_decision_cards
                    (card_id, title, context, option_a_json, option_b_json, status, created_at)
                    VALUES (?, ?, ?, ?, ?, 'pending', ?)
                    """,
                    (
                        card["card_id"],
                        card["title"],
                        card["context"],
                        json.dumps(card["option_a"]),
                        json.dumps(card["option_b"]),
                        now_iso,
                    ),
                )

    def get_payload(self) -> dict[str, Any]:
        now = datetime.now(timezone.utc)
        with self._lock:
            rows = self._conn.execute("SELECT * FROM loop_preferences ORDER BY rowid ASC").fetchall()
        likes: list[dict[str, Any]] = []
        dislikes: list[dict[str, Any]] = []
        active_constraints: list[dict[str, Any]] = []
        retired_constraints: list[dict[str, Any]] = []
        for row in rows:
            bucket = row["bucket"]
            if bucket == "likes":
                likes.append({
                    "id": row["id"],
                    "text": row["text"],
                    "scope": row["scope"],
                    "created_at": row["created_at"],
                    "element": row["element"],
                    "route": row["route"],
                })
            elif bucket == "dislikes":
                dislikes.append({
                    "id": row["id"],
                    "text": row["text"],
                    "scope": row["scope"],
                    "created_at": row["created_at"],
                    "element": row["element"],
                    "route": row["route"],
                })
            elif bucket == "active_constraints":
                active_constraints.append(_enrich_constraint({
                    "id": row["id"],
                    "rule": row["text"],
                    "scope": row["scope"],
                    "last_triggered_at": row["last_triggered_at"],
                    "ttl_days": row["ttl_days"],
                }, now))
            elif bucket == "retired_constraints":
                retired_constraints.append({
                    "id": row["id"],
                    "rule": row["text"],
                    "scope": row["scope"],
                    "last_triggered_at": row["last_triggered_at"],
                    "ttl_days": row["ttl_days"],
                    "retired_at": row["retired_at"],
                    "reason": row["reason"],
                })
        compiled_slice, compiled_bytes = compile_preferences_slice(likes, dislikes, active_constraints)
        stale_count = sum(1 for c in active_constraints if c.get("stale"))
        return {
            "source": str(self.yaml_path.name),
            "schema_version": 1,
            "likes": likes,
            "dislikes": dislikes,
            "active_constraints": active_constraints,
            "retired_constraints": retired_constraints,
            "compiled_slice": compiled_slice,
            "compiled_slice_bytes": compiled_bytes,
            "stale_count": stale_count,
        }

    def get_ontology_projection(
        self,
        *,
        actor: str = "owner",
        default_recorded_at: str | None = None,
    ) -> dict[str, Any]:
        """Project stored preferences into Living Knowledge Graph nodes and provenance edges."""
        from .taste_ontology import project_preferences_to_graph

        payload = self.get_payload()
        projection = project_preferences_to_graph(
            payload,
            actor=actor,
            default_recorded_at=default_recorded_at,
        )
        return {
            "source": payload["source"],
            "schema_version": payload["schema_version"],
            **projection,
        }

    def upsert_item(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("body must be a JSON object")
        vote = payload.get("vote")
        if vote is not None:
            if vote not in ("keep", "never_again"):
                raise ValueError("vote must be 'keep' or 'never_again'")
            if payload.get("as_constraint"):
                bucket = "active_constraints"
            else:
                bucket = "likes" if vote == "keep" else "dislikes"
        else:
            bucket = str(payload.get("bucket") or "")
            if bucket not in VALID_BUCKETS:
                raise ValueError(f"bucket must be one of {', '.join(VALID_BUCKETS)}")

        raw_text = (
            (payload.get("rule") or payload.get("text"))
            if "constraints" in bucket
            else (payload.get("text") or payload.get("rule"))
        )
        text = str(raw_text or "").strip()
        if not text:
            raise ValueError("text or rule must be a non-empty string")
        if len(text) > 1000:
            raise ValueError("text or rule must be <= 1000 characters")

        scope = str(payload.get("scope") or "global").strip() or "global"
        if len(scope) > 64:
            raise ValueError("scope must be <= 64 characters")

        ttl_provided = "ttl_days" in payload and payload.get("ttl_days") is not None
        ttl_days = payload.get("ttl_days") if ttl_provided else DEFAULT_TTL_DAYS
        try:
            ttl_days = max(1, min(3650, int(ttl_days)))
        except (TypeError, ValueError) as exc:
            raise ValueError("ttl_days must be an integer") from exc

        item_id = payload.get("id")
        if item_id is not None:
            item_id = str(item_id).strip()
            if not _ID_SAFE_RE.fullmatch(item_id):
                raise ValueError("invalid id format")
        else:
            prefix = "constraint" if "constraints" in bucket else bucket.rstrip("s")
            item_id = f"{prefix}-{uuid.uuid4().hex[:8]}"

        element = str(payload.get("element")).strip()[:128] if payload.get("element") else None
        route = str(payload.get("route")).strip()[:128] if payload.get("route") else None
        now_iso = _utc_now()
        last_triggered = now_iso if bucket == "active_constraints" else None
        retired_at = now_iso if bucket == "retired_constraints" else None

        with self._lock:
            self._conn.execute("BEGIN")
            try:
                self._conn.execute(
                    """
                    INSERT INTO loop_preferences
                    (id, bucket, text, scope, last_triggered_at, ttl_days, created_at, retired_at, reason, element, route, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        bucket=excluded.bucket,
                        text=excluded.text,
                        scope=excluded.scope,
                        last_triggered_at=COALESCE(excluded.last_triggered_at, loop_preferences.last_triggered_at),
                        ttl_days=CASE WHEN ? THEN excluded.ttl_days ELSE loop_preferences.ttl_days END,
                        retired_at=excluded.retired_at,
                        element=COALESCE(excluded.element, loop_preferences.element),
                        route=COALESCE(excluded.route, loop_preferences.route),
                        updated_at=excluded.updated_at
                    """,
                    (item_id, bucket, text, scope, last_triggered, ttl_days, now_iso, retired_at, payload.get("reason"), element, route, now_iso, 1 if ttl_provided else 0),
                )
                self._persist_to_yaml()
                self._conn.execute("COMMIT")
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

        res = self.get_payload()
        item = next(
            (i for i in res[bucket] if i["id"] == item_id),
            {"id": item_id, "bucket": bucket, "text": text, "scope": scope},
        )
        return {**res, "item": item}

    def retire(self, item_id: str, reason: str | None = None) -> dict[str, Any] | None:
        now_iso = _utc_now()
        with self._lock:
            row = self._conn.execute("SELECT * FROM loop_preferences WHERE id = ?", (item_id,)).fetchone()
            if row is None:
                return None
            self._conn.execute("BEGIN")
            try:
                self._conn.execute(
                    """
                    UPDATE loop_preferences
                    SET bucket = 'retired_constraints', retired_at = ?, reason = COALESCE(?, reason), updated_at = ?
                    WHERE id = ?
                    """,
                    (now_iso, reason, now_iso, item_id),
                )
                self._persist_to_yaml()
                self._conn.execute("COMMIT")
            except Exception:
                self._conn.execute("ROLLBACK")
                raise
        return self.get_payload()

    def restore(self, item_id: str) -> dict[str, Any] | None:
        now_iso = _utc_now()
        with self._lock:
            row = self._conn.execute("SELECT * FROM loop_preferences WHERE id = ?", (item_id,)).fetchone()
            if row is None:
                return None
            self._conn.execute("BEGIN")
            try:
                self._conn.execute(
                    """
                    UPDATE loop_preferences
                    SET bucket = 'active_constraints', last_triggered_at = ?, retired_at = NULL, reason = NULL, updated_at = ?
                    WHERE id = ?
                    """,
                    (now_iso, now_iso, item_id),
                )
                self._persist_to_yaml()
                self._conn.execute("COMMIT")
            except Exception:
                self._conn.execute("ROLLBACK")
                raise
        return self.get_payload()

    def list_decision_cards(self, *, demo: bool = False) -> dict[str, Any]:
        demo_enabled = demo or os.environ.get("HUB_DEMO_SEED") == "1"
        seed_ids = {c["card_id"] for c in _SEED_DECISION_CARDS}
        with self._lock:
            rows = self._conn.execute("SELECT * FROM loop_decision_cards ORDER BY rowid ASC").fetchall()
        cards: list[dict[str, Any]] = []
        for row in rows:
            if not demo_enabled and row["card_id"] in seed_ids:
                continue
            cards.append({
                "card_id": row["card_id"],
                "title": row["title"],
                "context": row["context"],
                "option_a": json.loads(row["option_a_json"]),
                "option_b": json.loads(row["option_b_json"]),
                "status": row["status"],
                "decision": row["decision"],
                "rationale": row["rationale"],
                "decided_by": row["decided_by"] if "decided_by" in row.keys() else None,
                "created_at": row["created_at"],
                "decided_at": row["decided_at"],
            })
        if not cards and (demo or os.environ.get("HUB_DEMO_SEED") == "1"):
            now_iso = _utc_now()
            cards = [
                {
                    "card_id": card["card_id"],
                    "title": card["title"],
                    "context": card["context"],
                    "option_a": card["option_a"],
                    "option_b": card["option_b"],
                    "status": "pending",
                    "decision": None,
                    "rationale": None,
                    "decided_by": None,
                    "created_at": now_iso,
                    "decided_at": None,
                }
                for card in _SEED_DECISION_CARDS
            ]
        pending_count = sum(1 for c in cards if c["status"] == "pending")
        return {"cards": cards, "pending_count": pending_count}

    def apply_decision_card(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("body must be a JSON object")
        now_iso = _utc_now()
        if "card_id" in payload and "decision" in payload:
            card_id = str(payload["card_id"]).strip()
            decision = str(payload["decision"]).strip()
            if decision not in VALID_DECISIONS:
                raise ValueError(f"decision must be one of {', '.join(VALID_DECISIONS)}")
            rationale = str(payload.get("rationale") or "").strip()[:1000] or None
            decided_by = str(payload.get("actor") or payload.get("decided_by") or "").strip()[:200] or None
            with self._lock:
                cols = {r[1] for r in self._conn.execute("PRAGMA table_info(loop_decision_cards)").fetchall()}
                if "decided_by" not in cols:
                    self._conn.execute("ALTER TABLE loop_decision_cards ADD COLUMN decided_by TEXT")
                row = self._conn.execute("SELECT * FROM loop_decision_cards WHERE card_id = ?", (card_id,)).fetchone()
                if row is None:
                    raise KeyError(f"unknown card_id: {card_id}")
                new_status = "rejected" if decision == "reject" else "decided"
                self._conn.execute(
                    """
                    UPDATE loop_decision_cards
                    SET status = ?, decision = ?, rationale = ?, decided_by = ?, decided_at = ?
                    WHERE card_id = ?
                    """,
                    (new_status, decision, rationale, decided_by, now_iso, card_id),
                )
            res = self.list_decision_cards()
            card = next((c for c in res["cards"] if c["card_id"] == card_id), None)
            return {**res, "card": card}

        title = str(payload.get("title") or "").strip()
        context = str(payload.get("context") or "").strip()
        option_a = payload.get("option_a")
        option_b = payload.get("option_b")
        if not title or not context or not isinstance(option_a, dict) or not isinstance(option_b, dict):
            raise ValueError("new card requires title, context, option_a, and option_b")
        card_id = str(payload.get("card_id") or f"card-{uuid.uuid4().hex[:8]}").strip()
        if not _ID_SAFE_RE.fullmatch(card_id):
            raise ValueError("invalid card_id format")
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO loop_decision_cards
                (card_id, title, context, option_a_json, option_b_json, status, created_at)
                VALUES (?, ?, ?, ?, ?, 'pending', ?)
                """,
                (card_id, title[:200], context[:2000], json.dumps(option_a), json.dumps(option_b), now_iso),
            )
        res = self.list_decision_cards()
        card = next((c for c in res["cards"] if c["card_id"] == card_id), None)
        return {**res, "card": card}
