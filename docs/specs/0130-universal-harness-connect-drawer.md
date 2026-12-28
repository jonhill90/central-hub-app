---
id: SPEC-0130
kind: spec
title: Universal harness Connect drawer with a brokered 1-click CLI sign-in
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Universal harness Connect drawer with a brokered 1-click CLI sign-in

## Context

Signing a subscription harness in on the agent box (Google Antigravity, Claude
Code, Codex) or GitHub meant knowing the box, opening a shell and typing the
CLI's own login. The Packs (Mods) catalog of
[SPEC-0129](0129-categorized-packs-widgets-and-unified-profile.md) showed a live
`auth needed` state but offered no way to act on it. The request (2026-12-27)
was one visual Connect surface on every Agent Harness pack card, and on GitHub,
that offers every way to sign in, with the effortless one first.

Consumer subscription sign-in is the default because it costs nothing extra; an
API key bills per token and stays optional.

## Approach

### Five options in one dialog

`services/web/src/components/HarnessConnectDrawer.tsx` renders the shared
[Spec 0098] `Modal` (`role="dialog"`, `aria-modal`, Escape and backdrop close
it, focus is trapped and restored; closed, nothing is mounted over the page).
`services/web/src/components/PackModsCatalog.tsx` adds a **Connect** button to
every pack whose category is `Agent Harnesses`, and to `github`. The options
come from `connectOptions` in `services/web/src/lib/harness-connect.ts`:

| # | Option | What it does |
|---|---|---|
| 1 | **1-Click Sign-In** (Recommended · $0 · no SSH) | Starts a brokered CLI login (below); shows the https sign-in link and a code field. Antigravity, Claude Code and Codex only; other packs say so. |
| 2 | **Browser Terminal** (ttyd / Rex) | Opens the browser terminal with the exact copyable login command: `agy login --no-browser`, `claude auth login`, `codex login`, `gh auth login --web`. |
| 3 | **VM Desktop** (noVNC / Neko) | Opens the box's desktop to finish an interactive provider sign-in or MFA natively. |
| 4 | **API Key** (Optional · Bills per token) | Links to the existing vault-backed quick-connect flow, `/connect/systems?view=integrations#quick-connect`. |
| 5 | **SSH Command** (power user) | A copyable `ssh <user>@<host> '<login>'` with instant *Copied* feedback. |

Addresses come only from the server's settings, read by the page and passed
down (this repository is public, so no hostname is committed):

| Setting | Use | When unset or invalid |
|---|---|---|
| `HUB_HARNESS_TERMINAL_URL` | browser terminal (ttyd / Rex) | `/screens?filter=terminal` |
| `HUB_HARNESS_DESKTOP_URL` | VM desktop (noVNC / Neko) | `/screens?filter=desktop` |
| `HUB_HARNESS_SSH_TARGET` | `user@host` for the SSH command | `agent@<agent-box-host>` placeholder |

Each must name a private DNS host (STD-0007): an https URL with a dotted DNS
host and no credentials, or `user@dns.host`. A raw IPv4 or IPv6 address is
refused and the fallback is used.

### The sign-in broker (loop-engine)

`services/loop-engine/src/loop_engine/harness_auth_broker.py` holds sessions in
process memory only: never PostgreSQL, SQLite or a file, and nothing in it
logs. A session lives 180 seconds. The pasted code is held only until the
worker takes it, then dropped; at expiry or completion it is scrubbed. The
server's request log shows only the route shape, never a session id, URL or
code (`_logged_route`).

| Route under `/workbench/harness/auth-sessions` | Token | Body | Answer |
|---|---|---|---|
| `POST` | API (admin) | `{"harness"}` | `201 {"session"}`; `503` with no fresh worker for that harness; `429` over 8 open sessions |
| `GET /<id>` | API (admin) | | `200 {"session"}` |
| `POST /<id>/code` | API (admin) | `{"code"}` | `202 {"session"}`; `409` unless waiting for a code |
| `POST /claim` | worker only | `{"worker_id", "harnesses"?}` | `200 {"session", "command"}` or `204` |
| `POST /<id>/url` | worker only | `{"worker_id", "auth_url"}` | `200`; the URL must be https on a DNS host, default port, no credentials, no raw IP |
| `POST /<id>/poll` | worker only | `{"worker_id"}` | `200 {"code"}` exactly once, else `204` |
| `POST /<id>/complete` | worker only | `{"worker_id", "state": "signed_in"\|"failed", "error"?}` | `200 {"session"}` |

A session view is exactly `{session_id, harness, state, auth_url,
expires_in_s}` (plus `error` on failure); it never carries the code. States:
`pending → claimed → awaiting_code → verifying → signed_in | failed`, or
`expired`. The harness allowlist is `antigravity`, `claude-code`, `codex`. The
MCP token reaches none of these routes; the worker token reaches only the
worker ones, and the API token only the admin ones.

The worker (`harness_worker.py --auth-broker`) claims sessions for the
subscription harnesses it runs, starts the CLI's own headless login with no
shell (`~/.local/bin/agy login --no-browser` when present, `claude auth login`,
`codex login`), scans its output for the first valid https URL, reports it,
polls for the code, writes it to the CLI's stdin and reports `signed_in` on exit
0, else `failed`. The CLI's output is never logged or sent.

### The web routes

`/api/v1/harnesses/connect` (`POST {"harness"}`) and
`/api/v1/harnesses/connect/<sessionId>` (`GET` status, `POST {"code"}`), in
`services/web/src/lib/harness-connect-control.ts`, need the app's own origin and
action header (`sameOrigin`), then an admin session. Bodies are rebuilt field by
field; the answer keeps only the session view's known fields and drops any
sign-in URL that is not https on a DNS host. loop-engine not configured,
unreachable or without a worker is an honest `503`; no URL is ever invented.

**Roll back** by reverting the web and engine code. Nothing is persisted, so
there is no data to migrate or clean up; a deploy simply drops open sessions.

[Spec 0098]: 0098-context-aware-dictionary-visual-lock-and-centered-modals.md

## Acceptance criteria

- `services/loop-engine/tests/test_harness_auth_broker.py`, over real
  loop-engine HTTP: `test_full_brokered_flow_never_returns_or_logs_the_code`
  (the code is handed over once, never in a status answer, a repr or the
  request log), `test_ttl_expiry_scrubs_and_drops_the_session`,
  `test_admin_and_worker_surfaces_are_separate` (no token, a wrong token, the MCP
  token, the worker token on admin routes and the API token on worker routes
  are all refused), `test_harness_allowlist_and_honest_503_without_a_worker`,
  `test_auth_url_must_be_https_dns_without_credentials`,
  `test_open_session_cap`, `test_worker_drives_a_real_cli_child_to_its_outcome`
  (a real child CLI process, right and wrong codes) and
  `test_no_persistence_anywhere`.
- `services/web/tests/harness-connect.test.ts` proves the routes' CSRF and admin
  gate on every method, the harness allowlist, the honest `503` with no worker
  or no loop-engine, that the code is never echoed, the five options in order
  with the API key badged *Optional · Bills per token*, settings-only addresses
  with raw IPs refused, the drawer's accessible dialog markup, Escape dismissal,
  and Connect on every Agent Harness card and GitHub only, with Add Block to
  Room and Inspect Live kept.
