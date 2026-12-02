"""c1_read dispatch: jumpbox SSH (default), in-cluster ServiceAccount, or disabled.

HUB_MCP_C1_MODE:
  jumpbox   (default) -> remote.c1_read via the c1-read.sh wrapper, unchanged.
  incluster           -> stdlib HTTPS GET against the in-cluster API server with the
                         mounted ServiceAccount token. Tool verb `get` only, allowlisted
                         non-secret kinds only, summaries only (no spec/data/annotations).
  disabled            -> structured "disabled" result; never raises.

In-cluster RBAC: like `kubectl get`, a `get` with a name is a K8s `get` on one object
and a `get` without a name is a K8s `list` on the collection. The ServiceAccount's
ClusterRole therefore needs exactly verbs ["get", "list"] on INCLUSTER_RESOURCES
(see clusterrole_rules()) and nothing else: no watch, no write verbs, and never
secrets, configmaps, serviceaccounts, tokenreviews or *subjectaccessreviews.
"""

from __future__ import annotations

import json
import os
import re
import ssl
import urllib.error
import urllib.request

from hub_mcp import remote

C1_MODES = frozenset({"jumpbox", "incluster", "disabled"})
SA_DIR = "/var/run/secrets/kubernetes.io/serviceaccount"
TIMEOUT_SECONDS = 30
ITEMS_MAX = 200

# Tool-level verb accepted from callers.
INCLUSTER_VERBS = frozenset({"get"})
# K8s RBAC verbs the ServiceAccount needs: named get -> "get", unnamed get -> "list".
REQUIRED_CLUSTERROLE_VERBS = ("get", "list")

# kind -> (api prefix, plural, namespaced). Anything not listed is refused.
INCLUSTER_RESOURCES: dict[str, tuple[str, str, bool]] = {
    "pods": ("/api/v1", "pods", True),
    "services": ("/api/v1", "services", True),
    "endpoints": ("/api/v1", "endpoints", True),
    "events": ("/api/v1", "events", True),
    "persistentvolumeclaims": ("/api/v1", "persistentvolumeclaims", True),
    "namespaces": ("/api/v1", "namespaces", False),
    "nodes": ("/api/v1", "nodes", False),
    "persistentvolumes": ("/api/v1", "persistentvolumes", False),
    "deployments": ("/apis/apps/v1", "deployments", True),
    "statefulsets": ("/apis/apps/v1", "statefulsets", True),
    "daemonsets": ("/apis/apps/v1", "daemonsets", True),
    "replicasets": ("/apis/apps/v1", "replicasets", True),
    "jobs": ("/apis/batch/v1", "jobs", True),
    "cronjobs": ("/apis/batch/v1", "cronjobs", True),
    "ingresses": ("/apis/networking.k8s.io/v1", "ingresses", True),
    "storageclasses": ("/apis/storage.k8s.io/v1", "storageclasses", False),
    "gateways": ("/apis/gateway.networking.k8s.io/v1", "gateways", True),
    "httproutes": ("/apis/gateway.networking.k8s.io/v1", "httproutes", True),
    # Status only (_summarize drops spec): an ExternalSecret's remote keys and an Application's sources stay unread.
    "externalsecrets": ("/apis/external-secrets.io/v1", "externalsecrets", True),
    "applications": ("/apis/argoproj.io/v1alpha1", "applications", True),
}
ALIASES = {
    "pod": "pods", "po": "pods",
    "service": "services", "svc": "services",
    "endpoint": "endpoints", "ep": "endpoints",
    "event": "events", "ev": "events",
    "persistentvolumeclaim": "persistentvolumeclaims", "pvc": "persistentvolumeclaims",
    "namespace": "namespaces", "ns": "namespaces",
    "node": "nodes", "no": "nodes",
    "persistentvolume": "persistentvolumes", "pv": "persistentvolumes",
    "deployment": "deployments", "deploy": "deployments",
    "statefulset": "statefulsets", "sts": "statefulsets",
    "daemonset": "daemonsets", "ds": "daemonsets",
    "replicaset": "replicasets", "rs": "replicasets",
    "job": "jobs",
    "cronjob": "cronjobs", "cj": "cronjobs",
    "ingress": "ingresses", "ing": "ingresses",
    "storageclass": "storageclasses", "sc": "storageclasses",
    "gateway": "gateways", "gtw": "gateways",
    "httproute": "httproutes",
    "externalsecret": "externalsecrets", "es": "externalsecrets",
    "application": "applications", "app": "applications",
}
# Explicit denials get a clear message (they are also absent from the allowlist).
DENIED_RESOURCES = frozenset({
    "secret", "secrets",
    "configmap", "configmaps", "cm",
    "serviceaccount", "serviceaccounts", "sa",
    "tokenreview", "tokenreviews",
    "subjectaccessreview", "subjectaccessreviews",
    "selfsubjectaccessreview", "selfsubjectaccessreviews",
    "localsubjectaccessreview", "localsubjectaccessreviews",
    "selfsubjectrulesreview", "selfsubjectrulesreviews",
    "certificatesigningrequest", "certificatesigningrequests", "csr",
})

NAMESPACE_RE = re.compile(r"^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$")
NAME_RE = re.compile(r"^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$")


def c1_mode() -> str:
    return os.environ.get("HUB_MCP_C1_MODE", "jumpbox").strip().lower() or "jumpbox"


def k8s_verb(name: str | None) -> str:
    """K8s RBAC verb a tool `get` maps to: `get` for one named object, `list` for a collection."""
    return "list" if name is None else "get"


