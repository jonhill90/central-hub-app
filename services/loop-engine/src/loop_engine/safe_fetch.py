"""A web fetcher that cannot be turned on the network it runs in (spec 0033). Standard library only.

`safe_fetch(url)` resolves the URL's host once, refuses unless every address it resolves to is public
(`validate_public_ip`), and then connects to the first of those addresses itself: it never resolves the name again, so a
DNS answer that changes between the check and the connection (DNS rebinding) cannot move it. The request still names
the original host, in `Host` and, over HTTPS, in TLS SNI and the certificate's hostname check. A redirect is refused,
never followed, and a body over `max_bytes` is refused (or, when asked, cut and marked `truncated=True`).
`safe_request` is the same with another method, a body and headers of the caller's (spec 0038: a model provider's
chat call, which must never be turned on the network it runs in either).

A public address is one outside every special-purpose block of the IANA registries (RFC 6890 and its updates), and
not private, loopback, link-local, multicast, reserved, unspecified or otherwise not global by Python's `ipaddress`. An
IPv4 address inside IPv6 (`::ffff:a.b.c.d`) is judged as the IPv4 address it carries.
"""

from __future__ import annotations

import hashlib
import http.client
import ipaddress
import socket
import ssl
import time
from dataclasses import dataclass
from typing import Callable, Iterable, Mapping
from urllib.parse import urlsplit

from .tool_sanitizer import sanitize_text

DEFAULT_TIMEOUT = 10.0
MAX_TIMEOUT = 300.0
DEFAULT_MAX_BYTES = 1_048_576
MAX_URL = 2048
USER_AGENT = "loop-engine-safe-fetch/1"
_READ = 65_536
_OWN_HEADERS = frozenset({"host", "content-length", "connection", "transfer-encoding"})


def _v4(cidr: str) -> ipaddress.IPv4Network:
    """'192.168/16' is 192.168.0.0/16: the short form, its missing octets 0."""
    head, prefix = cidr.split("/")
    octets = head.split(".")
    return ipaddress.IPv4Network(".".join(octets + ["0"] * (4 - len(octets))) + "/" + prefix)


# The IANA IPv4 and IPv6 special-purpose address registries (RFC 6890, with RFC 6598, 7526, 8155 and 8215).
BLOCKED_NETWORKS: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...] = (
    _v4("0/8"),  # this network
    _v4("10/8"),  # private
    _v4("100.64/10"),  # shared address space: carrier-grade NAT, and overlay networks such as Tailscale
    _v4("127/8"),  # loopback
    _v4("169.254/16"),  # link-local, cloud metadata services among them
    _v4("172.16/12"),  # private
    _v4("192.0.0/24"),  # IETF protocol assignments
    _v4("192.0.2/24"),  # documentation (TEST-NET-1)
    _v4("192.88.99/24"),  # 6to4 relay anycast
    _v4("192.168/16"),  # private
    _v4("198.18/15"),  # benchmarking
    _v4("198.51.100/24"),  # documentation (TEST-NET-2)
    _v4("203.0.113/24"),  # documentation (TEST-NET-3)
    _v4("224/4"),  # multicast
    _v4("240/4"),  # reserved, and 255.255.255.255 broadcast
    ipaddress.IPv6Network("::/8"),  # unspecified, loopback, IPv4-compatible and other reserved addresses
    ipaddress.IPv6Network("64:ff9b::/96"),  # NAT64, which would reach any IPv4 address
    ipaddress.IPv6Network("64:ff9b:1::/48"),  # local-use NAT64
    ipaddress.IPv6Network("100::/64"),  # discard-only
    ipaddress.IPv6Network("2001::/23"),  # IETF protocol assignments: Teredo, benchmarking, ORCHID
    ipaddress.IPv6Network("2001:db8::/32"),  # documentation
    ipaddress.IPv6Network("2002::/16"),  # 6to4, which carries an IPv4 address
    ipaddress.IPv6Network("fc00::/7"),  # unique local
    ipaddress.IPv6Network("fe80::/10"),  # link-local
    ipaddress.IPv6Network("fec0::/10"),  # site-local, deprecated
    ipaddress.IPv6Network("ff00::/8"),  # multicast
)


