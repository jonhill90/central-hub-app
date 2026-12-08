---
id: SPEC-0078
kind: spec
title: Rex's chat and approval tools in hub-mcp with the caller's identity, a Cloudflare platform connector, and the MCP gateway's default-deny policy
status: done
created: 2026-12-08
updated: 2026-12-08
accepted-evidence: "The owner's three backend and MCP capabilities: Rex, the phone and the web app sharing /chat's threads and the approval queue through hub-mcp, with no self-approval; Cloudflare as a real platform connector; and a default-deny policy engine for external MCP servers"
done-evidence: "This spec's pull request, feat/spec0078-rex-chat-mcp-cloudflare-gateway"
supersedes: []
superseded-by:
---

# Spec 0078: Rex chat and approval tools, a Cloudflare connector and the MCP gateway policy

## Context

Spec 0077 drew three things the backend could not yet do.

- **The Web · Phone · Rex channels strip on `/chat`.** Threads live only in loop-engine (spec 0043). The web app reads and writes them, but hub-mcp had no chat or approval tool, so Rex (a harness on hub-mcp) could not see a thread started on a phone, or decide a queued write.
- **Who did it.** hub-mcp called loop-engine with one shared bearer and no `X-Central-Hub-Actor`, so loop-engine recorded every change it made as `api`. `connector_approvals.approve()` also let the requester approve their own write.
- **Cloudflare.** `/connect`'s platform pillar listed Cloudflare as "catalog only", because loop-engine had no `cloudflare` connector kind (spec 0077's decision log).
- **The MCP Gateway.** Spec 0077's pillar 1 shows hub-mcp as the gateway, with a slot for external MCP servers behind "the same policy boundary". No such boundary existed in code.

## Approach

### 1. The caller, sent and recorded (loop-engine and hub-mcp)

- **hub-mcp** (`auth.py`): `BearerAuthMiddleware` keeps the verified caller's identity in a ContextVar beside its groups. The value is `mcp:` plus the token's `preferred_username`, else its `sub`. Every character outside loop-engine's actor alphabet (`A-Z a-z 0-9 . _ : @ -`) becomes `-`, and the result is cut to 128 characters, so it cannot fold or end a header.
- **hub-mcp** (`loop_control._call`): every call to `loop-engine serve` carries it as `X-Central-Hub-Actor`. No tool argument sets it. Over stdio or the unauthenticated loopback app there is no verified token, so no header is sent, and loop-engine records `api` as before.
- **The header's name.** loop-engine already reads `X-Central-Hub-Actor` (spec 0040), and the web app already sends it as `web:<user>`. This spec adds no second header.
- **loop-engine** (`workbench_chat.run_workbench_chat(actor=)`, `chat_threads.append_turn` and `append_prompt`): `POST /workbench/chat`'s actor is kept on the user message's `metadata.actor`. This covers a turn that was answered, refused, or queued for a harness. The column is the message's existing JSON metadata, so there is no schema change.
- **loop-engine** (`connector_approvals.Approvals.approve`): before its compare-and-set, an approver equal to the row's `requested_by` is refused with **403 `self_approval_forbidden`**, and the row stays pending. The two are compared without case and without a surface prefix (`web:`, `mcp:`, `cli:`, `rex:`, `agent:`), so a person who queues a write through hub-mcp (`mcp:alice`) cannot approve it on the web app (`web:alice`); the row keeps each actor as given.
  - The comparison is case-blind and needs both sides non-empty.
  - `api` counts like any other actor, so an unattributed caller cannot approve an unattributed request.
  - A row already decided is still 409 `approval_not_pending`, checked first.
  - A reject by the requester (a withdrawal) is allowed.

### 2. Five chat and approval tools in hub-mcp (`chat.py`)

Each tool is `loop_control._control`: off unless `HUB_MCP_LOOP_API_URL` is set, then the caller check, then the arguments (ValueError), then the request. All five need a caller in `HUB_MCP_ADMIN_GROUPS`, as the web app's `/chat` and approvals need an admin.

| Tool | loop-engine call | Kind |
|---|---|---|
| `chat_list_threads(agent_id?, include_archived=false, limit=50)` | `GET /workbench/chat/threads` | read-only, admins only |
| `chat_read_thread(thread_id)` | `GET /workbench/chat/threads/<id>` | read-only, admins only |
| `chat_send(message, agent_id?, thread_id?, model_id?)` | `GET` the thread (when `thread_id` is given), then `POST /workbench/chat` with a 120-second timeout | admin-gated write |
| `approval_list(status=pending, limit=50)` | `GET /workbench/approvals` | read-only, admins only |
| `approval_decide(approval_id, decision, note?)` | `POST /workbench/approvals/<id>/approve` or `/reject`, with a 30-second timeout | admin-gated write |

- **`chat_send` on a kept thread.** It sends the thread's conversation before the new message, so the agent answers in context. That is the newest 39 user and assistant turns that went through (never a system receipt), within loop-engine's 200,000 characters. The thread's agent answers unless `agent_id` names another; another agent's thread is loop-engine's 409 `thread_agent_mismatch`.
- **Refusal codes.** loop-engine's codes for these routes are passed on as `code`: `approval_not_pending`, `self_approval_forbidden`, `thread_not_found`, `thread_archived`, `thread_agent_mismatch`, `agent_not_found` and `harness_unavailable`.
- **No duplicate state.** Nothing is kept in hub-mcp. Only a `ct-…` or `apr-…` id crosses between surfaces, and no token does.

### 3. Cloudflare as a platform connector (`W10-CF-CONNECTOR`)

- **loop-engine:** `cloudflare` joins `CONNECTOR_KINDS`, both schemas' kind CHECK (SQLite, with `_allow_new_connector_kinds` making an older file again, and `sql/loop_schema.sql`, whose copy hub-mcp's tests keep) and `CONNECTOR_PROBE_PATHS` (`/user/tokens/verify`).
- **The probe.** Cloudflare answers a call with no `Authorization` header with 400, so for this kind alone (`PROBE_AUTH_STATUSES`) a keyless probe's 400 is `auth_required`. **[not tested]** against the live API.
- **The catalog** (`connector_cloudflare.py`, added to `connector_exec.CATALOG`):

  | Action | Call | Writes |
  |---|---|---|
  | `verify_token` | `GET /user/tokens/verify`: status and expiry, never the token's id | no |
  | `list_zones` | `GET /zones` (`name?`, `status?`, `limit` 1 to 50) | no |
  | `list_dns_records` | `GET /zones/{zone_id}/dns_records` (`type?`, `name?`, `limit`) | no |
  | `upsert_dns_record` | `POST /zones/{zone_id}/dns_records/batch`: `posts` makes a record, `puts` with `record_id` replaces one | yes |

  - The endpoint is pinned: `workbench.check_endpoint_url` takes the connector's kind and holds a `cloudflare` one to `https://api.cloudflare.com` (bare or `/client/v4`, stored as `https://api.cloudflare.com/client/v4`), refusing any other host, port, scheme or path, loopback and the egress proxy included, at save, at probe and at each call.
  - The token goes as `Authorization: Bearer` through `safe_request`, with an answer of at most 1 MiB. It is redacted from every answer and the change trail.
  - The batch route keeps every call GET or POST, the only methods `safe_request` sends to a public host.
  - A zone or record id is 32 lower-case hex digits. A record is A, AAAA, CNAME or TXT, with its content checked against its type, a TTL of 1 (auto) or 60 to 86,400, and `proxied` only for A, AAAA or CNAME.
  - The write is 403 `read_only_connector` on a `read_only` connector, and 202 `queued` on an `approval_gated` one.
