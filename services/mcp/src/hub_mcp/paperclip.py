"""Paperclip's read tools, `paperclip_status` and `paperclip_tasks` (spec 0059), behind their own switch.

Off by default: the server registers the two tools only when HUB_MCP_PAPERCLIP_ENABLED is exactly `1`, so a default
hub-mcp keeps its 35 tools (spec 0078) and nothing about Paperclip is listed. Each tool is one GET to `loop-engine serve` through
loop_control.py's `_control`, so its setting (HUB_MCP_LOOP_API_URL, HUB_MCP_LOOP_API_TOKEN_FILE), caller check, no
proxy, no redirect, 10-second timeout and redaction are the same as loop_graphs'. Both only read: any signed-in caller
hub-mcp admits may call them (HUB_MCP_ADMIN_GROUPS does not apply); an unknown caller of an HTTP app is refused
(forbidden_sign_in_required). hub-mcp never reaches Paperclip itself: loop-engine's adapter does, behind
loop-engine's own switch (LOOP_ENGINE_PAPERCLIP_ENABLED), and its refusal `paperclip_disabled` is passed on as `code`.
"""

from __future__ import annotations

import os
import re
import urllib.parse

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_PAPERCLIP_ENABLED"
CONNECTOR_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
COMPANY = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
STATUS = re.compile(r"[a-z][a-z_]{0,31}")
LIMIT_MAX = 20
TOOLS = ("paperclip_status", "paperclip_tasks")


def enabled() -> bool:
    """Whether HUB_MCP_PAPERCLIP_ENABLED is exactly `1`."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def status() -> dict:
    """GET /workbench/paperclip/status: whether loop-engine's Paperclip adapter is on, its proxy and c1 egress, its
    action catalog and the Paperclip connectors saved."""
    answer = loop_control._control(lambda: None, lambda: ("/workbench/paperclip/status", None), admin=False)
    if answer.get("ok") is True and not isinstance(answer["result"].get("enabled"), bool):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer


def _check_tasks(connector_id: object, task_status: object, limit: object, company: object = None) -> None:
    if not isinstance(connector_id, str) or not CONNECTOR_ID.fullmatch(connector_id):
        raise ValueError("connector_id is 1 to 64 lower-case letters, digits, '_' or '-', starting with a letter or digit")
    if task_status is not None and (not isinstance(task_status, str) or not STATUS.fullmatch(task_status)):
        raise ValueError("status is 1 to 32 lower-case letters or '_'")
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LIMIT_MAX:
        raise ValueError(f"limit is a whole number from 1 to {LIMIT_MAX}")
    if company is not None and (not isinstance(company, str) or not COMPANY.fullmatch(company)):
        raise ValueError("company is a Paperclip company id: 1 to 64 letters, digits, '_' or '-', starting with a letter or digit")


def tasks(connector_id: str, task_status: str | None = None, limit: int = 10, company: str | None = None) -> dict:
    """GET /workbench/paperclip/tasks: one Paperclip connector's tasks, read through loop-engine's adapter; `company`,
    when given, names the Paperclip company (else loop-engine's LOOP_ENGINE_PAPERCLIP_COMPANY_ID)."""

    def path() -> tuple[str, None]:
        query = {"connector_id": connector_id, "limit": str(limit)}
        if task_status is not None:
            query["status"] = task_status
        if company is not None:
            query["company"] = company
        return "/workbench/paperclip/tasks?" + urllib.parse.urlencode(query), None

    return loop_control._control(lambda: _check_tasks(connector_id, task_status, limit, company), path, admin=False)
