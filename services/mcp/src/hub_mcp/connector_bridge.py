"""W23-S2: read-only connector assimilation tools `connector_list`, `connector_catalog` and `connector_read`.

Off by default: the server registers them only when HUB_MCP_CONNECTORS_ENABLED is exactly `1`, so a default hub-mcp keeps
its 39 tools. Each tool is one request to `loop-engine serve` through loop_control.py's `_control` (same URL, token,
caller check, no proxy, no redirect, timeout and redaction as paperclip.py), against loop-engine's dedicated
`/workbench/connector-reads/*` routes, which only ever answer reads. Strictly read-only and fail-closed:

- a write action (`writes: true` in loop-engine's catalog) is refused here before any request to a connector, and again
  by loop-engine (403 write_action_refused); nothing here can reach the approval queue;
- no endpoint URL, secret reference, note or raw key is ever listed: only a masked key hint and a status;
- every answer is scrubbed again here: a key named like a secret is replaced and a string shaped like a token is cut.
"""

from __future__ import annotations

import os
import re
import urllib.parse

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_CONNECTORS_ENABLED"
TOOLS = ("connector_list", "connector_catalog", "connector_read", "pack_list", "pack_inspect", "pack_action")
CONNECTOR_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
ACTION = re.compile(r"[a-z][a-z0-9_]{0,63}")
PARAM_KEY = re.compile(r"[a-z][a-z0-9_]{0,31}")
PARAMS_MAX = 16
PARAM_TEXT_MAX = 2048
REFUSED_WRITE = "write_action_refused"
SECRET_KEY = re.compile(r"(secret|token|password|passwd|authorization|api[_-]?key|private[_-]?key|credential)", re.I)
TOKEN_SHAPED = re.compile(
    r"(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}"
    r"|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}|Bearer\s+[A-Za-z0-9._~+/=-]{16,}"
    r"|-----BEGIN [A-Z ]*PRIVATE KEY-----)")
ALLOWED_KEY_FIELDS = frozenset({"key_hint", "secret_status"})  # a masked hint and a status are the only key facts shown


