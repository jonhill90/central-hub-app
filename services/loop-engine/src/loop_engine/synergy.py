"""Zero-collision multi-agent synergy store (spec 0082): leases, handoff packets and minted ids in one database.

`SynergyStore` joins the three seams' rules (`leases.LeaseMixin`, `handoffs.HandoffMixin`,
`synergy_ids.IdMintMixin`) over five hooks a concrete store supplies: `_tx`, `_rows`, `_write`, `_param`, `close`,
plus `_lock_synergy` (a no-op under SQLite's `BEGIN IMMEDIATE`; `pg_advisory_xact_lock` in PostgreSQL).

Standard library only (`PgSynergyStore` lives in `pg_checkpoint.py`, the only module importing `psycopg`).
"""

from __future__ import annotations

import contextlib
import datetime
import json
import sqlite3
import threading
from typing import Any, Callable, Iterator, Mapping

from .handoffs import HandoffMixin
from .leases import LeaseMixin
from .policy_gate import utc_now
from .synergy_ids import IdMintMixin
from .workbench import WorkbenchConflict, WorkbenchError, WorkbenchInvalid

SYNERGY_TABLES = ("workspace_leases", "workspace_lease_events", "handoff_packets", "minted_ids", "synergy_sequences")

SQLITE_SYNERGY_DDL = """
CREATE TABLE IF NOT EXISTS workspace_leases (
    lease_id        TEXT PRIMARY KEY CHECK (length(lease_id) = 19 AND lease_id GLOB 'ls-[0-9a-f]*'),
    fencing_token   INTEGER NOT NULL UNIQUE CHECK (fencing_token >= 1),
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
    expires_at      TEXT NOT NULL,
    heartbeat_at    TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    CHECK (NOT (mode = 'exclusive_write' AND branch IN ('main', 'master')))
);
CREATE INDEX IF NOT EXISTS workspace_leases_repo_branch_idx ON workspace_leases (repo, branch);
CREATE INDEX IF NOT EXISTS workspace_leases_expires_idx ON workspace_leases (expires_at);

CREATE TABLE IF NOT EXISTS workspace_lease_events (
    event_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL CHECK (kind IN ('acquired', 'heartbeat', 'downgraded', 'released', 'reclaimed',
                                              'collision_override')),
    lease_id    TEXT NOT NULL,
    actor       TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workspace_lease_events_lease_idx ON workspace_lease_events (lease_id, event_id);

CREATE TABLE IF NOT EXISTS handoff_packets (
    handoff_id           TEXT PRIMARY KEY CHECK (length(handoff_id) = 19 AND handoff_id GLOB 'hp-[0-9a-f]*'),
    task_id              TEXT NOT NULL,
    task_version         INTEGER,
    thread_id            TEXT,
    from_actor           TEXT NOT NULL,
    to_agent             TEXT NOT NULL,
    repo                 TEXT NOT NULL,
    branch               TEXT NOT NULL,
    base_sha             TEXT NOT NULL CHECK (length(base_sha) = 40),
    head_sha             TEXT NOT NULL CHECK (length(head_sha) = 40),
    changed_files_json   TEXT NOT NULL DEFAULT '[]',
    diff_sha256          TEXT NOT NULL CHECK (length(diff_sha256) = 64),
    check_command        TEXT NOT NULL,
    check_receipt_sha256 TEXT CHECK (check_receipt_sha256 IS NULL OR length(check_receipt_sha256) = 64),
    next_action          TEXT NOT NULL CHECK (next_action IN ('build', 'verify', 'approve', 'merge')),
    summary_md           TEXT NOT NULL DEFAULT '' CHECK (length(summary_md) <= 4000),
    lease_id             TEXT,
    created_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS handoff_packets_task_idx ON handoff_packets (task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS handoff_packets_agent_idx ON handoff_packets (to_agent, created_at DESC);

CREATE TABLE IF NOT EXISTS minted_ids (
    namespace  TEXT NOT NULL CHECK (namespace IN ('note_id', 'spec_id', 'decision_id')),
    scope      TEXT NOT NULL DEFAULT '',
    minted_id  TEXT NOT NULL,
    actor      TEXT NOT NULL,
    task_id    TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (namespace, scope, minted_id)
);

CREATE TABLE IF NOT EXISTS synergy_sequences (
    name  TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);
"""


class SynergyStore(LeaseMixin, HandoffMixin, IdMintMixin):
    """Shared rules for the SQLite and PostgreSQL synergy stores."""

    def __init__(self, clock: Callable[[], datetime.datetime] = utc_now) -> None:
        self._clock = clock

    def __enter__(self) -> SynergyStore:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:  # pragma: no cover
        raise NotImplementedError

    def _now(self) -> datetime.datetime:
        now = self._clock()
        if now.tzinfo is None:
            return now.replace(tzinfo=datetime.timezone.utc)
        return now.astimezone(datetime.timezone.utc)

    def _next_sequence(self, name: str) -> int:
        """The next value of a named monotonic sequence; call inside `_tx()` after `_lock_synergy`."""
        if self._write("UPDATE synergy_sequences SET value = value + 1 WHERE name = ?", (name,)) == 0:
            self._write("INSERT INTO synergy_sequences (name, value) VALUES (?, 1)", (name,))
        return int(self._rows("SELECT value FROM synergy_sequences WHERE name = ?", (name,))[0]["value"])

    def _event(self, kind: str, lease_id: str, actor: str, detail: Mapping[str, Any]) -> None:
        self._write(
            "INSERT INTO workspace_lease_events (kind, lease_id, actor, detail_json, created_at) VALUES (?, ?, ?, ?, ?)",
            (kind, lease_id, actor, json.dumps(dict(detail), sort_keys=True), self._now()))

    def lease_events(self, lease_id: str) -> list[dict[str, Any]]:
        rows = self._rows(
            "SELECT kind, lease_id, actor, detail_json FROM workspace_lease_events WHERE lease_id = ? ORDER BY event_id",
            (lease_id,))
        return [{"kind": r["kind"], "lease_id": r["lease_id"], "actor": r["actor"],
                 "detail": json.loads(r["detail_json"] or "{}")} for r in rows]

    # --- concrete store hooks --------------------------------------------------------------------------------------

    def _tx(self) -> Any:  # pragma: no cover
        raise NotImplementedError

    def _rows(self, sql: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:  # pragma: no cover
        raise NotImplementedError

    def _write(self, sql: str, params: tuple[Any, ...]) -> int:  # pragma: no cover
        raise NotImplementedError

    def _lock_synergy(self, name: str) -> None:
        """Serialize a check-then-write inside `_tx()` (a no-op in SQLite, whose `BEGIN IMMEDIATE` already does)."""
        return None


class SqliteSynergyStore(SynergyStore):
    """`SynergyStore` on SQLite 3 (WAL for files, `:memory:` for unit tests)."""

    def __init__(self, path: str = ":memory:", *, clock: Callable[[], datetime.datetime] = utc_now) -> None:
        super().__init__(clock)
        self.path = path
        self._lock = threading.RLock()
        self._depth = 0
        try:
            self._db = sqlite3.connect(path, isolation_level=None, check_same_thread=False, timeout=10.0)
            self._db.row_factory = sqlite3.Row
            self._db.execute("PRAGMA busy_timeout=10000")
            if path != ":memory:":
                self._db.execute("PRAGMA journal_mode=WAL")
            self._db.executescript(SQLITE_SYNERGY_DDL)
        except sqlite3.Error as exc:
            raise WorkbenchError(f"cannot open SQLite synergy store ({exc.__class__.__name__})") from None

    def __repr__(self) -> str:
        return f"SqliteSynergyStore({self.path!r})"

    def close(self) -> None:
        with contextlib.suppress(sqlite3.Error):
            self._db.close()

    @staticmethod
    def _param(value: Any) -> Any:
        if isinstance(value, bool):
            return 1 if value else 0
        if isinstance(value, datetime.datetime):
            dt = value if value.tzinfo is not None else value.replace(tzinfo=datetime.timezone.utc)
            return dt.astimezone(datetime.timezone.utc).isoformat(timespec="microseconds")
        return value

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
            self._run(lambda: self._db.execute("BEGIN IMMEDIATE"))
            self._depth = 1
            try:
                yield
            except BaseException:
                self._depth = 0
                with contextlib.suppress(sqlite3.Error):
                    self._db.execute("ROLLBACK")
                raise
            self._depth = 0
            self._run(lambda: self._db.execute("COMMIT"))

    def _rows(self, sql: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
        bound = tuple(self._param(p) for p in params)
        return [dict(r) for r in self._run(lambda: self._db.execute(sql, bound).fetchall())]

    def _write(self, sql: str, params: tuple[Any, ...]) -> int:
        bound = tuple(self._param(p) for p in params)
        cur = self._run(lambda: self._db.execute(sql, bound))
        return int(cur.rowcount if cur.rowcount is not None and cur.rowcount >= 0 else 0)

    def _run(self, work: Callable[[], Any]) -> Any:
        try:
            with self._lock:
                return work()
        except sqlite3.IntegrityError as exc:
            msg = str(exc).lower()
            if "unique" in msg or "primary key" in msg:
                raise WorkbenchConflict("the id is already present") from None
            raise WorkbenchInvalid("the synergy store refused a value") from None
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the synergy store failed ({exc.__class__.__name__})") from None


__all__ = ["SQLITE_SYNERGY_DDL", "SYNERGY_TABLES", "SqliteSynergyStore", "SynergyStore"]
