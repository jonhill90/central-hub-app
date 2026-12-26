"""Opt-in live capability manifest MCP tool (`capability_manifest`).

Off by default: `server.py` registers this tool only when `HUB_MCP_CAPABILITY_MANIFEST_ENABLED`
is exactly `1`, preserving `hub-mcp`'s default 39-tool contract (`test_tool_inventory.py`).

Calls loop-engine's `GET /api/v1/capabilities/manifest` when `HUB_MCP_LOOP_API_URL` is set,
or returns a compact local snapshot when offline/unconfigured. All output is recursively
secret-scrubbed before returning.
"""

from __future__ import annotations

import os
import re
from typing import Any

from hub_mcp import loop_control, memory_providers

ENABLED_ENV = "HUB_MCP_CAPABILITY_MANIFEST_ENABLED"
TOOLS = ("capability_manifest",)
REDACTED = "[REDACTED]"

_SENSITIVE_KEY_RE = re.compile(
    r"(secrets?|tokens?|passwords?|passwd|api[_-]?keys?|access[_-]?keys?|signing[_-]?keys?"
    r"|private[_-]?keys?|client[_-]?secrets?|credentials?|auth[_-]?headers?|authorization"
    r"|bearer|cookie|jwt|dsn|\bkey\b)",
    re.I,
)
_SECRET_VALUE_RE = re.compile(
    r"(\bBearer\s+\S+"
    r"|\bgh[pousr]_[A-Za-z0-9_]+"
    r"|\bgithub_pat_[A-Za-z0-9_]+"
    r"|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"
    r"|\bsk-[A-Za-z0-9_-]{12,}"
    r"|\bAIza[A-Za-z0-9_-]+"
    r"|\bxox[baprs]-[A-Za-z0-9-]+"
    r"|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$))",
    re.I,
)


def enabled() -> bool:
    """Whether `HUB_MCP_CAPABILITY_MANIFEST_ENABLED` is exactly `1`."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def scrub_secrets(value: Any) -> Any:
    """Recursively redact sensitive dict keys and secret-like string values."""
    if isinstance(value, dict):
        cleaned: dict[str, Any] = {}
        for k, v in value.items():
            key_str = str(k)
            if _SENSITIVE_KEY_RE.search(key_str):
                cleaned[key_str] = REDACTED
            else:
                cleaned[key_str] = scrub_secrets(v)
        return cleaned
    if isinstance(value, list):
        return [scrub_secrets(item) for item in value]
    if isinstance(value, tuple):
        return [scrub_secrets(item) for item in value]
    if isinstance(value, str):
        return _SECRET_VALUE_RE.sub(REDACTED, value)
    return value


def _local_fallback() -> dict[str, Any]:
    providers = list(memory_providers.available())
    return {
        "schema_version": "1",
        "source": "local_fallback",
        "memory_providers": providers,
        "packs": [],
        "connectors": [],
        "flags": {
            "equipped": {
                "memory_providers": bool(providers),
                "packs": False,
                "connectors": False,
            },
            "available": {
                "memory_providers": True,
                "packs": False,
                "connectors": False,
            },
            "evaluated": {
                "mastery_cards": 0,
                "tools": [],
            },
        },
    }


def get_manifest() -> dict[str, Any]:
    """Return a strictly secret-scrubbed live capability manifest."""
    if not os.environ.get(loop_control.URL_ENV):
        return scrub_secrets({"ok": True, "manifest": _local_fallback()})

    answer = loop_control._control(
        lambda: None,
        lambda: ("/api/v1/capabilities/manifest", None),
        admin=False,
    )
    if answer.get("ok") is True:
        return scrub_secrets({"ok": True, "manifest": answer.get("result")})
    return scrub_secrets({"ok": True, "manifest": _local_fallback(), "upstream_reason": answer.get("reason")})
