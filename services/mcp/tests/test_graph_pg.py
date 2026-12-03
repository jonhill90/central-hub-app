"""graph_query / graph_stats from PostgreSQL 16 (spec 2026-12-c1-facts-graph-postgres-and-delivery, Track A).

The first half needs no server. The second half runs against a throwaway PostgreSQL 16 server whose superuser DSN
is in TEST_PG_DSN (CI's hub-mcp job runs postgres:16.10-bookworm as a service container). It creates its own
database and the roles facts_reader and facts_probe, turns TLS on with a test CA, and drops what it made, so never
point TEST_PG_DSN at a server that matters. Without TEST_PG_DSN those tests skip; with HUB_MCP_REQUIRE_PG=1 (set
in CI) they fail instead.
"""

import asyncio
import datetime
import ipaddress
import json
import os
import pathlib
import secrets
import shlex
import socket
import sqlite3
import time

import psycopg
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

from hub_mcp import graph, graph_pg
from test_graph_read import AFTER, BEFORE, SCHEMA_SQL, T0, T1

NOW = "2026-11-30T00:00:00Z"
DSN_ENV, DB_ENV = graph.GRAPH_DSN_ENV, graph.GRAPH_DB_ENV
FAKE_DSN = "host=db.internal.example port=6543 dbname=graph user=secret_user sslmode=verify-full"

# The same rows go into SQLite and PostgreSQL. task:Zed and task:alpha sort one way by bytes (SQLite, COLLATE "C")
# and the other way in an en_US locale, so a reader that loses COLLATE "C" answers differently.
ENTITIES = [(e, "task", e.upper(), T0) for e in ("task:a", "task:b", "task:c", "task:d", "task:Zed", "task:alpha")]
EVIDENCE = [("ev1", "receipt", "run-1/receipt.json", "aa", T0, "first"),
            ("ev2", "receipt", "run-2/receipt.json", None, T1, None)]
# fact_id, subject, predicate, value, grade, evidence, valid_from, valid_to, recorded_at, superseded_at/_by;
# f2 goes in before f1, whose superseded_by REFERENCES it.
FACTS = [
    ("f2", "task:a", "status", "done", "measured_live", "ev2", T1, None, T1, None, None),
    ("f1", "task:a", "status", "failed", "measured_live", "ev1", T0, T1, T0, T1, "f2"),
    ("f3", "task:b", "status", "done", "sourced", "ev1", T0, None, T0, None, None),
    ("f4", "task:c", "status", "done", "inferred", "ev1", T0, None, T0, None, None),
    ("f5", "task:d", "status", "done", "not_tested", "ev1", T0, None, T0, None, None),
    ("fz", "task:Zed", "status", "done", "measured_live", "ev1", T0, None, T0, None, None),
    ("fa", "task:alpha", "status", "done", "measured_live", "ev1", T0, None, T0, None, None),
]
ORPHAN = ("orphan", "task:a", "owner", "nobody", "measured_live", "ev-missing", T0, None, T0, None, None)


def _ids(answer):
    return [f["fact_id"] for f in answer["facts"]]


