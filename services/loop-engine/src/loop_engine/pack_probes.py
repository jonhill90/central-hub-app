"""Pure-stdlib parallel read-only probe engine for all 19 Central Hub Integration Packs.

Usage:
    PYTHONPATH=services/loop-engine/src python3 -m loop_engine.pack_probes --once

Design guarantees:
- Pure Python standard library only (zero extra dependencies).
- Strict ``shell=False`` on every subprocess call.
- Bounded per-probe timeout (default 2.0s) executed in parallel via ``ThreadPoolExecutor``.
- Zero secret reading or printing; all CLI/HTTP output is scrubbed with ``agy_adapter.scrub_text``.
- Honest status reporting: never fabricates ``"live"`` when a CLI/service is missing, unreachable,
  or unconfigured.
- Zero hardcoded private hostnames, IPs, or local user paths.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

from .agy_adapter import scrub_text

DEFAULT_TIMEOUT_SECONDS = 2.0
DEFAULT_MAX_WORKERS = 10
MAX_SUMMARY_CHARS = 200
MAX_HTTP_BYTES = 65_536

PACK_IDS: tuple[str, ...] = (
    # Harnesses & Control Planes (9)
    "antigravity",
    "claude-code",
    "codex",
    "hermes",
    "openclaw",
    "paperclip",
    "t3-code",
    "herdr",
    "rex",
    # Lab Infra, Identity & Knowledge (10)
    "docker",
    "github",
    "memory-providers",
    "proxmox",
    "kubernetes",
    "local-gpu",
    "tailscale-dns",
    "openbao",
    "keycloak",
    "obsidian-notebook",
    # Screen Providers (3)
    "ttyd-terminal",
    "neko-browser",
    "novnc-desktop",
)


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ARG002
        raise urllib.error.HTTPError(req.full_url, code, "redirects disabled", headers, fp)


def _iso_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


_PERSONAL_PATH_RE = re.compile(
    r"(?:/Users/[^/\s'\"]+|/home/[^/\s'\"]+|[A-Za-z]:\\Users\\[^\\\s'\"]+)"
)
_PRIVATE_HOST_RE = re.compile(
    r"\b(?:[A-Za-z0-9-]+\.)+(?:internal|local|lan|ts\.net|home\.arpa)\b",
    re.I,
)


def _scrub_private_refs(text: str) -> str:
    cleaned = _PERSONAL_PATH_RE.sub("[PATH_REDACTED]", text)
    cleaned = _PRIVATE_HOST_RE.sub("[HOST_REDACTED]", cleaned)
    return cleaned


def _clean(text: str, limit: int = MAX_SUMMARY_CHARS) -> str:
    return _scrub_private_refs(scrub_text(" ".join((text or "").split())))[:limit]


def _first_line(text: str, limit: int = 80) -> str:
    for line in (text or "").splitlines():
        stripped = line.strip()
        if stripped:
            return _clean(stripped, limit)
    return ""


def _result(
    pack_id: str,
    status: str,
    *,
    latency_ms: int,
    summary: str,
    metrics: list[dict[str, str]] | None = None,
    items: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    return {
        "pack_id": pack_id,
        "status": status,
        "checked_at": _iso_now(),
        "latency_ms": max(0, int(latency_ms)),
        "summary": _clean(summary),
        "metrics": list(metrics or []),
        "items": list(items or []),
    }


def _run_cmd(argv: list[str], timeout: float) -> tuple[int | None, str, str, int]:
    started = time.monotonic()
    try:
        proc = subprocess.run(
            argv,
            shell=False,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
        elapsed_ms = int((time.monotonic() - started) * 1000)
        return proc.returncode, proc.stdout or "", proc.stderr or "", elapsed_ms
    except subprocess.TimeoutExpired:
        return None, "", "timeout", int((time.monotonic() - started) * 1000)
    except OSError as exc:
        return None, "", exc.__class__.__name__, int((time.monotonic() - started) * 1000)


def _http_get_json(url: str, timeout: float) -> tuple[int | None, Any, str, int]:
    started = time.monotonic()
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
        return None, None, "invalid_url", 0
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirectHandler())
    req = urllib.request.Request(url, headers={"Accept": "application/json"}, method="GET")
    try:
        with opener.open(req, timeout=timeout) as resp:
            raw = resp.read(MAX_HTTP_BYTES)
            elapsed_ms = int((time.monotonic() - started) * 1000)
            text = raw.decode("utf-8", errors="replace")
            try:
                return resp.status, json.loads(text), "", elapsed_ms
            except ValueError:
                return resp.status, text, "", elapsed_ms
    except urllib.error.HTTPError as exc:
        elapsed_ms = int((time.monotonic() - started) * 1000)
        return exc.code, None, f"http_{exc.code}", elapsed_ms
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        elapsed_ms = int((time.monotonic() - started) * 1000)
        return None, None, exc.__class__.__name__, elapsed_ms


def _tcp_open(host: str, port: int, timeout: float) -> tuple[bool, int]:
    started = time.monotonic()
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True, int((time.monotonic() - started) * 1000)
    except OSError:
        return False, int((time.monotonic() - started) * 1000)


def _probe_cli_version(
    pack_id: str,
    binary: str,
    version_args: list[str],
    timeout: float,
    *,
    label: str | None = None,
) -> dict[str, Any]:
    path = shutil.which(binary)
    display = label or binary
    if not path:
        return _result(
            pack_id,
            "offline",
            latency_ms=0,
            summary=f"{display} CLI not installed on PATH",
            metrics=[{"label": "CLI", "value": "missing", "tone": "muted"}],
        )
    rc, out, err, ms = _run_cmd([path, *version_args], timeout)
    if rc == 0:
        ver = _first_line(out or err, 64) or "installed"
        return _result(
            pack_id,
            "live",
            latency_ms=ms,
            summary=f"{display} ready ({ver})",
            metrics=[
                {"label": "CLI", "value": binary, "tone": "ok"},
                {"label": "Version", "value": ver, "tone": "ok"},
            ],
        )
    reason = _first_line(err or out, 80) or f"exit {rc}"
    return _result(
        pack_id,
        "degraded",
        latency_ms=ms,
        summary=f"{display} present but check failed ({reason})",
        metrics=[{"label": "CLI", "value": "error", "tone": "warn"}],
    )


def _probe_env_http(
    pack_id: str,
    env_var: str,
    health_path: str,
    timeout: float,
    *,
    display_name: str,
    ok_statuses: tuple[int, ...] = (200, 204),
) -> dict[str, Any]:
    base = (os.environ.get(env_var) or "").strip().rstrip("/")
    if not base:
        return _result(
            pack_id,
            "unconfigured",
            latency_ms=0,
            summary=f"Set {env_var} to probe {display_name}",
            metrics=[{"label": "Config", "value": "unset", "tone": "muted"}],
        )
    code, _body, err, ms = _http_get_json(f"{base}{health_path}", timeout)
    if code in ok_statuses:
        return _result(
            pack_id,
            "live",
            latency_ms=ms,
            summary=f"{display_name} reachable (HTTP {code})",
            metrics=[
                {"label": "HTTP", "value": str(code), "tone": "ok"},
                {"label": "Latency", "value": f"{ms}ms", "tone": "ok"},
            ],
        )
    if code is not None:
        return _result(
            pack_id,
            "degraded",
            latency_ms=ms,
            summary=f"{display_name} responded HTTP {code}",
            metrics=[{"label": "HTTP", "value": str(code), "tone": "warn"}],
        )
    return _result(
        pack_id,
        "offline",
        latency_ms=ms,
        summary=f"{display_name} unreachable ({err})",
        metrics=[{"label": "Status", "value": "unreachable", "tone": "error"}],
    )


# --- Harnesses & Control Planes (9) ----------------------------------------------------------------------------------


def _probe_antigravity(timeout: float) -> dict[str, Any]:
    binary = shutil.which("agy")
    if not binary:
        return _result(
            "antigravity",
            "offline",
            latency_ms=0,
            summary="agy CLI not installed on PATH",
            metrics=[{"label": "CLI", "value": "missing", "tone": "muted"}],
        )
    rc, out, err, ms = _run_cmd([binary, "--version"], timeout)
    ver = _first_line(out or err, 64) if rc == 0 else "installed"
    api_url = (os.environ.get("AGY_CONVERSATIONS_URL") or "http://127.0.0.1:42424").rstrip("/")
    parsed = urllib.parse.urlsplit(api_url)
    api_up = False
    if parsed.hostname in ("127.0.0.1", "localhost", "::1"):
        api_up, _ = _tcp_open(parsed.hostname, parsed.port or 42424, min(0.3, timeout))
    metrics = [
        {"label": "CLI", "value": ver or "ok", "tone": "ok" if rc == 0 else "warn"},
        {"label": "Loopback API", "value": "up" if api_up else "idle", "tone": "ok" if api_up else "muted"},
    ]
    return _result(
        "antigravity",
        "live" if rc == 0 else "degraded",
        latency_ms=ms,
        summary=f"agy CLI ready ({ver})" if rc == 0 else "agy CLI installed but version check failed",
        metrics=metrics,
    )


def _probe_claude_code(timeout: float) -> dict[str, Any]:
    return _probe_cli_version("claude-code", "claude", ["--version"], timeout, label="Claude Code")


def _probe_codex(timeout: float) -> dict[str, Any]:
    return _probe_cli_version("codex", "codex", ["--version"], timeout, label="Codex CLI")


def _probe_hermes(timeout: float) -> dict[str, Any]:
    base = (os.environ.get("HERMES_URL") or "").strip().rstrip("/")
    if base:
        res = _probe_env_http("hermes", "HERMES_URL", "/health", timeout, display_name="Hermes Agent")
        if res["status"] == "live":
            return res
    return _probe_cli_version("hermes", "hermes", ["--version"], timeout, label="Hermes Agent")


def _probe_openclaw(timeout: float) -> dict[str, Any]:
    binary = shutil.which("openclaw")
    if binary:
        return _probe_cli_version("openclaw", "openclaw", ["--version"], timeout, label="OpenClaw")
    return _probe_env_http("openclaw", "OPENCLAW_URL", "/health", timeout, display_name="OpenClaw")


def _probe_paperclip(timeout: float) -> dict[str, Any]:
    binary = shutil.which("paperclip")
    if binary:
        return _probe_cli_version("paperclip", "paperclip", ["--version"], timeout, label="Paperclip")
    base = (os.environ.get("PAPERCLIP_URL") or "").strip().rstrip("/")
    if not base:
        return _result(
            "paperclip",
            "not_configured",
            latency_ms=0,
            summary="Set PAPERCLIP_URL to probe Paperclip (optional)",
            metrics=[{"label": "Config", "value": "optional", "tone": "muted"}],
        )
    return _probe_env_http("paperclip", "PAPERCLIP_URL", "/api/health", timeout, display_name="Paperclip")


def _probe_t3_code(timeout: float) -> dict[str, Any]:
    return _probe_cli_version("t3-code", "t3", ["--version"], timeout, label="T3 Code")


def _probe_herdr(timeout: float) -> dict[str, Any]:
    binary = shutil.which("herdr")
    if not binary:
        return _result(
            "herdr",
            "offline",
            latency_ms=0,
            summary="herdr CLI not installed on PATH",
            metrics=[{"label": "CLI", "value": "missing", "tone": "muted"}],
        )
    rc, out, err, ms = _run_cmd([binary, "--version"], timeout)
    ver = _first_line(out or err, 64) if rc == 0 else "error"
    return _result(
        "herdr",
        "live" if rc == 0 else "degraded",
        latency_ms=ms,
        summary=f"herdr ready ({ver})" if rc == 0 else f"herdr check failed ({_first_line(err, 64)})",
        metrics=[{"label": "CLI", "value": ver, "tone": "ok" if rc == 0 else "warn"}],
    )


def _probe_rex(timeout: float) -> dict[str, Any]:
    binary = shutil.which("rex")
    if not binary:
        return _result(
            "rex",
            "offline",
            latency_ms=0,
            summary="rex CLI not installed on PATH",
            metrics=[{"label": "CLI", "value": "missing", "tone": "muted"}],
        )
    rc, out, err, ms = _run_cmd([binary, "window", "ls"], timeout)
    if rc == 0:
        lines = [ln.strip() for ln in out.splitlines() if ln.strip()]
        win_count = max(0, len(lines) - 1) if lines and "ID" in lines[0].upper() else len(lines)
        res = _result(
            "rex",
            "live",
            latency_ms=ms,
            summary=f"rex active ({win_count} window(s))",
            metrics=[{"label": "Windows", "value": str(win_count), "tone": "ok"}],
        )
        if win_count > 0:
            res["session_active"] = True
        return res
    return _probe_cli_version("rex", "rex", ["--version"], timeout, label="Rex")


# --- Lab Infra, Identity & Knowledge (10) ----------------------------------------------------------------------------


def _probe_docker(timeout: float) -> dict[str, Any]:
    docker_host = (os.environ.get("DOCKER_HOST") or "").strip().rstrip("/")
    if docker_host.startswith(("http://", "https://")):
        code, _body, err, ms = _http_get_json(f"{docker_host}/_ping", timeout)
        if code == 200:
            return _result(
                "docker",
                "live",
                latency_ms=ms,
                summary="Docker daemon reachable (/_ping HTTP 200)",
                metrics=[{"label": "HTTP", "value": "200", "tone": "ok"}],
            )
    binary = shutil.which("docker")
    if not binary:
        return _result(
            "docker",
            "offline",
            latency_ms=0,
            summary="docker CLI not installed on PATH",
            metrics=[{"label": "CLI", "value": "missing", "tone": "muted"}],
        )
    rc, out, err, ms = _run_cmd([binary, "ps", "--format", "{{.Names}}\t{{.Status}}"], timeout)
    if rc == 0:
        items: list[dict[str, str]] = []
        for line in out.splitlines()[:20]:
            if "\t" in line:
                name, status = line.split("\t", 1)
                items.append({"name": _clean(name, 64), "status": _clean(status, 64)})
        return _result(
            "docker",
            "live",
            latency_ms=ms,
            summary=f"Docker daemon active ({len(items)} running container(s))",
            metrics=[{"label": "Running", "value": str(len(items)), "tone": "ok"}],
            items=items,
        )
    reason = _first_line(err, 80) or f"exit {rc}"
    return _result(
        "docker",
        "offline",
        latency_ms=ms,
        summary=f"Docker daemon unavailable ({reason})",
        metrics=[{"label": "Daemon", "value": "down", "tone": "error"}],
    )


def _probe_github(timeout: float) -> dict[str, Any]:
    token = (os.environ.get("GITHUB_TOKEN") or "").strip()
    if token:
        code, _body, err, ms = _http_get_json("https://api.github.com/rate_limit", timeout)
        if code == 200:
            return _result(
                "github",
                "live",
                latency_ms=ms,
                summary="GitHub REST API reachable (/rate_limit HTTP 200)",
                metrics=[{"label": "API", "value": "200", "tone": "ok"}],
            )
    binary = shutil.which("gh")
    if not binary:
        return _result(
            "github",
            "offline",
            latency_ms=0,
            summary="gh CLI not installed on PATH",
            metrics=[{"label": "CLI", "value": "missing", "tone": "muted"}],
        )
    rc, out, err, ms = _run_cmd([binary, "auth", "status"], timeout)
    if rc == 0:
        return _result(
            "github",
            "live",
            latency_ms=ms,
            summary="GitHub CLI authenticated",
            metrics=[{"label": "Auth", "value": "ok", "tone": "ok"}],
        )
    reason = _first_line(err or out, 80) or "not authenticated"
    return _result(
        "github",
        "degraded",
        latency_ms=ms,
        summary=f"gh CLI installed ({reason})",
        metrics=[{"label": "Auth", "value": "required", "tone": "warn"}],
    )


def _probe_memory_providers(timeout: float) -> dict[str, Any]:
    import sqlite3

    started = time.monotonic()
    fts5_ok = False
    try:
        conn = sqlite3.connect(":memory:")
        try:
            conn.execute("CREATE VIRTUAL TABLE _probe_fts USING fts5(body)")
            fts5_ok = True
        finally:
            conn.close()
    except sqlite3.Error:
        fts5_ok = False

    metrics: list[dict[str, str]] = [
        {"label": "sqlite-fts5", "value": "live" if fts5_ok else "unavailable", "tone": "ok" if fts5_ok else "warn"},
    ]
    details = ["sqlite-fts5 built-in ready" if fts5_ok else "sqlite-fts5 unavailable"]

    pgvector_url = (os.environ.get("PGVECTOR_URL") or "").strip()
    if pgvector_url:
        metrics.append({"label": "pgvector", "value": "configured", "tone": "ok"})
        details.append("pgvector configured")
    else:
        metrics.append({"label": "pgvector", "value": "optional", "tone": "muted"})

    qdrant_url = (os.environ.get("QDRANT_URL") or "").strip().rstrip("/")
    if qdrant_url:
        code, _body, _err, _ms = _http_get_json(f"{qdrant_url}/collections", min(timeout, 1.0))
        if code in (200, 204):
            metrics.append({"label": "qdrant", "value": "live", "tone": "ok"})
            details.append("qdrant live")
        else:
            metrics.append({"label": "qdrant", "value": "unreachable", "tone": "warn"})
            details.append("qdrant unreachable")
    else:
        metrics.append({"label": "qdrant", "value": "optional", "tone": "muted"})

    ms = int((time.monotonic() - started) * 1000)
    return _result(
        "memory-providers",
        "live" if fts5_ok else "degraded",
        latency_ms=ms,
        summary="; ".join(details),
        metrics=metrics,
    )


def _probe_proxmox(timeout: float) -> dict[str, Any]:
    base = (os.environ.get("PROXMOX_API_URL") or "").strip().rstrip("/")
    if not base:
        return _result(
            "proxmox",
            "remote_probe",
            latency_ms=0,
            summary="Proxmox API probed from cluster/jumpbox (set PROXMOX_API_URL for direct probe)",
            metrics=[{"label": "Mode", "value": "remote_probe", "tone": "muted"}],
        )
    fast_timeout = min(timeout, 1.0)
    code, _body, err, ms = _http_get_json(f"{base}/api2/json/version", fast_timeout)
    if code in (200, 401):
        return _result(
            "proxmox",
            "live",
            latency_ms=ms,
            summary=f"Proxmox reachable (HTTP {code})",
            metrics=[
                {"label": "HTTP", "value": str(code), "tone": "ok"},
                {"label": "Latency", "value": f"{ms}ms", "tone": "ok"},
            ],
        )
    if code is not None:
        return _result(
            "proxmox",
            "degraded",
            latency_ms=ms,
            summary=f"Proxmox responded HTTP {code}",
            metrics=[{"label": "HTTP", "value": str(code), "tone": "warn"}],
        )
    return _result(
        "proxmox",
        "remote_probe",
        latency_ms=ms,
        summary=f"Proxmox not directly reachable ({err}); probe via cluster/jumpbox",
        metrics=[{"label": "Mode", "value": "remote_probe", "tone": "muted"}],
    )


def _probe_kubernetes(timeout: float) -> dict[str, Any]:
    api_url = (os.environ.get("KUBERNETES_API_URL") or "").strip().rstrip("/")
    if api_url:
        res = _probe_env_http(
            "kubernetes",
            "KUBERNETES_API_URL",
            "/readyz",
            min(timeout, 1.0),
            display_name="Kubernetes",
        )
        if res["status"] == "live":
            return res
    binary = shutil.which("kubectl")
    if not binary:
        return _result(
            "kubernetes",
            "cluster_side",
            latency_ms=0,
            summary="kubectl not on PATH; probed inside cluster",
            metrics=[{"label": "Mode", "value": "cluster_side", "tone": "muted"}],
        )
    fast_timeout = min(timeout, 1.0)
    rc, out, err, ms = _run_cmd([binary, "cluster-info", "--request-timeout=1s"], fast_timeout)
    if rc == 0:
        return _result(
            "kubernetes",
            "live",
            latency_ms=ms,
            summary="Kubernetes cluster reachable",
            metrics=[{"label": "Cluster", "value": "reachable", "tone": "ok"}],
        )
    reason = _first_line(err or out, 80) or "unreachable"
    return _result(
        "kubernetes",
        "cluster_side",
        latency_ms=ms,
        summary=f"Kubernetes cluster_side probe ({reason})",
        metrics=[{"label": "Mode", "value": "cluster_side", "tone": "muted"}],
    )


def _probe_local_gpu(timeout: float) -> dict[str, Any]:
    base = (os.environ.get("LOCAL_GPU_URL") or "").strip().rstrip("/")
    if not base:
        return _result(
            "local-gpu",
            "unconfigured",
            latency_ms=0,
            summary="Set LOCAL_GPU_URL to probe local GPU endpoint",
            metrics=[{"label": "Config", "value": "unset", "tone": "muted"}],
        )
    h_code, _h_body, _h_err, h_ms = _http_get_json(f"{base}/health", timeout)
    code, body, err, ms = _http_get_json(f"{base}/v1/models", timeout)
    if code == 200:
        data = body.get("data") if isinstance(body, dict) else None
        valid_models = (
            isinstance(data, list)
            and all(isinstance(item, dict) and isinstance(item.get("id"), str) and bool(item["id"].strip()) for item in data)
        )
        if not valid_models:
            return _result(
                "local-gpu",
                "degraded",
                latency_ms=ms,
                summary="Local GPU responded HTTP 200 with invalid /v1/models JSON shape",
                metrics=[
                    {"label": "HTTP", "value": "200", "tone": "warn"},
                    {"label": "Models", "value": "invalid", "tone": "warn"},
                ],
            )
        count = len(data)
        return _result(
            "local-gpu",
            "live",
            latency_ms=ms,
            summary=f"Local GPU ready ({count} model(s))",
            metrics=[
                {"label": "HTTP", "value": "200", "tone": "ok"},
                {"label": "Models", "value": str(count), "tone": "ok"},
            ],
        )
    if h_code == 200 and code in (401, 403, None):
        return _result(
            "local-gpu",
            "live",
            latency_ms=h_ms,
            summary="Local GPU healthy (/health 200; /v1/models auth-gated)" if code in (401, 403) else "Local GPU healthy (/health 200)",
            metrics=[
                {"label": "Health", "value": "200", "tone": "ok"},
                {"label": "Auth", "value": "gated" if code in (401, 403) else "ok", "tone": "ok"},
            ],
        )
    if code is not None:
        return _result(
            "local-gpu",
            "degraded",
            latency_ms=ms,
            summary=f"Local GPU responded HTTP {code}",
            metrics=[{"label": "HTTP", "value": str(code), "tone": "warn"}],
        )
    return _result(
        "local-gpu",
        "offline",
        latency_ms=ms,
        summary=f"Local GPU unreachable ({err})",
        metrics=[{"label": "Status", "value": "unreachable", "tone": "error"}],
    )


def _probe_tailscale_dns(timeout: float) -> dict[str, Any]:
    binary = shutil.which("tailscale")
    if not binary:
        return _result(
            "tailscale-dns",
            "offline",
            latency_ms=0,
            summary="tailscale CLI not installed on PATH",
            metrics=[{"label": "CLI", "value": "missing", "tone": "muted"}],
        )
    rc, out, err, ms = _run_cmd([binary, "status", "--json"], timeout)
    if rc == 0 and out.strip():
        try:
            data = json.loads(out)
        except ValueError:
            data = None
        if isinstance(data, dict):
            backend = str(data.get("BackendState") or "unknown")
            peers = data.get("Peer")
            peer_count = len(peers) if isinstance(peers, dict) else 0
            online_peers = 0
            if isinstance(peers, dict):
                online_peers = sum(1 for p in peers.values() if isinstance(p, dict) and p.get("Online"))
            status = "live" if backend == "Running" else "degraded"
            return _result(
                "tailscale-dns",
                status,
                latency_ms=ms,
                summary=f"Tailscale {backend} ({online_peers}/{peer_count} peers online)",
                metrics=[
                    {"label": "State", "value": _clean(backend, 32), "tone": "ok" if status == "live" else "warn"},
                    {"label": "Peers", "value": f"{online_peers}/{peer_count}", "tone": "ok"},
                ],
            )
    reason = _first_line(err or out, 80) or f"exit {rc}"
    return _result(
        "tailscale-dns",
        "degraded",
        latency_ms=ms,
        summary=f"tailscale status unavailable ({reason})",
        metrics=[{"label": "State", "value": "error", "tone": "warn"}],
    )


def _probe_openbao(timeout: float) -> dict[str, Any]:
    return _probe_env_http("openbao", "OPENBAO_ADDR", "/v1/sys/health", timeout, display_name="OpenBao", ok_statuses=(200,))


def _probe_keycloak(timeout: float) -> dict[str, Any]:
    return _probe_env_http(
        "keycloak",
        "KEYCLOAK_URL",
        "/realms/lab/.well-known/openid-configuration",
        timeout,
        display_name="Keycloak",
    )


def _probe_obsidian_notebook(timeout: float) -> dict[str, Any]:
    started = time.monotonic()
    deadline = started + max(0.0, float(timeout))
    raw_dir = (
        os.environ.get("OBSIDIAN_VAULT_PATH")
        or os.environ.get("OBSIDIAN_NOTEBOOK_DIR")
        or ""
    ).strip()
    if not raw_dir:
        return _result(
            "obsidian-notebook",
            "unconfigured",
            latency_ms=0,
            summary="Set OBSIDIAN_VAULT_PATH (or OBSIDIAN_NOTEBOOK_DIR) to inspect local vault",
            metrics=[{"label": "Vault", "value": "unset", "tone": "muted"}],
        )
    vault = Path(raw_dir)
    if not vault.is_dir():
        return _result(
            "obsidian-notebook",
            "offline",
            latency_ms=int((time.monotonic() - started) * 1000),
            summary="Configured notebook directory not found",
            metrics=[{"label": "Vault", "value": "missing", "tone": "error"}],
        )
    note_count = 0
    timed_out = False
    capped = False
    for _root, dirs, files in os.walk(vault):
        if time.monotonic() >= deadline:
            timed_out = True
            break
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for name in files:
            if time.monotonic() >= deadline:
                timed_out = True
                break
            if name.endswith(".md"):
                note_count += 1
                if note_count >= 5000:
                    capped = True
                    break
        if timed_out or capped:
            break
    now = time.monotonic()
    if now >= deadline:
        timed_out = True
    ms = int((now - started) * 1000)
    if capped:
        return _result(
            "obsidian-notebook",
            "live",
            latency_ms=ms,
            summary="5000+ notes indexed",
            metrics=[
                {"label": "Notes", "value": "5000+", "tone": "ok"},
                {"label": "Status", "value": "indexed", "tone": "ok"},
            ],
        )
    if timed_out:
        return _result(
            "obsidian-notebook",
            "degraded",
            latency_ms=ms,
            summary=f"Notebook vault scan truncated at timeout ({note_count}+ markdown note(s))",
            metrics=[
                {"label": "Notes", "value": f"{note_count}+", "tone": "warn"},
                {"label": "Status", "value": "truncated", "tone": "warn"},
            ],
        )
    return _result(
        "obsidian-notebook",
        "live",
        latency_ms=ms,
        summary=f"Notebook vault accessible ({note_count} markdown note(s))",
        metrics=[{"label": "Notes", "value": str(note_count), "tone": "ok"}],
    )


def _probe_ttyd_terminal(timeout: float) -> dict[str, Any]:
    base = (os.environ.get("TTYD_URL") or "").strip().rstrip("/")
    if base:
        return _probe_env_http("ttyd-terminal", "TTYD_URL", "/", timeout, display_name="ttyd Terminal")
    binary = shutil.which("ttyd")
    if binary:
        return _probe_cli_version("ttyd-terminal", "ttyd", ["--version"], timeout, label="ttyd Terminal")
    return _result(
        "ttyd-terminal",
        "unconfigured",
        latency_ms=0,
        summary="Set TTYD_URL or install ttyd CLI to probe ttyd Terminal",
        metrics=[{"label": "Config", "value": "unset", "tone": "muted"}],
    )


def _probe_neko_browser(timeout: float) -> dict[str, Any]:
    return _probe_env_http("neko-browser", "NEKO_URL", "/health", timeout, display_name="Neko Browser")


def _probe_novnc_desktop(timeout: float) -> dict[str, Any]:
    return _probe_env_http("novnc-desktop", "NOVNC_URL", "/", timeout, display_name="noVNC Desktop")


PROBES: dict[str, Callable[[float], dict[str, Any]]] = {
    "antigravity": _probe_antigravity,
    "claude-code": _probe_claude_code,
    "codex": _probe_codex,
    "hermes": _probe_hermes,
    "openclaw": _probe_openclaw,
    "paperclip": _probe_paperclip,
    "t3-code": _probe_t3_code,
    "herdr": _probe_herdr,
    "rex": _probe_rex,
    "docker": _probe_docker,
    "github": _probe_github,
    "memory-providers": _probe_memory_providers,
    "proxmox": _probe_proxmox,
    "kubernetes": _probe_kubernetes,
    "local-gpu": _probe_local_gpu,
    "tailscale-dns": _probe_tailscale_dns,
    "openbao": _probe_openbao,
    "keycloak": _probe_keycloak,
    "obsidian-notebook": _probe_obsidian_notebook,
    "ttyd-terminal": _probe_ttyd_terminal,
    "neko-browser": _probe_neko_browser,
    "novnc-desktop": _probe_novnc_desktop,
}


def run_all_probes(
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    max_workers: int = DEFAULT_MAX_WORKERS,
) -> dict[str, Any]:
    """Run all 19 pack probes in parallel and return a JSON-serializable snapshot."""
    bounded_timeout = min(max(float(timeout), 0.1), 5.0)
    started = time.monotonic()
    results_by_id: dict[str, dict[str, Any]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(PACK_IDS)))) as pool:
        futures = {pool.submit(PROBES[pid], bounded_timeout): pid for pid in PACK_IDS}
        for future in concurrent.futures.as_completed(futures):
            pid = futures[future]
            try:
                results_by_id[pid] = future.result()
            except Exception as exc:  # pragma: no cover - defensive guard
                results_by_id[pid] = _result(
                    pid,
                    "degraded",
                    latency_ms=0,
                    summary=f"probe error ({exc.__class__.__name__})",
                )
    ordered = [results_by_id[pid] for pid in PACK_IDS]
    counts = {"live": 0, "degraded": 0, "offline": 0, "unconfigured": 0}
    for entry in ordered:
        counts[entry["status"]] = counts.get(entry["status"], 0) + 1
    duration_ms = int((time.monotonic() - started) * 1000)
    return {
        "collected_at": _iso_now(),
        "duration_ms": duration_ms,
        "count": len(ordered),
        "summary": counts,
        "packs": ordered,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run parallel read-only probes for all 19 integration packs.")
    parser.add_argument("--once", action="store_true", help="Run once and print JSON snapshot to stdout.")
    parser.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT_SECONDS, help="Per-probe timeout in seconds.")
    args = parser.parse_args(argv)
    if not args.once:
        parser.error("specify --once")
    snapshot = run_all_probes(timeout=args.timeout)
    json.dump(snapshot, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
