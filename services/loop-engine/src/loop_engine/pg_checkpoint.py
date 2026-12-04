"""The checkpoint store and the usage ledger on PostgreSQL 16, schema `loop` (specs 0020, 0032). The only module that
imports psycopg.

`PgCheckpointStore` is `CheckpointStore` with its rows in `loop.runs`, `loop.steps`, `loop.events` and
`loop.steer_inbox` (`sql/loop_schema.sql`, applied by the database's owner first) instead of a SQLite file. It keeps
the same interface, rules and frontier: only the statements differ, and the schema's triggers refuse the same
changes the SQLite triggers do.

One controller per run: `lock_run` takes a session-level advisory lock, `pg_try_advisory_lock(key)`, the key the
first eight bytes of sha256(run id) as a signed 64-bit integer. A second store asking for the same run gets
`RunLockedError` at once, before it reads or runs anything. The lock goes with `unlock_run`, `close`, or the
session's end, so a controller killed outright (a pod's SIGKILL) frees its runs when PostgreSQL drops its connection.

The DSN is a libpq connection string from the environment (`LOOP_ENGINE_PG_DSN` by default) and holds no password:
libpq reads it from the file named by `PGPASSFILE` (or the DSN's `passfile`), with `sslmode=verify-full` and
`sslrootcert` in the DSN for a server across the network, as hub-mcp's reader does. No error, log or receipt repeats
the DSN or the driver's own text, which can name the server's address, user or password file.
"""

from __future__ import annotations

import contextlib
import datetime
import hashlib
import json
import os
import threading
from decimal import Decimal
from pathlib import Path
from typing import Any, Callable, Iterator, Mapping

import psycopg
from psycopg.conninfo import conninfo_to_dict
from psycopg.rows import dict_row

from .checkpoint import (
    EVENT_KINDS,
    FINAL_STATUSES,
    MAX_STEER,
    OPEN_STATUSES,
    RUN_STATUSES,
    CheckpointError,
    CheckpointStore,
    RunLockedError,
    SUMMARY_COLUMNS,
    RunRecord,
    StepRecord,
    _check_new_run,
    _check_step,
    _open_run,
    _summary,
    _utc_now,
    canonical_json,
    check_list,
    cost_or_none,
)
from .policy_gate import LedgerError, UsageSummary, check_usage, windows

DSN_ENV = "LOOP_ENGINE_PG_DSN"
CONNECT_TIMEOUT = 10
# The password comes from the libpq password file (PGPASSFILE or the DSN's passfile), so the DSN holds no secret.
REFUSED_KEYS = ("password",)
UNREACHABLE = "the checkpoint database cannot be reached (connection, sign-in, TLS or timeout failed)"
# sql/loop_schema.sql of this service's folder: loop-engine runs from its checkout (PYTHONPATH=src) or an install of it.
SCHEMA_FILE = Path(__file__).resolve().parents[2] / "sql" / "loop_schema.sql"

_RUN_COLUMNS = (
    "run_id, graph_id, graph_sha256, inputs, status, final_node, receipt, receipt_sha256, changed_files_json, harness"
)
_STEP_COLUMNS = (
    "seq, run_id, step_index, node_id, round_num, status, verdict, output, reviewed_diff_sha256, receipt_sha256,"
    " tokens_in, tokens_out, next_node, cost_usd, by_model_json"
)


def lock_key(run_id: str) -> int:
    """The run's advisory-lock key: the first 8 bytes of sha256(run id), as a signed 64-bit (bigint) integer."""
    return int.from_bytes(hashlib.sha256(run_id.encode("utf-8")).digest()[:8], "big", signed=True)


def check_dsn(dsn: str, env_name: str = DSN_ENV) -> None:
    """CheckpointError when the DSN is not a libpq connection string or holds a password; never echoes the DSN."""
    try:
        keys = conninfo_to_dict(dsn)
    except (psycopg.Error, ValueError, TypeError):
        raise CheckpointError(f"{env_name} is not a libpq connection string") from None
    for key in REFUSED_KEYS:
        if key in keys:
            raise CheckpointError(f"{env_name} must not set {key}: the password comes from the file in PGPASSFILE")


def migrate(dsn: str, env_name: str = DSN_ENV, schema_file: Path = SCHEMA_FILE) -> list[str]:
    """Apply sql/loop_schema.sql as one transaction (spec 0021) and return schema loop's tables. The file creates only
    what is missing and replaces functions and triggers with the same text, so a second run changes nothing and drops
    no row. The role in the DSN must be allowed to create schema loop, or own it. Errors name only the SQLSTATE."""
    check_dsn(dsn, env_name)
    try:
        sql = schema_file.read_text(encoding="utf-8")
    except OSError:
        raise CheckpointError("cannot read sql/loop_schema.sql next to the loop_engine package") from None
    try:
        con = psycopg.connect(dsn, autocommit=True, connect_timeout=CONNECT_TIMEOUT, application_name="loop-engine")
    except psycopg.Error:
        raise CheckpointError(UNREACHABLE) from None
    try:
        con.execute(sql)  # the file's own BEGIN and COMMIT make it one transaction
        rows = con.execute(
            "SELECT table_name::text FROM information_schema.tables WHERE table_schema = 'loop' ORDER BY 1"
        ).fetchall()
    except psycopg.Error as exc:
        raise CheckpointError(
            f"the database refused the migration (SQLSTATE {exc.sqlstate or 'unknown'}); nothing was changed"
        ) from None
    finally:
        with contextlib.suppress(psycopg.Error):
            con.close()
    return [r[0] for r in rows]


