"""The shared task board: tasks agents claim, hand off and finish, and the append-only log of what happened to each
(spec 0039). Standard library only; `PgWorkStore` is in `pg_checkpoint.py`, so that module stays the only one importing
psycopg.

A task is a row that changes in place (`work_tasks`): its `version` grows by one with each change, and a writer names
the version it read (`expected_version`), so two agents acting on the same task at once cannot both win: the second is
refused (WorkbenchConflict, 409) and reads it again. Every change appends one or more rows to `work_events`, in the same
transaction, which nothing ever updates or deletes: `created`, `updated`, `claimed`, `released`, `handoff`,
`status_changed`, `comment` and `run_linked`, each with its actor and, for a handoff, who gave and who took the task.

The rules, in both stores:

- **claim** marks one actor as the holder (`claimed_by`, `claimed_at`) and the assignee; a task in `backlog` or `ready`
  moves to `in_progress`. A task held by someone else is refused unless the caller forces it with a `force_reason`,
  which the `claimed` event keeps with the holder it displaced. A done or cancelled task is not claimed.
- **release** lets the hold go (`in_progress` goes back to `ready`): by its holder, or by another with a force_reason.
- **handoff** gives the task to `to_agent` with a note: the assignee becomes `to_agent`, the hold is cleared (the new
  agent claims it when it starts), and the status is the one named, or `ready` for a task that was in progress. A
  task held by someone other than the caller, or done or cancelled, is not handed off.
- **update** (PATCH) changes the fields named; moving to `done` or `cancelled` clears the hold. A status change is a
  `status_changed` event, a new `run_id` a `run_linked` one, and any other change one `updated` event naming the
  fields (never their values).
- **comment** appends a `comment` event; the task row is not changed.

Spec 0040 makes the board a task organization graph: a task names the tasks it waits on (`depends_on`, at most
DEPENDS_MAX ids of tasks that exist), and every create and change refuses a dependency on itself or one that closes a
cycle (`dependency_cycle`, 400). Every task answered carries two derived fields, never stored: `blocked_by`, the tasks it
waits on that are not done, and `dag_ready`, true when it is in backlog or ready and waits on nothing.

Every value is checked here before any statement runs, and no refusal repeats the value it refuses. Text that looks
like a credential (a key's prefix such as `sk-` or `ghp_`, `Bearer `, a private key block) is refused: a task names
where a secret is kept, never the secret. A long hex run is allowed, since a commit SHA is one.
"""

from __future__ import annotations

import contextlib
import datetime
import hashlib
import json
import re
import secrets
import sqlite3
import threading
from typing import Any, Callable, Iterator

from .checkpoint import canonical_json, iso_utc
from .policy_gate import as_utc, utc_now
from .workbench import (
    WorkbenchConflict,
    WorkbenchError,
    WorkbenchInvalid,
    WorkbenchNotFound,
    _text,
    check_change_actor,
)

TASK_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,79}$")
ACTOR = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
REPO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$")
SPEC_REF = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,63}$")
LABEL = re.compile(r"^[a-z0-9][a-z0-9._:/-]{0,39}$")
TASK_STATUSES = ("backlog", "ready", "in_progress", "review", "blocked", "done", "cancelled")
CLOSED_STATUSES = ("done", "cancelled")
PRIORITIES = ("p0", "p1", "p2", "p3")
EVENT_KINDS = ("created", "updated", "claimed", "released", "handoff", "status_changed", "comment", "run_linked")
TITLE_MAX = 200
DESCRIPTION_MAX = 16_000
BODY_MAX = 8_000
REASON_MAX = 500
CRITERION_MAX = 500
LABELS_MAX = 20
ACCEPTANCE_MAX = 30
DEPENDS_MAX = 20
READY_STATUSES = ("backlog", "ready")
LIST_DEFAULT = 200
LIST_MAX = 500
EVENTS_MAX = 200
DEFAULT_ACTOR = "owner"
# A credential's look: a key's prefix at the start or after a separator, `Bearer `, or a private key block. Narrower
# than the workbench's rule on purpose: a task often quotes a commit SHA, which is a long hex run.
_CREDENTIAL = re.compile(
    r"(?:^|[\s:/=\"'(])(?:sk-[A-Za-z0-9_-]{8,}|sk_(?:live|test)_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|"
    r"bearer\s+[A-Za-z0-9._~+/=-]{8,})|-----BEGIN [A-Z ]*PRIVATE KEY-----",
    re.IGNORECASE,
)

TASK_FIELDS = (
    "id", "title", "description", "status", "priority", "assignee_agent_id", "parent_task_id", "run_id", "repo",
    "spec_ref", "labels", "acceptance", "depends_on",
)
# What PATCH may change: everything a writer chooses but the id and the hold (claim, release and handoff own that).
PATCH_FIELDS = tuple(f for f in TASK_FIELDS if f != "id")
TASK_DEFAULTS: dict[str, Any] = {
    "description": "", "status": "ready", "priority": "p1", "assignee_agent_id": None, "parent_task_id": None,
    "run_id": None, "repo": "", "spec_ref": "", "labels": [], "acceptance": [], "depends_on": [],
}


# --- the checks ----------------------------------------------------------------------------------------------------------


def looks_like_a_credential(text: str) -> bool:
    return bool(_CREDENTIAL.search(text))


def _plain(value: Any, what: str, low: int, high: int, *, multiline: bool = False) -> str:
    """Text of low to high characters with no control character (tab and line breaks when multiline) that does not
    look like a credential."""
    text = _text(value, what, low, high, multiline=multiline)
    if looks_like_a_credential(text):
        raise WorkbenchInvalid(f"{what} looks like it holds a credential; name where it is kept instead")
    return text


def _pattern(value: Any, what: str, pattern: re.Pattern, rule: str, *, empty: bool = False, null: bool = False) -> Any:
    if value is None and null:
        return None
    if value == "" and empty:
        return ""
    if not isinstance(value, str) or not pattern.match(value):
        raise WorkbenchInvalid(f"{what} is {'null or ' if null else ''}{'empty or ' if empty else ''}{rule}")
    return value


def check_task_id(value: Any, what: str = "id") -> str:
    return _pattern(value, what, TASK_ID, "1 to 80 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit")


_WORK_ACTOR_OUT = re.compile(r"[^a-z0-9._-]")
WORK_ACTOR_MAX = 64


def check_actor(value: Any, what: str = "actor") -> str:
    return _pattern(value, what, ACTOR, "1 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit")


def work_actor_from_header(actor: str) -> str:
    """Deterministically map a verified X-Central-Hub-Actor header into work_store's actor alphabet with a 12-hex
    SHA-256 digest of the exact verified principal so lossy normalization cannot collide distinct identities."""
    verified = check_change_actor(actor)
    slug = _WORK_ACTOR_OUT.sub("-", verified.lower())[: WORK_ACTOR_MAX - 13].rstrip("-") or "u"
    digest = hashlib.sha256(verified.encode("utf-8")).hexdigest()[:12]
    return check_actor(f"{slug}-{digest}")


def _choice(value: Any, what: str, choices: tuple[str, ...]) -> str:
    if not isinstance(value, str) or value not in choices:
        raise WorkbenchInvalid(f"{what} is one of {', '.join(choices)}")
    return value


def _version(value: Any, what: str = "expected_version") -> int:
    if type(value) is not int or not 1 <= value <= 2**31 - 1:
        raise WorkbenchInvalid(f"{what} is a whole number from 1")
    return value


def _labels(value: Any) -> list[str]:
    if not isinstance(value, list) or len(value) > LABELS_MAX:
        raise WorkbenchInvalid(f"labels is a list of at most {LABELS_MAX} labels")
    out: list[str] = []
    for label in value:
        _pattern(label, "each label", LABEL, "1 to 40 lower-case letters, digits, '.', '_', ':', '/' or '-'")
        if label not in out:
            out.append(label)
    return out


def _acceptance(value: Any) -> list[dict]:
    if not isinstance(value, list) or len(value) > ACCEPTANCE_MAX:
        raise WorkbenchInvalid(f"acceptance is a list of at most {ACCEPTANCE_MAX} criteria")
    out = []
    for item in value:
        if not isinstance(item, dict) or set(item) - {"text", "done"} or "text" not in item:
            raise WorkbenchInvalid('each acceptance criterion is {"text": "...", "done": true | false}')
        done = item.get("done", False)
        if type(done) is not bool:
            raise WorkbenchInvalid("each acceptance criterion's done is true or false")
        out.append({"text": _plain(item["text"], "each acceptance criterion's text", 1, CRITERION_MAX), "done": done})
    return out


def _depends_on(value: Any) -> list[str]:
    if not isinstance(value, list) or len(value) > DEPENDS_MAX:
        raise WorkbenchInvalid(f"depends_on is a list of at most {DEPENDS_MAX} task ids")
    out: list[str] = []
    for item in value:
        check_task_id(item, "each of depends_on")
        if item not in out:
            out.append(item)
    return out


def find_cycle(task_id: str, depends_on: list[str], edges: dict[str, list[str]]) -> bool:
    """Whether `task_id` waiting on `depends_on` closes a cycle in the board's `edges` (each task's depends_on): true
    when it names itself, or when any task it waits on waits, at any depth, on it."""
    if task_id in depends_on:
        return True
    graph = {**edges, task_id: depends_on}
    seen: set[str] = set()
    stack = list(depends_on)
    while stack:
        current = stack.pop()
        if current == task_id:
            return True
        if current in seen:
            continue
        seen.add(current)
        stack.extend(graph.get(current, ()))
    return False


_CHECKS: dict[str, Callable[[Any], Any]] = {
    "id": check_task_id,
    "title": lambda v: _plain(v, "title", 1, TITLE_MAX),
    "description": lambda v: _plain(v, "description", 0, DESCRIPTION_MAX, multiline=True),
    "status": lambda v: _choice(v, "status", TASK_STATUSES),
    "priority": lambda v: _choice(v, "priority", PRIORITIES),
    "assignee_agent_id": lambda v: None if v is None else check_actor(v, "assignee_agent_id"),
    "parent_task_id": lambda v: None if v is None else check_task_id(v, "parent_task_id"),
    "run_id": lambda v: _pattern(v, "run_id", RUN_ID, "1 to 128 letters, digits, '.', '_' or '-'", null=True),
    "repo": lambda v: _pattern(v, "repo", REPO, "1 to 100 letters, digits, '.', '_', '/' or '-'", empty=True),
    "spec_ref": lambda v: _pattern(v, "spec_ref", SPEC_REF, "1 to 64 letters, digits, '.', '_', ':', '/', '#' or '-'",
                                   empty=True),
    "labels": _labels,
    "acceptance": _acceptance,
    "depends_on": _depends_on,
}


def _known(data: Any, allowed: tuple[str, ...]) -> dict:
    if not isinstance(data, dict):
        raise WorkbenchInvalid("the body is a JSON object")
    unknown = [k for k in data if k not in allowed]
    if unknown:
        # A field's name is the caller's text, so it is not echoed (spec 0038's rule).
        raise WorkbenchInvalid(f"the body has a field the task board does not take; it takes {', '.join(allowed)}")
    return data


def check_new_task(data: Any) -> tuple[dict, str]:
    """(the new task's fields with their defaults, the actor). `id` is optional: one is made from the title."""
    _known(data, (*TASK_FIELDS, "actor"))
    if "title" not in data:
        raise WorkbenchInvalid("a new task names its title")
    fields = {k: _CHECKS[k](v) for k, v in data.items() if k in _CHECKS}
    actor = check_actor(data.get("actor", DEFAULT_ACTOR))
    if fields.get("status") in CLOSED_STATUSES:
        raise WorkbenchInvalid("a new task is not done or cancelled")
    return {**TASK_DEFAULTS, **fields}, actor


def check_patch(data: Any) -> tuple[dict, int, str]:
    """(the fields named, the version the writer read, the actor). expected_version is required."""
    _known(data, (*PATCH_FIELDS, "expected_version", "actor"))
    if "expected_version" not in data:
        raise WorkbenchInvalid("a change names the expected_version it read")
    changes = {k: _CHECKS[k](v) for k, v in data.items() if k in _CHECKS}
    return changes, _version(data["expected_version"]), check_actor(data.get("actor", DEFAULT_ACTOR))


def _force(data: dict) -> str | None:
    """The force_reason when force is true (required then), else None."""
    force = data.get("force", False)
    if type(force) is not bool:
        raise WorkbenchInvalid("force is true or false")
    if not force:
        if data.get("force_reason") is not None:
            raise WorkbenchInvalid("force_reason goes with force: true")
        return None
    reason = data.get("force_reason")
    if reason is None:
        raise WorkbenchInvalid("force: true needs a force_reason, which the event keeps")
    reason = _plain(reason, "force_reason", 1, REASON_MAX)
    if not reason.strip():
        raise WorkbenchInvalid("force_reason is not only spaces")
    return reason.strip()


def _optional_version(data: dict) -> int | None:
    return None if data.get("expected_version") is None else _version(data["expected_version"])


def slug_from_title(title: str) -> str:
    """A readable id from a title, with a short random tail so two tasks of one title differ: `fix-the-board-3fa2c1`."""
    base = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:60].rstrip("-") or "task"
    return f"{base}-{secrets.token_hex(3)}"


# --- the stores ----------------------------------------------------------------------------------------------------------

_TASK_COLUMNS = (
    "id, title, description, status, priority, assignee_agent_id, created_by, claimed_by, claimed_at, parent_task_id,"
    " run_id, repo, spec_ref, labels, acceptance, version, created_at, updated_at, depends_on"
)
_EVENT_COLUMNS = "seq, task_id, kind, actor, from_agent, to_agent, body, meta, created_at"
# The columns a change writes, in this order; the rest (id, created_by, created_at) never change.
_SETTABLE = (
    "title", "description", "status", "priority", "assignee_agent_id", "claimed_by", "claimed_at", "parent_task_id",
    "run_id", "repo", "spec_ref", "labels", "acceptance", "updated_at", "depends_on",
)


def _json_value(value: Any) -> Any:
    return json.loads(value) if isinstance(value, str) else value


def _task(row: dict) -> dict:
    out = {k: row[k] for k in ("id", "title", "description", "status", "priority", "assignee_agent_id", "created_by",
                               "claimed_by", "parent_task_id", "run_id", "repo", "spec_ref")}
    out["labels"] = _json_value(row["labels"])
    out["acceptance"] = _json_value(row["acceptance"])
    out["depends_on"] = _json_value(row["depends_on"])
    out["version"] = int(row["version"])
    out["claimed_at"] = None if row["claimed_at"] is None else iso_utc(row["claimed_at"])
    out["created_at"], out["updated_at"] = iso_utc(row["created_at"]), iso_utc(row["updated_at"])
    return out


def _event(row: dict) -> dict:
    out = {k: row[k] for k in ("task_id", "kind", "actor", "from_agent", "to_agent", "body")}
    out["seq"] = int(row["seq"])
    out["meta"] = _json_value(row["meta"])
    out["created_at"] = iso_utc(row["created_at"])
    return out


