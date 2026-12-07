#!/usr/bin/env python3
"""The cross-service proof (spec 0027): hub-mcp, `loop-engine serve`, PostgreSQL 16 and the fact graph, with no mock
between them.

    PYTHONPATH=services/mcp/src <hub-mcp's python> scripts/e2e_loop_mcp_facts.py --loop-engine-python <its python>

It runs from the repository root under hub-mcp's interpreter, so it imports hub_mcp and psycopg, and never
loop_engine: loop-engine runs only as processes (`migrate`, `serve`, `emit-facts`) under its own interpreter, from
its own folder (AGENTS.md rule 9), and every run is started and driven over HTTP, by hub-mcp's tools calling serve.
The server is the superuser key=value DSN in E2E_PG_DSN (a throwaway server only: the proof makes and drops a
database and the roles e2e_loop_engine, facts_loader and facts_reader), or else a cluster of its own made with
PostgreSQL 16's initdb and pg_ctl under /tmp, on a Unix socket only, removed afterwards.

In that database it applies facts-db's three tables with facts_loader's and facts_reader's grants, and loop-engine's
schema with `migrate`, run twice. Every role signs in with a random password from a libpq password file, so no DSN
holds one. Then it starts `serve` on a free loopback port with a random bearer token and the nineteen starter graphs,
and checks, in order, the numbered acceptance lines of spec 0027 (one `ok` line each), with spec 0031's check (the
pressure gate's typed absence, a collision overridden through loop_start with an audited force_reason, and reclaim)
and spec 0038's (a live chat turn with a workbench agent, against a stand-in OpenAI-compatible provider on loopback
that this script serves, written to loop.usage_ledger; a key not mounted and a ceiling reached, refused with no call)
and spec 0039's (the shared task board: a task made, claimed, refused to a second agent, handed off and commented on
through hub-mcp's work_* tools and serve, its timeline read back through facts_reader, and the schema's grants)
and spec 0041's (the knowledge graph: a delivered run's receipt facts in loop.runtime_facts, hub-mcp's ontology_read,
facts_assert through serve, facts_neighbors, facts_blast_radius, facts_path and facts_contradictions over the notebook's
and the runtime facts, a supersession, and rag_search, audited through serve and read-only through facts_reader)
and spec 0046's (a connector bound to an agent, a box launched as a dry run and a live one refused with live boxes
off, read back through facts_reader, which reads the boxes and never their events) and spec 0047's (a scheduled trigger
of contradiction-resolve made, enabled and run now through serve with its scheduler off, its run started, read back
through facts_reader, which may not change it) and spec 0048's (a dry topology-route run asked to apply, paused at
its approval, approved and previewing would_update with no agent changed, and a dry graph-evolve run over the runs so
far) before the teardown. Whatever happens, it stops
every process it started and drops what it made. Exit 0 when every check passed, 1 when one failed, 2 when it could
not set up. No output holds a password, the token or the DSN.
"""

from __future__ import annotations

import argparse
import contextlib
import datetime
import json
import os
import secrets
import selectors
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from hub_mcp import auth, graph, loop_control, loops, server, smoke

ROOT = Path(__file__).resolve().parent.parent
LOOP_ENGINE = ROOT / "services" / "loop-engine"
GRAPHS = LOOP_ENGINE / "graphs"
FACTS_TABLES = LOOP_ENGINE / "tests" / "facts_db_tables.sql"  # facts-db's init.sql tables, copied (spec 0021)
DSN_ENV = "E2E_PG_DSN"
TOKEN_ENV = "LOOP_ENGINE_API_TOKEN"
ROLES = ("e2e_loop_engine", "facts_loader", "facts_reader")
PR_GRAPH = "pr-review-loop.json"
AUDIT_GRAPH = "high-risk-security-audit-loop.json"
SUPERVISED_GRAPH = "supervised-lane-loop.json"
HIGH_RISK_FILE = "hosts/x.yaml"  # touches.hosts: the audit graph's risk diamond answers YES
BAD_CHANGED = (["../secret"], ["/etc/passwd"], ["p"] * 201)  # traversal, absolute, one over the limit
FACTS_PER_RUN = 6  # spec 0021's six predicates; both runs here review a change, so each has reviewed_diff_sha256
WAIT = 60
PG_BIN_DIRS = ("/usr/lib/postgresql/16/bin", "/opt/homebrew/opt/postgresql@16/bin", "/usr/local/opt/postgresql@16/bin")
ADMINS = frozenset({"lab-admins"})
VIEWERS = frozenset({"lab-viewers"})


class Failed(Exception):
    """A check that did not hold; its text is ours, never a secret."""


def expect(cond: object, what: str) -> None:
    if not cond:
        raise Failed(what)


def ok(n: str, name: str, detail: str) -> None:
    print(f"ok {n} {name}: {detail}", flush=True)


@contextlib.contextmanager
def caller(groups: frozenset[str]):
    """hub-mcp's verified caller for the calls inside, as its BearerAuthMiddleware sets it for a signed-in request."""
    token = auth._caller.set(groups)
    try:
        yield
    finally:
        auth._caller.reset(token)


# --- the PostgreSQL 16 server ----------------------------------------------------------------------------------------


def _pg_tool(name: str) -> str:
    found = shutil.which(name)
    for d in PG_BIN_DIRS:
        if not found and os.access(os.path.join(d, name), os.X_OK):
            found = os.path.join(d, name)
    if not found:
        raise Failed(f"no {DSN_ENV} and no PostgreSQL 16 {name} on PATH or in {', '.join(PG_BIN_DIRS)}")
    return found


@contextlib.contextmanager
def pg_server():
    """(the superuser's conninfo dict, the cluster's folder or None): E2E_PG_DSN's server, or a throwaway cluster,
    stopped and removed afterwards."""
    if os.environ.get(DSN_ENV, "").strip():
        yield conninfo_to_dict(os.environ[DSN_ENV]), None
        return
    initdb, pg_ctl = _pg_tool("initdb"), _pg_tool("pg_ctl")
    base = Path(tempfile.mkdtemp(prefix="e2e-pg-", dir="/tmp"))  # short: a socket path has a length limit
    password = secrets.token_hex(16)
    env = {**os.environ, "LC_ALL": "C"}  # macOS: a cluster without it can stop on "postmaster became multithreaded"
    try:
        (base / "pw").write_text(password + "\n")
        subprocess.run([initdb, "-D", str(base / "data"), "-U", "postgres", "-A", "scram-sha-256",
                        f"--pwfile={base / 'pw'}", "-E", "UTF8", "--no-locale"],
                       check=True, capture_output=True, env=env)
        subprocess.run([pg_ctl, "-D", str(base / "data"), "-l", str(base / "log"), "-w", "-o",
                        f"-k {base} -c listen_addresses=''", "start"], check=True, capture_output=True, env=env)
        try:
            yield {"host": str(base), "port": "5432", "user": "postgres", "password": password}, base
        finally:
            subprocess.run([pg_ctl, "-D", str(base / "data"), "-m", "immediate", "stop"], capture_output=True, env=env)
    finally:
        shutil.rmtree(base, ignore_errors=True)


