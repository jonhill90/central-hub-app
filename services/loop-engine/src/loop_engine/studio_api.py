"""Constrained 5-tool Studio Layout API (SPEC-0091).

Pure Python stdlib SQLite-backed store for 12-column room widget layouts with
strict schema validation, HTML/JS injection rejection, and a bounded per-room
undo history stack.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ALLOWED_WIDGET_TYPES = frozenset({
    "stat-strip",
    "status-list",
    "data-table",
    "markdown-card",
    "chart-line",
    "action-bar",
    "log-tail",
    "pack-widget",
})

ALLOWED_OPS = frozenset({
    "add_widget",
    "move_resize_widget",
    "remove_widget",
    "set_widget_props",
    "undo_layout",
})

MAX_HISTORY = 20
MAX_WIDGETS_PER_ROOM = 40
MAX_TITLE_LEN = 120
MAX_PROPS_BYTES = 16 * 1024
MAX_PROPS_DEPTH = 6
MAX_Y = 1000
DEFAULT_DB_ENV = "LOOP_ENGINE_STUDIO_LAYOUT_DB"

_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_UNSAFE_RE = re.compile(
    r"(<script|<iframe|<object|<embed|<svg|<style|<link|<meta|javascript:|vbscript:|data:text/html|"
    r"\bon[a-z]+\s*=|\beval\s*\(|\bnew\s+Function\s*\(|<[a-zA-Z/!][^>]*>)",
    re.IGNORECASE,
)


class StudioLayoutInvalid(ValueError):
    """Raised when a studio layout request or widget violates schema or safety rules."""


class StudioWidgetNotFound(KeyError):
    """Raised when a referenced widget_id does not exist in a room layout."""


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _check_slug(value: Any, field: str) -> str:
    if not isinstance(value, str) or not _SLUG_RE.match(value):
        raise StudioLayoutInvalid(f"{field} must match ^[a-z0-9][a-z0-9_-]{{0,63}}$")
    return value


def _check_int_range(value: Any, field: str, lo: int, hi: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not lo <= value <= hi:
        raise StudioLayoutInvalid(f"{field} must be an integer between {lo} and {hi}")
    return value


def _check_safe_string(value: Any, field: str, max_len: int | None = None) -> str:
    if not isinstance(value, str):
        raise StudioLayoutInvalid(f"{field} must be a string")
    if "\x00" in value:
        raise StudioLayoutInvalid(f"{field} must not contain NUL bytes")
    if max_len is not None and len(value) > max_len:
        raise StudioLayoutInvalid(f"{field} must be at most {max_len} characters")
    if _UNSAFE_RE.search(value):
        raise StudioLayoutInvalid(f"{field} must not contain HTML, scripts, or executable code")
    return value


_EVENT_HANDLER_KEY_RE = re.compile(r"^on[a-z]+$", re.IGNORECASE)
_DANGEROUS_PROP_KEYS = frozenset({
    "innerhtml",
    "outerhtml",
    "dangerouslysetinnerhtml",
    "srcdoc",
    "__proto__",
    "constructor",
    "prototype",
})


def _check_prop_key(key: Any) -> str:
    clean = _check_safe_string(key, "props key", max_len=64)
    lowered = clean.strip().lower()
    if _EVENT_HANDLER_KEY_RE.match(lowered) or lowered in _DANGEROUS_PROP_KEYS:
        raise StudioLayoutInvalid(f"props key is not allowed: {clean}")
    return clean


def _validate_props_value(value: Any, depth: int) -> None:
    if depth > MAX_PROPS_DEPTH:
        raise StudioLayoutInvalid(f"props depth must not exceed {MAX_PROPS_DEPTH}")
    if value is None or isinstance(value, (bool, int, float)):
        return
    if isinstance(value, str):
        _check_safe_string(value, "props")
        return
    if isinstance(value, list):
        for item in value:
            _validate_props_value(item, depth + 1)
        return
    if isinstance(value, dict):
        for k, v in value.items():
            _check_prop_key(k)
            _validate_props_value(v, depth + 1)
        return
    raise StudioLayoutInvalid("props must contain only plain JSON values")


def validate_props(props: Any) -> dict[str, Any]:
    if props is None:
        return {}
    if not isinstance(props, dict):
        raise StudioLayoutInvalid("props must be a JSON object")
    _validate_props_value(props, 0)
    try:
        encoded = json.dumps(props, sort_keys=True, separators=(",", ":"), allow_nan=False)
    except (TypeError, ValueError):
        raise StudioLayoutInvalid("props must be serializable JSON (no NaN/Infinity)") from None
    if len(encoded.encode("utf-8")) > MAX_PROPS_BYTES:
        raise StudioLayoutInvalid(f"props must be at most {MAX_PROPS_BYTES} bytes")
    return json.loads(encoded)


def validate_bounds(x: Any, y: Any, w: Any, h: Any) -> tuple[int, int, int, int]:
    xi = _check_int_range(x, "x", 0, 11)
    yi = _check_int_range(y, "y", 0, MAX_Y)
    wi = _check_int_range(w, "w", 1, 12)
    hi = _check_int_range(h, "h", 1, 24)
    if xi + wi > 12:
        raise StudioLayoutInvalid("x + w must be <= 12")
    return xi, yi, wi, hi


def validate_widget(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise StudioLayoutInvalid("widget must be a JSON object")
    allowed = {"id", "type", "title", "x", "y", "w", "h", "props"}
    unknown = set(raw) - allowed
    if unknown:
        raise StudioLayoutInvalid("unknown widget fields are not allowed")

    widget_id = _check_slug(raw.get("id") or f"w-{uuid.uuid4().hex[:12]}", "widget.id")
    widget_type = raw.get("type")
    if not isinstance(widget_type, str) or widget_type not in ALLOWED_WIDGET_TYPES:
        raise StudioLayoutInvalid(
            f"widget.type must be one of: {', '.join(sorted(ALLOWED_WIDGET_TYPES))}"
        )
    title = _check_safe_string(raw.get("title", ""), "widget.title", max_len=MAX_TITLE_LEN).strip()
    if not title:
        raise StudioLayoutInvalid("widget.title must be a non-empty string")
    x, y, w, h = validate_bounds(raw.get("x", 0), raw.get("y", 0), raw.get("w", 4), raw.get("h", 4))
    props = validate_props(raw.get("props"))

    return {
        "id": widget_id,
        "type": widget_type,
        "title": title,
        "x": x,
        "y": y,
        "w": w,
        "h": h,
        "props": props,
    }


def resolve_default_db_path() -> Path:
    configured = os.environ.get(DEFAULT_DB_ENV, "").strip()
    if configured:
        return Path(configured)
    data_dir = Path("/data")
    if data_dir.is_dir() and os.access(data_dir, os.W_OK):
        return data_dir / "studio_layouts.sqlite3"
    cwd = Path.cwd()
    if os.access(cwd, os.W_OK):
        return cwd / "studio_layouts.sqlite3"
    import tempfile

    return Path(tempfile.gettempdir()) / "studio_layouts.sqlite3"


class StudioLayoutStore:
    """SQLite-persisted 12-column Studio room widget layouts with bounded undo."""

    def __init__(self, db_path: str | Path | None = None) -> None:
        self.db_path = Path(db_path) if db_path is not None else resolve_default_db_path()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=5.0)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS studio_room_layouts (
                    room_id TEXT PRIMARY KEY,
                    revision INTEGER NOT NULL,
                    widgets_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS studio_room_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    room_id TEXT NOT NULL,
                    revision INTEGER NOT NULL,
                    widgets_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_studio_room_history_room ON studio_room_history (room_id, id DESC)"
            )

    def _load_room(self, conn: sqlite3.Connection, room_id: str) -> tuple[int, list[dict[str, Any]], str | None]:
        row = conn.execute(
            "SELECT revision, widgets_json, updated_at FROM studio_room_layouts WHERE room_id = ?",
            (room_id,),
        ).fetchone()
        if row is None:
            return 0, [], None
        return int(row["revision"]), json.loads(row["widgets_json"]), str(row["updated_at"])

    def _history_depth(self, conn: sqlite3.Connection, room_id: str) -> int:
        row = conn.execute(
            "SELECT COUNT(*) AS n FROM studio_room_history WHERE room_id = ?",
            (room_id,),
        ).fetchone()
        return int(row["n"]) if row is not None else 0

    def _save_with_history(
        self,
        conn: sqlite3.Connection,
        room_id: str,
        prev_rev: int,
        prev_widgets: list[dict[str, Any]],
        new_widgets: list[dict[str, Any]],
    ) -> dict[str, Any]:
        now = _now_iso()
        new_rev = prev_rev + 1
        conn.execute(
            "INSERT INTO studio_room_history (room_id, revision, widgets_json, created_at) VALUES (?, ?, ?, ?)",
            (room_id, prev_rev, json.dumps(prev_widgets, sort_keys=True, separators=(",", ":")), now),
        )
        conn.execute(
            """
            DELETE FROM studio_room_history
            WHERE room_id = ? AND id NOT IN (
                SELECT id FROM studio_room_history WHERE room_id = ? ORDER BY id DESC LIMIT ?
            )
            """,
            (room_id, room_id, MAX_HISTORY),
        )
        conn.execute(
            """
            INSERT INTO studio_room_layouts (room_id, revision, widgets_json, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(room_id) DO UPDATE SET
                revision = excluded.revision,
                widgets_json = excluded.widgets_json,
                updated_at = excluded.updated_at
            """,
            (room_id, new_rev, json.dumps(new_widgets, sort_keys=True, separators=(",", ":")), now),
        )
        return {
            "room_id": room_id,
            "revision": new_rev,
            "widgets": new_widgets,
            "history_depth": self._history_depth(conn, room_id),
            "updated_at": now,
        }

    def list_widgets(self, room_id: str) -> dict[str, Any]:
        rid = _check_slug(room_id, "room_id")
        with self._connect() as conn:
            rev, widgets, updated_at = self._load_room(conn, rid)
            return {
                "room_id": rid,
                "revision": rev,
                "widgets": widgets,
                "history_depth": self._history_depth(conn, rid),
                "updated_at": updated_at,
            }

    def add_widget(self, room_id: str, widget: dict[str, Any]) -> dict[str, Any]:
        rid = _check_slug(room_id, "room_id")
        clean = validate_widget(widget)
        with self._connect() as conn:
            rev, widgets, _ = self._load_room(conn, rid)
            if len(widgets) >= MAX_WIDGETS_PER_ROOM:
                raise StudioLayoutInvalid(f"room cannot exceed {MAX_WIDGETS_PER_ROOM} widgets")
            if any(w["id"] == clean["id"] for w in widgets):
                raise StudioLayoutInvalid(f"widget id already exists: {clean['id']}")
            updated = [*widgets, clean]
            return self._save_with_history(conn, rid, rev, widgets, updated)

    def move_resize_widget(
        self,
        room_id: str,
        widget_id: str,
        x: int,
        y: int,
        w: int,
        h: int,
    ) -> dict[str, Any]:
        rid = _check_slug(room_id, "room_id")
        wid = _check_slug(widget_id, "widget_id")
        xi, yi, wi, hi = validate_bounds(x, y, w, h)
        with self._connect() as conn:
            rev, widgets, _ = self._load_room(conn, rid)
            found = False
            updated: list[dict[str, Any]] = []
            for item in widgets:
                if item["id"] == wid:
                    found = True
                    updated.append({**item, "x": xi, "y": yi, "w": wi, "h": hi})
                else:
                    updated.append(item)
            if not found:
                raise StudioWidgetNotFound(wid)
            return self._save_with_history(conn, rid, rev, widgets, updated)

    def remove_widget(self, room_id: str, widget_id: str) -> dict[str, Any]:
        rid = _check_slug(room_id, "room_id")
        wid = _check_slug(widget_id, "widget_id")
        with self._connect() as conn:
            rev, widgets, _ = self._load_room(conn, rid)
            updated = [item for item in widgets if item["id"] != wid]
            if len(updated) == len(widgets):
                raise StudioWidgetNotFound(wid)
            return self._save_with_history(conn, rid, rev, widgets, updated)

    def set_widget_props(self, room_id: str, widget_id: str, props: dict[str, Any]) -> dict[str, Any]:
        rid = _check_slug(room_id, "room_id")
        wid = _check_slug(widget_id, "widget_id")
        clean_props = validate_props(props)
        with self._connect() as conn:
            rev, widgets, _ = self._load_room(conn, rid)
            found = False
            updated: list[dict[str, Any]] = []
            for item in widgets:
                if item["id"] == wid:
                    found = True
                    updated.append({**item, "props": clean_props})
                else:
                    updated.append(item)
            if not found:
                raise StudioWidgetNotFound(wid)
            return self._save_with_history(conn, rid, rev, widgets, updated)

    def undo_layout(self, room_id: str) -> dict[str, Any]:
        rid = _check_slug(room_id, "room_id")
        with self._connect() as conn:
            rev, widgets, updated_at = self._load_room(conn, rid)
            snap = conn.execute(
                "SELECT id, widgets_json FROM studio_room_history WHERE room_id = ? ORDER BY id DESC LIMIT 1",
                (rid,),
            ).fetchone()
            if snap is None:
                return {
                    "room_id": rid,
                    "revision": rev,
                    "widgets": widgets,
                    "history_depth": 0,
                    "undone": False,
                    "updated_at": updated_at,
                }
            restored = json.loads(snap["widgets_json"])
            now = _now_iso()
            new_rev = rev + 1
            conn.execute("DELETE FROM studio_room_history WHERE id = ?", (int(snap["id"]),))
            conn.execute(
                """
                INSERT INTO studio_room_layouts (room_id, revision, widgets_json, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(room_id) DO UPDATE SET
                    revision = excluded.revision,
                    widgets_json = excluded.widgets_json,
                    updated_at = excluded.updated_at
                """,
                (rid, new_rev, json.dumps(restored, sort_keys=True, separators=(",", ":")), now),
            )
            return {
                "room_id": rid,
                "revision": new_rev,
                "widgets": restored,
                "history_depth": self._history_depth(conn, rid),
                "undone": True,
                "updated_at": now,
            }

    def dispatch_op(self, room_id: str, body: Any) -> dict[str, Any]:
        if not isinstance(body, dict):
            raise StudioLayoutInvalid("body must be a JSON object")
        op = body.get("op")
        if not isinstance(op, str) or op not in ALLOWED_OPS:
            raise StudioLayoutInvalid(f"op must be one of: {', '.join(sorted(ALLOWED_OPS))}")
        if op == "add_widget":
            return self.add_widget(room_id, body.get("widget"))
        if op == "move_resize_widget":
            return self.move_resize_widget(
                room_id,
                body.get("widget_id"),
                body.get("x"),
                body.get("y"),
                body.get("w"),
                body.get("h"),
            )
        if op == "remove_widget":
            return self.remove_widget(room_id, body.get("widget_id"))
        if op == "set_widget_props":
            return self.set_widget_props(room_id, body.get("widget_id"), body.get("props"))
        return self.undo_layout(room_id)


__all__ = [
    "ALLOWED_OPS",
    "ALLOWED_WIDGET_TYPES",
    "DEFAULT_DB_ENV",
    "MAX_HISTORY",
    "MAX_PROPS_BYTES",
    "MAX_TITLE_LEN",
    "MAX_WIDGETS_PER_ROOM",
    "StudioLayoutInvalid",
    "StudioLayoutStore",
    "StudioWidgetNotFound",
    "validate_bounds",
    "validate_props",
    "validate_widget",
]
