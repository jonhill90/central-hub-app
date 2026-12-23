"""The shared task board for agents (spec 0039): the read tools work_list and work_get, and the admin tools
work_create, work_claim, work_update, work_handoff, work_release and work_comment.

The reads go straight to loop-engine's tables, `work_tasks` and `work_events` (schema `loop` in HUB_MCP_GRAPH_DSN, or
the SQLite file in HUB_MCP_LOOP_DB), through loops.py's read-only connections, with fixed statements and bound values;
a store that is off, unreachable or has no task board yet answers `{"available": false, "reason": <code>}`.

The changes never write the database from here: each is one call to `loop-engine serve`'s `/workbench/tasks/*`
through loop_control.py, so they are off until HUB_MCP_LOOP_API_URL is set, need a caller in HUB_MCP_ADMIN_GROUPS over
HTTP with sign-in, and get loop-engine's answer back redacted. loop-engine keeps the rules (one holder at a time,
`expected_version`, the append-only events); this module restates only the shape of each argument (AGENTS.md rule 9:
the routes, bodies and columns are the contract) and refuses a bad one with ValueError before any call.

Spec 0040: a task names the tasks it waits on (`depends_on`, at most 20 ids); work_create and work_update take it, and
loop-engine refuses one that names itself or closes a cycle (400, `dependency_cycle`). Every task read here carries the
same two derived fields loop-engine answers: `blocked_by` (the tasks it waits on that are not done) and `dag_ready`
(backlog or ready, and waiting on nothing).
"""

from __future__ import annotations

import re
import urllib.parse

from hub_mcp import auth, loop_control, loops

TASK_ID = re.compile(r"[a-z0-9][a-z0-9._-]{0,79}")
ACTOR = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
RUN_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
REPO = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,99}")
SPEC_REF = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/#-]{0,63}")
LABEL = re.compile(r"[a-z0-9][a-z0-9._:/-]{0,39}")
STATUSES = ("backlog", "ready", "in_progress", "review", "blocked", "done", "cancelled")
PRIORITIES = ("p0", "p1", "p2", "p3")
LIMIT_MAX = 200
EVENTS_MAX = 100
TITLE_MAX = 200
DESCRIPTION_MAX = 16_000
BODY_MAX = 8_000
REASON_MAX = 500
DEPENDS_MAX = 20
READY_STATUSES = ("backlog", "ready")
TABLES = ("work_tasks", "work_events")
TASK_NOT_FOUND = "task_not_found"
REASONS = frozenset({*loops.REASONS - {loops.RUN_NOT_FOUND}, TASK_NOT_FOUND})
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")  # control characters but tab and line breaks

TASK_COLUMNS = ("id", "title", "description", "status", "priority", "assignee_agent_id", "created_by", "claimed_by",
                "claimed_at", "parent_task_id", "run_id", "repo", "spec_ref", "labels", "acceptance", "version",
                "created_at", "updated_at", "depends_on")
LIST_COLUMNS = tuple(c for c in TASK_COLUMNS if c != "description")
EVENT_COLUMNS = ("seq", "kind", "actor", "from_agent", "to_agent", "body", "meta", "created_at")

# Each statement once, as in loops.py: {p} the table prefix, {t} a text parameter, {i} an integer one, {c} a byte-order
# collation for PostgreSQL, {label} whether the task's labels hold a text parameter (each store's own JSON test).
_STATEMENTS = {
    "list": "SELECT " + ", ".join(LIST_COLUMNS) + " FROM {p}work_tasks WHERE ({t} IS NULL OR status = {t})"
            " AND ({t} IS NULL OR assignee_agent_id = {t}) AND ({t} IS NULL OR priority = {t})"
            " AND ({t} IS NULL OR repo = {t}) AND ({t} IS NULL OR {label})"
            " ORDER BY priority, updated_at DESC, id{c} LIMIT {i}",
    "counts": "SELECT status, COUNT(*) FROM {p}work_tasks GROUP BY status",
    "statuses": "SELECT id, status FROM {p}work_tasks",
    "task": "SELECT " + ", ".join(TASK_COLUMNS) + " FROM {p}work_tasks WHERE id{c} = {t}",
    "events_total": "SELECT COUNT(*) FROM {p}work_events WHERE task_id{c} = {t}",
    "events": "SELECT " + ", ".join(EVENT_COLUMNS) + " FROM (SELECT " + ", ".join(EVENT_COLUMNS)
              + " FROM {p}work_events WHERE task_id{c} = {t} ORDER BY seq DESC LIMIT {i}) AS e ORDER BY seq",
}
SQLITE_SQL = {k: v.format(p="", t="?", i="?", c="",
                           label="EXISTS (SELECT 1 FROM json_each(work_tasks.labels) WHERE json_each.value = ?)")
              for k, v in _STATEMENTS.items()}
PG_SQL = {k: v.format(p="loop.", t="%s::text", i="%s::integer", c=' COLLATE "C"', label="jsonb_exists(labels, %s::text)")
          for k, v in _STATEMENTS.items()}


# --- the reads -----------------------------------------------------------------------------------------------------------


def _row(columns: tuple[str, ...], row) -> dict:
    out = dict(zip(columns, row))
    for key in ("labels", "acceptance", "meta", "depends_on"):
        if key in out:
            out[key] = loops._json(out[key])
    for key in ("claimed_at", "created_at", "updated_at"):
        if key in out:
            out[key] = None if out[key] is None else loops._time(out[key])
    return out


def _decorate(con, sql: dict, tasks: list[dict]) -> list[dict]:
    """Each task with its derived blocked_by and dag_ready, as loop-engine's work_store.py answers them."""
    wanted = {d for t in tasks for d in (t.get("depends_on") or [])}
    status = {i: s for i, s in con.execute(sql["statuses"]).fetchall() if i in wanted} if wanted else {}
    for t in tasks:
        t["depends_on"] = list(t.get("depends_on") or [])
        t["blocked_by"] = [d for d in t["depends_on"] if status.get(d) != "done"]
        t["dag_ready"] = t["status"] in READY_STATUSES and not t["blocked_by"]
    return tasks


def _check(value, what: str, pattern: re.Pattern, rule: str) -> None:
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError(f"{what} is {rule}")


def _check_choice(value, what: str, choices: tuple[str, ...]) -> None:
    if value not in choices:
        raise ValueError(f"{what} is one of {', '.join(choices)}")


def _check_task_id(task_id) -> None:
    _check(task_id, "task_id", TASK_ID, "1 to 80 lower-case letters, digits, '.', '_' or '-', starting with one of the first two")


def _check_actor(value, what: str = "actor") -> None:
    _check(value, what, ACTOR, "1 to 64 lower-case letters, digits, '.', '_' or '-', starting with one of the first two")


def work_list(status: str | None = None, assignee: str | None = None, priority: str | None = None,
              repo: str | None = None, label: str | None = None, limit: int = 50) -> dict:
    """The board's tasks (without their descriptions), p0 first, then the last changed first; every status's count."""
    if status is not None:
        _check_choice(status, "status", STATUSES)
    if assignee is not None:
        _check_actor(assignee, "assignee")
    if priority is not None:
        _check_choice(priority, "priority", PRIORITIES)
    if repo is not None:
        _check(repo, "repo", REPO, "1 to 100 letters, digits, '.', '_', '/' or '-'")
    if label is not None:
        _check(label, "label", LABEL, "1 to 40 lower-case letters, digits, '.', '_', ':', '/' or '-'")
    if type(limit) is not int or not 1 <= limit <= LIMIT_MAX:
        raise ValueError(f"limit must be an integer from 1 to {LIMIT_MAX}")

    def run(con, sql: dict) -> dict:
        params = (status, status, assignee, assignee, priority, priority, repo, repo, label, label, limit + 1)
        rows = _decorate(con, sql, [_row(LIST_COLUMNS, r) for r in con.execute(sql["list"], params).fetchall()])
        counts = {s: 0 for s in STATUSES}
        for status_name, n in con.execute(sql["counts"]).fetchall():
            counts[status_name] = int(n)
        return {"filters": {"status": status, "assignee": assignee, "priority": priority, "repo": repo,
                            "label": label},
                "limit": limit, "count": len(rows[:limit]), "truncated": len(rows) > limit,
                "counts_by_status": counts, "tasks": rows[:limit]}

    return loops._read(run, TABLES, (SQLITE_SQL, PG_SQL))


def work_get(task_id: str) -> dict:
    """One task with its description, and its newest EVENTS_MAX events in order: the claims, handoffs, status changes
    and comments."""
    _check_task_id(task_id)

    def run(con, sql: dict) -> dict:
        row = con.execute(sql["task"], (task_id,)).fetchone()
        if row is None:
            raise loops._Absent(TASK_NOT_FOUND)
        events = [_row(EVENT_COLUMNS, r) for r in con.execute(sql["events"], (task_id, EVENTS_MAX)).fetchall()]
        total = con.execute(sql["events_total"], (task_id,)).fetchone()[0]
        task = _decorate(con, sql, [_row(TASK_COLUMNS, row)])[0]
        return {"task": task, "events_total": total, "events_truncated": total > len(events),
                "events": events}

    return loops._read(run, TABLES, (SQLITE_SQL, PG_SQL))


# --- the changes, through loop-engine ------------------------------------------------------------------------------------


def _check_text(value, what: str, low: int, high: int, *, multiline: bool = False) -> None:
    if not isinstance(value, str) or not low <= len(value) <= high or (low and not value.strip()):
        raise ValueError(f"{what} is {low} to {high} characters{', not only spaces' if low else ''}")
    if _CONTROL.search(value) or (not multiline and re.search(r"[\t\n\r]", value)):
        raise ValueError(f"{what} has a control character" + ("" if multiline else " or a line break"))


def _check_version(value, what: str = "expected_version") -> None:
    if type(value) is not int or value < 1:
        raise ValueError(f"{what} is a whole number from 1")


def _check_fields(fields: dict) -> None:
    """The shape of each task field named; loop-engine checks each again, and the rules between them."""
    for key, value in fields.items():
        if key == "title":
            _check_text(value, "title", 1, TITLE_MAX)
        elif key == "description":
            _check_text(value, "description", 0, DESCRIPTION_MAX, multiline=True)
        elif key == "status":
            _check_choice(value, "status", STATUSES)
        elif key == "priority":
            _check_choice(value, "priority", PRIORITIES)
        elif key in ("assignee_agent_id",) and value is not None:
            _check_actor(value, key)
        elif key in ("task_id", "parent_task_id") and value is not None:
            _check(value, key, TASK_ID, "1 to 80 lower-case letters, digits, '.', '_' or '-'")
        elif key == "run_id" and value is not None:
            _check(value, "run_id", RUN_ID, "1 to 128 letters, digits, '.', '_' or '-'")
        elif key == "repo" and value != "":
            _check(value, "repo", REPO, "empty or 1 to 100 letters, digits, '.', '_', '/' or '-'")
        elif key == "spec_ref" and value != "":
            _check(value, "spec_ref", SPEC_REF, "empty or 1 to 64 letters, digits, '.', '_', ':', '/', '#' or '-'")
        elif key == "labels":
            if not isinstance(value, list) or len(value) > 20:
                raise ValueError("labels is a list of at most 20 labels")
            for label in value:
                _check(label, "each label", LABEL, "1 to 40 lower-case letters, digits, '.', '_', ':', '/' or '-'")
        elif key == "acceptance":
            if not isinstance(value, list) or len(value) > 30:
                raise ValueError("acceptance is a list of at most 30 criteria")
            for item in value:
                if (not isinstance(item, dict) or "text" not in item or set(item) - {"text", "done"}
                        or type(item.get("done", False)) is not bool):
                    raise ValueError('each acceptance criterion is {"text": "...", "done": true | false}')
                _check_text(item["text"], "each acceptance criterion's text", 1, 500)
        elif key == "depends_on":
            if not isinstance(value, list) or len(value) > DEPENDS_MAX:
                raise ValueError(f"depends_on is a list of at most {DEPENDS_MAX} task ids")
            for item in value:
                _check(item, "each of depends_on", TASK_ID, "1 to 80 lower-case letters, digits, '.', '_' or '-'")
        elif key == "actor":
            _check_actor(value)
        elif key == "expected_version":
            _check_version(value)


def _given(**values) -> dict:
    return {k: v for k, v in values.items() if v is not None}


def _path(task_id: str, action: str | None = None) -> str:
    path = f"/workbench/tasks/{urllib.parse.quote(task_id, safe='')}"
    return path + (f"/{action}" if action else "")


def _effective_actor(given: str | None) -> str | None:
    """Server-side verified OIDC actor wins over any caller-supplied actor parameter (D-0073 rule 5)."""
    principal = auth.current_actor()
    if principal:
        return auth.work_actor_from_principal(principal)
    return given


def create(title: str, description: str | None = None, priority: str | None = None, status: str | None = None,
           assignee_agent_id: str | None = None, repo: str | None = None, spec_ref: str | None = None,
           labels: list[str] | None = None, acceptance: list[dict] | None = None, task_id: str | None = None,
           parent_task_id: str | None = None, run_id: str | None = None, actor: str | None = None,
           depends_on: list[str] | None = None) -> dict:
    """POST /workbench/tasks: a new task, and its `created` event."""
    base = _given(title=title, description=description, priority=priority, status=status,
                  assignee_agent_id=assignee_agent_id, repo=repo, spec_ref=spec_ref, labels=labels,
                  acceptance=acceptance, parent_task_id=parent_task_id, run_id=run_id, actor=actor,
                  depends_on=depends_on)
    if task_id is not None:
        base["id"] = task_id

    def check() -> None:
        if status in ("done", "cancelled"):
            raise ValueError("a new task is not done or cancelled")
        _check_fields({**base, "title": title, **({"task_id": task_id} if task_id is not None else {})})

    def path_and_body() -> tuple[str, dict]:
        body = dict(base)
        effective = _effective_actor(actor)
        if effective is not None:
            body["actor"] = effective
        return "/workbench/tasks", body

    return loop_control._control(check, path_and_body)


def claim(task_id: str, actor: str, expected_version: int | None = None, force: bool = False,
          force_reason: str | None = None) -> dict:
    """POST /workbench/tasks/<id>/claim: hold the task as actor; another holder needs force and a force_reason."""

    def check() -> None:
        _check_task_id(task_id)
        _check_fields(_given(actor=actor, expected_version=expected_version))
        if type(force) is not bool:
            raise ValueError("force is true or false")
        if force and force_reason is None:
            raise ValueError("force needs a force_reason, which the claimed event keeps")
        if force_reason is not None:
            if not force:
                raise ValueError("force_reason goes with force: true")
            _check_text(force_reason, "force_reason", 1, REASON_MAX)

    def path_and_body() -> tuple[str, dict]:
        body = _given(actor=_effective_actor(actor), expected_version=expected_version, force_reason=force_reason)
        if force:
            body["force"] = True
        return _path(task_id, "claim"), body

    return loop_control._control(check, path_and_body)


def release(task_id: str, actor: str, note: str | None = None, expected_version: int | None = None,
            force: bool = False, force_reason: str | None = None) -> dict:
    """POST /workbench/tasks/<id>/release: let the hold go (in_progress goes back to ready)."""

    def check() -> None:
        _check_task_id(task_id)
        _check_fields(_given(actor=actor, expected_version=expected_version))
        if note is not None:
            _check_text(note, "note", 0, BODY_MAX, multiline=True)
        if type(force) is not bool or (force and force_reason is None) or (force_reason is not None and not force):
            raise ValueError("force and force_reason go together")
        if force_reason is not None:
            _check_text(force_reason, "force_reason", 1, REASON_MAX)

    def path_and_body() -> tuple[str, dict]:
        body = _given(actor=_effective_actor(actor), note=note, expected_version=expected_version,
                      force_reason=force_reason)
        if force:
            body["force"] = True
        return _path(task_id, "release"), body

    return loop_control._control(check, path_and_body)


def update(task_id: str, expected_version: int, status: str | None = None, priority: str | None = None,
           assignee_agent_id: str | None = None, run_id: str | None = None, acceptance: list[dict] | None = None,
           description: str | None = None, title: str | None = None, labels: list[str] | None = None,
           repo: str | None = None, spec_ref: str | None = None, actor: str | None = None,
           depends_on: list[str] | None = None) -> dict:
    """PATCH /workbench/tasks/<id>: change the fields named, if the task is still at expected_version. depends_on
    replaces the list ([] clears it)."""
    base = _given(expected_version=expected_version, status=status, priority=priority,
                  assignee_agent_id=assignee_agent_id, run_id=run_id, acceptance=acceptance, description=description,
                  title=title, labels=labels, repo=repo, spec_ref=spec_ref, actor=actor, depends_on=depends_on)

    def check() -> None:
        _check_task_id(task_id)
        _check_version(expected_version)
        _check_fields(base)
        if len(base) == 1 + (actor is not None):
            raise ValueError("an update names at least one field to change")

    def path_and_body() -> tuple[str, dict, str]:
        body = dict(base)
        effective = _effective_actor(actor)
        if effective is not None:
            body["actor"] = effective
        return _path(task_id), body, "PATCH"

    return loop_control._control(check, path_and_body)


def handoff(task_id: str, actor: str, to_agent: str, note: str, status: str | None = None,
            expected_version: int | None = None) -> dict:
    """POST /workbench/tasks/<id>/handoff: give the task to to_agent with a note; the hold is cleared."""

    def check() -> None:
        _check_task_id(task_id)
        _check_fields(_given(actor=actor, status=status, expected_version=expected_version))
        _check_actor(to_agent, "to_agent")
        effective = _effective_actor(actor)
        if to_agent == effective:
            raise ValueError("to_agent is another agent than the actor")
        _check_text(note, "note", 1, BODY_MAX, multiline=True)
        if status in ("done", "cancelled"):
            raise ValueError("a handoff does not close the task; use work_update")

    def path_and_body() -> tuple[str, dict]:
        body = _given(actor=_effective_actor(actor), to_agent=to_agent, note=note, status=status,
                      expected_version=expected_version)
        return _path(task_id, "handoff"), body

    return loop_control._control(check, path_and_body)


def comment(task_id: str, actor: str, body: str) -> dict:
    """POST /workbench/tasks/<id>/comment: one comment on the task's timeline."""

    def check() -> None:
        _check_task_id(task_id)
        _check_actor(actor)
        _check_text(body, "body", 1, BODY_MAX, multiline=True)

    return loop_control._control(
        check,
        lambda: (_path(task_id, "comment"), {"actor": _effective_actor(actor), "body": body}),
    )
