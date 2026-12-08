"""Cloudflare's API as a platform connector (spec 0078, W10-CF-CONNECTOR). Standard library only.

A `cloudflare` connector's endpoint is `https://api.cloudflare.com/client/v4`: public HTTPS on 443, which c1's
loop-engine NetworkPolicy allows (reachability.py answers `reachable`), reached through safe_fetch.safe_request like
GitHub. Its key is an API token, sent by connector_exec.py as `Authorization: Bearer <token>` to that endpoint and
nowhere else: workbench.check_endpoint_url refuses any other endpoint for the kind (not loopback, not the egress proxy)
at save, at probe and at each call. It is resolved at the call and redacted from every answer. Use a token of its own,
scoped to the zones it reads (Zone:Read, DNS:Read; DNS:Edit only for an approval-gated connector), never the one cert-manager's DNS-01 uses.

| action | call | writes |
|---|---|---|
| `verify_token` | GET /user/tokens/verify: the token's status and expiry, never its id or value | no |
| `list_zones` | GET /zones: id, name, status, paused, type and plan of each zone the token sees | no |
| `list_dns_records` | GET /zones/{zone_id}/dns_records: id, type, name, content, proxied and ttl of each record | no |
| `upsert_dns_record` | POST /zones/{zone_id}/dns_records/batch: one record made (`posts`) or replaced (`puts`, with `record_id`) | yes |

The write is never run on the call that asks for it: a `read_only` connector refuses it (403 `read_only_connector`),
an `approval_gated` one queues it (connector_approvals.py, 202 `queued`) and runs it once a person approves. The batch
route keeps every call GET or POST, the only methods safe_request sends to a public host. Every parameter comes from a
fixed alphabet: a zone or record id is 32 lower-case hex digits, a record's type is A, AAAA, CNAME or TXT, its content
is checked against its type (an address for A and AAAA, a host name for CNAME), and a list is 1 to 50 items.
"""

from __future__ import annotations

import ipaddress
import json
import re
from typing import Any, Mapping

from .connector_actions import Action, Request, bad, items_of, pick, plain, scalar

