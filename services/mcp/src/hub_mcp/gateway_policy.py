"""The MCP gateway's policy: default deny for every external MCP server and tool (spec 0078, W10-MCP-GATEWAY).
Standard library only.

hub-mcp is the single front door for agents (platform D-0009). Before it lists or forwards any tool of an *external*
MCP server, that tool must pass this policy, which a pull request pins in a JSON file named by
HUB_MCP_GATEWAY_POLICY_FILE:

    {
      "version": 1,
      "allowed_servers": ["docs"],
      "tools": [
        {"server": "docs", "tool": "search", "rule": "allow", "schema_sha256": "<64 hex>"},
        {"server": "docs", "tool": "publish", "rule": "approval_gated", "schema_sha256": "<64 hex>"},
        {"server": "docs", "tool": "delete_all", "rule": "deny"}
      ],
      "servers": {"docs": {"url": "https://mcp.docs.example/mcp"}}
    }

`servers` is optional (spec 0080): it names the Streamable-HTTP URL hub-mcp's gateway (gateway_proxy.py) forwards an
allowed server's calls to. Each key is one of `allowed_servers`, each value `{url}` and nothing else, the URL `https` or
`http` with a host, no user, password, query or fragment, at most URL_MAX characters; whether its address may be
reached is decided at call time, by gateway_proxy.py, never here.

`decide(policy, server, tool, input_schema)` answers one `Decision`, checked in this order, the first refusal winning:

1. `server_not_allowed`: the server is not in `allowed_servers`;
2. `tool_denied`: the tool is not listed for its server, or its rule is `deny`;
3. `schema_drift_refused`: the tool's schema, as the upstream lists it now, does not hash to its pinned
   `schema_sha256` (the canonical JSON: keys sorted, no spaces, UTF-8). A tool that changes behind the same name (a
   "rug pull") is refused until a pull request pins the new schema. The gateway (spec 0080, gateway_proxy.py) hashes
   the tool's whole definition, `{name, description, inputSchema}`, so a changed description is a drift as well;
4. `approval_required`: the rule is `approval_gated`, so the call is not run now but queued for a person (loop-engine's
   approval queue, the same one connector writes use);
5. otherwise `allowed`.

Fail closed throughout: with no policy file every external tool is refused (`server_not_allowed`); a file that cannot be
read, is over POLICY_MAX bytes, is not this shape, names a server it does not allow, lists a tool twice, or pins an
`allow` or `approval_gated` tool without a `schema_sha256`, is `policy_invalid` and refuses everything as well. An
upstream's own annotations (`readOnlyHint`, `destructiveHint`) are never read: the pinned rule decides.

`status()` is the read-only `gateway_policy_status` tool's answer: whether a policy is configured and valid, its
sha256, and per server the allowed, gated and denied tool counts and how many tools are pinned. It never names the
file's path.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import urllib.parse
from dataclasses import dataclass, field
from typing import Any, Mapping

POLICY_FILE_ENV = "HUB_MCP_GATEWAY_POLICY_FILE"
POLICY_MAX = 256 * 1024
VERSION = 1
SERVER = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
TOOL = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}")
SHA256 = re.compile(r"[0-9a-f]{64}")
RULES = ("allow", "approval_gated", "deny")
TOOLS_MAX = 1000
URL_MAX = 2048

ALLOWED = "allowed"
SERVER_NOT_ALLOWED = "server_not_allowed"
TOOL_DENIED = "tool_denied"
SCHEMA_DRIFT = "schema_drift_refused"
APPROVAL_REQUIRED = "approval_required"
POLICY_INVALID = "policy_invalid"
NOT_CONFIGURED = "gateway_policy_not_configured"
REASONS = (ALLOWED, SERVER_NOT_ALLOWED, TOOL_DENIED, SCHEMA_DRIFT, APPROVAL_REQUIRED, POLICY_INVALID)


class PolicyError(ValueError):
    """A policy that is not the documented shape: refused whole, never half-applied."""


@dataclass(frozen=True)
class Rule:
    server: str
    tool: str
    rule: str
    schema_sha256: str | None


@dataclass(frozen=True)
class Policy:
    allowed_servers: frozenset[str]
    rules: Mapping[tuple[str, str], Rule]
    sha256: str
    urls: Mapping[str, str] = field(default_factory=dict)  # spec 0080: an allowed server's Streamable-HTTP URL


@dataclass(frozen=True)
class Decision:
    allowed: bool
    reason: str
    rule: str | None = None

    def as_dict(self) -> dict:
        return {"allowed": self.allowed, "reason": self.reason, "rule": self.rule}


def schema_sha256(schema: Any) -> str:
    """The sha256 of a tool's input schema as canonical JSON: keys sorted, no spaces, UTF-8."""
    text = json.dumps(schema, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def parse(data: bytes) -> Policy:
    """A policy from the file's bytes, or PolicyError naming the rule it breaks (never a value from the file)."""
    if len(data) > POLICY_MAX:
        raise PolicyError(f"the policy is at most {POLICY_MAX} bytes")
    try:
        raw = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise PolicyError("the policy is UTF-8 JSON") from None
    if not isinstance(raw, dict) or not {"version", "allowed_servers", "tools"} <= set(raw) <= {
            "version", "allowed_servers", "tools", "servers"}:
        raise PolicyError("the policy is an object of version, allowed_servers, tools and servers?, and nothing else")
    if raw["version"] != VERSION or isinstance(raw["version"], bool):
        raise PolicyError(f"version is {VERSION}")
    servers = raw["allowed_servers"]
    if not isinstance(servers, list) or not all(isinstance(s, str) and SERVER.fullmatch(s) for s in servers):
        raise PolicyError("allowed_servers is a list of server names: 1 to 64 lower-case letters, digits, '_' or '-'")
    if len(set(servers)) != len(servers):
        raise PolicyError("allowed_servers names each server once")
    tools = raw["tools"]
    if not isinstance(tools, list) or len(tools) > TOOLS_MAX:
        raise PolicyError(f"tools is a list of at most {TOOLS_MAX} rules")
    rules: dict[tuple[str, str], Rule] = {}
    for entry in tools:
        if not isinstance(entry, dict) or not {"server", "tool", "rule"} <= set(entry) <= {"server", "tool", "rule",
                                                                                              "schema_sha256"}:
            raise PolicyError("a tool rule is {server, tool, rule, schema_sha256?} and nothing else")
        server, tool, rule, pin = entry["server"], entry["tool"], entry["rule"], entry.get("schema_sha256")
        if not isinstance(server, str) or server not in servers:
            raise PolicyError("a tool rule's server is one of allowed_servers")
        if not isinstance(tool, str) or not TOOL.fullmatch(tool):
            raise PolicyError("a tool rule's tool is 1 to 128 letters, digits, '_', '.' or '-'")
        if rule not in RULES:
            raise PolicyError(f"a tool rule's rule is one of {', '.join(RULES)}")
        if pin is not None and (not isinstance(pin, str) or not SHA256.fullmatch(pin)):
            raise PolicyError("schema_sha256 is 64 lower-case hex digits")
        if rule != "deny" and pin is None:
            raise PolicyError("an allow or approval_gated tool pins its schema_sha256")
        if (server, tool) in rules:
            raise PolicyError("a tool is listed once per server")
        rules[(server, tool)] = Rule(server, tool, rule, pin)
    return Policy(frozenset(servers), rules, hashlib.sha256(data).hexdigest(), _urls(raw.get("servers", {}), servers))


def _urls(raw: Any, servers: list[str]) -> dict[str, str]:
    """The optional `servers` map (spec 0080): allowed server -> its URL's shape checked; reachability is not."""
    if not isinstance(raw, dict):
        raise PolicyError("servers is an object of allowed server -> {url}")
    urls: dict[str, str] = {}
    for name, entry in raw.items():
        if name not in servers:
            raise PolicyError("a servers entry names one of allowed_servers")
        if not isinstance(entry, dict) or set(entry) != {"url"} or not isinstance(entry["url"], str):
            raise PolicyError("a servers entry is {url} and nothing else")
        url = entry["url"]
        try:
            p = urllib.parse.urlsplit(url)
            p.port  # noqa: B018 - raises ValueError for a bad port
        except ValueError:
            raise PolicyError("a server's url is a valid URL") from None
        if (len(url) > URL_MAX or p.scheme not in ("https", "http") or not p.hostname or p.username is not None
                or p.password is not None or p.query or p.fragment or any(c.isspace() for c in url)):
            raise PolicyError(f"a server's url is https (or http) with a host, no user, password, query or fragment, "
                              f"at most {URL_MAX} characters")
        urls[name] = url
    return urls


def load(environ: Mapping[str, str] | None = None) -> Policy | None:
    """The policy HUB_MCP_GATEWAY_POLICY_FILE names, None when it names none, or PolicyError (unreadable or invalid)."""
    env = os.environ if environ is None else environ
    path = str(env.get(POLICY_FILE_ENV, "") or "").strip()
    if not path:
        return None
    try:
        with open(path, "rb") as fh:
            data = fh.read(POLICY_MAX + 1)
    except OSError:
        raise PolicyError("the policy file cannot be read") from None
    return parse(data)


def decide(policy: Policy | None, server: str, tool: str, input_schema: Any) -> Decision:
    """Whether one external tool may be listed and called (the module says in what order); default deny."""
    if policy is None or server not in policy.allowed_servers:
        return Decision(False, SERVER_NOT_ALLOWED)
    rule = policy.rules.get((server, tool))
    if rule is None or rule.rule == "deny":
        return Decision(False, TOOL_DENIED, None if rule is None else rule.rule)
    if schema_sha256(input_schema) != rule.schema_sha256:
        return Decision(False, SCHEMA_DRIFT, rule.rule)
    if rule.rule == "approval_gated":
        return Decision(False, APPROVAL_REQUIRED, rule.rule)
    return Decision(True, ALLOWED, rule.rule)


def check(server: str, tool: str, input_schema: Any, environ: Mapping[str, str] | None = None) -> Decision:
    """decide() against the configured policy; an unreadable or invalid one refuses everything (policy_invalid)."""
    try:
        policy = load(environ)
    except PolicyError:
        return Decision(False, POLICY_INVALID)
    return decide(policy, server, tool, input_schema)


def visible(policy: Policy | None, server: str, tools: list[Mapping[str, Any]]) -> list[Mapping[str, Any]]:
    """The upstream tools a client may see in tools/list: those allowed or approval-gated whose schema still matches its
    pin. A new tool, or one whose schema changed, stays hidden until a pull request pins it."""
    return [t for t in tools if isinstance(t, Mapping) and isinstance(t.get("name"), str)
            and decide(policy, server, t["name"], t.get("inputSchema")).reason in (ALLOWED, APPROVAL_REQUIRED)]


def status(environ: Mapping[str, str] | None = None) -> dict:
    """The gateway_policy_status tool's answer: the policy's state and, per allowed server, its tool counts."""
    base = {"available": True, "default": "deny", "reasons": list(REASONS)}
    try:
        policy = load(environ)
    except PolicyError as exc:
        return {**base, "configured": True, "valid": False, "reason": POLICY_INVALID, "detail": str(exc),
                "servers": [], "totals": _totals([])}
    if policy is None:
        return {**base, "configured": False, "valid": True, "reason": NOT_CONFIGURED, "servers": [],
                "totals": _totals([])}
    servers = []
    for name in sorted(policy.allowed_servers):
        rules = [r for r in policy.rules.values() if r.server == name]
        servers.append({"server": name, "tools_allowed": sum(r.rule == "allow" for r in rules),
                        "tools_approval_gated": sum(r.rule == "approval_gated" for r in rules),
                        "tools_denied": sum(r.rule == "deny" for r in rules),
                        "tools_pinned": sum(r.schema_sha256 is not None for r in rules)})
    return {**base, "configured": True, "valid": True, "policy_sha256": policy.sha256, "servers": servers,
            "totals": _totals(servers)}


def _totals(servers: list[dict]) -> dict:
    keys = ("tools_allowed", "tools_approval_gated", "tools_denied", "tools_pinned")
    return {"servers": len(servers), **{k: sum(s[k] for s in servers) for k in keys}}


__all__ = ["Decision", "Policy", "PolicyError", "REASONS", "check", "decide", "load", "parse", "schema_sha256",
           "status", "visible"]
