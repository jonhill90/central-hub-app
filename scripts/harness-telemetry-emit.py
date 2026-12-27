#!/usr/bin/env python3
"""Secret-scrubbing live harness telemetry emitter (W44-S1c).

Pure Python stdlib CLI. Reads a transcript JSONL file, a stdin JSON event (e.g. from a
Stop hook), or explicit ``--summary`` text, scrubs tokens/secrets/emails locally, and
POSTs sanitized events to ``<hub-url>/api/v1/workbench/harness/events``.

Use ``--dry-run`` for offline verification without making network requests.
"""

from __future__ import annotations

import argparse
import http.client
import ipaddress
import json
import os
import re
import stat
import sys
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_REDACTED = "[REDACTED]"
_REDACTED_EMAIL = "[EMAIL_REDACTED]"
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_SECRET_RE = re.compile(
    r"(\bBearer\s+\S+"
    r"|\bBasic\s+\S+"
    r"|\bsk-[A-Za-z0-9_-]{12,}"
    r"|\bgh[pousr]_[A-Za-z0-9_]{12,}"
    r"|\bgithub_pat_[A-Za-z0-9_]{12,}"
    r"|\bAIza[A-Za-z0-9_-]{12,}"
    r"|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"
    r"|\bya29\.[A-Za-z0-9._-]+"
    r'|["\']?(?:access[_-]?token|refresh[_-]?token|api[_-]?key|token|secret|password|passwd|authorization)["\']?\s*[:=]\s*(?:"[^"]*"|\'[^\']*\'|(?:(?:Bearer|Basic)\s+)?\S+))',
    re.I,
)


def scrub_text(text: str) -> str:
    if not text:
        return ""
    cleaned = _SECRET_RE.sub(_REDACTED, text)
    return _EMAIL_RE.sub(_REDACTED_EMAIL, cleaned)


def _scrub_obj(val: Any) -> Any:
    if isinstance(val, str):
        return scrub_text(val)
    if isinstance(val, dict):
        return {str(k): _scrub_obj(v) for k, v in val.items()}
    if isinstance(val, list):
        return [_scrub_obj(v) for v in val]
    return val


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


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


def _read_token(path: str) -> str:
    expanded = os.path.expanduser(path)
    info = os.stat(expanded)
    if info.st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        raise ValueError("--token-file must not be readable by group or others (chmod 600)")
    token = Path(expanded).read_text(encoding="utf-8").strip()
    if len(token) < 8 or any(c.isspace() for c in token):
        raise ValueError("--token-file does not contain a valid bearer token")
    return token


def _event_from_record(rec: dict[str, Any], *, default_harness: str, default_session: str | None) -> dict[str, Any]:
    harness = str(rec.get("harness") or default_harness).strip().lower()
    event_type = str(rec.get("event_type") or rec.get("type") or "note").strip().lower()
    allowed_types = {"turn_start", "turn_end", "tool_call", "tool_result", "stop", "error", "heartbeat", "note"}
    if event_type not in allowed_types:
        event_type = "note"
    summary_raw = rec.get("summary") or rec.get("title") or ""
    message_raw = rec.get("message") or rec.get("text") or rec.get("content") or ""
    tool_raw = rec.get("tool_name") or rec.get("tool") or None
    raw_meta = rec.get("metadata") if isinstance(rec.get("metadata"), dict) else None
    event: dict[str, Any] = {
        "harness": harness,
        "session_id": str(rec.get("session_id") or default_session) if (rec.get("session_id") or default_session) else None,
        "event_type": event_type,
        "tool_name": scrub_text(str(tool_raw))[:128] if tool_raw else None,
        "summary": scrub_text(str(summary_raw))[:500] if summary_raw else None,
        "message": scrub_text(str(message_raw))[:2000] if message_raw else None,
        "metadata": _scrub_obj(raw_meta) if raw_meta else None,
        "occurred_at": str(rec.get("occurred_at") or rec.get("timestamp") or _utc_now()),
    }
    return event


def collect_events(args: argparse.Namespace, *, stdin_text: str | None = None) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    if args.transcript:
        path = Path(args.transcript)
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            stripped = line.strip()
            if not stripped:
                continue
            try:
                rec = json.loads(stripped)
            except json.JSONDecodeError:
                continue
            if isinstance(rec, dict):
                events.append(_event_from_record(rec, default_harness=args.harness, default_session=args.session_id))
    elif args.summary:
        events.append(
            _event_from_record(
                {
                    "harness": args.harness,
                    "session_id": args.session_id,
                    "event_type": args.event_type,
                    "tool_name": args.tool_name,
                    "summary": args.summary,
                    "message": args.message,
                },
                default_harness=args.harness,
                default_session=args.session_id,
            )
        )
    else:
        raw_in = stdin_text if stdin_text is not None else sys.stdin.read()
        raw_in = raw_in.strip()
        if raw_in:
            parsed = json.loads(raw_in)
            if isinstance(parsed, dict):
                events.append(_event_from_record(parsed, default_harness=args.harness, default_session=args.session_id))
            elif isinstance(parsed, list):
                for item in parsed:
                    if isinstance(item, dict):
                        events.append(_event_from_record(item, default_harness=args.harness, default_session=args.session_id))
    return events


def post_event(hub_url: str, event: dict[str, Any], *, token: str | None = None, timeout: float = 10.0) -> int:
    split = _validate_hub_url(hub_url)
    conn_cls = http.client.HTTPSConnection if split.scheme == "https" else http.client.HTTPConnection
    conn = conn_cls(split.hostname, split.port, timeout=timeout)
    base = split.path.rstrip("/")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "central-hub-telemetry-emitter",
        "Connection": "close",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        conn.request("POST", f"{base}/api/v1/workbench/harness/events", body=json.dumps(event).encode("utf-8"), headers=headers)
        resp = conn.getresponse()
        resp.read(65536)
        return int(resp.status)
    finally:
        conn.close()


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Scrub and emit live harness conversation telemetry events.")
    p.add_argument("--hub-url", default="http://127.0.0.1:8090", help="Hub base URL (https, or http to loopback only)")
    p.add_argument("--token-file", help="Optional chmod 600 bearer token file")
    p.add_argument("--harness", default="antigravity", help="Harness identifier (antigravity, hermes, openclaw, etc.)")
    p.add_argument("--session-id", help="Optional session identifier")
    p.add_argument("--event-type", default="stop", help="Event type when using --summary")
    p.add_argument("--tool-name", help="Optional tool name when using --summary")
    p.add_argument("--summary", help="Direct event summary text (scrubbed locally)")
    p.add_argument("--message", help="Optional event message text (scrubbed locally)")
    p.add_argument("--transcript", help="Path to a transcript.jsonl file")
    p.add_argument("--dry-run", action="store_true", help="Print scrubbed JSON events without sending HTTP requests")
    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        events = collect_events(args)
    except Exception as exc:
        print(f"harness-telemetry-emit: failed to read input ({exc})", file=sys.stderr)
        return 2
    if not events:
        print("harness-telemetry-emit: no events to emit", file=sys.stderr)
        return 0
    if args.dry_run:
        for ev in events:
            print(json.dumps(ev))
        return 0
    try:
        _validate_hub_url(args.hub_url)
        token = _read_token(args.token_file) if args.token_file else None
    except ValueError as exc:
        print(f"harness-telemetry-emit: {exc}", file=sys.stderr)
        return 2
    failures = 0
    for ev in events:
        try:
            status = post_event(args.hub_url, ev, token=token)
            if status not in (200, 201, 202):
                failures += 1
                print(f"harness-telemetry-emit: HTTP {status}", file=sys.stderr)
        except Exception as exc:
            failures += 1
            print(f"harness-telemetry-emit: send failed ({exc.__class__.__name__})", file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
