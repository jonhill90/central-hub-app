"""Brokered egress HTTP/CONNECT proxy for sandboxes (Wave 58 / Beam pattern). Standard library only.

Sandboxes hold zero upstream credentials. Outbound HTTP/HTTPS requests from a box are routed through this proxy with
the box's short-lived `chbx1` token (in `Proxy-Authorization: Bearer <token>` or `X-Hub-Box-Token`). The proxy:

1. Verifies the `chbx1` token with `BoxTokens.verify` (missing/invalid/expired/revoked -> HTTP `401`).
2. Enforces the strict `HUB_BOX_ALLOWED_HOSTS` allowlist (non-allowlisted host -> HTTP `403`).
3. For HTTP requests, strips proxy/box auth headers and injects brokered upstream auth headers configured outside
   the sandbox strictly for the matching allowlisted host.
4. For `CONNECT` tunnels, verifies auth and allowlist before establishing the raw TCP relay.
"""

from __future__ import annotations

import base64
import binascii
import http.client
import json
import os
import select
import socket
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Mapping
from urllib.parse import urlsplit

from .box_auth import BoxTokenInvalid, BoxTokens

ALLOWED_HOSTS_ENV = "HUB_BOX_ALLOWED_HOSTS"
UPSTREAM_HEADERS_JSON_ENV = "HUB_BOX_EGRESS_UPSTREAM_HEADERS_JSON"
UPSTREAM_HEADERS_FILE_ENV = "HUB_BOX_EGRESS_UPSTREAM_HEADERS_FILE"
DEFAULT_TIMEOUT = 15.0
MAX_BODY_BYTES = 10 * 1024 * 1024
RELAY_CHUNK_BYTES = 65536
RELAY_IDLE_SECONDS = 30.0
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})

HOP_BY_HOP_HEADERS = frozenset({
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
})

STRIPPED_SANDBOX_HEADERS = frozenset({
    "authorization",
    "proxy-authorization",
    "x-hub-box-token",
})


def parse_allowed_hosts(value: str | None) -> frozenset[str]:
    """Parse a comma-separated host allowlist into normalized lowercase hostnames."""
    if not value:
        return frozenset()
    hosts = set()
    for part in value.split(","):
        host = part.strip().lower().rstrip(".")
        if host:
            hosts.add(host)
    return frozenset(hosts)


def extract_box_token(headers: Mapping[str, Any]) -> str | None:
    """Extract a `chbx1` token from `Proxy-Authorization` (Bearer or Basic), `X-Hub-Box-Token`, or `Authorization`."""
    proxy_auth = str(headers.get("Proxy-Authorization", "") or "").strip()
    low_proxy = proxy_auth.lower()
    if low_proxy.startswith("bearer "):
        token = proxy_auth[7:].strip()
        if token:
            return token
    if low_proxy.startswith("basic "):
        raw_b64 = proxy_auth[6:].strip()
        if raw_b64:
            try:
                decoded = base64.b64decode(raw_b64, validate=True).decode("utf-8")
            except (binascii.Error, UnicodeDecodeError, ValueError):
                decoded = ""
            if ":" in decoded:
                user, password = decoded.split(":", 1)
                if password.startswith("chbx1."):
                    return password.strip()
                if user.startswith("chbx1."):
                    return user.strip()
                candidate = (password or user).strip()
                if candidate:
                    return candidate
            elif decoded.strip():
                return decoded.strip()
    box_header = str(headers.get("X-Hub-Box-Token", "") or "").strip()
    if box_header:
        return box_header
    auth = str(headers.get("Authorization", "") or "").strip()
    if auth.lower().startswith("bearer "):
        token = auth[7:].strip()
        if token:
            return token
    return None


def _parse_header_scope_key(raw_key: str) -> tuple[str | None, str, int | None]:
    """Parse an upstream_headers key: ``host``, ``scheme://host``, or ``scheme://host:port``."""
    key = raw_key.strip().lower()
    if not key:
        return None, "", None
    if "://" in key:
        parsed = urlsplit(key)
        scheme = parsed.scheme.lower()
        host = (parsed.hostname or "").lower().rstrip(".")
        port = parsed.port
        return scheme if scheme in ("http", "https") else None, host, port
    host = key.rstrip(".")
    return None, host, None


def _load_upstream_headers_from_env(environ: Mapping[str, str]) -> dict[str, dict[str, str]]:
    raw_json = str(environ.get(UPSTREAM_HEADERS_JSON_ENV, "") or "").strip()
    if not raw_json:
        file_path = str(environ.get(UPSTREAM_HEADERS_FILE_ENV, "") or "").strip()
        if file_path:
            try:
                with open(file_path, encoding="utf-8") as fh:
                    raw_json = fh.read().strip()
            except OSError as exc:
                raise ValueError(f"failed to read {UPSTREAM_HEADERS_FILE_ENV}: {exc.__class__.__name__}") from None
    if not raw_json:
        return {}
    try:
        parsed = json.loads(raw_json)
    except ValueError:
        raise ValueError(f"{UPSTREAM_HEADERS_JSON_ENV} must be valid JSON") from None
    if not isinstance(parsed, dict):
        raise ValueError(f"{UPSTREAM_HEADERS_JSON_ENV} must be a JSON object mapping host to header dict")
    out: dict[str, dict[str, str]] = {}
    for raw_host, hdrs in parsed.items():
        if not isinstance(raw_host, str) or not isinstance(hdrs, dict):
            raise ValueError(f"{UPSTREAM_HEADERS_JSON_ENV} entries must map host string to header object")
        out[raw_host] = {str(k): str(v) for k, v in hdrs.items()}
    return out


@dataclass(frozen=True)
class BrokeredEgressConfig:
    """Runtime configuration for `BoxEgressProxyServer`."""

    box_tokens: BoxTokens
    allowed_hosts: frozenset[str] = field(default_factory=frozenset)
    upstream_headers: Mapping[str, Mapping[str, str]] = field(default_factory=dict)
    allowed_connect_ports: frozenset[int] = field(default_factory=lambda: frozenset({443}))
    allowed_http_ports: frozenset[int] = field(default_factory=lambda: frozenset({80, 443}))
    timeout: float = DEFAULT_TIMEOUT
    max_body_bytes: int = MAX_BODY_BYTES

    def __post_init__(self) -> None:
        norm_hosts = frozenset(h.strip().lower().rstrip(".") for h in self.allowed_hosts if h.strip())
        norm_headers: dict[str, dict[str, str]] = {}
        for raw_key, hdrs in self.upstream_headers.items():
            scheme, host, port = _parse_header_scope_key(str(raw_key))
            if not host:
                continue
            if scheme is not None and port is not None:
                norm_key = f"{scheme}://{host}:{port}"
            elif scheme is not None:
                norm_key = f"{scheme}://{host}"
            else:
                norm_key = host
            norm_headers[norm_key] = {str(k): str(v) for k, v in hdrs.items()}
        object.__setattr__(self, "allowed_hosts", norm_hosts)
        object.__setattr__(self, "upstream_headers", norm_headers)

    @classmethod
    def from_env(
        cls,
        box_tokens: BoxTokens,
        environ: Mapping[str, str] | None = None,
        *,
        upstream_headers: Mapping[str, Mapping[str, str]] | None = None,
        allowed_connect_ports: frozenset[int] | None = None,
        allowed_http_ports: frozenset[int] | None = None,
        timeout: float = DEFAULT_TIMEOUT,
        max_body_bytes: int = MAX_BODY_BYTES,
    ) -> BrokeredEgressConfig:
        env = os.environ if environ is None else environ
        allowed = parse_allowed_hosts(env.get(ALLOWED_HOSTS_ENV))
        resolved_headers = (
            upstream_headers
            if upstream_headers is not None
            else _load_upstream_headers_from_env(env)
        )
        kwargs: dict[str, Any] = {
            "box_tokens": box_tokens,
            "allowed_hosts": allowed,
            "upstream_headers": resolved_headers,
            "timeout": timeout,
            "max_body_bytes": max_body_bytes,
        }
        if allowed_connect_ports is not None:
            kwargs["allowed_connect_ports"] = allowed_connect_ports
        if allowed_http_ports is not None:
            kwargs["allowed_http_ports"] = allowed_http_ports
        return cls(**kwargs)

    def is_host_allowed(self, host: str) -> bool:
        return host.strip().lower().rstrip(".") in self.allowed_hosts

    def headers_for_host(
        self,
        host: str,
        scheme: str = "https",
        port: int | None = None,
    ) -> dict[str, str]:
        """Return brokered upstream headers strictly scoped to ``(scheme, host, port)``.

        Bare host keys (``"api.example.test"``) are treated as HTTPS port 443 only
        (except loopback hosts used by local unit test harnesses).
        """
        norm_host = host.strip().lower().rstrip(".")
        norm_scheme = scheme.strip().lower()
        effective_port = port if port is not None else (443 if norm_scheme == "https" else 80)

        exact = self.upstream_headers.get(f"{norm_scheme}://{norm_host}:{effective_port}")
        if exact is not None:
            return dict(exact)
        default_port = 443 if norm_scheme == "https" else 80
        if effective_port == default_port:
            scheme_match = self.upstream_headers.get(f"{norm_scheme}://{norm_host}")
            if scheme_match is not None:
                return dict(scheme_match)
        bare = self.upstream_headers.get(norm_host)
        if bare is not None:
            if norm_host in LOOPBACK_HOSTS:
                return dict(bare)
            if norm_scheme == "https" and effective_port == 443:
                return dict(bare)
        return {}


def _parse_connect_target(target: str) -> tuple[str, int]:
    if target.startswith("["):
        end = target.find("]")
        if end == -1:
            raise ValueError("invalid IPv6 target")
        host = target[1:end].lower()
        rest = target[end + 1:]
        if rest.startswith(":"):
            port = int(rest[1:])
        elif rest == "":
            port = 443
        else:
            raise ValueError("invalid CONNECT target")
    elif ":" in target:
        host_part, port_part = target.rsplit(":", 1)
        host = host_part.strip().lower().rstrip(".")
        port = int(port_part)
    else:
        host = target.strip().lower().rstrip(".")
        port = 443
    if not host or not (1 <= port <= 65535):
        raise ValueError("invalid host or port")
    return host, port


def _relay_sockets(client_sock: socket.socket, upstream_sock: socket.socket) -> None:
    sockets = [client_sock, upstream_sock]
    while True:
        try:
            readable, _, exceptional = select.select(sockets, [], sockets, RELAY_IDLE_SECONDS)
        except OSError:
            break
        if exceptional or not readable:
            break
        for src in readable:
            dst = upstream_sock if src is client_sock else client_sock
            try:
                data = src.recv(RELAY_CHUNK_BYTES)
            except OSError:
                return
            if not data:
                return
            try:
                dst.sendall(data)
            except OSError:
                return


