---
id: RB-connect-harnesses-to-hub-mcp
kind: runbook
title: Connect a harness to hub-mcp
status: draft
created: 2026-12-02
updated: 2026-12-05
mode: manual
trigger: a new agent front end (CLI, editor, desktop or chat client, or an agent harness) should read the hub, or a connected one seems blind
runner: the owner, on the machine the front end runs on
outcome: the front end lists hub-mcp's twenty-nine tools, calls hub_orient first, and passes the FE-READ-PROOF checklist
needs: a tailnet connection to the hub; a checkout of this repository with uv 0.10.10 and Python 3.11 or later (for the smoke check); an account in the realm's lab-admins or lab-viewers group; the front end itself
private-values: [the DNS zone, written <zone>; the Keycloak realm, written <realm>]
files: [services/mcp/src/hub_mcp/smoke.py, services/mcp/src/hub_mcp/auth.py, services/mcp/README.md, docs/specs/0018-mcp-oauth-discovery-and-smoke-client.md]
last-tested: "not yet replayed against mcp.<zone>; the smoke client was run on 2026-12-02 against a loopback hub-mcp (builder lane, macOS, uv 0.10.10, Python 3.14), and its OIDC path only in tests/test_oauth_metadata_and_smoke.py"
superseded-by:
---

# Connect a harness to hub-mcp

`hub-mcp` ([its README](../../services/mcp/README.md)) is served on c1 at `https://mcp.<zone>/mcp`, reachable from the tailnet only, over streamable HTTP, and refuses any request without a token from the realm's `hub-mcp` client. Since [spec 0018](../specs/0018-mcp-oauth-discovery-and-smoke-client.md) its `401` names its OAuth metadata, so a client that follows the MCP authorization spec can find the realm and sign in by itself. This page connects each front end in use, then proves it can see the hub.

`<zone>` and `<realm>` stand for the real DNS zone and Keycloak realm, which are not written in this public repository ([AGENTS.md](../../AGENTS.md) rule 3). Where a step is marked `[not tested]`, the configuration follows that client's documentation but has not been replayed against `mcp.<zone>`; the FE-READ-PROOF checklist (step 9) is what proves it.

Two ways to sign in, for every client:

- **OAuth (preferred):** the client reads the `401`, fetches `https://mcp.<zone>/.well-known/oauth-protected-resource/mcp`, signs in at `https://sso.<zone>/realms/<realm>` with PKCE in a browser, and refreshes the token itself. Most clients first try to register themselves at the realm (dynamic client registration), which the realm refuses for anonymous callers; give the client the client ID `hub-mcp` where it takes one.
- **Bearer header:** the client sends `Authorization: Bearer <token>` from an environment variable. The token comes from step 1's device sign-in and expires after the realm's access token lifespan (often minutes), so this suits a smoke check or a short session, not a day's work.

Never paste a token into a command line, a config file kept in git, or a chat; each config below reads it from `HUB_MCP_TOKEN` at run time.

## Prerequisites

- The machine is on the tailnet, and the name resolves: `python3 -c "import socket; print(socket.getaddrinfo('mcp.<zone>', 443)[0][4][0])"` prints an address, not an error.
- The realm has a public client `hub-mcp` with standard flow (PKCE `S256`) on, redirect URIs on loopback (`http://127.0.0.1/*`, `http://localhost/*`) for the CLIs, and, for step 1's token, the OAuth 2.0 device authorization grant on. Its tokens carry `azp` `hub-mcp` and a `groups` claim. How the realm is set up is in the platform repository's runbooks, `jonhill90/central-hub`, not here.
- Your account is in `lab-admins` or `lab-viewers`; otherwise every call is `403`.
- A checkout of this repository; step 1's commands run from its root.

## Steps

1. Check the server from outside, before any front end.
   ```
   (
     set -e
     cd services/mcp
     uv run python -m hub_mcp.smoke --url https://mcp.<zone>
   )
   ```
   why: the smoke client ([spec 0018](../specs/0018-mcp-oauth-discovery-and-smoke-client.md)) proves the server is up, read-only, names its sign-in, and refuses a request without a token, so a later failure is the front end's, not the server's. Add `--ca-bundle <path>` if `mcp.<zone>`'s certificate is from a private CA your system does not trust.
   expect: `PASS` for `healthz`, `oauth_metadata` and `mcp_refuses_unauth`, `SKIP` for the four session steps, `verdict: PASS`, exit 0.

   Then, to check the tools too, get a token with the device grant and run it again with `--token-env`. This block is not in a subshell, because the token must stay exported for the front ends below. The function asks the realm for a device code, prints the sign-in link on stderr, waits for you to sign in, and prints only the access token, which goes straight into the variable:
   ```
   hub_mcp_token() (
     set -e
     sso="https://sso.<zone>/realms/<realm>/protocol/openid-connect"
     dev=$(curl -sf -d client_id=hub-mcp -d scope=openid "$sso/auth/device")
     code=$(printf %s "$dev" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["device_code"]); print("sign in at:", d["verification_uri_complete"], file=sys.stderr)')
     for i in $(seq 60); do
       sleep 5
       tok=$(curl -s -d client_id=hub-mcp -d grant_type=urn:ietf:params:oauth:grant-type:device_code -d device_code="$code" "$sso/token" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("access_token", ""))')
       if [ -n "$tok" ]; then printf %s "$tok"; exit 0; fi
     done
     exit 1
   )
   export HUB_MCP_TOKEN="$(hub_mcp_token)"
   (cd services/mcp && uv run python -m hub_mcp.smoke --url https://mcp.<zone> --token-env HUB_MCP_TOKEN)
   ```
   why: the full run proves your account's token is accepted and the twenty-nine tools are listed (eighteen read-only, eleven admin-gated; the four loop control tools of [spec 0024](../specs/0024-hub-mcp-loop-control-tools.md) and `loop_graphs` of [spec 0026](../specs/0026-loop-graph-catalog-and-discovery.md) answer `available: false` unless the server turns them on; the four only for admins, `loop_graphs` for any signed-in caller), `hub_orient` within its 6,000-byte budget. The token is never on a command line or printed. `[not tested]` against the realm.
   expect: seven `PASS` lines and `verdict: PASS`. `initialize` failing with `HTTP 403` means your account has no allowed group; with `HTTP 401`, the token expired or is from another client.

2. **Claude Code.**
   ```
   claude mcp add --transport http --scope user --client-id hub-mcp hub-mcp https://mcp.<zone>/mcp
   ```
   Then, in a session, `/mcp`, pick `hub-mcp`, and choose to authenticate; a browser opens the realm's sign-in.
   why: Claude Code follows the `401`'s `resource_metadata` to the realm and keeps and refreshes the token itself. `--client-id` skips dynamic registration; if your version has no `--client-id`, use the header form below. `[not tested]`.
   Header form, in a project's `.mcp.json` that is not committed, with the token from step 1 exported before `claude` starts (Claude Code expands `${VAR}` in `.mcp.json`):
   ```json
   {"mcpServers": {"hub-mcp": {"type": "http", "url": "https://mcp.<zone>/mcp", "headers": {"Authorization": "Bearer ${HUB_MCP_TOKEN}"}}}}
   ```
   expect: `claude mcp list` shows `hub-mcp` connected; `/mcp` lists 9 tools (7 on a server older than [spec 0021](../specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md)). First prompt: `Call the hub_orient tool from hub-mcp and summarise it in five lines.`

3. **Codex CLI.** In `~/.codex/config.toml`:
   ```toml
   [mcp_servers.hub_mcp]
   url = "https://mcp.<zone>/mcp"
   bearer_token_env_var = "HUB_MCP_TOKEN"
   ```
   why: Codex reads the token from the named variable on each start, so the file holds no secret. For OAuth instead, leave out `bearer_token_env_var` and run `codex mcp login hub_mcp`, which uses the `401`'s metadata; it needs dynamic registration, so with the realm refusing it, keep the header form. `[not tested]`.
   expect: `codex mcp list` shows `hub_mcp`; in a session, `/mcp` lists its 29 tools, and the first prompt is the same as for Claude Code.

4. **Claude Desktop.** Desktop's own "custom connectors" are reached from Anthropic's cloud, not from your machine, so they cannot reach a tailnet-only `mcp.<zone>` (see step 8). Use a local stdio bridge instead, in `claude_desktop_config.json` (Settings, Developer, Edit Config):
   ```json
   {"mcpServers": {"hub-mcp": {"command": "npx", "args": ["-y", "mcp-remote@<pinned version>", "https://mcp.<zone>/mcp", "--static-oauth-client-info", "{\"client_id\":\"hub-mcp\"}"]}}}
   ```
   why: `mcp-remote` (MIT, third party, runs on your machine only and is no part of this repository) speaks stdio to Desktop and streamable HTTP with OAuth to `hub-mcp`, from your machine on the tailnet. Pin a version at least 14 days old, as for any part here. `[not tested]`.
   expect: after a restart, Desktop's tools menu shows `hub-mcp` with 29 tools; a browser opens the realm's sign-in on first use.

5. **GitHub Copilot in VS Code, and the Copilot CLI.** VS Code, in the workspace's `.vscode/mcp.json` (or the user profile's `mcp.json`):
   ```json
   {
     "servers": {"hub-mcp": {"type": "http", "url": "https://mcp.<zone>/mcp"}}
   }
   ```
   why: VS Code follows the `401` to the realm; when dynamic registration is refused it asks for a client ID: enter `hub-mcp`. For the header form, add `"headers": {"Authorization": "Bearer ${input:hub-mcp-token}"}` and an `"inputs"` entry `{"type": "promptString", "id": "hub-mcp-token", "description": "hub-mcp token", "password": true}`, so the token is asked for, not written. `[not tested]`.
   Copilot CLI: `/mcp add` in a session, type `HTTP`, URL `https://mcp.<zone>/mcp`, and a header `Authorization: Bearer ${HUB_MCP_TOKEN}`; it is saved in `~/.copilot/mcp-config.json`. `[not tested]`.
   expect: VS Code's `MCP: List Servers` shows `hub-mcp` running with 29 tools; in the Copilot CLI, `/mcp` shows it connected.

6. **Antigravity.** In its MCP settings (Manage MCP Servers, View raw config), add:
   ```json
   {"mcpServers": {"hub-mcp": {"serverUrl": "https://mcp.<zone>/mcp", "headers": {"Authorization": "Bearer <token>"}}}}
   ```
   why: Antigravity's raw config takes a remote server by `serverUrl`; whether it expands environment variables in headers or signs in by OAuth was not checked, so the header holds a token pasted from step 1, which then sits in that file until it expires: keep the file out of git and remove the token after use. If that is not acceptable, use the stdio bridge of step 4 (`"command": "npx", "args": [...]`) instead. `[not tested]`.
   expect: the server shows 29 tools in Antigravity's MCP panel.

7. **Pi, OpenClaw, Hermes, Paperclip, Rex, and any other harness.** Whatever its config looks like, the contract is:
   - Transport: MCP streamable HTTP, `POST https://mcp.<zone>/mcp`, `Content-Type: application/json`, `Accept: application/json, text/event-stream`. The server is stateless and answers JSON (no session ID to keep); send `MCP-Protocol-Version` after `initialize`.
   - Sign-in: on `401`, read `resource_metadata` from `WWW-Authenticate`, fetch it, sign in at its `authorization_servers[0]` with the authorization code flow and PKCE `S256`, client ID `hub-mcp`, redirect on loopback, and send `Authorization: Bearer <access token>`; refresh before it expires. Or take a token from the environment as in step 1.
   - Boot: the first tool call of every session is `hub_orient` with no arguments; its answer (at most 6,000 bytes, [spec 0017](../specs/0017-hub-mcp-orient-tool.md)) goes into the session's context before the first real step. A part that says `available: false` is a fact to report, not an error.
   - Read-only: every tool reads; none changes anything.
   why: the same contract for every harness means one checklist (step 9) proves any of them, and the harness's own config is the only part that differs. `[not tested]` for each of these harnesses.
   expect: the harness's own tool list shows the 29 tools.

8. **Cloud clients: claude.ai and Claude Projects.** Not possible yet. Their custom connectors call the MCP server from Anthropic's cloud, which is not on the tailnet, so `mcp.<zone>` is unreachable for them. They need a public HTTPS edge for `hub-mcp` (Gate 3 of the platform's plan: a Caddy edge on a public server), which does not exist yet. Until it does, there are no steps here; do not expose `hub-mcp` by any other means.
   why: a step that cannot work is not written down.
   expect: nothing to do; revisit when Gate 3's runbook exists in the platform repository.

9. **FE-READ-PROOF: prove the front end is not blind.** In a fresh session of the connected front end, send:
   > Call hub-mcp's hub_orient tool and nothing else. Then answer in at most eight lines: (1) the notebook's head_sha; (2) the graph's facts and active_facts counts; (3) the subject and predicate of the newest recent fact; (4) how many c1 apps there are and one app's name, sync and health; (5) which parts say available false, and their reasons; (6) the number of tools hub-mcp lists. Quote values exactly; do not guess.

   Then check, with one tick each:
   - [ ] The tool list shows exactly `hub_orient`, `graph_stats`, `graph_query`, `notebook_search`, `notebook_read`, `c1_read`, `github_read`.
   - [ ] `hub_orient` was called (the front end shows the call), once, with no arguments, and returned without an error.
   - [ ] The answers match step 1's run, or `hub_orient` called from another connected front end at the same time: the same `head_sha`, counts and newest fact. A front end that invents values, or answers without calling the tool, fails.
   - [ ] Every `available: false` is reported with its reason, not hidden.
   - [ ] The exchange cost under 4,000 tokens of context (the tool list, at most about 2,000 tokens for `hub_orient`'s answer of at most 6,000 bytes, and the prompt and reply), as the front end's usage display shows where it has one.
   why: a front end can be "connected" yet never call the tools, or call them and then answer from memory; matching exact values against an independent read is the only proof it reads the hub.
   ※ step 1's run is the independent read.
   expect: five ticks. Record the result as in "Afterwards".

## If it fails

- Step 1, `healthz` fails with `request failed (URLError)`: the name does not resolve or the tailnet is down; check the first "Prerequisites" line. With `SSLCertVerificationError`, pass `--ca-bundle`.
- Step 1, `oauth_metadata` fails with `HTTP 404`: the server runs without OIDC, or an older `hub-mcp` without spec 0018; the platform's chart pins `source.commit`, which must be a commit with spec 0018. With `HTTP 400`, the server could not tell its public origin from the request: set `HUB_MCP_PUBLIC_URL=https://mcp.<zone>` in the platform's chart values.
- Step 1, `mcp_refuses_unauth` fails with `HTTP 200`: the server is open. Stop: that must never happen off loopback; tell the owner.
- A front end signs in but every call is `403`: the account is in no allowed group (`HUB_MCP_ALLOWED_GROUPS`).
- A front end says registration failed: the realm refuses dynamic client registration; give the client ID `hub-mcp` where the client takes one, or use the header form.
- A front end's browser sign-in ends with "invalid redirect URI": the client's loopback callback is not among the `hub-mcp` client's redirect URIs; that is fixed in the realm, through the platform repository.
- Calls worked, then all fail with `401`: a header-form token expired; get a new one with step 1's function and restart the front end.
- FE-READ-PROOF values differ: the front end did not call the tool, or called another server named `hub-mcp`; check its MCP list for duplicates.

## Cleanup

Run `unset HUB_MCP_TOKEN` in the shell of step 1 when you are done. A token pasted into Antigravity's config (step 6) stays in that file until it expires: remove it after use.

## Afterwards

When a front end passes FE-READ-PROOF, note in the pull request or worklog that records it: the date, the front end and its version, OAuth or header, and the five ticks, with no token, hostname or address. A step's `[not tested]` mark is removed, and this page's `last-tested` updated, only by a pull request that records such a replay.

## Related

- [Spec 0018](../specs/0018-mcp-oauth-discovery-and-smoke-client.md): the metadata and the smoke client.
- [Spec 0017](../specs/0017-hub-mcp-orient-tool.md): what `hub_orient` answers.
- [Run and test hub-mcp](run-and-test-mcp.md): running it locally and its tests.
- [hub-mcp's README](../../services/mcp/README.md): tools and settings.
