"""Read and inspect actions for the lab systems' connectors (spec 0059, CONN-READ-*). Standard library only.

Before spec 0059 a Proxmox, Grafana, OPNsense, Keycloak, OpenBao or Kubernetes connector was a keyless probe and
nothing more. Each now has typed, read-only actions, run by connector_exec.py with the connector's own key, under its
endpoint, through the same checks (a checked endpoint, segments from fixed alphabets each percent-encoded, no redirect,
an answer read up to 1 MiB, the key redacted from everything):

| kind | actions | key, as connector_exec sends it |
|---|---|---|
| `proxmox` | `list_nodes` (GET /api2/json/nodes), `list_vms` (GET /api2/json/cluster/resources?type=vm), `node_status` (GET /api2/json/nodes/{node}/status) | `Authorization: PVEAPIToken=<user@realm!id=secret>` |
| `grafana` | `health` (GET /api/health, keyless), `list_dashboards` (GET /api/search), `list_alerts` (GET /api/v1/provisioning/alert-rules) | `Authorization: Bearer <token>` |
| `opnsense` | `firmware_status` (GET /api/core/firmware/status), `interface_stats` (GET /api/diagnostics/interface/getInterfaceStatistics), `gateway_status` (GET /api/routes/gateway/status) | HTTP Basic, the key holding `<key>:<secret>` |
| `keycloak` | `realm_info` (GET /realms/{realm}, keyless), `list_clients` (GET /admin/realms/{realm}/clients), `list_groups` (GET /admin/realms/{realm}/groups) | `Authorization: Bearer <token>` |
| `openbao` | `sys_health` (GET /v1/sys/health, keyless), `list_mounts` (GET /v1/sys/mounts), `list_kv_keys` (GET /v1/{mount}/metadata/{prefix}?list=true) | `X-Vault-Token: <token>` |
| `kubernetes` | `list_namespaces` (GET /api/v1/namespaces), `list_pods` (GET /api/v1/namespaces/{ns}/pods), `list_deployments` (GET /apis/apps/v1/namespaces/{ns}/deployments) | `Authorization: Bearer <token>`, the cluster's CA trusted |

Every answer is cut to named fields: a Keycloak client never carries its `secret`, a pod or deployment never its spec,
environment or annotations, and OpenBao's `list_kv_keys` asks the KV v2 *metadata* path with `list=true` and answers the
key NAMES only (`data.keys`): no action here reads a secret's value, and `sys`, `auth`, `identity` and `cubbyhole` are
refused as a mount. A list is at most `limit` items (1 to 20, default 10) of at most LIST_MAX the upstream gave.
"""

from __future__ import annotations

import re
from typing import Any, Mapping

from .connector_actions import (
    LIST_MAX,
    Action,
    Request,
    bad,
    check_path,
    cut,
    items_of,
    limit,
    listed,
    name,
    pick,
    plain,
    quoted,
    scalar,
    seg,
)

NODE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$")
REALM = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
NAMESPACE = re.compile(r"^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$")  # a DNS-1123 label
MOUNT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
SYSTEM_MOUNTS = ("sys", "auth", "identity", "cubbyhole")
FIELDS_MAX = 16
FIELD = re.compile(r"^[A-Za-z0-9 _./()\[\]-]{1,48}$")


def _object(keys: tuple[str, ...], high: int = 200):
    """An answer that is one object, cut to `keys`."""
    def shape(raw: Any, _: Mapping[str, Any]) -> tuple[Any, bool]:
        if not isinstance(raw, dict):
            raise ValueError("not an object")
        return pick(raw, keys, high), False
    return shape


def _rows(raw: Any, keys: tuple[str, ...], fields: tuple[str, ...], params: Mapping[str, Any]) -> tuple[dict, bool]:
    items = [pick(i, fields) for i in items_of(raw, *keys) if isinstance(i, dict)][:LIST_MAX]
    return listed(items, params.get("limit", 10))


# --- Proxmox VE -----------------------------------------------------------------------------------------------------------

NODE_FIELDS = ("node", "status", "cpu", "maxcpu", "mem", "maxmem", "disk", "maxdisk", "uptime", "level")
VM_FIELDS = ("vmid", "name", "node", "type", "status", "cpu", "maxcpu", "mem", "maxmem", "uptime", "template")


