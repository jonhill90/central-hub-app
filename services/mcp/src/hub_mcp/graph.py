"""Read-only queries over the bi-temporal fact graph (G3/G4/G5), a SQLite file named in HUB_MCP_GRAPH_DB or a
PostgreSQL 16 database named in HUB_MCP_GRAPH_DSN (graph_pg.py), never both.

Specs (in jonhill90/central-hub): docs/specs/2026-12-hub-mcp-bitemporal-graph-read.md and, for PostgreSQL, Track A of
docs/specs/2026-12-c1-facts-graph-postgres-and-delivery.md. This module checks every argument before any store is
opened and shapes both stores' answers. SQLite uses the standard library: each call opens its own connection with
mode=ro, query_only and trusted_schema off, and closes it. Every caller value is a bound parameter.
"""

from __future__ import annotations

import datetime
import os
import re
import sqlite3
import stat
import urllib.parse

# No default: the file's location and the database are the deployer's (AGENTS.md rule 3).
GRAPH_DB_ENV = "HUB_MCP_GRAPH_DB"
GRAPH_DSN_ENV = "HUB_MCP_GRAPH_DSN"

# Highest first: measured_live > sourced > inferred > not_tested (G5).
TRUST_GRADES = ("measured_live", "sourced", "inferred", "not_tested")
LIMIT_MAX = 200
STRING_MAX = 256

ENTITY_COLUMNS = ("entity_id", "kind", "label", "created_at")
EVIDENCE_COLUMNS = ("evidence_id", "source_kind", "source_ref", "content_sha256", "observed_at", "notes")
FACT_COLUMNS = (
    "fact_id", "subject_id", "predicate", "object_value", "trust_grade", "evidence_id",
    "valid_from", "valid_to", "recorded_at", "superseded_at", "superseded_by",
)
SCHEMA = {"entities": ENTITY_COLUMNS, "evidence": EVIDENCE_COLUMNS, "facts": FACT_COLUMNS}

_TIME_RE = re.compile(r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(Z|[+-]\d{2}:\d{2})")

# One fixed statement. Only the column lists are joined in; the four trust-grade marks rank each fact,
# so a grade outside the four ranks NULL and is never returned. The inner join drops any fact whose
# evidence row is missing (G4).
_RANK = "CASE f.trust_grade WHEN ? THEN 0 WHEN ? THEN 1 WHEN ? THEN 2 WHEN ? THEN 3 END"
_QUERY_SQL = (
    "SELECT " + ", ".join("f." + c for c in FACT_COLUMNS) + ", " + ", ".join("e." + c for c in EVIDENCE_COLUMNS)
    + " FROM facts AS f INNER JOIN evidence AS e ON e.evidence_id = f.evidence_id"
    + " WHERE (? IS NULL OR f.subject_id = ?)"
    + " AND (? IS NULL OR f.predicate = ?)"
    + " AND (? IS NULL OR (f.valid_from <= ? AND (f.valid_to IS NULL OR f.valid_to > ?)))"
    + " AND (? IS NULL OR (f.recorded_at <= ? AND (f.superseded_at IS NULL OR f.superseded_at > ?)))"
    + " AND " + _RANK + " <= ?"
    + " ORDER BY " + _RANK + ", f.subject_id, f.predicate, f.valid_from, f.recorded_at, f.fact_id"
    + " LIMIT ?"
)
# hub_orient's overview (spec 0017): entities per kind, and the newest active facts spread over subjects: each
# subject's newest fact first (newest subject first), then each subject's second newest, and so on, so one busy
# subject cannot fill every slot. Active is what graph_stats counts as active (superseded_at IS NULL); the inner join
# (G4) and the four grades (G5) hold here too.
RECENT_MAX = 50
RECENT_COLUMNS = ("subject_id", "predicate", "object_value", "trust_grade", "valid_from", "recorded_at")
_KINDS_SQL = "SELECT kind, COUNT(*) FROM entities GROUP BY kind ORDER BY kind"
_RECENT_SQL = (
    "SELECT " + ", ".join("r." + c for c in RECENT_COLUMNS) + " FROM ("
    + "SELECT " + ", ".join("f." + c for c in RECENT_COLUMNS) + ", f.fact_id,"
    + " ROW_NUMBER() OVER (PARTITION BY f.subject_id ORDER BY f.recorded_at DESC, f.fact_id) AS per_subject"
    + " FROM facts AS f INNER JOIN evidence AS e ON e.evidence_id = f.evidence_id"
    + " WHERE f.superseded_at IS NULL AND f.trust_grade IN (?, ?, ?, ?)"
    + ") AS r ORDER BY r.per_subject, r.recorded_at DESC, r.fact_id"
    + " LIMIT ?"
)


def _absent(reason: str) -> dict:
    return {"available": False, "reason": reason}


def graph_dsn() -> str | None:
    """The DSN in HUB_MCP_GRAPH_DSN, or None when it is unset or empty; ValueError when HUB_MCP_GRAPH_DB is set too.

    Both set is refused, not ranked, so a deploy never reads a store its operator did not mean. No error names a value.
    """
    dsn = os.environ.get(GRAPH_DSN_ENV, "").strip()
    if dsn and os.environ.get(GRAPH_DB_ENV, "").strip():
        raise ValueError(f"both {GRAPH_DB_ENV} and {GRAPH_DSN_ENV} are set; set only one of them")
    return dsn or None


def graph_path() -> tuple[str | None, str | None]:
    """(path, None) for a regular file, (None, reason) when the graph is absent; ValueError otherwise.

    No reason or error names the path.
    """
    value = os.environ.get(GRAPH_DB_ENV, "")
    if not value.strip():
        return None, f"the graph is not configured (neither {GRAPH_DB_ENV} nor {GRAPH_DSN_ENV} is set)"
    try:
        st = os.stat(value)  # follows a symbolic link to what it points to
    except (FileNotFoundError, NotADirectoryError):
        return None, f"no graph file exists at the path in {GRAPH_DB_ENV}"
    except OSError as exc:
        raise ValueError(f"the graph path in {GRAPH_DB_ENV} cannot be read ({exc.strerror})") from None
    if not stat.S_ISREG(st.st_mode):
        raise ValueError(f"the graph path in {GRAPH_DB_ENV} is not a regular file")
    return value, None


def connect(path: str) -> sqlite3.Connection:
    """A read-only connection: SQLite refuses writes (mode=ro), temporary tables too (query_only)."""
    uri = "file:" + urllib.parse.quote(os.path.abspath(path)) + "?mode=ro"
    try:
        con = sqlite3.connect(uri, uri=True)
    except sqlite3.Error:
        raise ValueError("the graph file cannot be opened") from None
    try:
        con.execute("PRAGMA query_only = ON")
        con.execute("PRAGMA trusted_schema = OFF")
    except sqlite3.Error:
        con.close()
        raise ValueError("the graph file is not a SQLite database") from None
    return con


def check_schema(con: sqlite3.Connection) -> None:
    """ValueError naming the first missing table or column; extra tables, columns and indexes are ignored."""
    try:
        for table, columns in SCHEMA.items():
            have = {row[0] for row in con.execute("SELECT name FROM pragma_table_info(?)", (table,))}
            if not have:
                raise ValueError(f"the graph has no table {table}")
            for column in columns:
                if column not in have:
                    raise ValueError(f"the graph's table {table} has no column {column}")
    except sqlite3.DatabaseError:
        raise ValueError("the graph file is not a SQLite database") from None


def _text(name: str, value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not 1 <= len(value) <= STRING_MAX or "\x00" in value:
        raise ValueError(f"{name} must be a string of 1 to {STRING_MAX} characters with no NUL")
    return value


def utc_time(name: str, value: object) -> str | None:
    """ISO 8601 with whole seconds and Z or +HH:MM/-HH:MM -> UTC YYYY-MM-DDTHH:MM:SSZ."""
    if value is None:
        return None
    m = _TIME_RE.fullmatch(value) if isinstance(value, str) else None
    try:
        if m is None:
            raise ValueError
        dt = datetime.datetime.fromisoformat(m.group(1) + ("+00:00" if m.group(2) == "Z" else m.group(2)))
        return _fmt_utc(dt)
    except (ValueError, OverflowError):
        raise ValueError(
            f"{name} must be YYYY-MM-DDTHH:MM:SS with Z or a +HH:MM/-HH:MM offset"
        ) from None


def _fmt_utc(dt: datetime.datetime) -> str:
    dt = dt.astimezone(datetime.timezone.utc)
    return "%04d-%02d-%02dT%02d:%02d:%02dZ" % (dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second)


def _now() -> str:
    return _fmt_utc(datetime.datetime.now(datetime.timezone.utc))


def _read(fn):
    """Run fn(con, statements) on a fresh read-only connection to the configured store, or return the absent answer.

    statements["query"] is graph_query's statement in that store's placeholders, with the same parameters in the
    same order in both stores, as are "kinds" and "recent" (overview); PostgreSQL's also has "stats", graph_stats in
    one statement (graph_pg.STATS_SQL).
    """
    dsn = graph_dsn()
    if dsn is not None:
        from hub_mcp import graph_pg  # psycopg is imported only when a DSN is set

        return graph_pg.read(dsn, fn)
    path, reason = graph_path()
    if path is None:
        return _absent(reason)
    con = connect(path)
    try:
        check_schema(con)
        return fn(con, {"query": _QUERY_SQL, "kinds": _KINDS_SQL, "recent": _RECENT_SQL})
    except sqlite3.Error as exc:
        raise ValueError(f"the graph could not be read ({exc})") from None
    finally:
        con.close()


def query(
    subject: str | None = None,
    predicate: str | None = None,
    valid_at: str | None = None,
    recorded_at: str | None = None,
    min_trust: str | None = None,
    limit: int = 50,
) -> dict:
    subject = _text("subject", subject)
    predicate = _text("predicate", predicate)
    valid_at = utc_time("valid_at", valid_at)
    recorded_at = utc_time("recorded_at", recorded_at)
    if min_trust is not None and min_trust not in TRUST_GRADES:
        raise ValueError(f"min_trust must be one of {', '.join(TRUST_GRADES)}")
    if type(limit) is not int or not 1 <= limit <= LIMIT_MAX:
        raise ValueError(f"limit must be an integer from 1 to {LIMIT_MAX}")
    if valid_at is None and recorded_at is None:
        recorded_at = _now()
    max_rank = TRUST_GRADES.index(min_trust) if min_trust is not None else len(TRUST_GRADES) - 1
    params = (
        subject, subject, predicate, predicate,
        valid_at, valid_at, valid_at, recorded_at, recorded_at, recorded_at,
        *TRUST_GRADES, max_rank, *TRUST_GRADES, limit + 1,
    )

    def run(con, statements: dict) -> dict:
        rows = con.execute(statements["query"], params).fetchall()
        n = len(FACT_COLUMNS)
        facts = [
            {**dict(zip(FACT_COLUMNS, row[:n])), "evidence": dict(zip(EVIDENCE_COLUMNS, row[n:]))}
            for row in rows[:limit]
        ]
        return {
            "available": True,
            "filters": {
                "subject": subject, "predicate": predicate, "valid_at": valid_at,
                "recorded_at": recorded_at, "min_trust": min_trust,
            },
            "limit": limit,
            "count": len(facts),
            "truncated": len(rows) > limit,
            "facts": facts,
        }

    return _read(run)


def _stats(con, statements: dict) -> dict:
    if "stats" in statements:  # PostgreSQL: one fixed statement, the grades bound as parameters
        entities, evidence, facts, active, superseded, *grades = con.execute(
            statements["stats"], TRUST_GRADES).fetchone()
        by_trust = dict(zip(TRUST_GRADES, grades))
    else:
        def count(sql: str) -> int:
            return con.execute(sql).fetchone()[0]

        by_trust = dict.fromkeys(TRUST_GRADES, 0)
        for grade, n in con.execute("SELECT trust_grade, COUNT(*) FROM facts GROUP BY trust_grade"):
            if grade in by_trust:
                by_trust[grade] = n
        entities = count("SELECT COUNT(*) FROM entities")
        evidence = count("SELECT COUNT(*) FROM evidence")
        facts = count("SELECT COUNT(*) FROM facts")
        active = count("SELECT COUNT(*) FROM facts WHERE superseded_at IS NULL")
        superseded = count("SELECT COUNT(*) FROM facts WHERE superseded_at IS NOT NULL")
    return {
        "available": True,
        "entities": entities,
        "evidence": evidence,
        "facts": facts,
        "active_facts": active,
        "superseded_facts": superseded,
        "by_trust": by_trust,
    }


def stats() -> dict:
    return _read(_stats)


def overview(recent: int = 8) -> dict:
    """graph_stats' counts plus entities per kind (by_kind) and `recent` active facts with evidence (recent_facts):
    each subject's newest first, newest subject first, before any subject's second newest; read on one connection.
    For hub_orient (spec 0017)."""
    if type(recent) is not int or not 0 <= recent <= RECENT_MAX:
        raise ValueError(f"recent must be an integer from 0 to {RECENT_MAX}")

    def run(con, statements: dict) -> dict:
        out = _stats(con, statements)
        out["by_kind"] = {kind: n for kind, n in con.execute(statements["kinds"])}
        rows = con.execute(statements["recent"], (*TRUST_GRADES, recent)).fetchall()
        out["recent_facts"] = [dict(zip(RECENT_COLUMNS, row)) for row in rows]
        return out

    return _read(run)
