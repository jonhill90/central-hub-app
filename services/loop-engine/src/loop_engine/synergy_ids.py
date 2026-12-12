"""Seam 3a (spec 0082): one central, atomic ID mint for every stateless client.

`note_ids.py new` keeps its reservations in a machine-local file, so two containers on two hosts can hand out the
same note id in the same second; spec and decision numbers have no central sequence at all. `POST
/workbench/ids/mint` takes both from `loop.minted_ids` (`namespace`, `scope`, `minted_id` primary key), inside one
locked transaction:

- `note_id`: `YYYYMMDDhhmmss##`, America/New_York to the second plus a counter 01-99 (exactly `note_ids.py`'s
  format). The counter starts at a random place, as `note_ids.py new` does; each candidate is an
  `INSERT ... ON CONFLICT DO NOTHING`, so a taken one is skipped and a full second rolls to the next.
- `spec_id` and `decision_id`: a monotonic 4-digit number per `repo_slug`, at least one more than `after` (the highest
  number the caller already sees in the repo, since the mint does not read git).

Standard library only (`zoneinfo`, with a built-in US Eastern rule when the system has no time zone database).
"""

from __future__ import annotations

import datetime
import re
import secrets
from typing import Any, Callable, Mapping

from .checkpoint import iso_utc
from .leases import REPO, TASK_ID
from .workbench import WorkbenchInvalid

NAMESPACES = ("note_id", "spec_id", "decision_id")
NOTE_ID = re.compile(r"^\d{14}(0[1-9]|[1-9]\d)$")  # note_ids.py FORMAT
SEQUENCE_MAX = 9999
SECOND_ROLL_MAX = 120

try:  # pragma: no cover - which branch runs depends on the host's time zone data
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

    try:
        _ET: datetime.tzinfo | None = ZoneInfo("America/New_York")
    except ZoneInfoNotFoundError:
        _ET = None
except ImportError:  # pragma: no cover
    _ET = None


def _first_sunday_on_or_after(day: datetime.date) -> datetime.date:
    return day + datetime.timedelta(days=(6 - day.weekday()) % 7)


def eastern_fallback(utc: datetime.datetime) -> datetime.datetime:
    """US Eastern wall time by the 2007+ rule (DST from the 2nd Sunday of March 07:00 UTC to the 1st Sunday of
    November 06:00 UTC), as a naive datetime: used only when the host has no `America/New_York` zone."""
    utc = utc.astimezone(datetime.timezone.utc)
    start = _first_sunday_on_or_after(datetime.date(utc.year, 3, 8))
    end = _first_sunday_on_or_after(datetime.date(utc.year, 11, 1))
    start_utc = datetime.datetime(start.year, start.month, start.day, 7, tzinfo=datetime.timezone.utc)
    end_utc = datetime.datetime(end.year, end.month, end.day, 6, tzinfo=datetime.timezone.utc)
    hours = -4 if start_utc <= utc < end_utc else -5
    return (utc + datetime.timedelta(hours=hours)).replace(tzinfo=None)


def eastern(utc: datetime.datetime) -> datetime.datetime:
    """`utc` as naive America/New_York wall time."""
    if _ET is None:
        return eastern_fallback(utc)
    return utc.astimezone(_ET).replace(tzinfo=None)


def valid_note_id(value: Any) -> bool:
    if not isinstance(value, str) or not NOTE_ID.match(value):
        return False
    try:
        datetime.datetime.strptime(value[:14], "%Y%m%d%H%M%S")
    except ValueError:
        return False
    return True


def _random_pick() -> int:
    return secrets.randbelow(99) + 1


