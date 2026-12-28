"""The checkpoint store, the usage ledger, the retrieval store, the workbench store, the task board and the runtime facts on
PostgreSQL 16, schema `loop` (specs 0020, 0032, 0033, 0035, 0039, 0041). The only module that imports psycopg.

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
import re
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
    LEASED_STATUSES,
    MAX_STEER,
    OPEN_STATUSES,
    RUN_STATUSES,
    CheckpointError,
    CheckpointStore,
    RunLockedError,
    SUMMARY_COLUMNS,
    RunRecord,
    StepRecord,
    _check_compensator,
    _check_new_run,
    _check_parent,
    _effect,
    _effect_limit,
    _effect_row,
    _check_step,
    _check_takeable,
    _plus,
    check_lease,
    lease_view,
    _open_run,
    _summary,
    _utc_now,
    canonical_json,
    check_list,
    cost_or_none,
)
from .policy_gate import LedgerError, UsageSummary, check_usage, utc_now, windows
from .rag_store import (
    Candidate,
    IngestResult,
    RagError,
    RagStore,
    VectorScorer,
    _retrieval,
    cosine,
    pg_candidates_query,
)
from .runtime_facts import COLUMNS as FACT_COLUMNS
from .runtime_facts import RuntimeFactsStore
from .signals import SignalStore
from .synergy import SynergyStore
from .work_store import WorkStore
from .workbench import WorkbenchConflict, WorkbenchError, WorkbenchInvalid, WorkbenchStore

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
                found = self._db.execute(
                    "SELECT to_regclass('loop.runs') IS NOT NULL AS ok, EXISTS (SELECT 1 FROM information_schema.columns"
                    " WHERE table_schema = 'loop' AND table_name = 'runs' AND column_name = 'dry_run') AS dry_run,"
                    " EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'loop' AND table_name = 'runs'"
                    " AND column_name = 'lease_owner') AS lease,"
                    " EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'loop' AND table_name = 'runs'"
                    " AND column_name = 'parent_run_id') AS parent,"
                    " to_regclass('loop.effect_ledger') IS NOT NULL AS effects,"
                    " to_regclass('loop.agent_messages') IS NOT NULL AND to_regclass('loop.ontology_versions') IS NOT NULL"
                    " AS spec57"
                ).fetchone()
            if not found or not found["ok"]:
                raise CheckpointError("the database has no schema loop: apply sql/loop_schema.sql first")
            # Spec 0040: a schema not yet migrated has no runs.dry_run; its runs read as dry, and a live one is refused.
            self._dry_run_column = bool(found["dry_run"])
            # Spec 0044: nor, before that migration, a lease: such a run is never leased, so never reclaimed by one.
            self._lease_columns = bool(found["lease"])
            # Spec 0056: nor a parent column or an effect ledger: a run then names no parent and records no effect.
            self._parent_column = bool(found["parent"])
            self._effect_ledger = bool(found["effects"])
            # Spec 0057: nor the agents' messages or the ontology's versions: those then refuse, saying why.
            self._spec57 = bool(found["spec57"])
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
        self,
        run_id: str,
        graph_id: str,
        graph_sha256: str,
        inputs: dict,
        changed_files: tuple[str, ...] = (),
        *,
        dry_run: bool = True,
        parent_run_id: str | None = None,
        actor: str | None = None,
        owner_agent_id: str | None = None,
    ) -> RunRecord:
        _check_new_run(run_id, graph_sha256, inputs, changed_files, dry_run)
        _check_parent(run_id, parent_run_id)
        if not self._dry_run_column and not dry_run:
            raise CheckpointError("loop.runs has no dry_run column: apply sql/loop_schema.sql before a live run")
        if parent_run_id is not None and not self._parent_column:
            raise CheckpointError("loop.runs has no parent_run_id column: apply sql/loop_schema.sql first")
        now = self._clock()
        column, mark = (", dry_run", ", %s") if self._dry_run_column else ("", "")
        extra = (dry_run,) if self._dry_run_column else ()
        if self._parent_column:
            column, mark, extra = column + ", parent_run_id", mark + ", %s", (*extra, parent_run_id)
        try:
            with self._guard(), self._db.transaction():
                self._db.execute(
                    "INSERT INTO loop.runs (run_id, graph_id, graph_sha256, inputs, status, created_at, updated_at,"
                    f" changed_files_json{column}) VALUES (%s, %s, %s, %s::jsonb, 'RUNNING', %s::timestamptz,"
                    f" %s::timestamptz, %s{mark})",
                    (run_id, graph_id, graph_sha256, canonical_json(inputs), now, now, canonical_json(changed_files),
                     *extra),
                )
                created_body: dict[str, Any] = {"graph_id": graph_id, "graph_sha256": graph_sha256}
                if actor:
                    created_body["actor"] = actor
                if isinstance(owner_agent_id, str) and owner_agent_id.strip():
                    created_body["owner_agent_id"] = owner_agent_id.strip()
                self._event(run_id, "created", created_body)
        except _Duplicate:
            raise CheckpointError(f"run {run_id!r} already exists") from None
        return self.get_run(run_id)  # type: ignore[return-value]

    def get_run(self, run_id: str) -> RunRecord | None:
        with self._guard():
            dry = "dry_run" if self._dry_run_column else "TRUE AS dry_run"
            parent = "parent_run_id" if self._parent_column else "NULL::text AS parent_run_id"
            row = self._db.execute(
                f"SELECT {_RUN_COLUMNS}, {dry}, {parent} FROM loop.runs WHERE run_id = %s", (run_id,)
            ).fetchone()
        if row is None:
            return None
        changed = row.pop("changed_files_json")
        return RunRecord(**row, changed_files=tuple(json.loads(changed)))

    def child_runs(self, parent_run_id: str) -> list[dict]:
        if not self._parent_column:
            return []
        with self._guard():
            rows = self._db.execute("SELECT run_id, status FROM loop.runs WHERE parent_run_id = %s"
                                    " ORDER BY run_id COLLATE \"C\"", (parent_run_id,)).fetchall()
        return [{"run_id": r["run_id"], "status": r["status"]} for r in rows]

    def parked_runs(self) -> list[str]:
        with self._guard():
            rows = self._db.execute("SELECT run_id FROM loop.runs WHERE status = 'WAITING_CHILDREN'"
                                    " ORDER BY run_id COLLATE \"C\"").fetchall()
        return [r["run_id"] for r in rows]

    # --- spec 0057's tables: checkpoint.py's methods, on PostgreSQL's forms -------------------------------------------

    _T = "loop."

    def _q(self, sql: str, params: tuple = ()) -> Any:
        if not self._spec57:
            raise CheckpointError("the database has no loop.agent_messages or loop.ontology_versions: apply "
                                  "sql/loop_schema.sql first")
        sql = sql.format(t=self._T).replace("?j", "%s::jsonb").replace("?t", "%s::timestamptz").replace("?", "%s")
        with self._guard():
            return self._db.execute(sql, params)

    @contextlib.contextmanager
    def _qtx(self) -> Iterator[None]:
        with self._guard(), self._db.transaction():
            yield

    # --- the effect ledger (spec 0056) ----------------------------------------------------------------------------------

    def _need_ledger(self) -> None:
        if not self._effect_ledger:
            raise CheckpointError("the database has no loop.effect_ledger: apply sql/loop_schema.sql first")

    def record_effect(self, run_id: str, effect_kind: str, target_ref: str, payload: dict | None = None, *,
                      step_id: str | None = None, status: str = "applied", key: Any = None) -> dict:
        effect_id, values = _effect_row(run_id, effect_kind, target_ref, payload, step_id, status, key)
        self._need_ledger()
        self._require_run(run_id)
        with self._guard():
            self._db.execute(
                "INSERT INTO loop.effect_ledger (effect_id, run_id, step_id, effect_kind, target_ref, payload_json,"
                " status, compensated_by, created_at) VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, NULL,"
                " %s::timestamptz) ON CONFLICT (effect_id) DO NOTHING", (*values, self._clock()))
        return self.get_effect(effect_id)  # type: ignore[return-value]

    def get_effect(self, effect_id: str) -> dict | None:
        self._need_ledger()
        with self._guard():
            row = self._db.execute("SELECT * FROM loop.effect_ledger WHERE effect_id = %s", (effect_id,)).fetchone()
        return None if row is None else _effect(row)

    def effects(self, run_id: str, limit: int = 500) -> list[dict]:
        limit = _effect_limit(limit)
        if not self._effect_ledger:
            return []
        with self._guard():
            rows = self._db.execute("SELECT * FROM loop.effect_ledger WHERE run_id = %s"
                                    " ORDER BY created_at, effect_id COLLATE \"C\" LIMIT %s", (run_id, limit)).fetchall()
        return [_effect(r) for r in rows]

    def compensate_effect(self, effect_id: str, compensated_by: str) -> bool:
        _check_compensator(compensated_by)
        self._need_ledger()
        with self._guard():
            cursor = self._db.execute(
                "UPDATE loop.effect_ledger SET status = 'compensated', compensated_by = %s"
                " WHERE effect_id = %s AND status = 'applied'", (compensated_by, effect_id))
        return cursor.rowcount == 1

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

    # --- the run's lease (spec 0044) ------------------------------------------------------------------------------------

    def _need_lease(self) -> None:
        if not self._lease_columns:
            raise CheckpointError("loop.runs has no lease columns: apply sql/loop_schema.sql first")

    def take_lease(self, run_id: str, owner: str, ttl_seconds: int) -> dict:
        check_lease(owner, ttl_seconds)
        self._need_lease()
        now = self._clock()
        with self._guard(), self._db.transaction():
            # FOR UPDATE: two owners asking at once take turns, and the second sees the first's lease.
            row = self._db.execute("SELECT status, lease_owner, lease_expires_at FROM loop.runs WHERE run_id = %s"
                                   " FOR UPDATE", (run_id,)).fetchone()
            if row is None:
                raise CheckpointError(f"no run {run_id!r}")
            _check_takeable(row["status"], row["lease_owner"], row["lease_expires_at"], owner, now)
            self._db.execute("UPDATE loop.runs SET lease_owner = %s, lease_expires_at = %s::timestamptz,"
                             " heartbeat_at = %s::timestamptz WHERE run_id = %s",
                             (owner, _plus(now, ttl_seconds), now, run_id))
        return self.lease_of(run_id)  # type: ignore[return-value]

    def release_lease(self, run_id: str, owner: str) -> bool:
        if not self._lease_columns:
            return False
        with self._guard():
            changed = self._db.execute(
                "UPDATE loop.runs SET lease_expires_at = NULL WHERE run_id = %s AND lease_owner = %s"
                " AND status <> ALL(%s::text[])", (run_id, owner, list(FINAL_STATUSES))).rowcount
        return changed == 1

    def lease_of(self, run_id: str) -> dict | None:
        if not self._lease_columns:
            summary = self.run_summary(run_id)
            return None if summary is None else lease_view(summary["status"], None, None, None, self._clock())
        with self._guard():
            row = self._db.execute("SELECT status, lease_owner, lease_expires_at, heartbeat_at FROM loop.runs"
                                   " WHERE run_id = %s", (run_id,)).fetchone()
        if row is None:
            return None
        return lease_view(row["status"], row["lease_owner"], row["lease_expires_at"], row["heartbeat_at"], self._clock())

    def expired_leases(self) -> list[str]:
        if not self._lease_columns:
            return []
        with self._guard():
            rows = self._db.execute(
                "SELECT run_id FROM loop.runs WHERE status = ANY(%s::text[]) AND lease_expires_at IS NOT NULL"
                " AND lease_expires_at <= %s::timestamptz ORDER BY run_id COLLATE \"C\"",
                (list(LEASED_STATUSES), self._clock())).fetchall()
        return [r["run_id"] for r in rows]

    def reclaim_expired_lease(self, run_id: str) -> bool:
        if not self._lease_columns:
            return False
        with self._guard(), self._db.transaction():
            row = self._db.execute(
                "SELECT status, lease_owner, final_node, receipt, receipt_sha256 FROM loop.runs WHERE run_id = %s"
                " AND status = ANY(%s::text[]) AND lease_expires_at IS NOT NULL AND lease_expires_at <= %s::timestamptz"
                " FOR UPDATE", (run_id, list(LEASED_STATUSES), self._clock())).fetchone()
            if row is None:
                return False
            self.set_run_status(run_id, "FAILED", row["final_node"], row["receipt"], row["receipt_sha256"])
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

    def enqueue_steer(self, run_id: str, message: str, *, actor: str | None = None) -> int:
        if not isinstance(message, str) or not 1 <= len(message) <= MAX_STEER:
            raise CheckpointError(f"a steer message is 1 to {MAX_STEER} characters")
        self._require_run(run_id)
        with self._guard(), self._db.transaction():
            row = self._db.execute(
                "INSERT INTO loop.steer_inbox (run_id, message, created_at) VALUES (%s, %s, %s::timestamptz)"
                " RETURNING steer_id",
                (run_id, message, self._clock()),
            ).fetchone()
            body: dict[str, Any] = {"steer_id": row["steer_id"]}
            if actor:
                body["actor"] = actor
            self._event(run_id, "steer", body)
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
    ) -> int:
        cost, at = check_usage(principal, model, tokens_in, tokens_out, cost_usd, run_id, recorded_at)
        return int(self._run(
            "INSERT INTO loop.usage_ledger (principal, run_id, model, tokens_in, tokens_out, cost_usd, recorded_at)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING usage_id",
            (principal, run_id, model, tokens_in, tokens_out, cost, at),
        ).fetchone()[0])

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


class PgRagStore(RagStore):
    """The retrieval store on `loop.rag_documents`, `loop.rag_chunks` and `loop.rag_retrievals` (spec 0033), with its
    own connection. The text half is `ts_rank` over `to_tsvector('english', content)`, the expression the GIN index
    holds, matching any of the query's words; the candidates are read in one statement, so from one snapshot. Errors
    are RagError naming only the SQLSTATE."""

    def __init__(self, dsn: str, *, env_name: str = DSN_ENV, vector_scorer: VectorScorer = cosine,
                 embedder: Any = None) -> None:
        super().__init__(vector_scorer=vector_scorer, embedder=embedder)
        try:
            check_dsn(dsn, env_name)
        except CheckpointError as exc:
            raise RagError(str(exc)) from None
        self._env_name = env_name
        self._lock = threading.Lock()
        try:
            self._db = psycopg.connect(
                dsn, autocommit=True, connect_timeout=CONNECT_TIMEOUT, application_name="loop-engine"
            )
        except psycopg.Error:
            raise RagError(UNREACHABLE) from None
        try:
            found = self._run(
                lambda: self._db.execute("SELECT to_regclass('loop.rag_retrievals') IS NOT NULL").fetchone()
            )
            if not found or not found[0]:
                raise RagError("the database has no loop.rag_retrievals: apply sql/loop_schema.sql first")
        except BaseException:
            self.close()
            raise

    @classmethod
    def from_env(cls, env_name: str = DSN_ENV, environ: Mapping[str, str] | None = None) -> PgRagStore:
        env = os.environ if environ is None else environ
        dsn = env.get(env_name, "")
        if not dsn:
            raise RagError(f"{env_name} is not set")
        return cls(dsn, env_name=env_name)

    def __repr__(self) -> str:
        return f"PgRagStore(dsn=<from {self._env_name}>)"

    def close(self) -> None:
        with contextlib.suppress(psycopg.Error):
            self._db.close()

    def _write(self, source_ref: str, content_sha256: str, title: str | None, rows: list[tuple]) -> IngestResult:
        def write() -> IngestResult:
            with self._db.transaction():
                # ON CONFLICT waits for a concurrent ingest of the same text, then answers its row.
                made = self._db.execute(
                    "INSERT INTO loop.rag_documents (source_ref, content_sha256, title) VALUES (%s, %s, %s)"
                    " ON CONFLICT (content_sha256) DO NOTHING RETURNING doc_id",
                    (source_ref, content_sha256, title),
                ).fetchone()
                if made is None:
                    doc_id = self._db.execute(
                        "SELECT doc_id FROM loop.rag_documents WHERE content_sha256 = %s", (content_sha256,)
                    ).fetchone()[0]
                else:
                    doc_id = made[0]
                    with self._db.cursor() as cur:
                        cur.executemany(
                            "INSERT INTO loop.rag_chunks (doc_id, chunk_index, content, token_count, chunk_sha256,"
                            " embedding_json) VALUES (%s, %s, %s, %s, %s, %s)",
                            [(doc_id, *row) for row in rows],
                        )
                ids = self._db.execute(
                    "SELECT chunk_id FROM loop.rag_chunks WHERE doc_id = %s ORDER BY chunk_index", (doc_id,)
                ).fetchall()
            return IngestResult(int(doc_id), content_sha256, made is not None, tuple(int(r[0]) for r in ids))

        return self._run(write)

    def _candidates(self, terms: list[str], want_vectors: bool, limit: int = 10) -> list[Candidate]:
        # Each term sent to SQL is a strict ASCII-alphanumeric operand, so joined with |
        # it is a tsquery of alternatives and nothing else.
        sql, params = pg_candidates_query(terms, want_vectors, limit=limit)
        rows = self._run(lambda: self._db.execute(sql, params).fetchall())
        return [Candidate(*r[:7], fts=float(r[7]), corpus_size=int(r[8]), title=r[9]) for r in rows]

    def _record(self, run_id: str | None, query: str, chunk_ids_json: str, reason: str | None) -> int:
        row = self._run(
            lambda: self._db.execute(
                "INSERT INTO loop.rag_retrievals (run_id, query_text, chunk_ids_json, vector_search_ok,"
                " fallback_reason) VALUES (%s, %s, %s, %s, %s) RETURNING retrieval_id",
                (run_id, query, chunk_ids_json, reason is None, reason),
            ).fetchone()
        )
        return int(row[0])

    def retrievals(self, run_id: str | None = None) -> list[dict]:
        rows = self._run(
            lambda: self._db.execute(
                "SELECT retrieval_id, run_id, query_text, chunk_ids_json, vector_search_ok, fallback_reason"
                " FROM loop.rag_retrievals WHERE %(run)s::text IS NULL OR run_id = %(run)s::text ORDER BY retrieval_id",
                {"run": run_id},
            ).fetchall()
        )
        return [_retrieval(*r) for r in rows]

    def _missing_embedding_chunks(self) -> list[tuple[int, str]]:
        rows = self._run(
            lambda: self._db.execute(
                "SELECT chunk_id, content FROM loop.rag_chunks WHERE embedding_json IS NULL ORDER BY chunk_id"
            ).fetchall()
        )
        return [(int(r[0]), str(r[1])) for r in rows]

    def _update_chunk_embeddings(self, updates: list[tuple[int, str]]) -> int:
        def update() -> int:
            total = 0
            with self._db.transaction():
                for chunk_id, emb_json in updates:
                    cur = self._db.execute(
                        "UPDATE loop.rag_chunks SET embedding_json = %s"
                        " WHERE chunk_id = %s AND embedding_json IS NULL",
                        (emb_json, chunk_id),
                    )
                    total += cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
            return total

        return self._run(update)

    def _run(self, work: Callable[[], Any]) -> Any:
        try:
            with self._lock:
                return work()
        except psycopg.Error as exc:
            if self._db.closed or (isinstance(exc, psycopg.OperationalError) and exc.sqlstate is None):
                raise RagError(UNREACHABLE) from None
            raise RagError(f"the retrieval store refused the request (SQLSTATE {exc.sqlstate or 'unknown'})") from None


_WORKBENCH_TABLE = re.compile(r"\bworkbench_(agents|providers|models|changes|connectors|plugins)\b")
_CHAT_TABLE = re.compile(r"\bchat_(threads|messages)\b")
_HARNESS_TABLE = re.compile(r"\bharness_(workers|jobs)\b")
_ONTOLOGY_TABLE = re.compile(r"\bontology_(meta|kinds|predicates)\b")
_BOX_TABLE = re.compile(r"\bbox_(executions|events|templates)\b")  # spec 0050: templates
_SCHEDULE_TABLE = re.compile(r"(?<!\.)\bscheduled_triggers\b")  # spec 0047
_SKILL_SOURCE_TABLE = re.compile(r"(?<!\.)\bskill_sources\b")  # spec 0049
_APPROVAL_TABLE = re.compile(r"(?<!\.)\bconnector_approvals\b")  # spec 0059
_STUDIO_TABLE = re.compile(r"(?<!\.)\bstudio_dashboards\b")  # spec 0080

PG_CHAT_ROOMS_DDL = """
SELECT pg_advisory_xact_lock(hashtext('loop.chat_rooms.ddl'));
ALTER TABLE loop.chat_threads
  ADD COLUMN IF NOT EXISTS project_id        TEXT NOT NULL DEFAULT 'general'
    CHECK (project_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  ADD COLUMN IF NOT EXISTS mode              TEXT NOT NULL DEFAULT 'direct'
    CHECK (mode IN ('direct', 'room')),
  ADD COLUMN IF NOT EXISTS parent_thread_id  TEXT
    CHECK (parent_thread_id IS NULL OR parent_thread_id ~ '^ct-[0-9a-f]{8,64}$'),
  ADD COLUMN IF NOT EXISTS participants_json TEXT NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(participants_json::jsonb) = 'array');
CREATE INDEX IF NOT EXISTS chat_threads_project_mode ON loop.chat_threads (project_id, mode, archived, updated_at);
ALTER TABLE loop.chat_messages
  ADD COLUMN IF NOT EXISTS sender_agent_id TEXT
    CHECK (sender_agent_id IS NULL OR sender_agent_id ~ '^[A-Za-z0-9@][A-Za-z0-9._:@-]{0,63}$'),
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT
    CHECK (idempotency_key IS NULL OR idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$');
CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_idempotency ON loop.chat_messages (thread_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
"""


class PgWorkbenchStore(WorkbenchStore):
    """The workbench store on `loop.workbench_agents`, `loop.workbench_providers` and `loop.workbench_models` (spec
    0035), with its own connection; `usage_summary` sums `loop.usage_ledger` in one statement, costs as NUMERIC.
    Errors name only the SQLSTATE: a taken id is WorkbenchConflict, a model of no provider WorkbenchInvalid."""

    def __init__(self, dsn: str, *, env_name: str = DSN_ENV, clock: Callable[[], datetime.datetime] | None = None) -> None:
        super().__init__(clock or utc_now)
        try:
            check_dsn(dsn, env_name)
        except CheckpointError as exc:
            raise WorkbenchError(str(exc)) from None
        self._env_name = env_name
        self._lock = threading.RLock()
        self._depth = 0
        try:
            self._db = psycopg.connect(
                dsn, autocommit=True, connect_timeout=CONNECT_TIMEOUT, application_name="loop-engine",
                row_factory=dict_row,
            )
        except psycopg.Error:
            raise WorkbenchError(UNREACHABLE) from None
        try:
            found = self._run(lambda: self._db.execute(
                "SELECT to_regclass('loop.workbench_models') IS NOT NULL AS ok,"
                " to_regclass('loop.chat_threads') IS NOT NULL AS has_chat").fetchone())
            if not found or not found["ok"]:
                raise WorkbenchError("the database has no loop.workbench_* tables: apply sql/loop_schema.sql first")
            if found["has_chat"]:
                cols = self._run(lambda: self._db.execute(
                    "SELECT table_name, column_name FROM information_schema.columns"
                    " WHERE table_schema = 'loop' AND table_name IN ('chat_threads', 'chat_messages')"
                ).fetchall())
                have = {(r["table_name"], r["column_name"]) for r in cols}
                need = {
                    ("chat_threads", "project_id"), ("chat_threads", "mode"),
                    ("chat_threads", "parent_thread_id"), ("chat_threads", "participants_json"),
                    ("chat_messages", "sender_agent_id"), ("chat_messages", "idempotency_key"),
                }
                if not need.issubset(have):
                    def _upgrade_chat() -> None:
                        with self._db.transaction():
                            self._db.execute(PG_CHAT_ROOMS_DDL)
                    self._run(_upgrade_chat)
        except BaseException:
            self.close()
            raise

    @classmethod
    def from_env(cls, env_name: str = DSN_ENV, environ: Mapping[str, str] | None = None) -> PgWorkbenchStore:
        env = os.environ if environ is None else environ
        dsn = env.get(env_name, "")
        if not dsn:
            raise WorkbenchError(f"{env_name} is not set")
        return cls(dsn, env_name=env_name)

    def __repr__(self) -> str:
        return f"PgWorkbenchStore(dsn=<from {self._env_name}>)"

    def close(self) -> None:
        with contextlib.suppress(psycopg.Error):
            self._db.close()

    def _param(self, value: Any) -> Any:
        return value  # psycopg takes datetime, bool and Decimal as they are

    @contextlib.contextmanager
    def _tx(self) -> Iterator[None]:
        """Spec 0040: a change and its loop.workbench_changes row in one transaction; a nested call joins the outer."""
        with self._lock:
            if self._depth:
                self._depth += 1
                try:
                    yield
                finally:
                    self._depth -= 1
                return
            tx = self._run(lambda: self._db.transaction())
            self._run(tx.__enter__)
            self._depth = 1
            try:
                yield
            except BaseException as exc:
                self._depth = 0
                with contextlib.suppress(psycopg.Error, psycopg.Rollback):
                    tx.__exit__(type(exc), exc, exc.__traceback__)
                raise
            self._depth = 0
            self._run(lambda: tx.__exit__(None, None, None))

    @staticmethod
    def _sql(sql: str) -> str:
        sql = _HARNESS_TABLE.sub(r"loop.harness_\1", _WORKBENCH_TABLE.sub(r"loop.workbench_\1", sql))
        sql = _ONTOLOGY_TABLE.sub(r"loop.ontology_\1", sql)  # spec 0045
        sql = _BOX_TABLE.sub(r"loop.box_\1", sql)  # spec 0046
        sql = _SCHEDULE_TABLE.sub("loop.scheduled_triggers", sql)  # spec 0047
        sql = _SKILL_SOURCE_TABLE.sub("loop.skill_sources", sql)  # spec 0049
        sql = _APPROVAL_TABLE.sub("loop.connector_approvals", sql)  # spec 0059
        sql = re.sub(r"\b(operator_rules|idea_ledger)\b", r"loop.\1", sql)
        sql = _STUDIO_TABLE.sub("loop.studio_dashboards", sql)  # spec 0080
        return _CHAT_TABLE.sub(r"loop.chat_\1", sql).replace("?", "%s")

    def _claim_lock(self) -> str:
        # Spec 0044: the next job's row is locked for this transaction, and one another worker has locked is skipped,
        # so two workers polling at once each claim a different job (or none), never the same one.
        return " FOR UPDATE SKIP LOCKED"

    def _rows(self, sql: str, params: tuple) -> list[dict]:
        return self._run(lambda: self._db.execute(self._sql(sql), params).fetchall())

    def _write(self, sql: str, params: tuple) -> int:
        return self._run(lambda: self._db.execute(self._sql(sql), params).rowcount)

    def _usage_groups(self, day: datetime.datetime, now: datetime.datetime) -> list[tuple]:
        rows = self._run(lambda: self._db.execute(
            "SELECT principal, count(*) AS calls, COALESCE(sum(tokens_in), 0) AS t_in,"
            " COALESCE(sum(tokens_out), 0) AS t_out, sum(cost_usd) AS cost, count(cost_usd) AS priced"
            " FROM loop.usage_ledger WHERE recorded_at >= %s AND recorded_at <= %s GROUP BY principal",
            (day, now),
        ).fetchall())
        return [(r["principal"], int(r["calls"]), int(r["t_in"]), int(r["t_out"]), r["cost"], int(r["priced"]))
                for r in rows]

    def _append_usage(self, principal: str, model: str, tokens_in: int, tokens_out: int, cost_usd: Decimal | None,
                      recorded_at: datetime.datetime) -> int:
        """Spec 0043: a chat turn's usage row on this connection, so it commits or rolls back with the turn's messages."""
        row = self._run(lambda: self._db.execute(
            "INSERT INTO loop.usage_ledger (principal, run_id, model, tokens_in, tokens_out, cost_usd, recorded_at)"
            " VALUES (%s, NULL, %s, %s, %s, %s, %s) RETURNING usage_id",
            (principal, model, tokens_in, tokens_out, cost_usd, recorded_at),
        ).fetchone())
        return int(row["usage_id"])

    def _run(self, work: Callable[[], Any]) -> Any:
        try:
            with self._lock:
                return work()
        except psycopg.errors.UniqueViolation:
            raise WorkbenchConflict("the id is taken") from None
        except psycopg.errors.ForeignKeyViolation:
            raise WorkbenchInvalid("provider_id names no provider") from None
        except psycopg.errors.CheckViolation:
            raise WorkbenchInvalid("the store refused a value (a CHECK constraint)") from None
        except psycopg.Error as exc:
            if self._db.closed or (isinstance(exc, psycopg.OperationalError) and exc.sqlstate is None):
                raise WorkbenchError(UNREACHABLE) from None
            raise WorkbenchError(
                f"the workbench store refused the request (SQLSTATE {exc.sqlstate or 'unknown'})"
            ) from None


_WORK_TABLE = re.compile(r"\bwork_(tasks|events)\b")


class PgWorkStore(WorkStore):
    """The task board on `loop.work_tasks` and `loop.work_events` (spec 0039), with its own connection. Each change is
    one transaction that reads the task `FOR UPDATE`, so two claims of one task at once take turns and the second sees
    the first's holder; the events go in the same transaction, and the schema's trigger refuses to change or delete
    one. Errors name only the SQLSTATE: a taken id is WorkbenchConflict, a refused CHECK WorkbenchInvalid."""

    def __init__(self, dsn: str, *, env_name: str = DSN_ENV, clock: Callable[[], datetime.datetime] | None = None) -> None:
        super().__init__(clock or utc_now)
        try:
            check_dsn(dsn, env_name)
        except CheckpointError as exc:
            raise WorkbenchError(str(exc)) from None
        self._env_name = env_name
        self._lock = threading.RLock()
        self._depth = 0
        try:
            self._db = psycopg.connect(
                dsn, autocommit=True, connect_timeout=CONNECT_TIMEOUT, application_name="loop-engine",
                row_factory=dict_row,
            )
        except psycopg.Error:
            raise WorkbenchError(UNREACHABLE) from None
        try:
            found = self._run(lambda: self._db.execute(
                "SELECT to_regclass('loop.work_tasks') IS NOT NULL AND to_regclass('loop.work_events') IS NOT NULL AS ok"
            ).fetchone())
            if not found or not found["ok"]:
                raise WorkbenchError("the database has no loop.work_* tables: apply sql/loop_schema.sql first")
        except BaseException:
            self.close()
            raise

    @classmethod
    def from_env(cls, env_name: str = DSN_ENV, environ: Mapping[str, str] | None = None) -> PgWorkStore:
        env = os.environ if environ is None else environ
        dsn = env.get(env_name, "")
        if not dsn:
            raise WorkbenchError(f"{env_name} is not set")
        return cls(dsn, env_name=env_name)

    def __repr__(self) -> str:
        return f"PgWorkStore(dsn=<from {self._env_name}>)"

    def close(self) -> None:
        with contextlib.suppress(psycopg.Error):
            self._db.close()

    def _param(self, value: Any) -> Any:
        return value  # psycopg takes datetime and bool as they are

    def _has_label_sql(self) -> str:
        return "(CAST(? AS TEXT) IS NULL OR jsonb_exists(labels, CAST(? AS TEXT)))"

    def _for_update(self) -> str:
        return " FOR UPDATE"

    def _lock_dependencies(self) -> None:
        # Spec 0040: one transaction-level lock for every dependency check of the board ('work' in ASCII): the second of
        # two changes at once waits, then reads the first's committed edges (READ COMMITTED reads per statement).
        self._run(lambda: self._db.execute("SELECT pg_advisory_xact_lock(2003792491)"))

    @staticmethod
    def _sql(sql: str) -> str:
        return _WORK_TABLE.sub(r"loop.work_\1", sql).replace("?", "%s")

    @contextlib.contextmanager
    def _tx(self) -> Iterator[None]:
        """One transaction; a nested call joins the outer one."""
        with self._lock:
            if self._depth:
                self._depth += 1
                try:
                    yield
                finally:
                    self._depth -= 1
                return
            tx = self._run(lambda: self._db.transaction())
            self._run(tx.__enter__)
            self._depth = 1
            try:
                yield
            except BaseException as exc:
                self._depth = 0
                with contextlib.suppress(psycopg.Error, psycopg.Rollback):
                    tx.__exit__(type(exc), exc, exc.__traceback__)
                raise
            self._depth = 0
            self._run(lambda: tx.__exit__(None, None, None))

    def _rows(self, sql: str, params: tuple) -> list[dict]:
        return self._run(lambda: self._db.execute(self._sql(sql), params).fetchall())

    def _write(self, sql: str, params: tuple) -> int:
        return self._run(lambda: self._db.execute(self._sql(sql), params).rowcount)

    def _insert_event(self, values: tuple) -> int:
        row = self._run(lambda: self._db.execute(
            "INSERT INTO loop.work_events (task_id, kind, actor, from_agent, to_agent, body, meta, created_at)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s) RETURNING seq",
            values,
        ).fetchone())
        return int(row["seq"])

    def _run(self, work: Callable[[], Any]) -> Any:
        try:
            with self._lock:
                return work()
        except psycopg.errors.UniqueViolation:
            raise WorkbenchConflict("the id is taken") from None
        except psycopg.errors.ForeignKeyViolation:
            raise WorkbenchInvalid("the task names no task") from None
        except psycopg.errors.CheckViolation:
            raise WorkbenchInvalid("the store refused a value (a CHECK constraint)") from None
        except psycopg.Error as exc:
            if self._db.closed or (isinstance(exc, psycopg.OperationalError) and exc.sqlstate is None):
                raise WorkbenchError(UNREACHABLE) from None
            raise WorkbenchError(
                f"the task board refused the request (SQLSTATE {exc.sqlstate or 'unknown'})"
            ) from None


_FACTS_TABLE = re.compile(r"\bruntime_facts\b")


class PgRuntimeFactsStore(RuntimeFactsStore):
    """The runtime facts on `loop.runtime_facts` (spec 0041), with its own connection. Appending is one transaction; the
    schema's trigger refuses an UPDATE, DELETE or TRUNCATE, and its unique index refuses a second fact superseding the
    same one, even from two writers at once (WorkbenchConflict). Errors name only the SQLSTATE."""

    def __init__(self, dsn: str, *, env_name: str = DSN_ENV, clock: Callable[[], datetime.datetime] | None = None) -> None:
        super().__init__(clock or utc_now)
        try:
            check_dsn(dsn, env_name)
        except CheckpointError as exc:
            raise WorkbenchError(str(exc)) from None
        self._env_name = env_name
        self._lock = threading.RLock()
        self._depth = 0
        try:
            self._db = psycopg.connect(
                dsn, autocommit=True, connect_timeout=CONNECT_TIMEOUT, application_name="loop-engine",
                row_factory=dict_row,
            )
        except psycopg.Error:
            raise WorkbenchError(UNREACHABLE) from None
        try:
            found = self._run(lambda: self._db.execute(
                "SELECT to_regclass('loop.runtime_facts') IS NOT NULL AS ok").fetchone())
            if not found or not found["ok"]:
                raise WorkbenchError("the database has no loop.runtime_facts: apply sql/loop_schema.sql first")
        except BaseException:
            self.close()
            raise

    @classmethod
    def from_env(cls, env_name: str = DSN_ENV, environ: Mapping[str, str] | None = None) -> PgRuntimeFactsStore:
        env = os.environ if environ is None else environ
        dsn = env.get(env_name, "")
        if not dsn:
            raise WorkbenchError(f"{env_name} is not set")
        return cls(dsn, env_name=env_name)

    def __repr__(self) -> str:
        return f"PgRuntimeFactsStore(dsn=<from {self._env_name}>)"

    def close(self) -> None:
        with contextlib.suppress(psycopg.Error):
            self._db.close()

    @staticmethod
    def _sql(sql: str) -> str:
        return _FACTS_TABLE.sub("loop.runtime_facts", sql).replace("?", "%s")

    @contextlib.contextmanager
    def _tx(self) -> Iterator[None]:
        """One transaction; a nested call joins the outer one."""
        with self._lock:
            if self._depth:
                self._depth += 1
                try:
                    yield
                finally:
                    self._depth -= 1
                return
            tx = self._run(lambda: self._db.transaction())
            self._run(tx.__enter__)
            self._depth = 1
            try:
                yield
            except BaseException as exc:
                self._depth = 0
                with contextlib.suppress(psycopg.Error, psycopg.Rollback):
                    tx.__exit__(type(exc), exc, exc.__traceback__)
                raise
            self._depth = 0
            self._run(lambda: tx.__exit__(None, None, None))

    def _rows(self, sql: str, params: tuple) -> list[dict]:
        return self._run(lambda: self._db.execute(self._sql(sql), params).fetchall())

    def _insert(self, values: tuple, *, ignore: bool) -> int:
        conflict = " ON CONFLICT (fact_id) DO NOTHING" if ignore else ""
        return self._run(lambda: self._db.execute(
            f"INSERT INTO loop.runtime_facts ({', '.join(FACT_COLUMNS)}) VALUES ({', '.join(['%s'] * len(FACT_COLUMNS))})"
            + conflict, values).rowcount)

    def _run(self, work: Callable[[], Any]) -> Any:
        try:
            with self._lock:
                return work()
        except psycopg.errors.UniqueViolation:
            raise WorkbenchConflict("the fact is already superseded; supersede the fact that replaced it") from None
        except (psycopg.errors.CheckViolation, psycopg.errors.ForeignKeyViolation):
            raise WorkbenchInvalid("the store refused a value (a CHECK or a reference)") from None
        except psycopg.Error as exc:
            if self._db.closed or (isinstance(exc, psycopg.OperationalError) and exc.sqlstate is None):
                raise WorkbenchError(UNREACHABLE) from None
            raise WorkbenchError(
                f"the runtime facts refused the request (SQLSTATE {exc.sqlstate or 'unknown'})"
            ) from None


_SIGNAL_TABLES = re.compile(r"(?<!\.)\b(signal_sources|signals)\b")

PG_SIGNALS_DDL = """
SELECT pg_advisory_xact_lock(1819242352);
CREATE SCHEMA IF NOT EXISTS loop;

CREATE TABLE IF NOT EXISTS loop.signal_sources (
  source_id       TEXT PRIMARY KEY CHECK (source_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  kind            TEXT NOT NULL CHECK (kind IN ('rss', 'atom', 'arxiv', 'hf_papers', 'github_releases')),
  url             TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 1024),
  category        TEXT NOT NULL CHECK (category ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  etag            TEXT,
  last_fetched_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS loop.signals (
  signal_id       TEXT PRIMARY KEY CHECK (signal_id ~ '^[a-z0-9][a-z0-9._-]{1,63}$'),
  source_id       TEXT NOT NULL CHECK (source_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  canonical_url   TEXT NOT NULL CHECK (length(canonical_url) BETWEEN 1 AND 1024),
  title           TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 512),
  url             TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 1024),
  published_at    TEXT CHECK (published_at IS NULL OR length(published_at) <= 64),
  summary         TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 4000),
  authors_json    TEXT NOT NULL DEFAULT '[]',
  category        TEXT NOT NULL CHECK (category ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  topics_json     TEXT NOT NULL DEFAULT '[]',
  entities_json   TEXT NOT NULL DEFAULT '[]',
  relevance_score DOUBLE PRECISION CHECK (relevance_score IS NULL OR (relevance_score >= 0.0 AND relevance_score <= 1.0)),
  status          TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'saved', 'dismissed', 'promoted')),
  depends_on_json TEXT NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(depends_on_json::jsonb) = 'array'),
  done_gate       TEXT NOT NULL DEFAULT '' CHECK (length(done_gate) <= 240),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_id, canonical_url)
);

