"""Read-only reader for the fact graph in a PostgreSQL 16 database named in HUB_MCP_GRAPH_DSN (G3/G4/G5).

Spec (in jonhill90/central-hub): docs/specs/2026-12-c1-facts-graph-postgres-and-delivery.md, Track A. The only module that imports psycopg.
graph.py checks every argument and picks the store; this module opens one connection per call with the session
options default_transaction_read_only=on and statement_timeout=5000 and a 5-second connect_timeout, runs the
one-statement schema check and the tool's fixed statements in a BEGIN READ ONLY transaction, rolls it back and
closes the connection. No error carries the DSN or the driver's own text, which can name the server's address,
port, user or password file.
"""

from __future__ import annotations

import re

import psycopg
from psycopg.conninfo import conninfo_to_dict

from hub_mcp import graph

# Passed as keyword arguments, which psycopg puts over the DSN's own keys; a DSN setting them is refused as well.
OPTIONS = "-c default_transaction_read_only=on -c statement_timeout=5000"
CONNECT_TIMEOUT = 5
# The password comes from the libpq password file named in PGPASSFILE, so the DSN in the environment holds no secret.
REFUSED_KEYS = ("password", "options", "connect_timeout")

_SQLSTATE = re.compile(r"[0-9A-Z]{5}")
UNREACHABLE = "the graph database cannot be reached (connection, sign-in, TLS or timeout failed)"


class ReadError(ValueError):
    """A read that failed, with the SQLSTATE when the server gave one (loops.py turns it into a reason code)."""

    def __init__(self, message: str, sqlstate: str | None = None) -> None:
        super().__init__(message)
        self.sqlstate = sqlstate

# graph.py's statement with psycopg placeholders, each cast so PostgreSQL knows the type of a NULL, and the same
# parameters in the same order. COLLATE "C" compares and sorts text by bytes, as SQLite does, whatever the
# database's locale. The inner join drops any fact whose evidence row is missing (G4).
_C = ' COLLATE "C"'
_RANK = ("CASE f.trust_grade" + _C + " WHEN %s::text THEN 0 WHEN %s::text THEN 1"
         " WHEN %s::text THEN 2 WHEN %s::text THEN 3 END")
QUERY_SQL = (
    "SELECT " + ", ".join("f." + c for c in graph.FACT_COLUMNS) + ", "
    + ", ".join("e." + c for c in graph.EVIDENCE_COLUMNS)
    + " FROM facts AS f INNER JOIN evidence AS e ON e.evidence_id" + _C + " = f.evidence_id"
    + " WHERE (%s::text IS NULL OR f.subject_id" + _C + " = %s::text)"
    + " AND (%s::text IS NULL OR f.predicate" + _C + " = %s::text)"
    + " AND (%s::text IS NULL OR (f.valid_from" + _C + " <= %s::text"
    + " AND (f.valid_to IS NULL OR f.valid_to" + _C + " > %s::text)))"
    + " AND (%s::text IS NULL OR (f.recorded_at" + _C + " <= %s::text"
    + " AND (f.superseded_at IS NULL OR f.superseded_at" + _C + " > %s::text)))"
    + " AND " + _RANK + " <= %s::integer"
    + " ORDER BY " + _RANK + ", f.subject_id" + _C + ", f.predicate" + _C + ", f.valid_from" + _C
    + ", f.recorded_at" + _C + ", f.fact_id" + _C
    + " LIMIT %s::integer"
)
# graph_stats in one statement: entities, evidence, facts, active, superseded, then one count per grade, bound in
# graph.TRUST_GRADES order. An aggregate with no GROUP BY gives one row even on an empty graph.
STATS_SQL = (
    "SELECT (SELECT COUNT(*) FROM entities), (SELECT COUNT(*) FROM evidence), COUNT(*),"
    " COUNT(*) FILTER (WHERE superseded_at IS NULL), COUNT(*) FILTER (WHERE superseded_at IS NOT NULL), "
    + ", ".join(["COUNT(*) FILTER (WHERE trust_grade" + _C + " = %s::text)"] * len(graph.TRUST_GRADES))
    + " FROM facts"
)
# The schema check, also one statement: every column of the three tables in the connection's schema.
COLUMNS_SQL = (
    "SELECT table_name::text, column_name::text FROM information_schema.columns"
    " WHERE table_schema = current_schema() AND table_name IN (%s::text, %s::text, %s::text)"
)
# hub_orient's overview (spec 0017): graph.py's two statements, sorted and partitioned by bytes as SQLite does.
KINDS_SQL = 'SELECT kind::text, COUNT(*) FROM entities GROUP BY kind ORDER BY kind' + _C
RECENT_SQL = (
    "SELECT " + ", ".join("r." + c for c in graph.RECENT_COLUMNS) + " FROM ("
    + "SELECT " + ", ".join("f." + c for c in graph.RECENT_COLUMNS) + ", f.fact_id,"
    + " ROW_NUMBER() OVER (PARTITION BY f.subject_id" + _C
    + " ORDER BY f.recorded_at" + _C + " DESC, f.fact_id" + _C + ") AS per_subject"
    + " FROM facts AS f INNER JOIN evidence AS e ON e.evidence_id" + _C + " = f.evidence_id"
    + " WHERE f.superseded_at IS NULL AND f.trust_grade" + _C
    + " IN (%s::text, %s::text, %s::text, %s::text)"
    + ") AS r ORDER BY r.per_subject, r.recorded_at" + _C + " DESC, r.fact_id" + _C
    + " LIMIT %s::integer"
)
STATEMENTS = {"query": QUERY_SQL, "stats": STATS_SQL, "kinds": KINDS_SQL, "recent": RECENT_SQL}


