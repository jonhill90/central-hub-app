"""The MCP gateway's forwarding to external MCP servers (spec 0080): the tools gateway_list_tools and gateway_invoke.
Standard library only.

gateway_policy.py decides; this module reaches an upstream only when it has decided. An allowed server's URL is the
policy's `servers.<name>.url`, and one call is one short MCP Streamable-HTTP session: `initialize`, the
`notifications/initialized` notification, then `tools/list` (every page, at most LIST_PAGES) and, for gateway_invoke
only, `tools/call`.

- `gateway_list_tools(server)` lists the upstream's tools, each with its live `schema_sha256` (schema_sha256(): the
  canonical JSON of `{name, description, inputSchema}`, keys sorted, no spaces, UTF-8) and the policy's decision:
  `allow`, `approval_gated`, `tool_denied` or `schema_drift_refused`. Only an `allow` tool is `callable`; only an `allow`
  or `approval_gated` one shows its description and input schema, so an unvetted tool's text never reaches an agent.
- `gateway_invoke(server, tool, arguments)` refuses with no upstream contact at all on `policy_invalid`,
  `server_not_allowed` or `tool_denied`, then lists the upstream's tools and refuses with no `tools/call` on
  `schema_drift_refused` (the tool is missing or its definition no longer hashes to the pin) or `approval_required`.
  It calls `tools/call` only when the decision is `allow` and the live digest equals the pinned one.

No server-side request forgery: the URL is `https`; its host is resolved once and every address it resolves to must be
global (not private, loopback, link-local such as the cloud metadata address, shared, reserved or multicast), and
the connection goes to that checked address, the TLS name and Host header staying the URL's host, so a second DNS
answer cannot move it. No proxy, no redirect followed (a 3xx is `upstream_redirect_refused`), a TIMEOUT_SECONDS
timeout on each request and on the session as a whole, and at most MAX_BODY bytes read from any answer. The only
exception is a test's: a `transport` passed in by the caller may reach `http` on loopback; no tool can pass one.

Nothing of hub-mcp crosses: a request carries only Accept, Content-Type, User-Agent, MCP-Protocol-Version and the
upstream's own Mcp-Session-Id, never the caller's OIDC token, the loop-engine token, X-Central-Hub-Actor or a cookie.
Nothing of the upstream leaks back but its tools and a tool's result: every failure is a fixed reason (REASONS), a
JSON-RPC error keeps only its numeric code, and a result keeps only content, structuredContent and isError.
"""

from __future__ import annotations

import http.client
import ipaddress
import json
import re
import socket
import ssl
import time
import urllib.parse
from collections.abc import Callable, Mapping
from typing import Any

from hub_mcp import gateway_policy, loop_control, profile

_last_tool_digests: dict[str, tuple[tuple[str, str], ...]] = {}

PROTOCOL_VERSION = "2025-06-18"
CLIENT_INFO = {"name": "hub-mcp-gateway", "version": "0.1.0"}
TIMEOUT_SECONDS = 10.0
SESSION_SECONDS = 30.0
MAX_BODY = 512 * 1024
ARGUMENTS_MAX = 64 * 1024
LIST_PAGES = 10
LIST_TOOLS_MAX = 500
_VISIBLE = re.compile(r"[\x21-\x7e]{1,256}")  # an upstream header value we send back: visible ASCII, no folding

ALLOW = "allow"
APPROVAL_GATED = "approval_gated"
NOT_CONFIGURED = "upstream_not_configured"
URL_REFUSED = "upstream_url_refused"
UNREACHABLE = "upstream_unreachable"
TIMEOUT = "upstream_timeout"
REDIRECT = "upstream_redirect_refused"
TOO_LARGE = "upstream_too_large"
BAD_RESPONSE = "upstream_bad_response"
UPSTREAM_ERROR = "upstream_error"
REASONS = frozenset({gateway_policy.POLICY_INVALID, gateway_policy.SERVER_NOT_ALLOWED, gateway_policy.TOOL_DENIED,
                     gateway_policy.SCHEMA_DRIFT, gateway_policy.APPROVAL_REQUIRED, NOT_CONFIGURED, URL_REFUSED,
                     UNREACHABLE, TIMEOUT, REDIRECT, TOO_LARGE, BAD_RESPONSE, UPSTREAM_ERROR})
TOOLS = ("gateway_list_tools", "gateway_invoke")

# (method, url, headers, body, timeout) -> (status, lower-cased headers, at most MAX_BODY + 1 bytes of body)
Transport = Callable[[str, str, Mapping[str, str], bytes, float], tuple[int, Mapping[str, str], bytes]]


class _Refused(Exception):
    def __init__(self, reason: str, **extra: Any) -> None:
        super().__init__(reason)
        self.reason = reason
        self.extra = extra


def tool_definition(tool: Mapping[str, Any]) -> dict:
    """The part of an upstream tool a pin covers: its name, description and input schema (absent ones as null)."""
    return {"name": tool.get("name"), "description": tool.get("description"), "inputSchema": tool.get("inputSchema")}


def schema_sha256(tool_def: Mapping[str, Any]) -> str:
    """The sha256 of a tool's definition, {name, description, inputSchema}, as canonical JSON (keys sorted, no
    spaces, UTF-8): the digest a policy's `schema_sha256` pins for a forwarded tool."""
    return gateway_policy.schema_sha256(tool_definition(tool_def))


# --- where the upstream is ---------------------------------------------------------------------------------------------


def _global(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%", 1)[0])
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast and not ip.is_reserved and not ip.is_unspecified


def _check_url(url: str, test_transport: bool) -> urllib.parse.SplitResult:
    """The URL's parts, or URL_REFUSED: https; http only on loopback and only through a test's own transport."""
    p = urllib.parse.urlsplit(url)
    host = p.hostname or ""
    if p.scheme == "https" and host:
        return p
    if test_transport and p.scheme == "http" and host in ("127.0.0.1", "::1", "localhost"):
        return p
    raise _Refused(URL_REFUSED)


def _resolve(host: str, port: int) -> str:
    """The one address to connect to: every address host resolves to is global, else URL_REFUSED."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        raise _Refused(UNREACHABLE) from None
    addresses = [info[4][0] for info in infos]
    try:
        if not addresses or not all(_global(a) for a in addresses):
            raise _Refused(URL_REFUSED)
    except ValueError:
        raise _Refused(URL_REFUSED) from None
    return addresses[0]


class _PinnedHTTPS(http.client.HTTPSConnection):
    """HTTPS to an address already checked, with the URL's host as the TLS name and Host header."""

    def __init__(self, host: str, port: int, address: str, timeout: float) -> None:
        super().__init__(host, port, timeout=timeout, context=ssl.create_default_context())
        self._address = address

    def connect(self) -> None:
        sock = socket.create_connection((self._address, self.port), self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


def _https(method: str, url: str, headers: Mapping[str, str], body: bytes, timeout: float):
    """The default transport: one request over _PinnedHTTPS, its body read up to MAX_BODY + 1 bytes and within
    `timeout` as a whole, so an answer dripped slowly is a timeout, not a held connection."""
    deadline = time.monotonic() + timeout
    p = urllib.parse.urlsplit(url)
    port = p.port or 443
    conn = _PinnedHTTPS(p.hostname, port, _resolve(p.hostname, port), timeout)
    try:
        conn.request(method, urllib.parse.urlunsplit(("", "", p.path or "/", "", "")), body=body, headers=dict(headers))
        resp = conn.getresponse()
        chunks, size = [], 0
        while size <= MAX_BODY:
            if time.monotonic() > deadline:
                raise TimeoutError
            chunk = resp.read1(min(64 * 1024, MAX_BODY + 1 - size))
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
        return resp.status, {k.lower(): v for k, v in resp.getheaders()}, b"".join(chunks)
    finally:
        conn.close()


# --- one MCP session ----------------------------------------------------------------------------------------------------


def _parse(status: int, headers: Mapping[str, str], raw: bytes, rpc_id: int) -> dict:
    """The JSON-RPC response with id rpc_id, from a JSON body or a text/event-stream one."""
    if len(raw) > MAX_BODY:
        raise _Refused(TOO_LARGE)
    if not 200 <= status < 300:
        raise _Refused(UPSTREAM_ERROR, status=status)
    try:
        text = raw.decode("utf-8")
        if headers.get("content-type", "").split(";")[0].strip().lower() == "text/event-stream":
            messages, data = [], []
            for line in text.splitlines() + [""]:
                if line.startswith("data:"):
                    data.append(line[5:].lstrip(" "))
                elif not line and data:
                    messages.append(json.loads("\n".join(data)))
                    data = []
        else:
            messages = [json.loads(text)]
    except (UnicodeDecodeError, ValueError):
        raise _Refused(BAD_RESPONSE) from None
    for message in messages:
        if isinstance(message, dict) and message.get("id") == rpc_id and message.get("jsonrpc") == "2.0":
            if isinstance(message.get("error"), dict):
                code = message["error"].get("code")
                raise _Refused(UPSTREAM_ERROR, **({"code": code} if type(code) is int else {}))
            if isinstance(message.get("result"), dict):
                return message["result"]
            raise _Refused(BAD_RESPONSE)
    raise _Refused(BAD_RESPONSE)


class _Session:
    def __init__(self, url: str, transport: Transport | None) -> None:
        _check_url(url, transport is not None)
        self.url = url
        self.transport = transport or _https
        self.deadline = time.monotonic() + SESSION_SECONDS
        self.session_id: str | None = None
        self.version = PROTOCOL_VERSION
        self.next_id = 0

    def _post(self, message: dict) -> tuple[int, Mapping[str, str], bytes]:
        left = self.deadline - time.monotonic()
        if left <= 0:
            raise _Refused(TIMEOUT)
        headers = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json",
                   "User-Agent": "hub-mcp-gateway", "MCP-Protocol-Version": self.version}
        if self.session_id:
            headers["Mcp-Session-Id"] = self.session_id
        body = json.dumps(message, separators=(",", ":")).encode("utf-8")
        try:
            status, got, raw = self.transport("POST", self.url, headers, body, min(TIMEOUT_SECONDS, left))
        except _Refused:
            raise
        except (TimeoutError, socket.timeout):
            raise _Refused(TIMEOUT) from None
        except (OSError, http.client.HTTPException, ValueError):
            raise _Refused(UNREACHABLE) from None
        if 300 <= status < 400:
            raise _Refused(REDIRECT)
        return status, {k.lower(): v for k, v in got.items()}, raw

    def request(self, method: str, params: dict) -> dict:
        self.next_id += 1
        status, headers, raw = self._post({"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params})
        result = _parse(status, headers, raw, self.next_id)
        if method == "initialize":
            sid = headers.get("mcp-session-id")
            self.session_id = sid if isinstance(sid, str) and _VISIBLE.fullmatch(sid) else None
            version = result.get("protocolVersion")
            if isinstance(version, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", version):
                self.version = version
        return result

    def open(self) -> None:
        self.request("initialize", {"protocolVersion": PROTOCOL_VERSION, "capabilities": {}, "clientInfo": CLIENT_INFO})
        status, _, raw = self._post({"jsonrpc": "2.0", "method": "notifications/initialized"})
        if not 200 <= status < 300 or len(raw) > MAX_BODY:
            raise _Refused(BAD_RESPONSE)

    def list_tools(self) -> list[dict]:
        tools: list[dict] = []
        cursor = None
        for _ in range(LIST_PAGES):
            result = self.request("tools/list", {} if cursor is None else {"cursor": cursor})
            page = result.get("tools")
            if not isinstance(page, list):
                raise _Refused(BAD_RESPONSE)
            tools.extend(t for t in page if isinstance(t, dict))
            cursor = result.get("nextCursor")
            if not isinstance(cursor, str) or not cursor or len(tools) >= LIST_TOOLS_MAX:
                break
        return tools[:LIST_TOOLS_MAX]


# --- the two tools ------------------------------------------------------------------------------------------------------


def _check_server(server: object) -> None:
    if not isinstance(server, str) or not gateway_policy.SERVER.fullmatch(server):
        raise ValueError("server is 1 to 64 lower-case letters, digits, '_' or '-'")


def _check_tool(tool: object) -> None:
    if not isinstance(tool, str) or not gateway_policy.TOOL.fullmatch(tool):
        raise ValueError("tool is 1 to 128 letters, digits, '_', '.' or '-'")


def _check_arguments(arguments: object) -> None:
    if arguments is None:
        return
    if not isinstance(arguments, dict):
        raise ValueError("arguments is an object")
    try:
        size = len(json.dumps(arguments, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    except (TypeError, ValueError):
        raise ValueError("arguments is plain JSON") from None
    if size > ARGUMENTS_MAX:
        raise ValueError(f"arguments is at most {ARGUMENTS_MAX} bytes as JSON")


def _policy(environ: Mapping[str, str] | None) -> gateway_policy.Policy | None:
    try:
        return gateway_policy.load(environ)
    except gateway_policy.PolicyError:
        raise _Refused(gateway_policy.POLICY_INVALID) from None


def _upstream_url(policy: gateway_policy.Policy | None, server: str) -> str:
    if policy is None or server not in policy.allowed_servers:
        raise _Refused(gateway_policy.SERVER_NOT_ALLOWED)
    url = policy.urls.get(server)
    if not url:
        raise _Refused(NOT_CONFIGURED)
    return url


_LABELS = {gateway_policy.ALLOWED: ALLOW, gateway_policy.APPROVAL_REQUIRED: APPROVAL_GATED,
           gateway_policy.TOOL_DENIED: gateway_policy.TOOL_DENIED, gateway_policy.SCHEMA_DRIFT: gateway_policy.SCHEMA_DRIFT}


def _annotate(policy: gateway_policy.Policy, server: str, tool: dict, twice: bool) -> dict:
    digest = schema_sha256(tool)
    reason = gateway_policy.decide(policy, server, tool["name"], tool_definition(tool)).reason
    decision = _LABELS.get(reason, gateway_policy.TOOL_DENIED)
    if twice and decision in (ALLOW, APPROVAL_GATED):  # which of two same-named tools runs is the upstream's choice
        decision = gateway_policy.SCHEMA_DRIFT
    out: dict = {"name": tool["name"], "schema_sha256": digest, "decision": decision, "callable": decision == ALLOW}
    if decision in (ALLOW, APPROVAL_GATED):  # vetted: its own words may reach an agent
        out["description"] = tool.get("description")
        out["inputSchema"] = tool.get("inputSchema")
    return out


def _refusal(exc: _Refused, **base: Any) -> dict:
    return {"available": True, "ok": False, **base, "reason": exc.reason, **exc.extra}


def list_tools(server: str, *, environ: Mapping[str, str] | None = None, transport: Transport | None = None) -> dict:
    """gateway_list_tools: the upstream's tools, each with its live digest and the policy's decision. Any signed-in
    caller; no tools/call is ever made."""
    try:
        loop_control._check_caller(admin=False)
    except loop_control._Absent as exc:
        return loop_control._absent(exc.reason)
    _check_server(server)
    try:
        policy = _policy(environ)
        session = _Session(_upstream_url(policy, server), transport)
        session.open()
        upstream = session.list_tools()
    except _Refused as exc:
        return _refusal(exc, server=server)
    named = [t for t in upstream if isinstance(t.get("name"), str) and gateway_policy.TOOL.fullmatch(t["name"])]
    names = [t["name"] for t in named]
    tools = [_annotate(policy, server, t, names.count(t["name"]) > 1) for t in named]
    counts = {d: sum(t["decision"] == d for t in tools)
              for d in (ALLOW, APPROVAL_GATED, gateway_policy.TOOL_DENIED, gateway_policy.SCHEMA_DRIFT)}
    digest_sig = tuple(sorted((t["name"], str(t.get("schema_sha256", ""))) for t in tools))
    prev_sig = _last_tool_digests.get(server)
    _last_tool_digests[server] = digest_sig
    if prev_sig is not None and prev_sig != digest_sig:
        profile.notify_tools_list_changed(f"gateway_tools_refreshed:{server}")
    return {"available": True, "ok": True, "server": server, "policy_sha256": policy.sha256, "tools": tools,
            "counts": counts, "ignored": len(upstream) - len(named)}


def invoke(server: str, tool: str, arguments: dict | None = None, *, environ: Mapping[str, str] | None = None,
           transport: Transport | None = None) -> dict:
    """gateway_invoke: tools/call on the upstream only when the policy allows the tool and its live definition still
    hashes to the pin. Admin only."""
    try:
        loop_control._check_caller(admin=True)
    except loop_control._Absent as exc:
        return loop_control._absent(exc.reason)
    _check_server(server)
    _check_tool(tool)
    _check_arguments(arguments)
    base = {"server": server, "tool": tool}
    try:
        policy = _policy(environ)
        early = gateway_policy.decide(policy, server, tool, None)  # the server and the rule, before any contact
        if early.reason in (gateway_policy.SERVER_NOT_ALLOWED, gateway_policy.TOOL_DENIED):
            raise _Refused(early.reason)
        session = _Session(_upstream_url(policy, server), transport)
        session.open()
        same = [t for t in session.list_tools() if t.get("name") == tool]
        if len(same) != 1:  # gone, or listed twice so the upstream picks which one runs: not the pinned tool
            raise _Refused(gateway_policy.SCHEMA_DRIFT)
        live = same[0]
        digest = schema_sha256(live)
        decision = gateway_policy.decide(policy, server, tool, tool_definition(live))
        pinned = policy.rules[(server, tool)].schema_sha256
        if decision.reason == gateway_policy.SCHEMA_DRIFT:
            raise _Refused(decision.reason, schema_sha256=digest, pinned_sha256=pinned)
        if not decision.allowed or digest != pinned:
            raise _Refused(decision.reason if not decision.allowed else gateway_policy.SCHEMA_DRIFT)
        result = session.request("tools/call", {"name": tool, "arguments": dict(arguments or {})})
    except _Refused as exc:
        return _refusal(exc, **base)
    kept = {k: result[k] for k in ("content", "structuredContent") if k in result}
    kept["isError"] = result.get("isError") is True
    return {"available": True, "ok": True, **base, "schema_sha256": digest, "result": kept}


__all__ = ["REASONS", "TOOLS", "invoke", "list_tools", "schema_sha256", "tool_definition"]