class FetchError(Exception):
    """A fetch that was refused or failed; `reason` is a short code, and nothing was returned."""

    reason = "fetch_failed"

    def __init__(self, message: str, reason: str | None = None) -> None:
        super().__init__(message)
        if reason is not None:
            self.reason = reason


class UrlRefusedError(FetchError):
    reason = "url_refused"


class SsrfBlockedError(FetchError):
    reason = "ssrf_blocked"


class RedirectRefusedError(FetchError):
    reason = "redirect_refused"

    def __init__(self, status: int, location: str | None) -> None:
        super().__init__(f"the server answered {status}, a redirect, which is never followed")
        self.status, self.location = status, location


class ResponseTooLargeError(FetchError):
    reason = "response_too_large"


@dataclass(frozen=True)
class FetchedPage:
    url: str
    pinned_ip: str
    status: int
    content_type: str | None
    body: bytes
    content_sha256: str
    truncated: bool = False
    etag: str | None = None
    sanitized_text: str | None = None
    sanitization: dict[str, object] | None = None


_TEXT_CONTENT_PREFIXES = ("text/", "application/json", "application/xml", "application/xhtml+xml", "application/javascript")


def _sanitize_fetched_body(data: bytes, content_type: str | None, url: str) -> tuple[str | None, dict[str, object]]:
    ct = (content_type or "").split(";", 1)[0].strip().lower()
    is_text = (not ct) or ct.startswith(_TEXT_CONTENT_PREFIXES) or ct.endswith("+json") or ct.endswith("+xml")
    if not is_text:
        return None, {
            "sanitized": True,
            "stripped_directives": 0,
            "stripped_tags": 0,
            "stripped_zero_width": 0,
            "risk_score": 0.0,
            "findings": [],
            "skipped_binary": True,
            "source": "safe_fetch",
        }
    decoded = data.decode("utf-8", errors="replace")
    res = sanitize_text(decoded, source=f"safe_fetch:{url[:120]}")
    return res.text, {
        "sanitized": res.sanitized,
        "stripped_directives": res.stripped_directives,
        "stripped_tags": res.stripped_tags,
        "stripped_zero_width": res.stripped_zero_width,
        "risk_score": res.risk_score,
        "findings": res.findings,
        "truncated": res.truncated,
        "source": "safe_fetch",
    }


Resolver = Callable[[str, int], Iterable[str]]
Connector = Callable[[str, int, float], socket.socket]


def validate_public_ip(ip_str: str) -> None:
    """SsrfBlockedError unless `ip_str` is one public IP address."""
    _public(ip_str)


def resolve(host: str, port: int) -> list[str]:
    """The default resolver: every address `getaddrinfo` gives for a TCP connection, in its order."""
    return [info[4][0] for info in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)]


def connect_pinned(ip: str, port: int, timeout: float) -> socket.socket:
    """The default connector: a TCP socket to that address itself, so the name is never resolved again."""
    family = socket.AF_INET6 if ":" in ip else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_STREAM)
    try:
        sock.settimeout(timeout)
        sock.connect((ip, port))
    except BaseException:
        sock.close()
        raise
    return sock


def safe_fetch(
    url: str,
    *,
    timeout: float = DEFAULT_TIMEOUT,
    max_bytes: int = DEFAULT_MAX_BYTES,
    allow_http: bool = False,
    allow_truncated: bool = False,
    resolver: Resolver | None = None,
    connector: Connector | None = None,
    ssl_context: ssl.SSLContext | None = None,
    allow_not_modified: bool = False,
) -> FetchedPage:
    """GET `url` from a public address pinned at resolution; FetchError (one of its kinds) otherwise. `timeout` bounds
    the whole fetch, connection and body together."""
    return safe_request(
        url, timeout=timeout, max_bytes=max_bytes, allow_http=allow_http, allow_truncated=allow_truncated,
        resolver=resolver, connector=connector, ssl_context=ssl_context, allow_not_modified=allow_not_modified,
    )


