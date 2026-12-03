import copy
import json
from pathlib import Path

SERVICE = Path(__file__).resolve().parents[1]
GRAPHS = sorted((SERVICE / "graphs").glob("*.json"))
STARTER = {p.stem: p for p in GRAPHS}


def starter(name: str) -> dict:
    return json.loads(STARTER[name].read_text(encoding="utf-8"))


def mutate(name: str, change) -> dict:
    """A deep copy of a starter graph with `change(data)` applied."""
    data = copy.deepcopy(starter(name))
    change(data)
    return data


def node(data: dict, node_id: str) -> dict:
    return next(n for n in data["nodes"] if n["id"] == node_id)


def edge(data: dict, source: str, on=None, target=None) -> dict:
    return next(
        e for e in data["edges"] if e["from"] == source and e.get("on") == on and (target is None or e["to"] == target)
    )


def minimal(nodes: list, edges: list, entry: str = "w", panels: list | None = None) -> dict:
    """A small graph with one declared connection, for cases a starter graph cannot show cleanly."""
    data = {
        "format": "loop-engine-graph/v1",
        "graph": "test/v1",
        "entry": entry,
        "connections": {"omniroute": {"adapter": "openai-compatible"}},
        "nodes": nodes,
        "edges": edges,
    }
    if panels is not None:
        data["panels"] = panels
    return data


def worker(node_id: str, model: str = "builder") -> dict:
    return {"id": node_id, "kind": "worker", "runner": {"connection": "omniroute", "model": model}}


# --- Runtime tests (spec 0019): no test reaches beyond loopback -------------------------------------------------------

import ipaddress  # noqa: E402
import socket  # noqa: E402

import pytest  # noqa: E402

_real_connect = socket.socket.connect


def _loopback_only(self, address):
    if self.family in (socket.AF_INET, socket.AF_INET6):
        host = address[0]
        try:
            loopback = ipaddress.ip_address(host).is_loopback
        except ValueError:
            loopback = host == "localhost"
        if not loopback:
            raise AssertionError("a test tried to reach a non-loopback address")
    return _real_connect(self, address)


@pytest.fixture(autouse=True)
def _no_external_network(monkeypatch):
    """Every test runs offline: a connection to anything but loopback fails the test (no live model call)."""
    monkeypatch.setattr(socket.socket, "connect", _loopback_only)


# --- PostgreSQL 16 for the PostgreSQL store's tests (spec 0020) --------------------------------------------------------

import os  # noqa: E402
import secrets as _secrets  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import tempfile  # noqa: E402

PG_BIN = ("/usr/lib/postgresql/16/bin", "/opt/homebrew/opt/postgresql@16/bin", "/usr/local/opt/postgresql@16/bin")


def _pg_tool(name: str) -> str | None:
    for directory in PG_BIN:
        if (Path(directory) / name).exists():
            return str(Path(directory) / name)
    return shutil.which(name)


def _pg_unavailable(reason: str):
    if os.environ.get("LOOP_ENGINE_REQUIRE_PG") == "1":
        pytest.fail(f"PostgreSQL is required (LOOP_ENGINE_REQUIRE_PG=1): {reason}")
    pytest.skip(reason)


class PgServer:
    """A PostgreSQL 16 server the tests sign in to with a password they never put in a DSN: it is in a libpq
    password file (mode 0600), named by the DSN's `passfile`, as PGPASSFILE names it in a deployment."""

    def __init__(self, base: dict, password: str, passfile: str) -> None:
        self.base, self.password, self.passfile = base, password, passfile

    def dsn(self, dbname: str = "postgres", **extra) -> str:
        keys = {**self.base, "dbname": dbname, "passfile": self.passfile, **extra}
        return " ".join(f"{k}={v}" for k, v in keys.items())

    def admin(self):
        import psycopg

        return psycopg.connect(self.dsn(), autocommit=True)

    def fresh_db(self, schema: bool = True) -> str:
        """A new database, with sql/loop_schema.sql applied, and its DSN (no password)."""
        import psycopg

        name = "loop_pg_" + _secrets.token_hex(6)
        with self.admin() as con:
            con.execute(f"CREATE DATABASE {name}")
        if schema:
            with psycopg.connect(self.dsn(name), autocommit=True) as con:
                con.execute((SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        return name

    def drop_db(self, name: str) -> None:
        with self.admin() as con:
            con.execute(f"DROP DATABASE IF EXISTS {name} WITH (FORCE)")


@pytest.fixture(scope="session")
def pg_server():
    """TEST_PG_DSN's server (CI's service container), else a throwaway PostgreSQL 16 cluster under /tmp with
    scram-sha-256 sign-in on a Unix socket only, stopped and removed afterwards; skips without either, and fails
    instead with LOOP_ENGINE_REQUIRE_PG=1."""
    try:
        import psycopg
        from psycopg.conninfo import conninfo_to_dict
    except ImportError:
        _pg_unavailable("psycopg is not installed (the pg extra)")
    scratch = tempfile.mkdtemp(prefix="le-pg16-", dir="/tmp")
    passfile = os.path.join(scratch, "pgpass")
    cluster = None
    try:
        dsn = os.environ.get("TEST_PG_DSN")
        if dsn:
            base = conninfo_to_dict(dsn)
            password = str(base.pop("password", ""))
            base.pop("dbname", None)
        else:
            initdb, pg_ctl = _pg_tool("initdb"), _pg_tool("pg_ctl")
            if initdb is None or pg_ctl is None:
                _pg_unavailable("set TEST_PG_DSN, or install PostgreSQL 16's initdb and pg_ctl")
            password = "pw-" + _secrets.token_hex(12)
            pwfile = os.path.join(scratch, "pw")
            Path(pwfile).write_text(password + "\n", encoding="utf-8")
            cluster = os.path.join(scratch, "data")
            env = {**os.environ, "LC_ALL": "C"}  # macOS's postmaster refuses to start without a valid LC_ALL
            subprocess.run(
                [initdb, "-D", cluster, "-U", "postgres", "--auth=scram-sha-256", f"--pwfile={pwfile}", "-E", "UTF8",
                 "--locale=C", "--no-sync"],
                check=True, capture_output=True, timeout=120, env=env,
            )
            os.unlink(pwfile)
            options = f"-k {scratch} -c listen_addresses='' -p 5433 -c fsync=off"
            subprocess.run(
                [pg_ctl, "-D", cluster, "-o", options, "-l", os.path.join(scratch, "log"), "-w", "start"],
                check=True, capture_output=True, timeout=120, env=env,
            )
            base = {"host": scratch, "port": "5433", "user": "postgres"}
        Path(passfile).write_text(f"*:*:*:{base.get('user', 'postgres')}:{password}\n", encoding="utf-8")
        os.chmod(passfile, 0o600)
        server = PgServer(base, password, passfile)
        try:
            with server.admin() as con:
                version = con.execute("SHOW server_version_num").fetchone()[0]
        except psycopg.Error as exc:
            _pg_unavailable(f"cannot reach the PostgreSQL server ({exc.__class__.__name__})")
        if int(version) // 10000 != 16:
            _pg_unavailable(f"the server is PostgreSQL {int(version) // 10000}, not 16")
        yield server
    finally:
        if cluster is not None:
            subprocess.run([_pg_tool("pg_ctl"), "-D", cluster, "-m", "immediate", "-w", "stop"],
                           capture_output=True, timeout=120)
        shutil.rmtree(scratch, ignore_errors=True)


@pytest.fixture
def pg_db(pg_server):
    """A fresh database with schema loop, dropped after the test; yields its DSN (no password in it)."""
    name = pg_server.fresh_db()
    yield pg_server.dsn(name)
    pg_server.drop_db(name)