def _node_status(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    data = raw.get("data") if isinstance(raw, dict) else None
    if not isinstance(data, dict):
        raise ValueError("no data")
    memory = data.get("memory") if isinstance(data.get("memory"), dict) else {}
    out = {"node": params.get("node"), **pick(data, ("uptime", "cpu", "pveversion", "kversion")),
           "memory": pick(memory, ("used", "total", "free")),
           "loadavg": [scalar(v, 16) for v in data.get("loadavg") or []][:3] if isinstance(data.get("loadavg"), list) else None}
    return out, False


PROXMOX_ACTIONS: dict[str, Action] = {
    "list_nodes": Action("The cluster's nodes, their status, CPU, memory and uptime", (), False,
                         lambda p: Request("GET", "/api2/json/nodes"),
                         lambda raw, p: _rows(raw, ("data",), NODE_FIELDS, {"limit": LIST_MAX})),
    "list_vms": Action("The cluster's virtual machines and containers, their node and status", ("limit",), False,
                       lambda p: (limit(p), Request("GET", "/api2/json/cluster/resources", (("type", "vm"),)))[1],
                       lambda raw, p: _rows(raw, ("data",), VM_FIELDS, p)),
    "node_status": Action("One node's uptime, CPU, memory, load and versions", ("node",), False,
                          lambda p: Request("GET", f"/api2/json/nodes/{seg(name(p, 'node', NODE, 'node is a Proxmox node name'))}/status"),
                          _node_status),
}


# --- Grafana --------------------------------------------------------------------------------------------------------------


def _search(params: Mapping[str, Any]) -> Request:
    query: list[tuple[str, str]] = [("type", "dash-db"), ("limit", str(limit(params)))]
    if "query" in params:
        query.append(("query", plain(params["query"], "query", 200)))
    return Request("GET", "/api/search", tuple(query))


GRAFANA_ACTIONS: dict[str, Action] = {
    "health": Action("Grafana's health: database state and version", (), False,
                     lambda p: Request("GET", "/api/health"),
                     _object(("database", "version", "commit")), key="optional"),
    "list_dashboards": Action("Dashboards matching a query (all when none), by title", ("query", "limit"), False, _search,
                              lambda raw, p: _rows(raw, (), ("uid", "title", "type", "folderTitle", "url"), p)),
    "list_alerts": Action("The provisioned alert rules, their group and whether paused", ("limit",), False,
                          lambda p: (limit(p), Request("GET", "/api/v1/provisioning/alert-rules"))[1],
                          lambda raw, p: _rows(raw, (), ("uid", "title", "folderUID", "ruleGroup", "isPaused", "updated"), p)),
}


# --- OPNsense -------------------------------------------------------------------------------------------------------------

FIRMWARE_FIELDS = ("status", "status_msg", "product_name", "product_version", "product_latest", "product_series",
                   "last_check", "needs_reboot", "upgrade_needs_reboot", "os_version", "download_size", "updates")


def _firmware(raw: Any, _: Mapping[str, Any]) -> tuple[Any, bool]:
    if not isinstance(raw, dict):
        raise ValueError("not an object")
    product = raw.get("product") if isinstance(raw.get("product"), dict) else {}
    merged = {**{k: v for k, v in product.items() if k in FIRMWARE_FIELDS}, **{k: v for k, v in raw.items() if k in FIRMWARE_FIELDS}}
    return {k: scalar(merged.get(k), 300) for k in FIRMWARE_FIELDS}, False


def _interfaces(raw: Any, _: Mapping[str, Any]) -> tuple[Any, bool]:
    stats = raw.get("statistics") if isinstance(raw, dict) else None
    if not isinstance(stats, dict):
        raise ValueError("no statistics")
    items = []
    for label, entry in list(stats.items())[:LIST_MAX]:
        if not isinstance(entry, dict):
            continue
        fields = {k: scalar(v, 64) for k, v in entry.items()
                  if isinstance(k, str) and FIELD.match(k) and isinstance(v, (int, float, str)) and not isinstance(v, bool)}
        items.append({"interface": cut(str(label), 64), **dict(list(fields.items())[:FIELDS_MAX])})
    return listed(items, LIST_MAX)


OPNSENSE_ACTIONS: dict[str, Action] = {
    "firmware_status": Action("The firmware's version and whether an update or reboot is pending", (), False,
                              lambda p: Request("GET", "/api/core/firmware/status"), _firmware),
    "interface_stats": Action("Each interface's packet, byte and error counters", (), False,
                              lambda p: Request("GET", "/api/diagnostics/interface/getInterfaceStatistics"), _interfaces),
    "gateway_status": Action("Each gateway's status, delay and loss", (), False,
                             lambda p: Request("GET", "/api/routes/gateway/status"),
                             lambda raw, p: _rows(raw, ("items",), ("name", "address", "status", "status_translated",
                                                                    "delay", "stddev", "loss", "monitor"), {"limit": LIST_MAX})),
}


# --- Keycloak -------------------------------------------------------------------------------------------------------------


def _realm(params: Mapping[str, Any]) -> str:
    return seg(name(params, "realm", REALM, "realm is a realm name: 1 to 64 letters, digits, '.', '_' or '-'"))


def _paged(params: Mapping[str, Any]) -> tuple[tuple[str, str], ...]:
    return (("first", "0"), ("max", str(limit(params))))


KEYCLOAK_ACTIONS: dict[str, Action] = {
    "realm_info": Action("A realm's public endpoints (no key needed)", ("realm",), False,
                         lambda p: Request("GET", f"/realms/{_realm(p)}"),
                         _object(("realm", "token-service", "account-service", "tokens-not-before"), 300), key="optional"),
    # A client's secret, redirect URIs and protocol mappers are never kept: only the fields below.
    "list_clients": Action("A realm's clients: client id, whether enabled, public or bearer-only", ("realm", "limit"), False,
                           lambda p: Request("GET", f"/admin/realms/{_realm(p)}/clients", _paged(p)),
                           lambda raw, p: _rows(raw, (), ("id", "clientId", "name", "enabled", "protocol", "publicClient",
                                                          "bearerOnly", "standardFlowEnabled", "serviceAccountsEnabled"), p)),
    "list_groups": Action("A realm's top-level groups and their sub-group counts", ("realm", "limit"), False,
                          lambda p: Request("GET", f"/admin/realms/{_realm(p)}/groups",
                                            (*_paged(p), ("briefRepresentation", "true"))),
                          lambda raw, p: _rows(raw, (), ("id", "name", "path", "subGroupCount"), p)),
}


# --- OpenBao --------------------------------------------------------------------------------------------------------------


def _mount(params: Mapping[str, Any]) -> str:
    mount = name(params, "mount", MOUNT, "mount is a KV mount's name: 1 to 64 letters, digits, '.', '_' or '-'")
    if mount.lower() in SYSTEM_MOUNTS:
        raise bad("mount is a KV secrets engine's mount, never sys, auth, identity or cubbyhole")
    return mount


def _kv_list(params: Mapping[str, Any]) -> Request:
    mount = _mount(params)
    prefix = check_path(params.get("prefix", ""), "prefix", folder=True)
    # KV v2's metadata path, never its data path: a list of key names, never a value.
    return Request("GET", f"/v1/{seg(mount)}/metadata/" + (quoted(prefix) + "/" if prefix else ""), (("list", "true"),))


def _kv_keys(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    data = raw.get("data") if isinstance(raw, dict) else None
    keys = data.get("keys") if isinstance(data, dict) else None
    if not isinstance(keys, list):
        raise ValueError("no keys")
    names = [cut(k, 256) for k in keys if isinstance(k, str)]
    return {"mount": params.get("mount"), "prefix": params.get("prefix", ""), "keys": names[:LIST_MAX], "count": len(names),
            "truncated": len(names) > LIST_MAX}, len(names) > LIST_MAX


def _mounts(raw: Any, _: Mapping[str, Any]) -> tuple[Any, bool]:
    table = raw.get("data") if isinstance(raw, dict) and isinstance(raw.get("data"), dict) else raw
    if not isinstance(table, dict):
        raise ValueError("not an object")
    items = []
    for path, entry in list(table.items())[:LIST_MAX]:
        if isinstance(path, str) and path.endswith("/") and isinstance(entry, dict):
            options = entry.get("options") if isinstance(entry.get("options"), dict) else {}
            items.append({"path": cut(path, 128), "type": scalar(entry.get("type"), 32),
                          "description": scalar(entry.get("description"), 200), "version": scalar(options.get("version"), 8)})
    return listed(items, LIST_MAX)


OPENBAO_ACTIONS: dict[str, Action] = {
    "sys_health": Action("The server's health: initialized, sealed, standby and version (no key needed)", (), False,
                         lambda p: Request("GET", "/v1/sys/health", (("standbyok", "true"), ("perfstandbyok", "true"))),
                         _object(("initialized", "sealed", "standby", "version", "cluster_name")), key="optional"),
    "list_mounts": Action("The secrets engines mounted: path, type and KV version", (), False,
                          lambda p: Request("GET", "/v1/sys/mounts"), _mounts),
    "list_kv_keys": Action("The key NAMES under a KV v2 prefix (never a value)", ("mount", "prefix"), False, _kv_list, _kv_keys),
}


# --- Kubernetes -----------------------------------------------------------------------------------------------------------


def _ns(params: Mapping[str, Any]) -> str:
    return seg(name(params, "namespace", NAMESPACE, "namespace is a Kubernetes namespace: a DNS-1123 label"))


def _meta(item: Mapping[str, Any]) -> dict:
    meta = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
    return {"name": scalar(meta.get("name"), 253), "namespace": scalar(meta.get("namespace"), 63),
            "created": scalar(meta.get("creationTimestamp"), 40)}


def _k8s_items(raw: Any, params: Mapping[str, Any], each) -> tuple[Any, bool]:
    items = [each(i) for i in items_of(raw, "items") if isinstance(i, dict)][:LIST_MAX]
    return listed(items, params.get("limit", 10))


def _namespace(item: Mapping[str, Any]) -> dict:
    status = item.get("status") if isinstance(item.get("status"), dict) else {}
    return {**_meta(item), "phase": scalar(status.get("phase"), 32)}


def _pod(item: Mapping[str, Any]) -> dict:
    # Never the spec (its env, its volumes) or annotations: the name, the phase, the node and the containers' counts.
    status = item.get("status") if isinstance(item.get("status"), dict) else {}
    spec = item.get("spec") if isinstance(item.get("spec"), dict) else {}
    containers = [c for c in status.get("containerStatuses") or [] if isinstance(c, dict)]
    return {**_meta(item), "phase": scalar(status.get("phase"), 32), "node": scalar(spec.get("nodeName"), 253),
            "containers": len(containers), "ready": sum(1 for c in containers if c.get("ready") is True),
            "restarts": sum(c.get("restartCount", 0) for c in containers if type(c.get("restartCount")) is int)}


def _deployment(item: Mapping[str, Any]) -> dict:
    status = item.get("status") if isinstance(item.get("status"), dict) else {}
    spec = item.get("spec") if isinstance(item.get("spec"), dict) else {}
    return {**_meta(item), "replicas": scalar(spec.get("replicas")), "ready": scalar(status.get("readyReplicas")),
            "available": scalar(status.get("availableReplicas")), "updated": scalar(status.get("updatedReplicas"))}


KUBERNETES_ACTIONS: dict[str, Action] = {
    "list_namespaces": Action("The cluster's namespaces and their phase", ("limit",), False,
                              lambda p: Request("GET", "/api/v1/namespaces", (("limit", str(limit(p))),)),
                              lambda raw, p: _k8s_items(raw, p, _namespace)),
    "list_pods": Action("A namespace's pods: phase, node, ready containers and restarts", ("namespace", "limit"), False,
                        lambda p: Request("GET", f"/api/v1/namespaces/{_ns(p)}/pods", (("limit", str(limit(p))),)),
                        lambda raw, p: _k8s_items(raw, p, _pod)),
    "list_deployments": Action("A namespace's deployments and their replica counts", ("namespace", "limit"), False,
                               lambda p: Request("GET", f"/apis/apps/v1/namespaces/{_ns(p)}/deployments",
                                                 (("limit", str(limit(p))),)),
                               lambda raw, p: _k8s_items(raw, p, _deployment)),
}

READ_CATALOG: dict[str, dict[str, Action]] = {
    "proxmox": PROXMOX_ACTIONS, "grafana": GRAFANA_ACTIONS, "opnsense": OPNSENSE_ACTIONS,
    "keycloak": KEYCLOAK_ACTIONS, "openbao": OPENBAO_ACTIONS, "kubernetes": KUBERNETES_ACTIONS,
}

__all__ = ["READ_CATALOG", "SYSTEM_MOUNTS"]