@pytest.fixture
def clean_env(monkeypatch):
    for name in (DSN_ENV, DB_ENV, "PGPASSWORD", "PGPASSFILE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(graph, "_now", lambda: NOW)
    return monkeypatch


# ---------- without a server ----------

def _no_store(monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError("a store was opened")
    monkeypatch.setattr(graph_pg.psycopg, "connect", refuse)
    monkeypatch.setattr(graph, "connect", refuse)


def test_both_variables_set_is_an_error_naming_both_and_opens_no_store(clean_env, tmp_path):
    path = tmp_path / "g.sqlite"
    sqlite3.connect(path).executescript(SCHEMA_SQL)
    clean_env.setenv(DB_ENV, str(path))
    clean_env.setenv(DSN_ENV, FAKE_DSN)
    _no_store(clean_env)
    for call in (graph.query, graph.stats):
        with pytest.raises(ValueError) as exc:
            call()
        assert DB_ENV in str(exc.value) and DSN_ENV in str(exc.value)
        assert str(path) not in str(exc.value) and "internal" not in str(exc.value)


@pytest.mark.parametrize("db,dsn", [(None, None), ("", ""), ("  ", "   ")])
def test_neither_variable_set_is_unavailable(clean_env, db, dsn):
    for name, value in ((DB_ENV, db), (DSN_ENV, dsn)):
        if value is not None:
            clean_env.setenv(name, value)
    _no_store(clean_env)
    for answer in (graph.query(), graph.stats()):
        assert answer["available"] is False
        assert DB_ENV in answer["reason"] and DSN_ENV in answer["reason"]


@pytest.mark.parametrize("kwargs,name", [
    ({"limit": 0}, "limit"), ({"limit": True}, "limit"), ({"valid_at": "2026-11-01T10:00:00"}, "valid_at"),
    ({"recorded_at": "2026-11-01"}, "recorded_at"), ({"min_trust": "trusted"}, "min_trust"),
    ({"subject": ""}, "subject"), ({"predicate": "a\x00b"}, "predicate"),
])
def test_arguments_are_checked_before_the_database_is_opened(clean_env, kwargs, name):
    clean_env.setenv(DSN_ENV, FAKE_DSN)
    _no_store(clean_env)
    with pytest.raises(ValueError, match=name):
        graph.query(**kwargs)


@pytest.mark.parametrize("dsn,key", [
    ("host=db.internal.example user=secret_user password=hunter2", "password"),
    ("postgresql://secret_user:hunter2@db.internal.example/graph", "password"),
    ("postgresql://db.internal.example/graph?password=hunter2", "password"),
    ("host=db.internal.example options='-c default_transaction_read_only=off'", "options"),
    ("host=db.internal.example options='-c statement_timeout=0'", "options"),
    ("host=db.internal.example connect_timeout=600", "connect_timeout"),
])
def test_dsn_with_a_password_or_the_readers_own_settings_is_refused(clean_env, dsn, key):
    clean_env.setenv(DSN_ENV, dsn)
    _no_store(clean_env)
    for call in (graph.query, graph.stats):
        with pytest.raises(ValueError, match=f"must not set {key}") as exc:
            call()
        for secret in ("hunter2", "db.internal.example", "secret_user", "off", "600"):
            assert secret not in str(exc.value)


@pytest.mark.parametrize("dsn", [
    "db.internal.example hunter2",
    "host=db.internal.example statement_timeout=0",  # not a libpq keyword, so no DSN can carry it
    "postgresql://db.internal.example/graph?statement_timeout=0&default_transaction_read_only=off",
])
def test_dsn_that_is_not_a_connection_string_is_refused_without_echo(clean_env, dsn):
    clean_env.setenv(DSN_ENV, dsn)
    _no_store(clean_env)
    with pytest.raises(ValueError, match="not a libpq connection string") as exc:
        graph.stats()
    assert "hunter2" not in str(exc.value) and "internal" not in str(exc.value) and "=0" not in str(exc.value)


class FakeCursor(list):  # the rows, iterable as a psycopg cursor is
    def fetchall(self):
        return list(self)

    def fetchone(self):
        return self[0]


class FakeConnection:
    def __init__(self, fail_with=None, fail_on=()):
        self.calls, self._read_only, self.rolled_back, self.closed = [], None, False, False
        self.fail_with, self.fail_on = fail_with, fail_on

    @property
    def read_only(self):
        return self._read_only

    @read_only.setter
    def read_only(self, value):
        if "read_only" in self.fail_on:
            raise psycopg.OperationalError(DRIVER_TEXT)
        self._read_only = value

    def execute(self, statement, params=None):
        self.calls.append((statement, params))
        if statement == graph_pg.COLUMNS_SQL:
            return FakeCursor([(t, c) for t in params for c in graph.SCHEMA[t]])
        if self.fail_with is not None:
            raise self.fail_with
        return FakeCursor([(0,) * 9] if statement == graph_pg.STATS_SQL else [])

    def rollback(self):
        self.rolled_back = True
        if "rollback" in self.fail_on:
            raise psycopg.OperationalError(DRIVER_TEXT)

    def close(self):
        self.closed = True
        if "close" in self.fail_on:
            raise psycopg.OperationalError(DRIVER_TEXT)


@pytest.fixture
def fake_pg(clean_env):
    seen = {"connects": [], "cons": []}

    def fake_connect(conninfo, **kwargs):
        seen["connects"].append((conninfo, kwargs))
        con = FakeConnection(seen.get("fail_with"), seen.get("fail_on", ()))
        seen["cons"].append(con)
        return con

    clean_env.setattr(graph_pg.psycopg, "connect", fake_connect)
    clean_env.setenv(DSN_ENV, FAKE_DSN)
    return seen


def test_caller_values_reach_the_driver_only_as_parameters_of_one_fixed_statement(fake_pg):
    subject, predicate = "x' OR '1'='1", "x'; DROP TABLE facts; --"
    answer = graph.query(subject, predicate, "2026-11-01T13:00:00+02:00", AFTER, "sourced", 7)
    assert answer == {
        "available": True, "limit": 7, "count": 0, "truncated": False, "facts": [],
        "filters": {"subject": subject, "predicate": predicate, "valid_at": BEFORE, "recorded_at": AFTER,
                    "min_trust": "sourced"},
    }
    con = fake_pg["cons"][0]
    statements = [s for s, _ in con.calls]
    assert statements == [graph_pg.COLUMNS_SQL, graph_pg.QUERY_SQL]  # the schema check, then the one fixed statement
    grades = graph.TRUST_GRADES
    params = con.calls[-1][1]
    assert params == (subject, subject, predicate, predicate, BEFORE, BEFORE, BEFORE, AFTER, AFTER, AFTER,
                      *grades, 1, *grades, 8)
    for value in (subject, predicate, BEFORE, AFTER, "sourced", "measured_live"):
        assert value not in graph_pg.QUERY_SQL
    pieces = graph_pg.QUERY_SQL.split("%s")[1:]
    assert len(pieces) == len(params) and "?" not in graph_pg.QUERY_SQL
    assert all(p.startswith(("::text", "::integer")) for p in pieces)
    assert con.calls[0][1] == ("entities", "evidence", "facts")


def test_connects_read_only_with_timeouts_then_rolls_back_and_closes(fake_pg):
    answer = graph.stats()  # an empty graph still lists all four grades
    assert answer["available"] is True and answer["by_trust"] == dict.fromkeys(graph.TRUST_GRADES, 0)
    (conninfo, kwargs), = fake_pg["connects"]
    assert conninfo == FAKE_DSN
    assert kwargs == {"options": "-c default_transaction_read_only=on -c statement_timeout=5000", "connect_timeout": 5}
    con = fake_pg["cons"][0]
    assert (con.read_only, con.rolled_back, con.closed) == (True, True, True)
    # graph_stats is one fixed statement too, after the schema check; the grades are its only parameters.
    assert con.calls == [(graph_pg.COLUMNS_SQL, ("entities", "evidence", "facts")),
                         (graph_pg.STATS_SQL, graph.TRUST_GRADES)]
    pieces = [p for statement in (graph_pg.COLUMNS_SQL, graph_pg.STATS_SQL) for p in statement.split("%s")[1:]]
    assert len(pieces) == len(graph.SCHEMA) + len(graph.TRUST_GRADES)
    assert all(p.startswith("::text") for p in pieces)


def test_overview_is_three_fixed_statements_in_one_read_only_transaction(fake_pg):
    answer = graph.overview(8)
    assert (answer["by_kind"], answer["recent_facts"]) == ({}, [])
    con, = fake_pg["cons"]
    assert con.calls == [(graph_pg.COLUMNS_SQL, ("entities", "evidence", "facts")),
                         (graph_pg.STATS_SQL, graph.TRUST_GRADES),
                         (graph_pg.KINDS_SQL, None),
                         (graph_pg.RECENT_SQL, (*graph.TRUST_GRADES, 8))]
    assert (con.read_only, con.rolled_back, con.closed) == (True, True, True)
    pieces = graph_pg.RECENT_SQL.split("%s")[1:]
    assert len(pieces) == 5 and all(p.startswith(("::text", "::integer")) for p in pieces)
    assert "%s" not in graph_pg.KINDS_SQL and "?" not in graph_pg.RECENT_SQL + graph_pg.KINDS_SQL


# 192.0.2.7 is an RFC 5737 documentation address.
DRIVER_TEXT = ('connection to server at "db.internal.example" (192.0.2.7), port 6543 failed: FATAL: password '
               'authentication failed for user "secret_user" password=hunter2 passfile=/run/secrets/pgpass')
LEAKS = ("db.internal.example", "192.0.2.7", "6543", "secret_user", "hunter2", "/run/secrets", "pgpass", FAKE_DSN)


def test_driver_error_at_connect_leaks_nothing(fake_pg, clean_env):
    def fail(conninfo, **kwargs):
        raise psycopg.OperationalError(DRIVER_TEXT)
    clean_env.setattr(graph_pg.psycopg, "connect", fail)
    for call in (graph.query, graph.stats):
        with pytest.raises(ValueError, match="cannot be reached") as exc:
            call()
        assert not [s for s in LEAKS if s in str(exc.value)]

    from hub_mcp import server

    async def tool_error(name):  # the SDK's error and the ValueError under it, which an MCP client may be shown
        try:
            res = await server.mcp.call_tool(name, {})
        except Exception as exc:  # noqa: BLE001
            return f"{exc} | {exc.__cause__}"
        return "".join(c.text for c in res.content if c.type == "text")

    for name in ("graph_query", "graph_stats"):
        text = asyncio.run(tool_error(name))
        assert "cannot be reached" in text and not [s for s in LEAKS if s in text]


@pytest.mark.parametrize("error,match", [
    (psycopg.OperationalError(DRIVER_TEXT), "refused the query$"),
    (psycopg.errors.InsufficientPrivilege(DRIVER_TEXT), r"refused the query \(SQLSTATE 42501\)"),
    (psycopg.errors.QueryCanceled(DRIVER_TEXT), "cancelled the query"),
])
def test_driver_error_in_a_query_leaks_nothing_and_still_closes(fake_pg, error, match):
    fake_pg["fail_with"] = error
    with pytest.raises(ValueError, match=match) as exc:
        graph.query()
    assert not [s for s in LEAKS if s in str(exc.value)]
    assert (fake_pg["cons"][0].rolled_back, fake_pg["cons"][0].closed) == (True, True)


@pytest.mark.parametrize("fail_on,query_error,match", [
    (("read_only",), None, "cannot be reached"),
    (("rollback", "close"), psycopg.errors.InsufficientPrivilege(DRIVER_TEXT),
     r"refused the query \(SQLSTATE 42501\)$"),
    (("rollback", "close"), None, None),
])
def test_driver_error_while_opening_or_closing_leaks_nothing_and_still_closes(fake_pg, fail_on, query_error, match):
    fake_pg["fail_on"], fake_pg["fail_with"] = fail_on, query_error
    if match is None:  # a failing rollback or close does not turn a good answer into an error
        assert graph.query()["available"] is True
    else:
        with pytest.raises(ValueError, match=match) as exc:
            graph.query()
        assert not [s for s in LEAKS if s in str(exc.value)]
    assert fake_pg["cons"][0].closed is True


def test_only_graph_pg_imports_psycopg():
    src = pathlib.Path(graph.__file__).parent
    users = sorted(p.name for p in src.glob("*.py") if "import psycopg" in p.read_text())
    assert users == ["graph_pg.py"]


# ---------- against a real PostgreSQL 16 server ----------

ADMIN_DSN = os.environ.get("TEST_PG_DSN", "").strip()
ROLES = ("facts_reader", "facts_probe")


def _insert(execute, mark):
    for table, rows in (("entities", ENTITIES), ("evidence", EVIDENCE), ("facts", FACTS)):
        for row in rows:
            execute(f"INSERT INTO {table} VALUES ({', '.join([mark] * len(row))})", row)


def _ca(name):
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(hours=1))
            .not_valid_after(now + datetime.timedelta(days=1))
            .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
            .sign(key, hashes.SHA256()))
    return key, cert


def _server_cert(ca_key, ca_cert):
    key = ec.generate_private_key(ec.SECP256R1())
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")]))
            .issuer_name(ca_cert.subject).public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(hours=1)).not_valid_after(now + datetime.timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName(
                [x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), critical=False)
            .sign(ca_key, hashes.SHA256()))
    return key, cert


def _pem(obj):
    if hasattr(obj, "private_bytes"):
        return obj.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                 serialization.NoEncryption()).decode()
    return obj.public_bytes(serialization.Encoding.PEM).decode()


class Server:
    def __init__(self, tmp):
        keys = conninfo_to_dict(ADMIN_DSN)
        self.host, self.port = keys.get("host", "127.0.0.1"), str(keys.get("port", "5432"))
        self.db = "hubmcp_test_" + secrets.token_hex(4)
        self.passwords = {role: secrets.token_hex(12) for role in ROLES}
        self.pgpass = tmp / "pgpass"
        self.pgpass.write_text("".join(f"{self.host}:*:{self.db}:{r}:{p}\n" for r, p in self.passwords.items()))
        self.pgpass.chmod(0o600)
        self.tmp = tmp

    def admin(self, db="postgres"):
        return psycopg.connect(ADMIN_DSN, dbname=db, autocommit=True)

    def dsn(self, role="facts_reader", **extra):
        extra.setdefault("sslmode", "disable")
        keys = {"host": self.host, "port": self.port, "dbname": self.db, "user": role, **extra}
        return " ".join(f"{k}={v}" for k, v in keys.items())

    def raw(self, role):
        """A connection without the reader's options: only the role's own settings apply."""
        return psycopg.connect(self.dsn(role), passfile=str(self.pgpass), autocommit=True)


def _drop(admin, db=None):
    leftovers = [r[0] for r in admin.execute(r"SELECT datname FROM pg_database WHERE datname LIKE 'hubmcp\_test\_%'")]
    for name in leftovers + ([db] if db and db not in leftovers else []):
        admin.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name)))
    for role in ROLES:
        admin.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))


@pytest.fixture(scope="session")
def server(tmp_path_factory):
    if not ADMIN_DSN:
        if os.environ.get("HUB_MCP_REQUIRE_PG") == "1":
            pytest.fail("HUB_MCP_REQUIRE_PG=1 but TEST_PG_DSN is not set")
        pytest.skip("TEST_PG_DSN is not set (no PostgreSQL 16 server)")
    s = Server(tmp_path_factory.mktemp("pg"))
    with s.admin() as admin:
        assert admin.info.server_version // 10000 == 16, admin.info.server_version
        _drop(admin)
        for role in ROLES:
            admin.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(
                sql.Identifier(role), sql.Literal(s.passwords[role])))
            admin.execute(sql.SQL("ALTER ROLE {} SET default_transaction_read_only = on").format(sql.Identifier(role)))
            admin.execute(sql.SQL("ALTER ROLE {} SET statement_timeout = '5s'").format(sql.Identifier(role)))
        db = sql.Identifier(s.db)
        admin.execute(sql.SQL("CREATE DATABASE {} TEMPLATE template0 ENCODING 'UTF8'").format(db))
        admin.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(db))  # CONNECT and TEMPORARY
        admin.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO facts_reader, facts_probe").format(db))
    with s.admin(s.db) as con:
        collate = con.execute("SELECT datcollate FROM pg_database WHERE datname = current_database()").fetchone()[0]
        assert collate not in ("C", "POSIX"), "the test needs a non-C locale, so COLLATE \"C\" is what sorts by bytes"
        con.execute(SCHEMA_SQL)
        _insert(con.execute, "%s")
        con.execute("SET session_replication_role = replica")  # skips the REFERENCES check for this one row (G4)
        con.execute("INSERT INTO facts VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)", ORPHAN)
        con.execute("RESET session_replication_role")
        con.execute("REVOKE ALL ON SCHEMA public FROM PUBLIC")
        con.execute("GRANT USAGE ON SCHEMA public TO facts_reader, facts_probe")
        con.execute("GRANT SELECT ON entities, evidence, facts TO facts_reader, facts_probe")
        # Broken copies for the schema check, visible to facts_probe only through its search_path.
        con.execute("CREATE SCHEMA nofacts")
        con.execute("SET search_path = nofacts")
        con.execute(SCHEMA_SQL.split("CREATE TABLE facts")[0])
        con.execute("CREATE SCHEMA nonotes")
        con.execute("SET search_path = nonotes")
        con.execute(SCHEMA_SQL.replace("    notes          TEXT\n", "    other          TEXT\n"))
        con.execute("GRANT USAGE ON SCHEMA nofacts, nonotes TO facts_probe")
        con.execute("GRANT SELECT ON ALL TABLES IN SCHEMA nofacts, nonotes TO facts_probe")
    yield s
    with s.admin() as admin:
        _drop(admin, s.db)


@pytest.fixture
def pg(server, clean_env):
    clean_env.setenv("PGPASSFILE", str(server.pgpass))
    clean_env.setenv(DSN_ENV, server.dsn())
    return server


@pytest.fixture
def sqlite_twin(tmp_path):
    path = tmp_path / "twin.sqlite"
    con = sqlite3.connect(path)
    con.executescript(SCHEMA_SQL)
    _insert(con.execute, "?")
    con.execute("INSERT INTO facts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", ORPHAN)  # foreign keys are off
    con.commit()
    con.close()
    return path


def _both(monkeypatch, sqlite_path, dsn, call):
    monkeypatch.delenv(DSN_ENV, raising=False)
    monkeypatch.setenv(DB_ENV, str(sqlite_path))
    from_sqlite = call()
    monkeypatch.delenv(DB_ENV)
    monkeypatch.setenv(DSN_ENV, dsn)
    return from_sqlite, call()


INJECTIONS = ["x' OR '1'='1", "x'; DROP TABLE facts; --", "task:a' --", "%", "task:%", "* ", "\" OR 1=1 --"]
SAME_ANSWER_CASES = [
    {}, {"limit": 200}, {"subject": "task:a", "predicate": "status"},
    *({"subject": "task:a", "predicate": "status", k: t}
      for k in ("valid_at", "recorded_at") for t in (BEFORE, AFTER, T1)),
    {"subject": "task:a", "predicate": "status", "valid_at": BEFORE, "recorded_at": AFTER},
    {"subject": "task:a", "predicate": "status", "valid_at": AFTER, "recorded_at": BEFORE},
    {"subject": "task:a", "predicate": "status", "valid_at": "2026-11-01T13:00:00+02:00"},
    {"valid_at": "2026-11-01T06:30:00-05:30", "limit": 200},
    {"subject": "task:a", "predicate": "owner"}, {"valid_at": AFTER, "limit": 200},
    {"predicate": "status", "limit": 200},
    *({"predicate": "status", "min_trust": g} for g in graph.TRUST_GRADES),
    *({"predicate": "status", "limit": n} for n in (1, 3, 6, 7)),
    {"subject": "x" * 256},
    *({k: v} for v in INJECTIONS for k in ("subject", "predicate")),
]


@pytest.mark.parametrize("kwargs", SAME_ANSWER_CASES, ids=lambda k: json.dumps(k)[:60])
def test_pg_answers_equal_sqlite_for_the_same_rows(pg, sqlite_twin, clean_env, kwargs):
    from_sqlite, from_pg = _both(clean_env, sqlite_twin, pg.dsn(), lambda: graph.query(**kwargs))
    assert from_pg == from_sqlite
    assert from_pg["available"] is True