CLOUDFLARE_API = "https://api.cloudflare.com/client/v4"
ID = re.compile(r"^[0-9a-f]{32}$")
HOST = re.compile(r"^(?=.{1,253}$)(\*\.)?([A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9])?\.)*"
                  r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")
RECORD_TYPES = ("A", "AAAA", "CNAME", "TXT")
PROXIABLE = ("A", "AAAA", "CNAME")
ZONE_STATUSES = ("active", "pending", "initializing", "moved", "deleted", "deactivated")
LIMIT_DEFAULT = 20
LIMIT_MAX = 50
TXT_MAX = 2048
TTL_AUTO = 1
TTL_MIN = 60
TTL_MAX = 86_400


# --- the parameters ------------------------------------------------------------------------------------------------------


def _id(params: Mapping[str, Any], key: str) -> str:
    value = params.get(key)
    if not isinstance(value, str) or not ID.match(value):
        raise bad(f"{key} is a Cloudflare id: 32 lower-case hex digits")
    return value


def _limit(params: Mapping[str, Any]) -> int:
    value = params.get("limit", LIMIT_DEFAULT)
    if type(value) is not int or not 1 <= value <= LIMIT_MAX:
        raise bad(f"limit is a whole number from 1 to {LIMIT_MAX}")
    return value


def _host(value: Any, what: str) -> str:
    if not isinstance(value, str) or not HOST.match(value):
        raise bad(f"{what} is a DNS name: labels of letters, digits, '_' or '-', at most 253 characters")
    return value.lower()


def _record_type(params: Mapping[str, Any], *, required: bool) -> str | None:
    value = params.get("type")
    if value is None and not required:
        return None
    if value not in RECORD_TYPES:
        raise bad(f"type is one of {', '.join(RECORD_TYPES)}")
    return value


def _content(kind: str, value: Any) -> str:
    if kind in ("A", "AAAA"):
        try:
            address = ipaddress.ip_address(value if isinstance(value, str) else "")
        except ValueError:
            raise bad(f"content is an IPv{'4' if kind == 'A' else '6'} address for an {kind} record") from None
        if address.version != (4 if kind == "A" else 6):
            raise bad(f"content is an IPv{'4' if kind == 'A' else '6'} address for an {kind} record")
        return str(address)
    if kind == "CNAME":
        return _host(value, "content")
    return plain(value, "content", TXT_MAX)


def _ttl(params: Mapping[str, Any]) -> int:
    value = params.get("ttl", TTL_AUTO)
    if type(value) is not int or not (value == TTL_AUTO or TTL_MIN <= value <= TTL_MAX):
        raise bad(f"ttl is 1 (automatic) or a whole number of seconds from {TTL_MIN} to {TTL_MAX}")
    return value


# --- the requests --------------------------------------------------------------------------------------------------------


def _list_zones(params: Mapping[str, Any]) -> Request:
    query: list[tuple[str, str]] = [("per_page", str(max(5, _limit(params)))), ("order", "name")]
    if "name" in params:
        query.append(("name", _host(params["name"], "name")))
    if "status" in params:
        if params["status"] not in ZONE_STATUSES:
            raise bad(f"status is one of {', '.join(ZONE_STATUSES)}")
        query.append(("status", params["status"]))
    return Request("GET", "/zones", tuple(query))


def _list_records(params: Mapping[str, Any]) -> Request:
    query: list[tuple[str, str]] = [("per_page", str(max(5, _limit(params)))), ("order", "name")]
    kind = _record_type(params, required=False)
    if kind is not None:
        query.append(("type", kind))
    if "name" in params:
        query.append(("name", _host(params["name"], "name")))
    return Request("GET", f"/zones/{_id(params, 'zone_id')}/dns_records", tuple(query))


def _upsert(params: Mapping[str, Any]) -> Request:
    kind = _record_type(params, required=True)
    record: dict[str, Any] = {"type": kind, "name": _host(params.get("name"), "name"),
                              "content": _content(kind, params.get("content")), "ttl": _ttl(params)}  # type: ignore[arg-type]
    if "proxied" in params:
        if type(params["proxied"]) is not bool:
            raise bad("proxied is true or false")
        if params["proxied"] and kind not in PROXIABLE:
            raise bad(f"only an {', '.join(PROXIABLE)} record may be proxied")
        record["proxied"] = params["proxied"]
    if "record_id" in params:
        body = {"puts": [{"id": _id(params, "record_id"), **record}]}
    else:
        body = {"posts": [record]}
    return Request("POST", f"/zones/{_id(params, 'zone_id')}/dns_records/batch",
                   body=json.dumps(body, sort_keys=True).encode("utf-8"), content_type="application/json")


# --- the answers ---------------------------------------------------------------------------------------------------------


def _result(raw: Any) -> Any:
    """The `result` of Cloudflare's envelope; ValueError when the envelope says it failed or has none."""
    if not isinstance(raw, dict) or raw.get("success") is not True or "result" not in raw:
        raise ValueError("not a successful envelope")
    return raw["result"]


def _total(raw: Mapping[str, Any], shown: int) -> int:
    info = raw.get("result_info") if isinstance(raw.get("result_info"), dict) else {}
    total = info.get("total_count")
    return total if type(total) is int and total >= shown else shown


def _listed(raw: Any, params: Mapping[str, Any], each) -> tuple[Any, bool]:
    items = [each(i) for i in items_of(_result(raw)) if isinstance(i, dict)][: _limit(params)]
    total = _total(raw, len(items))
    return {"items": items, "count": len(items), "total": total, "truncated": total > len(items)}, total > len(items)


def _zone(item: Mapping[str, Any]) -> dict:
    plan = item.get("plan") if isinstance(item.get("plan"), dict) else {}
    return {**pick(item, ("id", "name", "status", "paused", "type")), "plan": scalar(plan.get("name"), 64)}


def _record(item: Mapping[str, Any]) -> dict:
    return pick(item, ("id", "type", "name", "content", "proxied", "ttl", "modified_on"), 300)


def _verified(raw: Any, _: Mapping[str, Any]) -> tuple[Any, bool]:
    result = _result(raw)
    if not isinstance(result, dict):
        raise ValueError("not an object")
    return pick(result, ("status", "not_before", "expires_on")), False  # never the token's id


def _upserted(raw: Any, _: Mapping[str, Any]) -> tuple[Any, bool]:
    result = _result(raw)
    if not isinstance(result, dict):
        raise ValueError("not an object")
    for op in ("posts", "puts"):
        rows = result.get(op)
        if isinstance(rows, list) and rows and isinstance(rows[0], dict):
            return {"op": "created" if op == "posts" else "replaced", "record": _record(rows[0])}, False
    raise ValueError("no record in the answer")


CLOUDFLARE_ACTIONS: dict[str, Action] = {
    "verify_token": Action("Whether the connector's API token is valid, and when it expires", (), False,
                           lambda p: Request("GET", "/user/tokens/verify"), _verified),
    "list_zones": Action("The zones the token can see: name, status and plan", ("name", "status", "limit"), False,
                         _list_zones, lambda raw, p: _listed(raw, p, _zone)),
    "list_dns_records": Action("A zone's DNS records: type, name, content, proxied and ttl",
                               ("zone_id", "type", "name", "limit"), False,
                               _list_records, lambda raw, p: _listed(raw, p, _record)),
    "upsert_dns_record": Action("Make or replace one DNS record (a write: queued for a person's approval)",
                                ("zone_id", "record_id", "type", "name", "content", "ttl", "proxied"), True,
                                _upsert, _upserted, ids=("zone_id", "record_id")),
}

__all__ = ["CLOUDFLARE_ACTIONS", "CLOUDFLARE_API", "RECORD_TYPES"]