class WorkStore:
    """What both stores share: the checks, the rules and the answers. A store supplies `_tx` (one transaction, in
    which `_rows` and `_write` run), `_rows` (a SELECT's rows as dicts), `_write` (one statement; the rows it changed),
    `_insert_event` (the new event's seq) and `_param`. Statements use '?' placeholders and unqualified table names."""

    def __init__(self, clock: Callable[[], datetime.datetime] = utc_now) -> None:
        self._clock = clock

    def __enter__(self) -> WorkStore:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:  # pragma: no cover - each store closes its own connection
        raise NotImplementedError

    def _now(self) -> datetime.datetime:
        return as_utc(self._clock())

    def atomic(self) -> Any:
        """One transaction around several changes: each change made inside joins it, and an error raised inside undoes
        them all, events too. A change naming an `expected_version` still raises WorkbenchConflict when it is stale."""
        return self._tx()

    # --- reads -------------------------------------------------------------------------------------------------------

    def list_tasks(self, *, status: str | None = None, assignee: str | None = None, priority: str | None = None,
                   repo: str | None = None, label: str | None = None, limit: int = LIST_DEFAULT) -> dict:
        """The tasks matching every filter given, p0 first and then the last changed first, at most `limit`; `total`
        is how many matched, and `counts_by_status` counts every task on the board, whatever the filters."""
        if status is not None:
            _choice(status, "status", TASK_STATUSES)
        if assignee is not None:
            check_actor(assignee, "assignee")
        if priority is not None:
            _choice(priority, "priority", PRIORITIES)
        if repo is not None:
            _pattern(repo, "repo", REPO, "1 to 100 letters, digits, '.', '_', '/' or '-'")
        if label is not None:
            _pattern(label, "label", LABEL, "1 to 40 lower-case letters, digits, '.', '_', ':', '/' or '-'")
        if type(limit) is not int or not 1 <= limit <= LIST_MAX:
            raise WorkbenchInvalid(f"limit is a whole number from 1 to {LIST_MAX}")
        # CAST, so PostgreSQL knows a NULL parameter's type.
        where = [f"(CAST(? AS TEXT) IS NULL OR {c} = CAST(? AS TEXT))"
                 for c in ("status", "assignee_agent_id", "priority", "repo")] + [self._has_label_sql()]
        params = (status, status, assignee, assignee, priority, priority, repo, repo, label, label)
        with self._tx():
            rows = self._rows(
                f"SELECT {_TASK_COLUMNS} FROM work_tasks WHERE {' AND '.join(where)}"
                " ORDER BY priority, updated_at DESC, id LIMIT ?",
                params + (limit,),
            )
            total = self._rows(f"SELECT count(*) AS n FROM work_tasks WHERE {' AND '.join(where)}", params)[0]["n"]
            counts = self._rows("SELECT status, count(*) AS n FROM work_tasks GROUP BY status", ())
            tasks = self._decorate([_task(r) for r in rows])
        by_status = {s: 0 for s in TASK_STATUSES}
        for r in counts:
            by_status[r["status"]] = int(r["n"])
        return {"tasks": tasks, "count": len(tasks), "total": int(total), "limit": limit,
                "counts_by_status": by_status}

    def get_task(self, task_id: str) -> dict | None:
        check_task_id(task_id)
        with self._tx():
            rows = self._rows(f"SELECT {_TASK_COLUMNS} FROM work_tasks WHERE id = ?", (task_id,))
            return self._decorate([_task(rows[0])])[0] if rows else None

    def subtasks(self, parent_task_id: str) -> list[dict]:
        """Spec 0047: every task whose parent_task_id is this one, by id, each with blocked_by and dag_ready."""
        check_task_id(parent_task_id, "parent_task_id")
        with self._tx():
            rows = self._rows(f"SELECT {_TASK_COLUMNS} FROM work_tasks WHERE parent_task_id = ? ORDER BY id LIMIT ?",
                              (parent_task_id, LIST_MAX))
            return self._decorate([_task(r) for r in rows])

    def task_detail(self, task_id: str) -> dict | None:
        """The task, its newest EVENTS_MAX events in order, and how many it has in all."""
        check_task_id(task_id)
        with self._tx():
            rows = self._rows(f"SELECT {_TASK_COLUMNS} FROM work_tasks WHERE id = ?", (task_id,))
            if not rows:
                return None
            events = self._rows(
                f"SELECT {_EVENT_COLUMNS} FROM (SELECT {_EVENT_COLUMNS} FROM work_events WHERE task_id = ?"
                " ORDER BY seq DESC LIMIT ?) AS e ORDER BY seq",
                (task_id, EVENTS_MAX),
            )
            total = self._rows("SELECT count(*) AS n FROM work_events WHERE task_id = ?", (task_id,))[0]["n"]
            task = self._decorate([_task(rows[0])])[0]
        return {"task": task, "events": [_event(e) for e in events], "events_total": int(total)}

    # --- writes ------------------------------------------------------------------------------------------------------

    def create_task(self, data: Any, *, trusted_actor: str | None = None) -> dict:
        fields, body_actor = check_new_task(data)
        verified = check_change_actor(trusted_actor) if trusted_actor is not None else None
        actor = work_actor_from_header(verified) if verified is not None else body_actor
        task_id = fields.pop("id", None) or slug_from_title(fields["title"])
        now = self._now()
        with self._tx():
            if fields["parent_task_id"] is not None and not self._exists(fields["parent_task_id"]):
                raise WorkbenchInvalid("parent_task_id names no task")
            if self._exists(task_id):
                raise WorkbenchConflict("the id is taken")
            self._check_dependencies(task_id, fields["depends_on"])
            values = {"id": task_id, **{k: fields[k] for k in TASK_DEFAULTS}, "title": fields["title"],
                      "created_by": actor, "claimed_by": None, "claimed_at": None, "version": 1,
                      "created_at": now, "updated_at": now}
            values["labels"], values["acceptance"] = canonical_json(values["labels"]), canonical_json(values["acceptance"])
            values["depends_on"] = canonical_json(values["depends_on"])
            columns = list(values)
            self._write(
                f"INSERT INTO work_tasks ({', '.join(columns)}) VALUES ({', '.join('?' for _ in columns)})",
                tuple(self._param(values[c]) for c in columns),
            )
            meta: dict[str, Any] = {"status": fields["status"], "priority": fields["priority"]}
            if fields["run_id"] is not None:
                meta["run_id"] = fields["run_id"]
            if verified is not None:
                meta["verified_actor"] = verified
            events = [self._append(task_id, "created", actor, now, to_agent=fields["assignee_agent_id"], meta=meta)]
            return self._answer(task_id, events)

    def update_task(self, task_id: str, data: Any, *, trusted_actor: str | None = None) -> dict:
        check_task_id(task_id)
        changes, expected, body_actor = check_patch(data)
        verified = check_change_actor(trusted_actor) if trusted_actor is not None else None
        actor = work_actor_from_header(verified) if verified is not None else body_actor
        extra_meta = {"verified_actor": verified} if verified is not None else {}
        now = self._now()
        with self._tx():
            current = self._current(task_id, expected)
            if "parent_task_id" in changes and changes["parent_task_id"] is not None:
                if changes["parent_task_id"] == task_id:
                    raise WorkbenchInvalid("a task is not its own parent")
                if not self._exists(changes["parent_task_id"]):
                    raise WorkbenchInvalid("parent_task_id names no task")
            if "depends_on" in changes and changes["depends_on"] != current["depends_on"]:
                self._check_dependencies(task_id, changes["depends_on"])
            changed = [k for k, v in changes.items() if current[k] != v]
            if not changed:
                return self._answer(task_id, [])
            if (verified is not None and current["claimed_by"] not in (None, actor)
                    and ("status" in changed or "assignee_agent_id" in changed)):
                raise WorkbenchConflict(
                    "the task is claimed by another agent; only its holder may change its status or assignee"
                )
            merged = {**current, **changes}
            if "status" in changed and merged["status"] in CLOSED_STATUSES:
                merged["claimed_by"], merged["claimed_at"] = None, None
            self._save(task_id, merged, current["version"], now)
            events = []
            if "status" in changed:
                events.append(self._append(task_id, "status_changed", actor, now,
                                           meta={"from": current["status"], "to": merged["status"], **extra_meta}))
            if "run_id" in changed and merged["run_id"] is not None:
                events.append(self._append(task_id, "run_linked", actor, now,
                                           meta={"run_id": merged["run_id"], "previous": current["run_id"],
                                                 **extra_meta}))
            rest = [k for k in changed if k not in ("status",) and not (k == "run_id" and merged["run_id"] is not None)]
            if rest:
                events.append(self._append(task_id, "updated", actor, now,
                                           meta={"fields": sorted(rest), **extra_meta}))
            return self._answer(task_id, events)

    def claim(self, task_id: str, data: Any, *, trusted_actor: str | None = None) -> dict:
        check_task_id(task_id)
        _known(data, ("actor", "expected_version", "force", "force_reason"))
        if trusted_actor is not None:
            if "actor" in data and data["actor"] is not None:
                check_actor(data["actor"])
            verified: str | None = check_change_actor(trusted_actor)
            actor = work_actor_from_header(verified)
        else:
            if "actor" not in data:
                raise WorkbenchInvalid("a claim names its actor")
            verified = None
            actor = check_actor(data["actor"])
        expected, reason = _optional_version(data), _force(data)
        now = self._now()
        with self._tx():
            current = self._current(task_id, expected)
            if current["status"] in CLOSED_STATUSES:
                raise WorkbenchConflict(f"the task is {current['status']}; reopen it before claiming it")
            holder = current["claimed_by"]
            if holder == actor:
                return self._answer(task_id, [])  # already held by this actor: nothing changes
            if holder is not None and reason is None:
                raise WorkbenchConflict("the task is claimed by another agent; claim it with force and a force_reason")
            merged = {**current, "claimed_by": actor, "claimed_at": now, "assignee_agent_id": actor}
            if current["status"] in ("backlog", "ready"):
                merged["status"] = "in_progress"
            self._save(task_id, merged, current["version"], now)
            meta: dict = {"status_from": current["status"], "status_to": merged["status"], "forced": reason is not None}
            if reason is not None:
                meta.update(force_reason=reason, previous_claimant=holder)
            if verified is not None:
                meta["verified_actor"] = verified
            events = [self._append(task_id, "claimed", actor, now, from_agent=holder, to_agent=actor, meta=meta)]
            return self._answer(task_id, events)

    def release(self, task_id: str, data: Any, *, trusted_actor: str | None = None) -> dict:
        check_task_id(task_id)
        _known(data, ("actor", "expected_version", "force", "force_reason", "note"))
        if trusted_actor is not None:
            if "actor" in data and data["actor"] is not None:
                check_actor(data["actor"])
            verified: str | None = check_change_actor(trusted_actor)
            actor = work_actor_from_header(verified)
        else:
            if "actor" not in data:
                raise WorkbenchInvalid("a release names its actor")
            verified = None
            actor = check_actor(data["actor"])
        expected, reason = _optional_version(data), _force(data)
        note = _plain(data.get("note", ""), "note", 0, BODY_MAX, multiline=True)
        now = self._now()
        with self._tx():
            current = self._current(task_id, expected)
            holder = current["claimed_by"]
            if holder is None:
                raise WorkbenchConflict("the task is not claimed")
            if holder != actor and reason is None:
                raise WorkbenchConflict("the task is claimed by another agent; release it with force and a force_reason")
            merged = {**current, "claimed_by": None, "claimed_at": None}
            if current["status"] == "in_progress":
                merged["status"] = "ready"
            self._save(task_id, merged, current["version"], now)
            meta: dict = {"status_from": current["status"], "status_to": merged["status"], "forced": reason is not None}
            if reason is not None:
                meta["force_reason"] = reason
            if verified is not None:
                meta["verified_actor"] = verified
            events = [self._append(task_id, "released", actor, now, from_agent=holder, body=note, meta=meta)]
            return self._answer(task_id, events)

    def handoff(self, task_id: str, data: Any, *, trusted_actor: str | None = None) -> dict:
        check_task_id(task_id)
        _known(data, ("actor", "to_agent", "note", "status", "expected_version"))
        for required in ("to_agent", "note"):
            if required not in data:
                raise WorkbenchInvalid(f"a handoff names its {required}")
        if trusted_actor is not None:
            if "actor" in data and data["actor"] is not None:
                check_actor(data["actor"])
            verified: str | None = check_change_actor(trusted_actor)
            actor = work_actor_from_header(verified)
        else:
            if "actor" not in data:
                raise WorkbenchInvalid("a handoff names its actor")
            verified = None
            actor = check_actor(data["actor"])
        to_agent = check_actor(data["to_agent"], "to_agent")
        if to_agent == actor:
            raise WorkbenchInvalid("to_agent is another agent than the actor")
        note = _plain(data["note"], "note", 1, BODY_MAX, multiline=True)
        if not note.strip():
            raise WorkbenchInvalid("note is not only spaces")
        status = None if data.get("status") is None else _choice(data["status"], "status", TASK_STATUSES)
        if status in CLOSED_STATUSES:
            raise WorkbenchInvalid("a handoff does not close the task; set done or cancelled with a change instead")
        expected = _optional_version(data)
        now = self._now()
        with self._tx():
            current = self._current(task_id, expected)
            if current["status"] in CLOSED_STATUSES:
                raise WorkbenchConflict(f"the task is {current['status']}; reopen it before handing it off")
            if current["claimed_by"] not in (None, actor):
                raise WorkbenchConflict("the task is claimed by another agent; only its holder hands it off")
            new_status = status or ("ready" if current["status"] == "in_progress" else current["status"])
            merged = {**current, "assignee_agent_id": to_agent, "claimed_by": None, "claimed_at": None,
                      "status": new_status}
            self._save(task_id, merged, current["version"], now)
            meta: dict[str, Any] = {"status_from": current["status"], "status_to": new_status,
                                    "previous_assignee": current["assignee_agent_id"]}
            if verified is not None:
                meta["verified_actor"] = verified
            events = [self._append(task_id, "handoff", actor, now, from_agent=actor, to_agent=to_agent, body=note,
                                   meta=meta)]
            return self._answer(task_id, events)

    def comment(self, task_id: str, data: Any, *, trusted_actor: str | None = None) -> dict:
        check_task_id(task_id)
        _known(data, ("actor", "body"))
        if "body" not in data:
            raise WorkbenchInvalid("a comment names its body")
        if trusted_actor is not None:
            if "actor" in data and data["actor"] is not None:
                check_actor(data["actor"])
            verified: str | None = check_change_actor(trusted_actor)
            actor = work_actor_from_header(verified)
        else:
            if "actor" not in data:
                raise WorkbenchInvalid("a comment names its actor")
            verified = None
            actor = check_actor(data["actor"])
        body = _plain(data["body"], "body", 1, BODY_MAX, multiline=True)
        if not body.strip():
            raise WorkbenchInvalid("body is not only spaces")
        now = self._now()
        with self._tx():
            if not self._exists(task_id):
                raise WorkbenchNotFound("no such task")
            meta = {"verified_actor": verified} if verified is not None else {}
            events = [self._append(task_id, "comment", actor, now, body=body, meta=meta)]
            return self._answer(task_id, events)

    # --- inside a transaction ----------------------------------------------------------------------------------------

    def _check_dependencies(self, task_id: str, depends_on: list[str]) -> None:
        """Every task named exists, and waiting on them closes no cycle (`dependency_cycle`). Inside the transaction,
        so a change made at the same time is seen."""
        if not depends_on:
            return
        if task_id in depends_on:
            raise WorkbenchInvalid("dependency_cycle: a task does not depend on itself")
        self._lock_dependencies()
        edges = {r["id"]: _json_value(r["depends_on"]) for r in self._rows("SELECT id, depends_on FROM work_tasks", ())}
        if any(d not in edges for d in depends_on):
            raise WorkbenchInvalid("depends_on names no task")
        if find_cycle(task_id, depends_on, edges):
            raise WorkbenchInvalid("dependency_cycle: depends_on would close a cycle of tasks")

    def _decorate(self, tasks: list[dict]) -> list[dict]:
        """Each task with its derived `blocked_by` (the tasks it waits on that are not done) and `dag_ready`."""
        wanted = {d for t in tasks for d in t["depends_on"]}
        status: dict[str, str] = {}
        if wanted:
            status = {r["id"]: r["status"] for r in self._rows("SELECT id, status FROM work_tasks", ()) if r["id"] in wanted}
        for t in tasks:
            t["blocked_by"] = [d for d in t["depends_on"] if status.get(d) != "done"]
            t["dag_ready"] = t["status"] in READY_STATUSES and not t["blocked_by"]
        return tasks

    def _exists(self, task_id: str) -> bool:
        return bool(self._rows("SELECT 1 AS one FROM work_tasks WHERE id = ?", (task_id,)))

    def _current(self, task_id: str, expected: int | None) -> dict:
        rows = self._rows(f"SELECT {_TASK_COLUMNS} FROM work_tasks WHERE id = ?{self._for_update()}", (task_id,))
        if not rows:
            raise WorkbenchNotFound("no such task")
        current = _task(rows[0])
        current["claimed_at"] = rows[0]["claimed_at"]  # kept as stored, written back as it was
        if expected is not None and expected != current["version"]:
            raise WorkbenchConflict("the task changed since the version you read; read it again")
        return current

    def _save(self, task_id: str, merged: dict, version: int, now: datetime.datetime) -> None:
        row = {**merged, "labels": canonical_json(merged["labels"]), "acceptance": canonical_json(merged["acceptance"]),
               "depends_on": canonical_json(merged["depends_on"]), "updated_at": now}
        if isinstance(row["claimed_at"], str):
            row["claimed_at"] = datetime.datetime.fromisoformat(row["claimed_at"])
        changed = self._write(
            f"UPDATE work_tasks SET {', '.join(f'{c} = ?' for c in _SETTABLE)}, version = version + 1"
            " WHERE id = ? AND version = ?",
            tuple(self._param(row[c]) for c in _SETTABLE) + (task_id, version),
        )
        if changed != 1:
            raise WorkbenchConflict("the task changed meanwhile; read it again")

    def _append(self, task_id: str, kind: str, actor: str, now: datetime.datetime, *, from_agent: str | None = None,
                to_agent: str | None = None, body: str = "", meta: dict) -> int:
        if kind not in EVENT_KINDS:
            raise ValueError("an event kind is one of EVENT_KINDS")
        return self._insert_event(
            (task_id, kind, actor, from_agent, to_agent, body, canonical_json(meta), self._param(now))
        )

    def _answer(self, task_id: str, seqs: list[int]) -> dict:
        task = self._decorate([_task(self._rows(f"SELECT {_TASK_COLUMNS} FROM work_tasks WHERE id = ?", (task_id,))[0])])[0]
        events = []
        if seqs:
            marks = ", ".join("?" for _ in seqs)
            events = self._rows(f"SELECT {_EVENT_COLUMNS} FROM work_events WHERE seq IN ({marks}) ORDER BY seq",
                                tuple(seqs))
        return {"task": task, "events": [_event(e) for e in events]}

    # --- what a store supplies ---------------------------------------------------------------------------------------

    def _tx(self) -> Any:
        raise NotImplementedError

    def _rows(self, sql: str, params: tuple) -> list[dict]:
        raise NotImplementedError

    def _write(self, sql: str, params: tuple) -> int:
        raise NotImplementedError

    def _insert_event(self, values: tuple) -> int:
        raise NotImplementedError

    def _param(self, value: Any) -> Any:
        raise NotImplementedError

    def _has_label_sql(self) -> str:
        """A WHERE term taking (label, label): true when label is NULL or the task carries it."""
        raise NotImplementedError

    def _for_update(self) -> str:
        return ""

    def _lock_dependencies(self) -> None:
        """Serialize every dependency check of the board until the transaction ends, so two changes at once cannot each
        read the other's old edges and together close a cycle. SQLite's BEGIN IMMEDIATE already holds the file."""


