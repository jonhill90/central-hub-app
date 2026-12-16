"""The Paperclip adapter (spec 0059, PAPER-ADAPTER), off unless LOOP_ENGINE_PAPERCLIP_ENABLED=1. Standard library only.

Paperclip runs on the VPS (central-hub's hosts/vps-apps, D-0046), on loopback until its tailnet listener is published,
and c1 reaches the VPS only through the vps-egress proxy. So this adapter is a catalog of a `paperclip` connector's
actions, run by connector_exec.py like any connector's (its key as `Authorization: Bearer`, its endpoint checked, its
answer cut and redacted), behind two switches that are both off by default:

- `LOOP_ENGINE_PAPERCLIP_ENABLED=1` (exactly "1"): without it every Paperclip action answers 503 `paperclip_disabled`
  and makes no call, and GET /workbench/paperclip/status says `enabled: false`.
- The egress proxy (egress_proxy.py): a Paperclip endpoint on a public HTTPS name would go out as any connector does,
  but the VPS's tailnet name is reached only through LOOP_ENGINE_VPS_EGRESS_PROXY with the host on
  LOOP_ENGINE_VPS_EGRESS_HOSTS; otherwise 409 `egress_not_allowed`, never a direct try at a tailnet address.

The actions (Paperclip's REST API under `/api`; a company's work items are its issues):

- `paperclip_health` (GET /api/health, no key needed);
- `paperclip_list_agents` (`company`, `limit`; GET /api/companies/{company}/agents);
- `paperclip_list_routines` (`company`, `limit`; GET /api/companies/{company}/routines);
- `paperclip_list_tasks` (`company`, `status`?, `limit`; GET /api/companies/{company}/issues);
- `paperclip_get_task` (`task_id`; GET /api/issues/{task_id});
- `paperclip_create_task` (`company`, `title`, `description`?; POST /api/companies/{company}/issues), a write;
- `paperclip_update_status` (`task_id`, `status`; PATCH /api/issues/{task_id}), a write.

A write is never run on the call: on an approval-gated connector it is queued in loop.connector_approvals
(connector_approvals.py) and run once a person approves it; on a read-only one it is refused. Every answer is cut to an
issue's id, identifier, title, status, priority, assignee and times.
"""

from __future__ import annotations

import json
import os
import re
from typing import Any, Mapping

from .connector_actions import LIST_MAX, Action, Request, bad, items_of, limit, listed, name, pick, plain, seg

ENABLED_ENV = "LOOP_ENGINE_PAPERCLIP_ENABLED"
COMPANY_ENV = "LOOP_ENGINE_PAPERCLIP_COMPANY_ID"  # GET /workbench/paperclip/tasks's company when the query names none
ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
STATUSES = ("backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled")
TITLE_MAX = 200
DESCRIPTION_MAX = 4000
TASK_FIELDS = ("id", "identifier", "title", "status", "priority", "assigneeAgentId", "createdAt", "updatedAt")
AGENT_FIELDS = ("id", "name", "role", "adapterType", "status", "updatedAt")
ROUTINE_FIELDS = ("id", "title", "status", "assigneeAgentId", "cronExpression", "updatedAt")
DISABLED = ("the Paperclip adapter is off: loop-engine runs Paperclip actions only with LOOP_ENGINE_PAPERCLIP_ENABLED=1")


def enabled(environ: Mapping[str, str] | None = None) -> bool:
    env = os.environ if environ is None else environ
    return str(env.get(ENABLED_ENV, "") or "").strip() == "1"


def _company(params: Mapping[str, Any]) -> str:
    return seg(name(params, "company", ID, "company is a Paperclip company id: 1 to 64 letters, digits, '_' or '-'"))


def _task(params: Mapping[str, Any]) -> str:
    return seg(name(params, "task_id", ID, "task_id is a Paperclip issue id: 1 to 64 letters, digits, '_' or '-'"))


def _status(params: Mapping[str, Any]) -> str:
    value = params.get("status")
    if value not in STATUSES:
        raise bad(f"status is one of {', '.join(STATUSES)}")
    return value


