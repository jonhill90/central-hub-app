"""Append-only checkpoints and the recovery frontier (spec 0019).

`CheckpointStore` keeps every run in SQLite (the standard library's `sqlite3`), with the same tables and columns as
the PostgreSQL 16 schema `loop` in `sql/loop_schema.sql`, so a run's rows load into either. Steps and events are never
updated or deleted (triggers refuse it in both). A step is written once it has settled, so a run that stops at any
point, a crash included, resumes from its frontier without running a settled step again.

A step row is *settled* when its status is `ok` or it carries a verdict (a judge or script that crashed or answered
malformed still settled as BLOCKED, and the run routed on that). A worker that crashed leaves an unsettled row, and
a resumed run tries it again; each try is its own row.
"""

from __future__ import annotations

import datetime
import json
import re
import sqlite3
from dataclasses import dataclass, field
from typing import Any, Callable

RUN_STATUSES = ("RUNNING", "PAUSED_ASK", "DELIVERED", "ABORTED", "FAILED")
FINAL_STATUSES = ("DELIVERED", "ABORTED")
STEP_STATUSES = ("ok", "crash", "timeout", "malformed")
STEP_VERDICTS = ("PASS", "FAIL", "BLOCKED", "ESCALATE", "YES", "NO")
EVENT_KINDS = ("created", "resumed", "ask", "answer", "steer", "finished")
RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
MAX_STEER = 4000
LIST_MAX = 50
SUMMARY_COLUMNS = ("run_id", "graph_id", "status", "final_node", "receipt_sha256", "created_at", "updated_at")

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
  run_id         TEXT PRIMARY KEY,
  graph_id       TEXT NOT NULL,
  graph_sha256   TEXT NOT NULL CHECK (length(graph_sha256) = 64),
  inputs         TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('RUNNING', 'PAUSED_ASK', 'DELIVERED', 'ABORTED', 'FAILED')),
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
  kind       TEXT NOT NULL CHECK (kind IN ('created', 'resumed', 'ask', 'answer', 'steer', 'finished')),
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
CREATE TRIGGER IF NOT EXISTS runs_no_delete BEFORE DELETE ON runs
  BEGIN SELECT RAISE(ABORT, 'runs are never deleted'); END;
CREATE TRIGGER IF NOT EXISTS runs_identity_fixed BEFORE UPDATE ON runs
  WHEN NEW.run_id IS NOT OLD.run_id OR NEW.graph_id IS NOT OLD.graph_id OR NEW.graph_sha256 IS NOT OLD.graph_sha256
    OR NEW.inputs IS NOT OLD.inputs OR NEW.created_at IS NOT OLD.created_at OR OLD.status IN ('DELIVERED', 'ABORTED')
  BEGIN SELECT RAISE(ABORT, 'a run''s identity never changes, and a delivered or aborted run is final'); END;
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


def check_list(limit: Any, status: Any) -> None:
    if type(limit) is not int or not 1 <= limit <= LIST_MAX:
        raise CheckpointError(f"limit is an integer from 1 to {LIST_MAX}")
    if status is not None and status not in RUN_STATUSES:
        raise CheckpointError(f"status must be one of {', '.join(RUN_STATUSES)}")


class CheckpointError(Exception):
    """A request the store refuses: an unknown run, a duplicate run id, a bad status, an answer with no question."""


class RunLockedError(CheckpointError):
    """Another controller holds the run (spec 0020): nothing was run, read or written for it."""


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

    def create_run(self, run_id: str, graph_id: str, graph_sha256: str, inputs: dict) -> RunRecord:
        if not isinstance(run_id, str) or not RUN_ID.match(run_id):
            raise CheckpointError(
                "a run id is 1 to 128 letters, digits, '.', '_' or '-', starting with a letter or digit"
            )
        if not SHA256.match(graph_sha256 or ""):
            raise CheckpointError("graph_sha256 must be 64 lower-case hex characters")
        if not isinstance(inputs, dict):
            raise CheckpointError("inputs must be a JSON object")
        now = self._clock()
        try:
            with self._tx():
                self._db.execute(
                    "INSERT INTO runs (run_id, graph_id, graph_sha256, inputs, status, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, 'RUNNING', ?, ?)",
                    (run_id, graph_id, graph_sha256, canonical_json(inputs), now, now),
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
        )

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
    ) -> int:
        """Append one step row and return its sequence number. Nothing is ever updated."""
        if status not in STEP_STATUSES:
            raise CheckpointError(f"step status must be one of {', '.join(STEP_STATUSES)}")
        if verdict is not None and verdict not in STEP_VERDICTS:
            raise CheckpointError(f"verdict must be one of {', '.join(STEP_VERDICTS)}")
        for name, value in (("receipt_sha256", receipt_sha256), ("reviewed_diff_sha256", reviewed_diff_sha256)):
            if value is not None and not SHA256.match(value):
                raise CheckpointError(f"{name} must be 64 lower-case hex characters")
        self._require_run(run_id)
        cursor = self._db.execute(
            "INSERT INTO steps (run_id, step_index, node_id, round_num, status, verdict, output, reviewed_diff_sha256,"
            " receipt_sha256, tokens_in, tokens_out, next_node, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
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


class _Transaction:
    def __init__(self, db: sqlite3.Connection) -> None:
        self._db = db

    def __enter__(self) -> None:
        self._db.execute("BEGIN IMMEDIATE")

    def __exit__(self, exc_type: object, *rest: object) -> None:
        self._db.execute("COMMIT" if exc_type is None else "ROLLBACK")
