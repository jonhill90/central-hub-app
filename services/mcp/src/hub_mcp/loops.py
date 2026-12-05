"""Read-only reads of loop-engine's run checkpoints: the tools loop_runs and loop_run_detail (spec 0021).

loop-engine writes its runs to PostgreSQL's schema `loop` (`loop.runs`, `loop.steps`, `loop.events`), or to a SQLite
file with the same tables unqualified. This module reads those tables with its own fixed statements and never
imports loop-engine (AGENTS.md rule 9): the columns are the contract. The store is

- the SQLite file in HUB_MCP_LOOP_DB, opened as graph.py opens its file (mode=ro, query_only, trusted_schema off); or
- the PostgreSQL database in HUB_MCP_GRAPH_DSN, through graph_pg.py's read-only connection (default_transaction_
  read_only, a 5-second statement_timeout and connect_timeout, BEGIN READ ONLY, rolled back and closed), so the same
  facts-db that holds the fact graph answers once schema `loop` is applied there.

Both set is refused. Every caller value is a bound parameter. A store that is not configured, cannot be reached,
or has no schema `loop` yet is not an error: the answer is `{"available": false, "reason": <code>}`, the code from
a fixed set (REASONS), never built from a path, a DSN or a driver's text. Only a bad argument raises ValueError.
"""

from __future__ import annotations

import datetime
import hashlib
import json
import os
import re
import sqlite3
import urllib.parse

from hub_mcp import graph

LOOP_DB_ENV = "HUB_MCP_LOOP_DB"
RUN_STATUSES = ("RUNNING", "PAUSED_ASK", "DELIVERED", "ABORTED", "FAILED", "UNKNOWN")
RUN_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
LIMIT_MAX = 50
DETAIL_MAX = 100
TABLES = ("runs", "steps", "events")

NOT_CONFIGURED = "not_configured"
MISCONFIGURED = "loop_store_misconfigured"
UNREACHABLE = "loop_store_unreachable"
STORE_ERROR = "loop_store_error"
SCHEMA_UNAVAILABLE = "loop_schema_unavailable"
SCHEMA_UNREADABLE = "loop_schema_unreadable"
TIMEOUT = "loop_store_timeout"
RUN_NOT_FOUND = "run_not_found"
REASONS = frozenset({NOT_CONFIGURED, MISCONFIGURED, UNREACHABLE, STORE_ERROR, SCHEMA_UNAVAILABLE, SCHEMA_UNREADABLE,
                     TIMEOUT, RUN_NOT_FOUND})

RUN_COLUMNS = ("run_id", "graph_id", "status", "final_node", "receipt_sha256", "created_at", "updated_at")
STEP_COLUMNS = ("seq", "step_index", "node_id", "round_num", "status", "verdict", "reviewed_diff_sha256",
                "receipt_sha256", "tokens_in", "tokens_out", "next_node", "created_at")
EVENT_COLUMNS = ("event_id", "kind", "node_id", "step_index", "body", "created_at")
RECEIPT_KEYS = ("format", "status", "final_node", "outcome", "graph", "graph_sha256", "inputs_sha256",
                "reviewed_diff_sha256", "total_tokens_in", "total_tokens_out", "rounds", "error")