- **Opaque ids in the queue.** The approval queue refuses any parameter that looks like a key, and a 32-hex Cloudflare id does. An `Action` now names its `ids`: parameters its builder has already checked as an upstream's opaque id. Only those skip the look-alike test, so a TXT record whose content looks like a key is still refused.
- **Reachability.** `api.cloudflare.com` on 443 is public HTTPS, so `reachability.c1_egress` already answers `reachable`. Both `reachability.py` and the web app's `c1-egress.ts` say so.
- **The web app:**
  - `cloudflare` is added to `workbench-control.ts`' `CONNECTOR_KINDS`, `workbench-catalog.ts`' `CONNECTOR_KIND_CHOICES` and labels, and a read-only quick-connect template (`https://api.cloudflare.com/client/v4`, `vault:connectors/cloudflare`).
  - It gets a Simple Icons 16.37.0 mark (`brand-icons.ts`, `brand_marks.json` and the provenance table).
  - `connector-pillars.ts` gives the Cloudflare entry its kind and template, so it is configurable and testable like the other seven. `/systems`' edge tile points at `/connect/systems`.

### 4. The MCP gateway's default-deny policy (`W10-MCP-GATEWAY`, `gateway_policy.py`)

A pure, standard-library engine.

- **The policy.** A pull request pins it as JSON in `HUB_MCP_GATEWAY_POLICY_FILE`: `version` 1, `allowed_servers`, and `tools`, a list of `{server, tool, rule, schema_sha256?}` with `rule` one of `allow`, `approval_gated` or `deny`.
- **JSON, not YAML.** JSON keeps the engine on the standard library, with no new package.
- **`decide(policy, server, tool, input_schema)`.** It checks in this order, and the first refusal wins:
  1. `server_not_allowed`
  2. `tool_denied`: the tool is unlisted, or its rule is `deny`.
  3. `schema_drift_refused`: the canonical-JSON sha256 of the tool's input schema differs from its pin, which stops a rug pull.
  4. `approval_required`
  5. `allowed`
- **`visible()`.** It filters an upstream's `tools/list` to the tools that are allowed or approval-gated and whose schema still matches its pin.
- **Fail closed.** With no file, everything is refused. A file that is unreadable, over 256 KiB, or breaks any rule is `policy_invalid` and refuses everything. Such rules include an `allow` or `approval_gated` tool without a pin, a rule for a server that is not allowed, a tool listed twice, or an unknown key. An upstream's `readOnlyHint` and `destructiveHint` are never read.
- **`gateway_policy_status`.** A read-only tool for any signed-in caller. It reports whether a policy is configured and valid, its sha256, and per server the allowed, gated, denied and pinned tool counts. It never names the file's path.

hub-mcp does not yet federate any external MCP server. This spec ships the decision point and its status, and the federation that calls `decide()` and `visible()` is a later spec.

### Tool count

hub-mcp registers 35 tools by default (37 with `HUB_MCP_PAPERCLIP_ENABLED=1`).

- **22 read-only.** Three of them, `chat_list_threads`, `chat_read_thread` and `approval_list`, also need an admin, and their descriptions name `HUB_MCP_ADMIN_GROUPS`.
- **13 admin-gated write tools.** Each description carries hub-mcp's `Admin only` marker.

The inventories that restate the list change with it: `test_tool_inventory.py`, `smoke.EXPECTED_TOOLS`, the web app's `TOOLS` and the drawings that `docs/reference/images/build.py` counts.

## Rules

- No new package in any service. The policy engine and the Cloudflare catalog are standard library only.
- No token crosses a surface. hub-mcp still never writes a database, and loop-engine holds the only upstream key, resolved at the call.
- The actor is only ever the verified token's. No tool takes an `actor` argument for these calls.
- `app.css`, `loops.css`, `studio.css`, `workspace-v2.css` and `LoopGraphSvg.tsx` are not touched, so spec 0079 can merge in parallel.

## Not in scope

- Federating an external MCP server through hub-mcp, and an `mcp_server` connector catalog in loop-engine.
- A `hub-approvers` group, or a check of the token's `azp` before `approval_decide`. The requester≠approver rule is enforced; the narrower group is a later choice.
- An actor column on `chat_threads`. Who created, renamed or archived a thread is not recorded, only who sent each message.
- A live call to Cloudflare's API. Every test uses a stub transport.

## Acceptance criteria

1. **The actor and no self-approval:**
   - `services/loop-engine/tests/test_spec0078_cloudflare_and_actor.py` covers the chat sender kept on `metadata.actor` (`web:…`, `mcp:…`, `api`, and 400 for a bad header);
   - the same file covers serve's 403 `self_approval_forbidden` with the row still pending, the requester's withdrawal, `api` refused against `api`, a case-blind match, and the same person on two surfaces (`mcp:alice` and `web:alice`) refused while `web:bob` may approve;
   - `services/mcp/tests/test_spec0078_chat_approvals_and_gateway.py` covers `actor_from_claims` (sanitised and cut), the header sent only for a verified caller, and an OIDC session's `X-Central-Hub-Actor` coming from the token.
2. **The five tools:** `services/mcp/tests/test_spec0078_chat_approvals_and_gateway.py` covers:
   - list and read;
   - `chat_send` sending the thread's turns first, without the system receipt;
   - a new thread, and 409 passed on as `code`;
   - bad arguments refused before any call;
   - all five refused to a viewer, and off without loop control;
   - an approval decided, a self-approval refused and a second decision refused.
3. **Cloudflare:** `services/loop-engine/tests/test_spec0078_cloudflare_and_actor.py` covers:
   - the kind, the catalog and the probe path (Cloudflare's 400 is `auth_required`, and only Cloudflare's);
   - `reachable` from c1, and an old SQLite file gaining the kind;
   - the reads with the Bearer token and nothing leaked;
   - bad parameters refused before a call;
   - the write refused on read-only and queued on approval-gated;
   - `posts` and `puts`, bad records refused, and only the declared ids passing the key test;
   - an endpoint other than `https://api.cloudflare.com/client/v4` (another host, loopback, http, a port or a path) refused at save, at update, and at a call on a row stored before the pin.
4. **The web app:** `services/web/tests/spec0078.test.ts` covers:
   - the kind in both lists;
   - the template the server's rules take;
   - `reachable`, and its brand mark;
   - pillar 2's Cloudflare entry, not connected until saved, then live with Test, and never "Catalog only";
   - the edge tile's callout;
   - hub-mcp's six new tools and the 35, 22 and 13 counts.

   `tests/spec0077.test.ts` changes only where it asserted that Cloudflare was catalog only, and the 29.
5. **The gateway policy:** `services/mcp/tests/test_spec0078_chat_approvals_and_gateway.py` covers:
   - the canonical hash, and the order of decisions (`server_not_allowed`, `tool_denied`, `schema_drift_refused`, `approval_required`, `allowed`);
   - `visible()` hiding new, changed and denied tools;
   - each malformed policy refused whole and then refusing everything as `policy_invalid`;
   - `gateway_policy_status` with and without a policy, never naming its path.
6. **No regression:** each service's full suite passes, and so do `scripts/check_docs.py`, `scripts/check-links.py` and `docs/reference/images/build.py --check`.

## Decision log

- 2026-12-08: The header stays `X-Central-Hub-Actor`. loop-engine and the web app already use it, and a second name would make two contracts for one fact.
- 2026-12-08: The three chat and approval reads are admin only, as on the web, because a transcript and the approval queue are an admin's. They carry no `Admin only` marker, which in hub-mcp means a control tool, so every count reads 22 read-only and 13 admin-gated.
- 2026-12-08: Cloudflare's write goes through the batch DNS route. `safe_request` sends only GET and POST to a public host, and widening it for one kind would widen it for all.
- 2026-12-08: An `Action` names its opaque-id parameters, rather than the queue loosening its look-alike-key test. The exception is narrow: one action, two parameters, each checked by its builder against 32 hex digits.
- 2026-12-08: The gateway policy is JSON, so the engine stays on the standard library. The architecture brief named a YAML file, which would need a parser package.