class Database:
    """A new database on the server and the three roles, each signing in from the password file."""

    def __init__(self, admin: dict, work: Path) -> None:
        self.admin = admin
        self.name = f"e2e_{secrets.token_hex(6)}"
        self.passwords = {r: secrets.token_hex(16) for r in ROLES}
        self.pgpass = work / "pgpass"
        self.pgpass.write_text("".join(f"*:*:{self.name}:{r}:{p}\n" for r, p in self.passwords.items()))
        self.pgpass.chmod(0o600)

    def dsn(self, role: str) -> str:
        """A key=value DSN for role, with no password (loop-engine and hub-mcp both refuse one)."""
        keys = {k: v for k, v in self.admin.items() if k in ("host", "port", "sslmode")}
        return make_conninfo(**keys, dbname=self.name, user=role)

    def connect_admin(self, dbname: str | None = None) -> psycopg.Connection:
        keys = dict(self.admin)
        if dbname:
            keys["dbname"] = dbname
        return psycopg.connect(make_conninfo(**keys), autocommit=True, connect_timeout=10)

    def connect(self, role: str) -> psycopg.Connection:
        return psycopg.connect(self.dsn(role), passfile=str(self.pgpass), autocommit=True, connect_timeout=10)

    def create(self) -> None:
        with self.connect_admin() as con:
            version = con.execute("SHOW server_version_num").fetchone()[0]
            expect(160000 <= int(version) < 170000, f"the server is PostgreSQL {version}, not 16")
            for role in ROLES:
                con.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(
                    sql.Identifier(role), sql.Literal(self.passwords[role])))
            # facts-db's reader starts every session read-only (spec 0015); so does hub-mcp's own connection.
            con.execute("ALTER ROLE facts_reader SET default_transaction_read_only = on")
            db = sql.Identifier(self.name)
            con.execute(sql.SQL("CREATE DATABASE {}").format(db))
            con.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(db))
            con.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO e2e_loop_engine, facts_loader, facts_reader").format(db))
            con.execute(sql.SQL("GRANT CREATE ON DATABASE {} TO e2e_loop_engine").format(db))  # migrate makes schema loop
        with self.connect_admin(self.name) as con:
            con.execute(FACTS_TABLES.read_text(encoding="utf-8"))
            con.execute("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
            con.execute("GRANT USAGE ON SCHEMA public TO facts_loader, facts_reader")
            con.execute("GRANT SELECT, INSERT ON public.entities, public.evidence, public.facts TO facts_loader")
            con.execute("GRANT SELECT ON public.entities, public.evidence, public.facts TO facts_reader")

    def grant_loop_reads(self) -> None:
        """hub-mcp's README: the reader also gets USAGE on schema loop and SELECT on runs, steps and events, never
        steer_inbox."""
        with self.connect_admin(self.name) as con:
            con.execute("GRANT USAGE ON SCHEMA loop TO facts_reader")
            con.execute("GRANT SELECT ON loop.runs, loop.steps, loop.events TO facts_reader")

    def drop(self) -> None:
        with self.connect_admin() as con:
            con.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(self.name)))
            for role in ROLES:
                con.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))

    def gone(self) -> bool:
        """Whether the database and the three roles are dropped."""
        with self.connect_admin() as con:
            dbs = con.execute("SELECT count(*) FROM pg_database WHERE datname = %s", (self.name,)).fetchone()[0]
            roles = con.execute("SELECT count(*) FROM pg_roles WHERE rolname = ANY(%s)", (list(ROLES),)).fetchone()[0]
        return dbs == 0 and roles == 0


# --- loop-engine, as processes ---------------------------------------------------------------------------------------


