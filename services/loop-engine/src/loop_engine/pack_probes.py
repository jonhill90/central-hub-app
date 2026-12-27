"""Pure-stdlib declarative schema-driven probe engine for all 35 Central Hub Integration Packs.

Usage:
    PYTHONPATH=services/loop-engine/src python3 -m loop_engine.pack_probes --once

Design guarantees:
- Pure Python standard library only (zero extra dependencies).
- Single declarative runner supporting: ``http_json``, ``cli_version``, ``tcp``,
  ``fs_count``, ``sqlite_fts5``, and ``composite``.
- Strict ``shell=False`` on every subprocess call.
- Bounded per-probe timeout (default 2.0s) executed in parallel via ``ThreadPoolExecutor``.
- Zero secret reading or printing; bearer headers (e.g., ``GITHUB_TOKEN``) are never logged
  and all CLI/HTTP output is scrubbed with ``agy_adapter.scrub_text``.
- Honest status reporting: never fabricates ``"live"`` when a CLI/service is missing,
  unreachable, or unconfigured.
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
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from .agy_adapter import scrub_text

DEFAULT_TIMEOUT_SECONDS = 2.0
DEFAULT_MAX_WORKERS = 10
MAX_SUMMARY_CHARS = 200
MAX_HTTP_BYTES = 65_536

SUPPORTED_PROBE_KINDS: frozenset[str] = frozenset({
    "http_json",
    "cli_version",
    "tcp",
    "pg_probe",
    "valkey_probe",
    "fs_count",
    "sqlite_fts5",
    "composite",
})

PACK_IDS: tuple[str, ...] = (
    # Harnesses & Control Planes
    "antigravity",
    "claude-code",
    "codex",
    "hermes",
    "openclaw",
    "orca",
    "paperclip",
    "playwright",
    "t3-code",
    "herdr",
    "rex",
    # Lab Infra, Identity, Data & Knowledge
    "argocd",
    "caddy",
    "cilium",
    "cluster-pki-secrets",
    "docker",
    "github",
    "keycloak",
    "kubernetes",
    "local-gpu",
    "memory-providers",
    "model-router",
    "observability-stack",
    "obsidian-notebook",
    "openbao",
    "opentofu-ansible",
    "opnsense",
    "postgresql-facts",
    "proxmox",
    "restic-backups",
    "tailscale-dns",
    "valkey",
    # Screen Providers (4-mode screen wall)
    "ttyd-terminal",
    "neko-browser",
    "novnc-desktop",
)

# Declarative probe registry for all 35 packs.
# Supported kinds: http_json, cli_version, tcp, fs_count, sqlite_fts5, composite.
PROBE_SPECS: dict[str, dict[str, Any]] = {
    "antigravity": {
        "kind": "composite",
        "steps": [
            {"kind": "cli_version", "binary": "agy", "args": ["--version"], "label": "agy CLI"},
            {
                "kind": "tcp",
                "env_url": "AGY_CONVERSATIONS_URL",
                "default_host": "127.0.0.1",
                "default_port": 42424,
                "label": "Loopback API",
                "optional": True,
            },
        ],
    },
    "claude-code": {"kind": "cli_version", "binary": "claude", "args": ["--version"], "label": "Claude Code"},
    "codex": {"kind": "cli_version", "binary": "codex", "args": ["--version"], "label": "Codex CLI"},
    "hermes": {
        "kind": "composite",
        "mode": "first_live",
        "steps": [
            {"kind": "http_json", "env_var": "HERMES_URL", "path": "/health", "label": "Hermes Agent"},
            {"kind": "cli_version", "binary": "hermes", "args": ["--version"], "label": "Hermes Agent"},
        ],
    },
    "openclaw": {
        "kind": "composite",
        "mode": "first_live",
        "steps": [
            {"kind": "cli_version", "binary": "openclaw", "args": ["--version"], "label": "OpenClaw"},
            {"kind": "http_json", "env_var": "OPENCLAW_URL", "path": "/health", "label": "OpenClaw"},
        ],
    },
    "orca": {"kind": "cli_version", "binary": "orca", "args": ["--version"], "label": "Orca CLI"},
    "paperclip": {
        "kind": "composite",
        "mode": "first_live",
        "unconfigured_status": "not_configured",
        "steps": [
            {"kind": "cli_version", "binary": "paperclip", "args": ["--version"], "label": "Paperclip"},
            {"kind": "http_json", "env_var": "PAPERCLIP_URL", "path": "/api/health", "label": "Paperclip"},
        ],
    },
    "playwright": {"kind": "cli_version", "binary": "playwright", "args": ["--version"], "label": "Playwright"},
    "t3-code": {"kind": "cli_version", "binary": "t3", "args": ["--version"], "label": "T3 Code"},
    "herdr": {"kind": "cli_version", "binary": "herdr", "args": ["--version"], "label": "herdr"},
    "rex": {"kind": "cli_version", "binary": "rex", "args": ["--version"], "label": "Rex"},
    "argocd": {"kind": "http_json", "env_var": "ARGOCD_URL", "path": "/healthz", "label": "Argo CD"},
    "caddy": {"kind": "http_json", "env_var": "CADDY_ADMIN_URL", "path": "/config/", "label": "Caddy"},
    "cilium": {"kind": "cli_version", "binary": "cilium", "args": ["version", "--client"], "label": "Cilium CLI"},
    "cluster-pki-secrets": {"kind": "cli_version", "binary": "step", "args": ["version"], "label": "step CLI"},
    "docker": {
        "kind": "composite",
        "mode": "first_live",
        "steps": [
            {"kind": "http_json", "env_var": "DOCKER_HOST", "path": "/_ping", "label": "Docker daemon"},
            {"kind": "cli_version", "binary": "docker", "args": ["--version"], "label": "Docker CLI"},
        ],
    },
    "github": {
        "kind": "composite",
        "mode": "first_live",
        "steps": [
            {
                "kind": "http_json",
                "url": "https://api.github.com/rate_limit",
                "token_env": "GITHUB_TOKEN",
                "require_token": True,
                "label": "GitHub REST API",
            },
            {"kind": "cli_version", "binary": "gh", "args": ["auth", "status"], "label": "GitHub CLI"},
        ],
    },
    "keycloak": {
        "kind": "http_json",
        "env_var": "KEYCLOAK_URL",
        "path": "/realms/lab/.well-known/openid-configuration",
        "label": "Keycloak",
    },
    "kubernetes": {
        "kind": "composite",
        "mode": "first_live",
        "fallback_status": "cluster_side",
        "steps": [
            {"kind": "http_json", "env_var": "KUBERNETES_API_URL", "path": "/readyz", "label": "Kubernetes"},
            {"kind": "cli_version", "binary": "kubectl", "args": ["version", "--client"], "label": "kubectl"},
        ],
    },
    "local-gpu": {
        "kind": "http_json",
        "env_var": "LOCAL_GPU_URL",
        "path": "/v1/models",
        "fallback_path": "/health",
        "ok_statuses": (200,),
        "auth_gated_statuses": (401, 403),
        "expect_models_list": True,
        "label": "Local GPU",
    },
    "memory-providers": {"kind": "sqlite_fts5", "label": "Memory Providers"},
    "model-router": {"kind": "http_json", "env_var": "MODEL_ROUTER_URL", "path": "/health", "label": "Model Router"},
    "observability-stack": {
        "kind": "http_json",
        "env_var": "OBSERVABILITY_URL",
        "path": "/-/ready",
        "label": "Observability Stack",
    },
    "obsidian-notebook": {
        "kind": "fs_count",
        "env_vars": ("OBSIDIAN_VAULT_PATH", "OBSIDIAN_NOTEBOOK_DIR"),
        "suffix": ".md",
        "max_count": 5000,
        "label": "Notebook vault",
    },
    "openbao": {
        "kind": "http_json",
        "env_var": "OPENBAO_ADDR",
        "path": "/v1/sys/health",
        "ok_statuses": (200, 429, 472, 473),
        "label": "OpenBao",
    },
    "opentofu-ansible": {
        "kind": "composite",
        "mode": "first_live",
        "steps": [
            {"kind": "cli_version", "binary": "tofu", "args": ["version"], "label": "OpenTofu"},
            {"kind": "cli_version", "binary": "ansible", "args": ["--version"], "label": "Ansible"},
        ],
    },
    "opnsense": {
        "kind": "http_json",
        "env_var": "OPNSENSE_URL",
        "path": "/api/core/firmware/status",
        "ok_statuses": (200, 401),
        "label": "OPNsense",
    },
    "postgresql-facts": {"kind": "pg_probe", "env_url": "POSTGRES_URL", "default_port": 5432, "label": "PostgreSQL"},
    "proxmox": {
        "kind": "http_json",
        "env_var": "PROXMOX_API_URL",
        "path": "/api2/json/version",
        "ok_statuses": (200, 401),
        "unconfigured_status": "remote_probe",
        "label": "Proxmox",
    },
    "restic-backups": {"kind": "cli_version", "binary": "restic", "args": ["version"], "label": "Restic"},
    "tailscale-dns": {"kind": "cli_version", "binary": "tailscale", "args": ["version"], "label": "Tailscale"},
    "valkey": {"kind": "valkey_probe", "env_url": "VALKEY_URL", "default_port": 6379, "label": "Valkey"},
    # Screen Providers (4-mode screen wall telemetry)
    "ttyd-terminal": {
        "kind": "composite",
        "mode": "primary_plus_optional",
        "screen_mode": "terminal",
        "embed_env": "TTYD_URL",
        "steps": [
            {"kind": "http_json", "env_var": "TTYD_URL", "path": "/", "label": "ttyd Terminal"},
            {"kind": "cli_version", "binary": "ttyd", "args": ["--version"], "label": "ttyd CLI", "optional": True},
        ],
    },
    "neko-browser": {
        "kind": "http_json",
        "env_var": "NEKO_URL",
        "path": "/health",
        "screen_mode": "browser",
        "embed_env": "NEKO_URL",
        "label": "Neko Browser",
    },
    "novnc-desktop": {
        "kind": "http_json",
        "env_var": "NOVNC_URL",
        "path": "/",
        "screen_mode": "desktop",
        "embed_env": "NOVNC_URL",
        "label": "noVNC Desktop",
    },
}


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
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "pack_id": pack_id,
        "status": status,
        "checked_at": _iso_now(),
        "latency_ms": max(0, int(latency_ms)),
        "summary": _clean(summary),
        "metrics": list(metrics or []),
        "items": list(items or []),
    }
    if extra:
        payload.update(extra)
    return payload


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


def _http_get_json(
    url: str,
    timeout: float,
    *,
    headers: dict[str, str] | None = None,
) -> tuple[int | None, Any, str, int]:
    started = time.monotonic()
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
        return None, None, "invalid_url", 0
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirectHandler())
    req_headers = {"Accept": "application/json"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers, method="GET")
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


def _call_http_get_json(
    url: str,
    timeout: float,
    headers: dict[str, str] | None = None,
) -> tuple[int | None, Any, str, int]:
    if headers:
        try:
            return _http_get_json(url, timeout, headers=headers)
        except TypeError:
            return _http_get_json(url, timeout)
    return _http_get_json(url, timeout)


def _tcp_open(host: str, port: int, timeout: float) -> tuple[bool, int]:
    started = time.monotonic()
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True, int((time.monotonic() - started) * 1000)
    except OSError:
        return False, int((time.monotonic() - started) * 1000)


def _sanitize_embed_url(raw: str) -> str | None:
    parsed = urllib.parse.urlsplit(raw.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
        return None
    netloc = f"{parsed.hostname}:{parsed.port}" if parsed.port else parsed.hostname
    clean = f"{parsed.scheme}://{netloc}{parsed.path}".rstrip("/")
    scrubbed = _scrub_private_refs(clean)
    return scrubbed if scrubbed.startswith(("http://", "https://")) else None


def _pg_ssl_request_probe(host: str, port: int, timeout: float) -> tuple[bool, str, int]:
    """Bounded PostgreSQL wire-protocol SSLRequest probe.

    Sends the 8-byte SSLRequest message (protocol 80877103). A live PostgreSQL
    server responds with a single byte: b'S' (SSL supported) or b'N' (not).
    """
    started = time.monotonic()
    ssl_request = b"\x00\x00\x00\x08\x04\xd2\x16\x2f"
    try:
        with socket.create_connection((host, port), timeout=timeout) as sock:
            sock.settimeout(timeout)
            sock.sendall(ssl_request)
            reply = sock.recv(1)
            ms = int((time.monotonic() - started) * 1000)
            if reply == b"S":
                return True, "ssl_supported", ms
            if reply == b"N":
                return True, "ssl_declined", ms
            return False, "unexpected_reply", ms
    except OSError as exc:
        return False, exc.__class__.__name__, int((time.monotonic() - started) * 1000)


def _valkey_ping_probe(host: str, port: int, timeout: float) -> tuple[bool, str, int]:
    """Bounded Valkey/Redis RESP PING probe.

    Sends ``PING\\r\\n`` and checks for ``+PONG`` (live) or ``-NOAUTH`` (live, auth-gated).
    """
    started = time.monotonic()
    try:
        with socket.create_connection((host, port), timeout=timeout) as sock:
            sock.settimeout(timeout)
            sock.sendall(b"PING\r\n")
            data = sock.recv(128)
            ms = int((time.monotonic() - started) * 1000)
            text = data.decode("ascii", errors="replace").strip()
            upper = text.upper()
            if upper.startswith("+PONG"):
                return True, "pong", ms
            if upper.startswith("-NOAUTH"):
                return True, "auth_required", ms
            return False, "unexpected_reply", ms
    except OSError as exc:
        return False, exc.__class__.__name__, int((time.monotonic() - started) * 1000)


def _attach_screen_telemetry(res: dict[str, Any], spec: dict[str, Any]) -> dict[str, Any]:
    screen_mode = spec.get("screen_mode")
    if not screen_mode:
        return res
    embed_env = spec.get("embed_env")
    sanitized_url: str | None = None
    if isinstance(embed_env, str) and embed_env:
        candidate = (os.environ.get(embed_env) or "").strip()
        if candidate:
            sanitized_url = _sanitize_embed_url(candidate)
    # Screen sessions require genuine HTTP/service readiness — never a local CLI binary alone.
    session_active = (
        res.get("status") == "live"
        and res.get("service_live") is True
        and sanitized_url is not None
    )
    embed_url = sanitized_url if session_active else None
    sessions: list[dict[str, Any]] = []
    if session_active and embed_url:
        sessions.append({
            "id": f"{res['pack_id']}-primary",
            "mode": screen_mode,
            "embed_url": embed_url,
            "active": True,
        })
    res["mode"] = screen_mode
    res["session_active"] = session_active
    res["embed_url"] = embed_url
    res["sessions"] = sessions
    return res


def _exec_cli_version(pack_id: str, spec: dict[str, Any], timeout: float) -> dict[str, Any]:
    binary = str(spec["binary"])
    version_args = list(spec.get("args") or ["--version"])
    label = str(spec.get("label") or binary)
    path = shutil.which(binary)
    if not path:
        res = _result(
            pack_id,
            "offline",
            latency_ms=0,
            summary=f"{label} CLI not installed on PATH",
            metrics=[{"label": "CLI", "value": "missing", "tone": "muted"}],
        )
        res["cli_ready"] = False
        res["service_live"] = False
        return res
    rc, out, err, ms = _run_cmd([path, *version_args], timeout)
    if rc == 0:
        ver = _first_line(out or err, 64) or "installed"
        res = _result(
            pack_id,
            "live",
            latency_ms=ms,
            summary=f"{label} ready ({ver})",
            metrics=[
                {"label": "CLI", "value": binary, "tone": "ok"},
                {"label": "Version", "value": ver, "tone": "ok"},
            ],
        )
        res["cli_ready"] = True
        res["service_live"] = False
        return res
    reason = _first_line(err or out, 80) or f"exit {rc}"
    res = _result(
        pack_id,
        "degraded",
        latency_ms=ms,
        summary=f"{label} present but check failed ({reason})",
        metrics=[{"label": "CLI", "value": "error", "tone": "warn"}],
    )
    res["cli_ready"] = False
    res["service_live"] = False
    return res


def _exec_http_json(pack_id: str, spec: dict[str, Any], timeout: float) -> dict[str, Any]:
    label = str(spec.get("label") or pack_id)
    ok_statuses = tuple(int(s) for s in spec.get("ok_statuses", (200, 204)))
    auth_gated_statuses = tuple(int(s) for s in spec.get("auth_gated_statuses", ()))
    unconfigured_status = str(spec.get("unconfigured_status") or "unconfigured")

    headers: dict[str, str] = {}
    token_env = spec.get("token_env")
    if isinstance(token_env, str) and token_env:
        token = (os.environ.get(token_env) or "").strip()
        if token:
            headers["Authorization"] = f"Bearer {token}"
        elif spec.get("require_token"):
            res = _result(
                pack_id,
                unconfigured_status,
                latency_ms=0,
                summary=f"Set {token_env} to probe {label}",
                metrics=[{"label": "Auth", "value": "unset", "tone": "muted"}],
            )
            res["service_live"] = False
            return res

    direct_url = (spec.get("url") or "").strip()
    if direct_url:
        full_url = direct_url
        base = direct_url
    else:
        env_var = str(spec.get("env_var") or "")
        base = (os.environ.get(env_var) or "").strip().rstrip("/")
        if not base:
            res = _result(
                pack_id,
                unconfigured_status,
                latency_ms=0,
                summary=f"Set {env_var} to probe {label}",
                metrics=[{"label": "Config", "value": "unset", "tone": "muted"}],
            )
            res["service_live"] = False
            return res
        if not base.startswith(("http://", "https://")):
            res = _result(
                pack_id,
                unconfigured_status,
                latency_ms=0,
                summary=f"{env_var} is not an HTTP(S) URL",
                metrics=[{"label": "Config", "value": "non-http", "tone": "muted"}],
            )
            res["service_live"] = False
            return res
        full_url = f"{base}{spec.get('path', '')}"

    code, body, err, ms = _call_http_get_json(full_url, timeout, headers or None)
    if code in ok_statuses:
        if spec.get("expect_models_list"):
            models = body.get("data") if isinstance(body, dict) else None
            valid_models = (
                isinstance(models, list)
                and all(isinstance(m, dict) and isinstance(m.get("id"), str) and bool(m["id"].strip()) for m in models)
            )
            if not valid_models:
                return _result(
                    pack_id,
                    "degraded",
                    latency_ms=ms,
                    summary=f"{label} returned invalid models payload",
                    metrics=[{"label": "HTTP", "value": str(code), "tone": "warn"}],
                )
            plural = "" if len(models) == 1 else "s"
            res = _result(
                pack_id,
                "live",
                latency_ms=ms,
                summary=f"{label} ready ({len(models)} model{plural})",
                metrics=[
                    {"label": "Models", "value": str(len(models)), "tone": "ok"},
                    {"label": "Latency", "value": f"{ms}ms", "tone": "ok"},
                ],
            )
            res["service_live"] = True
            return res
        note = " (standby)" if code == 429 and pack_id == "openbao" else ""
        res = _result(
            pack_id,
            "live",
            latency_ms=ms,
            summary=f"{label} reachable (HTTP {code}){note}",
            metrics=[
                {"label": "HTTP", "value": str(code), "tone": "ok"},
                {"label": "Latency", "value": f"{ms}ms", "tone": "ok"},
            ],
        )
        res["service_live"] = True
        return res

    fallback_path = spec.get("fallback_path")
    if isinstance(fallback_path, str) and fallback_path and code in (*auth_gated_statuses, None):
        h_code, _h_body, _h_err, h_ms = _call_http_get_json(f"{base}{fallback_path}", timeout, headers or None)
        if h_code in ok_statuses:
            res = _result(
                pack_id,
                "live",
                latency_ms=h_ms,
                summary=f"{label} healthy ({fallback_path} {h_code})",
                metrics=[
                    {"label": "Health", "value": str(h_code), "tone": "ok"},
                    {"label": "Auth", "value": "gated" if code in auth_gated_statuses else "ok", "tone": "ok"},
                ],
            )
            res["service_live"] = True
            return res

    if code is not None:
        res = _result(
            pack_id,
            "degraded",
            latency_ms=ms,
            summary=f"{label} responded HTTP {code}",
            metrics=[{"label": "HTTP", "value": str(code), "tone": "warn"}],
        )
        res["service_live"] = False
        return res
    res = _result(
        pack_id,
        "offline",
        latency_ms=ms,
        summary=f"{label} unreachable ({err})",
        metrics=[{"label": "Status", "value": "unreachable", "tone": "error"}],
    )
    res["service_live"] = False
    return res


def _exec_tcp(pack_id: str, spec: dict[str, Any], timeout: float) -> dict[str, Any]:
    label = str(spec.get("label") or pack_id)
    env_url = spec.get("env_url")
    raw = (os.environ.get(str(env_url)) or "").strip() if env_url else ""
    host = spec.get("default_host")
    port = spec.get("default_port")
    if raw:
        parsed = urllib.parse.urlsplit(raw if "://" in raw else f"tcp://{raw}")
        host = parsed.hostname or host
        port = parsed.port or port
    if not host or not port:
        return _result(
            pack_id,
            "unconfigured",
            latency_ms=0,
            summary=f"Set {env_url} to probe {label}",
            metrics=[{"label": "Config", "value": "unset", "tone": "muted"}],
        )
    ok, ms = _tcp_open(str(host), int(port), min(timeout, 1.0))
    if ok:
        res = _result(
            pack_id,
            "live",
            latency_ms=ms,
            summary=f"{label} TCP reachable (port {port})",
            metrics=[{"label": "TCP", "value": "open", "tone": "ok"}],
        )
        res["service_live"] = True
        return res
    res = _result(
        pack_id,
        "offline",
        latency_ms=ms,
        summary=f"{label} TCP unreachable (port {port})",
        metrics=[{"label": "TCP", "value": "closed", "tone": "error"}],
    )
    res["service_live"] = False
    return res


def _resolve_host_port(spec: dict[str, Any]) -> tuple[str | None, int | None, str]:
    env_url = spec.get("env_url")
    raw = (os.environ.get(str(env_url)) or "").strip() if env_url else ""
    host = spec.get("default_host")
    port = spec.get("default_port")
    if raw:
        parsed = urllib.parse.urlsplit(raw if "://" in raw else f"tcp://{raw}")
        host = parsed.hostname or host
        port = parsed.port or port
    return (str(host) if host else None, int(port) if port else None, str(env_url or ""))


def _exec_pg_probe(pack_id: str, spec: dict[str, Any], timeout: float) -> dict[str, Any]:
    label = str(spec.get("label") or pack_id)
    host, port, env_url = _resolve_host_port(spec)
    if not host or not port:
        res = _result(
            pack_id,
            "unconfigured",
            latency_ms=0,
            summary=f"Set {env_url} to probe {label}",
            metrics=[{"label": "Config", "value": "unset", "tone": "muted"}],
        )
        res["service_live"] = False
        return res
    ok, detail, ms = _pg_ssl_request_probe(host, port, min(timeout, 1.0))
    if ok:
        res = _result(
            pack_id,
            "live",
            latency_ms=ms,
            summary=f"{label} wire protocol ready ({detail})",
            metrics=[
                {"label": "Protocol", "value": "PG SSLRequest", "tone": "ok"},
                {"label": "Reply", "value": detail, "tone": "ok"},
            ],
        )
        res["service_live"] = True
        return res
    status = "degraded" if detail == "unexpected_reply" else "offline"
    tone = "warn" if status == "degraded" else "error"
    res = _result(
        pack_id,
        status,
        latency_ms=ms,
        summary=f"{label} protocol probe failed ({detail})",
        metrics=[{"label": "Protocol", "value": detail, "tone": tone}],
    )
    res["service_live"] = False
    return res


def _exec_valkey_probe(pack_id: str, spec: dict[str, Any], timeout: float) -> dict[str, Any]:
    label = str(spec.get("label") or pack_id)
    host, port, env_url = _resolve_host_port(spec)
    if not host or not port:
        res = _result(
            pack_id,
            "unconfigured",
            latency_ms=0,
            summary=f"Set {env_url} to probe {label}",
            metrics=[{"label": "Config", "value": "unset", "tone": "muted"}],
        )
        res["service_live"] = False
        return res
    ok, detail, ms = _valkey_ping_probe(host, port, min(timeout, 1.0))
    if ok:
        summary_detail = "+PONG" if detail == "pong" else "NOAUTH (auth-gated)"
        res = _result(
            pack_id,
            "live",
            latency_ms=ms,
            summary=f"{label} RESP PING ok ({summary_detail})",
            metrics=[
                {"label": "Protocol", "value": "RESP PING", "tone": "ok"},
                {"label": "Reply", "value": detail, "tone": "ok"},
            ],
        )
        res["service_live"] = True
        return res
    status = "degraded" if detail == "unexpected_reply" else "offline"
    tone = "warn" if status == "degraded" else "error"
    res = _result(
        pack_id,
        status,
        latency_ms=ms,
        summary=f"{label} RESP PING failed ({detail})",
        metrics=[{"label": "Protocol", "value": detail, "tone": tone}],
    )
    res["service_live"] = False
    return res


def _exec_fs_count(pack_id: str, spec: dict[str, Any], timeout: float) -> dict[str, Any]:
    started = time.monotonic()
    deadline = started + max(0.0, float(timeout))
    env_vars = tuple(spec.get("env_vars") or ())
    suffix = str(spec.get("suffix") or ".md")
    max_count = int(spec.get("max_count") or 5000)
    label = str(spec.get("label") or pack_id)

    raw_dir = ""
    for var in env_vars:
        val = (os.environ.get(str(var)) or "").strip()
        if val:
            raw_dir = val
            break
    if not raw_dir:
        joined = " or ".join(env_vars) if env_vars else "vault path"
        return _result(
            pack_id,
            "unconfigured",
            latency_ms=0,
            summary=f"Set {joined} to inspect {label}",
            metrics=[{"label": "Vault", "value": "unset", "tone": "muted"}],
        )
    vault = Path(raw_dir)
    if not vault.is_dir():
        return _result(
            pack_id,
            "offline",
            latency_ms=int((time.monotonic() - started) * 1000),
            summary=f"Configured {label} directory not found",
            metrics=[{"label": "Vault", "value": "missing", "tone": "error"}],
        )
    count = 0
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
            if name.endswith(suffix):
                count += 1
                if count >= max_count:
                    capped = True
                    break
        if timed_out or capped:
            break
    now = time.monotonic()
    if not timed_out and not capped and now >= deadline:
        timed_out = True
    ms = int((now - started) * 1000)
    if capped:
        return _result(
            pack_id,
            "live",
            latency_ms=ms,
            summary=f"{max_count}+ notes indexed",
            metrics=[{"label": "Notes", "value": f"{max_count}+", "tone": "ok"}],
        )
    if timed_out:
        return _result(
            pack_id,
            "degraded",
            latency_ms=ms,
            summary=f"{label} scan truncated at timeout ({count}+ items)",
            metrics=[{"label": "Notes", "value": f"{count}+", "tone": "warn"}],
        )
    unit = "markdown note" if suffix == ".md" else "file"
    plural = "" if count == 1 else "s"
    return _result(
        pack_id,
        "live",
        latency_ms=ms,
        summary=f"{label} accessible ({count} {unit}{plural})",
        metrics=[{"label": "Notes", "value": str(count), "tone": "ok"}],
    )


def _exec_sqlite_fts5(pack_id: str, spec: dict[str, Any], timeout: float) -> dict[str, Any]:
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
    if (os.environ.get("PGVECTOR_URL") or "").strip():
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
        pack_id,
        "live" if fts5_ok else "degraded",
        latency_ms=ms,
        summary="; ".join(details),
        metrics=metrics,
    )


def _exec_composite(pack_id: str, spec: dict[str, Any], timeout: float) -> dict[str, Any]:
    steps = list(spec.get("steps") or [])
    if not steps:
        return _result(pack_id, "unconfigured", latency_ms=0, summary="No probe steps configured")

    mode = str(spec.get("mode") or "primary_plus_optional")
    if mode == "first_live":
        last_res: dict[str, Any] | None = None
        cli_ready: bool | None = None
        service_live: bool | None = None
        for step in steps:
            res = run_declarative_probe(pack_id, step, timeout)
            if "cli_ready" in res:
                cli_ready = bool(res["cli_ready"])
            if "service_live" in res and step.get("kind") != "cli_version":
                service_live = bool(res["service_live"])
            if res["status"] == "live":
                if cli_ready is not None:
                    res["cli_ready"] = cli_ready
                if service_live is not None:
                    res["service_live"] = service_live
                elif step.get("kind") == "cli_version":
                    res["service_live"] = False
                return res
            last_res = res
        fallback = spec.get("fallback_status") or spec.get("unconfigured_status")
        if last_res is not None:
            if fallback:
                last_res["status"] = str(fallback)
            if cli_ready is not None:
                last_res["cli_ready"] = cli_ready
            if service_live is not None:
                last_res["service_live"] = service_live
        return last_res or _result(pack_id, "offline", latency_ms=0, summary="All probe steps failed")

    # primary_plus_optional: first step determines status; optional steps append metrics.
    primary = run_declarative_probe(pack_id, steps[0], timeout)
    for opt in steps[1:]:
        opt_res = run_declarative_probe(pack_id, opt, min(0.3, timeout))
        label = str(opt.get("label") or opt.get("kind") or "check")
        if "cli_ready" in opt_res:
            primary["cli_ready"] = bool(opt_res["cli_ready"])
            val = "ready" if opt_res["cli_ready"] else "missing"
            tone = "ok" if opt_res["cli_ready"] else "muted"
        else:
            val = "up" if opt_res["status"] == "live" else "idle"
            tone = "ok" if opt_res["status"] == "live" else "muted"
        primary["metrics"].append({"label": label, "value": val, "tone": tone})
    return primary


def run_declarative_probe(pack_id: str, spec: dict[str, Any], timeout: float) -> dict[str, Any]:
    """Execute a single declarative probe descriptor and attach 4-mode screen telemetry if applicable."""
    kind = str(spec.get("kind") or "")
    if kind == "http_json":
        res = _exec_http_json(pack_id, spec, timeout)
    elif kind == "cli_version":
        res = _exec_cli_version(pack_id, spec, timeout)
    elif kind == "tcp":
        res = _exec_tcp(pack_id, spec, timeout)
    elif kind == "pg_probe":
        res = _exec_pg_probe(pack_id, spec, timeout)
    elif kind == "valkey_probe":
        res = _exec_valkey_probe(pack_id, spec, timeout)
    elif kind == "fs_count":
        res = _exec_fs_count(pack_id, spec, timeout)
    elif kind == "sqlite_fts5":
        res = _exec_sqlite_fts5(pack_id, spec, timeout)
    elif kind == "composite":
        res = _exec_composite(pack_id, spec, timeout)
    else:
        res = _result(pack_id, "unconfigured", latency_ms=0, summary=f"Unknown probe kind: {kind}")
    return _attach_screen_telemetry(res, spec)


def run_all_probes(
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    max_workers: int = DEFAULT_MAX_WORKERS,
) -> dict[str, Any]:
    """Run all 35 declarative pack probes in parallel and return a JSON-serializable snapshot."""
    bounded_timeout = min(max(float(timeout), 0.1), 5.0)
    started = time.monotonic()
    results_by_id: dict[str, dict[str, Any]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(PACK_IDS)))) as pool:
        futures = {
            pool.submit(run_declarative_probe, pid, PROBE_SPECS[pid], bounded_timeout): pid
            for pid in PACK_IDS
        }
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
    parser = argparse.ArgumentParser(
        description="Run parallel declarative read-only probes for all 35 integration packs."
    )
    parser.add_argument("--once", action="store_true", help="Run once and print JSON snapshot to stdout.")
    parser.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT_SECONDS, help="Per-probe timeout in seconds.")
    args = parser.parse_args(argv)
    if not args.once:
        parser.error("specify --once")
    snapshot = run_all_probes(timeout=args.timeout)
    json.dump(snapshot, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


PROBES: dict[str, Callable[[float], dict[str, Any]]] = {
    pid: (lambda timeout, _pid=pid: run_declarative_probe(_pid, PROBE_SPECS[_pid], timeout))
    for pid in PACK_IDS
}


def __getattr__(name: str) -> Any:
    if name.startswith("_probe_"):
        pid = name[len("_probe_"):].replace("_", "-")
        if pid in PROBES:
            return PROBES[pid]
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


if __name__ == "__main__":
    raise SystemExit(main())
