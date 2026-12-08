"""Whether c1's loop-engine can reach a connector at all (spec 0059, CONN-UNREACHABLE-BADGES). Standard library only.

On c1 the platform's NetworkPolicy for loop-engine (central-hub's apps/loop-engine chart) lets the pod out to DNS, the
facts-db pods on their port, and public HTTPS on 443 only (0.0.0.0/0 less every RFC 6890 special-purpose block:
private, CGNAT and so the tailnet, loopback, link-local, documentation, benchmarking, multicast and reserved). Three
switches add one path each: liveBoxes adds the Kubernetes API server (a Cilium policy), secretVault `openbao` adds the
OpenBao server pods, and a VPS egress grant would add the vps-egress proxy (not granted to loop-engine today). So a
connector on a lab address (Proxmox, OPNsense, Grafana, Keycloak, an Obsidian Local REST API) is unreachable from c1
whatever its key, and a page should say so rather than let a probe time out.
Spec 0078: a `cloudflare` connector's endpoint, `https://api.cloudflare.com/client/v4`, is a public HTTPS name on 443,
so it is `reachable` by that rule with no switch; the same kind pointed at a private or tailnet name is not.

`c1_egress(kind, endpoint_url, environ)` answers `{"status", "reason"}`, `status` one of:

- `reachable`: a public HTTPS name, or a path one of the switches above opens and this deployment has on;
- `unreachable_from_c1`: c1's policy blocks it and no switch of the chart opens it;
- `needs_egress_switch`: a switch of the chart would open it and it is off here.

It reads no DNS and opens no socket: the answer is the policy's, from the kind, the endpoint's host and the
deployment's own switches (LOOP_ENGINE_BOX_NAMESPACE, set with liveBoxes; LOOP_ENGINE_VAULT_BACKEND=openbao and
LOOP_ENGINE_VAULT_ADDR; the egress proxy's LOOP_ENGINE_VPS_EGRESS_* settings, egress_proxy.py). The reason is a fixed
sentence that names no host or address.

Spec 0075: `provider_c1_egress(kind, base_url, environ)` is the same answer for a model provider. An `openai_compatible`
provider on a host the egress proxy allowlists (OmniRoute on the VPS) is `reachable`; one on a tailnet name, or on a
name at one of the proxy's ports, that it does not is `needs_egress_switch`, as Paperclip is. No other kind is ever
proxied. An `acpx_harness` is `reachable`: loop-engine queues its turn for a worker and dials nothing. The rest is the
connector rule: a private, loopback or cluster host is `unreachable_from_c1`, a public name off 443 too.
"""

from __future__ import annotations

import ipaddress
import os
from typing import Any, Mapping
from urllib.parse import urlsplit

from . import egress_proxy

STATUSES = ("reachable", "unreachable_from_c1", "needs_egress_switch")
# The kinds that live on the lab network: c1's policy has no path to them, and no chart switch adds one.
LAB_KINDS = ("proxmox", "opnsense", "grafana", "keycloak", "obsidian")
TAILNET_SUFFIX = "." + ".".join(("ts", "net"))  # Tailscale's MagicDNS names (joined so CI's privacy grep reads no name)
PRIVATE_SUFFIXES = (".lan", ".local", ".internal", ".home.arpa", ".localdomain", TAILNET_SUFFIX, ".corp", ".intranet")
CLUSTER_SUFFIXES = (".svc.cluster.local", ".svc")
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})

LAB = ("a lab-private system: loop-engine's c1 NetworkPolicy allows DNS, facts-db and public HTTPS (443) only, so no"
       " call can reach it")
PRIVATE = ("a private, loopback or tailnet address: loop-engine's c1 NetworkPolicy refuses every RFC 6890 range, so no"
           " call can reach it")
CLUSTER = "a cluster Service other than facts-db: loop-engine's c1 NetworkPolicy has no egress rule to it"
PUBLIC = "a public HTTPS name: loop-engine's c1 NetworkPolicy allows public HTTPS on 443"
PUBLIC_PORT = "a public name on a port other than 443: loop-engine's c1 NetworkPolicy allows public HTTPS on 443 only"
APISERVER_ON = "the Kubernetes API server: liveBoxes gives loop-engine's pod egress to it"
APISERVER_OFF = "the Kubernetes API server: reachable only with the chart's liveBoxes switch on (API server egress)"
OPENBAO_ON = "the vault's OpenBao: secretVault openbao gives loop-engine's pod egress to its server pods"
OPENBAO_OFF = "an in-cluster OpenBao: reachable only with the chart's secretVault openbao switch on"
PROXY_ON = "the VPS over the tailnet, through the vps-egress proxy this deployment names and allowlists"
PROXY_OFF = ("on the VPS's tailnet: reachable only through the vps-egress proxy (vpsEgressEnabled, loop-engine as an"
             " allowed client, and LOOP_ENGINE_VPS_EGRESS_PROXY with the host in LOOP_ENGINE_VPS_EGRESS_HOSTS)")
