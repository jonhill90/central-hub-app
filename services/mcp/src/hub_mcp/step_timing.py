"""Opt-in Step Timing summary MCP tool (`timing_summary`, W28-S2).

Off by default: `server.py` registers `timing_summary` only when `HUB_MCP_STEP_TIMING_ENABLED` is
exactly `1`, preserving `hub-mcp`'s default 39-tool contract (`test_tool_inventory.py`). Every call
routes through `loop_control._control`, preserving its configuration checks, no-proxy opener,
bounded timeouts, and deep secret redaction.
"""

from __future__ import annotations

import os
import urllib.parse

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_STEP_TIMING_ENABLED"
TOOLS = ("timing_summary",)


def enabled() -> bool:
    """Whether `HUB_MCP_STEP_TIMING_ENABLED` is exactly `1`."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def _check_args(run_id: object, wave_id: object, slice_id: object) -> None:
    for name, value in (("run_id", run_id), ("wave_id", wave_id), ("slice_id", slice_id)):
        if value is not None and (not isinstance(value, str) or not value.strip()):
            raise ValueError(f"{name} must be a non-empty string or null")


def timing_summary(
    run_id: str | None = None,
    wave_id: str | None = None,
    slice_id: str | None = None,
) -> dict:
    """GET /api/v1/timings/summary: query per-category step timing shares and bottlenecks."""

    def path() -> tuple[str, None]:
        query: dict[str, str] = {}
        if run_id is not None:
            query["run_id"] = run_id.strip()
        if wave_id is not None:
            query["wave_id"] = wave_id.strip()
        if slice_id is not None:
            query["slice_id"] = slice_id.strip()
        qs = urllib.parse.urlencode(query)
        return ("/api/v1/timings/summary?" + qs) if qs else "/api/v1/timings/summary", None

    answer = loop_control._control(
        lambda: _check_args(run_id, wave_id, slice_id),
        path,
        admin=False,
    )
    if answer.get("ok") is True and not isinstance(answer["result"].get("by_category"), dict):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer
