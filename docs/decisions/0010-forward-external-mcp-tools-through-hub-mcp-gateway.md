---
id: D-0010
kind: adr
title: Forward external MCP servers through hub-mcp's default-deny pinned gateway
status: accepted
date: 2026-12-08
created: 2026-12-23
updated: 2026-12-23
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
accepted-evidence:
  approved-by: owner
  approved-at: 2026-12-08
  approved-commit: f4f62d087a6f2b83ee3d875cb3a88e7179a15114
  approval-ref: PR #86 (spec 0080)
  approval-names: "PR #86 (spec 0080) and commit f4f62d087a6f2b83ee3d875cb3a88e7179a15114"
  check: "merged on main in commit f4f62d0 (2026-12-08) with CI passing; promoted from spec 0080 to ADR on 2026-12-23"
  merged: "merged on main as f4f62d0 (2026-12-08T22:00:05Z)"
revisit-when: external MCP servers need per-upstream credentials or approval-queue dispatch beyond refusal, or forwarding moves to a standalone FOSS MCP gateway
---

# Forward external MCP servers through hub-mcp's default-deny pinned gateway

## Context and Problem Statement

Spec 0078 added `services/mcp/src/hub_mcp/gateway_policy.py` as a default-deny policy engine for external MCP servers, but left forwarding out of scope. Agents had no governed way to list or call external MCP tools through `hub-mcp` without risking server-side request forgery (SSRF), leaking hub credentials to third parties, or exposing agents to mutable upstream tool descriptions and schemas ("rug pulls").

## Decision Drivers

- **Single governed front door:** agents already authenticate to `hub-mcp`; external MCP calls should pass through one reviewed policy rather than unmanaged per-client configs.
- **Rug-pull protection:** an upstream server must not inject unvetted text or silently alter a tool's description or input schema after review.
- **Strict SSRF and credential isolation:** external calls must never reach private, loopback, link-local, or shared addresses and must never carry caller OIDC tokens, loop-engine tokens, actor headers, or cookies.
- **Zero new dependencies (`AGENTS.md` rule 6):** standard-library HTTP/TLS/DNS only, and `hub-mcp` remains database-write-free (platform D-0073).

## Considered Options

1. Implement Streamable-HTTP MCP forwarding inside `hub-mcp` (`services/mcp/src/hub_mcp/gateway_proxy.py`) governed by `gateway_policy.py`'s reviewed JSON policy file (`HUB_MCP_GATEWAY_POLICY_FILE`).
2. Let each agent harness connect directly to external MCP servers using local client configuration.
3. Deploy a separate third-party MCP gateway proxy container in front of `hub-mcp`.

## Decision Outcome