def safe_request(
    url: str,
    *,
    method: str = "GET",
    body: bytes | None = None,
    headers: Mapping[str, str] | None = None,
    timeout: float = DEFAULT_TIMEOUT,
    max_bytes: int = DEFAULT_MAX_BYTES,
    allow_http: bool = False,
    allow_truncated: bool = False,
    resolver: Resolver | None = None,
    connector: Connector | None = None,
    ssl_context: ssl.SSLContext | None = None,
    allow_not_modified: bool = False,
) -> FetchedPage:
    """`safe_fetch` with `method` (GET or POST), a `body` and the caller's `headers`, which may not set Host,
    Content-Length, Connection or Transfer-Encoding, nor hold a line break. The same pinning, no redirect and size
    limit."""
    if method not in ("GET", "POST"):
        raise FetchError("method is GET or POST", "invalid_argument")
    if body is not None and not isinstance(body, bytes):
        raise FetchError("body is bytes", "invalid_argument")
    extra = dict(headers or {})
    for name, value in extra.items():
        if not isinstance(name, str) or not isinstance(value, str) or any(c in name + value for c in "\r\n\0"):
            raise FetchError("a header is one line of text", "invalid_argument")
        if name.lower() in _OWN_HEADERS:
            raise FetchError("the fetcher sets that header itself", "invalid_argument")
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not 0 < timeout <= MAX_TIMEOUT:
        raise FetchError(f"timeout is a number of seconds above 0 and at most {MAX_TIMEOUT:g}", "invalid_argument")
    if isinstance(max_bytes, bool) or not isinstance(max_bytes, int) or max_bytes < 1:
        raise FetchError("max_bytes is an integer of at least 1", "invalid_argument")
    deadline = time.monotonic() + timeout
    scheme, host, port, target = _split(url, allow_http)

    try:
        found = list((resolver or resolve)(host, port))
    except (OSError, UnicodeError):
        raise FetchError(f"the host {host!r} cannot be resolved", "resolve_failed") from None
    if not found:
        raise SsrfBlockedError(f"the host {host!r} resolved to no address")
    pinned = [_public(ip) for ip in found][0]  # every address is checked before any socket is opened

    try:
        sock = (connector or connect_pinned)(str(pinned), port, _left(deadline))
    except FetchError:
        raise
    except OSError as exc:
        raise FetchError(f"cannot connect to {pinned} ({exc.__class__.__name__})", "connect_failed") from None
    try:
        if scheme == "https":
            context = ssl_context if ssl_context is not None else ssl.create_default_context()
            sock = context.wrap_socket(sock, server_hostname=host)
        return _exchange(
            sock, url, scheme, host, port, target, str(pinned), deadline, max_bytes, allow_truncated, method, body, extra,
            allow_not_modified=allow_not_modified,
        )
    except FetchError:
        raise
    except TimeoutError:
        raise FetchError("the fetch ran past its timeout", "timeout") from None
    except ssl.SSLError as exc:
        raise FetchError(f"TLS with {host!r} at {pinned} failed ({exc.__class__.__name__})", "tls_failed") from None
    except (OSError, http.client.HTTPException) as exc:
        raise FetchError(f"the exchange with {pinned} failed ({exc.__class__.__name__})", "protocol_error") from None
    finally:
        sock.close()


# --- helpers -----------------------------------------------------------------------------------------------------------


def _public(ip_str: object) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    if not isinstance(ip_str, str):
        raise SsrfBlockedError("an address is a string")
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        raise SsrfBlockedError(f"{ip_str!r} is not an IP address") from None
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.scope_id:
            raise SsrfBlockedError(f"{ip_str} has a zone, so it is link-scoped")
        if ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
    if (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
        or not ip.is_global
        or any(ip in net for net in BLOCKED_NETWORKS if net.version == ip.version)
    ):
        raise SsrfBlockedError(f"{ip_str} is not a public address")
    return ip