# Each statement once, in a neutral form: {p} the table prefix, {t} a text parameter, {i} an integer one, {c} a
# byte-order collation for PostgreSQL (SQLite already compares bytes).
_STATEMENTS = {
    "list": "SELECT " + ", ".join(RUN_COLUMNS) + " FROM {p}runs WHERE ({t} IS NULL OR status{c} = {t})"
            " ORDER BY updated_at DESC, run_id{c} LIMIT {i}",
    "run": "SELECT " + ", ".join(RUN_COLUMNS) + ", graph_sha256, receipt FROM {p}runs WHERE run_id{c} = {t}",
    "steps_total": "SELECT COUNT(*) FROM {p}steps WHERE run_id{c} = {t}",
    "steps": "SELECT " + ", ".join(STEP_COLUMNS) + " FROM (SELECT " + ", ".join(STEP_COLUMNS)
             + " FROM {p}steps WHERE run_id{c} = {t} ORDER BY seq DESC LIMIT {i}) AS s ORDER BY seq",
    "events_total": "SELECT COUNT(*) FROM {p}events WHERE run_id{c} = {t}",
    "events": "SELECT " + ", ".join(EVENT_COLUMNS) + " FROM (SELECT " + ", ".join(EVENT_COLUMNS)
              + " FROM {p}events WHERE run_id{c} = {t} ORDER BY event_id DESC LIMIT {i}) AS e ORDER BY event_id",
}
SQLITE_SQL = {k: v.format(p="", t="?", i="?", c="") for k, v in _STATEMENTS.items()}
PG_SQL = {k: v.format(p="loop.", t="%s::text", i="%s::integer", c=' COLLATE "C"') for k, v in _STATEMENTS.items()}
# Whether the three tables exist, from the catalogs every role may read; a role without USAGE on schema loop still
# gets an answer here, and is told loop_schema_unreadable when it then reads a table.
PG_TABLES_SQL = (
    "SELECT c.relname::text FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace"
    " WHERE n.nspname = 'loop' AND c.relkind IN ('r', 'p', 'v') AND c.relname = ANY(%s::text[])"
)
SQLITE_TABLES_SQL = "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name IN (SELECT value FROM json_each(?))"