Chosen option: **1**. `hub-mcp` forwards external MCP calls through `services/mcp/src/hub_mcp/gateway_proxy.py` under `services/mcp/src/hub_mcp/gateway_policy.py` ([spec 0080](../specs/0080-mcp-gateway-proxy-studio-persistence-and-cloudflare-ui-pin.md), merged in PR #86 `f4f62d0`).

- **Policy and pinning:** `HUB_MCP_GATEWAY_POLICY_FILE` holds `allowed_servers`, per-tool rules (`allow`, `approval_gated`, `deny`), and optional `servers.<name>.url` entries. Missing or invalid policy files fail closed (`server_not_allowed` or `policy_invalid`). Each allowed or approval-gated tool is pinned by `schema_sha256` over canonical JSON `{name, description, inputSchema}` so both schema changes and description changes trigger `schema_drift_refused`.
- **Two tools in `services/mcp/src/hub_mcp/server.py`:**
  - `gateway_list_tools(server)` (read-only for signed-in callers): runs one Streamable-HTTP session (`initialize`, `notifications/initialized`, paginated `tools/list`), annotates every tool with its live digest and policy decision, and suppresses descriptions and input schemas for denied or unpinned tools. Never calls `tools/call`.
  - `gateway_invoke(server, tool, arguments?)` (admin-gated via `HUB_MCP_ADMIN_GROUPS`): refuses `policy_invalid`, `server_not_allowed`, and `tool_denied` with zero upstream contact; lists upstream tools and refuses `schema_drift_refused` or `approval_required` before any `tools/call`; forwards `tools/call` only on an `allow` decision whose live digest matches the pin.
- **Network and header isolation:** standard library only (`http.client`, `ssl`, `socket`, `ipaddress`). URLs must be `https` (loopback `http` is permitted only through an injected test `transport`); DNS is resolved once, every resolved address must be globally routable (rejecting private, loopback, link-local, shared, reserved, unspecified, multicast, and IPv4-mapped non-global addresses), and the socket connects directly to the checked address while preserving SNI and `Host`. No proxies, no redirects (`upstream_redirect_refused`), 10-second per-request / 30-second session timeouts, 512 KiB response cap, and 64 KiB argument cap. Only `Accept`, `Content-Type`, `User-Agent`, `MCP-Protocol-Version`, and a validated upstream `Mcp-Session-Id` leave `hub-mcp`.
- **Decoupled from `loop-engine`:** forwarding is opted into by `HUB_MCP_GATEWAY_POLICY_FILE` alone and does not require `HUB_MCP_LOOP_API_URL`.

Diagram: [the architecture page](../architecture.md) shows the `hub-mcp` gateway path to external MCP servers.

### Consequences

- Good: external MCP access is default-deny, PR-reviewed, pinned against description and schema drift, and isolated from hub credentials and private networks with zero added dependencies.
- Good: `hub-mcp` still never writes a database.
- Bad: external servers requiring per-server authentication are not reachable until a later spec wires secret references, and `approval_gated` external tools return `approval_required` instead of queuing in `loop-engine`'s approval queue.
- Bad: an upstream that swaps a tool definition between `tools/list` and `tools/call` within the same short session is not detected until protocol-level pinning exists.

### Confirmation

- Unit and stub-server tests in `services/mcp/tests/test_spec0080_gateway_proxy.py` and `services/mcp/tests/test_tool_inventory.py` run in CI's `hub-mcp` job.
- Deployment status (platform D-0074): built and merged on `main` (`f4f62d0`). On `c1`, live external forwarding stays inactive until a reviewed policy file is mounted at `HUB_MCP_GATEWAY_POLICY_FILE`.

### Exit path

Unset `HUB_MCP_GATEWAY_POLICY_FILE` to disable all external forwarding immediately (fail-closed `server_not_allowed`). To replace the gateway with a standalone FOSS MCP proxy, remove `services/mcp/src/hub_mcp/gateway_proxy.py`, drop `gateway_list_tools` and `gateway_invoke` from `services/mcp/src/hub_mcp/server.py`, and move the JSON policy file to the replacement proxy; no database table or `loop-engine` state depends on the gateway.

## Pros and Cons of the Options

### Option 1: In-process standard-library gateway inside `hub-mcp`

- Good: zero new runtime services or dependencies, reuses `hub-mcp`'s OIDC/admin auth, and enforces SSRF + schema pinning before any upstream text reaches an agent.
- Bad: shares `hub-mcp`'s process budget and requires a follow-up spec for authenticated upstreams and queued approvals.

### Option 2: Direct per-harness external MCP connections

- Good: no gateway code to maintain in `hub-mcp`.
- Bad: bypasses central policy review, loses schema pinning, and duplicates allowlists across every client harness.

### Option 3: Standalone third-party MCP gateway container

- Good: isolates upstream I/O in a separate pod.
- Bad: adds another service, image pin, NetworkPolicy, and license/maintenance surface for a small standard-library forwarding seam.

## More Information

- Related: [spec 0080](../specs/0080-mcp-gateway-proxy-studio-persistence-and-cloudflare-ui-pin.md), [spec 0078](../specs/0078-rex-chat-mcp-tools-cloudflare-connector-and-mcp-gateway-policy.md), [D-0009](0009-adopt-several-services-layout-and-host-hub-mcp.md), [hub-mcp's README](../../services/mcp/README.md).
- Spec 0080 also added server-side `/studio` dashboard persistence in `loop.studio_dashboards` (`services/loop-engine/src/loop_engine/studio_dashboards.py`, `services/web/src/lib/studio-dashboards-control.ts`) and web-side Cloudflare endpoint pinning (`services/web/src/lib/workbench-catalog.ts`).
