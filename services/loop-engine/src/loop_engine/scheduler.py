"""Scheduled loop triggers and serve's opt-in scheduler (spec 0047). Standard library only.

A scheduled trigger (`loop.scheduled_triggers`, or the workbench file's `scheduled_triggers`) names a graph file in
serve's `--graphs-dir`, an interval of 60 seconds to 7 days, and the run's payload, `{"inputs": {...}, "dry_run": bool}`
(a dry run unless it says otherwise; no value shaped like a key, so facts_reader may read the row). It is off until it
is enabled; `next_run_at` is set exactly while it is on.

The scheduler is off by default: `serve --enable-scheduler` (or LOOP_ENGINE_ENABLE_SCHEDULER=1) starts one daemon
thread that ticks every `tick_seconds`. A tick reads the enabled triggers that are due and, for each, claims it by
compare and set: one UPDATE that moves `next_run_at` on to now + interval only WHERE it still holds the value the tick
read. Only the tick whose UPDATE changed the row starts the run, so two ticks, or two servers on one database, never
start one firing twice. The run's id is the trigger's and the firing's time (`sch-...-YYYYMMDDTHHMMSSZ`), so even a
second start of the same firing would be the dispatcher's 409. A firing missed while the server was down is not
repeated: the next one is now + interval. The run is started through the dispatcher (`POST /runs`'s own checks, slots,
pressure gate and dry or live rule); its id goes to `last_run_id`, a refusal's fixed sentence to `last_error`.

With the scheduler off, `GET /workbench/schedules` says so (`scheduler_enabled: false`) and nothing starts on its own;
`trigger` (Run Now) starts a trigger's run either way, on or off, and leaves `next_run_at` as it was. Each create,
change, deletion and Run Now is a `schedule` row of the change trail; a tick's firing is not (its run is the record).
"""

from __future__ import annotations

import contextlib
import datetime
import json
import os
import re
import secrets
import sys
import threading
from typing import Any, Callable

from .checkpoint import iso_utc
from .dispatch import GRAPH_FILE, INPUT_KEY, MAX_INPUT, MAX_INPUTS, Dispatcher, DispatchRefused
from .policy_gate import utc_now
from .work_store import looks_like_a_credential
from .workbench import (
    SLUG,
    WorkbenchConflict,
    WorkbenchInvalid,
    WorkbenchNotFound,
    WorkbenchStore,
    _text,
    check_change_actor,
    looks_like_a_key,
)

ENV = "LOOP_ENGINE_ENABLE_SCHEDULER"
SCHEDULE_ID = re.compile(r"^sch-[0-9a-f]{8,64}$")
SECRET_INPUT_KEY = re.compile(
    r"(?:^|_)(?:password|passwd|pwd|secret|token|api_key|apikey|private_key|credential|cred|auth|authorization|bearer|cookie|session_key|access_key|dsn)(?:_|$)",
    re.IGNORECASE,
)
GRAPH_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}/v[0-9]{1,4}$")
INTERVAL_MIN = 60
INTERVAL_MAX = 604_800
TICK_DEFAULT = 15
TICK_MIN, TICK_MAX = 1, 3600
DUE_MAX = 20  # triggers one tick starts at most; the rest are due at the next tick
LIST_MAX = 200
ERROR_MAX = 500
FIELDS = ("name", "graph_id", "agent_id", "interval_seconds", "payload", "enabled")
COLUMNS = ("schedule_id, name, graph_id, agent_id, interval_seconds, payload_json, enabled, last_run_id, last_run_at,"
           " next_run_at, last_error, created_by, created_at, updated_at")
DISPATCH_OFF = "scheduled loops need serve's --graphs-dir; nothing was saved"


class SchedulerOff(Exception):
    """serve has no dispatcher, so no graph can be named or started (503)."""


def enabled_from_env(flag: bool, environ: Any = None) -> bool:
    env = os.environ if environ is None else environ
    return bool(flag) or str(env.get(ENV, "")).strip() == "1"


def check_schedule_id(value: Any) -> str:
    if not isinstance(value, str) or not SCHEDULE_ID.match(value):
        raise WorkbenchInvalid("a schedule id is sch- and 8 to 64 lower-case hex digits")
    return value


def check_payload(value: Any) -> dict:
    """{"inputs"?: {name: text}, "dry_run"?: bool}: inputs as POST /runs takes them (at most MAX_INPUTS, names
    snake_case, values text of at most MAX_INPUT characters with no NUL), none shaped like a key; dry_run true unless
    it says false."""
    if not isinstance(value, dict) or set(value) - {"inputs", "dry_run"}:
        raise WorkbenchInvalid('payload is {"inputs"?: {...}, "dry_run"?: true | false} and nothing else')
    inputs = value.get("inputs", {})
    if not isinstance(inputs, dict) or len(inputs) > MAX_INPUTS:
        raise WorkbenchInvalid(f"payload.inputs is a JSON object of at most {MAX_INPUTS} entries")
    for key, item in inputs.items():
        if not isinstance(key, str) or not INPUT_KEY.match(key):
            raise WorkbenchInvalid("an input's name is lower-case snake_case, 1 to 64 characters")
        if SECRET_INPUT_KEY.search(key):
            raise WorkbenchInvalid("an input name looks like a key or secret; a schedule names where one is kept, never it")
        if not isinstance(item, str) or len(item) > MAX_INPUT or "\x00" in item:
            raise WorkbenchInvalid(f"an input's value is text of at most {MAX_INPUT} characters with no NUL")
        if looks_like_a_key(item) or looks_like_a_credential(item) or looks_like_a_credential(f"{key}={item}"):
            raise WorkbenchInvalid("an input looks like it holds a key; a schedule names where one is kept, never it")
    dry_run = value.get("dry_run", True)
    if not isinstance(dry_run, bool):
        raise WorkbenchInvalid("payload.dry_run is true or false")
    return {"inputs": dict(inputs), "dry_run": dry_run}


def _interval(value: Any) -> int:
    if type(value) is not int or not INTERVAL_MIN <= value <= INTERVAL_MAX:
        raise WorkbenchInvalid(f"interval_seconds is a whole number from {INTERVAL_MIN} to {INTERVAL_MAX}")
    return value


def _flag(value: Any) -> bool:
    if not isinstance(value, bool):
        raise WorkbenchInvalid("enabled is true or false")
    return value


def _agent(store: WorkbenchStore, value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not SLUG.match(value):
        raise WorkbenchInvalid("agent_id is null or an agent's id")
    if store.get_agent(value) is None:
        raise WorkbenchInvalid("agent_id names no workbench agent")
    return value


def resolve_graph(dispatcher: Dispatcher | None, value: Any) -> str:
    """The graph file a schedule names: a file name in --graphs-dir, or a valid graph's id there (`name/v1`)."""
    if dispatcher is None:
        raise SchedulerOff(DISPATCH_OFF)
    if isinstance(value, str) and GRAPH_FILE.match(value) and ".." not in value:
        with contextlib.suppress(DispatchRefused):
            dispatcher.graph_path(value)
            entry = next((e for e in dispatcher.catalog() if e["name"] == value), None)
            if entry is not None and entry["valid"]:
                return value
    if isinstance(value, str) and GRAPH_ID.match(value):
        for entry in dispatcher.catalog():
            if entry["valid"] and entry.get("id") == value:
                return entry["name"]
    raise WorkbenchInvalid("graph_id names no valid graph in serve's --graphs-dir")


def _schedule(row: dict) -> dict:
    payload = row["payload_json"]
    payload = json.loads(payload) if isinstance(payload, str) else payload
    return {
        "schedule_id": row["schedule_id"], "name": row["name"], "graph_id": row["graph_id"],
        "agent_id": row["agent_id"], "interval_seconds": int(row["interval_seconds"]),
        "payload": {"inputs": dict(payload.get("inputs", {})), "dry_run": payload.get("dry_run", True) is not False},
        "enabled": bool(row["enabled"]), "last_run_id": row["last_run_id"],
        "last_run_at": iso_utc(row["last_run_at"]), "next_run_at": iso_utc(row["next_run_at"]),
        "last_error": row["last_error"], "created_by": row["created_by"],
        "created_at": iso_utc(row["created_at"]), "updated_at": iso_utc(row["updated_at"]),
    }


def _summary(row: dict) -> str:
    state = "enabled" if row["enabled"] else "paused"
    return f"graph {row['graph_id']}; every {row['interval_seconds']} s; {state}"


def firing_run_id(schedule_id: str, at: datetime.datetime, manual: bool = False) -> str:
    stamp = at.astimezone(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    return f"{schedule_id}-{stamp}" + (f"-now-{secrets.token_hex(3)}" if manual else "")


class Scheduler:
    """The routes' rules and, when `enabled`, the tick thread. `dispatcher` starts the runs (None: nothing can be named
    or started, 503); `workbench_factory` opens the store a tick reads (the routes pass their own)."""

    def __init__(
        self,
        workbench_factory: Callable[[], WorkbenchStore] | None = None,
        dispatcher: Dispatcher | None = None,
        *,
        enabled: bool = False,
        tick_seconds: int = TICK_DEFAULT,
        clock: Callable[[], datetime.datetime] = utc_now,
        quiet: bool = False,
    ) -> None:
        if type(tick_seconds) is not int or not TICK_MIN <= tick_seconds <= TICK_MAX:
            raise ValueError(f"tick_seconds is a whole number from {TICK_MIN} to {TICK_MAX}")
        if enabled and (workbench_factory is None or dispatcher is None):
            raise ValueError("the scheduler needs a workbench store and --graphs-dir")
        self.workbench_factory = workbench_factory
        self.dispatcher = dispatcher
        self.enabled = enabled
        self.tick_seconds = tick_seconds
        self.clock = clock
        self.quiet = quiet
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    # --- reads -----------------------------------------------------------------------------------------------------------

    def get(self, store: WorkbenchStore, schedule_id: str) -> dict:
        rows = store._rows(f"SELECT {COLUMNS} FROM scheduled_triggers WHERE schedule_id = ?",
                           (check_schedule_id(schedule_id),))
        if not rows:
            raise WorkbenchNotFound("no such schedule")
        return _schedule(rows[0])

    def listing(self, store: WorkbenchStore) -> dict:
        rows = store._rows(f"SELECT {COLUMNS} FROM scheduled_triggers ORDER BY name, schedule_id LIMIT ?", (LIST_MAX,))
        schedules = [_schedule(r) for r in rows]
        return {"scheduler_enabled": self.enabled, "tick_seconds": self.tick_seconds,
                "dispatch_enabled": self.dispatcher is not None, "schedules": schedules, "count": len(schedules)}

    # --- writes ----------------------------------------------------------------------------------------------------------

    def create(self, store: WorkbenchStore, body: Any, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        if not isinstance(body, dict) or set(body) - set(FIELDS):
            raise WorkbenchInvalid(f"a schedule takes {', '.join(FIELDS)}")
        for required in ("name", "graph_id", "interval_seconds"):
            if required not in body:
                raise WorkbenchInvalid(f"a new schedule names {required}")
        name = _text(body["name"], "name", 1, 128)
        if looks_like_a_key(name):
            raise WorkbenchInvalid("name looks like it holds a key")
        interval = _interval(body["interval_seconds"])
        payload = check_payload(body.get("payload", {}))
        enabled = _flag(body.get("enabled", False))
        agent_id = _agent(store, body.get("agent_id"))
        graph = resolve_graph(self.dispatcher, body["graph_id"])
        now = self.clock()
        schedule_id = "sch-" + secrets.token_hex(8)
        with store._tx():
            store._write(
                f"INSERT INTO scheduled_triggers ({COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?, ?, ?)",
                (schedule_id, name, graph, agent_id, interval, json.dumps(payload, sort_keys=True),
                 store._param(enabled), store._param(now + datetime.timedelta(seconds=interval)) if enabled else None,
                 actor, store._param(now), store._param(now)),
            )
            made = self.get(store, schedule_id)
            store._record_change("schedule", schedule_id, "created", actor, sorted(body), _summary(made))
        return made

    def update(self, store: WorkbenchStore, schedule_id: str, body: Any, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        if not isinstance(body, dict) or not body or set(body) - set(FIELDS):
            raise WorkbenchInvalid(f"a change names one or more of {', '.join(FIELDS)}")
        current = self.get(store, schedule_id)
        merged = dict(current)
        if "name" in body:
            merged["name"] = _text(body["name"], "name", 1, 128)
            if looks_like_a_key(merged["name"]):
                raise WorkbenchInvalid("name looks like it holds a key")
        if "interval_seconds" in body:
            merged["interval_seconds"] = _interval(body["interval_seconds"])
        if "payload" in body:
            merged["payload"] = check_payload(body["payload"])
        if "enabled" in body:
            merged["enabled"] = _flag(body["enabled"])
        if "agent_id" in body:
            merged["agent_id"] = _agent(store, body["agent_id"])
        if "graph_id" in body:
            merged["graph_id"] = resolve_graph(self.dispatcher, body["graph_id"])
        now = self.clock()
        next_run = current["next_run_at"]
        if not merged["enabled"]:
            next_run = None
        elif not current["enabled"] or merged["interval_seconds"] != current["interval_seconds"]:
            next_run = now + datetime.timedelta(seconds=merged["interval_seconds"])
        else:
            next_run = datetime.datetime.fromisoformat(next_run)
        with store._tx():
            store._write(
                "UPDATE scheduled_triggers SET name = ?, graph_id = ?, agent_id = ?, interval_seconds = ?,"
                " payload_json = ?, enabled = ?, next_run_at = ?, updated_at = ? WHERE schedule_id = ?",
                (merged["name"], merged["graph_id"], merged["agent_id"], merged["interval_seconds"],
                 json.dumps(merged["payload"], sort_keys=True), store._param(merged["enabled"]),
                 None if next_run is None else store._param(next_run), store._param(now), schedule_id),
            )
            after = self.get(store, schedule_id)
            changed = sorted(k for k in FIELDS if after[k] != current[k])
            store._record_change("schedule", schedule_id, "updated", actor, changed, _summary(after))
        return after

    def delete(self, store: WorkbenchStore, schedule_id: str, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        current = self.get(store, schedule_id)
        with store._tx():
            if store._write("DELETE FROM scheduled_triggers WHERE schedule_id = ?", (schedule_id,)) != 1:
                raise WorkbenchNotFound("no such schedule")
            store._record_change("schedule", schedule_id, "deleted", actor, [], _summary(current))
        return {"deleted": True, "schedule_id": schedule_id}

    # --- starting runs ---------------------------------------------------------------------------------------------------

    def trigger(self, store: WorkbenchStore, schedule_id: str, *, actor: str | None = None) -> dict:
        """Run Now: the trigger's run started at once, scheduler on or off; next_run_at is left as it was. A refusal is
        kept in last_error and raised (the dispatcher's status and sentence)."""
        actor = check_change_actor(actor)
        current = self.get(store, schedule_id)
        if self.dispatcher is None:
            raise SchedulerOff(DISPATCH_OFF)
        now = self.clock()
        run_id = firing_run_id(schedule_id, now, manual=True)
        try:
            started = self._start(current, run_id)
        except DispatchRefused as exc:
            self._record(store, schedule_id, None, now, _error(exc))
            raise
        self._record(store, schedule_id, run_id, now, None)
        with store._tx():
            store._record_change("schedule", schedule_id, "executed", actor, [], f"run now; run {run_id}")
        return {"schedule": self.get(store, schedule_id), "run_id": started["run_id"], "status": started["status"]}

    def tick(self) -> list[str]:
        """One pass: every due trigger claimed by compare and set, and its run started; the run ids started."""
        if self.workbench_factory is None or self.dispatcher is None:
            return []
        started: list[str] = []
        with contextlib.closing(self.workbench_factory()) as store:
            now = self.clock()
            due = store._rows(
                f"SELECT {COLUMNS} FROM scheduled_triggers WHERE enabled = ? AND next_run_at <= ?"
                " ORDER BY next_run_at, schedule_id LIMIT ?", (store._param(True), store._param(now), DUE_MAX))
            for row in due:
                if not self.claim(store, row, now):
                    continue  # another tick or server took this firing
                schedule = _schedule(row)
                run_id = firing_run_id(schedule["schedule_id"], now)
                try:
                    self._start(schedule, run_id)
                except DispatchRefused as exc:
                    self._record(store, schedule["schedule_id"], None, None, _error(exc))
                    self._log(f"schedule {schedule['schedule_id']} refused ({exc.status})")
                    continue
                except Exception as exc:  # noqa: BLE001 - a fixed line; the next firing tries again
                    self._record(store, schedule["schedule_id"], None, None, "the run could not be started")
                    self._log(f"schedule {schedule['schedule_id']} failed on {exc.__class__.__name__}")
                    continue
                self._record(store, schedule["schedule_id"], run_id, None, None)
                started.append(run_id)
        return started

    def claim(self, store: WorkbenchStore, row: dict, now: datetime.datetime) -> bool:
        """Move the firing's next_run_at on, only WHERE it still holds what was read: True for the one claimant."""
        interval = int(row["interval_seconds"])
        return store._write(
            "UPDATE scheduled_triggers SET next_run_at = ?, last_run_at = ?, updated_at = ?"
            " WHERE schedule_id = ? AND enabled = ? AND next_run_at = ?",
            (store._param(now + datetime.timedelta(seconds=interval)), store._param(now), store._param(now),
             row["schedule_id"], store._param(True), row["next_run_at"]),
        ) == 1

    def _start(self, schedule: dict, run_id: str) -> dict:
        inputs = dict(schedule["payload"]["inputs"])
        if schedule["agent_id"]:
            # Always persist the schedule's owning agent_id on the run so resume/recovery
            # enforces emergency-stop and hard_exclusion even if payload had MAX_INPUTS keys.
            inputs["agent_id"] = schedule["agent_id"]
        return self.dispatcher.start(  # type: ignore[union-attr]
            {"graph": schedule["graph_id"], "run_id": run_id, "inputs": inputs, "dry_run": schedule["payload"]["dry_run"]},
            agent_id=schedule["agent_id"] or None,
        )

    def _record(self, store: WorkbenchStore, schedule_id: str, run_id: str | None, at: datetime.datetime | None,
                error: str | None) -> None:
        sets, params = ["last_error = ?", "updated_at = ?"], [error, store._param(self.clock())]
        if run_id is not None:
            sets.append("last_run_id = ?")
            params.append(run_id)
        if at is not None:
            sets.append("last_run_at = ?")
            params.append(store._param(at))
        with contextlib.suppress(WorkbenchConflict, WorkbenchInvalid):
            store._write(f"UPDATE scheduled_triggers SET {', '.join(sets)} WHERE schedule_id = ?",
                         (*params, schedule_id))

    # --- the thread ------------------------------------------------------------------------------------------------------

    def start(self) -> None:
        if not self.enabled or self._thread is not None:
            return
        self._thread = threading.Thread(target=self._loop, name="loop-engine-scheduler", daemon=True)
        self._thread.start()

    def stop(self, timeout: float | None = 5.0) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout)

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.tick()
            except Exception as exc:  # noqa: BLE001 - a fixed line; the store's text could name the server
                self._log(f"scheduler tick failed on {exc.__class__.__name__}")
            self._stop.wait(self.tick_seconds)

    def _log(self, line: str) -> None:
        if not self.quiet:
            sys.stderr.write(f"loop-engine scheduler: {line}\n")


def _error(exc: DispatchRefused) -> str:
    return f"{exc.status}: {exc.message}"[:ERROR_MAX]
