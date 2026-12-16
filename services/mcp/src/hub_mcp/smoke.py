"""Read-only smoke check of a running hub-mcp over HTTP (spec 0018): `python -m hub_mcp.smoke --url URL`.

Standard library only. It checks /healthz, the RFC 9728 metadata, that /mcp refuses a request without a token,
and, with a token (or --allow-unauth on loopback), an MCP session: initialize, tools/list, hub_orient and
graph_stats. It never calls a loop control tool (spec 0024), so it changes nothing. A token is only ever read from the environment variable named by --token-env, never from the
command line, and never printed. Exit 0 when every check passes, 1 when one fails, 2 on a usage error.
"""

from __future__ import annotations

import argparse
import json
import os
import ssl
import sys
import urllib.error
import urllib.request
from collections.abc import Callable
from urllib.parse import urlparse

# Copies of auth.py's values (kept equal by a test): importing auth would pull in jwt and anyio.
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
METADATA_PATH = "/.well-known/oauth-protected-resource"
EXPECTED_TOOLS = frozenset(
    {"hub_orient", "graph_stats", "graph_query", "notebook_search", "notebook_read", "c1_read", "github_read",
     "loop_runs", "loop_run_detail", "loop_graphs", "loop_start", "loop_steer", "loop_approve", "loop_resume",
     "work_list", "work_get", "work_create", "work_claim", "work_update", "work_handoff", "work_release",
     "work_comment", "ontology_read", "facts_neighbors", "facts_path", "facts_blast_radius", "facts_contradictions",
     "rag_search", "facts_assert", "chat_list_threads", "chat_read_thread", "chat_send", "approval_list",
     "approval_decide", "gateway_policy_status", "gateway_list_tools", "gateway_invoke",
     "hub_capability_list", "hub_capability_query"}
)
# hub-mcp's modes (spec 0024): read+loop-control when HUB_MCP_LOOP_API_URL turns the loop control tools on.
MODES = ("read-only", "read+loop-control")
ORIENT_SCHEMA = "hub-orient/v1"
ORIENT_BUDGET_BYTES = 6000
PROTOCOL_VERSION = "2025-06-18"
MAX_BODY_BYTES = 1024 * 1024
TIMEOUT_SECONDS = 30
STATS_KEYS = frozenset({"entities", "evidence", "facts", "active_facts", "superseded_facts", "by_trust"})


