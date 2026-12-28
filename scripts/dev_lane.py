"""SPEC-0124 local Clock-1 lane. No inherited platform credentials or remote endpoints."""
import fcntl
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess as sp
import sys
import time
from urllib.request import build_opener, ProxyHandler

ROOT = Path.cwd()
CACHE = Path.home() / ".cache/central-hub-rts"
PG = CACHE / "pg16"
ENGINE = ROOT / "services/loop-engine"
WEB = ROOT / "services/web"
PY = ENGINE / ".venv/bin/python"
HOST = "127.0.0.1"
API = f"http://{HOST}:8088"
SITE = f"http://{HOST}:3000"
DSN = f"postgresql://{HOST}:55432/postgres"
ENV = {k: os.environ[k] for k in ("HOME", "PATH", "USER", "TMPDIR", "LANG") if k in os.environ}
ENV.update(PGHOST=HOST, PGPORT="55432", PGDATABASE="postgres", PGCONNECT_TIMEOUT="3",
           PGPASSFILE=str(CACHE / "empty.pgpass"), HUB_AUTH="off", HUB_AUTH_MODE="loopback-none", RTS_DSN=DSN, HUB_FACTS_DSN=DSN, HUB_ALLOW_OPEN_DATA="yes",
           LOOP_ENGINE_API_URL=API, LOOP_ENGINE_URL=API, NEXT_TELEMETRY_DISABLED="1")
HTTP = build_opener(ProxyHandler({}))


def run(*args, **kwargs):
    return sp.run(args, check=True, env=ENV, **kwargs)


def output(*args):
    return run(*args, stdout=sp.PIPE, text=True).stdout.strip()


def pg_running():
    return (PG / "PG_VERSION").exists() and sp.call(
        ["pg_ctl", "-D", PG, "status"], env=ENV, stdout=sp.DEVNULL) == 0


def tables():
    if not pg_running():
        raise RuntimeError("PG16 down")
    count = int(output("psql", "-XAtw", "-c",
                       "select count(*) from pg_tables where schemaname='loop' "
                       "and current_setting('server_version_num')::int/10000=16"))
    if count < 60:
        raise RuntimeError(f"only {count} loop tables")
    return count


def sources():
    return {p: p.stat().st_mtime_ns for p in (ENGINE / "src").rglob("*.py") if p.is_file()}


def watch():
    stopping = False

    def stop(*_):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, stop)
    while not stopping:
        before = sources()
        child = sp.Popen([PY, "-m", "loop_engine", "serve", "--pg-dsn-env", "RTS_DSN",
                          "--graphs-dir", ENGINE / "graphs", "--host", "127.0.0.1", "--port", "8088"],
                         cwd=ENGINE, env=ENV)
        (CACHE / "engine.pid").write_text(str(child.pid))
        try:
            while not stopping and before == sources():
                time.sleep(0.5)
        finally:
            child.terminate()
            try:
                child.wait(timeout=5)
            except sp.TimeoutExpired:
                child.kill()
                child.wait()


def owner(name):
    record = CACHE / f"{name}.pid"
    if not record.exists():
        return None
    pid = int(record.read_text())
    if pid <= 1:
        raise RuntimeError("invalid pid")
    ps = sp.run(["ps", "-p", str(pid), "-o", "command="], capture_output=True, text=True)
    if ps.returncode:
        return None
    expected = str(ROOT / "scripts/dev_lane.py") + " watch" if name == "watch" else str(WEB / "node_modules/.bin/next") + " dev --turbopack"
    if expected not in ps.stdout or os.getpgid(pid) != pid:
        raise RuntimeError(f"unrecognized {name} pid {pid}")
    return pid


def start(name, port, cwd, *args):
    if owner(name):
        return
    with socket.socket() as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind((HOST, port))
    with (CACHE / f"{name}.log").open("ab") as log:
        proc = sp.Popen(args, cwd=cwd, env=ENV, stdin=sp.DEVNULL, stdout=log,
                        stderr=sp.STDOUT, start_new_session=True)
    (CACHE / f"{name}.pid").write_text(str(proc.pid))


def probe(url):
    with HTTP.open(url, timeout=30) as response:
        body = response.read()
        if response.status != 200 or response.url != url or not body or b'NEXT_HTTP_ERROR_FALLBACK' in body:
            raise RuntimeError(f"bad response from {url}")
        return body


def status():
    ok = True
    for name, url in (("pg16", None), ("watch", API + "/healthz"), ("web", SITE + "/api/v1/health")):
        try:
            if url is None:
                n = tables()
                pid = (PG / "postmaster.pid").read_text().splitlines()[0]
                print(f"pg16 healthy pid={pid} {HOST}:55432 tables={n}")
                continue
            pid = owner(name)
            if not pid or json.loads(probe(url)).get("status") != "ok":
                raise RuntimeError("down")
            if name == "watch":
                child = int((CACHE / "engine.pid").read_text())
                if os.getpgid(child) != pid:
                    raise RuntimeError("engine not owned by watcher")
                pid = child
                name = "loop-engine"
            print(f"{name} healthy pid={pid} {url}")
        except (OSError, ValueError, RuntimeError, sp.CalledProcessError) as exc:
            print(f"{name} unhealthy: {exc}")
            ok = False
    return ok


def up():
    (CACHE / "empty.pgpass").write_text("")
    if not output("initdb", "--version").split()[2].startswith("16."):
        raise SystemExit("PostgreSQL 16 required")
    if not (PG / "PG_VERSION").exists():
        run("initdb", "-D", PG, "--auth=trust", "--encoding=UTF8", "--locale=C")
    if not pg_running():
        run("pg_ctl", "-D", PG, "-l", CACHE / "pg.log", "-o", f"-h {HOST} -p 55432 -k {CACHE}", "-w", "start")
    run("uv", "sync", "--frozen", "--extra", "pg", cwd=ENGINE)
    run(PY, "-m", "loop_engine", "migrate", "--pg-dsn-env", "RTS_DSN", cwd=ENGINE)
    tables()
    if not all((WEB / "node_modules" / f).exists() for f in (".bin/next", "react-grab/package.json")):
        run("npm", "ci", cwd=WEB)
    start("watch", 8088, ROOT, sys.executable, ROOT / "scripts/dev_lane.py", "watch")
    start("web", 3000, WEB, WEB / "node_modules/.bin/next", "dev", "--turbopack",
          "--hostname", HOST, "--port", "3000")
    for _ in range(60):
        time.sleep(1)
        if status():
            return
    raise SystemExit(f"startup failed, see {CACHE}")


def down():
    for name in ("web", "watch"):
        pid = owner(name)
        if pid:
            os.killpg(pid, signal.SIGTERM)
            for _ in range(100):
                time.sleep(.1)
                if not owner(name):
                    break
            else:
                raise SystemExit(f"{name} still running")
        (CACHE / f"{name}.pid").unlink(missing_ok=True)
    if pg_running():
        run("pg_ctl", "-D", PG, "-m", "fast", "-w", "stop")


def worktree(action, name):
    if not re.fullmatch("[a-z0-9][a-z0-9-]{0,47}", name) or name in {"live-preview", "ui-design", "w62-rts"}:
        raise SystemExit("invalid or reserved name")
    target = Path("/tmp") / f"wt-{name}"
    receipt = CACHE / f"wt-{name}"
    if action == "worktree":
        if target.exists() or target.is_symlink():
            raise SystemExit("path already exists")
        run("git", "worktree", "add", "--detach", target, "origin/main")
        receipt.write_text(output("git", "-C", target, "rev-parse", "--absolute-git-dir", "HEAD"))
        run("cp", "-cR", WEB / "node_modules", target / "services/web")
    else:
        if target.is_symlink() or not receipt.is_file() or receipt.read_text() != output("git", "-C", target, "rev-parse", "--absolute-git-dir", "HEAD"):
            raise SystemExit("unmanaged worktree")
        if output("git", "-C", target, "branch", "--show-current"):
            raise SystemExit("refusing to remove a checkout on a branch")
        run("git", "worktree", "remove", target)
        receipt.unlink()


def main(args):
    CACHE.mkdir(parents=True, exist_ok=True, mode=0o700)
    if args == ["watch"]:
        watch()
        return
    with (CACHE / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args == ["up"]:
            up()
        elif args == ["down"]:
            down()
        elif args in (["status"], ["verify"]):
            if not status() and args == ["verify"]:
                raise SystemExit(1)
            if args == ["verify"]:
                for path in ("/", "/dictionary", "/agents", "/screens", "/api/v1/runs"):
                    body = probe(SITE + path)
                    if path == "/api/v1/runs" and json.loads(body).get("available") is not True:
                        raise SystemExit("runs unavailable")
                    print("200", SITE + path, len(body))
        elif len(args) == 2 and args[0] in ("worktree", "worktree-rm"):
            worktree(*args)
        else:
            raise SystemExit("usage: dev-lane.sh up|down|status|verify|worktree NAME|worktree-rm NAME")


if __name__ == "__main__":
    main(sys.argv[1:])
