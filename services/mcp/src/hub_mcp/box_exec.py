"""Opt-in, admin-only 1-tool Agent-Box execution via loop-engine (RB-0314 / SPEC-0108 / D-0031).

Feature-flagged behind ``HUB_MCP_BOX_EXEC_ENABLED=1`` and gated by
``loop_control`` admin-group checks plus verified ``X-Central-Hub-Actor``.
"""

from __future__ import annotations

import os
import re
import urllib.parse
from typing import Any

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_BOX_EXEC_ENABLED"
DISABLED_REASON = "box_exec_disabled"
BOX_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,63}$")
DEFAULT_TIMEOUT_SECONDS = 30
DEFAULT_MAX_OUTPUT_BYTES = 16384


def enabled() -> bool:
    """Return True only when HUB_MCP_BOX_EXEC_ENABLED is explicitly set to '1'."""
    return os.environ.get(ENABLED_ENV, "").strip() == "1"


def _check_args(
    box_id: str,
    argv: list[str],
    timeout_seconds: int,
    max_output_bytes: int,
) -> None:
    if not isinstance(box_id, str) or not BOX_ID_RE.fullmatch(box_id.strip()):
        raise ValueError("box_id must match ^[a-z0-9][a-z0-9._-]{1,63}$")
    if not isinstance(argv, list) or not 1 <= len(argv) <= 64 or not all(isinstance(a, str) and a for a in argv):
        raise ValueError("argv must be a non-empty list of 1..64 non-empty strings")
    if isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, int) or not 1 <= timeout_seconds <= 120:
        raise ValueError("timeout_seconds must be an integer between 1 and 120")
    if (
        isinstance(max_output_bytes, bool)
        or not isinstance(max_output_bytes, int)
        or not 256 <= max_output_bytes <= 65536
    ):
        raise ValueError("max_output_bytes must be an integer between 256 and 65536")


def box_exec(
    box_id: str,
    argv: list[str],
    timeout_seconds: int = DEFAULT_TIMEOUT_SECONDS,
    max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES,
    cwd: str | None = None,
    snapshot_ref: str | None = None,
) -> dict[str, Any]:
    """Execute a sandboxed argv command inside an Agent-Box via loop-engine."""
    if not enabled():
        return {"available": False, "reason": DISABLED_REASON}

    def body() -> tuple[str, dict[str, Any]]:
        payload: dict[str, Any] = {
            "argv": list(argv),
            "timeout_seconds": timeout_seconds,
            "max_output_bytes": max_output_bytes,
        }
        if cwd is not None:
            payload["cwd"] = cwd
        if snapshot_ref is not None:
            payload["snapshot_ref"] = snapshot_ref
        path = f"/api/v1/boxes/{urllib.parse.quote(box_id.strip(), safe='')}/exec"
        return path, payload

    return loop_control._control(  # noqa: SLF001 - intentional contract reuse
        lambda: _check_args(box_id, argv, timeout_seconds, max_output_bytes),
        body,
        admin=True,
        timeout=min(float(timeout_seconds) + 5.0, 125.0),
    )


def register_box_exec_tool(mcp: Any) -> None:
    """Register the ``box_exec`` MCP tool on a FastMCP instance."""
    mcp.tool()(box_exec)