def enabled() -> bool:
    """Whether HUB_MCP_CONNECTORS_ENABLED is exactly `1`."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def scrub(value: object) -> object:
    """value with secret-named keys and token-shaped strings replaced by [redacted], however deep."""
    if isinstance(value, str):
        return TOKEN_SHAPED.sub("[redacted]", value)
    if isinstance(value, dict):
        return {str(k): ("[redacted]" if SECRET_KEY.search(str(k)) and k not in ALLOWED_KEY_FIELDS
                         and not isinstance(v, (bool, type(None))) else scrub(v)) for k, v in value.items()}
    if isinstance(value, list):
        return [scrub(v) for v in value]
    return value


def _scrubbed(answer: dict) -> dict:
    if isinstance(answer.get("result"), (dict, list)):
        answer = {**answer, "result": scrub(answer["result"])}
    if isinstance(answer.get("detail"), str):
        answer = {**answer, "detail": scrub(answer["detail"])}
    return answer


def list_connectors() -> dict:
    """GET /workbench/connector-reads/connectors: each connector's id, name, kind, access mode, enabled flag, status,
    masked key hint, secret_status, c1 egress and its read actions. No endpoint, secret reference or note."""
    return _scrubbed(loop_control._control(lambda: None, lambda: ("/workbench/connector-reads/connectors", None), admin=False))


def catalog() -> dict:
    """GET /workbench/connector-reads/catalog: the read actions of every connector kind (action, summary, params)."""
    return _scrubbed(loop_control._control(lambda: None, lambda: ("/workbench/connector-reads/catalog", None), admin=False))


def _check_read(connector_id: object, action: object, params: object, writes: object) -> None:
    if not isinstance(connector_id, str) or not CONNECTOR_ID.fullmatch(connector_id):
        raise ValueError("connector_id is 1 to 64 lower-case letters, digits, '_' or '-', starting with a letter or digit")
    if not isinstance(action, str) or not ACTION.fullmatch(action):
        raise ValueError("action is 1 to 64 lower-case letters, digits or '_', starting with a letter")
    if params is None:
        return
    if not isinstance(params, dict) or len(params) > PARAMS_MAX:
        raise ValueError(f"params is an object of at most {PARAMS_MAX} entries")
    for key, value in params.items():
        if not isinstance(key, str) or not PARAM_KEY.fullmatch(key):
            raise ValueError("a param's name is lower-case snake_case, 1 to 32 characters")
        if isinstance(value, bool) or isinstance(value, int):
            continue
        if not isinstance(value, str) or len(value) > PARAM_TEXT_MAX or "\x00" in value:
            raise ValueError(f"a param's value is a whole number, a boolean or a string of at most {PARAM_TEXT_MAX} characters")


def read(connector_id: str, action: str, params: dict | None = None, writes: bool = False) -> dict:
    """POST /workbench/connector-reads/<id>/read: one read action of one connector. `writes=True` is refused at once
    (write_action_refused) and so is any action loop-engine's catalog marks as a write; nothing is ever queued."""
    refused = {"available": True, "ok": False, "status": 403, "reason": "loop_api_forbidden", "code": REFUSED_WRITE}

    def check() -> None:
        _check_read(connector_id, action, params, writes)

    if writes is not False:  # anything but the literal false: fail closed, before any request
        return refused
    answer = loop_control._control(check, lambda: ("/workbench/connector-reads/catalog", None), admin=False)
    if answer.get("ok") is not True:
        return _scrubbed(answer)  # not configured, caller refused or loop-engine unreachable: passed on honestly
    reads = {a.get("action") for actions in answer["result"].get("catalog", {}).values() if isinstance(actions, list)
             for a in actions if isinstance(a, dict) and a.get("writes") is False}
    if action not in reads:
        return refused  # unknown here, or a write: never sent
    path = "/workbench/connector-reads/" + urllib.parse.quote(connector_id, safe="") + "/read"
    return _scrubbed(loop_control._control(check, lambda: (path, {"action": action, "params": dict(params or {})}),
                                          admin=False))


PACK_ID = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")


def list_packs() -> dict:
    """GET /api/v1/packs: validated Dual-Unlock Integration Packs registered in loop-engine."""
    return _scrubbed(loop_control._control(lambda: None, lambda: ("/api/v1/packs", None), admin=False))


def inspect_pack(pack_id: str) -> dict:
    """GET /api/v1/packs/<pack_id>: one validated Dual-Unlock Integration Pack manifest."""
    def check() -> None:
        if not isinstance(pack_id, str) or not PACK_ID.fullmatch(pack_id):
            raise ValueError("pack_id must be a lowercase slug matching ^[a-z0-9][a-z0-9-]{1,62}$")

    return _scrubbed(
        loop_control._control(
            check,
            lambda: ("/api/v1/packs/" + urllib.parse.quote(pack_id, safe=""), None),
            admin=False,
        )
    )


def run_pack_action(pack_id: str, action: str, params: dict | None = None) -> dict:
    """POST /api/v1/packs/<pack_id>/actions/<action>: execute one allowlisted pack action."""
    def check() -> None:
        if not isinstance(pack_id, str) or not PACK_ID.fullmatch(pack_id):
            raise ValueError("pack_id must be a lowercase slug matching ^[a-z0-9][a-z0-9-]{1,62}$")
        if not isinstance(action, str) or not ACTION.fullmatch(action):
            raise ValueError("action must be lowercase snake_case, 1 to 64 characters")
        if params is not None and not isinstance(params, dict):
            raise ValueError("params must be an object")

    path = f"/api/v1/packs/{urllib.parse.quote(pack_id, safe='')}/actions/{urllib.parse.quote(action, safe='')}"
    return _scrubbed(
        loop_control._control(
            check,
            lambda: (path, {"params": dict(params or {})}),
            admin=False,
        )
    )