def check_dsn(dsn: str) -> None:
    """ValueError when the DSN is not a libpq connection string or sets a refused key; no error echoes the DSN."""
    try:
        keys = conninfo_to_dict(dsn)
    except (psycopg.Error, ValueError, TypeError):
        raise ValueError(f"{graph.GRAPH_DSN_ENV} is not a libpq connection string") from None
    for key in REFUSED_KEYS:
        if key in keys:
            raise ValueError(
                f"{graph.GRAPH_DSN_ENV} must not set {key}: the password comes from the file in PGPASSFILE,"
                " and the reader sets options and connect_timeout itself"
            )


def connect(dsn: str) -> psycopg.Connection:
    """A connection whose session starts read-only with a 5-second statement timeout, and whose every
    transaction psycopg opens with BEGIN READ ONLY (read_only)."""
    check_dsn(dsn)
    try:
        con = psycopg.connect(dsn, options=OPTIONS, connect_timeout=CONNECT_TIMEOUT)
    except psycopg.Error:
        raise ReadError(UNREACHABLE) from None
    try:
        con.read_only = True
    except psycopg.Error:
        _close(con)
        raise ReadError(UNREACHABLE) from None
    return con


def check_schema(con: psycopg.Connection) -> None:
    """ValueError naming the first missing table or column in the connection's schema; extras are ignored."""
    found: dict[str, set[str]] = {}
    for table, column in con.execute(COLUMNS_SQL, tuple(graph.SCHEMA)):
        found.setdefault(table, set()).add(column)
    for table, columns in graph.SCHEMA.items():
        have = found.get(table)
        if not have:
            raise ValueError(f"the graph has no table {table}")
        for column in columns:
            if column not in have:
                raise ValueError(f"the graph's table {table} has no column {column}")


def _close(con: psycopg.Connection) -> None:
    """Roll back and close; a driver error here is dropped, so it can never replace the call's own answer or error."""
    try:
        con.rollback()
    except psycopg.Error:
        pass
    try:
        con.close()
    except psycopg.Error:
        pass


def read(dsn: str, fn, check=check_schema):
    """Run graph.py's fn(con, STATEMENTS) on a new read-only connection, then roll back and close it.

    Each tool runs fixed statements of STATEMENTS (one, or three for hub_orient's overview), after the one
    schema-check statement, all in the same read-only transaction. loops.py passes check=None and runs its own
    fixed statements of schema loop (spec 0021) on the same kind of connection."""
    con = connect(dsn)
    try:
        if check is not None:
            check(con)
        return fn(con, STATEMENTS)
    except psycopg.errors.QueryCanceled:
        raise ReadError("the graph database cancelled the query (statement_timeout, 5 seconds)", "57014") from None
    except psycopg.Error as exc:
        code = exc.sqlstate if isinstance(exc.sqlstate, str) and _SQLSTATE.fullmatch(exc.sqlstate) else None
        raise ReadError(
            "the graph database refused the query" + (f" (SQLSTATE {code})" if code else ""), code
        ) from None
    finally:
        _close(con)