ALTER TABLE loop.signals
  ADD COLUMN IF NOT EXISTS depends_on_json TEXT NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(depends_on_json::jsonb) = 'array'),
  ADD COLUMN IF NOT EXISTS done_gate TEXT NOT NULL DEFAULT ''
    CHECK (length(done_gate) <= 240);

CREATE INDEX IF NOT EXISTS signals_status_created_idx ON loop.signals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS signals_category_created_idx ON loop.signals (category, created_at DESC);
CREATE INDEX IF NOT EXISTS signals_source_created_idx ON loop.signals (source_id, created_at DESC);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'facts_reader') THEN
    GRANT SELECT ON loop.signal_sources, loop.signals TO facts_reader;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'facts_loader') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON loop.signal_sources, loop.signals TO facts_loader;
  END IF;
END
$$;
"""

PG_SIGNALS_DAG_MIGRATION_DDL = """
SELECT pg_advisory_xact_lock(1819242352);
ALTER TABLE loop.signals
  ADD COLUMN IF NOT EXISTS depends_on_json TEXT NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(depends_on_json::jsonb) = 'array'),
  ADD COLUMN IF NOT EXISTS done_gate TEXT NOT NULL DEFAULT ''
    CHECK (length(done_gate) <= 240);
"""


class PgSignalStore(SignalStore):
    """Research & Signal Radar store on PostgreSQL 16 (`loop.signal_sources` and `loop.signals`).

    Uses parameterized SQL exclusively (`%s` bound parameters) and never echoes the DSN or driver error text.
    """

    def __init__(
        self,
        dsn: str,
        *,
        env_name: str = DSN_ENV,
        clock: Callable[[], datetime.datetime] | None = None,
        seed_defaults: bool = True,
        create_tables: bool = True,
    ) -> None:
        super().__init__(clock or utc_now)
        try:
            check_dsn(dsn, env_name)
        except CheckpointError as exc:
            raise WorkbenchError(str(exc)) from None
        self._env_name = env_name
        self._lock = threading.RLock()
        self._depth = 0
        try:
            self._db = psycopg.connect(
                dsn,
                autocommit=True,
                connect_timeout=CONNECT_TIMEOUT,
                application_name="loop-engine",
                row_factory=dict_row,
            )
        except psycopg.Error:
            raise WorkbenchError(UNREACHABLE) from None
        try:
            found = self._run(
                lambda: self._db.execute(
                    "SELECT to_regclass('loop.signal_sources') IS NOT NULL"
                    " AND to_regclass('loop.signals') IS NOT NULL AS ok"
                ).fetchone()
            )
            if not found or not found["ok"]:
                if not create_tables:
                    raise WorkbenchError("the database has no loop.signal_* tables")
                self.ensure_schema()
            else:
                cols = self._run(
                    lambda: self._db.execute(
                        "SELECT column_name FROM information_schema.columns"
                        " WHERE table_schema = 'loop' AND table_name = 'signals'"
                    ).fetchall()
                )
                have = {r["column_name"] for r in cols}
                if not {"depends_on_json", "done_gate"}.issubset(have):
                    if not create_tables:
                        raise WorkbenchError("loop.signals is missing depends_on_json/done_gate columns")

                    def _upgrade_signals_dag() -> None:
                        with self._db.transaction():
                            self._db.execute(PG_SIGNALS_DAG_MIGRATION_DDL)

                    self._run(_upgrade_signals_dag)
            if seed_defaults:
                self.seed_default_sources()
        except BaseException:
            self.close()
            raise

    @classmethod
    def from_env(
        cls,
        env_name: str = DSN_ENV,
        environ: Mapping[str, str] | None = None,
        *,
        seed_defaults: bool = True,
        create_tables: bool = True,
    ) -> PgSignalStore:
        env = os.environ if environ is None else environ
        dsn = env.get(env_name, "")
        if not dsn:
            raise WorkbenchError(f"{env_name} is not set")
        return cls(dsn, env_name=env_name, seed_defaults=seed_defaults, create_tables=create_tables)

    def ensure_schema(self) -> None:
        """Idempotently ensure `loop.signal_sources` and `loop.signals` exist in one advisory-locked transaction."""
        def apply_ddl() -> None:
            with self._db.transaction():
                self._db.execute(PG_SIGNALS_DDL)

        self._run(apply_ddl)

    def __repr__(self) -> str:
        return f"PgSignalStore(dsn=<from {self._env_name}>)"

    def close(self) -> None:
        with contextlib.suppress(psycopg.Error):
            self._db.close()

    def _param(self, value: Any) -> Any:
        return value

    def _lock_sources_cap(self) -> None:
        """Serialize `SOURCES_MAX` count+insert across concurrent PostgreSQL connections."""
        self._run(lambda: self._db.execute("SELECT pg_advisory_xact_lock(hashtext('loop.signal_sources.cap'))"))

    @staticmethod
    def _sql(sql: str) -> str:
        return _SIGNAL_TABLES.sub(r"loop.\1", sql).replace("?", "%s")

    @contextlib.contextmanager
    def _tx(self) -> Iterator[None]:
        with self._lock:
            if self._depth:
                self._depth += 1
                try:
                    yield
                finally:
                    self._depth -= 1
                return
            tx = self._run(lambda: self._db.transaction())
            self._run(tx.__enter__)
            self._depth = 1
            try:
                yield
            except BaseException as exc:
                self._depth = 0
                with contextlib.suppress(psycopg.Error, psycopg.Rollback):
                    tx.__exit__(type(exc), exc, exc.__traceback__)
                raise
            self._depth = 0
            self._run(lambda: tx.__exit__(None, None, None))

    def _rows(self, sql: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
        return self._run(lambda: self._db.execute(self._sql(sql), params).fetchall())

    def _write(self, sql: str, params: tuple[Any, ...]) -> int:
        cur = self._run(lambda: self._db.execute(self._sql(sql), params))
        return int(cur.rowcount if cur.rowcount is not None and cur.rowcount >= 0 else 0)

    def _run(self, work: Callable[[], Any]) -> Any:
        try:
            with self._lock:
                return work()
        except psycopg.errors.UniqueViolation:
            raise WorkbenchConflict("the id or URL is already present") from None
        except (psycopg.errors.CheckViolation, psycopg.errors.ForeignKeyViolation):
            raise WorkbenchInvalid("the signal store refused a value (a CHECK or a reference)") from None
        except psycopg.Error as exc:
            if self._db.closed or (isinstance(exc, psycopg.OperationalError) and exc.sqlstate is None):
                raise WorkbenchError(UNREACHABLE) from None
            raise WorkbenchError(
                f"the signal store refused the request (SQLSTATE {exc.sqlstate or 'unknown'})"
            ) from None


_SYNERGY_TABLES = re.compile(
    r"(?<!\.)\b(workspace_leases|workspace_lease_events|handoff_packets|minted_ids|synergy_sequences)\b"
)

PG_SYNERGY_DDL = """
SELECT pg_advisory_xact_lock(hashtext('loop.synergy.ddl'));
CREATE SCHEMA IF NOT EXISTS loop;