def test_pg_stats_equal_sqlite(pg, sqlite_twin, clean_env):
    from_sqlite, from_pg = _both(clean_env, sqlite_twin, pg.dsn(), graph.stats)
    assert from_pg == from_sqlite == {
        "available": True, "entities": 6, "evidence": 2, "facts": 8, "active_facts": 7, "superseded_facts": 1,
        "by_trust": {"measured_live": 5, "sourced": 1, "inferred": 1, "not_tested": 1},
    }


@pytest.mark.parametrize("recent", [0, 1, 3, 8, 50])
def test_pg_overview_equals_sqlite(pg, sqlite_twin, clean_env, recent):
    from_sqlite, from_pg = _both(clean_env, sqlite_twin, pg.dsn(), lambda: graph.overview(recent))
    assert from_pg == from_sqlite
    assert from_pg["by_kind"] == {"task": 6}
    # Newest first, then fact_id by bytes ("fa" < "fz"); not the superseded f1 nor the orphan.
    assert [f["subject_id"] for f in from_pg["recent_facts"]] == [
        "task:a", "task:b", "task:c", "task:d", "task:alpha", "task:Zed"][:recent]


BUSY_ENTITY = ("note:busy", "note", "BUSY", T0)
BUSY_FACTS = [(f"busy{i}", "note:busy", f"p{i}", "v", "sourced", "ev1", T0, None, f"2026-11-02T00:00:{i:02d}Z",
               None, None) for i in range(10)]


def test_pg_spread_recent_facts_equal_sqlite(pg, clean_env, tmp_path):
    """One subject with 10 newer facts: both stores give each subject's newest first, then the busy subject's
    next ones, in the same order (ties by fact_id in bytes: "fa" before "fz")."""
    twin = tmp_path / "busy.sqlite"
    lite = sqlite3.connect(twin)
    lite.executescript(SCHEMA_SQL)
    _insert(lite.execute, "?")
    lite.execute("INSERT INTO entities VALUES (?, ?, ?, ?)", BUSY_ENTITY)
    for row in BUSY_FACTS:
        lite.execute("INSERT INTO facts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", row)
    lite.commit()
    lite.close()
    db = sql.Identifier(pg.db)
    with pg.admin(pg.db) as con:
        con.execute("CREATE SCHEMA busy")
        con.execute("SET search_path = busy")
        con.execute(SCHEMA_SQL)
        _insert(con.execute, "%s")
        con.execute("INSERT INTO entities VALUES (%s, %s, %s, %s)", BUSY_ENTITY)
        for row in BUSY_FACTS:
            con.execute("INSERT INTO facts VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)", row)
        con.execute("GRANT USAGE ON SCHEMA busy TO facts_probe")
        con.execute("GRANT SELECT ON ALL TABLES IN SCHEMA busy TO facts_probe")
    with pg.admin() as admin:
        admin.execute(sql.SQL("ALTER ROLE facts_probe IN DATABASE {} SET search_path = busy").format(db))
    try:
        for recent in (1, 5, 7, 8, 12, 50):
            from_sqlite, from_pg = _both(clean_env, twin, pg.dsn("facts_probe"), lambda: graph.overview(recent))
            assert from_pg == from_sqlite
            assert [(f["subject_id"], f["predicate"]) for f in from_pg["recent_facts"]] == [
                ("note:busy", "p9"), ("task:a", "status"), ("task:b", "status"), ("task:c", "status"),
                ("task:d", "status"), ("task:alpha", "status"), ("task:Zed", "status"),
                *(("note:busy", f"p{i}") for i in range(8, -1, -1))][:recent]
    finally:
        with pg.admin() as admin:
            admin.execute(sql.SQL("ALTER ROLE facts_probe IN DATABASE {} RESET search_path").format(db))
        with pg.admin(pg.db) as con:
            con.execute("DROP SCHEMA busy CASCADE")


def test_pg_hub_orient_through_the_mcp_server(pg):
    from hub_mcp import orient, server

    async def run():
        res = await server.mcp.call_tool("hub_orient", {})
        return json.loads("".join(c.text for c in res.content if c.type == "text"))

    answer = asyncio.run(run())
    assert answer["graph"]["store"] == "postgres"
    assert answer["graph"]["stats"]["facts"] == 8 and answer["graph"]["stats"]["active_facts"] == 7
    assert len(answer["graph"]["recent_facts"]) == 6
    assert orient.rendered_size(answer) <= orient.BUDGET_BYTES
    assert pg.db not in json.dumps(answer) and "facts_reader" not in json.dumps(answer)