SQLITE_WORK_SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS work_tasks (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description       TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 16000),
  status            TEXT NOT NULL DEFAULT 'ready'
                    CHECK (status IN ('backlog', 'ready', 'in_progress', 'review', 'blocked', 'done', 'cancelled')),
  priority          TEXT NOT NULL DEFAULT 'p1' CHECK (priority IN ('p0', 'p1', 'p2', 'p3')),
  assignee_agent_id TEXT,
  created_by        TEXT NOT NULL DEFAULT 'owner',
  claimed_by        TEXT,
  claimed_at        TEXT,
  parent_task_id    TEXT,
  run_id            TEXT,
  repo              TEXT NOT NULL DEFAULT '',
  spec_ref          TEXT NOT NULL DEFAULT '',
  labels            TEXT NOT NULL DEFAULT '[]' CHECK (json_type(labels) = 'array'),
  acceptance        TEXT NOT NULL DEFAULT '[]' CHECK (json_type(acceptance) = 'array'),
  version           INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  CHECK ((claimed_by IS NULL) = (claimed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS work_tasks_board ON work_tasks (status, priority, updated_at DESC);
CREATE INDEX IF NOT EXISTS work_tasks_assignee ON work_tasks (assignee_agent_id);
CREATE INDEX IF NOT EXISTS work_tasks_run ON work_tasks (run_id);
CREATE TABLE IF NOT EXISTS work_events (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    TEXT NOT NULL REFERENCES work_tasks (id) ON DELETE RESTRICT,
  kind       TEXT NOT NULL CHECK (kind IN ('created', 'updated', 'claimed', 'released', 'handoff', 'status_changed',
                                           'comment', 'run_linked')),
  actor      TEXT NOT NULL,
  from_agent TEXT,
  to_agent   TEXT,
  body       TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 8000),
  meta       TEXT NOT NULL DEFAULT '{}' CHECK (json_type(meta) = 'object'),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS work_events_task ON work_events (task_id, seq);
CREATE TRIGGER IF NOT EXISTS work_events_no_update BEFORE UPDATE ON work_events
  BEGIN SELECT RAISE(ABORT, 'work_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS work_events_no_delete BEFORE DELETE ON work_events
  BEGIN SELECT RAISE(ABORT, 'work_events is append-only'); END;
"""
# Spec 0040's column, added to a file made before it, last as in loop.work_tasks.
_SQLITE_ADDED = (("work_tasks", "depends_on", "TEXT NOT NULL DEFAULT '[]' CHECK (json_type(depends_on) = 'array')"),)


def _iso(value: datetime.datetime) -> str:
    # One fixed-width UTC form, so SQLite's text comparison is time order.
    return value.astimezone(datetime.timezone.utc).isoformat(timespec="microseconds")


class SqliteWorkStore(WorkStore):
    """The task board in a SQLite file (or memory), with the columns of PostgreSQL's `loop.work_tasks` and
    `loop.work_events`; it can share serve's --db file with the checkpoints and the workbench."""

    def __init__(self, path: str = ":memory:", clock: Callable[[], datetime.datetime] = utc_now) -> None:
        super().__init__(clock)
        self._lock = threading.RLock()
        self._depth = 0
        try:
            self._db = sqlite3.connect(str(path), isolation_level=None, check_same_thread=False, timeout=10)
            self._db.row_factory = sqlite3.Row
            self._db.executescript(SQLITE_WORK_SCHEMA)
            for table, column, kind in _SQLITE_ADDED:
                if column not in {r["name"] for r in self._db.execute(f"PRAGMA table_info({table})")}:
                    self._db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the task board cannot be opened ({exc.__class__.__name__})") from None

    def close(self) -> None:
        self._db.close()

    def _param(self, value: Any) -> Any:
        if isinstance(value, datetime.datetime):
            return _iso(value)
        if isinstance(value, bool):
            return int(value)
        return value

    def _has_label_sql(self) -> str:
        return "(CAST(? AS TEXT) IS NULL OR EXISTS (SELECT 1 FROM json_each(work_tasks.labels) WHERE json_each.value = ?))"

    @contextlib.contextmanager
    def _tx(self) -> Iterator[None]:
        """BEGIN IMMEDIATE, so a writer holds the file from its first read; nested calls join the outer one."""
        with self._lock:
            if self._depth:
                self._depth += 1
                try:
                    yield
                finally:
                    self._depth -= 1
                return
            try:
                self._db.execute("BEGIN IMMEDIATE")
            except sqlite3.Error as exc:
                raise WorkbenchError(f"the task board cannot be written ({exc.__class__.__name__})") from None
            self._depth = 1
            try:
                yield
            except BaseException:
                self._depth = 0
                with contextlib.suppress(sqlite3.Error):
                    self._db.execute("ROLLBACK")
                raise
            self._depth = 0
            try:
                self._db.execute("COMMIT")
            except sqlite3.Error as exc:
                raise WorkbenchError(f"the task board refused the change ({exc.__class__.__name__})") from None

    def _rows(self, sql: str, params: tuple) -> list[dict]:
        try:
            with self._lock:
                return [dict(r) for r in self._db.execute(sql, params).fetchall()]
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the task board cannot be read ({exc.__class__.__name__})") from None

    def _write(self, sql: str, params: tuple) -> int:
        try:
            with self._lock:
                return self._db.execute(sql, params).rowcount
        except sqlite3.IntegrityError as exc:
            if "UNIQUE" in str(exc):
                raise WorkbenchConflict("the id is taken") from None
            raise WorkbenchInvalid("the store refused a value") from None
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the task board refused the change ({exc.__class__.__name__})") from None

    def _insert_event(self, values: tuple) -> int:
        try:
            with self._lock:
                cur = self._db.execute(
                    "INSERT INTO work_events (task_id, kind, actor, from_agent, to_agent, body, meta, created_at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    values,
                )
                return int(cur.lastrowid)
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the task board refused the event ({exc.__class__.__name__})") from None
