#!/usr/bin/env python3
"""Emit real E2E wave stage timing spans to Central Hub (W44-S1c).

Pure Python stdlib CLI that sends a stage timing span to
``POST <hub-url>/api/v1/telemetry/spans``.

Use ``--dry-run`` to validate and print the payload without sending HTTP requests.
"""

from __future__ import annotations

import argparse
import http.client
import ipaddress
import json
import os
import stat
import sys
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

WAVE_STAGES = (
    "brief",
    "parallel-build",
    "local-gate",
    "browser-gate",
    "cross-family-review",
    "github-ci",
    "argocd-sync",
    "notebook",
)
ALLOWED_STATUSES = ("in_progress", "completed", "failed", "cancelled", "unmeasured")


def _validate_hub_url(url: str) -> urllib.parse.SplitResult:
    split = urllib.parse.urlsplit(url)
    if split.scheme not in ("https", "http") or not split.hostname or "@" in split.netloc:
        raise ValueError("--hub-url must be an https URL (or http to loopback only) with no userinfo")
    if split.scheme == "http":
        host = split.hostname
        try:
            loopback = ipaddress.ip_address(host).is_loopback
        except ValueError:
            loopback = host == "localhost"
        if not loopback:
            raise ValueError("--hub-url must use https for non-loopback hosts")
    return split


DEFAULT_ACTOR = "mcp:wave-span-emitter"


def _read_token(path: str, label: str = "--token-file") -> str:
    expanded = os.path.expanduser(path)
    info = os.stat(expanded)
    if info.st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        raise ValueError(f"{label} must not be readable by group or others (chmod 600)")
    token = Path(expanded).read_text(encoding="utf-8").strip()
    if len(token) < 8 or any(c.isspace() for c in token):
        raise ValueError(f"{label} does not contain a valid bearer token")
    return token


def resolve_token(token_file: str | None = None, env: dict[str, str] | None = None) -> str | None:
    """Resolve bearer token in priority order:
    1) --token-file CLI flag (chmod 600)
    2) LOOP_ENGINE_API_TOKEN_FILE env var (chmod 600)
    3) LOOP_ENGINE_API_TOKEN env var
    4) HUB_MCP_LOOP_TOKEN env var
    """
    environ = env if env is not None else os.environ
    if token_file:
        return _read_token(token_file, "--token-file")
    env_file = (environ.get("LOOP_ENGINE_API_TOKEN_FILE") or "").strip()
    if env_file:
        return _read_token(env_file, "LOOP_ENGINE_API_TOKEN_FILE")
    for var in ("LOOP_ENGINE_API_TOKEN", "HUB_MCP_LOOP_TOKEN"):
        val = (environ.get(var) or "").strip()
        if val:
            return val
    return None


def _parse_ts(value: str | None, field_name: str) -> datetime | None:
    if not value:
        return None
    normalized = value[:-1] + "+00:00" if value.endswith("Z") else value
    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise ValueError(f"{field_name} must be a valid ISO-8601 timestamp") from exc
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def build_span_payload(args: argparse.Namespace) -> dict[str, Any]:
    started_dt = _parse_ts(args.started_at, "--started-at")
    ended_dt = _parse_ts(args.ended_at, "--ended-at")
    if started_dt and ended_dt and ended_dt < started_dt:
        raise ValueError("--ended-at must not be earlier than --started-at")
    duration_ms: int | None = None
    if started_dt and ended_dt:
        duration_ms = max(0, int((ended_dt - started_dt).total_seconds() * 1000))
    status = args.status
    if not status:
        if started_dt and not ended_dt:
            status = "in_progress"
        elif duration_ms is None:
            status = "unmeasured"
        else:
            status = "completed"
    return {
        "wave_id": args.wave_id,
        "stage": args.stage,
        "started_at": started_dt.isoformat().replace("+00:00", "Z") if started_dt else None,
        "ended_at": ended_dt.isoformat().replace("+00:00", "Z") if ended_dt else None,
        "duration_ms": duration_ms,
        "status": status,
    }


def post_span(
    hub_url: str,
    payload: dict[str, Any],
    *,
    token: str | None = None,
    actor: str = DEFAULT_ACTOR,
    timeout: float = 10.0,
) -> int:
    split = _validate_hub_url(hub_url)
    conn_cls = http.client.HTTPSConnection if split.scheme == "https" else http.client.HTTPConnection
    conn = conn_cls(split.hostname, split.port, timeout=timeout)
    base = split.path.rstrip("/")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "central-hub-wave-span-emitter",
        "Connection": "close",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
        headers["X-Central-Hub-Actor"] = actor
    try:
        conn.request("POST", f"{base}/api/v1/telemetry/spans", body=json.dumps(payload).encode("utf-8"), headers=headers)
        resp = conn.getresponse()
        resp.read(65536)
        return int(resp.status)
    finally:
        conn.close()


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Emit a real E2E wave stage timing span.")
    p.add_argument("--wave-id", required=True, help="Wave identifier (e.g. w44)")
    p.add_argument("--stage", required=True, choices=WAVE_STAGES, help="Canonical wave stage name")
    p.add_argument("--started-at", help="ISO-8601 start timestamp")
    p.add_argument("--ended-at", help="ISO-8601 end timestamp")
    p.add_argument("--status", choices=ALLOWED_STATUSES, help="Optional explicit span status")
    p.add_argument("--hub-url", default="http://127.0.0.1:8090", help="Hub base URL (https, or http to loopback only)")
    p.add_argument("--token-file", help="Optional chmod 600 bearer token file")
    p.add_argument("--actor", default=DEFAULT_ACTOR, help="X-Central-Hub-Actor header when using token auth")
    p.add_argument("--dry-run", action="store_true", help="Print JSON payload without sending HTTP requests")
    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        payload = build_span_payload(args)
    except ValueError as exc:
        print(f"emit-wave-span: {exc}", file=sys.stderr)
        return 2
    if args.dry_run:
        print(json.dumps(payload))
        return 0
    try:
        _validate_hub_url(args.hub_url)
        token = resolve_token(args.token_file)
        status = post_span(args.hub_url, payload, token=token, actor=args.actor)
    except ValueError as exc:
        print(f"emit-wave-span: {exc}", file=sys.stderr)
        return 2
    except Exception as exc:
        print(f"emit-wave-span: send failed ({exc.__class__.__name__})", file=sys.stderr)
        return 1
    if status not in (200, 201, 202):
        print(f"emit-wave-span: HTTP {status}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