class BoxEgressHandler(BaseHTTPRequestHandler):
    """HTTP/CONNECT proxy handler enforcing `chbx1` auth, host allowlist, and header injection."""

    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Never log raw request headers or tokens.
        return

    @property
    def _config(self) -> BrokeredEgressConfig:
        return self.server.config  # type: ignore[attr-defined]

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def _verify_auth(self) -> dict[str, Any] | None:
        token = extract_box_token(self.headers)
        if not token:
            self._send_json(401, {"error": "unauthorized", "code": "missing_token"})
            return None
        try:
            claims = self._config.box_tokens.verify(token)
        except BoxTokenInvalid as exc:
            self._send_json(401, {"error": "unauthorized", "code": exc.code})
            return None
        scopes = claims.get("scopes")
        if not isinstance(scopes, (list, tuple)) or "box:egress" not in scopes:
            self._send_json(403, {"error": "missing_egress_scope"})
            return None
        return claims

    def _check_allowlist(self, host: str, claims: Mapping[str, Any] | None = None) -> bool:
        norm_host = host.strip().lower().rstrip(".")
        if not self._config.is_host_allowed(norm_host):
            self._send_json(403, {"error": "host_not_allowed", "host": norm_host})
            return False
        if claims is not None and "allowed_hosts" in claims:
            box_hosts = {str(h).strip().lower().rstrip(".") for h in (claims.get("allowed_hosts") or ())}
            if norm_host not in box_hosts:
                self._send_json(403, {"error": "host_not_allowed", "scope": "box", "host": norm_host})
                return False
        return True

    def do_CONNECT(self) -> None:  # noqa: N802
        claims = self._verify_auth()
        if claims is None:
            return
        try:
            host, port = _parse_connect_target(self.path)
        except ValueError:
            self._send_json(400, {"error": "invalid_connect_target"})
            return
        if not self._check_allowlist(host, claims):
            return
        if port not in self._config.allowed_connect_ports:
            self._send_json(403, {"error": "connect_port_not_allowed", "port": port})
            return
        try:
            upstream = socket.create_connection((host, port), timeout=self._config.timeout)
        except OSError:
            self._send_json(502, {"error": "upstream_connect_failed"})
            return
        try:
            self.send_response(200, "Connection Established")
            self.end_headers()
            _relay_sockets(self.connection, upstream)
        finally:
            self.close_connection = True
            try:
                upstream.close()
            except OSError:
                pass

    def _read_request_body(self) -> bytes | None:
        raw_len = self.headers.get("Content-Length")
        if not raw_len:
            return b""
        try:
            length = int(raw_len)
        except ValueError:
            self._send_json(400, {"error": "invalid_content_length"})
            return None
        if length < 0 or length > self._config.max_body_bytes:
            self._send_json(413, {"error": "payload_too_large"})
            return None
        return self.rfile.read(length) if length > 0 else b""

    def _handle_http(self) -> None:
        claims = self._verify_auth()
        if claims is None:
            return
        split = urlsplit(self.path)
        scheme = split.scheme.lower()
        host = (split.hostname or "").lower().rstrip(".")
        if scheme not in ("http", "https") or not host:
            self._send_json(400, {"error": "invalid_proxy_url"})
            return
        if not self._check_allowlist(host, claims):
            return

        body = self._read_request_body()
        if body is None:
            return

        port = split.port or (443 if scheme == "https" else 80)
        if port not in self._config.allowed_http_ports:
            self._send_json(403, {"error": "connect_port_not_allowed", "port": port})
            return
        target_path = split.path or "/"
        if split.query:
            target_path = f"{target_path}?{split.query}"

        upstream_headers: dict[str, str] = {}
        for key, value in self.headers.items():
            low = key.lower()
            if low in HOP_BY_HOP_HEADERS or low in STRIPPED_SANDBOX_HEADERS or low == "host":
                continue
            upstream_headers[key] = value
        upstream_headers["Host"] = f"{host}:{port}" if split.port else host

        # Inject brokered upstream headers strictly outside the sandbox for matching (scheme, host, port).
        # Never leak brokered secrets over cleartext HTTP to non-loopback hosts.
        if scheme != "https" and host not in LOOPBACK_HOSTS:
            if (
                self._config.headers_for_host(host, scheme="https", port=443)
                or self._config.headers_for_host(host, scheme=scheme, port=port)
            ):
                self._send_json(403, {"error": "https_required_for_brokered_secret", "host": host})
                return
        injected = self._config.headers_for_host(host, scheme=scheme, port=port)
        for key, value in injected.items():
            upstream_headers[key] = value

        conn_cls = http.client.HTTPSConnection if scheme == "https" else http.client.HTTPConnection
        conn = conn_cls(host, port, timeout=self._config.timeout)
        try:
            conn.request(self.command, target_path, body=body or None, headers=upstream_headers)
            resp = conn.getresponse()
            resp_body = resp.read(self._config.max_body_bytes + 1)
            if len(resp_body) > self._config.max_body_bytes:
                self._send_json(502, {"error": "upstream_response_too_large"})
                return
            self.send_response(resp.status, resp.reason)
            for key, value in resp.getheaders():
                low = key.lower()
                if low in HOP_BY_HOP_HEADERS or low == "content-length":
                    continue
                self.send_header(key, value)
            self.send_header("Content-Length", str(len(resp_body)))
            self.send_header("Connection", "close")
            self.end_headers()
            if self.command != "HEAD" and resp_body:
                self.wfile.write(resp_body)
        except OSError:
            self._send_json(502, {"error": "upstream_error"})
        finally:
            conn.close()

    def do_GET(self) -> None:  # noqa: N802
        self._handle_http()

    def do_POST(self) -> None:  # noqa: N802
        self._handle_http()

    def do_PUT(self) -> None:  # noqa: N802
        self._handle_http()

    def do_PATCH(self) -> None:  # noqa: N802
        self._handle_http()

    def do_DELETE(self) -> None:  # noqa: N802
        self._handle_http()

    def do_HEAD(self) -> None:  # noqa: N802
        self._handle_http()

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._handle_http()


class BoxEgressProxyServer(ThreadingHTTPServer):
    """Threaded HTTP/CONNECT brokered egress proxy bound to a `BrokeredEgressConfig`."""

    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, server_address: tuple[str, int], config: BrokeredEgressConfig) -> None:
        self.config = config
        super().__init__(server_address, BoxEgressHandler)