def clusterrole_rules() -> list[dict]:
    """Minimal read-only ClusterRole rules for in-cluster mode, derived from the allowlist."""
    groups: dict[str, set[str]] = {}
    for prefix, plural, _ in INCLUSTER_RESOURCES.values():
        api_group = "" if prefix == "/api/v1" else prefix.split("/")[2]
        groups.setdefault(api_group, set()).add(plural)
    return [
        {"apiGroups": [g], "resources": sorted(r), "verbs": list(REQUIRED_CLUSTERROLE_VERBS)}
        for g, r in sorted(groups.items())
    ]


def build_incluster_path(verb: str, resource: str, namespace: str | None = None, name: str | None = None) -> str:
    """Validate a read and return the API path, or raise ValueError.

    Without a name the path is a collection (K8s `list`); with a name it is one object (K8s `get`).
    """
    if verb not in INCLUSTER_VERBS:
        raise ValueError(f"in-cluster verb must be one of {sorted(INCLUSTER_VERBS)}")
    if not isinstance(resource, str):
        raise ValueError("resource must be a string")
    head = re.split(r"[/.]", resource.lower(), maxsplit=1)[0]
    if head in DENIED_RESOURCES:
        raise ValueError(f"reading {head} is not allowed")
    kind = ALIASES.get(resource, resource)
    if kind not in INCLUSTER_RESOURCES:
        raise ValueError(f"resource must be one of {sorted(INCLUSTER_RESOURCES)}")
    prefix, plural, namespaced = INCLUSTER_RESOURCES[kind]
    if namespace is not None and namespace != "all" and not NAMESPACE_RE.fullmatch(namespace):
        raise ValueError("namespace must be a DNS-1123 label")
    if name is not None and (len(name) > 253 or not NAME_RE.fullmatch(name)):
        raise ValueError("name must be a DNS-1123 subdomain")

    path = prefix
    if namespaced and namespace not in (None, "all"):
        path += f"/namespaces/{namespace}"
    elif namespaced and name is not None:
        raise ValueError("a namespace is required when reading a single namespaced object")
    path += f"/{plural}"
    if name is not None:
        path += f"/{name}"
    return path


def _summarize(obj: dict) -> dict:
    meta = obj.get("metadata") or {}
    out = {"name": meta.get("name", ""), "created": meta.get("creationTimestamp", "")}
    if meta.get("namespace"):
        out["namespace"] = meta["namespace"]
    status = obj.get("status") or {}
    if isinstance(status, dict):
        for key in ("phase", "replicas", "readyReplicas", "availableReplicas", "nodeName", "podIP"):
            if key in status:
                out[key] = status[key]
        for key in ("health", "sync"):  # Argo CD Application
            sub = status.get(key)
            if isinstance(sub, dict) and isinstance(sub.get("status"), str):
                out[key] = sub["status"]
        conditions = status.get("conditions")
        if isinstance(conditions, list):
            out["conditions"] = {c.get("type", ""): c.get("status", "") for c in conditions if isinstance(c, dict)}
    spec = obj.get("spec") or {}
    if isinstance(spec, dict) and "nodeName" in spec:
        out["nodeName"] = spec["nodeName"]
    if obj.get("kind") == "Event":
        out.update({k: obj.get(k, "") for k in ("type", "reason", "message", "count")})
    return out


def _api_get(path: str) -> dict:
    host = os.environ.get("KUBERNETES_SERVICE_HOST")
    port = os.environ.get("KUBERNETES_SERVICE_PORT", "443")
    token_path = os.path.join(SA_DIR, "token")
    if not host or not os.path.isfile(token_path):
        return {"exit_code": None, "stdout": "", "stderr": "in-cluster ServiceAccount not available"}
    with open(token_path, encoding="utf-8") as fh:
        token = fh.read().strip()
    ctx = ssl.create_default_context(cafile=os.path.join(SA_DIR, "ca.crt"))
    host = f"[{host}]" if ":" in host else host
    req = urllib.request.Request(
        f"https://{host}:{port}{path}",
        headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS, context=ctx) as resp:
            return {"exit_code": 0, "data": json.loads(resp.read())}
    except urllib.error.HTTPError as exc:
        return {"exit_code": exc.code, "stdout": "", "stderr": f"API server returned HTTP {exc.code}"}
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
        return {"exit_code": None, "stdout": "", "stderr": f"API request failed: {type(exc).__name__}"}


def incluster_read(verb: str, resource: str, namespace: str | None = None, name: str | None = None) -> dict:
    path = build_incluster_path(verb, resource, namespace, name)
    rbac_verb = k8s_verb(name)
    result = _api_get(path)
    if result.get("exit_code") != 0:
        result["command"] = ["GET", path]
        result["k8s_verb"] = rbac_verb
        return result
    data = result["data"]
    if name is not None:
        items = [_summarize(data)]
    else:
        items = [_summarize(i) for i in (data.get("items") or [])[:ITEMS_MAX]]
    return {"exit_code": 0, "mode": "incluster", "command": ["GET", path], "k8s_verb": rbac_verb, "items": items}


def c1_read(verb: str, resource: str, namespace: str | None = None, name: str | None = None) -> dict:
    mode = c1_mode()
    if mode == "disabled":
        return {
            "exit_code": None, "mode": "disabled", "disabled": True,
            "message": "c1_read is disabled in this deployment (HUB_MCP_C1_MODE=disabled)",
        }
    if mode == "incluster":
        return incluster_read(verb, resource, namespace, name)
    if mode == "jumpbox":
        return remote.c1_read(verb, resource, namespace, name)
    return {
        "exit_code": None, "mode": mode, "disabled": True,
        "message": f"unknown HUB_MCP_C1_MODE; expected one of {sorted(C1_MODES)}",
    }
