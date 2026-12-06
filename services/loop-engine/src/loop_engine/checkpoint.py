"""Append-only checkpoints and the recovery frontier (spec 0019).

`CheckpointStore` keeps every run in SQLite (the standard library's `sqlite3`), with the same tables and columns as
the PostgreSQL 16 schema `loop` in `sql/loop_schema.sql`, so a run's rows load into either. Steps and events are never
updated or deleted (triggers refuse it in both). A step is written once it has settled, so a run that stops at any
point, a crash included, resumes from its frontier without running a settled step again.

A step row is *settled* when its status is `ok` or it carries a verdict (a judge or script that crashed or answered
malformed still settled as BLOCKED, and the run routed on that). A worker that crashed leaves an unsettled row, and
a resumed run tries it again; each try is its own row.

A run whose end was not observed (a timeout, an answer that could not be read) is UNKNOWN (spec 0028): not final, and
still holding its slot and its changed files, until positive evidence frees it (`reclaim.py`): `reclaim_unknown`
then makes it FAILED and records a `reclaim_freed` event in one transaction (spec 0031). A step's or run's cost is None
when the harness did not report one, never 0. Columns added since a table's first release (`ADDED_COLUMNS`) are added
to an older SQLite file when it is opened; its status and event-kind CHECKs stay as they were made, so an older file
refuses UNKNOWN, collision_override and reclaim_freed until it is made again.

Spec 0040: a run row records whether it was started as a dry run (`dry_run`, true for a row made before the column),
and a step index settles once: a unique index over the settled rows (status ok, or a verdict) refuses a second, while a
crashed worker's unsettled row and its retry at the same index are both kept.

Spec 0044 (Audit #11): a run holds a lease. `take_lease` takes or renews it for its owner (a controller's name) while the
run is open and the lease is free, run out or already the owner's, in one statement, so two owners never both hold it
(LeaseHeld otherwise). `expired_leases` names the RUNNING or UNKNOWN runs whose lease ran out, and
`reclaim_expired_lease` makes one FAILED with a `reclaim_freed` event (`lease_expired`) in one transaction, after checking
again; the caller holds the run's lock, so a controller that still holds it is never reclaimed. `release_lease` ends the
lease of a run its controller stopped without finishing (paused or failed). `lease_of` reads it with its state:
`active`, `expired`, `released`, `ended` (the run is DELIVERED, ABORTED or FAILED) or `none`.

Spec 0056: a run may be WAITING_CHILDREN, parked by its own check while the child runs it started go on: open (its
changed files still count), never final, and holding no slot, so the children can take the slots it freed; the
dispatcher resumes it when none of them is RUNNING any more. A run row names the run that started it
(`parent_run_id`, NULL for a run a person or a trigger started), so `child_runs` lists a run's children. The effect
ledger (`effect_ledger`) records every external or mutating effect a run had (a child run started, an epic or task
created, a fact asserted, a connector called), append-only but for one change: an `applied` row may be marked
`compensated` once, naming what compensated it. `record_effect` is idempotent by its effect id, which comes from the
run, the kind and the target, so a resumed step records nothing twice. `copy_steps` copies a run's settled steps up
to a step index into another run (a fork, `POST /runs/<id>/fork`), each row as it was. An older SQLite file keeps its
status CHECK and so refuses WAITING_CHILDREN until it is made again.
"""

from __future__ import annotations

import datetime
import json
import re
import sqlite3
from dataclasses import dataclass, field
from typing import Any, Callable

RUN_STATUSES = ("RUNNING", "PAUSED_ASK", "DELIVERED", "ABORTED", "FAILED", "UNKNOWN", "WAITING_CHILDREN")
FINAL_STATUSES = ("DELIVERED", "ABORTED")
# A run in one of these holds no slot; UNKNOWN is not among them, so a run whose end was not seen keeps its slot.
TERMINAL_STATUSES = ("DELIVERED", "ABORTED", "FAILED")
# Runs that are still open: the collision check compares a new run's changed files with theirs (spec 0028).
OPEN_STATUSES = ("RUNNING", "PAUSED_ASK", "UNKNOWN", "WAITING_CHILDREN")
# Runs that hold a slot: running on some server, or not seen to stop. A parked run (WAITING_CHILDREN, spec 0056) holds none.
SLOT_STATUSES = ("RUNNING", "UNKNOWN")
# Spec 0056: the effect ledger's kinds and statuses.
EFFECT_KINDS = ("child_run", "task_created", "fact_asserted", "connector_call", "repo_gate", "rollback")
EFFECT_STATUSES = ("applied", "compensated", "irreversible", "recorded")
EFFECT_ID = re.compile(r"^fx-[0-9a-f]{24}$")
EFFECT_TARGET_MAX = 300
EFFECT_LIST_MAX = 500
STEP_STATUSES = ("ok", "crash", "timeout", "malformed")
STEP_VERDICTS = ("PASS", "FAIL", "BLOCKED", "ESCALATE", "YES", "NO")
EVENT_KINDS = ("created", "resumed", "ask", "answer", "steer", "finished", "collision_override", "reclaim_freed")
RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
MAX_STEER = 4000
LIST_MAX = 50
SUMMARY_COLUMNS = ("run_id", "graph_id", "status", "final_node", "receipt_sha256", "created_at", "updated_at")
LEASE_OWNER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
LEASE_TTL_MIN, LEASE_TTL_MAX = 1, 3600
# The runs a lease keeps in a slot: what reclaim_expired_lease frees when the lease runs out.
LEASED_STATUSES = ("RUNNING", "UNKNOWN")
MAX_COST_USD = 9999.999999  # NUMERIC(10,6)

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
  run_id         TEXT PRIMARY KEY,
  graph_id       TEXT NOT NULL,
  graph_sha256   TEXT NOT NULL CHECK (length(graph_sha256) = 64),
  inputs         TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('RUNNING', 'PAUSED_ASK', 'DELIVERED', 'ABORTED', 'FAILED', 'UNKNOWN',
                                                'WAITING_CHILDREN')),
  final_node     TEXT,
  receipt        TEXT,
  receipt_sha256 TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS steps (
  seq                  INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id               TEXT NOT NULL REFERENCES runs (run_id),
  step_index           INTEGER NOT NULL CHECK (step_index >= 0),
  node_id              TEXT NOT NULL,
  round_num            INTEGER NOT NULL CHECK (round_num >= 1),
  status               TEXT NOT NULL CHECK (status IN ('ok', 'crash', 'timeout', 'malformed')),
  verdict              TEXT CHECK (verdict IN ('PASS', 'FAIL', 'BLOCKED', 'ESCALATE', 'YES', 'NO')),
  output               TEXT NOT NULL,
  reviewed_diff_sha256 TEXT,
  receipt_sha256       TEXT NOT NULL CHECK (length(receipt_sha256) = 64),
  tokens_in            INTEGER NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out           INTEGER NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  next_node            TEXT,
  created_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS steps_run_index ON steps (run_id, step_index);
CREATE TABLE IF NOT EXISTS events (
  event_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id     TEXT NOT NULL REFERENCES runs (run_id),
  kind       TEXT NOT NULL CHECK (kind IN ('created', 'resumed', 'ask', 'answer', 'steer', 'finished',
                                         'collision_override', 'reclaim_freed')),
  node_id    TEXT,
  step_index INTEGER,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_run ON events (run_id, event_id);
CREATE TABLE IF NOT EXISTS steer_inbox (
  steer_id            INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id              TEXT NOT NULL REFERENCES runs (run_id),
  message             TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 4000),
  created_at          TEXT NOT NULL,
  consumed_step_index INTEGER,
  consumed_at         TEXT,
  CHECK ((consumed_step_index IS NULL) = (consumed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS steer_inbox_run ON steer_inbox (run_id, steer_id);
CREATE TRIGGER IF NOT EXISTS steps_append_only_u BEFORE UPDATE ON steps
  BEGIN SELECT RAISE(ABORT, 'steps is append-only'); END;
CREATE TRIGGER IF NOT EXISTS steps_append_only_d BEFORE DELETE ON steps
  BEGIN SELECT RAISE(ABORT, 'steps is append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_append_only_u BEFORE UPDATE ON events
  BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_append_only_d BEFORE DELETE ON events
  BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS steer_inbox_no_delete BEFORE DELETE ON steer_inbox
  BEGIN SELECT RAISE(ABORT, 'steer_inbox is append-only'); END;
CREATE TRIGGER IF NOT EXISTS steer_inbox_consumed_once BEFORE UPDATE ON steer_inbox
  WHEN OLD.consumed_at IS NOT NULL OR NEW.steer_id IS NOT OLD.steer_id OR NEW.run_id IS NOT OLD.run_id
    OR NEW.message IS NOT OLD.message OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'a steer message is consumed once and never changed'); END;
CREATE TABLE IF NOT EXISTS effect_ledger (
  effect_id      TEXT PRIMARY KEY CHECK (length(effect_id) = 27),
  run_id         TEXT NOT NULL REFERENCES runs (run_id),
  step_id        TEXT,
  effect_kind    TEXT NOT NULL CHECK (effect_kind IN ('child_run', 'task_created', 'fact_asserted', 'connector_call',
                                                      'repo_gate', 'rollback')),
  target_ref     TEXT NOT NULL CHECK (length(target_ref) BETWEEN 1 AND 300),
  payload_json   TEXT NOT NULL CHECK (json_type(payload_json) = 'object'),
  status         TEXT NOT NULL CHECK (status IN ('applied', 'compensated', 'irreversible', 'recorded')),
  compensated_by TEXT,
  created_at     TEXT NOT NULL,
  CHECK ((status = 'compensated') = (compensated_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS effect_ledger_run ON effect_ledger (run_id, created_at);
CREATE TRIGGER IF NOT EXISTS effect_ledger_no_delete BEFORE DELETE ON effect_ledger
  BEGIN SELECT RAISE(ABORT, 'effect_ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS effect_ledger_compensated_once BEFORE UPDATE ON effect_ledger
  WHEN OLD.status IS NOT 'applied' OR NEW.status IS NOT 'compensated' OR NEW.effect_id IS NOT OLD.effect_id
    OR NEW.run_id IS NOT OLD.run_id OR NEW.step_id IS NOT OLD.step_id OR NEW.effect_kind IS NOT OLD.effect_kind
    OR NEW.target_ref IS NOT OLD.target_ref OR NEW.payload_json IS NOT OLD.payload_json
    OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'an effect is marked compensated once and never changed otherwise'); END;
CREATE TRIGGER IF NOT EXISTS runs_no_delete BEFORE DELETE ON runs
  BEGIN SELECT RAISE(ABORT, 'runs are never deleted'); END;
CREATE TRIGGER IF NOT EXISTS runs_identity_fixed BEFORE UPDATE ON runs
  WHEN NEW.run_id IS NOT OLD.run_id OR NEW.graph_id IS NOT OLD.graph_id OR NEW.graph_sha256 IS NOT OLD.graph_sha256
    OR NEW.inputs IS NOT OLD.inputs OR NEW.created_at IS NOT OLD.created_at OR OLD.status IN ('DELIVERED', 'ABORTED')
  BEGIN SELECT RAISE(ABORT, 'a run''s identity never changes, and a delivered or aborted run is final'); END;
"""

# Columns added after a table's first release, in order: sql/loop_schema.sql adds the same ones with ADD COLUMN IF NOT
# EXISTS, so a new store and an upgraded one have the same columns in the same order (spec 0028).
ADDED_COLUMNS = (
    ("runs", "changed_files_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("runs", "harness", "TEXT"),
    ("runs", "session_id", "TEXT"),
    ("runs", "base_sha", "TEXT"),
    ("runs", "head_sha", "TEXT"),
    ("runs", "cost_usd", "NUMERIC(10,6) CHECK (cost_usd IS NULL OR cost_usd >= 0)"),
    ("steps", "cost_usd", "NUMERIC(10,6) CHECK (cost_usd IS NULL OR cost_usd >= 0)"),
    ("steps", "by_model_json", "TEXT"),
    ("runs", "dry_run", "INTEGER NOT NULL DEFAULT 1 CHECK (dry_run IN (0, 1))"),
    ("runs", "lease_owner", "TEXT"),
    ("runs", "lease_expires_at", "TEXT"),
    ("runs", "heartbeat_at", "TEXT"),
    ("runs", "parent_run_id", "TEXT"),
)
CHANGED_FILES_FIXED = """
CREATE UNIQUE INDEX IF NOT EXISTS steps_run_step_uniq ON steps (run_id, step_index)
  WHERE status = 'ok' OR verdict IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS runs_changed_files_fixed BEFORE UPDATE OF changed_files_json ON runs
  WHEN NEW.changed_files_json IS NOT OLD.changed_files_json
  BEGIN SELECT RAISE(ABORT, 'a run''s changed files never change'); END;
CREATE TRIGGER IF NOT EXISTS runs_dry_run_fixed BEFORE UPDATE OF dry_run ON runs
  WHEN NEW.dry_run IS NOT OLD.dry_run
  BEGIN SELECT RAISE(ABORT, 'a run''s dry_run never changes'); END;
"""


def canonical_json(value: Any) -> str:
    """The one JSON text of a value: sorted keys, no spaces, UTF-8 kept. Hashes are taken over this."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def _utc_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="microseconds")


def iso_utc(value: Any) -> str | None:
    """A stored time (SQLite's ISO 8601 text or PostgreSQL's timestamptz) as UTC ISO 8601 with microseconds, the
    form `_utc_now` writes; None for a value that is not a time with an offset."""
    if isinstance(value, str):
        try:
            value = datetime.datetime.fromisoformat(value)
        except ValueError:
            return None
    if not isinstance(value, datetime.datetime) or value.tzinfo is None:
        return None
    return value.astimezone(datetime.timezone.utc).isoformat(timespec="microseconds")


def _summary(row: Any) -> dict:
    out = {c: row[c] for c in SUMMARY_COLUMNS}
    out["created_at"], out["updated_at"] = iso_utc(out["created_at"]), iso_utc(out["updated_at"])
    return out


def check_cost(cost_usd: Any) -> float | None:
    """None (not reported) or a finite amount from 0 to MAX_COST_USD; 0 is a reported zero, never a stand-in."""
    if cost_usd is None:
        return None
    if isinstance(cost_usd, bool) or not isinstance(cost_usd, (int, float)) or not 0 <= cost_usd <= MAX_COST_USD:
        raise CheckpointError(f"cost_usd is None or a number from 0 to {MAX_COST_USD}")
    return float(cost_usd)


def cost_or_none(value: Any) -> float | None:
    """A stored cost (SQLite's number, PostgreSQL's Decimal) as a float; NULL stays None."""
    return None if value is None else float(value)


def check_list(limit: Any, status: Any) -> None:
    if type(limit) is not int or not 1 <= limit <= LIST_MAX:
        raise CheckpointError(f"limit is an integer from 1 to {LIST_MAX}")
    if status is not None and status not in RUN_STATUSES:
        raise CheckpointError(f"status must be one of {', '.join(RUN_STATUSES)}")


class CheckpointError(Exception):
    """A request the store refuses: an unknown run, a duplicate run id, a bad status, an answer with no question."""


class RunLockedError(CheckpointError):
    """Another controller holds the run (spec 0020): nothing was run, read or written for it."""


class LeaseHeld(CheckpointError):
    """Another owner holds the run's lease and it has not run out (spec 0044): nothing was changed."""


class RunNotOpen(CheckpointError):
    """The run is not open (DELIVERED, ABORTED or FAILED), so it takes no lease (spec 0044)."""


def check_lease(owner: Any, ttl_seconds: Any) -> None:
    if not isinstance(owner, str) or not LEASE_OWNER.match(owner):
        raise CheckpointError("lease_owner is 1 to 128 letters, digits, '.', '_', ':' or '-'")
    if type(ttl_seconds) is not int or not LEASE_TTL_MIN <= ttl_seconds <= LEASE_TTL_MAX:
        raise CheckpointError(f"ttl_seconds is a whole number from {LEASE_TTL_MIN} to {LEASE_TTL_MAX}")


def _as_time(value: Any) -> datetime.datetime | None:
    if isinstance(value, str):
        try:
            value = datetime.datetime.fromisoformat(value)
        except ValueError:
            return None
    if not isinstance(value, datetime.datetime) or value.tzinfo is None:
        return None
    return value


def lease_view(status: str, owner: Any, expires_at: Any, heartbeat_at: Any, now: Any) -> dict:
    """A run's lease as the API answers it: its owner, times (UTC ISO 8601) and state."""
    expires, at = _as_time(expires_at), _as_time(now)
    if owner is None:
        state = "none"
    elif status in TERMINAL_STATUSES:
        state = "ended"
    elif expires is None:
        state = "released"
    else:
        state = "active" if at is not None and expires > at else "expired"
    return {"owner": owner, "expires_at": iso_utc(expires_at), "heartbeat_at": iso_utc(heartbeat_at), "state": state}


@dataclass(frozen=True)
class RunRecord:
    run_id: str
    graph_id: str
    graph_sha256: str
    inputs: dict
    status: str
    final_node: str | None
    receipt: dict | None
    receipt_sha256: str | None
    changed_files: tuple[str, ...] = ()
    harness: str | None = None  # the harness its turns run as (spec 0028), which reclaim.py keys on; None when unknown
    dry_run: bool = True  # started with stub executors (spec 0040); a resume keeps it, and never makes a live run dry
    parent_run_id: str | None = None  # spec 0056: the run that started this one (a task-dag or eval child), or None


@dataclass(frozen=True)
class StepRecord:
    seq: int
    run_id: str
    step_index: int
    node_id: str
    round_num: int
    status: str
    verdict: str | None
    output: dict
    reviewed_diff_sha256: str | None
    receipt_sha256: str
    tokens_in: int
    tokens_out: int
    next_node: str | None
    cost_usd: float | None = None
    by_model: dict | None = None

    @property
    def settled(self) -> bool:
        return self.status == "ok" or self.verdict is not None


@dataclass(frozen=True)
class Frontier:
    """Where a run stands: its settled steps (the latest settled row for each step index, in index order), the first
    step index with no settled row, and the node the last settled step of the unbroken prefix routed to (None when
    no step has settled: the run starts at its entry)."""

    run: RunRecord
    completed: list[StepRecord] = field(default_factory=list)
    next_step_index: int = 0
    next_node: str | None = None

    def settled(self) -> dict[int, StepRecord]:
        return {s.step_index: s for s in self.completed}


class CheckpointStore:
    def __init__(self, path: str = ":memory:", clock: Callable[[], str] = _utc_now) -> None:
        self.path = str(path)
        self._clock = clock
        self._db = sqlite3.connect(self.path, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA foreign_keys = ON")
        self._db.executescript(SCHEMA)
        for table, column, definition in ADDED_COLUMNS:
            if column not in {r["name"] for r in self._db.execute(f"PRAGMA table_info({table})")}:
                self._db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
        self._db.executescript(CHANGED_FILES_FIXED)

    def close(self) -> None:
        self._db.close()

    def __enter__(self) -> CheckpointStore:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    # --- one controller per run ----------------------------------------------------------------------------------------

    def lock_run(self, run_id: str) -> None:
        """Hold `run_id` for this store until `unlock_run` or `close`; RunLockedError when another holds it. A SQLite
        file has one controller, so here it holds nothing; the PostgreSQL store takes an advisory lock (spec 0020)."""

    def unlock_run(self, run_id: str) -> None:
        """Let `run_id` go."""

    # --- runs --------------------------------------------------------------------------------------------------------

    def create_run(
        self,
        run_id: str,
        graph_id: str,
        graph_sha256: str,
        inputs: dict,
        changed_files: tuple[str, ...] = (),
        *,
        dry_run: bool = True,
        parent_run_id: str | None = None,
    ) -> RunRecord:
        _check_new_run(run_id, graph_sha256, inputs, changed_files, dry_run)
        _check_parent(run_id, parent_run_id)
        now = self._clock()
        try:
            with self._tx():
                self._db.execute(
                    "INSERT INTO runs (run_id, graph_id, graph_sha256, inputs, status, created_at, updated_at,"
                    " changed_files_json, dry_run, parent_run_id) VALUES (?, ?, ?, ?, 'RUNNING', ?, ?, ?, ?, ?)",
                    (run_id, graph_id, graph_sha256, canonical_json(inputs), now, now, canonical_json(changed_files),
                     int(dry_run), parent_run_id),
                )
                self._event(run_id, "created", {"graph_id": graph_id, "graph_sha256": graph_sha256})
        except sqlite3.IntegrityError as exc:
            raise CheckpointError(f"run {run_id!r} already exists") from exc
        return self.get_run(run_id)  # type: ignore[return-value]

    def get_run(self, run_id: str) -> RunRecord | None:
        row = self._db.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
        if row is None:
            return None
        return RunRecord(
            run_id=row["run_id"],
            graph_id=row["graph_id"],
            graph_sha256=row["graph_sha256"],
            inputs=json.loads(row["inputs"]),
            status=row["status"],
            final_node=row["final_node"],
            receipt=json.loads(row["receipt"]) if row["receipt"] else None,
            receipt_sha256=row["receipt_sha256"],
            changed_files=tuple(json.loads(row["changed_files_json"])),
            harness=row["harness"],
            dry_run=bool(row["dry_run"]),
            parent_run_id=row["parent_run_id"],
        )

    def child_runs(self, parent_run_id: str) -> list[dict]:
        """Spec 0056: the runs `parent_run_id` started, as {run_id, status}, by run id."""
        rows = self._db.execute("SELECT run_id, status FROM runs WHERE parent_run_id = ? ORDER BY run_id",
                                (parent_run_id,)).fetchall()
        return [{"run_id": r["run_id"], "status": r["status"]} for r in rows]

    def parked_runs(self) -> list[str]:
        """Spec 0056: the runs parked WAITING_CHILDREN, by run id."""
        rows = self._db.execute("SELECT run_id FROM runs WHERE status = 'WAITING_CHILDREN' ORDER BY run_id").fetchall()
        return [r["run_id"] for r in rows]

    # --- the effect ledger (spec 0056) ----------------------------------------------------------------------------------

    def record_effect(self, run_id: str, effect_kind: str, target_ref: str, payload: dict | None = None, *,
                      step_id: str | None = None, status: str = "applied", key: Any = None) -> dict:
        """One effect of a run, once: its id comes from the run, the kind, the target and `key`, so the same effect
        recorded again (a resumed step) adds nothing. The row as stored."""
        effect_id, values = _effect_row(run_id, effect_kind, target_ref, payload, step_id, status, key)
        self._require_run(run_id)
        self._db.execute(
            "INSERT OR IGNORE INTO effect_ledger (effect_id, run_id, step_id, effect_kind, target_ref, payload_json,"
            " status, compensated_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)", (*values, self._clock()))
        return self.get_effect(effect_id)  # type: ignore[return-value]

    def get_effect(self, effect_id: str) -> dict | None:
        row = self._db.execute("SELECT * FROM effect_ledger WHERE effect_id = ?", (effect_id,)).fetchone()
        return None if row is None else _effect(row)

    def effects(self, run_id: str, limit: int = EFFECT_LIST_MAX) -> list[dict]:
        """A run's effects, oldest first."""
        rows = self._db.execute("SELECT * FROM effect_ledger WHERE run_id = ? ORDER BY created_at, effect_id LIMIT ?",
                                (run_id, _effect_limit(limit))).fetchall()
        return [_effect(r) for r in rows]

    def compensate_effect(self, effect_id: str, compensated_by: str) -> bool:
        """Mark an `applied` effect compensated by `compensated_by` (a rollback's effect id or a run id), once; False
        when it is not applied (compensated before, irreversible, or a record)."""
        _check_compensator(compensated_by)
        cursor = self._db.execute(
            "UPDATE effect_ledger SET status = 'compensated', compensated_by = ? WHERE effect_id = ? AND status = 'applied'",
            (compensated_by, effect_id))
        return cursor.rowcount == 1

    # --- a fork (spec 0056) ---------------------------------------------------------------------------------------------

    def copy_steps(self, source_run_id: str, target_run_id: str, upto_step: int) -> int:
        """Copy `source_run_id`'s settled steps with a step index up to `upto_step` into `target_run_id`, each row as
        it was (its receipt, tokens, cost and route); the number copied. The steps must be an unbroken prefix."""
        frontier = self.load_frontier(source_run_id)
        if type(upto_step) is not int or not 0 <= upto_step < frontier.next_step_index:
            raise CheckpointError("the step is not one of the run's settled steps")
        copied = 0
        for step in frontier.completed:
            if step.step_index > upto_step:
                break
            self.record_step(target_run_id, step.step_index, step.node_id, step.round_num, step.status, step.verdict,
                             step.output, step.receipt_sha256, step.tokens_in, step.tokens_out,
                             reviewed_diff_sha256=step.reviewed_diff_sha256, next_node=step.next_node,
                             cost_usd=step.cost_usd, by_model=step.by_model)
            copied += 1
        return copied

    def open_runs(self) -> list[dict]:
        """Every run that is still open (OPEN_STATUSES), as {run_id, status, changed_files}: what the dispatcher's
        collision check and slot count read (spec 0028)."""
        marks = ", ".join("?" * len(OPEN_STATUSES))
        rows = self._db.execute(
            f"SELECT run_id, status, changed_files_json FROM runs WHERE status IN ({marks}) ORDER BY run_id",
            OPEN_STATUSES,
        ).fetchall()
        return [_open_run(r) for r in rows]

    def run_summary(self, run_id: str) -> dict | None:
        """The run's status and times (`SUMMARY_COLUMNS`, times as UTC ISO 8601), or None (spec 0021)."""
        row = self._db.execute(
            f"SELECT {', '.join(SUMMARY_COLUMNS)} FROM runs WHERE run_id = ?", (run_id,)
        ).fetchone()
        return None if row is None else _summary(row)

    def list_runs(self, limit: int = 20, status: str | None = None) -> list[dict]:
        """Up to `limit` (1 to LIST_MAX) runs, last changed first, then by run id; only `status` when given."""
        check_list(limit, status)
        rows = self._db.execute(
            f"SELECT {', '.join(SUMMARY_COLUMNS)} FROM runs WHERE (? IS NULL OR status = ?) "
            "ORDER BY updated_at DESC, run_id LIMIT ?",
            (status, status, limit),
        ).fetchall()
        return [_summary(r) for r in rows]

    def set_run_status(
        self,
        run_id: str,
        status: str,
        final_node: str | None = None,
        receipt: dict | None = None,
        receipt_sha256: str | None = None,
    ) -> None:
        if status not in RUN_STATUSES:
            raise CheckpointError(f"status must be one of {', '.join(RUN_STATUSES)}")
        run = self._require_run(run_id)
        if run.status in FINAL_STATUSES:
            raise CheckpointError(f"run {run_id!r} is {run.status}, which is final")
        self._db.execute(
            "UPDATE runs SET status = ?, final_node = ?, receipt = ?, receipt_sha256 = ?, updated_at = ? "
            "WHERE run_id = ?",
            (
                status,
                final_node,
                None if receipt is None else canonical_json(receipt),
                receipt_sha256,
                self._clock(),
                run_id,
            ),
        )

    def reclaim_unknown(self, run_id: str, reason: str, source: str) -> bool:
        """An UNKNOWN run shown gone (`reclaim.py`) becomes FAILED, keeping its final node and receipt, and a
        `reclaim_freed` event records why, in one transaction (spec 0031). False, changing nothing, when the run is
        no longer UNKNOWN. The caller holds the run's lock."""
        with self._tx():
            run = self.get_run(run_id)
            if run is None or run.status != "UNKNOWN":
                return False
            self.set_run_status(run_id, "FAILED", run.final_node, run.receipt, run.receipt_sha256)
            self._event(run_id, "reclaim_freed", {"reason": reason, "source": source})
        return True

    # --- the run's lease (spec 0044) ------------------------------------------------------------------------------------

    def take_lease(self, run_id: str, owner: str, ttl_seconds: int) -> dict:
        """Take or renew the run's lease for `owner` until now + ttl_seconds; the lease as `lease_of` answers it.
        CheckpointError for no run, RunNotOpen for a run that is not open, LeaseHeld while another owner's has not run
        out."""
        check_lease(owner, ttl_seconds)
        now = self._clock()
        until = _plus(now, ttl_seconds)
        with self._tx():
            row = self._db.execute("SELECT status, lease_owner, lease_expires_at FROM runs WHERE run_id = ?",
                                   (run_id,)).fetchone()
            if row is None:
                raise CheckpointError(f"no run {run_id!r}")
            _check_takeable(row["status"], row["lease_owner"], row["lease_expires_at"], owner, now)
            self._db.execute("UPDATE runs SET lease_owner = ?, lease_expires_at = ?, heartbeat_at = ? WHERE run_id = ?",
                             (owner, until, now, run_id))
        return self.lease_of(run_id)  # type: ignore[return-value]

    def release_lease(self, run_id: str, owner: str) -> bool:
        """End `owner`'s lease of a run that is not final (paused or failed); False when it is not theirs or the run is
        final."""
        changed = self._db.execute(
            "UPDATE runs SET lease_expires_at = NULL WHERE run_id = ? AND lease_owner = ? AND status NOT IN (?, ?)",
            (run_id, owner, *FINAL_STATUSES),
        ).rowcount
        return changed == 1

    def lease_of(self, run_id: str) -> dict | None:
        row = self._db.execute("SELECT status, lease_owner, lease_expires_at, heartbeat_at FROM runs WHERE run_id = ?",
                               (run_id,)).fetchone()
        if row is None:
            return None
        return lease_view(row["status"], row["lease_owner"], row["lease_expires_at"], row["heartbeat_at"], self._clock())

    def expired_leases(self) -> list[str]:
        """The RUNNING or UNKNOWN runs whose lease has run out, by run id."""
        now = _as_time(self._clock())
        rows = self._db.execute(
            "SELECT run_id, lease_expires_at FROM runs WHERE status IN (?, ?) AND lease_expires_at IS NOT NULL"
            " ORDER BY run_id", LEASED_STATUSES).fetchall()
        return [r["run_id"] for r in rows if _expired(r["lease_expires_at"], now)]

    def reclaim_expired_lease(self, run_id: str) -> bool:
        """A RUNNING or UNKNOWN run whose lease ran out becomes FAILED, keeping its final node and receipt, with a
        `reclaim_freed` event (reason lease_expired, its last owner), in one transaction; False, changing nothing, when
        it no longer is one. The caller holds the run's lock."""
        with self._tx():
            row = self._db.execute("SELECT status, lease_owner, lease_expires_at FROM runs WHERE run_id = ?",
                                   (run_id,)).fetchone()
            if row is None or row["status"] not in LEASED_STATUSES or not _expired(row["lease_expires_at"],
                                                                                   _as_time(self._clock())):
                return False
            run = self.get_run(run_id)
            self.set_run_status(run_id, "FAILED", run.final_node, run.receipt, run.receipt_sha256)  # type: ignore[union-attr]
            self._event(run_id, "reclaim_freed", {"reason": "lease_expired", "source": "lease",
                                                  "lease_owner": row["lease_owner"]})
        return True

    # --- steps -------------------------------------------------------------------------------------------------------

    def record_step(
        self,
        run_id: str,
        step_index: int,
        node_id: str,
        round_num: int,
        status: str,
        verdict: str | None,
        output: dict,
        receipt_sha256: str,
        tokens_in: int = 0,
        tokens_out: int = 0,
        *,
        reviewed_diff_sha256: str | None = None,
        next_node: str | None = None,
        cost_usd: float | None = None,
        by_model: dict | None = None,
    ) -> int:
        """Append one step row and return its sequence number. Nothing is ever updated. `cost_usd` and `by_model`
        are what the harness reported, or None when it reported nothing (never 0 in its place)."""
        cost_usd = _check_step(status, verdict, receipt_sha256, reviewed_diff_sha256, cost_usd, by_model)
        self._require_run(run_id)
        cursor = self._db.execute(
            "INSERT INTO steps (run_id, step_index, node_id, round_num, status, verdict, output, reviewed_diff_sha256,"
            " receipt_sha256, tokens_in, tokens_out, next_node, created_at, cost_usd, by_model_json)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                run_id,
                step_index,
                node_id,
                round_num,
                status,
                verdict,
                canonical_json(output),
                reviewed_diff_sha256,
                receipt_sha256,
                int(tokens_in),
                int(tokens_out),
                next_node,
                self._clock(),
                cost_usd,
                None if by_model is None else canonical_json(by_model),
            ),
        )
        return int(cursor.lastrowid)

    def steps(self, run_id: str) -> list[StepRecord]:
        """Every step row of a run, settled or not, in the order they were written."""
        rows = self._db.execute("SELECT * FROM steps WHERE run_id = ? ORDER BY seq", (run_id,)).fetchall()
        return [
            StepRecord(
                seq=r["seq"],
                run_id=r["run_id"],
                step_index=r["step_index"],
                node_id=r["node_id"],
                round_num=r["round_num"],
                status=r["status"],
                verdict=r["verdict"],
                output=json.loads(r["output"]),
                reviewed_diff_sha256=r["reviewed_diff_sha256"],
                receipt_sha256=r["receipt_sha256"],
                tokens_in=r["tokens_in"],
                tokens_out=r["tokens_out"],
                next_node=r["next_node"],
                cost_usd=cost_or_none(r["cost_usd"]),
                by_model=None if r["by_model_json"] is None else json.loads(r["by_model_json"]),
            )
            for r in rows
        ]

    def load_frontier(self, run_id: str) -> Frontier:
        run = self._require_run(run_id)
        latest: dict[int, StepRecord] = {}
        for step in self.steps(run_id):
            if step.settled:
                latest[step.step_index] = step
        completed = [latest[i] for i in sorted(latest)]
        index = 0
        while index in latest:
            index += 1
        next_node = latest[index - 1].next_node if index else None
        return Frontier(run=run, completed=completed, next_step_index=index, next_node=next_node)

    # --- events, steer and ask ---------------------------------------------------------------------------------------

    def record_event(
        self, run_id: str, kind: str, body: dict, node_id: str | None = None, step_index: int | None = None
    ) -> int:
        self._require_run(run_id)
        return self._event(run_id, kind, body, node_id, step_index)

    def events(self, run_id: str) -> list[dict]:
        rows = self._db.execute("SELECT * FROM events WHERE run_id = ? ORDER BY event_id", (run_id,)).fetchall()
        return [
            {
                "event_id": r["event_id"],
                "kind": r["kind"],
                "node_id": r["node_id"],
                "step_index": r["step_index"],
                "body": json.loads(r["body"]),
            }
            for r in rows
        ]

    def enqueue_steer(self, run_id: str, message: str) -> int:
        """Leave a message for the next worker this run starts; it never edits a step already running."""
        if not isinstance(message, str) or not 1 <= len(message) <= MAX_STEER:
            raise CheckpointError(f"a steer message is 1 to {MAX_STEER} characters")
        self._require_run(run_id)
        with self._tx():
            cursor = self._db.execute(
                "INSERT INTO steer_inbox (run_id, message, created_at) VALUES (?, ?, ?)",
                (run_id, message, self._clock()),
            )
            self._event(run_id, "steer", {"steer_id": cursor.lastrowid})
        return int(cursor.lastrowid)

    def consume_steer(self, run_id: str, step_index: int) -> list[str]:
        """Give step `step_index` every message not yet consumed, and those it was given before. Asked again for the
        same step (a worker that crashed and is tried again), it returns the same messages, so none is lost."""
        self._require_run(run_id)
        with self._tx():
            self._db.execute(
                "UPDATE steer_inbox SET consumed_step_index = ?, consumed_at = ? "
                "WHERE run_id = ? AND consumed_at IS NULL",
                (step_index, self._clock(), run_id),
            )
            rows = self._db.execute(
                "SELECT message FROM steer_inbox WHERE run_id = ? AND consumed_step_index = ? ORDER BY steer_id",
                (run_id, step_index),
            ).fetchall()
        return [r["message"] for r in rows]

    def pause_for_ask(self, run_id: str, node_id: str, prompt: str, step_index: int) -> None:
        """Record the question and set the run PAUSED_ASK. Asking again at the same step records nothing new."""
        pending = self.pending_ask(run_id)
        if pending is None or pending["step_index"] != step_index:
            self._event(run_id, "ask", {"question": prompt}, node_id, step_index)
        self.set_run_status(run_id, "PAUSED_ASK", final_node=node_id)

    def pending_ask(self, run_id: str) -> dict | None:
        """The latest question with no answer yet, or None."""
        pending = None
        for event in self.events(run_id):
            if event["kind"] == "ask":
                pending = event
            elif event["kind"] == "answer" and pending is not None and event["step_index"] == pending["step_index"]:
                pending = None
        return pending

    def answer_ask(self, run_id: str, answer: str) -> None:
        if answer not in ("YES", "NO"):
            raise CheckpointError("an answer is YES or NO")
        ask = self.pending_ask(run_id)
        if ask is None:
            raise CheckpointError(f"run {run_id!r} has no question waiting for an answer")
        self._event(run_id, "answer", {"answer": answer}, ask["node_id"], ask["step_index"])

    def answer_for(self, run_id: str, step_index: int) -> str | None:
        for event in self.events(run_id):
            if event["kind"] == "answer" and event["step_index"] == step_index:
                return event["body"]["answer"]
        return None

    # --- helpers -----------------------------------------------------------------------------------------------------

    def _require_run(self, run_id: str) -> RunRecord:
        run = self.get_run(run_id)
        if run is None:
            raise CheckpointError(f"no run {run_id!r}")
        return run

    def _event(
        self, run_id: str, kind: str, body: dict, node_id: str | None = None, step_index: int | None = None
    ) -> int:
        if kind not in EVENT_KINDS:
            raise CheckpointError(f"event kind must be one of {', '.join(EVENT_KINDS)}")
        cursor = self._db.execute(
            "INSERT INTO events (run_id, kind, node_id, step_index, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (run_id, kind, node_id, step_index, canonical_json(body), self._clock()),
        )
        return int(cursor.lastrowid)

    def _tx(self) -> _Transaction:
        return _Transaction(self._db)


def _check_parent(run_id: str, parent_run_id: Any) -> None:
    if parent_run_id is not None and (not isinstance(parent_run_id, str) or not RUN_ID.match(parent_run_id)
                                      or parent_run_id == run_id):
        raise CheckpointError("parent_run_id is another run's id")


def _effect_row(run_id: str, effect_kind: Any, target_ref: Any, payload: Any, step_id: Any, status: Any,
                key: Any) -> tuple[str, tuple]:
    """(effect id, the row's values but its time), every field checked."""
    import hashlib

    if not isinstance(run_id, str) or not RUN_ID.match(run_id):
        raise CheckpointError("an effect names its run")
    if effect_kind not in EFFECT_KINDS:
        raise CheckpointError(f"effect_kind is one of {', '.join(EFFECT_KINDS)}")
    if status not in EFFECT_STATUSES or status == "compensated":
        raise CheckpointError("an effect is recorded applied, irreversible or recorded")
    if not isinstance(target_ref, str) or not 1 <= len(target_ref) <= EFFECT_TARGET_MAX or "\x00" in target_ref:
        raise CheckpointError(f"target_ref is 1 to {EFFECT_TARGET_MAX} characters")
    if step_id is not None and (not isinstance(step_id, str) or not 1 <= len(step_id) <= 200):
        raise CheckpointError("step_id is 1 to 200 characters")
    payload = {} if payload is None else payload
    if not isinstance(payload, dict):
        raise CheckpointError("an effect's payload is a JSON object")
    body = canonical_json(payload)
    if len(body) > 20_000:
        raise CheckpointError("an effect's payload is at most 20,000 characters of JSON")
    digest = hashlib.sha256(canonical_json([run_id, effect_kind, target_ref, key]).encode("utf-8")).hexdigest()
    effect_id = "fx-" + digest[:24]
    return effect_id, (effect_id, run_id, step_id, effect_kind, target_ref, body, status)


def _effect(row: Any) -> dict:
    out = {k: row[k] for k in ("effect_id", "run_id", "step_id", "effect_kind", "target_ref", "status",
                               "compensated_by")}
    payload = row["payload_json"]
    out["payload"] = json.loads(payload) if isinstance(payload, str) else payload
    out["created_at"] = iso_utc(row["created_at"])
    return out


def _effect_limit(limit: Any) -> int:
    if type(limit) is not int or not 1 <= limit <= EFFECT_LIST_MAX:
        raise CheckpointError(f"limit is a whole number from 1 to {EFFECT_LIST_MAX}")
    return limit


def _check_compensator(value: Any) -> None:
    if not isinstance(value, str) or not (EFFECT_ID.match(value) or RUN_ID.match(value)):
        raise CheckpointError("compensated_by is an effect id or a run id")


def _check_new_run(run_id: Any, graph_sha256: Any, inputs: Any, changed_files: Any, dry_run: Any = True) -> None:
    if not isinstance(run_id, str) or not RUN_ID.match(run_id):
        raise CheckpointError("a run id is 1 to 128 letters, digits, '.', '_' or '-', starting with a letter or digit")
    if not SHA256.match(graph_sha256 or ""):
        raise CheckpointError("graph_sha256 must be 64 lower-case hex characters")
    if not isinstance(inputs, dict):
        raise CheckpointError("inputs must be a JSON object")
    if not isinstance(changed_files, tuple) or not all(isinstance(p, str) for p in changed_files):
        raise CheckpointError("changed_files is a tuple of paths")
    if type(dry_run) is not bool:
        raise CheckpointError("dry_run is True or False")


def _check_step(
    status: Any, verdict: Any, receipt_sha256: Any, reviewed_diff_sha256: Any, cost_usd: Any, by_model: Any
) -> float | None:
    if status not in STEP_STATUSES:
        raise CheckpointError(f"step status must be one of {', '.join(STEP_STATUSES)}")
    if verdict is not None and verdict not in STEP_VERDICTS:
        raise CheckpointError(f"verdict must be one of {', '.join(STEP_VERDICTS)}")
    for name, value in (("receipt_sha256", receipt_sha256), ("reviewed_diff_sha256", reviewed_diff_sha256)):
        if value is not None and not SHA256.match(value):
            raise CheckpointError(f"{name} must be 64 lower-case hex characters")
    if by_model is not None and not isinstance(by_model, dict):
        raise CheckpointError("by_model is None or a JSON object")
    return check_cost(cost_usd)


def _plus(now: str, seconds: int) -> str:
    """`now` (the store's clock, ISO 8601) plus `seconds`, in the same form."""
    at = _as_time(now)
    if at is None:
        raise CheckpointError("the store's clock is not an ISO 8601 time with an offset")
    return (at + datetime.timedelta(seconds=seconds)).astimezone(datetime.timezone.utc).isoformat(timespec="microseconds")


def _expired(expires_at: Any, now: datetime.datetime | None) -> bool:
    expires = _as_time(expires_at)
    return expires is not None and now is not None and expires <= now


def _check_takeable(status: str, holder: Any, expires_at: Any, owner: str, now: Any) -> None:
    if status not in OPEN_STATUSES:
        raise RunNotOpen(f"the run is {status}; it takes no lease")
    if holder is not None and holder != owner and not _expired(expires_at, _as_time(now)) and expires_at is not None:
        raise LeaseHeld("another controller holds the run's lease and it has not run out")


def _open_run(row: Any) -> dict:
    return {"run_id": row["run_id"], "status": row["status"], "changed_files": json.loads(row["changed_files_json"])}


class _Transaction:
    def __init__(self, db: sqlite3.Connection) -> None:
        self._db = db

    def __enter__(self) -> None:
        self._db.execute("BEGIN IMMEDIATE")

    def __exit__(self, exc_type: object, *rest: object) -> None:
        self._db.execute("COMMIT" if exc_type is None else "ROLLBACK")
