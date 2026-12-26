"""Opt-in Agent Box Score MCP tool (`agent_box_score`, W27-S4).

Off by default: `server.py` registers `agent_box_score` only when `HUB_MCP_BOX_SCORE_ENABLED` is
exactly `1`, preserving `hub-mcp`'s default 39-tool contract (`test_tool_inventory.py`). Every call
routes through `loop_control._control`, preserving its configuration checks, no-proxy opener,
bounded timeouts, and deep secret redaction.
"""

from __future__ import annotations

import os
import urllib.parse

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_BOX_SCORE_ENABLED"
TOOLS = ("agent_box_score",)


def enabled() -> bool:
    """Whether `HUB_MCP_BOX_SCORE_ENABLED` is exactly `1`."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def _check_args(agent_id: object, task_class: object, include_stale: object) -> None:
    if agent_id is not None and (not isinstance(agent_id, str) or not agent_id.strip()):
        raise ValueError("agent_id must be a non-empty string or null")
    if task_class is not None and (not isinstance(task_class, str) or not task_class.strip()):
        raise ValueError("task_class must be a non-empty string or null")
    if not isinstance(include_stale, bool):
        raise ValueError("include_stale must be a boolean")


def agent_box_score(
    agent_id: str | None = None,
    task_class: str | None = None,
    include_stale: bool = True,
) -> dict:
    """GET /api/v1/agents/box-score: query passive real-PR agent box-score buckets (read-only)."""

    def path() -> tuple[str, None]:
        query: dict[str, str] = {"include_stale": "true" if include_stale else "false"}
        if agent_id is not None:
            query["agent_id"] = agent_id.strip()
        if task_class is not None:
            query["task_class"] = task_class.strip()
        return "/api/v1/agents/box-score?" + urllib.parse.urlencode(query), None

    answer = loop_control._control(
        lambda: _check_args(agent_id, task_class, include_stale),
        path,
        admin=False,
    )
    if answer.get("ok") is True and not isinstance(answer["result"].get("buckets"), list):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer
