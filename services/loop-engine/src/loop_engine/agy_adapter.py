"""Pure-stdlib official Google Antigravity (agy) CLI/ACP/Conversations adapter.

Design guarantees:
- Pure Python standard library only ($0 extra dependencies).
- Official first-party interfaces only:
  1. Loopback Conversations HTTP+JSON API (env ``AGY_CONVERSATIONS_URL``, default ``http://127.0.0.1:42424``).
  2. Official ``agy usage`` CLI command via ``subprocess.run(..., shell=False)``.
  3. Pure allowlisted ``argv`` command builder for safe ``agy`` CLI/ACP task dispatch.
- Zero OAuth/token scraping: never reads auth, cookie, session, or keychain files.
- SSRF guard: non-loopback hosts are rejected by default for ``AGY_CONVERSATIONS_URL``.
- Secret and email scrubbing on all CLI output before returning.
"""

from __future__ import annotations

import http.client
import ipaddress
import json
import os
import re
import shutil
import subprocess
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

CONVERSATIONS_URL_ENV = "AGY_CONVERSATIONS_URL"
DEFAULT_CONVERSATIONS_URL = "http://127.0.0.1:42424"
HTTP_TIMEOUT_SECONDS = 3.0
CLI_TIMEOUT_SECONDS = 5.0
MAX_RESPONSE_BYTES = 1_048_576  # 1 MiB

_LOOPBACK_HOSTNAMES = frozenset({"localhost", "127.0.0.1", "::1"})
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
_SHELL_META_RE = re.compile(r"[;&|`$<>()\n\r]")
_MODEL_RE = re.compile(r"^[A-Za-z0-9._:/-]+$")

ALLOWED_CLI_FLAGS = frozenset({
    "--model",
    "--output-format",
    "--input-format",
    "--effort",
    "--mode",
    "--print-timeout",
    "--no-server",
    "-p",
    "--print",
})
_BOOLEAN_CLI_FLAGS = frozenset({"--no-server", "-p", "--print"})
_OUTPUT_FORMATS = frozenset({"text", "json", "stream-json"})
_INPUT_FORMATS = frozenset({"text", "stream-json"})
_EFFORT_LEVELS = frozenset({"none", "low", "medium", "high", "xhigh", "max"})
_MODES = frozenset({"accept-edits", "auto", "plan"})
_TIMEOUT_RE = re.compile(r"^[0-9]+(?:ms|s|m|h)?$")


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Refuse all HTTP redirects so loopback requests cannot be bounced elsewhere."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ARG002
        raise urllib.error.HTTPError(req.full_url, code, "redirects disabled", headers, fp)


def _loopback_opener() -> urllib.request.OpenerDirector:
    """Build an opener that bypasses environment proxies and refuses redirects."""
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirectHandler())


def scrub_text(text: str) -> str:
    """Redact emails, bearer tokens, API keys, and secret-like key/value pairs."""
    if not text:
        return ""
    cleaned = _SECRET_RE.sub(_REDACTED, text)
    cleaned = _EMAIL_RE.sub(_REDACTED_EMAIL, cleaned)
    return cleaned


def _validate_loopback_url(raw_url: str) -> str:
    """Validate that ``raw_url`` uses http/https and resolves strictly to a loopback host."""
    parsed = urllib.parse.urlparse(raw_url.strip())
    if parsed.scheme not in {"http", "https"}:
        raise ValueError(f"unsupported scheme for Conversations API URL: {parsed.scheme!r}")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Conversations API URL must not contain userinfo credentials")
    host = (parsed.hostname or "").lower()
    if not host:
        raise ValueError("Conversations API URL is missing hostname")
    if host not in _LOOPBACK_HOSTNAMES:
        try:
            addr = ipaddress.ip_address(host)
        except ValueError as exc:
            raise ValueError(f"non-loopback Conversations API host rejected: {host!r}") from exc
        if not addr.is_loopback:
            raise ValueError(f"non-loopback Conversations API IP rejected: {host!r}")
    return raw_url.rstrip("/")


