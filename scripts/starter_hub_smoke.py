#!/usr/bin/env python3
"""Starter Hub checks (standard library only).

  python3 scripts/starter_hub_smoke.py lint   # no daemon: `docker compose config` plus static rules on compose.starter.yaml
  python3 scripts/starter_hub_smoke.py live   # needs a daemon: up --build, probe, down -v (always)

`live` runs in a Compose project of its own, with tokens generated per run and never printed. Exit 0 only when every check passes.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
COMPOSE = ["docker", "compose", "-f", str(ROOT / "compose.starter.yaml")]
PORTS = {"web": 13000, "mcp": 18080, "loop": 18090}  # off the defaults so a running hub is not disturbed
DIGEST = re.compile(r"@sha256:[0-9a-f]{64}")


def _env(token: str, mcp_token: str) -> dict[str, str]:
    return {**os.environ, "LOOP_ENGINE_TOKEN": token, "HUB_MCP_TOKEN": mcp_token, "HUB_WEB_PORT": str(PORTS["web"]),
            "HUB_MCP_PORT": str(PORTS["mcp"]), "HUB_LOOP_PORT": str(PORTS["loop"])}


def lint() -> int:
    failures: list[str] = []
    out = subprocess.run([*COMPOSE, "config", "--format", "json"], env=_env("lint-placeholder", "lint-placeholder-mcp"), capture_output=True, text=True)
    if out.returncode != 0:
        print("compose config failed:", out.stderr.strip()[:500])
        return 1
    cfg = json.loads(out.stdout)
    services = cfg["services"]
    if set(services) != {"loop-engine", "hub-mcp", "web"}:
        failures.append(f"services are {sorted(services)}")
    for name, svc in services.items():
        for p in svc.get("ports", []):
            if p.get("host_ip") != "127.0.0.1":
                failures.append(f"{name}: port {p.get('published')} is not bound to 127.0.0.1")
        if not svc.get("healthcheck"):
            failures.append(f"{name}: no healthcheck")
        if not svc.get("read_only") or svc.get("cap_drop") != ["ALL"]:
            failures.append(f"{name}: not read_only with cap_drop ALL")
    mcp_env = services["hub-mcp"]["environment"]
    if not mcp_env.get("HUB_MCP_TOKEN"):
        failures.append("hub-mcp has no HUB_MCP_TOKEN (its admin tools would be open to other containers)")
    for name in ("web", "loop-engine"):
        if "HUB_MCP_TOKEN" in services[name].get("environment", {}):
            failures.append(f"{name}: must not hold HUB_MCP_TOKEN")
    if mcp_env.get("HUB_MCP_MEMORY_PROVIDER") != "sqlite" or not mcp_env.get("HUB_MCP_MEMORY_SQLITE_PATH"):
        failures.append("hub-mcp is not wired to the sqlite memory provider")
    for dockerfile in ("services/loop-engine/Dockerfile", "services/mcp/Dockerfile", "services/web/Dockerfile"):
        text = (ROOT / dockerfile).read_text()
        for line in text.splitlines():
            if line.startswith("FROM ") and not DIGEST.search(line):
                failures.append(f"{dockerfile}: base not pinned by digest: {line}")
        if "\nUSER " not in text:
            failures.append(f"{dockerfile}: no USER (would run as root)")
    example = (ROOT / ".env.starter.example").read_text()
    if re.search(r"^(LOOP_ENGINE|HUB_MCP)_TOKEN=\S", example, re.M):
        failures.append(".env.starter.example holds a token value")
    for f in failures:
        print("FAIL:", f)
    print("lint:", "FAIL" if failures else "ok")
    return 1 if failures else 0


def _get(url: str) -> str:
    with urllib.request.urlopen(url, timeout=5) as r:
        return r.read().decode()


def _mcp(token: str, method: str, params: dict | None = None, rid: int = 1) -> dict:
    body = json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}).encode()
    req = urllib.request.Request(f"http://127.0.0.1:{PORTS['mcp']}/mcp", data=body, method="POST", headers={
        "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
        **({"Authorization": f"Bearer {token}"} if token else {})})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())


def _tool(token: str, name: str, args: dict | None = None) -> dict:
    res = _mcp(token, "tools/call", {"name": name, "arguments": args or {}}, 2)["result"]
    if res.get("isError"):
        raise RuntimeError(f"{name} returned isError")
    if res.get("structuredContent") is not None:
        sc = res["structuredContent"]
        return sc.get("result", sc) if isinstance(sc, dict) else {"result": sc}
    return json.loads(res["content"][0]["text"])


def _refused(token: str) -> bool:
    try:
        _mcp(token, "tools/list")
    except urllib.error.HTTPError as exc:
        return exc.code == 401
    return False


def _pipelined_refused() -> bool:
    """A second request behind an unauthenticated /healthz must get no answer."""
    with socket.create_connection(("127.0.0.1", PORTS["mcp"]), timeout=10) as s:
        s.sendall(b"GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"
                  b"POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\n\r\n")
        data = b""
        while chunk := s.recv(65536):
            data += chunk
    return data.count(b"HTTP/1.1 ") == 1 and data.startswith(b"HTTP/1.1 200")


# Run inside another service's container: each address must answer an MCP request without a token with 401.
_PROBE_PY = """import sys,urllib.request as u,urllib.error as e
for url in sys.argv[1:]:
    try:
        u.urlopen(u.Request(url, data=b'{}', method='POST'), timeout=5); sys.exit(1)
    except e.HTTPError as x:
        if x.code != 401: sys.exit(1)
    except OSError:
        if '//hub-mcp:' in url: sys.exit(1)