def _json(body: dict) -> bytes:
    return json.dumps(body, ensure_ascii=False, sort_keys=True).encode("utf-8")


def _list_agents(params: Mapping[str, Any]) -> Request:
    return Request("GET", f"/api/companies/{_company(params)}/agents", (("limit", str(limit(params))),))


def _list_routines(params: Mapping[str, Any]) -> Request:
    return Request("GET", f"/api/companies/{_company(params)}/routines", (("limit", str(limit(params))),))


def _list(params: Mapping[str, Any]) -> Request:
    query: list[tuple[str, str]] = [("limit", str(limit(params)))]
    if "status" in params:
        query.append(("status", _status(params)))
    return Request("GET", f"/api/companies/{_company(params)}/issues", tuple(query))


def _create(params: Mapping[str, Any]) -> Request:
    body = {"title": plain(params.get("title"), "title", TITLE_MAX)}
    if "description" in params:
        body["description"] = plain(params["description"], "description", DESCRIPTION_MAX, multiline=True)
    return Request("POST", f"/api/companies/{_company(params)}/issues", body=_json(body), content_type="application/json")


def _update(params: Mapping[str, Any]) -> Request:
    return Request("PATCH", f"/api/issues/{_task(params)}", body=_json({"status": _status(params)}),
                   content_type="application/json")


def _one(raw: Any, _: Mapping[str, Any]) -> tuple[Any, bool]:
    item = raw.get("issue") if isinstance(raw, dict) and isinstance(raw.get("issue"), dict) else raw
    if not isinstance(item, dict):
        raise ValueError("not an object")
    return pick(item, TASK_FIELDS, 300), False


def _many_agents(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    items = [pick(i, AGENT_FIELDS, 200) for i in items_of(raw, "agents", "data", "items") if isinstance(i, dict)][:LIST_MAX]
    return listed(items, params.get("limit", 10))


def _many_routines(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    items = [pick(i, ROUTINE_FIELDS, 240) for i in items_of(raw, "routines", "data", "items") if isinstance(i, dict)][:LIST_MAX]
    return listed(items, params.get("limit", 10))


def _many(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    items = [pick(i, TASK_FIELDS, 300) for i in items_of(raw, "issues", "data", "items") if isinstance(i, dict)][:LIST_MAX]
    return listed(items, params.get("limit", 10))


ACTIONS: dict[str, Action] = {
    "paperclip_health": Action("Paperclip's health (no key needed)", (), False,
                               lambda p: Request("GET", "/api/health"),
                               lambda raw, p: (pick(raw, ("status", "version", "deploymentMode"), 100), False)
                               if isinstance(raw, dict) else _one(raw, p), key="optional"),
    "paperclip_list_agents": Action("A company's Paperclip agents, cut to safe status fields",
                                    ("company", "limit"), False, _list_agents, _many_agents),
    "paperclip_list_routines": Action("A company's Paperclip scheduled routines / bounded loops",
                                      ("company", "limit"), False, _list_routines, _many_routines),
    "paperclip_list_tasks": Action("A company's Paperclip issues, newest first, optionally by status",
                                   ("company", "status", "limit"), False, _list, _many),
    "paperclip_get_task": Action("One Paperclip issue", ("task_id",), False,
                                 lambda p: Request("GET", f"/api/issues/{_task(p)}"), _one),
    "paperclip_create_task": Action("Create a Paperclip issue (a write: queued for a person's approval)",
                                    ("company", "title", "description"), True, _create, _one),
    "paperclip_update_status": Action("Move a Paperclip issue to a status (a write: queued for a person's approval)",
                                      ("task_id", "status"), True, _update, _one),
}


def catalog() -> list[dict]:
    return [{"action": n, "summary": a.summary, "params": list(a.params), "writes": a.writes} for n, a in ACTIONS.items()]


__all__ = ["ACTIONS", "AGENT_FIELDS", "COMPANY_ENV", "DISABLED", "ENABLED_ENV", "ROUTINE_FIELDS", "STATUSES", "TASK_FIELDS", "catalog", "enabled"]