class LoopEngine:
    def __init__(self, python: str, db: Database, token: str) -> None:
        self.python, self.db, self.token = python, db, token
        self.env = {
            "PATH": os.environ.get("PATH", ""),
            "PYTHONPATH": str(LOOP_ENGINE / "src"),
            "PGPASSFILE": str(db.pgpass),
            "LOOP_ENGINE_PG_DSN": db.dsn("e2e_loop_engine"),
            TOKEN_ENV: token,
            "LC_ALL": "C.UTF-8",
        }

    def argv(self, *args: str) -> list[str]:
        return [self.python, "-B", "-m", "loop_engine", *args]

    def run(self, *args: str, want: int = 0) -> str:
        proc = subprocess.run(self.argv(*args), cwd=LOOP_ENGINE, env=self.env, capture_output=True, text=True,
                              timeout=WAIT)
        if proc.returncode != want:
            raise Failed(f"loop-engine {args[0]} exited {proc.returncode}, not {want}: {proc.stderr.strip()[-400:]}")
        return proc.stdout

    @contextlib.contextmanager
    def serve(self):
        """`serve` on a free loopback port with the token and the starter graphs; yields its base URL and stops it."""
        proc = subprocess.Popen(
            self.argv("serve", "--pg-dsn-env", "LOOP_ENGINE_PG_DSN", "--host", "127.0.0.1", "--port", "0",
                      "--bearer-token-env", TOKEN_ENV, "--graphs-dir", str(GRAPHS)),
            cwd=LOOP_ENGINE, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        try:
            line = _first_line(proc, 30)
            expect("listening on http://127.0.0.1:" in line and "bearer token required" in line,
                   f"serve did not start: {line.strip()[:300]}")
            url = line.split("listening on ", 1)[1].split(" ", 1)[0]
            yield url, proc
        finally:
            proc.terminate()
            try:
                proc.wait(10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(10)


def _first_line(proc: subprocess.Popen, timeout: float) -> str:
    sel = selectors.DefaultSelector()
    sel.register(proc.stdout, selectors.EVENT_READ)
    try:
        if not sel.select(timeout):
            raise Failed(f"no line from the process within {timeout} seconds")
        return proc.stdout.readline()
    finally:
        sel.close()


def http_status(url: str, token: str | None) -> int:
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"} if token else {})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=10) as resp:
            return resp.status
    except urllib.error.HTTPError as exc:
        exc.close()
        return exc.code
    except (urllib.error.URLError, OSError):
        return 0  # nothing listening yet


def get_json(url: str, token: str) -> tuple[int, dict]:
    """GET from serve itself with the token; its HTTP status and JSON body."""
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        exc.close()
        return exc.code, {}


def post_status(url: str, token: str, body: dict) -> int:
    """POST body as JSON to serve itself with the token; its HTTP status."""
    return post_json(url, token, body)[0]


def post_json(url: str, token: str, body: dict) -> tuple[int, dict]:
    """POST body as JSON to serve itself with the token; its HTTP status and JSON body (a refusal's too)."""
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read().decode("utf-8") or "{}")
        except ValueError:
            return exc.code, {}
        finally:
            exc.close()


def port_open(url: str) -> bool:
    host, port = url.removeprefix("http://").split(":")
    with contextlib.suppress(OSError), socket.create_connection((host, int(port)), timeout=2):
        return True
    return False


# --- hub-mcp ---------------------------------------------------------------------------------------------------------


def wait_status(run_id: str, *want: str) -> dict:
    """loop_run_detail, read from PostgreSQL through facts_reader, polled until the run is one of `want`."""
    deadline = time.monotonic() + WAIT
    while True:
        detail = server.loop_run_detail(run_id)
        status = detail.get("run", {}).get("status") if detail.get("available") else None
        if status in want:
            return detail
        if status in ("ABORTED", "FAILED") or time.monotonic() > deadline:
            raise Failed(f"run {run_id} is {status or detail.get('reason')}, waiting for {' or '.join(want)}")
        time.sleep(0.2)


def started(answer: dict, what: str) -> dict:
    expect(answer.get("ok") is True and answer.get("status") == 202,
           f"{what}: {json.dumps({k: answer.get(k) for k in ('available', 'ok', 'status', 'reason', 'detail')})}")
    return answer["result"]


def load_facts(db: Database, text: str, work: Path) -> None:
    """The loader's way (spec 0021): the emitted SQL through psql as facts_loader, stopping at the first error."""
    path = work / "facts.sql"
    path.write_text(text, encoding="utf-8")
    proc = subprocess.run(["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", db.dsn("facts_loader"), "-f", str(path)],
                          env={**os.environ, "PGPASSFILE": str(db.pgpass)}, capture_output=True, text=True,
                          timeout=WAIT)
    if proc.returncode != 0:
        raise Failed(f"psql as facts_loader exited {proc.returncode}: {proc.stderr.strip()[-300:]}")


def mcp_tool(client: smoke.Client, rpc_id: int, name: str, arguments: dict) -> dict:
    result = client.rpc("/mcp", "tools/call", {"name": name, "arguments": arguments}, rpc_id)
    payload, _ = smoke._tool_payload(result, name)
    return payload


@contextlib.contextmanager
def hub_mcp_http(env: dict):
    """hub-mcp itself, streamable HTTP on a free loopback port without sign-in (--allow-insecure-local)."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    proc = subprocess.Popen(
        [sys.executable, "-B", "-m", "hub_mcp", "--transport", "streamable-http", "--host", "127.0.0.1",
         "--port", str(port), "--allow-insecure-local"],
        cwd=ROOT / "services" / "mcp", env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    url = f"http://127.0.0.1:{port}"
    try:
        deadline = time.monotonic() + 30
        while http_status(url + "/healthz", None) != 200:
            expect(proc.poll() is None and time.monotonic() < deadline, "hub-mcp over HTTP did not start")
            time.sleep(0.2)
        yield url, proc
    finally:
        proc.terminate()
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(10)


# --- the checks ------------------------------------------------------------------------------------------------------


def checks(le: LoopEngine, db: Database, work: Path) -> int:
    # 1. Schema: facts-db's tables and grants, then migrate twice.
    db.create()
    first = le.run("migrate", "--pg-dsn-env", "LOOP_ENGINE_PG_DSN")
    second = le.run("migrate", "--pg-dsn-env", "LOOP_ENGINE_PG_DSN")
    expect(first == second and "schema loop ready" in first, "migrate's second run did not answer as its first")
    db.grant_loop_reads()
    ok("1", "schema", f"facts-db's 3 tables with facts_loader and facts_reader grants; {first.strip()}, twice")

    token_file = work / "loop-api-token"
    token_file.write_text(le.token + "\n")
    token_file.chmod(0o600)
    bad_token_file = work / "wrong-token"
    bad_token_file.write_text(secrets.token_urlsafe(32) + "\n")
    for name in (graph.GRAPH_DB_ENV, loops.LOOP_DB_ENV):
        os.environ.pop(name, None)
    os.environ.update({graph.GRAPH_DSN_ENV: db.dsn("facts_reader"), "PGPASSFILE": str(db.pgpass)})

    with le.serve() as (url, proc):
        os.environ[loop_control.URL_ENV] = url
        n = 1

        # 2. Auth: serve's bearer token, and hub-mcp's admin and reader groups.
        expect(http_status(url + "/healthz", None) == 200, "GET /healthz without a token is not 200")
        expect(http_status(url + "/graphs", None) == 401, "GET /graphs without a token is not 401")
        expect(http_status(url + "/graphs", secrets.token_urlsafe(32)) == 401, "GET /graphs with a wrong token is not 401")
        expect(http_status(url + "/graphs", le.token) == 200, "GET /graphs with the token is not 200")
        os.environ[loop_control.TOKEN_FILE_ENV] = str(bad_token_file)
        with caller(ADMINS):
            wrong = server.loop_graphs()
        expect(wrong.get("ok") is False and wrong.get("reason") == "loop_api_unauthorized",
               f"hub-mcp with a wrong token: {wrong.get('reason')}")
        os.environ[loop_control.TOKEN_FILE_ENV] = str(token_file)
        with caller(VIEWERS):
            viewer_graphs = server.loop_graphs()
            viewer_start = server.loop_start(PR_GRAPH, run_id="e2e-viewer-start", dry_run=True)
        expect(viewer_graphs.get("ok") is True, f"loop_graphs for lab-viewers: {viewer_graphs.get('reason')}")
        expect(viewer_start == {"available": False, "reason": "forbidden_admin_required"},
               f"loop_start for lab-viewers: {viewer_start}")
        expect(server.loop_run_detail("e2e-viewer-start").get("reason") == "run_not_found",
               "lab-viewers' refused loop_start still made a run")
        n += 1
        ok(str(n), "auth", "serve: /healthz 200, /graphs 401 without or with a wrong token, 200 with it; hub-mcp: "
           "wrong token loop_api_unauthorized, lab-viewers may loop_graphs, loop_start forbidden_admin_required")

        # 3. loop_graphs: the nineteen starter graphs from live GET /graphs, and one's topology from GET /graphs/<name>.
        with caller(ADMINS):
            listed = server.loop_graphs()
        expect(listed.get("ok") is True, f"loop_graphs: {listed.get('reason')}")
        entries = listed["result"]["graphs"]
        files = sorted(p.name for p in GRAPHS.glob("*.json"))
        expect(len(files) == 19 and sorted(e.get("name") for e in entries) == files,
               f"loop_graphs lists {[e.get('name') for e in entries]}, the folder {files}")
        expect(all(e.get("valid") is True for e in entries), "a starter graph is not valid in GET /graphs")
        # Spec 0028: the real nodes and edges of the supervised lane, as the file has them, and no path.
        status, topo = get_json(url + "/graphs/" + SUPERVISED_GRAPH, le.token)
        source = json.loads((GRAPHS / SUPERVISED_GRAPH).read_text(encoding="utf-8"))
        expect(status == 200 and topo.get("valid") is True and topo.get("entry") == source["entry"],
               f"GET /graphs/{SUPERVISED_GRAPH} answered {status}")
        expect([n_["id"] for n_ in topo.get("nodes", [])] == [n_["id"] for n_ in source["nodes"]]
               and [(e["from"], e["to"], e["on"]) for e in topo.get("edges", [])]
               == [(e["from"], e["to"], e.get("on")) for e in source["edges"]],
               "GET /graphs/<name>'s nodes and edges are not the file's")
        expect(str(GRAPHS) not in json.dumps(topo) and "connection" not in json.dumps(topo),
               "GET /graphs/<name> names a path or a connection")
        expect(http_status(url + "/graphs/" + SUPERVISED_GRAPH, None) == 401, "GET /graphs/<name> without a token")
        n += 1
        ok(str(n), "loop_graphs", f"{len(entries)} valid graphs: {', '.join(files)}; {SUPERVISED_GRAPH}'s topology: "
           f"{len(topo['nodes'])} nodes, {len(topo['edges'])} edges")

        # 4. A dry run of pr-review-loop, started by loop_start, read back from PostgreSQL until DELIVERED.
        pr_run = f"e2e-pr-{secrets.token_hex(4)}"
        with caller(ADMINS):
            result = started(server.loop_start(PR_GRAPH, run_id=pr_run, dry_run=True), "loop_start")
        expect(result.get("run_id") == pr_run, "loop_start answered another run id")
        pr = wait_status(pr_run, "DELIVERED")
        expect(pr["store"] == "postgres" and pr["receipt"]["receipt_sha256_matches"] is True,
               "the DELIVERED run's receipt does not match its sha256")
        listed_runs = server.loop_runs(status="DELIVERED")
        expect(pr_run in {r["run_id"] for r in listed_runs.get("runs", [])}, "loop_runs does not list the run")
        n += 1
        ok(str(n), "dry run", f"{PR_GRAPH} {pr_run} DELIVERED at {pr['run']['final_node']}, "
           f"{pr['steps_total']} steps, receipt sha256 matches, in loop_runs")

        # migrate again with a run in the tables: it keeps the run.
        expect(le.run("migrate", "--pg-dsn-env", "LOOP_ENGINE_PG_DSN") == first, "migrate's third run differs")
        expect(server.loop_run_detail(pr_run).get("run", {}).get("status") == "DELIVERED", "migrate lost the run")

        # 5. Start, pause, steer, approve, resume, all over HTTP: the high-risk audit, started by loop_start with a dry
        # run's changed_files (POST /runs), paused at its sign-off ask, then driven through hub-mcp and serve.
        audit_run = f"e2e-audit-{secrets.token_hex(4)}"
        with caller(ADMINS):
            for paths in BAD_CHANGED:  # hub-mcp refuses them before any call...
                try:
                    server.loop_start(AUDIT_GRAPH, run_id=audit_run, dry_run=True, changed_files=paths)
                except ValueError:
                    continue
                raise Failed(f"loop_start took changed_files {paths[:2]}")
        for paths in BAD_CHANGED:  # ...and serve refuses them itself: 422, with no run
            expect(post_status(url + "/runs", le.token, {"graph": AUDIT_GRAPH, "run_id": audit_run,
                                                         "changed_files": paths}) == 422,
                   f"POST /runs with changed_files {paths[:2]} is not 422")
        expect(server.loop_run_detail(audit_run).get("reason") == "run_not_found",
               "a refused changed_files still made a run")
        with caller(ADMINS):
            audit_start = started(server.loop_start(AUDIT_GRAPH, run_id=audit_run, dry_run=True,
                                                    changed_files=[HIGH_RISK_FILE]), "loop_start with changed_files")
        expect(audit_start.get("run_id") == audit_run, "loop_start answered another run id")
        paused = wait_status(audit_run, "PAUSED_ASK")
        expect(paused["run"]["final_node"] == "signoff" or any(
            e.get("kind") == "ask" and e.get("node_id") == "signoff" for e in paused["events"]),
            "the paused run is not at its signoff ask")
        kinds = [e.get("kind") for e in paused["events"]]
        expect("ask" in kinds and "answer" not in kinds, f"the paused run's events are {kinds}")
        with caller(ADMINS):
            early = server.loop_resume(audit_run)
            expect(early.get("ok") is False and early.get("reason") == "conflict",
                   f"resume before an answer: {early.get('reason')}")
            steer = server.loop_steer(audit_run, "proceed with audit")
            expect(steer.get("ok") is True, f"loop_steer: {steer.get('reason')}")
            approve = server.loop_approve(audit_run, "YES")
            expect(approve.get("ok") is True, f"loop_approve: {approve.get('reason')} {approve.get('detail')}")
            started(server.loop_resume(audit_run), "loop_resume")
        audit = wait_status(audit_run, "DELIVERED")
        kinds = [e.get("kind") for e in audit["events"]]
        expect("answer" in kinds, f"the delivered run's events hold no answer: {kinds}")
        expect(audit["receipt"]["receipt_sha256_matches"] is True, "the audit's receipt does not match its sha256")
        with db.connect("facts_reader") as con:
            try:
                con.execute("SELECT count(*) FROM loop.steer_inbox")
                raise Failed("facts_reader can read loop.steer_inbox")
            except psycopg.errors.InsufficientPrivilege:
                pass
        n += 1
        ok(str(n), "pause and resume", "bad changed_files refused by hub-mcp before a call and by serve (422); "
           f"loop_start {AUDIT_GRAPH} {audit_run} with changed_files [{HIGH_RISK_FILE}] PAUSED_ASK at signoff; "
           "resume refused before an answer (conflict); loop_steer, loop_approve YES, loop_resume; DELIVERED; "
           "the reader cannot read steers")

        # 6. emit-facts into facts-db as facts_loader, twice, then read back through graph_query and graph_stats.
        before = server.graph_stats()
        expect(before.get("available") is True and before["facts"] == 0, f"graph_stats before: {before}")
        emitted = 0
        for run_id in (pr_run, audit_run):
            text = le.run("emit-facts", run_id, "--pg-dsn-env", "LOOP_ENGINE_PG_DSN")
            emitted += text.count("\nINSERT INTO public.facts ")
            load_facts(db, text, work)
            load_facts(db, text, work)  # append-only: the second load adds nothing
        stats = server.graph_stats()
        found = server.graph_query(subject=f"loop_run:{pr_run}", min_trust="measured_live", limit=50)
        expect(found.get("available") is True and found["count"] >= 5, f"graph_query found {found.get('count')}")
        expect(stats["facts"] == stats["by_trust"]["measured_live"] == stats["active_facts"] == emitted
               == 2 * FACTS_PER_RUN
               and emitted > found["count"] and stats["entities"] == stats["evidence"] == 2,
               f"graph_stats after: {stats}, {emitted} facts emitted")
        values = {f["predicate"]: f["object_value"] for f in found["facts"]}
        expect(values.get("status") == "DELIVERED" and values.get("final_node") == pr["run"]["final_node"]
               and values.get("steps_count") == str(pr["receipt"]["steps"]), f"the run's facts are {values}")
        evidence = {f["evidence"]["content_sha256"] for f in found["facts"]}
        expect(evidence == {pr["run"]["receipt_sha256"]}, "the facts' evidence is not the run's receipt sha256")
        valid_from = found["facts"][0]["valid_from"]
        at = server.graph_query(subject=f"loop_run:{pr_run}", predicate="status", valid_at=valid_from)
        earlier = (datetime.datetime.fromisoformat(valid_from.replace("Z", "+00:00"))
                   - datetime.timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        before_recorded = server.graph_query(subject=f"loop_run:{pr_run}", recorded_at=earlier)
        expect(at["count"] == 1 and before_recorded["count"] == 0, "the bi-temporal reads do not hold")
        n += 1
        ok(str(n), "facts", f"emit-facts loaded twice as facts_loader: {stats['facts']} measured_live facts, "
           f"{stats['entities']} runs; graph_query: status DELIVERED, evidence = receipt sha256; valid_at "
           f"{valid_from} finds it, recorded_at a day earlier does not")

        # 7. The same tools over hub-mcp's own streamable HTTP, a real MCP session.
        # Only what hub-mcp needs: never E2E_PG_DSN, the superuser's.
        env = {"PATH": os.environ.get("PATH", ""), "LC_ALL": "C.UTF-8", "PYTHONPATH": str(ROOT / "services" / "mcp" / "src"),
               "PGPASSFILE": str(db.pgpass), graph.GRAPH_DSN_ENV: db.dsn("facts_reader"), loop_control.URL_ENV: url,
               loop_control.TOKEN_FILE_ENV: str(token_file)}
        with hub_mcp_http(env) as (mcp_url, mcp_proc):
            client = smoke.Client(mcp_url, None, None)
            smoke.check_initialize(client, "/mcp")
            listed_tools = client.rpc("/mcp", "tools/list", {}, 2).get("tools") or []
            names = {t.get("name") for t in listed_tools if isinstance(t, dict)}
            g = mcp_tool(client, 10, "loop_graphs", {})
            d = mcp_tool(client, 11, "loop_run_detail", {"run_id": audit_run})
            s = mcp_tool(client, 12, "graph_stats", {})
        expect(names == smoke.EXPECTED_TOOLS and len(listed_tools) == len(names), f"tools/list over MCP: {sorted(names)}")
        expect(g.get("ok") is True and len(g["result"]["graphs"]) == 16, "loop_graphs over MCP")
        expect(d.get("run", {}).get("status") == "DELIVERED", "loop_run_detail over MCP")
        expect(s.get("facts") == stats["facts"], "graph_stats over MCP")
        n += 1
        ok(str(n), "mcp over http", f"initialize, tools/list ({len(names)} tools, exactly hub-mcp's), loop_graphs (16), "
           "loop_run_detail (DELIVERED), "
           f"graph_stats ({s['facts']} facts) through hub-mcp's streamable HTTP")

        # 8. Spec 0031: GET /pressure, the collision override through loop_start, and reclaim, all over HTTP.
        status, pressure = get_json(url + "/pressure", le.token)
        expect(status == 200 and pressure == {"enabled": False, "known": False, "ok": None,
                                              "reasons": ["pressure gate is off"]},
               f"GET /pressure with the gate off answered {status} {pressure}")
        expect(http_status(url + "/pressure", None) == 401, "GET /pressure without a token is not 401")
        holder, forced_run = f"e2e-holder-{secrets.token_hex(4)}", f"e2e-forced-{secrets.token_hex(4)}"
        reason = "e2e: the holder only reads this file"
        with caller(ADMINS):  # an open run on HIGH_RISK_FILE: the audit, paused at its sign-off
            started(server.loop_start(AUDIT_GRAPH, run_id=holder, dry_run=True, changed_files=[HIGH_RISK_FILE]),
                    "loop_start of the holder")
        wait_status(holder, "PAUSED_ASK")
        with caller(ADMINS):
            collided = server.loop_start(PR_GRAPH, run_id=forced_run, dry_run=True, changed_files=[HIGH_RISK_FILE])
            expect(collided.get("ok") is False and collided.get("status") == 409
                   and collided.get("reason") == "conflict",
                   f"a start naming the holder's file: {collided.get('status')} {collided.get('reason')}")
            for bad in ("", "   ", "a\nb", "x" * 501):  # hub-mcp refuses them before any call
                try:
                    server.loop_start(PR_GRAPH, run_id=forced_run, dry_run=True, changed_files=[HIGH_RISK_FILE],
                                      force_reason=bad)
                except ValueError:
                    continue
                raise Failed(f"loop_start took force_reason {bad[:10]!r}")
            expect(server.loop_run_detail(forced_run).get("reason") == "run_not_found", "a refused start made a run")
            started(server.loop_start(PR_GRAPH, run_id=forced_run, dry_run=True, changed_files=[HIGH_RISK_FILE],
                                      force_reason=f"  {reason}  "), "loop_start with force_reason")
        forced = wait_status(forced_run, "DELIVERED", "PAUSED_ASK")
        overrides = [e.get("body") for e in forced["events"] if e.get("kind") == "collision_override"]
        expect(overrides == [{"reason": reason, "conflicts": [{"run_id": holder, "files": [HIGH_RISK_FILE]}]}],
               f"the forced run's collision_override events are {overrides}")
        lost = f"e2e-lost-{secrets.token_hex(4)}"
        with db.connect_admin(db.name) as con:  # as a controller that died leaves a run: UNKNOWN, its end not seen
            con.execute("INSERT INTO loop.runs (run_id, graph_id, graph_sha256, inputs, status, created_at, updated_at,"
                        " harness) VALUES (%s, 'e2e/v1', %s, '{}', 'UNKNOWN', now(), now(), 'claude')",
                        (lost, "0" * 64))
        alive = {"pid": 4242, "boot_time": 1000, "pid_running": True, "pid_comm": "claude", "pid_start_time": 1000}
        gone = {"pid": 4242, "boot_time": 1000, "pid_running": False}
        status, kept = post_json(f"{url}/runs/{lost}/reclaim", le.token, {"evidence": alive})
        expect(status == 409 and kept.get("reason") == "reclaim_kept" and kept.get("reclaim_reason") == "alive",
               f"reclaim on evidence the run is alive answered {status} {kept}")
        expect(server.loop_run_detail(lost).get("run", {}).get("status") == "UNKNOWN", "a kept run is not UNKNOWN")
        status, freed = post_json(f"{url}/runs/{lost}/reclaim", le.token, {"evidence": gone})
        expect((status, freed) == (200, {"run_id": lost, "status": "FAILED", "action": "free", "reason": "pid_gone"}),
               f"reclaim on evidence the pid is gone answered {status} {freed}")
        lost_detail = server.loop_run_detail(lost)
        expect(lost_detail.get("run", {}).get("status") == "FAILED"
               and [(e.get("kind"), e.get("body")) for e in lost_detail.get("events", [])]
               == [("reclaim_freed", {"reason": "pid_gone", "source": "evidence"})],
               f"the reclaimed run is {lost_detail.get('run', {}).get('status')}")
        status, refused = post_json(f"{url}/runs/{pr_run}/reclaim", le.token, {"evidence": gone})
        expect(status == 409 and refused.get("reason") == "not_unknown"
               and server.loop_run_detail(pr_run).get("run", {}).get("status") == "DELIVERED",
               f"reclaim of a DELIVERED run answered {status} {refused.get('reason')}")
        n += 1
        ok(str(n), "override, pressure and reclaim", "GET /pressure enabled false, ok null; loop_start naming an open "
           f"run's file 409 conflict, bad reasons refused before a call, then started with force_reason and "
           f"{forced['run']['status']} with its collision_override event; reclaim kept an UNKNOWN run on evidence it "
           "is alive (409), freed it to FAILED with reclaim_freed on evidence its pid is gone, and refused a DELIVERED "
           "run (409 not_unknown)")

        # 9. Spec 0038: a live chat turn through serve, behind the policy gate, written to loop.usage_ledger.
        with stub_provider() as (provider_url, heard):
            n += 1
            ok(str(n), "workbench chat", chat_check(url, le.token, provider_url, heard, db))

        # 10. Spec 0039: the shared task board, through hub-mcp's work_* tools and serve, read back as facts_reader.
        n += 1
        ok(str(n), "task board", work_check(db))

        # 11. Spec 0041: the knowledge graph, through hub-mcp's tools and serve, read back as facts_reader.
        n += 1
        ok(str(n), "knowledge graph", knowledge_check(url, le.token, db, pr_run, pr["run"]["receipt_sha256"]))

        # 12. Spec 0046: a connector bound to an agent, and the agent's box, through serve, read as facts_reader.
        n += 1
        ok(str(n), "agent boxes", box_check(url, le.token, db))

        # 13. Spec 0047: a scheduled trigger made, enabled and run now through serve, read as facts_reader.
        n += 1
        ok(str(n), "scheduled loops", schedule_check(url, le.token, db))

        # 14. Spec 0048: topology-route's approval gate and a dry preview, and graph-evolve over the runs so far.
        n += 1
        ok(str(n), "operational loops", operational_check(url, le.token))

    # The teardown, first half: serve and hub-mcp's HTTP server are stopped and their ports closed (main checks the
    # rest).
    expect(proc.returncode is not None and not port_open(url), "serve is still listening")
    expect(mcp_proc.returncode is not None and not port_open(mcp_url), "hub-mcp is still listening")
    return n + 1


# --- spec 0048: the last operational loops -----------------------------------------------------------------------------


def _run_until_stopped(url: str, token: str, run_id: str) -> dict:
    deadline = time.monotonic() + 30
    detail: dict = {}
    while time.monotonic() < deadline:
        detail = get_json(url + f"/runs/{run_id}", token)[1]
        if detail.get("run", {}).get("status") not in (None, "RUNNING"):
            break
        time.sleep(0.2)
    return detail


def operational_check(url: str, token: str) -> str:
    agents = lambda: sorted((a["agent_id"], a["primary_model"], a["fallback_model"])  # noqa: E731
                            for a in get_json(url + "/workbench/agents", token)[1].get("agents", []))
    before = agents()
    status, _ = post_json(url + "/runs", token, {"graph": "topology-route.json", "run_id": "e2e-topology",
                                                 "dry_run": True, "inputs": {"apply": "true"}})
    expect(status == 202, f"POST /runs topology-route answered {status}")
    run = _run_until_stopped(url, token, "e2e-topology").get("run", {})
    expect((run.get("status"), run.get("final_node")) == ("PAUSED_ASK", "owner_approval"),
           f"the topology run stopped {run.get('status')} at {run.get('final_node')}")
    expect(agents() == before, "an agent changed before the routing was approved")
    expect(post_json(url + "/runs/e2e-topology/answer", token, {"answer": "YES"})[0] == 202, "the answer was refused")
    expect(post_json(url + "/runs/e2e-topology/resume", token, {})[0] == 202, "the resume was refused")
    detail = _run_until_stopped(url, token, "e2e-topology")
    run = detail.get("run", {})
    expect((run.get("status"), run.get("final_node")) == ("DELIVERED", "routing_applied"),
           f"the approved topology run ended {run.get('status')} at {run.get('final_node')}")
    nodes = [(s.get("node_id"), s.get("verdict")) for s in detail.get("steps", [])]
    expect(("apply_routing", "PASS") in nodes and all(s.get("tokens_in") == 0 for s in detail.get("steps", [])),
           f"the topology run's steps were {nodes}")
    expect(agents() == before, "a dry topology run changed an agent")
    status, _ = post_json(url + "/runs", token, {"graph": "graph-evolve.json", "run_id": "e2e-evolve", "dry_run": True})
    expect(status == 202, f"POST /runs graph-evolve answered {status}")
    run = _run_until_stopped(url, token, "e2e-evolve").get("run", {})
    expect(run.get("status") == "DELIVERED" and run.get("final_node") in ("recommended", "graphs_healthy"),
           f"the graph-evolve run ended {run.get('status')} at {run.get('final_node')}")
    return (f"topology-route paused at owner_approval with no agent changed, approved, DELIVERED at routing_applied "
            f"in {len(nodes)} script steps and no token, writing nothing (dry); graph-evolve DELIVERED at "
            f"{run.get('final_node')}")


# --- spec 0047: scheduled loop triggers -------------------------------------------------------------------------------


def schedule_check(url: str, token: str, db: Database) -> str:
    status, listing = get_json(url + "/workbench/schedules", token)
    expect(status == 200 and listing.get("scheduler_enabled") is False and listing.get("dispatch_enabled") is True,
           f"GET /workbench/schedules: {status} {listing}")
    status, _ = post_json(url + "/workbench/schedules", token, {"name": "e2e", "graph_id": "nope.json",
                                                                "interval_seconds": 3600})
    expect(status == 400, f"a schedule of a graph that is not there answered {status}")
    status, made = post_json(url + "/workbench/schedules", token, {
        "name": "e2e contradictions", "graph_id": "contradiction-resolve/v1", "interval_seconds": 3600, "enabled": True,
        "payload": {"inputs": {"subject": "svc:e2e-none"}}})
    schedule = made.get("schedule", {})
    expect(status == 201 and schedule.get("graph_id") == "contradiction-resolve.json" and schedule.get("next_run_at"),
           f"POST /workbench/schedules answered {status}")
    status, fired = post_json(url + f"/workbench/schedules/{schedule['schedule_id']}/trigger", token, {})
    run_id = fired.get("run_id", "")
    expect(status == 202 and run_id.startswith(schedule["schedule_id"]), f"Run Now answered {status}")
    deadline = time.monotonic() + 30
    detail: dict = {}
    while time.monotonic() < deadline:
        detail = get_json(url + f"/runs/{run_id}", token)[1]
        if detail.get("run", {}).get("status") not in (None, "RUNNING"):
            break
        time.sleep(0.2)
    run = detail.get("run", {})
    expect((run.get("status"), run.get("final_node")) == ("DELIVERED", "nothing_to_resolve"),
           f"the scheduled run ended {run.get('status')} at {run.get('final_node')}")
    with db.connect("facts_reader") as con:
        rows = con.execute("SELECT graph_id, enabled, last_run_id FROM loop.scheduled_triggers").fetchall()
        try:
            con.execute("UPDATE loop.scheduled_triggers SET enabled = FALSE")
            raise Failed("facts_reader changed loop.scheduled_triggers")
        except (psycopg.errors.InsufficientPrivilege, psycopg.errors.ReadOnlySqlTransaction):
            pass
    expect(rows == [("contradiction-resolve.json", True, run_id)], f"facts_reader read the triggers as {rows}")
    return (f"scheduler off and said so; a missing graph refused (400); {schedule['schedule_id']} made and enabled, Run "
            f"Now started {run_id}, DELIVERED at nothing_to_resolve; facts_reader reads loop.scheduled_triggers and may "
            "not change it")


# --- spec 0046: connectors bound to agents, and their boxes ------------------------------------------------------------


def box_check(url: str, token: str, db: Database) -> str:
    status, _ = post_json(url + "/workbench/connectors", token, {"id": "e2e-github", "name": "GitHub", "kind": "git_forge",
                                                                 "endpoint_url": "https://api.github.com"})
    expect(status == 201, f"POST /workbench/connectors answered {status}")
    status, made = post_json(url + "/workbench/agents", token, {"agent_id": "e2e-boxer", "display_name": "E2E Boxer",
                                                                "connector_ids": ["e2e-github", "e2e-missing"]})
    expect(status == 400, f"an agent bound to a connector that is not saved answered {status}")
    status, made = post_json(url + "/workbench/agents", token, {"agent_id": "e2e-boxer", "display_name": "E2E Boxer",
                                                                "connector_ids": ["e2e-github"]})
    expect(status == 201 and made["agent"]["connector_ids"] == ["e2e-github"], f"the bound agent answered {status}")
    status, box_status = get_json(url + "/workbench/boxes/status", token)
    expect(status == 200 and box_status.get("live_enabled") is False, f"GET /workbench/boxes/status: {box_status}")
    status, off = post_json(url + "/workbench/boxes", token, {"agent_id": "e2e-boxer"})
    expect((status, off.get("code")) == (503, "boxes_disabled"), f"a live launch with boxes off answered {status} {off}")
    status, dry = post_json(url + "/workbench/boxes", token, {"agent_id": "e2e-boxer", "dry_run": True})
    box_id = dry.get("box", {}).get("box_id")
    expect(status == 201 and dry["box"]["status"] == "succeeded" and dry["box"]["dry_run"] is True,
           f"a dry-run launch answered {status}")
    with db.connect("facts_reader") as con:
        rows = con.execute("SELECT box_id, agent_id, status, dry_run FROM loop.box_executions WHERE agent_id = 'e2e-boxer'").fetchall()
        try:
            con.execute("SELECT line FROM loop.box_events")
            raise Failed("facts_reader read loop.box_events")
        except psycopg.errors.InsufficientPrivilege:
            pass
    expect(rows == [(box_id, "e2e-boxer", "succeeded", True)], f"facts_reader read the boxes as {rows}")
    return (f"e2e-boxer bound to e2e-github (an unsaved connector refused, 400); boxes off: a live launch 503 "
            f"boxes_disabled, a dry run {box_id} succeeded with nothing applied; facts_reader reads loop.box_executions "
            "and is refused loop.box_events")


# --- spec 0039: the task board's lifecycle ---------------------------------------------------------------------------


def work_check(db: Database) -> str:
    task_id = f"e2e-board-{secrets.token_hex(4)}"
    with caller(VIEWERS):
        expect(server.work_claim(task_id, "rex") == {"available": False, "reason": "forbidden_admin_required"},
               "work_claim for lab-viewers was not refused")
    with caller(ADMINS):
        made = server.work_create("E2E: coordinate the board", task_id=task_id, priority="p0", repo="central-hub-app",
                                  spec_ref="SPEC-0039", labels=["e2e"],
                                  acceptance=[{"text": "claimed", "done": False}, {"text": "handed off"}],
                                  actor="owner")
        expect(made.get("ok") is True and made.get("status") == 201, f"work_create: {made.get('status')}")
        claimed = server.work_claim(task_id, "rex", expected_version=1)
        expect(claimed.get("ok") is True and claimed["result"]["task"]["claimed_by"] == "rex"
               and claimed["result"]["task"]["status"] == "in_progress", f"work_claim: {claimed.get('status')}")
        second = server.work_claim(task_id, "codex")
        expect(second.get("ok") is False and second.get("status") == 409 and second.get("reason") == "conflict",
               f"a second agent's claim: {second.get('status')} {second.get('reason')}")
        stale = server.work_update(task_id, expected_version=1, status="blocked", actor="codex")
        expect(stale.get("status") == 409, f"a stale update: {stale.get('status')}")
        handed = server.work_handoff(task_id, "rex", "codex", "Built and tested; please review.", status="review")
        expect(handed.get("ok") is True and handed["result"]["task"]["assignee_agent_id"] == "codex"
               and handed["result"]["task"]["claimed_by"] is None, f"work_handoff: {handed.get('status')}")
        commented = server.work_comment(task_id, "codex", "Reviewing now.")
        expect(commented.get("status") == 201, f"work_comment: {commented.get('status')}")
    # The reads go straight to schema loop as facts_reader, whose SELECT the schema itself granted.
    listed = server.work_list(label="e2e")
    detail = server.work_get(task_id)
    expect(listed.get("available") is True and [t["id"] for t in listed["tasks"]] == [task_id], "work_list as reader")
    trail = [(e["kind"], e["actor"], e["from_agent"], e["to_agent"]) for e in detail.get("events", [])]
    expect(trail == [("created", "owner", None, None), ("claimed", "rex", None, "rex"),
                     ("handoff", "rex", "rex", "codex"), ("comment", "codex", None, None)],
           f"the timeline read back is {trail}")
    expect(detail["task"]["status"] == "review" and detail["task"]["version"] == 3, "the task read back")
    with db.connect("facts_reader") as con:
        try:
            con.execute("UPDATE loop.work_tasks SET title = 'x'")
        except psycopg.Error:
            pass
        else:
            raise Failed("facts_reader can change loop.work_tasks")
    with db.connect_admin(db.name) as con:
        try:
            con.execute("DELETE FROM loop.work_events WHERE task_id = %s", (task_id,))
        except psycopg.Error:
            pass
        else:
            raise Failed("an event of loop.work_events was deleted")
    return (f"work_create, work_claim (a second agent 409 conflict, a stale version 409), work_handoff rex -> codex "
            f"to review, work_comment through serve; work_get as facts_reader reads the 4 events in order; "
            f"facts_reader cannot write the board and an event cannot be deleted")


# --- spec 0041: the knowledge graph ------------------------------------------------------------------------------------


def knowledge_check(url: str, token: str, db: Database, pr_run: str, receipt_sha256: str) -> str:
    # The delivered run's receipt facts, appended by serve when the run was DELIVERED, read as facts_reader.
    with db.connect("facts_reader") as con:
        receipt = sorted(con.execute("SELECT predicate, object, trust_grade, evidence_kind, evidence_sha256 FROM"
                                     " loop.runtime_facts WHERE source_run_id = %s", (pr_run,)).fetchall())
    expect(receipt == [("delivered_receipt", receipt_sha256[:16], "measured_live", "run_receipt", receipt_sha256),
                       ("status", "delivered", "measured_live", "run_receipt", receipt_sha256),
                       ("verdict", "DELIVERED", "measured_live", "run_receipt", receipt_sha256)],
           f"the delivered run's receipt facts are {receipt}")
    onto = server.ontology_read()
    status, live = get_json(url + "/workbench/ontology", token)
    # Spec 0045: the answer also says whether serve's start projected the ontology into loop.ontology_*.
    projection = live.pop("projection", {}) if isinstance(live, dict) else {}
    for key in ("db_projected", "db_sha256", "synced_at"):
        live.pop(key, None)
    expect(onto.get("version") == "2.0" and status == 200 and live == onto["ontology"],
           "ontology_read is not loop-engine's GET /workbench/ontology")
    with db.connect("facts_reader") as con:  # read as facts_reader: its SELECT grant
        stored = con.execute("SELECT sha256, kind_count, predicate_count FROM loop.ontology_meta").fetchall()
    expect(projection.get("db_projected") is True and projection.get("in_sync") is True
           and stored == [(projection.get("source_sha256"), 14, 18)],
           f"serve's start did not project the ontology into loop.ontology_* ({stored})")
    sha = "e2e0" + "0" * 60
    base = {"trust_grade": "measured_live", "evidence_kind": "probe", "evidence_ref": "probe:e2e", "evidence_sha256": sha}
    with caller(VIEWERS):
        expect(server.facts_assert("svc:loop-engine", "runs_on", "host:e2e-node", **base)
               == {"available": False, "reason": "forbidden_admin_required"}, "facts_assert for lab-viewers")
    made = {}
    with caller(ADMINS):
        for key, (subject, predicate, obj) in {
            "runs_on": ("svc:loop-engine", "runs_on", "host:e2e-node"),
            "depends": ("svc:hub-mcp", "depends_on", "svc:loop-engine"),
            "ready": ("host:e2e-node", "status", "ready"),
            "degraded": ("host:e2e-node", "status", "degraded"),
        }.items():
            answer = server.facts_assert(subject, predicate, obj, **base, actor="e2e")
            expect(answer.get("ok") is True and answer.get("status") == 201, f"facts_assert {key}: {answer}")
            made[key] = answer["result"]["fact"]
        refused = server.facts_assert("planet:earth", "status", "up", **base)
        expect(refused.get("status") == 400 and refused.get("errors"), f"an ontology violation: {refused}")
    hood = server.facts_neighbors("svc:loop-engine")
    expect({"host:e2e-node", "svc:hub-mcp"} <= {x["entity"] for x in hood.get("nodes", [])}
           and hood["sources"]["runtime"]["available"] and hood["sources"]["notebook"]["available"],
           f"facts_neighbors: {hood.get('sources')}")
    run_hood = server.facts_neighbors(f"loop-run:{pr_run}")
    expect({(v["predicate"], v["object"]) for v in run_hood.get("values", [])} >= {("verdict", "DELIVERED")},
           "facts_neighbors does not show the run's receipt facts")
    blast = server.facts_blast_radius("host:e2e-node")
    expect([i["entity"] for i in blast.get("impacted", [])] == ["svc:loop-engine", "svc:hub-mcp"],
           f"facts_blast_radius: {blast.get('impacted')}")
    path = server.facts_path("svc:hub-mcp", "host:e2e-node")
    expect(path.get("hops") == 2, f"facts_path: {path.get('hops')}")
    found = server.facts_contradictions()
    expect([(c["subject"], c["objects"]) for c in found.get("contradictions", [])]
           == [("host:e2e-node", ["degraded", "ready"])], f"facts_contradictions: {found.get('contradictions')}")
    with caller(ADMINS):
        resolved = server.facts_assert("host:e2e-node", "status", "degraded", **base,
                                       supersedes_fact_id=made["ready"]["fact_id"])
        twice = server.facts_assert("host:e2e-node", "status", "ready", **base,
                                    supersedes_fact_id=made["ready"]["fact_id"])
    expect(resolved.get("status") == 201 and (twice.get("status"), twice.get("reason")) == (409, "conflict"),
           f"supersede: {resolved.get('status')}, then {twice.get('status')} {twice.get('reason')}")
    expect(server.facts_contradictions().get("count") == 0, "the superseded fact still contradicts")
    with db.connect("facts_reader") as con:
        try:
            con.execute("UPDATE loop.runtime_facts SET object = 'x'")
        except psycopg.Error:
            pass
        else:
            raise Failed("facts_reader can change loop.runtime_facts")
    with db.connect_admin(db.name) as con:
        try:
            con.execute("DELETE FROM loop.runtime_facts")
        except psycopg.Error:
            pass
        else:
            raise Failed("a runtime fact was deleted")
    status, ingested = post_json(url + "/workbench/rag/ingest", token, {
        "source_ref": "doc:e2e", "text": "hub-mcp depends on loop-engine; loop-engine runs on the e2e node."})
    expect(status == 201 and ingested.get("chunks") == 1, f"POST /workbench/rag/ingest answered {status}")
    with caller(VIEWERS):
        audited = server.rag_search("what does hub-mcp depend on", top_k=3)
    expect(audited.get("mode") == "audited" and audited.get("ok") is True
           and audited["result"]["retrieval_recorded"] is True and audited["result"]["count"] == 1,
           f"rag_search through serve: {audited.get('reason')}")
    with db.connect_admin(db.name) as con:
        logged = con.execute("SELECT count(*) FROM loop.rag_retrievals").fetchone()[0]
    saved = os.environ.pop(loop_control.URL_ENV)
    try:
        quiet = server.rag_search("what does hub-mcp depend on", top_k=3)
    finally:
        os.environ[loop_control.URL_ENV] = saved
    expect(quiet.get("mode") == "read_only" and quiet.get("retrieval_recorded") is False and quiet.get("count") == 1
           and quiet["hits"][0]["source_ref"] == "doc:e2e", f"rag_search read-only: {quiet.get('reason')}")
    with db.connect_admin(db.name) as con:
        expect(con.execute("SELECT count(*) FROM loop.rag_retrievals").fetchone()[0] == logged == 1,
               "the read-only search wrote the retrieval log, or the audited one did not")
    return (f"the delivered run {pr_run}'s 3 receipt facts read as facts_reader; ontology_read 2.0 = GET "
            "/workbench/ontology; facts_assert refused for lab-viewers and for planet:earth (400), 4 facts made; "
            "facts_neighbors, facts_blast_radius (2 impacted), facts_path (2 hops) over notebook and runtime facts; "
            "facts_contradictions found host:e2e-node status, a supersession resolved it and a second was 409; "
            "facts_reader cannot write and a row cannot be deleted; rag_search audited (1 retrieval logged) and "
            "read-only (none)")


# --- spec 0038: a stand-in model provider and the chat check -----------------------------------------------------------


@contextlib.contextmanager
def stub_provider():
    """An OpenAI-compatible chat endpoint on loopback, keyless: it answers every POST .../chat/completions with one
    reply and its usage, and records each request's path, Authorization header and body. Yields (its /v1 URL, them)."""
    heard: list[tuple[str, str | None, dict]] = []

    class Stub(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802 - http.server's name
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))) or b"{}")
            heard.append((self.path, self.headers.get("Authorization"), body))
            data = json.dumps({"choices": [{"message": {"role": "assistant", "content": "stub reply from the gateway"},
                                            "finish_reason": "stop"}],
                               "usage": {"prompt_tokens": 120, "completion_tokens": 30}}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_address[1]}/v1", heard
    finally:
        httpd.shutdown()
        httpd.server_close()
        thread.join(5)


