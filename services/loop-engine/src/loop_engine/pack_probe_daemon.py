"""Read-only workstation probes. Never publish raw command output or HTTP bodies."""
import argparse
import concurrent.futures
import datetime
import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import time

from .harness_worker import WorkerError, check_hub_url, read_token

MAC_VPN = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
VPN = shutil.which("tailscale") or (MAC_VPN if os.access(MAC_VPN, os.X_OK) else "tailscale")
AGY_STATUS = ["agy", "login", "--status"]
CLI = {
    "antigravity": ["agy", "--version"], "claude-code": ["claude", "--version"],
    "codex": ["codex", "--version"], "t3-code": ["t3", "--version"],
    "rex": ["rex", "version"], "herdr": ["herdr", "--version"],
    "github": ["gh", "--version"], "docker": ["docker", "version", "--format", "{{.Server.Version}}"],
    "tailscale-dns": [VPN, "status", "--json"],
}
HTTPS = {
    "local-gpu": "llm/v1/models", "keycloak": "sso/realms/master/.well-known/openid-configuration", "openbao": "openbao/v1/sys/health",
    "proxmox": "proxmox/api2/json/version", "obsidian-notebook": "agent-notebook/",
    "paperclip": "paperclip/api/health", "openclaw": "openclaw/health", "hermes": "hermes/health",
    "memory-providers": "qdrant/collections", "kubernetes": "kubernetes/readyz",
    "neko-browser": "neko/health", "novnc-desktop": "novnc/", "ttyd-terminal": "ttyd/",
    "hub": "hub/api/v1/health", "mcp": "mcp/mcp", "apps-host": "apps/",
}


def measure(pack, domain):
    started = time.monotonic()

    def run(argv):
        env = {k: os.environ[k] for k in ("HOME", "PATH", "USER", "LANG", "XDG_CONFIG_HOME") if k in os.environ}
        if argv[0] == MAC_VPN:
            env["TAILSCALE_BE_CLI"] = "1"
        return subprocess.run(argv, timeout=max(0.001, 2.95 - (time.monotonic() - started)),
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env)

    def result(status, summary):
        latency = round((time.monotonic() - started) * 1000)
        return {"status": status, "summary": summary, "latency_ms": latency,
                "metrics": [{"label": "Latency", "value": f"{latency} ms"}]}

    try:
        if pack in CLI:
            proc = run(CLI[pack])
            if pack == "antigravity" and run(AGY_STATUS).returncode:
                return result("auth_needed", "CLI sign-in required")
            if proc.returncode:
                return result("degraded", "CLI check failed")
            if pack == "tailscale-dns":
                running = json.loads(proc.stdout).get("BackendState") == "Running"
                return result("ok" if running else "degraded", "VPN running" if running else "VPN inactive")
            version = re.search(rb"\b\d{1,4}\.\d{1,4}\.\d{1,6}\b", proc.stdout[:128])
            return result("ok", "Version " + version[0].decode() if version else "CLI responded")
        name, path = HTTPS[pack].split("/", 1)
        url = os.getenv("PACK_URL_" + pack.upper().replace("-", "_"), f"https://{name}.{domain}/{path}")
        check_hub_url(url)
        proc = run(["curl", "-q", "--max-time", "2.8", "--output", os.devnull,
                    "--globoff", "--write-out", "%{http_code}", "--url", url])
        if proc.returncode:
            return result("offline", "Endpoint unreachable")
        code = int(proc.stdout)
        status = "ok" if 200 <= code < 300 else "auth_needed" if code in (401, 403) else "degraded"
        return result(status, f"HTTP {code}")
    except (OSError, subprocess.TimeoutExpired):
        return result("offline", "Probe unavailable or timed out")
    except (ValueError, WorkerError, AttributeError):
        return result("degraded", "Invalid endpoint or response")


def snapshot(domain):
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        checks = {p: pool.submit(measure, p, domain) for p in [*CLI, *HTTPS]}
        return {"worker_id": "pack-publisher", "packs": {p: f.result() for p, f in checks.items()},
                "collected_at": datetime.datetime.now(datetime.UTC).isoformat()}


def publish(url, token, payload):
    target = check_hub_url(url)
    connection = http.client.HTTPSConnection if target.scheme == "https" else http.client.HTTPConnection
    client = connection(target.hostname, target.port, timeout=3)
    try:
        client.request("POST", target.path.rstrip("/") + "/workbench/harness/packs/telemetry", json.dumps(payload),
                       {"Content-Type": "application/json", "Authorization": "Bearer " + token})
        response = client.getresponse()
        return response.status == 200 and json.loads(response.read(16384))["accepted"] == len(payload["packs"])
    finally:
        client.close()


def add_arguments(parser: argparse.ArgumentParser):
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--once", action="store_true")
    mode.add_argument("--loop", action="store_true")
    parser.add_argument("--api-url", required=True)
    credential = parser.add_mutually_exclusive_group(required=True)
    credential.add_argument("--bearer-token-env")
    credential.add_argument("--token-file")
    parser.add_argument("--domain", default=os.getenv("PACK_DNS_DOMAIN"))


def main(args):
    try:
        token = read_token(args.token_file) if args.token_file is not None else os.getenv(args.bearer_token_env)
    except WorkerError as exc:
        print(exc, file=sys.stderr)
        return 2
    if not token or not args.domain or not re.fullmatch(r"[a-zA-Z0-9.-]+", args.domain):
        print("Set the worker credential and PACK_DNS_DOMAIN", file=sys.stderr)
        return 2
    while True:
        try:
            ok = publish(args.api_url, token, snapshot(args.domain))
        except (OSError, ValueError, WorkerError, http.client.HTTPException, KeyError, TypeError):
            ok = False
        print("Snapshot accepted" if ok else "Publication failed", flush=True)
        if args.once:
            return int(not ok)
        time.sleep(30)