def resolve_conversations_url(url: str | None = None) -> str:
    """Resolve and validate the loopback Conversations API base URL."""
    raw = url if url is not None else os.environ.get(CONVERSATIONS_URL_ENV, DEFAULT_CONVERSATIONS_URL)
    return _validate_loopback_url(raw)


def _fetch_json(base_url: str, path: str, *, timeout: float = HTTP_TIMEOUT_SECONDS) -> dict[str, Any]:
    target = f"{base_url}{path}"
    req = urllib.request.Request(target, headers={"Accept": "application/json"}, method="GET")
    bounded_timeout = min(max(timeout, 0.1), HTTP_TIMEOUT_SECONDS)
    opener = _loopback_opener()
    with opener.open(req, timeout=bounded_timeout) as resp:
        raw = resp.read(MAX_RESPONSE_BYTES + 1)
        if len(raw) > MAX_RESPONSE_BYTES:
            raise ValueError("Conversations API response exceeded 1 MiB limit")
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            return {"items": data}
        return data


def get_conversations(
    *,
    url: str | None = None,
    timeout: float = HTTP_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """Fetch conversations from the loopback Antigravity Conversations HTTP+JSON API.

    Returns ``status: "not_connected"`` and ``measured: False`` cleanly when offline.
    """
    try:
        base_url = resolve_conversations_url(url)
    except ValueError as exc:
        return {
            "status": "invalid_url",
            "measured": False,
            "error": str(exc),
            "conversations": [],
            "count": 0,
        }

    try:
        payload = _fetch_json(base_url, "/v1/conversations", timeout=timeout)
    except (
        urllib.error.URLError,
        http.client.HTTPException,
        TimeoutError,
        OSError,
        json.JSONDecodeError,
        ValueError,
    ) as exc:
        return {
            "status": "not_connected",
            "measured": False,
            "url": base_url,
            "error": type(exc).__name__,
            "conversations": [],
            "count": 0,
        }

    raw_items = payload.get("conversations")
    if raw_items is None:
        raw_items = payload.get("items", [])
    if not isinstance(raw_items, list):
        raw_items = []

    conversations: list[dict[str, Any]] = []
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        updated_at = item.get("updated_at")
        conversations.append({
            "id": scrub_text(str(item.get("id", ""))),
            "title": scrub_text(str(item.get("title", ""))),
            "status": scrub_text(str(item.get("status", "unknown"))),
            "updated_at": scrub_text(str(updated_at)) if updated_at is not None else None,
        })

    return {
        "status": "connected",
        "measured": True,
        "url": base_url,
        "conversations": conversations,
        "count": len(conversations),
    }


def get_usage(*, timeout: float = CLI_TIMEOUT_SECONDS) -> dict[str, Any]:
    """Run official ``agy usage`` CLI command with ``shell=False`` and scrub sensitive output."""
    binary = shutil.which("agy")
    if not binary:
        return {
            "status": "not_installed",
            "measured": False,
            "summary": None,
        }

    bounded_timeout = min(max(timeout, 0.5), CLI_TIMEOUT_SECONDS)
    try:
        proc = subprocess.run(
            [binary, "usage"],
            shell=False,
            timeout=bounded_timeout,
            capture_output=True,
            text=True,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {
            "status": "error",
            "measured": False,
            "error": type(exc).__name__,
            "summary": None,
        }

    raw_stdout = (proc.stdout or "").strip()
    raw_stderr = (proc.stderr or "").strip()
    scrubbed_out = scrub_text(raw_stdout)
    scrubbed_err = scrub_text(raw_stderr)

    if proc.returncode != 0:
        return {
            "status": "error",
            "measured": False,
            "returncode": proc.returncode,
            "error": scrubbed_err or f"exit {proc.returncode}",
            "summary": None,
        }

    parsed: dict[str, Any] | None = None
    if scrubbed_out.startswith("{"):
        try:
            candidate = json.loads(scrubbed_out)
            if isinstance(candidate, dict):
                parsed = candidate
        except json.JSONDecodeError:
            parsed = None

    return {
        "status": "ok",
        "measured": True,
        "summary": scrubbed_out,
        "data": parsed,
    }


def get_status(
    *,
    url: str | None = None,
    include_usage: bool = True,
) -> dict[str, Any]:
    """Return combined read-only status for the local Antigravity harness."""
    binary = shutil.which("agy")
    conv = get_conversations(url=url)
    usage = get_usage() if include_usage else {"status": "skipped", "measured": False, "summary": None}

    if conv["status"] == "connected":
        overall = "connected"
    elif binary:
        overall = "cli_available"
    else:
        overall = "not_connected"

    return {
        "harness": "antigravity",
        "status": overall,
        "measured": bool(conv.get("measured") or usage.get("measured")),
        "cli": {
            "installed": bool(binary),
            "binary": "agy" if binary else None,
        },
        "conversations_api": {
            "status": conv["status"],
            "measured": conv["measured"],
            "count": conv["count"],
        },
        "usage": usage,
    }


def _validate_model(model: str) -> str:
    if not isinstance(model, str) or not model.strip() or model.startswith("-") or not _MODEL_RE.fullmatch(model):
        raise ValueError(f"invalid --model value: {model!r}")
    return model


def validate_cwd(cwd: str) -> str:
    """Validate a working directory path to be passed via ``subprocess.Popen(..., cwd=...)``."""
    if (
        not isinstance(cwd, str)
        or not cwd.strip()
        or cwd.startswith("-")
        or _SHELL_META_RE.search(cwd)
        or ".." in cwd.split("/")
    ):
        raise ValueError(f"invalid cwd value: {cwd!r}")
    return cwd


_validate_cwd = validate_cwd


def _validate_prompt(prompt: str) -> str:
    if not isinstance(prompt, str) or not prompt.strip() or prompt.startswith("-"):
        raise ValueError("invalid --prompt value: must be non-empty and not start with '-'")
    return prompt


def _validate_flag_value(flag: str, val: str) -> str:
    if not isinstance(val, str) or not val.strip() or val.startswith("-"):
        raise ValueError(f"invalid {flag} value: {val!r}")
    if flag == "--model":
        return _validate_model(val)
    if flag == "--output-format" and val not in _OUTPUT_FORMATS:
        raise ValueError(f"invalid --output-format value: {val!r}")
    if flag == "--input-format" and val not in _INPUT_FORMATS:
        raise ValueError(f"invalid --input-format value: {val!r}")
    if flag == "--effort" and val not in _EFFORT_LEVELS:
        raise ValueError(f"invalid --effort value: {val!r}")
    if flag == "--mode" and val not in _MODES:
        raise ValueError(f"invalid --mode value: {val!r}")
    if flag == "--print-timeout" and not _TIMEOUT_RE.fullmatch(val):
        raise ValueError(f"invalid --print-timeout value: {val!r}")
    return val


def validate_no_sandbox_skip_permissions(flags: Any) -> None:
    """Pre-exec guard refusing invocations that combine --sandbox with --dangerously-skip-permissions (RB-0317)."""
    if not flags:
        return
    if isinstance(flags, dict):
        names = set(flags.keys())
    else:
        names = {str(item).split("=", 1)[0] for item in flags}
    if "--sandbox" in names and "--dangerously-skip-permissions" in names:
        raise ValueError(
            "RB-0317: refusing to combine --sandbox with --dangerously-skip-permissions"
        )


def build_agy_command(
    *,
    prompt: str | None = None,
    model: str | None = None,
    cwd: str | None = None,
    acp: bool = False,
    stream_json: bool = False,
    extra_flags: dict[str, str] | None = None,
) -> list[str]:
    """Build a safe, allowlisted ``argv`` list for official ``agy`` CLI/ACP dispatch.

    - ``acp=True`` emits ``["agy", "acp", ...]`` (subcommand, never ``--acp``).
    - ``stream_json=True`` emits ``["agy", "-p", "--output-format", "stream-json", ...]``.
    - ``--cwd`` is rejected; callers must pass ``cwd=validate_cwd(cwd)`` to ``subprocess.Popen``.
    - Prompt text is intentionally not placed on argv (use ``build_agy_invocation`` for stdin).
    """
    if cwd is not None:
        raise ValueError("do not pass --cwd to agy CLI; pass cwd=validate_cwd(cwd) to subprocess.Popen")
    if prompt is not None:
        _validate_prompt(prompt)
    if extra_flags:
        validate_no_sandbox_skip_permissions(extra_flags)
        if "--acp" in extra_flags:
            raise ValueError("disallowed agy flag(s): --acp (use acp=True for the 'agy acp' subcommand)")
        if "--cwd" in extra_flags:
            raise ValueError("disallowed agy flag(s): --cwd (pass cwd=validate_cwd(cwd) to subprocess.Popen)")
        unknown = sorted(set(extra_flags.keys()) - ALLOWED_CLI_FLAGS)
        if unknown:
            raise ValueError(f"disallowed agy flag(s): {', '.join(unknown)}")

    named_provided: set[str] = set()
    if model is not None:
        named_provided.add("--model")
    if stream_json:
        named_provided.update({"-p", "--print", "--output-format"})

    argv: list[str] = ["agy"]

    if acp:
        argv.append("acp")
    elif stream_json:
        argv.extend(["--output-format", "stream-json"])

    if model is not None:
        argv.extend(["--model", _validate_model(model)])

    if extra_flags:
        for flag in sorted(extra_flags.keys()):
            if flag in named_provided:
                raise ValueError(f"duplicate agy flag: {flag}")
            val = extra_flags[flag]
            if flag in _BOOLEAN_CLI_FLAGS:
                raise ValueError(f"boolean flag {flag} does not accept a value")
            argv.extend([flag, _validate_flag_value(flag, val)])

    if not acp and prompt is not None:
        argv.append(f"--print={_validate_prompt(prompt)}")
    elif not acp and stream_json:
        argv.extend(["--input-format", "stream-json"])

    return argv


def build_agy_invocation(
    *,
    prompt: str | None = None,
    model: str | None = None,
    cwd: str | None = None,
    acp: bool = False,
    stream_json: bool = False,
    extra_flags: dict[str, str] | None = None,
) -> tuple[list[str], str | None, str | None]:
    """Return ``(argv, stdin_text, validated_cwd)`` for safe ``subprocess.Popen(..., cwd=..., shell=False)``."""
    validated_cwd = validate_cwd(cwd) if cwd is not None else None
    argv = build_agy_command(
        prompt=prompt if not acp else None,
        model=model,
        cwd=None,
        acp=acp,
        stream_json=stream_json,
        extra_flags=extra_flags,
    )
    stdin_text = prompt if acp else None
    return argv, stdin_text, validated_cwd


def extract_stream_json_text(stdout: str) -> str:
    """Extract final assistant text from ``agy -p --output-format stream-json`` NDJSON output.

    Falls back to returning the stripped raw stdout if the output is not NDJSON.
    """
    raw = (stdout or "").strip()
    if not raw:
        return ""
    texts: list[str] = []
    result_text: str | None = None
    saw_json = False
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            if not saw_json:
                return raw
            continue
        if not isinstance(event, dict):
            continue
        saw_json = True
        step_update = event.get("step_update")
        if isinstance(step_update, dict):
            delta = step_update.get("text_delta")
            if isinstance(delta, str) and delta:
                texts.append(delta)
                continue
        res_field = event.get("result")
        if isinstance(res_field, dict) and isinstance(res_field.get("response"), str) and res_field["response"].strip():
            result_text = res_field["response"].strip()
        elif isinstance(res_field, str) and res_field.strip():
            result_text = res_field.strip()
        elif isinstance(event.get("text"), str) and event["text"].strip():
            texts.append(event["text"])
        elif isinstance(event.get("content"), str) and event["content"].strip():
            texts.append(event["content"])
        elif isinstance(event.get("message"), dict):
            msg_content = event["message"].get("content")
            if isinstance(msg_content, str) and msg_content.strip():
                texts.append(msg_content)
    if result_text is not None:
        return result_text
    if texts:
        return "".join(texts).strip()
    return raw
