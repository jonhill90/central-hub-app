"""Opt-in X Knowledge Distiller & Noise Filter MCP tool (`x_distill`, W56-S1a).

Off by default: `server.py` registers `x_distill` only when `HUB_MCP_X_RADAR_ENABLED` is
exact `1`, preserving `hub-mcp`'s default 39-tool contract (`test_tool_inventory.py`) and
15-tool lean profile budget (`test_lean_profile.py`).
Every call routes through `loop_control._control` over HTTP only to
`POST /api/v1/radar/x/ingest` or `GET /api/v1/radar/x` on `loop-engine`.
"""

from __future__ import annotations

import os
from typing import Any

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_X_RADAR_ENABLED"
TOOLS = ("x_distill",)


def enabled() -> bool:
    """Whether `HUB_MCP_X_RADAR_ENABLED` is exactly `1`."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def x_distill(
    url: str | None = None,
    urls: list[str] | None = None,
    bookmarks: list[dict[str, Any]] | None = None,
    offline: bool = True,
) -> dict:
    """Distill X posts/bookmarks into sanitized 3-bucket signal/overlap/noise cards.

    Calls `POST /api/v1/radar/x/ingest` when inputs are provided, or `GET /api/v1/radar/x`
    to list existing cards when called with no inputs.
    """
    has_inputs = bool(url or urls or bookmarks)

    def _check() -> str | None:
        if url is not None and not isinstance(url, str):
            return "url must be a string"
        if urls is not None and (not isinstance(urls, list) or not all(isinstance(u, str) for u in urls)):
            return "urls must be a list of strings"
        if bookmarks is not None and not isinstance(bookmarks, list):
            return "bookmarks must be a list of bookmark objects"
        if not isinstance(offline, bool):
            return "offline must be a boolean"
        return None

    def _make_path() -> tuple[str, dict[str, Any] | None]:
        if not has_inputs:
            return "/api/v1/radar/x", None
        body: dict[str, Any] = {"offline": offline}
        if url:
            body["url"] = url
        if urls:
            body["urls"] = urls
        if bookmarks:
            body["bookmarks"] = bookmarks
        return "/api/v1/radar/x/ingest", body

    answer = loop_control._control(_check, _make_path, admin=has_inputs)
    if answer.get("ok") is True and not isinstance(answer["result"].get("items"), list):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer
