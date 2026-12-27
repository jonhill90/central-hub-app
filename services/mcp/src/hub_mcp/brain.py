"""Opt-in Hub-Brain hybrid semantic recall and radar MCP tools (`brain_search`, `brain_radar`, W52).

Off by default: `server.py` registers `brain_search` and `brain_radar` only when
`HUB_MCP_BRAIN_ENABLED` is exactly `1`, preserving `hub-mcp`'s default 39-tool contract
(`test_tool_inventory.py`). Every call routes through `loop_control._control` over HTTP only to
`GET /api/v1/brain/search` and `GET /api/v1/brain/radar` on `loop-engine`.
"""

from __future__ import annotations

import os
import urllib.parse

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_BRAIN_ENABLED"
TOOLS = ("brain_search", "brain_radar")


def enabled() -> bool:
    """Whether `HUB_MCP_BRAIN_ENABLED` is exactly `1`."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def brain_search(
    q: str,
    limit: int = 10,
    doc_type: str | None = None,
    source_repo: str | None = None,
) -> dict:
    """GET /api/v1/brain/search: hybrid BM25 + optional dense RRF recall (read-only)."""
    query_str = (q or "").strip()

    def _check() -> str | None:
        if not query_str:
            return "query q is required"
        if not isinstance(limit, int) or not 1 <= limit <= 50:
            return "limit must be an integer between 1 and 50"
        return None

    def _make_path() -> tuple[str, None]:
        params: dict[str, str] = {"q": query_str, "limit": str(limit)}
        if doc_type and doc_type.strip():
            params["doc_type"] = doc_type.strip()
        if source_repo and source_repo.strip():
            params["source_repo"] = source_repo.strip()
        return f"/api/v1/brain/search?{urllib.parse.urlencode(params)}", None

    answer = loop_control._control(_check, _make_path, admin=False)
    if answer.get("ok") is True and not isinstance(answer["result"].get("results"), list):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer


def brain_radar() -> dict:
    """GET /api/v1/brain/radar: expired dates, stale SHAs, proposed ADRs, and contradictions (read-only)."""
    answer = loop_control._control(
        lambda: None,
        lambda: ("/api/v1/brain/radar", None),
        admin=False,
    )
    if answer.get("ok") is True and not isinstance(answer["result"].get("summary"), dict):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer
