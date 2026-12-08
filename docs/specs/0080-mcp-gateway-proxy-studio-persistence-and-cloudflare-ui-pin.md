---
id: SPEC-0080
kind: spec
title: The MCP gateway forwards to external MCP servers under its policy, /studio's dashboards are kept on the server, and the web app pins Cloudflare's endpoint
status: done
created: 2026-12-08
updated: 2026-12-08
accepted-evidence: "The owner's three production capabilities: real forwarding through hub-mcp's MCP gateway with zero server-side request forgery and refusal before any upstream call, /studio dashboards that follow the person from desk to desk and phone, and Cloudflare's endpoint pin enforced in the /connect form; and the stale tool count in the harness runbook fixed"
done-evidence: "This spec's pull request, feat/spec0080-mcp-gateway-proxy-studio-persistence"
supersedes: []
superseded-by:
---

# Spec 0080: MCP gateway forwarding, server-side /studio dashboards and the web's Cloudflare pin

## Context

- **The MCP gateway decided, but forwarded nothing.** Spec 0078 shipped `gateway_policy.py`, a default-deny policy for external MCP servers, and its read-only `gateway_policy_status`. Its own "Not in scope" left out the forwarding: hub-mcp could not list or call any external server's tool, so the policy decided nothing at run time.
- **/studio lived in one browser.** Spec 0076's dashboard workspace (pages of widget cards) is kept in `localStorage` only. A dashboard built on the work Mac is not on the home Mac or the phone.
- **The Cloudflare pin was server-side only.** Spec 0078 pins a `cloudflare` connector's endpoint to `https://api.cloudflare.com/client/v4` in loop-engine. The web app's `checkEndpointUrl` did not know the pin, so `/connect` sent a wrong endpoint (and saved its key to the vault first) before loop-engine refused it.
- **A stale runbook.** `docs/runbooks/connect-harnesses-to-hub-mcp.md` still said "twenty-nine tools", "eighteen read-only, eleven admin-gated" in its current-state lines.

## Approach

### 1. Forwarding through the MCP gateway (`services/mcp/src/hub_mcp/gateway_proxy.py`)

- **Where an upstream is.** The policy file gains an optional `servers` map: `{"<allowed server>": {"url": "https://..."}}`. `gateway_policy.parse` checks its shape only (a key of `allowed_servers`; `{url}` and nothing else; https or http with a host; no user, password, query or fragment; at most 2,048 characters). A policy without `servers` parses as before. An allowed server with no URL is `upstream_not_configured`.
- **What a pin covers.** `gateway_proxy.schema_sha256(tool_def)` is the sha256 of the canonical JSON (keys sorted, no spaces, UTF-8) of the upstream tool's `{name, description, inputSchema}` (an absent one as `null`). A pull request pins that digest as the rule's `schema_sha256`. A changed description is a drift, as a changed schema is: both are how a tool is poisoned. `gateway_policy.decide` still hashes what it is given, so spec 0078's callers are unchanged; the proxy gives it the whole definition.
- **One MCP session per call.** It is MCP Streamable HTTP. The gateway sends `initialize`, then the `notifications/initialized` notification, then `tools/list` (following `nextCursor`, at most 10 pages and 500 tools). For `gateway_invoke` only, it then sends `tools/call`. An answer may be JSON or `text/event-stream`. The upstream's `Mcp-Session-Id` is sent back only when it is 1 to 256 visible ASCII characters.
- **No server-side request forgery.**
  - The URL must be `https`.
  - The host is resolved once, and every address it resolves to must be global: not private, loopback, link-local (the cloud metadata address), shared (100.64/10), reserved, unspecified or multicast. An IPv4-mapped IPv6 address is judged as its IPv4 address.
  - The connection goes to that checked address. The TLS name and `Host` stay the URL's host, so a second DNS answer cannot move it.
  - No proxy is used, and no redirect is followed (a 3xx is `upstream_redirect_refused`).
  - Each request has a 10-second timeout, its answer read within it as a whole (a slowly dripped answer is `upstream_timeout`), and the whole session has 30 seconds.
  - At most 512 KiB is read from any answer (`upstream_too_large`).
  - The one exception is for tests: a `transport` passed by the caller may reach `http` on loopback. No tool can pass one.
- **Nothing of hub-mcp crosses.** A request carries only `Accept`, `Content-Type`, `User-Agent`, `MCP-Protocol-Version` and the upstream's own `Mcp-Session-Id`. It never carries the caller's OIDC token, the loop-engine token, `X-Central-Hub-Actor` or a cookie.
- **Nothing of the upstream leaks back.**
  - Every failure is a fixed reason: `upstream_unreachable`, `upstream_timeout`, `upstream_bad_response`, `upstream_error`, and so on.
  - A JSON-RPC error keeps only its numeric `code`.
  - A tool's result keeps only `content`, `structuredContent` and `isError`.
- **`gateway_list_tools(server)`**, read-only, for any signed-in caller:
  - It annotates every upstream tool with its live `schema_sha256` and its decision: `allow`, `approval_gated`, `tool_denied` or `schema_drift_refused`.
  - Only an `allow` tool is `callable`.
  - Only `allow` and `approval_gated` tools show their description and input schema, so an unvetted tool's text never reaches an agent. A denied or new tool shows its name and digest, for a pull request to pin.
  - A tool name outside the policy's alphabet is counted as `ignored`, not listed. A name the upstream lists twice is `schema_drift_refused`, since the upstream would choose which one runs.
  - It never sends `tools/call`.
- **`gateway_invoke(server, tool, arguments?)`**, admin only (`Admin only`, `HUB_MCP_ADMIN_GROUPS`):
  1. The caller, then the arguments: `server` and `tool` in the policy's alphabets, and `arguments` an object of at most 64 KiB as JSON.
  2. `policy_invalid`, `server_not_allowed` or `tool_denied` refuse with no upstream contact at all.
  3. Then the upstream's tools are listed. A pinned tool that is missing, listed twice, or whose live digest differs from the pin, is `schema_drift_refused`, answered with the live digest and the pinned one. An `approval_gated` tool is `approval_required`. Neither sends `tools/call`.
  4. Only an `allow` decision whose live digest equals the pin sends `tools/call`.
- The forwarding does not call loop-engine. The policy file is its opt-in, so it does not wait for `HUB_MCP_LOOP_API_URL`.

### 2. /studio's dashboards on the server (loop-engine and the web app)

- **The table.** `loop.studio_dashboards` in `sql/loop_schema.sql`, and `studio_dashboards` in the workbench SQLite file (`SqliteWorkbenchStore`), with the same columns: `id`, `name`, `payload_json`, `updated_by`, `created_at` and `updated_at`.
  - `id` is a slug and `name` is one line of at most 120 characters.
  - `payload_json` is the workspace as canonical JSON, at most 262,144 characters by the table's own CHECK.
  - It is configuration: replaced in place, deleted outright, guarded by no trigger.
  - `facts_loader` gets SELECT, INSERT, UPDATE and DELETE on it; `facts_reader` gets nothing.
  - `services/mcp/tests/loop_schema.sql` stays the same file below its two-line header.
- **The rules** (`services/loop-engine/src/loop_engine/studio_dashboards.py`):
  - A payload is an object whose `pages` is 1 to 12 page objects, each with a `cards` list of at most 40 objects.
  - It is at most 8 levels deep, and at most 256 KiB as UTF-8 (bytes, not characters).
  - No string in it, key or value, is shaped like a key (`looks_like_a_key`).
  - `put` creates or replaces one dashboard whole. The last write wins; `created_at` and the id never change.
  - At most 100 dashboards are kept.
  - `updated_by` is the request's `X-Central-Hub-Actor` (the web app's `web:<user>`), else `api`.
- **The routes** on `loop-engine serve`. A payload is never in a list, so a list stays small. A refusal names the rule, never the value.
  - `GET /workbench/studio/dashboards`: each dashboard's metadata and `payload_chars`.
  - `GET /workbench/studio/dashboards/<id>`: one dashboard with its payload.
  - `PUT /workbench/studio/dashboards/<id>`: 201 when created, 200 when replaced.
  - `DELETE /workbench/studio/dashboards/<id>`.
- **The web app's routes** (`src/app/api/v1/studio/dashboards/route.ts` and `[dashboardId]/route.ts`, `src/lib/studio-dashboards-control.ts`):
  - With loop control off, a read is 200 `{available: false, dashboards: []}` (or `dashboard: null`) and a change 503. Nothing is called.
  - Any signed-in caller may read.
  - A save or delete is an admin's, from this site, with `X-Central-Hub-Actor`.
  - The body is checked as loop-engine checks it.
  - The answer is rebuilt to the contract's fields; a row with anything shaped like a key is not passed on (502).
  - `call` gains an optional read cap, because loop-engine writes `\u` escapes and one dashboard's answer may be larger than the 256 KiB default.
  - `openapi/hub-api.yaml` and `src/lib/api-surface.ts` list the four operations.
- **The studio** (`DashboardStudio.tsx`, `src/lib/studio-dashboards.ts`):
  - The page passes `studioSync`: the server is offered with loop control on and a sign-in, and saving to an admin. It makes no call, and reads no cookie with loop control off.
  - After the first paint the studio reads the dashboard `main` once, and the server's copy replaces the browser's. An admin's change is saved there 800 ms after the last edit, but only once that read found the dashboard or found none (404): after a failed read the browser's older copy is never saved over the server's.
  - The browser's `localStorage` copy is always kept as well, so a failed save loses nothing.
  - A chip says where it is: "Saved to c1", "Saving to c1…", "Loading from c1…", "Local browser only", "Read from c1 · changes stay in this browser" (a viewer) or "Not saved to c1 · kept in this browser".

### 3. Cloudflare's endpoint pinned in the web app

- `src/lib/workbench-catalog.ts` restates loop-engine's `PINNED_CONNECTOR_ENDPOINTS` (`cloudflare`: `https://api.cloudflare.com/client/v4`). `pinnedEndpoint(kind, url)` answers one of three things:
  - the pinned URL, for https on 443 to that exact host with that path or none (a trailing `/` allowed);
  - null, for anything else;
  - undefined, for a kind that is not pinned.
- `checkEndpointUrl(v, secretRef, env, kind)` in `src/lib/workbench-control.ts` refuses a wrong one with loop-engine's sentence, and returns the pinned URL. `checkConnector` passes the body's kind.
- `/connect`'s connector form (`ConnectCapabilities.tsx`) asks `pinnedEndpointProblem` before anything else, so a wrong endpoint is refused in the browser. No key goes to the vault and no connector is sent.

### 4. The runbook

- `connect-harnesses-to-hub-mcp.md`'s current-state lines say thirty-seven tools: twenty-three read-only and fourteen admin-gated.
- The receipts are split by date. The 2026-12-06 loopback receipt keeps its 29 tools, labelled as that date's count.
- A 2026-12-08 receipt records step 1 against `mcp.<zone>` without a token: `healthz: ok, read+loop-control`, `oauth_metadata: 1 authorization server(s)`, `mcp_refuses_unauth: 401 with Bearer resource_metadata`, `verdict: PASS`.

### Tool count

hub-mcp registers 37 tools by default (39 with `HUB_MCP_PAPERCLIP_ENABLED=1`). 23 are read-only, `gateway_list_tools` among them, and 14 are admin-gated, `gateway_invoke` among them. The lists that restate the inventory change with it:

- `test_tool_inventory.py` and `smoke.EXPECTED_TOOLS`;
- the web app's `TOOLS`;
- the drawings that `docs/reference/images/build.py` counts from `server.py`.

## Rules

- No new package in any service. The forwarding is standard library only (`http.client`, `ssl`, `socket`, `ipaddress`).
- hub-mcp still never writes a database. Nothing it holds is sent to an external MCP server.
- No upstream text reaches an agent unless a pull request has pinned that tool's definition.
- A dashboard holds no key, checked on the web and again in loop-engine.

## Not in scope

- Sending an upstream's own credential. An external server that needs a key is not reachable yet; a later spec adds a secret reference to `servers.<name>`, resolved where loop-engine's keys are.
- Queuing an `approval_gated` external call in loop-engine's approval queue. It is refused as `approval_required` today.
- Holding the schema between `tools/list` and `tools/call`. Both are in one short session; an upstream that changes a tool between the two calls is not detected.
- Named dashboards in the studio's UI. The API keeps up to 100, and the studio uses one, `main`.
- Merging two desks' changes. The last save wins.

## Acceptance criteria

1. **Forwarding:** `services/mcp/tests/test_spec0080_gateway_proxy.py`, against a stub upstream MCP server on loopback, covers:
   - the digest over `{name, description, inputSchema}`;
   - every tool annotated with no unvetted text, every page listed and no `tools/call` on a list;
   - an event-stream answer;
   - an allowed pinned call with only its result kept;
   - denied, unlisted, no-policy, invalid-policy and other-server calls refused with zero upstream requests;
   - a rug pull (a changed schema or description, a missing tool, or one listed twice) refused with no `tools/call`, and `approval_required` refused with no `tools/call`;
   - a viewer refused, and bad arguments refused before any contact;
   - no `Authorization`, actor, cookie or loop-engine token in any upstream request;
   - a JSON-RPC error kept to its code;
   - the 512 KiB cap, a redirect, a garbled and a 500 answer as fixed reasons;
   - http, loopback, private, link-local, metadata, shared, mapped, multicast and a DNS answer that is private (or partly private) refused before any connect;
   - the default transport connecting only to the checked address, and stopping a slowly dripped answer at its deadline;
   - the tools themselves unable to reach loopback;
   - a bad `servers` map refusing the whole policy.
2. **The inventory:** `services/mcp/tests/test_tool_inventory.py` covers 37 tools, 23 read-only and 14 admin-gated, and `gateway_invoke` refused to a viewer. The other suites' counts follow.
3. **The dashboards' store and routes:** `services/loop-engine/tests/test_spec0080_studio_dashboards.py`, on SQLite and a real PostgreSQL 16, covers:
   - create, then replace whole, with `updated_by` from the actor (`web:…`, `mcp:…`, `api`);
   - the list with no payload, read, delete and 404;
   - bad bodies refused whole;
   - key-shaped strings refused in a value or a key, never echoed;
   - the 256 KiB cap in bytes, and the 100-dashboard cap;
   - the routes' 405, 404, 400, 401 and 503;
   - the log naming the route and never the id.

   `tests/test_loop_schema_pg.py` and `tests/test_checkpoint.py` cover the same columns in both stores.
4. **The web app:** `services/web/tests/spec0080.test.ts` covers:
   - the Cloudflare pin taken in its accepted forms and refused in eleven others;
   - other kinds untouched;
   - the route's sentence never naming the URL;
   - the form asking the pin before the vault or the save;
   - `/api/v1/studio/dashboards*` off with no call, reads for a viewer and writes for an admin with the actor;
   - every refusal before any call, and the payload rules;
   - loop-engine's 404 as the app's own sentence, and a row with a key refused;
   - the sync chip's states and the page's `studioSync`.
5. **No regression:** each service's full suite passes, and so do `scripts/check_docs.py`, `scripts/check-links.py` and `docs/reference/images/build.py --check`.

## Decision log

- 2026-12-08: The pin covers `{name, description, inputSchema}`, not the input schema alone. A tool can be poisoned through its description as well as its schema. `gateway_policy.decide` is unchanged and hashes what it is given; the proxy gives it the definition.
- 2026-12-08: The upstream URL lives in the policy file, under `servers`. It sits beside the rules a pull request already reviews, so allowing a server and naming where it is are one change.
- 2026-12-08: A DNS name is resolved once and the connection is pinned to that address. Checking the name and connecting by name again would let a second DNS answer reach a private address.
- 2026-12-08: A dashboard list carries no payload. Up to 100 payloads of 256 KiB would pass the web app's read cap; one dashboard at a time stays bounded.
- 2026-12-08: The studio keeps writing `localStorage` while it saves to the server. A phone with no signal, or a failed save, keeps its work, and the chip says so.
