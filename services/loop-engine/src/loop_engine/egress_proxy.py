"""The VPS egress proxy (spec 0059, PAPER-PROXY). Standard library only.

On c1, loop-engine's NetworkPolicy lets it reach DNS, facts-db and public HTTPS only: Paperclip, OmniRoute and OpenClaw
on the VPS sit on the tailnet, behind the platform's `vps-egress` pod (tailscaled's HTTP proxy, D-0046 rule 16). This
module is the one way loop-engine goes through that proxy, and it goes there only when the deployment says so twice:

- `LOOP_ENGINE_VPS_EGRESS_PROXY` names the proxy: `http://` to loopback or a cluster Service (`*.svc.cluster.local`),
  a port and nothing else (no user, password, path, query or fragment). When it is unset, `HTTP_PROXY` (or
  `http_proxy`) is read the same way and held to the same rule; nothing else of the environment's proxy settings is.
- `LOOP_ENGINE_VPS_EGRESS_HOSTS` is the allowlist: a comma list of host NAMES (the VPS's tailnet name). Only an
  endpoint whose host is exactly one of them, on one of `LOOP_ENGINE_VPS_EGRESS_PORTS` (default 3100, 20128 and 18789,
  the three ports vps-egress lets through), is sent through the proxy. An address literal is never allowed, nor
  loopback, a cluster Service, or a name not listed.

With either unset, `ProxyConfig.from_env` answers None and nothing is proxied: every other rule of `check_endpoint_url`
and `safe_fetch` stands unchanged, so the RFC 6890 private, CGNAT (tailnet), link-local and metadata ranges stay
refused for any host the allowlist does not name. `send` is the exchange: an `http://` target is one absolute-form
request to the proxy, an `https://` one a CONNECT tunnel through it, then TLS with the target's own name. No redirect is
followed and an answer is read up to `max_bytes`.

Spec 0075: an `openai_compatible` model provider (OmniRoute) is carried the same way, its chat, model-list probe and
nothing else, when its base_url's host is on the allowlist (workbench.check_base_url, workbench_chat.default_transport,
workbench.default_probe). `send(..., truncate=True)` is the probe's read: the first `max_bytes`, the rest left unread.
"""

from __future__ import annotations

import http.client
import ipaddress
import os
import re
import ssl
from dataclasses import dataclass
from typing import Mapping
from urllib.parse import urlsplit

from .safe_fetch import FetchError

PROXY_ENV = "LOOP_ENGINE_VPS_EGRESS_PROXY"
HOSTS_ENV = "LOOP_ENGINE_VPS_EGRESS_HOSTS"
PORTS_ENV = "LOOP_ENGINE_VPS_EGRESS_PORTS"
FALLBACK_ENVS = ("HTTP_PROXY", "http_proxy")
DEFAULT_PORTS = (3100, 20128, 18789)  # Paperclip, OmniRoute, OpenClaw (hosts/vps-apps; apps/vps-egress values)
HOST_NAME = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$")
HOSTS_MAX = 16
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
CLUSTER_SUFFIX = ".svc.cluster.local"
LAB_SUFFIXES = (".lan", ".local", ".internal", ".home", ".home.arpa")


class ProxyRefused(ValueError):
    """A proxy setting or a target the module will not use; the text names a variable or a rule, never a value."""


def _is_address(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return False
    return True


def _proxy_url(value: str, variable: str) -> tuple[str, int]:
    try:
        split = urlsplit(value.strip())
        host, port = split.hostname, split.port
    except ValueError:
        raise ProxyRefused(f"{variable} cannot be parsed") from None
    if split.scheme != "http" or not host or "@" in split.netloc or split.query or split.fragment \
            or split.path not in ("", "/"):
        raise ProxyRefused(f"{variable} is http://<host>:<port> and nothing else")
    host = host.lower().rstrip(".")
    if not (host in LOCAL_HOSTS or host.endswith(CLUSTER_SUFFIX)):
        raise ProxyRefused(f"{variable} names loopback or a cluster Service (*{CLUSTER_SUFFIX})")
    return host, port or 80


def _hosts(value: str) -> frozenset[str]:
    names = [h.strip().lower().rstrip(".") for h in value.split(",") if h.strip()]
    if len(names) > HOSTS_MAX:
        raise ProxyRefused(f"{HOSTS_ENV} lists at most {HOSTS_MAX} hosts")
    for name in names:
        if (_is_address(name) or not HOST_NAME.match(name) or name in LOCAL_HOSTS
                or name.endswith(CLUSTER_SUFFIX) or name.endswith(LAB_SUFFIXES)):
            raise ProxyRefused(f"{HOSTS_ENV} lists host names only: never an address, loopback, lab or cluster Service")
    return frozenset(names)


def _ports(value: str) -> tuple[int, ...]:
    out = []
    for part in value.split(","):
        part = part.strip()
        if not part.isdigit() or not 1 <= int(part) <= 65535:
            raise ProxyRefused(f"{PORTS_ENV} is a comma list of ports from 1 to 65535")
        out.append(int(part))
    return tuple(out)


@dataclass(frozen=True)
class ProxyConfig:
    proxy_host: str
    proxy_port: int
    hosts: frozenset[str]
    ports: tuple[int, ...] = DEFAULT_PORTS

    @classmethod
    def from_env(cls, environ: Mapping[str, str] | None = None) -> ProxyConfig | None:
        """The deployment's proxy, or None when it names none or no allowlist (fail closed: nothing is proxied). A
        setting that is present but wrong raises ProxyRefused, so a typo never silently opens or closes a path."""
        env = os.environ if environ is None else environ
        hosts = str(env.get(HOSTS_ENV, "") or "").strip()
        raw, variable = str(env.get(PROXY_ENV, "") or "").strip(), PROXY_ENV
        if not raw:
            for name in FALLBACK_ENVS:
                if str(env.get(name, "") or "").strip():
                    raw, variable = str(env[name]).strip(), name
                    break
        if not raw or not hosts:
            return None
        host, port = _proxy_url(raw, variable)
        ports = str(env.get(PORTS_ENV, "") or "").strip()
        return cls(host, port, _hosts(hosts), _ports(ports) if ports else DEFAULT_PORTS)

    def allows(self, host: str | None, port: int | None, scheme: str) -> bool:
        """Whether a target goes through the proxy: a listed host name on an allowed port, http or https."""
        if not host or scheme not in ("http", "https"):
            return False
        host = host.lower().rstrip(".")
        if _is_address(host) or host not in self.hosts:
            return False
        return (port or (443 if scheme == "https" else 80)) in self.ports

    def summary(self) -> dict:
        """What a status page may show: whether it is set and how many hosts it allows; never a name or address."""
        return {"configured": True, "hosts": len(self.hosts)}


def egress_ports(environ: Mapping[str, str] | None = None) -> tuple[int, ...]:
    """The ports vps-egress lets through: LOOP_ENGINE_VPS_EGRESS_PORTS when it parses, else the defaults."""
    env = os.environ if environ is None else environ
    try:
        ports = str(env.get(PORTS_ENV, "") or "").strip()
        return _ports(ports) if ports else DEFAULT_PORTS
    except ProxyRefused:
        return DEFAULT_PORTS


def proxy_for(url: str, environ: Mapping[str, str] | None = None) -> ProxyConfig | None:
    """The proxy that carries `url`, or None (no proxy configured, or the target is not on its allowlist). A
    misconfigured proxy is None too: the call then falls to the ordinary rules, which refuse a tailnet target."""
    try:
        config = ProxyConfig.from_env(environ)
        split = urlsplit(url)
        host, port, scheme = split.hostname, split.port, split.scheme.lower()
    except (ProxyRefused, ValueError):
        return None
    return config if config is not None and config.allows(host, port, scheme) else None


def send(config: ProxyConfig, url: str, method: str, headers: Mapping[str, str], body: bytes | None, *,
         timeout: float, max_bytes: int, ssl_context: ssl.SSLContext | None = None,
         truncate: bool = False) -> tuple[int, bytes]:
    """One exchange with `url` through the proxy: (status, body up to max_bytes). FetchError when it cannot be had,
    or when the answer is over max_bytes unless `truncate` (then the first max_bytes); ProxyRefused when the target is
    not on the allowlist (checked again here, so no caller can skip it)."""
    split = urlsplit(url)
    scheme = split.scheme.lower()
    if not config.allows(split.hostname, split.port, scheme):
        raise ProxyRefused("the target is not on the egress proxy's allowlist")
    host = split.hostname or ""
    port = split.port or (443 if scheme == "https" else 80)
    target = (split.path or "/") + ("?" + split.query if split.query else "")
    sent = {**headers, "Connection": "close"}
    if scheme == "https":
        context = ssl_context if ssl_context is not None else ssl.create_default_context()
        conn: http.client.HTTPConnection = http.client.HTTPSConnection(
            config.proxy_host, config.proxy_port, timeout=timeout, context=context)
        conn.set_tunnel(host, port)
        path = target
    else:
        conn = http.client.HTTPConnection(config.proxy_host, config.proxy_port, timeout=timeout)
        path = f"http://{host}:{port}{target}"  # absolute form: the proxy opens the tailnet connection
        sent.setdefault("Host", f"{host}:{port}")
    try:
        conn.request(method, path, body=body, headers=sent)
        resp = conn.getresponse()
        if 300 <= resp.status < 400:
            raise FetchError("a redirect is never followed", "redirect_refused")
        data = resp.read(max_bytes + 1)
        if len(data) > max_bytes and truncate:
            return resp.status, data[:max_bytes]
        if len(data) > max_bytes:
            raise FetchError("the answer is over the size limit", "response_too_large")
        return resp.status, data
    except FetchError:
        raise
    except TimeoutError:
        raise FetchError("the call ran past its timeout", "timeout") from None
    except ssl.SSLError:
        raise FetchError("TLS failed", "tls_failed") from None
    except OSError:
        raise FetchError("cannot connect through the egress proxy", "proxy_connect_failed") from None
    except http.client.HTTPException:
        raise FetchError("the exchange failed", "protocol_error") from None
    finally:
        conn.close()


__all__ = [
    "DEFAULT_PORTS", "HOSTS_ENV", "PORTS_ENV", "PROXY_ENV", "ProxyConfig", "ProxyRefused", "egress_ports", "proxy_for", "send",
]