def test_pg_g3_g4_g5_answers(pg):
    assert _ids(graph.query(subject="task:a", predicate="status")) == ["f2"]
    assert _ids(graph.query(subject="task:a", predicate="status", valid_at=BEFORE)) == ["f1"]
    assert _ids(graph.query(subject="task:a", predicate="status", recorded_at=BEFORE)) == ["f1"]
    assert _ids(graph.query(subject="task:a", predicate="status", valid_at=BEFORE, recorded_at=AFTER)) == []
    # G5: grade first, then subject_id by bytes ("task:Zed" < "task:a" < "task:alpha").
    assert _ids(graph.query(predicate="status", limit=200)) == ["fz", "f2", "fa", "f3", "f4", "f5"]
    assert _ids(graph.query(predicate="status", min_trust="sourced")) == ["fz", "f2", "fa", "f3"]
    # G4: the orphan row is in the table but never returned, and the database refuses a new one.
    assert _ids(graph.query(subject="task:a", predicate="owner")) == []
    assert "orphan" not in _ids(graph.query(limit=200))
    with pg.admin(pg.db) as con:
        assert con.execute("SELECT COUNT(*) FROM facts WHERE fact_id = 'orphan'").fetchone()[0] == 1
        with pytest.raises(psycopg.errors.ForeignKeyViolation):
            con.execute("INSERT INTO facts VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                        ("orphan2", *ORPHAN[1:]))


def test_pg_through_the_mcp_server(pg):
    from hub_mcp import server

    async def run():
        res = await server.mcp.call_tool("graph_query", {"subject": "task:a", "valid_at": BEFORE})
        text = "".join(c.text for c in res.content if c.type == "text")
        assert [f["fact_id"] for f in json.loads(text)["facts"]] == ["f1"]

    asyncio.run(run())


def test_pg_reader_session_is_read_only_with_a_5_second_timeout(pg):
    con = graph_pg.connect(pg.dsn())
    try:
        assert con.execute("SHOW transaction_read_only").fetchone()[0] == "on"
        assert con.execute("SHOW default_transaction_read_only").fetchone()[0] == "on"
        assert con.execute("SHOW statement_timeout").fetchone()[0] == "5s"
        with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
            con.execute("INSERT INTO entities VALUES ('x', 'k', 'l', %s)", (T0,))
    finally:
        con.close()


WRITES = [
    "INSERT INTO entities VALUES ('x', 'k', 'l', '2026-11-01T00:00:00Z')",
    "UPDATE facts SET object_value = 'x'",
    "DELETE FROM facts",
    "DROP TABLE facts",
    "CREATE TABLE t (x TEXT)",
    "CREATE TEMP TABLE t (x TEXT)",
]


@pytest.mark.parametrize("statement", WRITES)
def test_pg_facts_reader_cannot_write_even_with_read_only_off(pg, statement):
    with pg.raw("facts_reader") as con:
        assert con.execute("SHOW default_transaction_read_only").fetchone()[0] == "on"  # the role's setting
        # A read-only transaction may still make a temporary table; only the revoked TEMPORARY stops that one.
        with pytest.raises((psycopg.errors.ReadOnlySqlTransaction, psycopg.errors.InsufficientPrivilege)):
            con.execute(statement)
        con.execute("SET default_transaction_read_only = off")
        assert con.execute("SHOW transaction_read_only").fetchone()[0] == "off"
        with pytest.raises(psycopg.errors.InsufficientPrivilege):  # the grant holds where the setting does not
            con.execute(statement)
    assert graph.stats()["facts"] == 8


def _cancelled_after(con):
    start = time.monotonic()
    with pytest.raises(psycopg.errors.QueryCanceled):
        con.execute("SELECT pg_sleep(6)")
    return time.monotonic() - start


def test_pg_statement_over_5_seconds_is_cancelled(pg):
    con = graph_pg.connect(pg.dsn("facts_probe"))
    try:
        assert 4.5 < _cancelled_after(con) < 6
    finally:
        con.close()
    with pg.raw("facts_probe") as con:  # the role's own setting, without the reader's options
        assert 4.5 < _cancelled_after(con) < 6


def test_pg_readers_own_options_hold_without_the_role_settings(pg):
    with pg.admin() as admin:
        admin.execute("ALTER ROLE facts_probe RESET ALL")
    try:
        with pg.raw("facts_probe") as con:
            assert con.execute("SHOW statement_timeout").fetchone()[0] == "0"
        con = graph_pg.connect(pg.dsn("facts_probe"))
        try:
            assert con.execute("SHOW default_transaction_read_only").fetchone()[0] == "on"
            assert 4.5 < _cancelled_after(con) < 6
        finally:
            con.close()
    finally:
        with pg.admin() as admin:
            admin.execute("ALTER ROLE facts_probe SET default_transaction_read_only = on")
            admin.execute("ALTER ROLE facts_probe SET statement_timeout = '5s'")


@pytest.mark.parametrize("schema,message", [
    ("nofacts", "the graph has no table facts"), ("nonotes", "the graph's table evidence has no column notes"),
])
def test_pg_missing_table_or_column_is_named(pg, clean_env, schema, message):
    with pg.admin() as admin:
        admin.execute(sql.SQL("ALTER ROLE facts_probe IN DATABASE {} SET search_path = {}").format(
            sql.Identifier(pg.db), sql.Identifier(schema)))
    try:
        clean_env.setenv(DSN_ENV, pg.dsn("facts_probe"))
        for call in (graph.query, graph.stats):
            with pytest.raises(ValueError, match=f"^{message}$"):
                call()
    finally:
        with pg.admin() as admin:
            admin.execute(sql.SQL("ALTER ROLE facts_probe IN DATABASE {} RESET search_path").format(
                sql.Identifier(pg.db)))


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _leaks(pg, text, *extra):
    return [s for s in (pg.host, pg.port, pg.db, "facts_reader", str(pg.pgpass), *pg.passwords.values(), *extra)
            if s in text]


def test_pg_refused_sign_in_and_unreachable_server_are_errors_that_leak_nothing(pg, clean_env, tmp_path):
    wrong = tmp_path / "wrong-pgpass"
    wrong.write_text(f"*:*:*:*:{'not-' + pg.passwords['facts_reader']}\n")
    wrong.chmod(0o600)
    clean_env.setenv("PGPASSFILE", str(wrong))
    port = str(_free_port())
    for dsn in (pg.dsn(), pg.dsn(port=port)):
        clean_env.setenv(DSN_ENV, dsn)
        for call in (graph.query, graph.stats):
            with pytest.raises(ValueError, match="^the graph database cannot be reached") as exc:
                call()
            assert not _leaks(pg, str(exc.value), port, str(wrong), dsn)


@pytest.fixture(scope="session")
def tls(server):
    """TLS on the test server: a certificate for localhost and 127.0.0.1 from a test CA, written by the superuser's
    COPY into the data directory, so the same code works for a local server and CI's service container."""
    ca_key, ca_cert = _ca("hub-mcp test CA")
    key, cert = _server_cert(ca_key, ca_cert)
    _, other_ca = _ca("some other CA")
    paths = {"right": server.tmp / "ca.crt", "wrong": server.tmp / "other-ca.crt"}
    paths["right"].write_text(_pem(ca_cert))
    paths["wrong"].write_text(_pem(other_ca))
    with server.admin() as admin:
        data = admin.execute("SHOW data_directory").fetchone()[0]
        for name, pem in (("hubmcp-test.crt", _pem(cert)), ("hubmcp-test.key", _pem(key))):
            admin.execute(sql.SQL("COPY (SELECT unnest(string_to_array({}, E'\\n'))) TO {}").format(
                sql.Literal(pem.strip()), sql.Literal(f"{data}/{name}")))
        # COPY writes mode 0644, and the server refuses a key others can read; chmod runs as the server's user.
        admin.execute(sql.SQL("COPY (SELECT 1) TO PROGRAM {}").format(
            sql.Literal("chmod 600 " + shlex.quote(f"{data}/hubmcp-test.key"))))
        admin.execute(sql.SQL("ALTER SYSTEM SET ssl_cert_file = {}").format(sql.Literal(f"{data}/hubmcp-test.crt")))
        admin.execute(sql.SQL("ALTER SYSTEM SET ssl_key_file = {}").format(sql.Literal(f"{data}/hubmcp-test.key")))
        admin.execute("ALTER SYSTEM SET ssl = on")
        admin.execute("SELECT pg_reload_conf()")
    for _ in range(50):
        try:
            psycopg.connect(ADMIN_DSN, sslmode="require").close()
            break
        except psycopg.OperationalError:
            time.sleep(0.2)
    yield paths
    with server.admin() as admin:
        for name in ("ssl", "ssl_cert_file", "ssl_key_file"):
            admin.execute(sql.SQL("ALTER SYSTEM RESET {}").format(sql.Identifier(name)))
        admin.execute("SELECT pg_reload_conf()")


def test_pg_verify_full_with_the_wrong_ca_fails_the_connection(pg, tls, clean_env):
    clean_env.setenv(DSN_ENV, pg.dsn(sslmode="verify-full", sslrootcert=tls["right"]))
    assert graph.stats()["facts"] == 8  # the right CA connects, so the failure below is the CA's
    con = graph_pg.connect(pg.dsn(sslmode="verify-full", sslrootcert=tls["right"]))
    try:
        assert con.info.pgconn.ssl_in_use
    finally:
        con.close()
    dsn = pg.dsn(sslmode="verify-full", sslrootcert=tls["wrong"])
    clean_env.setenv(DSN_ENV, dsn)
    for call in (graph.query, graph.stats):
        with pytest.raises(ValueError, match="^the graph database cannot be reached") as exc:
            call()
        assert not _leaks(pg, str(exc.value), str(tls["wrong"]), dsn)