def _split(url: object, allow_http: bool) -> tuple[str, str, int, str]:
    if not isinstance(url, str) or not 1 <= len(url) <= MAX_URL:
        raise UrlRefusedError(f"a URL is a string of 1 to {MAX_URL} characters")
    if any(ord(ch) <= 0x20 or ord(ch) >= 0x7F for ch in url) or "\\" in url:
        raise UrlRefusedError("a URL holds only printable ASCII, with no space or backslash")
    try:
        split = urlsplit(url)
        hostname = split.hostname
    except ValueError:  # a bracketed host that is not an IPv6 address, among others
        raise UrlRefusedError("a URL that cannot be parsed") from None
    scheme = split.scheme.lower()
    if scheme != "https" and not (scheme == "http" and allow_http):
        raise UrlRefusedError("only https URLs are fetched" + ("" if allow_http else " (http needs allow_http=True)"))
    if "@" in split.netloc:
        raise UrlRefusedError("a URL names no user or password")
    host = hostname or ""
    if not host:
        raise UrlRefusedError("a URL names a host")
    try:
        port = split.port
    except ValueError:
        raise UrlRefusedError("a URL's port is a number from 1 to 65535") from None
    if port is None:
        port = 443 if scheme == "https" else 80
    if not 1 <= port <= 65535:
        raise UrlRefusedError("a URL's port is a number from 1 to 65535")
    target = (split.path or "/") + (f"?{split.query}" if split.query else "")
    return scheme, host, port, target


def _left(deadline: float) -> float:
    left = deadline - time.monotonic()
    if left <= 0:
        raise FetchError("the fetch ran past its timeout", "timeout")
    return left


class _PinnedConnection(http.client.HTTPConnection):
    """http.client over a socket already connected to the pinned address; it can never open one of its own."""

    auto_open = 0

    def __init__(self, sock: socket.socket, host: str, port: int, default_port: int, timeout: float) -> None:
        super().__init__(host, port, timeout=timeout)
        self.default_port = default_port  # so Host omits a default port
        self.sock = sock

    def connect(self) -> None:
        raise FetchError("a pinned connection never opens a socket of its own", "protocol_error")

    def close(self) -> None:
        # http.client closes the socket once a response says Connection: close; safe_fetch closes it after the body,
        # and until then sets its timeout for each read.
        self.sock = None


def _exchange(
    sock: socket.socket,
    url: str,
    scheme: str,
    host: str,
    port: int,
    target: str,
    pinned: str,
    deadline: float,
    max_bytes: int,
    allow_truncated: bool,
    method: str = "GET",
    body: bytes | None = None,
    headers: Mapping[str, str] | None = None,
    allow_not_modified: bool = False,
) -> FetchedPage:
    sock.settimeout(_left(deadline))
    conn = _PinnedConnection(sock, host, port, 443 if scheme == "https" else 80, _left(deadline))
    sent = {"User-Agent": USER_AGENT, "Accept": "*/*", **(headers or {}), "Connection": "close"}
    conn.request(method, target, body=body, headers=sent)
    resp = conn.getresponse()
    try:
        return _read(resp, sock, url, pinned, deadline, max_bytes, allow_truncated, allow_not_modified=allow_not_modified)
    finally:
        resp.close()


def _read(
    resp: http.client.HTTPResponse,
    sock: socket.socket,
    url: str,
    pinned: str,
    deadline: float,
    max_bytes: int,
    allow_truncated: bool,
    *,
    allow_not_modified: bool = False,
) -> FetchedPage:
    if 300 <= resp.status < 400 and not (allow_not_modified and resp.status == 304):
        raise RedirectRefusedError(resp.status, resp.getheader("Location"))
    declared = resp.length  # http.client's parse of Content-Length: None when absent, chunked or not a number
    if not allow_truncated and declared is not None and declared > max_bytes:
        raise ResponseTooLargeError(f"the body is declared as {declared} bytes, over max_bytes ({max_bytes})")
    body = bytearray()
    while len(body) <= max_bytes:
        sock.settimeout(_left(deadline))
        piece = resp.read(min(_READ, max_bytes + 1 - len(body)))
        if not piece:
            break
        body += piece
    truncated = len(body) > max_bytes
    if truncated and not allow_truncated:
        raise ResponseTooLargeError(f"the body is over max_bytes ({max_bytes})")
    data = bytes(body[:max_bytes])
    content_type = resp.getheader("Content-Type")
    sanitized_text, sanitization = _sanitize_fetched_body(data, content_type, url)
    return FetchedPage(
        url=url,
        pinned_ip=pinned,
        status=resp.status,
        content_type=content_type,
        body=data,
        content_sha256=hashlib.sha256(data).hexdigest(),
        truncated=truncated,
        etag=resp.getheader("ETag"),
        sanitized_text=sanitized_text,
        sanitization=sanitization,
    )

