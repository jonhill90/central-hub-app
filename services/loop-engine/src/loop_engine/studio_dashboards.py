"""/studio's dashboards kept on the server (spec 0080). Standard library only.

The web app's /studio builds a workspace of dashboard pages, each a grid of widget cards (its studio.ts). Spec 0076 kept
it only in one browser's localStorage; this module keeps it in `loop.studio_dashboards` (or the workbench file's
`studio_dashboards`), so a dashboard built at one desk opens at another and on a phone. A row is:

- `id`, a slug (1 to 64 lower-case letters, digits, '_' or '-'), chosen by the client;
- `name`, one line of 1 to NAME_MAX characters;
- `payload_json`, the workspace as canonical JSON: an object whose `pages` is a list of 1 to PAGES_MAX page objects, each
  with a `cards` list of at most CARDS_MAX objects, at most DEPTH_MAX levels deep and PAYLOAD_MAX bytes (256 KiB) as
  UTF-8. The browser checks each page and card again when it reads one back (parseWorkspace); this store checks the
  shape, the size and that nothing in it looks like a key, so facts_reader could read the row and nothing secret is kept;
- `updated_by`, the X-Central-Hub-Actor of the last write (the web app's `web:<user>`), else `api`;
- `created_at` and `updated_at`.

`put` creates or replaces one dashboard whole (the last write wins; created_at and the id never change), `delete`
removes one, `listing` answers every dashboard's metadata (never its payload, so a list stays small) and `get` one
dashboard with its payload. At most DASHBOARDS_MAX dashboards are kept. Every refusal names the rule, never the value.
"""

from __future__ import annotations

import json
from typing import Any

from .checkpoint import canonical_json, iso_utc
from .workbench import (
    WorkbenchInvalid,
    WorkbenchNotFound,
    WorkbenchStore,
    _text,
    check_change_actor,
    check_slug,
    looks_like_a_key,
)

PAYLOAD_MAX = 256 * 1024
NAME_MAX = 120
PAGES_MAX = 12
CARDS_MAX = 40
DEPTH_MAX = 8
DASHBOARDS_MAX = 100
COLUMNS = "id, name, payload_json, updated_by, created_at, updated_at"
META_COLUMNS = "id, name, length(payload_json) AS payload_chars, updated_by, created_at, updated_at"


def check_dashboard_id(value: Any) -> str:
    return check_slug(value, "id")


def check_name(value: Any) -> str:
    name = _text(value, "name", 1, NAME_MAX)
    if not name.strip():
        raise WorkbenchInvalid("name is not only spaces")
    if looks_like_a_key(name):
        raise WorkbenchInvalid("name holds no key")
    return name


def _walk(value: Any, depth: int) -> None:
    """Every string (keys too) free of anything shaped like a key; no deeper than DEPTH_MAX."""
    if depth > DEPTH_MAX:
        raise WorkbenchInvalid(f"payload is at most {DEPTH_MAX} levels deep")
    if isinstance(value, str):
        if looks_like_a_key(value):
            raise WorkbenchInvalid("payload holds no key: a dashboard names where a credential is kept, never it")
    elif isinstance(value, dict):
        for k, v in value.items():
            _walk(k, depth + 1)
            _walk(v, depth + 1)
    elif isinstance(value, list):
        for v in value:
            _walk(v, depth + 1)


def check_payload(value: Any) -> str:
    """The payload as the canonical JSON kept, or WorkbenchInvalid naming the rule it breaks."""
    if not isinstance(value, dict):
        raise WorkbenchInvalid("payload is a JSON object")
    pages = value.get("pages")
    if not isinstance(pages, list) or not 1 <= len(pages) <= PAGES_MAX:
        raise WorkbenchInvalid(f"payload.pages is a list of 1 to {PAGES_MAX} pages")
    for page in pages:
        if not isinstance(page, dict) or not isinstance(page.get("cards"), list) or len(page["cards"]) > CARDS_MAX:
            raise WorkbenchInvalid(f"a page is an object whose cards is a list of at most {CARDS_MAX} cards")
        if not all(isinstance(card, dict) for card in page["cards"]):
            raise WorkbenchInvalid("a card is an object")
    _walk(value, 0)  # the depth first, so a deep payload is refused before it is serialized
    try:
        text = canonical_json(value)
    except (TypeError, ValueError):
        raise WorkbenchInvalid("payload is plain JSON") from None
    if len(text.encode("utf-8")) > PAYLOAD_MAX:
        raise WorkbenchInvalid(f"payload is at most {PAYLOAD_MAX} bytes as JSON")
    return text


def _meta(row: dict) -> dict:
    return {"id": row["id"], "name": row["name"], "updated_by": row["updated_by"],
            "created_at": iso_utc(row["created_at"]), "updated_at": iso_utc(row["updated_at"]),
            "payload_chars": int(row["payload_chars"])}


def _dashboard(row: dict) -> dict:
    payload = row["payload_json"]
    return {"id": row["id"], "name": row["name"], "payload": json.loads(payload) if isinstance(payload, str) else payload,
            "updated_by": row["updated_by"], "created_at": iso_utc(row["created_at"]),
            "updated_at": iso_utc(row["updated_at"])}


class StudioDashboards:
    """The dashboards' rules over a workbench store."""

    def listing(self, store: WorkbenchStore) -> dict:
        rows = store._rows(f"SELECT {META_COLUMNS} FROM studio_dashboards ORDER BY updated_at DESC, id", ())
        dashboards = [_meta(r) for r in rows]
        return {"dashboards": dashboards, "count": len(dashboards)}

    def get(self, store: WorkbenchStore, dashboard_id: str) -> dict:
        rows = store._rows(f"SELECT {COLUMNS} FROM studio_dashboards WHERE id = ?", (check_dashboard_id(dashboard_id),))
        if not rows:
            raise WorkbenchNotFound("no such dashboard")
        return _dashboard(rows[0])

    def put(self, store: WorkbenchStore, dashboard_id: str, body: Any, *, actor: str | None) -> tuple[dict, bool]:
        """Create or replace one dashboard whole: (the row as stored, whether it was created)."""
        dashboard_id = check_dashboard_id(dashboard_id)
        updated_by = check_change_actor(actor)
        if not isinstance(body, dict) or not {"name", "payload"} <= set(body) <= {"id", "name", "payload"}:
            raise WorkbenchInvalid("a dashboard is {name, payload} (and id, the path's) and nothing else")
        if "id" in body and body["id"] != dashboard_id:
            raise WorkbenchInvalid("id is the path's")
        name, text = check_name(body["name"]), check_payload(body["payload"])
        now = store._param(store._now())
        with store._tx():
            changed = store._write("UPDATE studio_dashboards SET name = ?, payload_json = ?, updated_by = ?,"
                                   " updated_at = ? WHERE id = ?", (name, text, updated_by, now, dashboard_id))
            created = changed == 0
            if created:
                count = store._rows("SELECT count(*) AS n FROM studio_dashboards", ())
                if int(count[0]["n"]) >= DASHBOARDS_MAX:
                    raise WorkbenchInvalid(f"at most {DASHBOARDS_MAX} dashboards are kept: delete one first")
                store._write(f"INSERT INTO studio_dashboards ({COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)",
                             (dashboard_id, name, text, updated_by, now, now))
        return self.get(store, dashboard_id), created

    def delete(self, store: WorkbenchStore, dashboard_id: str) -> dict:
        dashboard_id = check_dashboard_id(dashboard_id)
        if store._write("DELETE FROM studio_dashboards WHERE id = ?", (dashboard_id,)) != 1:
            raise WorkbenchNotFound("no such dashboard")
        return {"deleted": True, "id": dashboard_id}


__all__ = ["CARDS_MAX", "DASHBOARDS_MAX", "PAGES_MAX", "PAYLOAD_MAX", "StudioDashboards", "check_dashboard_id",
           "check_payload"]