class IdMintMixin:
    """The mint over a store's `_tx`, `_rows`, `_write`, `_now`, `_lock_synergy`."""

    _pick: Callable[[], int] = staticmethod(_random_pick)

    def mint_id(self, data: Mapping[str, Any], *, actor: str) -> dict[str, Any]:
        allowed = {"namespace", "repo_slug", "task_id", "after"}
        if not isinstance(data, Mapping) or set(data) - allowed:
            raise WorkbenchInvalid(f"the body takes {', '.join(sorted(allowed))}")
        namespace = data.get("namespace", "note_id")
        if namespace not in NAMESPACES:
            raise WorkbenchInvalid(f"namespace is one of {', '.join(NAMESPACES)}")
        task_id = data.get("task_id")
        if task_id is not None and (not isinstance(task_id, str) or not TASK_ID.match(task_id)):
            raise WorkbenchInvalid("task_id is null or a task id")
        repo_slug = data.get("repo_slug")
        after = data.get("after", 0)
        if namespace == "note_id":
            if repo_slug is not None or "after" in data:
                raise WorkbenchInvalid("note_id takes no repo_slug or after")
        else:
            if not isinstance(repo_slug, str) or not REPO.match(repo_slug):
                raise WorkbenchInvalid(f"{namespace} needs repo_slug: 'name' or 'owner/name'")
            if type(after) is not int or not 0 <= after < SEQUENCE_MAX:
                raise WorkbenchInvalid(f"after is a whole number from 0 to {SEQUENCE_MAX - 1}")
        now = self._now()  # type: ignore[attr-defined]
        with self._tx():  # type: ignore[attr-defined]
            self._lock_synergy("minted_ids")  # type: ignore[attr-defined]
            if namespace == "note_id":
                minted = self._mint_note_id(now, actor, task_id)
                scope = ""
            else:
                scope = repo_slug  # type: ignore[assignment]
                minted = self._mint_sequence(namespace, scope, after, now, actor, task_id)
        return {"namespace": namespace, "id": minted, "repo_slug": scope or None, "actor": actor, "task_id": task_id,
                "created_at": iso_utc(now)}

    def _insert_minted(self, namespace: str, scope: str, minted: str, now: datetime.datetime, actor: str,
                       task_id: str | None) -> bool:
        return self._write(  # type: ignore[attr-defined]
            "INSERT INTO minted_ids (namespace, scope, minted_id, actor, task_id, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
            (namespace, scope, minted, actor, task_id, now)) == 1

    def _mint_note_id(self, now: datetime.datetime, actor: str, task_id: str | None) -> str:
        sec = eastern(now).replace(microsecond=0)
        for _ in range(SECOND_ROLL_MAX):
            stamp = sec.strftime("%Y%m%d%H%M%S")
            start = self._pick()
            for k in range(99):
                candidate = f"{stamp}{(start - 1 + k) % 99 + 1:02d}"
                if self._insert_minted("note_id", "", candidate, now, actor, task_id):
                    return candidate
            sec += datetime.timedelta(seconds=1)
        raise WorkbenchInvalid(f"no free note id in the next {SECOND_ROLL_MAX} seconds")

    def _mint_sequence(self, namespace: str, scope: str, after: int, now: datetime.datetime, actor: str,
                       task_id: str | None) -> str:
        top = self._rows(  # type: ignore[attr-defined]
            "SELECT minted_id FROM minted_ids WHERE namespace = ? AND scope = ? ORDER BY minted_id DESC LIMIT 1",
            (namespace, scope))
        value = max(int(top[0]["minted_id"]) if top else 0, after) + 1
        if value > SEQUENCE_MAX:
            raise WorkbenchInvalid(f"{namespace} for this repo has reached {SEQUENCE_MAX}")
        minted = f"{value:04d}"
        if not self._insert_minted(namespace, scope, minted, now, actor, task_id):  # pragma: no cover - locked
            raise WorkbenchInvalid("the sequence moved during the mint; try again")
        return minted


__all__ = [
    "IdMintMixin",
    "NAMESPACES",
    "NOTE_ID",
    "SEQUENCE_MAX",
    "eastern",
    "eastern_fallback",
    "valid_note_id",
]