class _Absent(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _absent(reason: str) -> dict:
    return {"available": False, "reason": reason}


def _time(value: object) -> str | None:
    """A stored time (SQLite's ISO 8601 text or PostgreSQL's timestamptz) as UTC ISO 8601 with microseconds."""
    if isinstance(value, str):
        try:
            value = datetime.datetime.fromisoformat(value)
        except ValueError:
            return None
    if not isinstance(value, datetime.datetime) or value.tzinfo is None:
        return None
    return value.astimezone(datetime.timezone.utc).isoformat(timespec="microseconds")


def _json(value: object) -> object:
    """A JSON column: PostgreSQL's jsonb arrives decoded, SQLite's as text."""
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return None
    return value


def _store() -> str:
    """"sqlite", "postgres", or raise _Absent: neither is set, or both."""
    db = os.environ.get(LOOP_DB_ENV, "").strip()
    dsn = os.environ.get(graph.GRAPH_DSN_ENV, "").strip()
    if db and dsn:
        raise _Absent(MISCONFIGURED)
    if db:
        return "sqlite"
    if dsn:
        return "postgres"
    raise _Absent(NOT_CONFIGURED)


def _read_sqlite(fn, tables: tuple[str, ...] = TABLES, statements: dict = SQLITE_SQL):
    path = os.environ[LOOP_DB_ENV].strip()
    if not os.path.isfile(path):
        raise _Absent(UNREACHABLE)
    uri = "file:" + urllib.parse.quote(os.path.abspath(path)) + "?mode=ro"
    try:
        con = sqlite3.connect(uri, uri=True, timeout=5)
    except sqlite3.Error:
        raise _Absent(UNREACHABLE) from None
    try:
        con.execute("PRAGMA query_only = ON")
        con.execute("PRAGMA trusted_schema = OFF")
        found = {r[0] for r in con.execute(SQLITE_TABLES_SQL, (json.dumps(list(tables)),))}
        if found != set(tables):
            raise _Absent(SCHEMA_UNAVAILABLE)
        return fn(con, statements)
    except sqlite3.Error:
        raise _Absent(STORE_ERROR) from None
    finally:
        con.close()


def _read_pg(fn, tables: tuple[str, ...] = TABLES, statements: dict = PG_SQL):
    from hub_mcp import graph_pg  # psycopg is imported only when a DSN is set

    def run(con, _statements):
        found = {r[0] for r in con.execute(PG_TABLES_SQL, (list(tables),))}
        if found != set(tables):
            raise _Absent(SCHEMA_UNAVAILABLE)
        return fn(con, statements)

    try:
        return graph_pg.read(os.environ[graph.GRAPH_DSN_ENV].strip(), run, check=None)
    except graph_pg.ReadError as exc:
        if exc.sqlstate == "42501":
            raise _Absent(SCHEMA_UNREADABLE) from None
        if exc.sqlstate == "57014":
            raise _Absent(TIMEOUT) from None
        raise _Absent(UNREACHABLE if str(exc) == graph_pg.UNREACHABLE else STORE_ERROR) from None
    except ValueError:  # graph_pg.check_dsn: not a connection string, or one holding a password or options
        raise _Absent(MISCONFIGURED) from None


def _read(fn, tables: tuple[str, ...] = TABLES, statements: tuple[dict, dict] = (SQLITE_SQL, PG_SQL)) -> dict:
    """fn(con, statements) on the configured store once `tables` are there, with that store's form of `statements`
    (SQLite's, PostgreSQL's), or the absent answer; never raises for the store's state."""
    try:
        store = _store()
        if store == "sqlite":
            out = _read_sqlite(fn, tables, statements[0])
        else:
            out = _read_pg(fn, tables, statements[1])
    except _Absent as exc:
        return _absent(exc.reason)
    return {"available": True, "store": store, **out}


def _run_row(row) -> dict:
    out = dict(zip(RUN_COLUMNS, row))
    out["created_at"], out["updated_at"] = _time(out["created_at"]), _time(out["updated_at"])
    return out


def runs(status: str | None = None, limit: int = 20) -> dict:
    if status is not None and status not in RUN_STATUSES:
        raise ValueError(f"status must be one of {', '.join(RUN_STATUSES)}")
    if type(limit) is not int or not 1 <= limit <= LIMIT_MAX:
        raise ValueError(f"limit must be an integer from 1 to {LIMIT_MAX}")

    def run(con, sql: dict) -> dict:
        rows = con.execute(sql["list"], (status, status, limit + 1)).fetchall()
        found = [_run_row(r) for r in rows[:limit]]
        return {"filters": {"status": status}, "limit": limit, "count": len(found), "truncated": len(rows) > limit,
                "runs": found}

    return _read(run)


def _canonical_sha256(value: object) -> str:
    """loop-engine's receipt hash: sha256 of the canonical JSON (sorted keys, no spaces, UTF-8 kept)."""
    text = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _receipt(receipt: object, claimed: str | None) -> dict | None:
    """The receipt's summary (without its per-step list), and whether it is the receipt its sha256 names."""
    if not isinstance(receipt, dict):
        return None
    out = {k: receipt.get(k) for k in RECEIPT_KEYS if k in receipt}
    out["steps"] = len(receipt.get("steps") or [])
    out["receipt_sha256"] = receipt.get("receipt_sha256")
    body = {k: v for k, v in receipt.items() if k != "receipt_sha256"}
    out["receipt_sha256_matches"] = bool(claimed) and claimed == out["receipt_sha256"] == _canonical_sha256(body)
    return out


def run_detail(run_id: str) -> dict:
    if not isinstance(run_id, str) or not RUN_ID.fullmatch(run_id):
        raise ValueError("run_id is 1 to 128 letters, digits, '.', '_' or '-', starting with a letter or digit")

    def run(con, sql: dict) -> dict:
        row = con.execute(sql["run"], (run_id,)).fetchone()
        if row is None:
            raise _Absent(RUN_NOT_FOUND)
        n = len(RUN_COLUMNS)
        found = {**_run_row(row[:n]), "graph_sha256": row[n]}
        steps = [dict(zip(STEP_COLUMNS, r)) for r in con.execute(sql["steps"], (run_id, DETAIL_MAX)).fetchall()]
        events = [dict(zip(EVENT_COLUMNS, r)) for r in con.execute(sql["events"], (run_id, DETAIL_MAX)).fetchall()]
        for item in steps + events:
            item["created_at"] = _time(item["created_at"])
        for event in events:
            event["body"] = _json(event["body"])
        steps_total = con.execute(sql["steps_total"], (run_id,)).fetchone()[0]
        events_total = con.execute(sql["events_total"], (run_id,)).fetchone()[0]
        return {
            "run": found,
            "receipt": _receipt(_json(row[n + 1]), found["receipt_sha256"]),
            "steps_total": steps_total,
            "steps_truncated": steps_total > len(steps),
            "steps": steps,
            "events_total": events_total,
            "events_truncated": events_total > len(events),
            "events": events,
        }

    return _read(run)