class PgCheckpointStore(CheckpointStore):
    """`CheckpointStore` on PostgreSQL's schema `loop`. Its pure methods (the frontier, ask and answer) are
    inherited; every statement is its own."""

    def __init__(self, dsn: str, clock: Callable[[], str] = _utc_now, *, env_name: str = DSN_ENV) -> None:
        check_dsn(dsn, env_name)
        self.path = f"<{env_name}>"
        self._clock = clock
        self._held: set[str] = set()
        try:
            self._db = psycopg.connect(
                dsn,
                autocommit=True,
                connect_timeout=CONNECT_TIMEOUT,
                application_name="loop-engine",
                row_factory=dict_row,
            )
        except psycopg.Error:
            raise CheckpointError(UNREACHABLE) from None
        try:
            with self._guard():
                found = self._db.execute("SELECT to_regclass('loop.runs') IS NOT NULL AS ok").fetchone()
            if not found or not found["ok"]:
                raise CheckpointError("the database has no schema loop: apply sql/loop_schema.sql first")
        except BaseException:
            self._quiet_close()
            raise

    @classmethod
    def from_env(cls, env_name: str = DSN_ENV, environ: Mapping[str, str] | None = None) -> PgCheckpointStore:
        env = os.environ if environ is None else environ
        dsn = env.get(env_name, "")
        if not dsn:
            raise CheckpointError(f"{env_name} is not set")
        return cls(dsn, env_name=env_name)

    def __repr__(self) -> str:
        return f"PgCheckpointStore(dsn=<from {self.path[1:-1]}>)"

    def close(self) -> None:
        for run_id in list(self._held):
            self.unlock_run(run_id)
        self._quiet_close()

    # --- one controller per run ----------------------------------------------------------------------------------------

    def lock_run(self, run_id: str) -> None:
        if run_id in self._held:
            return
        with self._guard():
            row = self._db.execute("SELECT pg_try_advisory_lock(%s::bigint) AS got", (lock_key(run_id),)).fetchone()
        if not row or not row["got"]:
            raise RunLockedError(f"run {run_id!r} is held by another controller; nothing was run")
        self._held.add(run_id)

    def unlock_run(self, run_id: str) -> None:
        if run_id not in self._held:
            return
        self._held.discard(run_id)
        # A lost connection has already let the lock go with its session.
        with contextlib.suppress(psycopg.Error):
            self._db.execute("SELECT pg_advisory_unlock(%s::bigint)", (lock_key(run_id),))

    # --- runs --------------------------------------------------------------------------------------------------------

    def create_run(
        self, run_id: str, graph_id: str, graph_sha256: str, inputs: dict, changed_files: tuple[str, ...] = ()
    ) -> RunRecord:
        _check_new_run(run_id, graph_sha256, inputs, changed_files)
        now = self._clock()
        try:
            with self._guard(), self._db.transaction():
                self._db.execute(
                    "INSERT INTO loop.runs (run_id, graph_id, graph_sha256, inputs, status, created_at, updated_at,"
                    " changed_files_json) VALUES (%s, %s, %s, %s::jsonb, 'RUNNING', %s::timestamptz, %s::timestamptz,"
                    " %s)",
                    (run_id, graph_id, graph_sha256, canonical_json(inputs), now, now, canonical_json(changed_files)),
                )
                self._event(run_id, "created", {"graph_id": graph_id, "graph_sha256": graph_sha256})
        except _Duplicate:
            raise CheckpointError(f"run {run_id!r} already exists") from None
        return self.get_run(run_id)  # type: ignore[return-value]

    def get_run(self, run_id: str) -> RunRecord | None:
        with self._guard():
            row = self._db.execute(f"SELECT {_RUN_COLUMNS} FROM loop.runs WHERE run_id = %s", (run_id,)).fetchone()
        if row is None:
            return None
        changed = row.pop("changed_files_json")
        return RunRecord(**row, changed_files=tuple(json.loads(changed)))

    def open_runs(self) -> list[dict]:
        with self._guard():
            rows = self._db.execute(
                "SELECT run_id, status, changed_files_json FROM loop.runs WHERE status = ANY(%s::text[])"
                " ORDER BY run_id COLLATE \"C\"",
                (list(OPEN_STATUSES),),
            ).fetchall()
        return [_open_run(r) for r in rows]

    def run_summary(self, run_id: str) -> dict | None:
        with self._guard():
            row = self._db.execute(
                f"SELECT {', '.join(SUMMARY_COLUMNS)} FROM loop.runs WHERE run_id = %s", (run_id,)
            ).fetchone()
        return None if row is None else _summary(row)

    def list_runs(self, limit: int = 20, status: str | None = None) -> list[dict]:
        check_list(limit, status)
        with self._guard():
            rows = self._db.execute(
                f"SELECT {', '.join(SUMMARY_COLUMNS)} FROM loop.runs WHERE (%s::text IS NULL OR status = %s::text) "
                "ORDER BY updated_at DESC, run_id COLLATE \"C\" LIMIT %s",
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
        with self._guard():
            self._db.execute(
                "UPDATE loop.runs SET status = %s, final_node = %s, receipt = %s::jsonb, receipt_sha256 = %s, "
                "updated_at = %s::timestamptz WHERE run_id = %s",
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
        cost_usd: float | None = None,
        by_model: dict | None = None,
    ) -> int:
        cost_usd = _check_step(status, verdict, receipt_sha256, reviewed_diff_sha256, cost_usd, by_model)
        self._require_run(run_id)
        with self._guard():
            row = self._db.execute(
                "INSERT INTO loop.steps (run_id, step_index, node_id, round_num, status, verdict, output,"
                " reviewed_diff_sha256, receipt_sha256, tokens_in, tokens_out, next_node, created_at, cost_usd,"
                " by_model_json) VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s, %s::timestamptz,"
                " %s, %s) RETURNING seq",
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
            ).fetchone()
        return int(row["seq"])

    def steps(self, run_id: str) -> list[StepRecord]:
        with self._guard():
            rows = self._db.execute(
                f"SELECT {_STEP_COLUMNS} FROM loop.steps WHERE run_id = %s ORDER BY seq", (run_id,)
            ).fetchall()
        return [
            StepRecord(
                **{k: v for k, v in r.items() if k not in ("cost_usd", "by_model_json")},
                cost_usd=cost_or_none(r["cost_usd"]),
                by_model=None if r["by_model_json"] is None else json.loads(r["by_model_json"]),
            )
            for r in rows
        ]

    # --- events and steer --------------------------------------------------------------------------------------------

    def events(self, run_id: str) -> list[dict]:
        with self._guard():
            return self._db.execute(
                "SELECT event_id, kind, node_id, step_index, body FROM loop.events WHERE run_id = %s ORDER BY event_id",
                (run_id,),
            ).fetchall()

    def enqueue_steer(self, run_id: str, message: str) -> int:
        if not isinstance(message, str) or not 1 <= len(message) <= MAX_STEER:
            raise CheckpointError(f"a steer message is 1 to {MAX_STEER} characters")
        self._require_run(run_id)
        with self._guard(), self._db.transaction():
            row = self._db.execute(
                "INSERT INTO loop.steer_inbox (run_id, message, created_at) VALUES (%s, %s, %s::timestamptz)"
                " RETURNING steer_id",
                (run_id, message, self._clock()),
            ).fetchone()
            self._event(run_id, "steer", {"steer_id": row["steer_id"]})
        return int(row["steer_id"])

    def consume_steer(self, run_id: str, step_index: int) -> list[str]:
        self._require_run(run_id)
        with self._guard(), self._db.transaction():
            self._db.execute(
                "UPDATE loop.steer_inbox SET consumed_step_index = %s, consumed_at = %s::timestamptz "
                "WHERE run_id = %s AND consumed_at IS NULL",
                (step_index, self._clock(), run_id),
            )
            rows = self._db.execute(
                "SELECT message FROM loop.steer_inbox WHERE run_id = %s AND consumed_step_index = %s ORDER BY steer_id",
                (run_id, step_index),
            ).fetchall()
        return [r["message"] for r in rows]

    # --- helpers -----------------------------------------------------------------------------------------------------

    def _event(
        self, run_id: str, kind: str, body: dict, node_id: str | None = None, step_index: int | None = None
    ) -> int:
        if kind not in EVENT_KINDS:
            raise CheckpointError(f"event kind must be one of {', '.join(EVENT_KINDS)}")
        with self._guard():
            row = self._db.execute(
                "INSERT INTO loop.events (run_id, kind, node_id, step_index, body, created_at)"
                " VALUES (%s, %s, %s, %s, %s::jsonb, %s::timestamptz) RETURNING event_id",
                (run_id, kind, node_id, step_index, canonical_json(body), self._clock()),
            ).fetchone()
        return int(row["event_id"])

    def _tx(self) -> Any:
        return self._db.transaction()

    @contextlib.contextmanager
    def _guard(self) -> Iterator[None]:
        """Driver errors as CheckpointError, naming only the SQLSTATE: never the DSN or the server's own words."""
        try:
            yield
        except psycopg.errors.UniqueViolation:
            raise _Duplicate() from None
        except psycopg.OperationalError as exc:
            if self._db.closed or exc.sqlstate is None:
                raise CheckpointError(UNREACHABLE) from None
            raise CheckpointError(f"the checkpoint database refused the request (SQLSTATE {exc.sqlstate})") from None
        except psycopg.Error as exc:
            raise CheckpointError(
                f"the checkpoint database refused the request (SQLSTATE {exc.sqlstate or 'unknown'})"
            ) from None

    def _quiet_close(self) -> None:
        db = getattr(self, "_db", None)
        if db is not None:
            with contextlib.suppress(psycopg.Error):
                db.close()


class _Duplicate(CheckpointError):
    def __init__(self) -> None:
        super().__init__("the row already exists")


class PgUsageLedger:
    """The policy gate's `UsageLedger` on `loop.usage_ledger` (spec 0032), with its own connection. `summarize` is one
    statement, so its three numbers come from one snapshot, and sums costs as NUMERIC, so nothing rounds them. Errors
    are LedgerError naming only the SQLSTATE, as the store's are."""

    def __init__(self, dsn: str, *, env_name: str = DSN_ENV) -> None:
        try:
            check_dsn(dsn, env_name)
        except CheckpointError as exc:
            raise LedgerError(str(exc)) from None
        self._env_name = env_name
        self._lock = threading.Lock()
        try:
            self._db = psycopg.connect(
                dsn, autocommit=True, connect_timeout=CONNECT_TIMEOUT, application_name="loop-engine"
            )
        except psycopg.Error:
            raise LedgerError(UNREACHABLE) from None
        try:
            found = self._run("SELECT to_regclass('loop.usage_ledger') IS NOT NULL", ()).fetchone()
            if not found or not found[0]:
                raise LedgerError("the database has no loop.usage_ledger: apply sql/loop_schema.sql first")
        except BaseException:
            self.close()
            raise

    @classmethod
    def from_env(cls, env_name: str = DSN_ENV, environ: Mapping[str, str] | None = None) -> PgUsageLedger:
        env = os.environ if environ is None else environ
        dsn = env.get(env_name, "")
        if not dsn:
            raise LedgerError(f"{env_name} is not set")
        return cls(dsn, env_name=env_name)

    def __repr__(self) -> str:
        return f"PgUsageLedger(dsn=<from {self._env_name}>)"

    def close(self) -> None:
        with contextlib.suppress(psycopg.Error):
            self._db.close()

    def __enter__(self) -> PgUsageLedger:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def append(
        self,
        principal: str,
        model: str,
        tokens_in: int,
        tokens_out: int,
        cost_usd: Decimal | None,
        run_id: str | None,
        recorded_at: datetime.datetime,
    ) -> None:
        cost, at = check_usage(principal, model, tokens_in, tokens_out, cost_usd, run_id, recorded_at)
        self._run(
            "INSERT INTO loop.usage_ledger (principal, run_id, model, tokens_in, tokens_out, cost_usd, recorded_at)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s)",
            (principal, run_id, model, tokens_in, tokens_out, cost, at),
        )

    def summarize(self, principal: str, now: datetime.datetime) -> UsageSummary:
        rpm_from, day = windows(now)
        row = self._run(
            "SELECT count(*) FILTER (WHERE recorded_at > %(rpm_from)s),"
            " COALESCE(sum(tokens_in::bigint + tokens_out) FILTER (WHERE recorded_at >= %(day)s), 0),"
            " COALESCE(sum(cost_usd) FILTER (WHERE recorded_at >= %(day)s), 0),"
            " count(*) FILTER (WHERE recorded_at >= %(day)s AND cost_usd IS NULL)"
            " FROM loop.usage_ledger WHERE principal = %(principal)s"
            " AND recorded_at >= LEAST(%(rpm_from)s, %(day)s) AND recorded_at <= %(now)s",
            {"rpm_from": rpm_from, "day": day, "now": now, "principal": principal},
        ).fetchone()
        return UsageSummary(int(row[0]), int(row[1]), Decimal(row[2]), int(row[3]))

    def _run(self, sql: str, params: Any) -> Any:
        try:
            with self._lock:
                return self._db.execute(sql, params)
        except psycopg.Error as exc:
            if self._db.closed or (isinstance(exc, psycopg.OperationalError) and exc.sqlstate is None):
                raise LedgerError(UNREACHABLE) from None
            raise LedgerError(
                f"the usage ledger refused the request (SQLSTATE {exc.sqlstate or 'unknown'})"
            ) from None