class CheckFailed(Exception):
    """One check's failure; its text is ours, never a server's body or a token."""


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Client:
    def __init__(self, origin: str, token: str | None, ca_bundle: str | None, timeout: float = TIMEOUT_SECONDS):
        self.origin = origin
        self.token = token
        self.timeout = timeout
        handlers: list = [_NoRedirect()]
        if origin.startswith("https://"):
            ctx = ssl.create_default_context(cafile=ca_bundle) if ca_bundle else ssl.create_default_context()
            handlers.append(urllib.request.HTTPSHandler(context=ctx))
        self.opener = urllib.request.build_opener(*handlers)
        self.protocol_version: str | None = None

    def request(self, method: str, path: str, body: dict | None = None, auth: bool = False):
        """(status, lower-cased headers, body bytes). Network errors become CheckFailed with the error's class only."""
        headers = {"Accept": "application/json, text/event-stream", "User-Agent": "hub-mcp-smoke"}
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode()
        if auth and self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        if auth and self.protocol_version:
            headers["MCP-Protocol-Version"] = self.protocol_version
        req = urllib.request.Request(self.origin + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(req, timeout=self.timeout) as resp:
                status, hdrs, raw = resp.status, resp.headers, resp.read(MAX_BODY_BYTES + 1)
        except urllib.error.HTTPError as exc:
            status, hdrs, raw = exc.code, exc.headers, exc.read(MAX_BODY_BYTES + 1)
            exc.close()
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            raise CheckFailed(f"request failed ({type(exc).__name__})") from None
        if len(raw) > MAX_BODY_BYTES:
            raise CheckFailed("response too large")
        return status, {k.lower(): v for k, v in hdrs.items()}, raw

    def rpc(self, path: str, method: str, params: dict | None, rpc_id: int | None) -> dict | None:
        msg: dict = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            msg["params"] = params
        if rpc_id is not None:
            msg["id"] = rpc_id
        status, headers, raw = self.request("POST", path, msg, auth=True)
        if rpc_id is None:  # a notification: 202 (or 200) and no answer to read
            if status not in (200, 202, 204):
                raise CheckFailed(f"{method}: HTTP {status}")
            return None
        if status != 200:
            raise CheckFailed(f"{method}: HTTP {status}")
        reply = _jsonrpc_reply(headers.get("content-type", ""), raw, rpc_id)
        if "error" in reply:
            code = reply["error"].get("code") if isinstance(reply["error"], dict) else None
            raise CheckFailed(f"{method}: JSON-RPC error {code}")
        result = reply.get("result")
        if not isinstance(result, dict):
            raise CheckFailed(f"{method}: no result object")
        return result


def _jsonrpc_reply(content_type: str, raw: bytes, rpc_id: int) -> dict:
    """The reply with id `rpc_id`, from a JSON body or a server-sent event stream."""
    try:
        if "text/event-stream" in content_type:
            messages = []
            for line in raw.decode("utf-8").splitlines():
                if line.startswith("data:"):
                    messages.append(json.loads(line[5:].strip()))
        else:
            parsed = json.loads(raw)
            messages = parsed if isinstance(parsed, list) else [parsed]
    except (ValueError, UnicodeDecodeError):
        raise CheckFailed("reply is not JSON") from None
    for m in messages:
        if isinstance(m, dict) and m.get("id") == rpc_id:
            return m
    raise CheckFailed("no JSON-RPC reply with our id")


def _json_body(raw: bytes) -> dict:
    try:
        body = json.loads(raw)
    except ValueError:
        raise CheckFailed("body is not JSON") from None
    if not isinstance(body, dict):
        raise CheckFailed("body is not a JSON object")
    return body


def _tool_payload(result: dict, name: str) -> tuple[dict, int]:
    """The tool's object and the UTF-8 size of the text the server sent for it."""
    if result.get("isError"):
        raise CheckFailed(f"{name}: tool error")
    text = "".join(c.get("text", "") for c in result.get("content") or [] if isinstance(c, dict) and c.get("type") == "text")
    payload = result.get("structuredContent")
    if not isinstance(payload, dict):
        try:
            payload = json.loads(text)
        except ValueError:
            raise CheckFailed(f"{name}: no structured answer") from None
    if set(payload) == {"result"} and isinstance(payload["result"], dict):
        payload = payload["result"]
    if not isinstance(payload, dict):
        raise CheckFailed(f"{name}: answer is not an object")
    return payload, len(text.encode("utf-8"))


# ---------- checks: each returns a short detail or raises CheckFailed ----------

def check_health(c: Client, mcp_path: str) -> str:
    status, _, raw = c.request("GET", "/healthz")
    if status != 200:
        raise CheckFailed(f"HTTP {status}")
    body = _json_body(raw)
    if body.get("status") != "ok" or body.get("mode") not in MODES:
        raise CheckFailed(f"not status ok, mode one of {', '.join(MODES)}")
    return f"ok, {body['mode']}"


def check_metadata(c: Client, mcp_path: str) -> str:
    status, _, raw = c.request("GET", METADATA_PATH)
    if status != 200:
        raise CheckFailed(f"HTTP {status}")
    body = _json_body(raw)
    servers = body.get("authorization_servers")
    if not isinstance(servers, list) or not servers or not all(isinstance(s, str) and s.startswith("https://") for s in servers):
        raise CheckFailed("authorization_servers is not a list of https URLs")
    resource = body.get("resource")
    if not isinstance(resource, str) or urlparse(resource).netloc.lower() != urlparse(c.origin).netloc.lower():
        raise CheckFailed("resource is not this server")
    if "header" not in (body.get("bearer_methods_supported") or []):
        raise CheckFailed("bearer_methods_supported lacks header")
    return f"{len(servers)} authorization server(s)"


def check_refuses_unauth(c: Client, mcp_path: str) -> str:
    init = {"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": _init_params()}
    status, headers, _ = c.request("POST", mcp_path, init, auth=False)
    challenge = headers.get("www-authenticate", "")
    if status != 401:
        raise CheckFailed(f"HTTP {status}, expected 401")
    if not challenge.lower().startswith("bearer"):
        raise CheckFailed("401 without a Bearer WWW-Authenticate")
    if "resource_metadata=" not in challenge:
        raise CheckFailed("401 challenge names no resource_metadata")
    return "401 with Bearer resource_metadata"


def _init_params() -> dict:
    return {"protocolVersion": PROTOCOL_VERSION, "capabilities": {}, "clientInfo": {"name": "hub-mcp-smoke", "version": "1"}}


def check_initialize(c: Client, mcp_path: str) -> str:
    result = c.rpc(mcp_path, "initialize", _init_params(), 1)
    info = result.get("serverInfo") or {}
    if info.get("name") != "hub-mcp":
        raise CheckFailed("serverInfo.name is not hub-mcp")
    c.protocol_version = result.get("protocolVersion") or PROTOCOL_VERSION
    c.rpc(mcp_path, "notifications/initialized", None, None)
    return f"protocol {c.protocol_version}"


def check_tools_list(c: Client, mcp_path: str) -> str:
    result = c.rpc(mcp_path, "tools/list", {}, 2)
    names = {t.get("name") for t in result.get("tools") or [] if isinstance(t, dict)}
    missing = EXPECTED_TOOLS - names
    if missing:
        raise CheckFailed(f"missing tools: {', '.join(sorted(missing))}")
    return f"{len(names)} tools"


def check_orient(c: Client, mcp_path: str) -> str:
    result = c.rpc(mcp_path, "tools/call", {"name": "hub_orient", "arguments": {}}, 3)
    payload, sent = _tool_payload(result, "hub_orient")
    if payload.get("schema_version") != ORIENT_SCHEMA:
        raise CheckFailed(f"schema_version is not {ORIENT_SCHEMA}")
    compact = len(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    if max(sent, compact) > ORIENT_BUDGET_BYTES:
        raise CheckFailed(f"{max(sent, compact)} bytes, over {ORIENT_BUDGET_BYTES}")
    return f"{ORIENT_SCHEMA}, {sent} bytes sent, {compact} compact"


def check_graph_stats(c: Client, mcp_path: str) -> str:
    result = c.rpc(mcp_path, "tools/call", {"name": "graph_stats", "arguments": {}}, 4)
    payload, _ = _tool_payload(result, "graph_stats")
    if payload.get("available") is False and isinstance(payload.get("reason"), str):
        return "available false (no graph configured or reachable)"
    if payload.get("available") is True and STATS_KEYS <= set(payload):
        return f"{payload['facts']} facts, {payload['active_facts']} active"
    raise CheckFailed("not a graph_stats answer")


# ---------- the run ----------

Check = Callable[[Client, str], str]


def run(c: Client, mcp_path: str, expect_oidc: bool, session: bool) -> list[dict]:
    plan: list[tuple[str, Check | None]] = [
        ("healthz", check_health),
        ("oauth_metadata", check_metadata if expect_oidc else None),
        ("mcp_refuses_unauth", check_refuses_unauth if expect_oidc else None),
        ("initialize", check_initialize if session else None),
        ("tools_list", check_tools_list if session else None),
        ("hub_orient", check_orient if session else None),
        ("graph_stats", check_graph_stats if session else None),
    ]
    steps = []
    session_broken = False
    for name, check in plan:
        if check is None:
            steps.append({"step": name, "result": "SKIP", "detail": "not requested"})
            continue
        if session_broken and name in ("tools_list", "hub_orient", "graph_stats"):
            steps.append({"step": name, "result": "FAIL", "detail": "initialize failed"})
            continue
        try:
            steps.append({"step": name, "result": "PASS", "detail": check(c, mcp_path)})
        except CheckFailed as exc:
            steps.append({"step": name, "result": "FAIL", "detail": str(exc)})
            session_broken = session_broken or name == "initialize"
    return steps


def _origin(url: str) -> tuple[str, str, str]:
    """(origin, host, mcp path) from --url, or ValueError."""
    p = urlparse(url)
    if p.scheme not in ("https", "http") or not p.hostname or p.username or p.password or p.query or p.fragment:
        raise ValueError("--url must be http(s)://host[:port][/path] with no user, query or fragment")
    if p.scheme == "http" and p.hostname not in LOOPBACK_HOSTS:
        raise ValueError("--url must be https, or http only on loopback")
    p.port  # noqa: B018  (raises ValueError on a bad port)
    return f"{p.scheme}://{p.netloc}", p.hostname, p.path.rstrip("/")


def parse_args(argv: list[str] | None):
    p = argparse.ArgumentParser(prog="python -m hub_mcp.smoke", description="Read-only smoke check of a hub-mcp server.")
    p.add_argument("--url", required=True, help="the server, e.g. https://mcp.<zone> (a /mcp path is optional)")
    p.add_argument("--path", default=None, help="the MCP endpoint's path (default: --url's path, else /mcp)")
    p.add_argument("--token-env", metavar="NAME", help="environment variable holding a bearer token (never pass a token itself)")
    p.add_argument("--ca-bundle", metavar="PATH", help="CA bundle for https, for a private CA")
    p.add_argument("--expect-oidc", action=argparse.BooleanOptionalAction, default=None,
                   help="check the OAuth metadata and that /mcp refuses without a token (default: on for https)")
    p.add_argument("--allow-unauth", action="store_true", help="run the MCP session without a token; loopback only")
    p.add_argument("--json", action="store_true", help="print the receipt as JSON")
    p.add_argument("--timeout", type=float, default=TIMEOUT_SECONDS)
    args = p.parse_args(argv)
    try:
        origin, host, url_path = _origin(args.url)
    except ValueError as exc:
        p.error(str(exc))
    args.origin = origin
    args.mcp_path = args.path or url_path or "/mcp"
    if not args.mcp_path.startswith("/"):
        p.error("--path must start with /")
    if args.expect_oidc is None:
        args.expect_oidc = origin.startswith("https://")
    if args.allow_unauth and host not in LOOPBACK_HOSTS:
        p.error("--allow-unauth is only allowed on a loopback --url")
    if args.allow_unauth and args.token_env:
        p.error("--allow-unauth and --token-env exclude each other")
    args.token = None
    if args.token_env:
        args.token = os.environ.get(args.token_env, "").strip()
        if not args.token:
            p.error(f"environment variable {args.token_env} is unset or empty")
    if args.ca_bundle and not os.path.isfile(args.ca_bundle):
        p.error("--ca-bundle does not point to a file")
    return args


def render(steps: list[dict], target: str, as_json: bool) -> str:
    verdict = "FAIL" if any(s["result"] == "FAIL" for s in steps) else "PASS"
    if as_json:
        return json.dumps({"target": target, "verdict": verdict, "steps": steps}, indent=2)
    width = max(len(s["step"]) for s in steps)
    lines = [f"hub-mcp smoke: {target}"]
    lines += [f"  {s['result']:<4}  {s['step']:<{width}}  {s['detail']}" for s in steps]
    lines.append(f"verdict: {verdict}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    client = Client(args.origin, args.token, args.ca_bundle, args.timeout)
    steps = run(client, args.mcp_path, args.expect_oidc, bool(args.token) or args.allow_unauth)
    print(render(steps, args.origin + args.mcp_path, args.json))
    return 1 if any(s["result"] == "FAIL" for s in steps) else 0


if __name__ == "__main__":
    sys.exit(main())