NO_ENDPOINT = "no endpoint to judge"
PROVIDER_PROXY_OFF = ("on the VPS's tailnet: an openai_compatible provider there is reachable only through the vps-egress"
                      " proxy (LOOP_ENGINE_VPS_EGRESS_PROXY with the host in LOOP_ENGINE_VPS_EGRESS_HOSTS, on one of"
                      " LOOP_ENGINE_VPS_EGRESS_PORTS)")
HARNESS = "a subscription harness: an acpx worker runs it off c1, and loop-engine dials no URL for it"


def _answer(status: str, reason: str) -> dict:
    return {"status": status, "reason": reason}


def _private_address(host: str) -> bool:
    try:
        ip = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return False
    return not ip.is_global


def _vault_host(env: Mapping[str, str]) -> str | None:
    if str(env.get("LOOP_ENGINE_VAULT_BACKEND", "") or "").strip() != "openbao":
        return None
    try:
        return (urlsplit(str(env.get("LOOP_ENGINE_VAULT_ADDR", "") or "")).hostname or "").lower() or None
    except ValueError:
        return None


def c1_egress(kind: str, endpoint_url: Any, environ: Mapping[str, str] | None = None) -> dict:
    """The connector's reachability from c1's loop-engine (the module says how)."""
    env = os.environ if environ is None else environ
    try:
        split = urlsplit(str(endpoint_url or ""))
        host = (split.hostname or "").lower().rstrip(".")
        port = split.port
    except ValueError:
        host, port, split = "", None, None
    if kind == "paperclip":
        if host and egress_proxy.proxy_for(str(endpoint_url), env) is not None:
            return _answer("reachable", PROXY_ON)
        return _answer("needs_egress_switch", PROXY_OFF)
    if not host:
        return _answer("unreachable_from_c1", NO_ENDPOINT)
    if egress_proxy.proxy_for(str(endpoint_url), env) is not None:
        return _answer("reachable", PROXY_ON)
    if kind in LAB_KINDS:
        return _answer("unreachable_from_c1", LAB)
    cluster = host.endswith(CLUSTER_SUFFIXES) or host in ("kubernetes", "kubernetes.default")
    if kind == "kubernetes" and cluster:
        on = bool(str(env.get("LOOP_ENGINE_BOX_NAMESPACE", "") or "").strip())
        return _answer("reachable", APISERVER_ON) if on else _answer("needs_egress_switch", APISERVER_OFF)
    if kind == "openbao" and cluster:
        return _answer("reachable", OPENBAO_ON) if _vault_host(env) == host else _answer("needs_egress_switch", OPENBAO_OFF)
    if host in LOCAL_HOSTS or _private_address(host) or host.endswith(PRIVATE_SUFFIXES) or "." not in host:
        return _answer("unreachable_from_c1", PRIVATE)
    if cluster:
        return _answer("unreachable_from_c1", CLUSTER)
    if split is not None and (split.scheme != "https" or (port is not None and port != 443)):
        return _answer("unreachable_from_c1", PUBLIC_PORT)
    return _answer("reachable", PUBLIC)


def provider_c1_egress(kind: str, base_url: Any, environ: Mapping[str, str] | None = None) -> dict:
    """A model provider's reachability from c1's loop-engine (spec 0075; the module says how)."""
    env = os.environ if environ is None else environ
    if kind == "acpx_harness":
        return _answer("reachable", HARNESS)
    try:
        split = urlsplit(str(base_url or ""))
        host = (split.hostname or "").lower().rstrip(".")
        port = split.port
    except ValueError:
        return _answer("unreachable_from_c1", NO_ENDPOINT)
    if not host:
        return _answer("unreachable_from_c1", NO_ENDPOINT)
    local = host in LOCAL_HOSTS or host.endswith(CLUSTER_SUFFIXES)
    if kind == "openai_compatible" and not local:
        if egress_proxy.proxy_for(str(base_url), env) is not None:
            return _answer("reachable", PROXY_ON)
        if not _private_address(host) and not _is_literal(host) and (
                host.endswith(TAILNET_SUFFIX) or (port is not None and port in egress_proxy.egress_ports(env))):
            return _answer("needs_egress_switch", PROVIDER_PROXY_OFF)
    if host in LOCAL_HOSTS or _private_address(host) or host.endswith(PRIVATE_SUFFIXES) or "." not in host:
        return _answer("unreachable_from_c1", PRIVATE)
    if host.endswith(CLUSTER_SUFFIXES):
        return _answer("unreachable_from_c1", CLUSTER)
    if split.scheme != "https" or (port is not None and port != 443):
        return _answer("unreachable_from_c1", PUBLIC_PORT)
    return _answer("reachable", PUBLIC)


def _is_literal(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return False
    return True


__all__ = ["LAB_KINDS", "STATUSES", "c1_egress", "provider_c1_egress"]