def chat_check(url: str, token: str, provider_url: str, heard: list, db: Database) -> str:
    """Spec 0038 against serve on PostgreSQL 16: a keyless loopback gateway answers a chat turn, which is priced from
    the model's prices and lands in loop.usage_ledger; a provider whose key is not mounted, and an agent at its
    requests-a-minute ceiling, are refused with no call to any provider and no ledger row."""
    def made(path: str, body: dict) -> dict:
        status, answer = post_json(url + path, token, body)
        expect(status == 201, f"POST {path} answered {status} {answer}")
        return answer
    gateway = made("/workbench/providers", {"provider_id": "e2e-gateway", "display_name": "E2E gateway",
                                            "kind": "openai_compatible", "base_url": provider_url})["provider"]
    anthropic = made("/workbench/providers", {"provider_id": "e2e-anthropic", "display_name": "E2E Anthropic",
                                              "kind": "anthropic", "base_url": "https://api.anthropic.com",
                                              "secret_ref": "openbao:c1/providers/anthropic"})["provider"]
    expect((gateway["secret_status"], anthropic["secret_status"]) == ("not_required", "not_mounted"),
           f"secret_status: {gateway['secret_status']}, {anthropic['secret_status']}")
    made("/workbench/models", {"model_id": "e2e-stub", "provider_id": "e2e-gateway", "display_name": "Stub",
                               "input_cost_per_mtok": "2.5", "output_cost_per_mtok": "10"})
    made("/workbench/models", {"model_id": "e2e-claude", "provider_id": "e2e-anthropic", "display_name": "Claude"})
    made("/workbench/agents", {"agent_id": "e2e-chat", "display_name": "E2E Chat", "primary_model": "e2e-stub",
                               "rpm_limit": 2, "soul_md": "Answer briefly."})
    made("/workbench/agents", {"agent_id": "e2e-keyless", "display_name": "E2E Keyless", "primary_model": "e2e-claude"})
    hello = {"agent_id": "e2e-chat", "messages": [{"role": "user", "content": "Summarize your role"}]}

    status, turn = post_json(url + "/workbench/chat", token, hello)
    expect(status == 200 and turn.get("reply") == "stub reply from the gateway" and turn.get("cost_usd") == "0.000600"
           and (turn.get("tokens_in"), turn.get("tokens_out"), turn.get("usage_recorded")) == (120, 30, True),
           f"the chat turn answered {status} {turn}")
    path, auth, sent = heard[0]
    expect(path == "/v1/chat/completions" and auth is None and sent["model"] == "e2e-stub"
           and sent["messages"][0]["role"] == "system" and "E2E Chat (@e2e-chat)" in sent["messages"][0]["content"]
           and sent["messages"][-1] == hello["messages"][0], f"the provider heard {path} {sent}")
    with db.connect_admin(db.name) as con:
        rows = con.execute("SELECT model, tokens_in, tokens_out, cost_usd::text FROM loop.usage_ledger"
                           " WHERE principal = 'agent:e2e-chat'").fetchall()
    expect(rows == [("e2e-stub", 120, 30, "0.000600")], f"loop.usage_ledger holds {rows}")

    status, refused = post_json(url + "/workbench/chat", token, {**hello, "agent_id": "e2e-keyless"})
    expect(status == 503 and refused.get("refusal", {}).get("code") == "secret_not_mounted"
           and refused["refusal"].get("secret_ref") == "openbao:c1/providers/anthropic",
           f"a chat with no key mounted answered {status} {refused}")
    expect(post_json(url + "/workbench/chat", token, hello)[0] == 200, "the second turn was refused")
    status, limited = post_json(url + "/workbench/chat", token, hello)
    expect(status == 429 and limited.get("refusal", {}).get("code") == "rpm_exceeded"
           and limited["refusal"].get("policy", {}).get("requests_last_60s") == 2,
           f"a third turn in a minute answered {status} {limited}")
    expect(len(heard) == 2, f"the provider was called {len(heard)} times, not 2")
    status, usage = get_json(url + "/workbench/usage", token)
    mine = [p for p in usage.get("by_principal", []) if p["principal"] == "agent:e2e-chat"]
    expect(status == 200 and mine and (mine[0]["calls"], mine[0]["cost_usd"]) == (2, "0.001200")
           and not [p for p in usage["by_principal"] if p["principal"] == "agent:e2e-keyless"],
           f"GET /workbench/usage answered {status} {mine}")
    return ("a keyless loopback gateway (secret_status not_required) answered a turn with no Authorization header, "
            "priced 0.000600 from both prices and written to loop.usage_ledger; an Anthropic provider with "
            "openbao:c1/providers/anthropic not mounted was refused 503 secret_not_mounted with no call; a third turn "
            "in a minute was refused 429 rpm_exceeded; GET /workbench/usage shows 2 calls, 0.001200")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n", 1)[0])
    p.add_argument("--loop-engine-python", default=os.environ.get("E2E_LOOP_ENGINE_PYTHON", sys.executable),
                   help="the interpreter with loop-engine's locked packages (default: this one)")
    args = p.parse_args(argv)
    if not shutil.which("psql"):
        print("e2e: psql is not on PATH (the loader's client)", file=sys.stderr)
        return 2
    try:
        with tempfile.TemporaryDirectory(prefix="e2e-work-") as tmp, pg_server() as (admin, cluster):
            work = Path(tmp)
            db = Database(admin, work)
            try:
                n = checks(LoopEngine(args.loop_engine_python, db, secrets.token_urlsafe(32)), db, work)
            finally:
                db.drop()
            expect(db.gone(), "the database or a role is still there")
        # The teardown, second half: what was made is gone, and a cluster made here is stopped and removed.
        expect(cluster is None or not cluster.exists(), "the throwaway cluster's folder is still there")
        ok(str(n), "teardown", "serve and hub-mcp's HTTP server stopped, both ports closed; the database and roles "
           "dropped" + ("; the cluster stopped and removed" if cluster else ""))
    except (Failed, smoke.CheckFailed) as exc:
        print(f"e2e: FAILED: {exc}", file=sys.stderr)
        return 1
    except (subprocess.CalledProcessError, psycopg.Error, OSError) as exc:
        print(f"e2e: could not set up ({type(exc).__name__})", file=sys.stderr)
        return 2
    print(f"e2e: {n} checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