CREATE TABLE IF NOT EXISTS loop.workspace_leases (
  lease_id        TEXT PRIMARY KEY CHECK (lease_id ~ '^ls-[0-9a-f]{16}$'),
  fencing_token   BIGINT NOT NULL UNIQUE CHECK (fencing_token >= 1),
  task_id         TEXT,
  run_id          TEXT,
  holder_actor    TEXT NOT NULL CHECK (length(holder_actor) BETWEEN 1 AND 128),
  host_label      TEXT NOT NULL CHECK (length(host_label) BETWEEN 1 AND 64),
  repo            TEXT NOT NULL CHECK (length(repo) BETWEEN 1 AND 201),
  branch          TEXT NOT NULL CHECK (length(branch) BETWEEN 1 AND 200),
  worktree_id     TEXT,
  path_globs_json TEXT NOT NULL,
  mode            TEXT NOT NULL CHECK (mode IN ('exclusive_write', 'read_verify')),
  ttl_seconds     INTEGER NOT NULL CHECK (ttl_seconds BETWEEN 300 AND 7200),
  force_reason    TEXT,
  expires_at      TIMESTAMPTZ NOT NULL,
  heartbeat_at    TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (NOT (mode = 'exclusive_write' AND branch IN ('main', 'master')))
);
CREATE INDEX IF NOT EXISTS workspace_leases_repo_branch_idx ON loop.workspace_leases (repo, branch);
CREATE INDEX IF NOT EXISTS workspace_leases_expires_idx ON loop.workspace_leases (expires_at);

CREATE TABLE IF NOT EXISTS loop.workspace_lease_events (
  event_id    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('acquired', 'heartbeat', 'downgraded', 'released', 'reclaimed',
                                            'collision_override')),
  lease_id    TEXT NOT NULL,
  actor       TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workspace_lease_events_lease_idx ON loop.workspace_lease_events (lease_id, event_id);

CREATE TABLE IF NOT EXISTS loop.handoff_packets (
  handoff_id           TEXT PRIMARY KEY CHECK (handoff_id ~ '^hp-[0-9a-f]{16}$'),
  task_id              TEXT NOT NULL,
  task_version         BIGINT,
  thread_id            TEXT,
  from_actor           TEXT NOT NULL,
  to_agent             TEXT NOT NULL,
  repo                 TEXT NOT NULL,
  branch               TEXT NOT NULL,
  base_sha             TEXT NOT NULL CHECK (base_sha ~ '^[0-9a-f]{40}$'),
  head_sha             TEXT NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  changed_files_json   TEXT NOT NULL DEFAULT '[]',
  diff_sha256          TEXT NOT NULL CHECK (diff_sha256 ~ '^[0-9a-f]{64}$'),
  check_command        TEXT NOT NULL,
  check_receipt_sha256 TEXT CHECK (check_receipt_sha256 IS NULL OR check_receipt_sha256 ~ '^[0-9a-f]{64}$'),
  next_action          TEXT NOT NULL CHECK (next_action IN ('build', 'verify', 'approve', 'merge')),
  summary_md           TEXT NOT NULL DEFAULT '' CHECK (length(summary_md) <= 4000),
  lease_id             TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS handoff_packets_task_idx ON loop.handoff_packets (task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS handoff_packets_agent_idx ON loop.handoff_packets (to_agent, created_at DESC);

CREATE TABLE IF NOT EXISTS loop.minted_ids (
  namespace  TEXT NOT NULL CHECK (namespace IN ('note_id', 'spec_id', 'decision_id')),
  scope      TEXT NOT NULL DEFAULT '',
  minted_id  TEXT NOT NULL,
  actor      TEXT NOT NULL,
  task_id    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (namespace, scope, minted_id)
);

CREATE TABLE IF NOT EXISTS loop.synergy_sequences (
  name  TEXT PRIMARY KEY,
  value BIGINT NOT NULL
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'facts_reader') THEN
    GRANT SELECT ON loop.workspace_leases, loop.workspace_lease_events, loop.handoff_packets, loop.minted_ids,
      loop.synergy_sequences TO facts_reader;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'facts_loader') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON loop.workspace_leases, loop.workspace_lease_events, loop.handoff_packets,
      loop.minted_ids, loop.synergy_sequences TO facts_loader;
  END IF;
END
$$;
"""


class PgSynergyStore(SynergyStore):
    """Spec 0082's synergy store on PostgreSQL 16 (`loop.workspace_leases`, `loop.workspace_lease_events`,
    `loop.handoff_packets`, `loop.minted_ids`, `loop.synergy_sequences`).

    Each check-then-write takes `pg_advisory_xact_lock(hashtext('loop.synergy.<name>'))` inside its transaction, so
    concurrent loop-engine replicas serialize lease conflicts and id mints. Parameterized SQL only; never echoes the
    DSN or driver text.
    """

    def __init__(
        self,
        dsn: str,
        *,
        env_name: str = DSN_ENV,
        clock: Callable[[], datetime.datetime] | None = None,
        create_tables: bool = True,
    ) -> None:
        super().__init__(clock or utc_now)
        try:
            check_dsn(dsn, env_name)
        except CheckpointError as exc:
            raise WorkbenchError(str(exc)) from None
        self._env_name = env_name
        self._lock = threading.RLock()
        self._depth = 0
        try:
            self._db = psycopg.connect(
                dsn,
                autocommit=True,
                connect_timeout=CONNECT_TIMEOUT,
                application_name="loop-engine",
                row_factory=dict_row,
            )
        except psycopg.Error:
            raise WorkbenchError(UNREACHABLE) from None
        try:
            found = self._run(
                lambda: self._db.execute(
                    "SELECT to_regclass('loop.workspace_leases') IS NOT NULL"
                    " AND to_regclass('loop.workspace_lease_events') IS NOT NULL"
                    " AND to_regclass('loop.handoff_packets') IS NOT NULL"
                    " AND to_regclass('loop.minted_ids') IS NOT NULL"
                    " AND to_regclass('loop.synergy_sequences') IS NOT NULL AS ok"
                ).fetchone()
            )
            if not found or not found["ok"]:
                if not create_tables:
                    raise WorkbenchError("the database has no loop.workspace_leases / handoff_packets / minted_ids")
                self.ensure_schema()
        except BaseException:
            self.close()
            raise

    @classmethod
    def from_env(cls, env_name: str = DSN_ENV, environ: Mapping[str, str] | None = None) -> PgSynergyStore:
        env = os.environ if environ is None else environ
        dsn = env.get(env_name, "")
        if not dsn:
            raise WorkbenchError(f"{env_name} is not set")
        return cls(dsn, env_name=env_name)

    def ensure_schema(self) -> None:
        """Idempotently ensure the five synergy tables exist in one advisory-locked transaction."""
        def apply_ddl() -> None:
            with self._db.transaction():
                self._db.execute(PG_SYNERGY_DDL)

        self._run(apply_ddl)

    def __repr__(self) -> str:
        return f"PgSynergyStore(dsn=<from {self._env_name}>)"

    def close(self) -> None:
        with contextlib.suppress(psycopg.Error):
            self._db.close()

    def _lock_synergy(self, name: str) -> None:
        self._run(lambda: self._db.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"loop.synergy.{name}",)))

    @staticmethod
    def _sql(sql: str) -> str:
        return _SYNERGY_TABLES.sub(r"loop.\1", sql).replace("?", "%s")

    @contextlib.contextmanager
    def _tx(self) -> Iterator[None]:
        with self._lock:
            if self._depth:
                self._depth += 1
                try:
                    yield
                finally:
                    self._depth -= 1
                return
            tx = self._run(lambda: self._db.transaction())
            self._run(tx.__enter__)
            self._depth = 1
            try:
                yield
            except BaseException as exc:
                self._depth = 0
                with contextlib.suppress(psycopg.Error, psycopg.Rollback):
                    tx.__exit__(type(exc), exc, exc.__traceback__)
                raise
            self._depth = 0
            self._run(lambda: tx.__exit__(None, None, None))

    def _rows(self, sql: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
        return self._run(lambda: self._db.execute(self._sql(sql), params).fetchall())

    def _write(self, sql: str, params: tuple[Any, ...]) -> int:
        cur = self._run(lambda: self._db.execute(self._sql(sql), params))
        return int(cur.rowcount if cur.rowcount is not None and cur.rowcount >= 0 else 0)

    def _run(self, work: Callable[[], Any]) -> Any:
        try:
            with self._lock:
                return work()
        except psycopg.errors.UniqueViolation:
            raise WorkbenchConflict("the id is already present") from None
        except (psycopg.errors.CheckViolation, psycopg.errors.ForeignKeyViolation):
            raise WorkbenchInvalid("the synergy store refused a value (a CHECK or a reference)") from None
        except psycopg.Error as exc:
            if self._db.closed or (isinstance(exc, psycopg.OperationalError) and exc.sqlstate is None):
                raise WorkbenchError(UNREACHABLE) from None
            raise WorkbenchError(
                f"the synergy store refused the request (SQLSTATE {exc.sqlstate or 'unknown'})"
            ) from None