"""


def live() -> int:
    token = secrets.token_hex(24)
    env = _env(secrets.token_hex(24), token)
    results: dict[str, object] = {}
    rc = 1
    # A project of this run's own: `down -v` below must never touch a Starter Hub the user is running.
    project = f"starter-hub-smoke-{os.getpid()}-{secrets.token_hex(3)}"
    compose = [*COMPOSE, "-p", project]
    label = f"label=com.docker.compose.project={project}"
    try:
        up = subprocess.run([*compose, "up", "-d", "--build", "--wait", "--wait-timeout", "300"], env=env)
        results["up_healthy"] = up.returncode == 0
        if up.returncode != 0:
            raise RuntimeError("compose up did not reach healthy")
        results["loop_healthz"] = json.loads(_get(f"http://127.0.0.1:{PORTS['loop']}/healthz")).get("status") == "ok"
        results["mcp_healthz"] = json.loads(_get(f"http://127.0.0.1:{PORTS['mcp']}/healthz")).get("status") == "ok"
        results["web_status_lt_500"] = bool(_get(f"http://127.0.0.1:{PORTS['web']}/"))
        results["mcp_401_without_token"] = _refused("")
        results["mcp_401_wrong_token"] = _refused("wrong")
        results["mcp_401_loop_token"] = _refused(env["LOOP_ENGINE_TOKEN"])
        results["mcp_pipelined_refused"] = _pipelined_refused()
        results["mcp_401_from_loop_engine"] = subprocess.run(
            [*compose, "exec", "-T", "loop-engine", "python", "-c", _PROBE_PY, "http://hub-mcp:8080/mcp",
             f"http://host.docker.internal:{PORTS['mcp']}/mcp"], env=env).returncode == 0
        _mcp(token, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                            "clientInfo": {"name": "starter-smoke", "version": "0"}})
        names = {t["name"] for t in _mcp(token, "tools/list", rid=3)["result"]["tools"]}
        results["tool_count"] = len(names)
        stats = _tool(token, "memory_stats")
        results["memory_stats_provider"] = stats.get("provider")
        results["connector_list_present"] = "connector_list" in names
        if "connector_list" in names:
            cl = _tool(token, "connector_list")
            results["connector_list_ok"] = isinstance(cl, (dict, list))
        ok = (results["up_healthy"] and results["loop_healthz"] and results["mcp_healthz"]
              and all(results[k] for k in ("mcp_401_without_token", "mcp_401_wrong_token", "mcp_401_loop_token",
                                           "mcp_pipelined_refused", "mcp_401_from_loop_engine"))
              and results["memory_stats_provider"] == "sqlite" and results.get("connector_list_ok") is True)
        rc = 0 if ok else 1
    except Exception as exc:  # noqa: BLE001 - report the class only, never a value that could hold the token
        results["error"] = type(exc).__name__
    finally:
        down = subprocess.run([*compose, "down", "-v", "--remove-orphans", "--rmi", "local"], env=env, capture_output=True)
        left = subprocess.run(["docker", "ps", "-aq", "--filter", label],
                              capture_output=True, text=True).stdout.split()
        vols = subprocess.run(["docker", "volume", "ls", "-q", "--filter", label],
                              capture_output=True, text=True).stdout.split()
        results["down_clean"] = down.returncode == 0 and not left and not vols
        if not results["down_clean"]:
            rc = 1
    print(json.dumps(results, indent=2, sort_keys=True))
    return rc


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ("lint", "live"):
        sys.exit(__doc__)
    sys.exit(lint() if sys.argv[1] == "lint" else live())
