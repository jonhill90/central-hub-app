"""Opt-in Trust Breadcrumbs Ledger MCP tool (`trust_ledger`, W51-S1a).

Off by default: `server.py` registers `trust_ledger` only when `HUB_MCP_TRUST_LEDGER_ENABLED`
is exactly `1`, preserving `hub-mcp`'s default 39-tool contract (`test_tool_inventory.py`).
Every call routes through `loop_control._control` over HTTP only to
`GET /api/v1/trust/ledger` on `loop-engine`.
"""

from __future__ import annotations

import os

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_TRUST_LEDGER_ENABLED"
TOOLS = ("trust_ledger",)


def enabled() -> bool:
    """Whether `HUB_MCP_TRUST_LEDGER_ENABLED` is exactly `1`."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def get_trust_ledger() -> dict:
    """GET /api/v1/trust/ledger: evaluate subsystem trust status and TTL freshness (read-only)."""
    answer = loop_control._control(
        lambda: None,
        lambda: ("/api/v1/trust/ledger", None),
        admin=False,
    )
    if answer.get("ok") is True and not isinstance(answer["result"].get("subsystems"), list):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer
