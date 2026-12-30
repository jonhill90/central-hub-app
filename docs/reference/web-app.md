---
id: REF-web-app
kind: reference
title: The web app (`services/web`)
status: accepted
created: 2026-11-19
updated: 2026-12-23
---
# The web app (`services/web`)

What the web app reads, its settings, its image and its API contract (`106` OpenAPI operations as of `2026-12-23`). Paths in this page are relative to `services/web/`, and every command runs there.

The app is the Central Hub operator cockpit and workbench: Home (`/`), `/chat` (direct threads and project rooms), `/runs`, `/loops`, `/graphs`, `/agents`, `/work`, `/facts` (3D knowledge graph), `/signals` (signal radar and `?view=graph` Plain-English Execution Graph DAG), `/systems` (infrastructure command center and `?view=capabilities` ASK-25 capability registry), `/connect` (AI/platform connectors and `/connect/guardrails?view=vault` human-only Vault UI), `/studio`, `/notebook`, `/dictionary`, `/harness` and `/developer/api`. Legacy catalog routes (`/areas/<id>`, `/rooms/<id>`) from `catalog/` remain served by direct link. It is a plain web UI from standard FOSS parts.

## What it reads and does (disclosure)

| It does | It does not |
|---|---|
| Read `catalog/areas.yaml` and `catalog/rooms/*.yaml` from disk, in one module (`src/lib/catalog.ts`) | Write catalog files or grant permissions from a catalog record |
| Read the ASK-25 grounded capability registry (`src/data/capability_registry.json`, `51` capabilities across `11` primitive families, SHA-256 verified) in `src/lib/capability-registry.ts`, and serve it at `GET /api/v1/capabilities` and `/systems?view=capabilities` (`CapabilityRegistryPanel.tsx`) | Mutate capability rows or bypass `STD-0006` / `OPS-03` compliance badges |
| Surface live read-only VPS Paperclip agents, tasks and routines via `VpsFleetStrip` (`src/components/VpsFleetStrip.tsx`, `GET /api/v1/workbench/paperclip/overview`) across `/agents`, `/work`, `/loops` and `/chat`, fetched client-side on mount so SSR never blocks on the gated `vps-egress` proxy | Mutate Paperclip resources without going through the connector approval queue |
| Read agent sheets from `catalog/agents/*.md` (YAML on top, notes below) in one module (`src/lib/agents.ts`), and list them read-only at `/agents`, below the workbench's agents (spec 0036); a sheet with a secret-looking key or value is rejected | Edit a sheet (pickers and saving are later specs) |
| Read a notebook checkout (a folder of markdown notes) from `HUB_NOTEBOOK_DIR`, in one module (`src/lib/notebook.ts`), and show it at `/notebook`: folders, notes, links between notes, search. Read-only; no file is written; a path that leaves the folder, a dot folder or a non-note is refused. Raw HTML in a note is shown as text and a `javascript:` link is dropped | Show notebook files other than notes, fetch the notebook from the network, or edit a note. With `HUB_NOTEBOOK_DIR` unset it says no notebook is connected, and with `HUB_AUTH` not `oidc` it stays closed (the notebook is private) |
| Read the work graph file named by `HUB_WORK_FILE` (a `.json` path inside the notebook checkout in `HUB_NOTEBOOK_DIR`), in one module (`src/lib/work.ts`), and show it at `/work` with its age: open tasks, owners, stuck work, below the task board, folded shut as Legacy Catalog Threads (spec 0039). Read-only; closed while `HUB_AUTH` is not `oidc` |
| With the workbench on, show the agents' shared task board at `/work` (spec 0039): Kanban, table and (spec 0040) Task DAG views, filters, live counts, and an inspector with the fields, checklist, claim, handoff and append-only history, changed by an admin through `/api/v1/workbench/tasks/*` as the signed-in person; with loop control off, the board read-only from schema loop through `HUB_FACTS_DSN`, or Not connected | Write the board itself, take an actor from the page, delete a task, or change a task for a viewer, from another site or with loop control off | Build the graph, change a task, wake a thread, or read any other notebook file in that module |
| Read a Proxmox snapshot file (`proxmox.json` in `HUB_FEED_DIR`), in one module (`src/lib/systems.ts`), and show it at `/systems` with its age, and say "Partial list (dev token)" when the snapshot's `source` is `proxmox-dev`, a list that shows only the dev VMs. Closed while `HUB_AUTH` is not `oidc` | Call Proxmox or any system, or change one |
| Read the agents' fact graph, a SQLite file named by `HUB_FACTS_DB` (`src/lib/facts.ts`, with Node's built-in `node:sqlite`, opened read-only) or a PostgreSQL 16 database named by `HUB_FACTS_DSN` (`src/lib/facts-pg.ts`, with `pg`, in a read-only transaction; spec 0015), and show it at `/facts` and `/api/v1/facts`: each fact with its trust grade, its valid and recorded times and its evidence, filtered by subject, predicate, `valid_at`, `recorded_at`, lowest grade and limit (spec 0014). Closed while `HUB_AUTH` is not `oidc` | Write, supersede or delete a fact, or return a fact whose evidence row is missing. Show any part of the DSN, the password or a path in an error. With neither variable set, or `HUB_FACTS_DB` naming no file, it says no graph is there; with both set it refuses |
| Read loop-engine's runs from schema `loop` (`loop.runs`, `loop.steps`, `loop.events`) in the PostgreSQL 16 database named by `HUB_FACTS_DSN` (`src/lib/runs.ts` and `src/lib/runs-pg.ts`, through the facts view's read-only connection; spec 0022), and show them at `/runs`, `/runs/<runId>`, `/api/v1/runs` and `/api/v1/runs/{runId}`: each run's status, final node, token totals, times and receipt sha256, filtered by status, and one run's steps, verdicts and events; spec 0064: a run's declared `changed_files_json`, and of a step's output only its `diff` (a unified diff, its first 12,000 characters, drawn as hunks on `/agents/<id>`'s turn card) and `changed_files`. Closed while `HUB_AUTH` is not `oidc` | Cancel a run, or show the rest of a step's output, an event's body (an `agent_message` event's runs, agents, channel, type and summary excepted, spec 0057; never its payload) or a steer message (steering, answering and resuming are the opt-in loop control below). Show any part of the DSN in an answer. Until schema `loop` is there and granted, or with `HUB_FACTS_DSN` unset, it answers `available: false` with `loop_schema_unavailable` |
| With `LOOP_ENGINE_API_URL` set and `HUB_AUTH=oidc`, let a signed-in admin (`LOOP_ENGINE_ADMIN_GROUPS`, default `lab-admins`) start a run, steer it, answer its question and resume it from `/runs` and `/runs/<runId>`, through `POST /api/v1/runs` and `/api/v1/runs/{runId}/steer`, `/approve` and `/resume`: one call each to `loop-engine serve`'s API, with a bearer token read from `LOOP_ENGINE_API_TOKEN_FILE` (spec 0025). List the graphs a run can start from to any signed-in person (`GET /api/v1/runs/graphs`), and offer them in the start form as a picker with each one's description (spec 0026). Off by default | Call loop-engine with the setting off (the routes answer `503`), for a viewer, for a request from another site, or by following a redirect; show the URL, the token or the token file's path in an answer or a log line; start a live run from the forms (they send `dry_run: true`) |
| With `HUB_LOOP=on` and `HUB_AUTH=oidc`, read the notebook's task notes every 2 minutes and wake a project's pickup worker through its API trigger at `api.anthropic.com`, with a token read from files the platform mounts (spec 0013). Writes one memory file in `HUB_LOOP_STATE_DIR`. Off by default | Print or keep a token, wake anything with the setting off, or wake a project more than 12 times in 24 hours |
| Show a Command Center at `/` (spec 0029, spec 0037): a pulse line and five tiles (the workbench's agents, else the agent sheets; the asks waiting on a person; connected providers and enabled models; verified facts; today's spend from the ledger, `No calls today` or `Not reported`), each read on the request (the workbench as `/agents` reads it) and marked `data-known`, or "Unavailable" with its reason, never a made-up 0; New Agent, Connect Provider and Loops actions; the asks and the run board side by side, each ask with its fail-closed default; the workspaces; and the catalog's areas in a shut Lab Map at the bottom | Store a count, answer an ask from the home page, or show a number its source did not give |
| Show who is signed in, from the session cookie read on the server, in the top bar's account menu and on `/profile` (spec 0029): name, subject, groups, session end, a link to the identity provider's own account page (`<issuer>/account`, for the password, 2FA and sessions) and sign out. List the runs paused on a question in the bell. Keep the avatar, motion and default views in the browser's `localStorage` (`hub_profile_prefs_v1`); an avatar image is a PNG, JPEG or WebP data URL of at most 64 KB, resized in the browser | Show the cookie, a secret or an internal URL to the browser; keep or change a password; send the profile choices or the avatar to any server; take an SVG upload |
| Show and change the signed-in admin's operator rules on `/profile` (spec 0128): the locked top five, hard gates, preferences, the compiled slice with its byte count, the export command for four harnesses and a stop-gate test. Through `/api/v1/profile/rules` (GET, POST, DELETE), one call each to loop-engine's `/workbench/operator-rules` as that person. Off (`503`) without `LOOP_ENGINE_API_URL` | Answer any method, GET included, for another site, a signed-out visitor or a viewer; take the actor or a pattern from the page; write a harness's file (the operator runs the command) |
| Draw loop graphs on `/runs` (`?view=graph`, with the terminal tree, night-shift grid and verdict-sorted table as the other views) and each run's graph on its page, with the run's verdicts on it and a step and event timeline, from `GET /api/v1/runs/graphs/{name}` (spec 0029); each step a card with its kind's badge and a status glyph, the step a live run is at glowing, and a picked step (click, or Enter or Space) lighting its edges and opening an inspector with what the graph file says about it, its transitions and, on a run's page, the run's steps there (spec 0037) | Read loop-engine's graph files: only its API answer is drawn |
| Show `/facts` as a knowledge graph (`?view=graph`: each predicate a tag on its edge coloured by trust grade, a picked node's one-hop neighbours lit and the rest dimmed, with an inspector and a filter-by-subject link), as evidence-grade cells (`?view=cells`: one square per fact by grade, with the picked fact's proof trail), or as the table (`?view=table`), with `/profile`'s `defaultFactsView` used when the address has no `?view=`; since spec 0050 the graph is the default (`?view=graph`, its static picture without script) and is the living graph (below); above every view a strip of the grade shares, the newest evidence and recorded times, the active and superseded counts, and whether the answer was cut (spec 0030). At most 60 nodes are drawn, the rest said; spec 0037 rings each entity by its kind (agent, system, host, db, loop-run or other, from its id's prefix, with a glyph), keeps one trust grade from pills in the graph's toolbar, and steps back through the facts' own recorded and superseded instants with an as-of slider | Send `view` to the facts query, draw a fact the query did not answer, or place a node at random |
| Show each agent's page as four tabs (`?tab=spec`, `stats`, `activity`, `raw`; spec 0030): the character spec (soul, rules, skills, tools and autonomy from the sheet, each "Not yet defined in sheet" when its fields say nothing, and the sha256 of the sheet as served), the stat sheet (counts and coverage from the sheet and the catalog; the facts about the agent, the runs those facts link and loop-engine's runs, each "Unavailable" with its reason when it cannot be read), the activity timeline, and the raw sheet | Show a level, a rating or a score; link a run to an agent except through a fact; read the sheet's Markdown file outside `src/lib/agents.ts` |
| Show `/harness` (spec 0030): loop-engine's graphs from `GET /graphs` with each valid one's entry from `GET /graphs/<name>` (at most 24) and a link to its drawing on `/runs`, while `LOOP_ENGINE_API_URL` is set and someone is signed in; the Hub API's operations from `src/lib/api-surface.ts`, a checked copy of `openapi/hub-api.yaml`'s paths; the four runtime seams; and the agents, areas and rooms, searchable and filtered by kind | Read `openapi/hub-api.yaml`, loop-engine's or hub-mcp's files at run time; call loop-engine while loop control is off |
| With `LOOP_ENGINE_API_URL` set and `HUB_AUTH=oidc`, read the workbench's agents, model providers, models and today's usage from `loop-engine serve` for any signed-in person, and let an admin create, change, delete and probe them, through `/api/v1/workbench/*` (spec 0035): one call each, under loop control's rules and token; and show them, read on the server, on `/agents` and `/connect` (spec 0036). A provider carries only a `secret_ref` (`openbao:<path>` or `env:<VARIABLE>`) and a masked `key_hint`. Off by default | Send, store or show a provider's key (text that looks like one is refused); call loop-engine with the setting off, for a viewer's change, or for a change from another site; pass on a field of loop-engine's answer the contract does not name, or loop-engine's own refusal text |
| With the workbench on, let an admin talk to a workbench agent at `/chat` through `/api/v1/workbench/chat` (spec 0038): one live turn each, behind loop-engine's policy gate on the agent's own ceilings and written to its usage ledger; each agent shown Ready, Key needed or No model from its model, provider and the provider's `secret_status`, and each reply with its receipt (model, tokens, latency, cost or `unpriced`) | Send, store or show a key; send a turn for a viewer, from another site or with loop control off; show a refused turn as a reply, or a cost the model's prices did not give; show a kept thread to anyone but an admin |
| Show every record's status as `not connected` or `parked`, never a guessed value | Call a backend or a database server, except the facts and runs views' PostgreSQL server when `HUB_FACTS_DSN` names one (read-only, one connection per call), and loop-engine's API when `LOOP_ENGINE_API_URL` is set and an admin acts or a signed-in person reads the graphs or the workbench. With `HUB_AUTH=off` (the default) it calls nothing; with `HUB_AUTH=oidc` it calls the identity provider's token and key addresses, and only while someone signs in |
| Serve pages from one container (`output: standalone`) | Hold a secret, a hostname or a private network name; sign-in reads them at run time from files the platform mounts |
| With `HUB_AUTH=oidc`, ask visitors to sign in with an OpenID Connect provider and keep a signed, HttpOnly cookie (`hub_session`, 8 hours) and, while signing in, `hub_login` (10 minutes). It stores nothing on disk | Keep a user list, a password or a token of its own |

## The shell

Every page sits in one shell (`src/components/Shell.tsx`, evolved from [spec 0034](../specs/0034-rolling-hill-logo-grouped-hybrid-nav-and-augmented-slate.md) and [spec 0081](../specs/0081-native-workspace-studio-work-manager-and-agent-profiles.md) through IA v4/v5 and Design Spec v1 `schemaVersion: 6` in `src/lib/hub-workspace-doc.ts`): a 44 px top bar with the mark, breadcrumb, `⌘K` / `Ctrl K` search, bell, Studio edit mode, theme presets (`linear-mono`, `hill90`, `paperclip`, `github`, `azure`, `light`), and the avatar account menu (`Preferences` at `/profile`), beside a collapsible side menu (`CleanSidebarNav`). On SSR, the sidebar keeps **4 pinned core links** open (`Home`, `Chat`, `Runs`, `Agents`) and groups the remaining routes under **3 collapsible drawers** (`Build`, `Operate`, `System`), including `/work`, `/studio`, `/loops`, `/operations/approvals`, `/knowledge/library`, `/knowledge/memories`, `/facts`, `/notebook`, `/dictionary`, `/signals`, `/systems`, `/systems/sandboxes`, `/connect/*`, `/harness`, and `/developer/api`. [Spec 0049](../specs/0049-brand-logos-connect-workspace-custom-marketplaces-and-work-epics.md) took out spec 0034's Lab Map: `/areas/<id>` and `/rooms/<id>` are still served by link (`Central Hub / Catalog / …`), but the menu, home page and `⌘K` palette no longer list them.

- **Add a page to the menu:** add its entry to `DEFAULT_NAV_ITEMS` in `src/lib/hub-workspace-doc.ts` (and optional `LINK_META` tooltip/keywords in `src/lib/nav.ts`) and its icon to `Shell.tsx`; the breadcrumb and command palette follow. A page reached only from the account menu goes in `ACCOUNT`. `tests/nav.test.ts` checks the navigation model and CI's "Menu is plain links without scripts" asserts the open SSR links inside `<nav id="side">...</nav>` (`4` pinned core links), so update both in the same change.
- **The browser keeps** workspace preferences (folded menu, theme preset, density, Studio customizations) in `localStorage` (and Studio dashboards sync to `loop-engine` when loop control is on, spec 0080).
- **The mark** is `src/components/hill-paths.ts`, drawn by `HillLogo.tsx`; the tab icon `src/app/icon.svg` is the same drawing in the dark theme's colours, and `tests/shell.test.ts` keeps the two and `tokens.css` in step.

## Sign-in (optional, off by default)

`HUB_AUTH=oidc` makes every page and `/api/v1/*` call need a session, except `/auth/*`, `/api/v1/health` and Next's static files. Visitors without one go to the identity provider (authorization code flow with PKCE S256), and come back to `/auth/callback`; the app checks the ID token's signature (RS256), issuer, audience, expiry and nonce. If it is on and anything is missing, the app answers 503 to everything and never falls back to open. `/auth/logout` ends the session and the provider's.

| Setting | Meaning |
|---|---|
| `HUB_AUTH` | `off` (default) or `oidc` |
| `HUB_OIDC_DIR` | A folder with three files: `issuer` (the realm address, https), `client-secret` and `public-urls` (the https origins the app is served on, one per line). Since spec 0079, two optional ones: `client-id` (for a provider that assigns it, such as Entra ID's app registration id) and `group-map` (one `<group id>=<name>` per line, `#` for a comment, mapping the ids a provider such as Entra ID sends to `lab-admins` and `lab-viewers`). Default `/var/run/hub/oidc` |
| `HUB_OIDC_CLIENT_ID` | Overrides the `client-id` file. Default `central-hub-app` |
| `HUB_OIDC_GROUP_MAP` | Overrides the `group-map` file; entries separated by commas or new lines |
| `HUB_OIDC_INTERNAL_URL` | Where the app itself reads the discovery document and calls the token and key addresses, when it reaches the provider by another route than the browser does (those addresses are moved onto it). Default: the issuer |
| `HUB_OIDC_ALLOWED_GROUPS` | Comma list; empty means any account of the realm. Matches the `groups` claim, after Keycloak's leading `/` is dropped and the group map applied |

Since [spec 0079](../specs/0079-live-agent-sprites-zero-crossing-loops-and-oidc-swap-proof.md) the provider's addresses come from its discovery document, `<issuer>/.well-known/openid-configuration`. The app uses it only when it names the same issuer and every address is https, and keeps it 10 minutes. Without one, it uses Keycloak's `/protocol/openid-connect/*` paths, as before. The scope adds `profile` and `groups` when the provider lists them. Sign-out goes to the provider's `end_session_endpoint`; with none, back to the home page. `tests/spec0079-auth-swap.test.ts` signs in through a Keycloak, a Dex-like and an Entra ID mock with the same code and environment.

Spec: [0007](../specs/0007-sign-in-with-openid-connect.md).

## The facts view's store

The facts view (`/facts`, `/api/v1/facts`) reads one of two stores, never both, and only while sign-in is on ([spec 0014](../specs/0014-facts-view.md), [spec 0015](../specs/0015-facts-postgres-reader.md)):

| Setting | Meaning |
|---|---|
| `HUB_FACTS_DB` | Path of a SQLite file with the graph's `entities`, `evidence` and `facts` tables |
| `HUB_FACTS_DSN` | A `postgresql://` or `postgres://` URI for a PostgreSQL 16 database with those tables in the login's current schema, for example `postgresql://facts_reader@db.example:5432/facts?sslmode=verify-full&sslrootcert=/path/to/ca.crt`. The key/value form (`host=... dbname=...`) is refused, and so is a URI with a password in it or with `options` or `statement_timeout`, which the reader sets itself |
| `PGPASSFILE` | The libpq password file the PostgreSQL reader takes the password from: the first `host:port:database:user:password` line that matches, with `*` and `\:` as libpq reads them |

Setting both `HUB_FACTS_DB` and `HUB_FACTS_DSN` answers 500; setting neither answers `available: false`. The PostgreSQL reader opens one connection per call with `default_transaction_read_only=on` and a 5 second statement and connect timeout, runs one `BEGIN READ ONLY` transaction and rolls it back. Give it a role that can only read the three tables.

Spec 0041: in the same transaction the PostgreSQL reader also reads loop-engine's runtime facts, `loop.runtime_facts`, when the catalogs say the table is there and the role may read it (`USAGE` on schema `loop` and `SELECT` on the table, which loop-engine's schema grants `facts_reader` where that role exists); otherwise it reads the notebook's facts alone, as before. Both are filtered alike and merged in the same order before `limit`, and every fact carries `source` (`notebook` or `runtime`); `/api/v1/facts/stats` adds the runtime counts and their share (`runtime`). The SQLite store has no runtime facts.

## The runs view's store

The runs view (`/runs`, `/api/v1/runs`, [spec 0022](../specs/0022-loop-runs-view.md)) reads loop-engine's schema `loop` from the same `HUB_FACTS_DSN` and `PGPASSFILE`, with the same read-only connection, and only while sign-in is on. `HUB_FACTS_DB` is not read for runs. Give the login `USAGE` on schema `loop` and `SELECT` on `loop.runs`, `loop.steps` and `loop.events`, nothing more. Without `HUB_FACTS_DSN`, without schema `loop` (SQLSTATE `42P01` or `3F000`) or without that grant (`42501`), both paths answer `200` with `{ "available": false, "reason": "loop_schema_unavailable", "detail": "..." }`; any other failure is a `500` naming only a code.

`tests/facts-pg.test.ts` and `tests/runs-pg.test.ts` have server cases that run only with `HUB_FACTS_TEST_DSN` set to an admin login of a throwaway PostgreSQL 16 server; each run makes and drops its own database and role. CI's `app` job runs one as a service:

```
HUB_FACTS_TEST_DSN='postgresql://postgres@127.0.0.1:5432/postgres?sslmode=disable' PGPASSWORD=... npm test
```

## Loop control (optional, off by default)

With `LOOP_ENGINE_API_URL` set, a signed-in admin can start, steer, answer and resume loop-engine runs from the runs pages ([spec 0025](../specs/0025-web-loop-control-actions.md)); everyone else, and every deployment without the setting, gets the read-only pages and a `503` `loop_control_not_configured` from the four routes, with no call made. The same rule holds in hub-mcp's loop tools ([spec 0024](../specs/0024-hub-mcp-loop-control-tools.md)), with its own settings.

`GET /api/v1/runs/graphs` ([spec 0026](../specs/0026-loop-graph-catalog-and-discovery.md)) lists the graph files in `serve`'s `--graphs-dir` (loop-engine's `GET /graphs`): `{"ok": true, "status": 200, "result": {"graphs_dir_configured", "live_enabled", "graphs": [{"name", "valid", "id"?, "description"?, "node_count"?, "max_rounds"?, "error_codes"?}]}}`, only those fields, each checked. It is a read, so any valid session may ask (`lab-viewers` or `lab-admins`), with no `X-Central-Hub-Action` header; off, it is `503` `loop_control_not_configured` for anyone, with no call (the sign-in proxy lets this `GET` through while the setting is unset); on, `401` without a session. The `/runs` start form, still shown only to an admin, turns its graph box into a `<select>` of the valid graphs, `name (id)`, with the chosen one's description under it; with none listed, or loop-engine unreachable, it stays a text box. Spec 0040: the form's heading says **Live runs: on (gated)** or **Live runs: off** from `live_enabled` (false when loop-engine does not say); off, the Dry run box is checked and cannot be cleared, so an admin is never sent into a surprise `403`. **Resume** sends `{}`, so loop-engine resumes a run as it started (a run never resumes in the other mode); it reads Resume (dry run), Resume (live) or, when loop-engine did not say, Resume (as it started). A run named `graphs` has no `/api/v1/runs/graphs` detail route: the static segment wins.

`GET /api/v1/runs/graphs/{name}` ([spec 0029](../specs/0029-command-center-runs-cockpit-and-profile.md)) answers one graph's drawing (loop-engine's `GET /graphs/<name>`): `{"ok": true, "status": 200, "result": {"name", "valid", "id", "format", "description"?, "entry", "max_rounds", "nodes", "panels", "edges"}}`, or `{"name", "valid": false, "error_codes"}` for an invalid graph. Each node, panel and edge is kept to its named fields, each checked; an answer that names a node it lacks, or another file, is `502` `loop_api_bad_response`; a refusal from loop-engine comes back as its fixed reason and sentence only, never loop-engine's own text. Its rules are the graph list's: off, `503` for anyone with no call and no cookie read (the sign-in proxy lets the `GET` through while the setting is unset); on, `401` without a session, then `400` `bad_request` for a name that is not a plain `.json` file name, before any call. `/runs?view=graph` reads the list and the first drawing on the server only when the address asks for that view; picking another graph asks this route from the browser. Each run's page asks it for the file named by the run's `graph_id`.

**Diagnosis & Recovery Frontier** (spec 0040, `src/lib/run-diagnostics.ts`): each run's page also asks loop-engine's `GET /runs/<id>` for its `diagnostics` (off: no cookie read and no call; on: a valid session), keeps only node ids, states, counts and a one-line summary, each checked, and shows a card above the graph: the stall state (Moving, Stalled, Stalled escalated), dry or live run, the first deviation (node, step, verdict or status, panel), the recovery frontier with its action (retry, rework, decide), the trusted nodes upstream to keep and the affected nodes downstream. The graph rings the frontier node with a dashed line. Unread, the card says why.

| Setting | Meaning |
|---|---|
| `LOOP_ENGINE_API_URL` | Where `loop-engine serve` listens: `https://`, or `http://` to `127.0.0.1`, `localhost`, `[::1]` or a cluster Service (`*.svc`, `*.svc.cluster.local`); no user, password, query or fragment; a path is kept as a prefix. Unset (the default) turns loop control off |
| `LOOP_ENGINE_API_TOKEN_FILE` | A file holding `serve`'s bearer token (visible ASCII, at most 4,096 bytes), sent as `Authorization: Bearer`. Needed for any host but loopback; never logged or shown |
| `LOOP_ENGINE_ADMIN_GROUPS` | Comma list of the session `groups` that may act. Default `lab-admins`; empty admits nobody |
| `NEXT_PUBLIC_OPENBAO_URL`, `NEXT_PUBLIC_VAULTWARDEN_URL` | Optional (spec 0084): the `https://` addresses of OpenBao's and Vaultwarden's own UIs, linked from the Vault workspace's backends bar. Read on the server at request time; unset or not https, the bar says "Not configured" |

Each request is checked in this order, each refusal making no call: off (`503`, even with sign-in on: the sign-in proxy lets the four `POST`s through only while the setting is unset), not from the app's own pages (`403` `forbidden_cross_origin`: the `X-Central-Hub-Action: 1` header is required, an `Origin` header must be one of `HUB_PUBLIC_URLS` exactly, scheme included, and a `Sec-Fetch-Site` header must be `same-origin`), no session (`401`), not an admin (`403` `forbidden_admin_required`), a bad run id or body (`400`), a setting that is not allowed (`503` `loop_control_misconfigured`). Then one `POST` with no redirect followed and a 10 second timeout; loop-engine's answer comes back with the token, URL and token path redacted, its `409`, `422` and `429` as they are. Every reason code is in `openapi/hub-api.yaml` (`LoopControlReason`).

## The workbench (optional, off by default)

`/api/v1/workbench/*` ([spec 0035](../specs/0035-workbench-agents-providers-models-api.md)) reads and changes what `loop-engine serve` keeps in its `/workbench/*`: agents, model providers and models, and today's usage from its policy ledger. It is `src/lib/workbench-control.ts`, one call each through loop control's `call`, so it needs the same three settings above and is off without `LOOP_ENGINE_API_URL`.

| Path | Methods |
|---|---|
| `/api/v1/workbench/agents` | `GET` every agent; `POST` a new one (`agent_id`, `display_name`, and any other field) |
| `/api/v1/workbench/agents/{agentId}` | `GET`; `PUT` the fields to change, with the `version` read to refuse a lost update (`409`); `DELETE` |
| `/api/v1/workbench/providers` | `GET` every provider; `POST` a new one (`provider_id`, `display_name`, `kind`, `base_url`, and `secret_ref`, `key_hint`, `enabled`) |
| `/api/v1/workbench/providers/{providerId}` | `PUT` the fields to change; `DELETE`, with its models |
| `/api/v1/workbench/providers/{providerId}/test` | `POST` `{}`: loop-engine probes the provider's model list once, with no key and no redirect, and records `status` and `latency_ms` |
| `/api/v1/workbench/models` | `GET` every model; `POST` a new one of a provider that exists |
| `/api/v1/workbench/models/{modelId}` | `PATCH` `{"enabled": true \| false}`; `DELETE`. A `/` in the id is sent as `%2F` |
| `/api/v1/workbench/usage` | `GET` today's (UTC) calls, tokens and reported cost, in all and by principal; a cost is `null` when no call reported one, never `0` |
| `/api/v1/workbench/chat` | `POST` `{"agent_id", "messages", "model_id"?, "thread_id"?}`: one live chat turn (spec 0038), kept in its thread (spec 0043), below |
| `/api/v1/workbench/chat/threads` | `GET` with `agent_id`, `include_archived` (`true` or `false`) and `limit` (1 to 200): the threads; `POST` `{"agent_id", "title"?, "task_id"?, "run_id"?}`: a new, empty thread (spec 0043) |
| `/api/v1/workbench/chat/threads/{threadId}` | `GET` the thread and its newest 1,000 messages in order; `PATCH` `title`, `archived`, `task_id` or `run_id` (spec 0043) |
| `/api/v1/workbench/harness/workers` | `GET` the acpx workers (each with its host label, harnesses, state and heartbeat age) and the queue's depth by status and harness; admins only, even to read (spec 0044) |
| `/api/v1/workbench/harness/jobs/{jobId}` | `GET` one harness job's status, context and result (never its prompt), for `/chat` to poll a queued turn; admins only (spec 0044) |

A success is `{"ok": true, "status", "result"}` with the result kept to the fields the contract names, each checked (`502` `loop_api_bad_response` otherwise). Each request is checked in this order, each refusal making no call: off (`503` `loop_control_not_configured` for anyone, as the sign-in proxy lets every workbench path through while the setting is unset); for a change (`POST`, `PUT`, `PATCH`, `DELETE`), not from the app's own pages (`403` `forbidden_cross_origin`, the same rule as the run controls); no session (`401`); for a change, not an admin (`403` `forbidden_admin_required`); a query, a bad id or a bad body (`400` `bad_request`, naming the field, never its value). Reads need any admitted group and no action header.

The body checks restate loop-engine's: ids are lower-case slugs (a model id may hold `. _ : / @ + -`); no text holds a control character; limits are whole numbers from 0, `max_delegation_depth` 0 to 5, a cost limit at most 6 decimal places; `secret_ref` is `openbao:<path>` or `env:<VARIABLE>` and `key_hint` shows at most 6 letters or digits, and neither may look like a key (`sk-`, `ghp_`, `Bearer `, a long hex or base64 run); `base_url` is `https` to a named host, or, for an `ollama` or (spec 0038) `openai_compatible` provider, `http` to loopback or a `*.svc.cluster.local` Service, with no user, password, query, fragment or address literal (loop-engine takes a public address literal; the app takes names only). loop-engine checks every value again. A refusal from loop-engine is its fixed reason and the app's sentence for it, never loop-engine's text.

Spec 0040: a key is pinned to its endpoint here as in loop-engine (`checkKeyEndpoint`): an `anthropic` provider's `base_url` is `https://api.anthropic.com` and an `openai` one's `https://api.openai.com`, unless `LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS` (the same comma list of host names loop-engine reads, empty by default) names the host, and a provider with a `secret_ref` on a cluster Service is `https`; `tests/spec0040.test.ts` checks the same cases as loop-engine's tests. A probe may answer `auth_required` (the provider answered `401` or `403` to a probe that sends no key), shown as **auth required**, never connected. Every change is sent with `X-Central-Hub-Actor: web:<user name>` (the session's name made to fit, else `web:owner`), which loop-engine's append-only change trail keeps; a read sends none.

Spec 0038 adds to the answers: each provider's `secret_status` (`ready`, `not_required`, `not_mounted`, `missing_ref` or `disallowed`: whether loop-engine can find its key now, never the key), and each model's `input_cost_per_mtok` and `output_cost_per_mtok` (US dollars a million tokens, `null` when unpriced), which `POST /api/v1/workbench/models` also takes.

### The chat route

`/api/v1/workbench/chat` (`src/lib/workbench-chat.ts`) is a change under the rules above, so admins only and from the app's own pages, with its own body rules restated from loop-engine: 1 to 40 messages, each `user` or `assistant` with 1 to 32,000 characters (200,000 in all, no control character but tab and line breaks), the last the user's, and an optional `model_id` (a body up to 1 MiB). It waits up to 120 seconds for loop-engine, which gives the provider 90 (`504` `loop_api_timeout` past that). A success is `{"ok": true, "status": 200, "result"}`: the reply, `reply_truncated`, `finish_reason`, `tokens_in` and `tokens_out` (`null` when the provider reported none), `cost_usd` (`null` unless the model has both prices), `latency_ms`, `usage_recorded`, `truncated` (the agent's prompt cut at 16 KiB), and the agent, provider and model. A refusal from loop-engine answers the app's status, reason and sentence for its code, and the code itself:

| Code | Status | Reason |
|---|---|---|
| `bad_request`, `no_model_configured` | `400` | `bad_request` |
| `agent_not_found` | `404` | `not_found` |
| `model_not_allowed`, `rpm_denied`, `tokens_denied`, `policy_invalid` | `403` | `policy_denied` |
| `cost_unpriced` (spec 0040: an unpriced model for an agent with a dollar cap) | `403` | `policy_denied` |
| `rpm_exceeded`, `daily_tokens_exceeded`, `daily_cost_exceeded` | `429` | `budget_exceeded`, with the gate's counts in `policy` |
| `budget_probe_error` | `503` | `budget_unavailable` |
| `model_not_available`, `provider_disabled` | `422` | `model_not_available` |
| `secret_not_mounted`, `secret_ref_missing`, `secret_ref_disallowed`, `secret_invalid` | `503` | `secret_unavailable`, with `provider_id`, `provider_name` and `secret_ref` |
| `provider_error` | `502` | `provider_error`, with the provider's sentence redacted in `detail` |
| `harness_failed` (spec 0044: the harness job failed or expired; its receipt is in the thread) | `502` | `provider_error` |
| `harness_unavailable` (spec 0044: no online worker runs the model's harness; nothing was queued) | `503` | `model_not_available` |

Each extra field is checked and left out when it is not what it should be; `detail` is one line, any word that looks like a key masked again.

Spec 0043: the body may name `thread_id` (`ct-` and 8 to 64 hex digits), and a success adds `thread_id`, `user_message_id`, `assistant_message_id`, `thread_created`, `history_recorded` and `usage_id`, each `null` (or false) when loop-engine did not keep the turn, never an invented id. A refusal kept as a receipt names `thread_id`, `user_message_id`, `assistant_message_id` (the receipt's) and `thread_created`, with `history_recorded`. The thread codes: `thread_not_found` (`404` `not_found`), `thread_archived` and `thread_agent_mismatch` (`409` `conflict`). The thread routes (same file, `chatThreads`) are admins only even to read, since a transcript is what an admin typed; a change is from the app's own pages and carries the actor. Every thread and message is rebuilt to the contract's fields (`threadOut`, `messageOut`): a receipt is a `system` message whose text is cleaned as `detail` is, and a message's metadata keeps only the keys loop-engine writes.

Spec 0044: a provider may be `acpx_harness`, a subscription run by an acpx worker on an agent box: its `base_url` is `acpx://claude-acpx`, `acpx://codex-acpx` or `acpx://gemini-acpx`, it takes no `secret_ref` or `key_hint`, its answers name its `harness` and `secret_status` `subscription_harness`, and its test says `connected` with `workers_online` or `not_connected` `worker_offline`. On c1, the platform's `loop-engine` values enable `workerToken` and `workerRoute` (`true`), exposing only `POST /workbench/harness/*` and `GET /healthz` through Gateway `apps` (platform D-0009, [index](https://github.com/jonhill90/central-hub/blob/main/docs/decisions/README.md)). Every chat reply also carries `context` (`skills`, `skills_injected`, `facts_injected`, `ontology_version`: what loop-engine put in the prompt), and a kept message's metadata `context`, `harness`, `harness_job_id` and `worker_id`. A harness turn still running when loop-engine's wait ends is passed on as its `202`: `status` (`queued`, `claimed` or `running`), `job_id`, the thread's ids and `context`.

## The workbench pages

`/agents` and `/connect` ([spec 0036](../specs/0036-a1-agents-studio-and-c1-connect-ui.md)) are the workbench above as pages. Each reads the agents, providers, models and today's usage on the server before its first paint (`loadWorkbench` in `src/lib/workbench-control.ts`, by the routes' own rules: off, no cookie read and no call, while `LOOP_ENGINE_API_URL` is unset; no call without a session), and changes them only through `/api/v1/workbench/*` with the `X-Central-Hub-Action: 1` header (`src/components/workbench-api.ts`). Only an admin with loop control on gets working change buttons; anyone else sees the same page read-only, and with loop control off each page says **Not connected** and shows no number it did not read.

- **`/agents`, the Agents Studio:** a roster of the workbench's agents (spec 0053: the three starter blueprints while there is none), and below them the read-only agent sheets, each linking to `/agents/<id>`, and the chosen agent's five tabs: Identity & Soul, Skills, Tools & MCP, Model & Policy, Box / Sandbox. **Save** sends the version it read and a `409` asks for a reload; an empty daily USD cap is saved as unset (`null`), never `0`; a rule kept as policy is saved with the prefix `[locked] `. **New Agent** opens a drawer with four templates. `?agent=<id>`, `?tab=identity|skills|tools|policy|box` and `?new=1` choose what opens first.
- **`/connect`, Connect & Guardrails** (spec 0036, split by spec 0049 into the five sections below; a `?tab=` link is sent on to its section): every saved provider with its status, latency and `secret_ref` (Test, Configure, Remove), a slot for each common provider not yet saved, and four tabs, `?tab=models|connectors|marketplace|policies` (`?tab=skills` opens the marketplace): the models with their on/off switches and an Add Model form; hub-mcp and the saved connectors (spec 0042, below); the marketplace of pinned skills and plugins; today's calls, tokens and spend ("Not reported" when the ledger has no cost) with the policy gate's rules and each agent's ceilings. `?connect=1` opens the provider form. A key is never typed in: the form takes where it is kept (until spec 0045's vault, below).
- **`/connect`, spec 0038:** each saved provider also shows its key status (Key mounted, No key needed, Key not mounted, No secret_ref, secret_ref not allowed) beside its `secret_ref`, and the models table each model's price a million tokens in and out, or Unpriced; Add Model takes the two prices. An OpenAI-style slot's base URL ends at `/v1`.
- **`/chat`, spec 0038:** the agents on the left, each with its role, primary model and readiness (Ready, Key needed or No model, from its model, provider and `secret_status`, never a guess), `?agent=<id>` choosing one; on the right the agent's header (Edit in Studio, Clear), a strip with its model, skills, tools and MCP, box and policy ceiling, an amber notice naming the provider and `secret_ref` with a link to `/connect` when its key is not there, the conversation (three one-click starters when empty; each reply with its receipt) and a composer with its primary and fallback models (`Enter` sends, `Shift+Enter` for a line). A refused turn goes back into the composer, its refusal shown above it with the code, the detail and the gate's counts. Only an admin with loop control on may send; under 900px the agents become a picker. `/agents` has **Open in Chat** for the selected agent.
- **`/chat`, spec 0043:** every turn is kept in a thread on loop-engine, so a reload loses nothing. For an admin, a **Threads** column beside the agents lists the selected agent's threads (title, message count, last time; **Show archived**), with **+ New thread**, an archive or restore button on each and pills for a linked task (to `/work?task=<id>`) and run (to `/runs/<id>`); a click reads the thread back, and `?agent=<id>&thread=<id>` opens one. The header shows the thread's title and its links; an archived thread is read-only until restored (Clear is gone: a new thread is the empty page). The history sent to the model is the thread's answered prompts and replies, never a refused prompt or its receipt; a refused turn stays in the thread as an amber (blocked) or red (error) receipt with its code. Each reply has **Create Task** (a drawer: its first line as the title, the reply and where it came from as the description, the agent as assignee, label `from-chat`, posted to `/api/v1/workbench/tasks` and linked onto the thread, then **Open in /work**) and **Assert Fact** (a drawer on loop-engine's ontology, or the bundled copy and saying so: the agent's `status`, `inferred` from the reply as evidence, which loop-engine hashes and does not keep; then **Open /facts**). Under 1,240px the agents become a picker, under 900px the threads too.
- **`/agents`, spec 0043, the Coordination Graph:** a switch above the Studio, **Roster & Studio** | **Coordination Graph** (`?view=graph`, and `&filter=handoffs|capabilities|runtime`). The graph (`src/lib/coordination-graph.ts`, drawn by `src/components/CoordinationGraphSvg.tsx` in plain SVG) lays out three lanes from the page's own read: Agents; Capabilities (each agent's skills, an unverified slug marked; its granted tools; the saved connectors, each joined by spec 0046's `bound` edge to the agents bound to it and unlinked otherwise); Runtime (models, their providers, and box targets). Edges between agents come from the `/work` board, read on the server by the same rules as `/work` (`loadCoordinationWork`): handoff events from the timelines of at most 12 recently changed tasks, `depends_on`, assignee to claimer and creator to assignee; an actor that is not a workbench agent is named in a note, not drawn. Clicking a node (or Enter) lights its neighbourhood and opens the Node Inspector: for an agent, its role, skills, model and provider, box and active tasks with **Edit in Studio** and **Open /work**; for any other node, the agents that use it. Filters All, Agents & Handoffs, Capabilities and Runtime, with counts. With loop control off, no agents or no tasks, it says so and draws nothing made up. Under 1,100px the inspector goes under the graph, and on a phone the graph scrolls inside its card.
- **Spec 0044, the subscription harnesses:** `/connect` has the acpx workers' panel, **Harness workers** since spec 0049 (`src/components/HarnessWorkers.tsx`, read on the server with the rest; spec 0049 moved each subscription's Quick Connect into the Providers & Harnesses grid): each acpx worker with its display name, host label (`agent-box`), harness chips, a state pill (online, busy, stale, offline), its heartbeat's age and active job, the queue by harness, and **Quick Connect** for Claude Max (acpx) and Codex Plus (acpx), which saves the keyless provider and its unpriced `<provider>/default` model and then shows it connected; with no worker, the command that starts one (on c1, `workerToken` and `workerRoute` are enabled through Gateway `apps`, as above). The provider form hides the key fields for an `acpx_harness`. `/chat` shows a queued turn as "Running via claude-acpx on agent-box…", polls `/api/v1/workbench/harness/jobs/{jobId}` every 1.5 seconds for at most ten minutes and then reads the thread back; each reply with a context has a provenance pill (`3 skills · 4 facts · ontology v2.0`, and `via claude-acpx`), the skills by slug in its accessible name. `/runs/[runId]` shows a **Lease** panel (owner, state, heartbeat age, expiry; from `loop.runs`, an older schema reading as no lease) and marks a step an engine decided (`deterministic · blast_radius`) or a harness ran (`via codex-acpx`).
- **Spec 0045, the secret vault:** `/connect` reads `GET /api/v1/workbench/secrets/status` for an admin (no one else sees a key field). With the vault writable, every provider modal (each slot and a custom one) and every connector drawer (the six quick-connect systems and a custom one) has an **API Key / Token** password field (`autoComplete="new-password"`, a show/hide toggle) and **Save & Test** (`src/components/VaultKeyField.tsx`): the typed key leaves React state before any request, `POST /api/v1/workbench/secrets` stores it, the row is saved with `vault:providers/<id>` or `vault:connectors/<id>` and `••••<last 4>`, and the probe runs. A stored key shows a green **Key saved in vault** pill with **Replace key** and **Remove key** (`DELETE /api/v1/workbench/secrets/{namespace}/{slug}`, then the reference cleared); cards show **In vault**. An `openbao:` or `env:` reference sits in a closed **Advanced** disclosure. With the vault off, a muted note names its backend and the reference field shows directly. The three routes (`src/lib/secret-vault.ts`) are an admin's only, even to read; a change needs the action header and a same-origin `Origin`; every answer is `Cache-Control: no-store`; namespace, slug and value (1 to 8,192 bytes, no control character) are checked before any call; no body is logged and no answer holds the value. `/facts?view=ontology` shows **Projected to facts-db** with the sha256's first 12 hex digits, the counts and the sync time from loop-engine's `projection`, else **Projection out of date** or **Not projected to facts-db**.
- **Spec 0084, the Vault workspace and the human-only reveal:** `/connect/guardrails?view=vault` is `src/components/VaultWorkspace.tsx`: the backend loop-engine reports (OpenBao KV v2, Kubernetes Secret, Local File or Disabled), a SOPS (`age`) line saying bundles are not read here, links to OpenBao's and Vaultwarden's UIs when their settings are set, namespace tabs (All, Credentials, Providers, Connectors) with a search, and a bounded scroll table of references, each masked, with **Reveal** (15 seconds, then hidden; Hide or the tab hidden hides it at once), **Copy**, **Rotate / Edit** and **Delete** (confirmed). The form stores a value (namespace `credentials` by default; a 32-character CSPRNG password on request) by `POST /api/v1/workbench/secrets`; **Copy SOPS template** copies key names, placeholders and the `sops -e` command, never a value. `POST /api/v1/workbench/secrets/{namespace}/{slug}/reveal` (`revealSecret` in `src/lib/secret-vault.ts`) answers `{secret_ref, value, hint, revealed_at}` only to a signed-in admin, from this site (a same-origin `Origin` required, `X-Central-Hub-Action: 1`, `X-Central-Hub-Reveal: human`), no-store; loop-engine records each reveal's actor and reference on its change trail. hub-mcp has no tool that reaches it, and `vault:credentials/*` is never named by a row or read by a live call.
- **Spec 0046, live boxes and connector actions:** `/agents`' Box / Sandbox tab has **Live Box & Watch** under the Job and NetworkPolicy card (`src/components/AgentBoxWatch.tsx`, an admin's only; anyone else is told so and nothing is called): a status bar, **Live K8s boxes enabled** with the target, namespace and active count or **Manifest preview mode · dry-run launch available**; **Launch Box** (a dry run while loop-engine's live boxes are off); the agent's recent boxes; and the selected box's feed, lifecycle (blue), stdout, stderr (red) and terminal (accent) lines, polled with `?after_seq` every 2 seconds while it runs (**Auto-refresh**), **Stop Box**, and a terminal bar that sends a command (an allowlisted program, no shell) or a `# note` and shows its output at once. Tools & MCP has a **Connectors** group, a switch for each saved connector, saved as the agent's `connector_ids`; the Coordination Graph draws each as an Agent → Connector `bound` edge and the Node Inspector lists them. `/connect` has **Run Action** on each GitHub and Obsidian card (`src/components/ConnectorRunAction.tsx`): an action (list pull requests or issues, repository info, read a file; search notes, read a note, list a folder), its fields and **Run**, the answer as cards or text with a **JSON** toggle. The routes (`src/lib/box-live.ts`: `/api/v1/workbench/boxes`, `/boxes/status`, `/boxes/{boxId}`, `/boxes/{boxId}/exec`, `/boxes/{boxId}/stop`; and `/api/v1/workbench/connectors/{connectorId}/execute` in `workbench-control.ts`) are admins only (the box reads too), a change from the app's own pages, checked before any call (a shell character or a climbing path never leaves the app), every answer `no-store`, every box line masked again for a key's shape and a connector answer still holding one refused whole; loop-engine's refusal `code` is passed on only from `ACTION_CODES`, with the app's sentence.
- **Change the lists:** the skills, tools, templates, provider slots and connectors are plain data in `src/lib/workbench-catalog.ts`; `tests/workbench-ui.test.ts` keeps `hub-mcp`'s tool names and the restated rules equal to the server's, and `tests/hub-mcp-tools.test.ts` writes out `hub-mcp`'s `39` tools (`25` read-only, including ASK-25's `hub_capability_list` and `hub_capability_query`, and `14` admin-gated control tools), the list `services/mcp/tests/test_tool_inventory.py` proves the server registers; change both together when `hub-mcp` gains or loses a tool.

### Connectors, the marketplace and the agent box

[Spec 0042](../specs/0042-skills-marketplace-connectors-and-agent-box-builder.md) makes what an agent may use real. `/connect` reads the connectors and the marketplace on the same first read (`loadWorkbench(..., ['connectors', 'marketplace'])`; the other pages never read them), and `src/components/ConnectCapabilities.tsx` draws both tabs:

- **MCP & Connectors:** `hub-mcp`'s card, its `39` tools in two labelled groups (`25` read-only; `14` admin-gated control tools, amber) with the skills catalog's pin (`jonhill90/skills @ dc7989d`, read from the catalog), then each saved connector (`loop.workbench_connectors`) with its probe status, endpoint host, latency, access mode (read-only or approval-gated), `secret_ref`, masked hint and whether loop-engine can find its key; **Test** asks its keyless health path once. **Connect System** opens a drawer (kind, id, name, endpoint, access mode, `secret_ref`, hint, notes), and a quick-connect card is shown for each of Proxmox, Grafana, OPNsense, Keycloak, Obsidian and Azure OpenTofu not yet saved, each with an example endpoint to replace. An endpoint is https to a named host, or http to loopback or a cluster Service only for a connector with no `secret_ref`, and holds nothing that looks like a key (checked again in every answer); an `env:` reference names a `HUB_CONNECTOR_*` or `LOOP_ENGINE_CONNECTOR_*` variable.
- **Marketplace & Skills:** jonhill90/skills at the pinned commit (`src/lib/skills-catalog.json`, the same bytes as loop-engine's, which CI compares), 44 skills and three plugins, searchable and filtered by category or installed, each with its sha256 prefix and pin; **Install**, an enabled switch and uninstall change `loop.workbench_plugins`, and **Assign to agent** adds a skill to an agent at the version read. With loop control off it shows the bundled catalog and changes nothing.

On `/agents`, the Skills tab is the same catalog with `pinned @ dc7989d` and a pin badge on each skill, and an amber **unverified slug** pill for each saved skill the catalog does not have. The Box tab keeps its controls and adds **K8s Job & NetworkPolicy Spec**, read from `GET /api/v1/workbench/agents/<id>/box-spec` when the tab opens: the target's readiness (`Manifest ready · c1`, `Talos cluster not attached`, `Azure OpenTofu not attached` or `No box configured`), the security chips and checklist read back from the manifests, and the YAML with **Copy YAML**. Nothing is applied from the hub.

The routes are `/api/v1/workbench/connectors` (`GET`, `POST`), `.../connectors/{connectorId}` (`PATCH`, `DELETE`), `.../connectors/{connectorId}/test` (`POST`), `/api/v1/workbench/plugins` (`GET`, `POST`), `.../plugins/{pluginId}` (`PATCH`, `DELETE`; the id's `:` sent as `%3A`), `/api/v1/workbench/marketplace` (`GET`) and `/api/v1/workbench/agents/{agentId}/box-spec` (`GET`), under the workbench's rules: off with no call, a session to read, an admin from the app's own pages to change.

## The task board

`/work` ([spec 0039](../specs/0039-multi-agent-work-coordination-and-task-board.md)) shows the agents' shared queue that `loop-engine serve` keeps in `loop.work_tasks` and `loop.work_events`, read on the server before the first paint (`src/app/work-board-view.ts`, `loadWorkBoard` in `src/lib/work-board.ts`) with the workbench's agents for the pickers, and changed through these routes, under the workbench's rules above (off with no call while `LOOP_ENGINE_API_URL` is unset; reads for anyone signed in; changes for admins from the app's own pages):

| Path | What |
|---|---|
| `/api/v1/workbench/tasks` | `GET` with `status`, `assignee`, `priority`, `repo`, `label`, `limit` (1 to 500): the tasks, `total` and `counts_by_status`; `POST` a new task (`title`, and the other fields) |
| `/api/v1/workbench/tasks/{taskId}` | `GET` the task and its newest 200 events; `PATCH` `expected_version` and the fields to change (`409` when it changed since) |
| `/api/v1/workbench/tasks/{taskId}/claim` | `POST` `{"expected_version"?, "force"?, "force_reason"?}`: hold it (`409` when another agent does, unless forced with a reason) |
| `/api/v1/workbench/tasks/{taskId}/release` | `POST` `{"expected_version"?, "note"?, "force"?, "force_reason"?}` |
| `/api/v1/workbench/tasks/{taskId}/handoff` | `POST` `{"to_agent", "note", "status"?, "expected_version"?}`: give it to another agent, the hold cleared |
| `/api/v1/workbench/tasks/{taskId}/comment` | `POST` `{"body"}` |

**The actor** of every change is the signed-in person's own user name (the session's name, lower-cased, any character outside `a-z 0-9 . _ -` as `-`, at most 64, else `owner`); a body naming `actor` is refused, since the task's history keeps it for good. The bodies are checked as loop-engine checks them (`src/lib/work-board-catalog.ts` restates its patterns, kept equal by `tests/work-board.test.ts`), text that looks like a credential is refused, and each answer is kept to the contract's fields.

- **The page:** the counts (`ready · in progress · in review · blocked`), **Kanban Board** or **Table / Queue** (`?view=table`), **New Task**; search, priority pills, an assignee (the workbench's agents, or Unassigned) and a repo; six columns, each card with its priority (P0 red, P1 amber, P2 blue, P3 slate), repo and spec, assignee and a lock while claimed, checklist progress, its loop run and **Inspect**. The inspector (`?task=<id>`) edits the fields, ticks the checklist, claims (or takes over with a reason), releases, hands off to an agent with the next status and a note, and shows the history with an Add Comment box; from 1200px it is two columns. A `409` reloads the task and says so. Read-only for anyone but an admin with loop control on.
- **With loop control off:** the board is read from schema loop through the runs reader (`HUB_FACTS_DSN`, `src/lib/runs-pg.ts`), read-only and without history, or the page says Not connected.
- **The Task DAG** (spec 0040, `?view=dag`, `src/components/WorkDagSvg.tsx`): the third view draws the tasks as a task organization graph on the dotted canvas, in layers by what each waits on (`depends_on`), parallel tracks side by side, left to right (top to bottom under 720px): each card with its status's accent bar, its priority, a green **Ready** dot or an amber **Blocked by N**, and a lock with the holder while claimed; an arrow from each task to each task waiting on it, solid once the first is done and dashed while it blocks. A click opens the same inspector. The new-task drawer and the inspector take **Depends on** (ids, comma-separated, or added from a picker of the board's tasks, at most 20); loop-engine refuses one that closes a cycle (`400`), and `blocked_by` and `dag_ready` come from loop-engine on every task (a read-only copy has no dependencies).

## The knowledge graph

`/facts` ([spec 0041](../specs/0041-knowledge-graph-engine-ontology-and-runtime-facts.md)) reads the notebook's and the runtime facts together (above) and works out the rest in the page (`src/lib/kg.ts`, loop-engine's `graph_analyze.py` restated, kept equal by `tests/spec0041.test.ts`):

- **Views:** Living graph (the default since spec 0050), Evidence cells, Table and **Ontology** (`?view=ontology`, also a default on `/profile`): the ontology's version and where it came from (loop-engine's live copy when loop control is on and answers, else the app's bundled `src/lib/ontology.json`, a byte-for-byte copy of loop-engine's `schemas/ontology.json` that CI compares), its entity kinds, predicates (with `single-valued` and `dependency` badges), trust grades with the evidence each needs, evidence kinds and rules.
- **Contradictions (N):** an amber strip when two active facts give one subject different values of a single-valued predicate (`status`, `version`, `verdict`, `model`, `delivered_receipt`), each with its values and sources and a **Focus** that opens the subject on the graph, where it is ringed amber.
- **Source badges:** every fact says `runtime` (blue) or `notebook` (slate), in the table, the graph's inspector and the cells.
- **Blast radius and path:** picking an entity on the graph shows **Blast radius (N impacted downstream)** (what fails with it, along `runs_on`, `reads`, `writes`, `depends_on`, `uses`, `blocked_by` and `includes`, each pill with its hop) and **Find path to…**, whose shortest chain of facts is listed and lit on the graph. `?focus=<entity>&path_to=<entity>` opens the graph so.
- **+ Assert Fact** (admins, loop control on): a drawer with the entity kind and slug, the ontology's predicates, the object, the trust grade with the evidence kinds it allows, the evidence reference and text (hashed by loop-engine, never kept) and the runtime fact it supersedes, if any; it posts and reads the page again. `?assert=1` opens it.

| Path | What |
|---|---|
| `/api/v1/workbench/ontology` | `GET`: loop-engine's ontology, checked for its shape |
| `/api/v1/workbench/facts` | `GET` with `subject`, `predicate`, `trust_grade`, `include_superseded`, `limit` (1 to 1,000): loop-engine's runtime facts; `POST` one fact (`subject`, `predicate`, `object`, `trust_grade`, `evidence_kind`, `evidence_ref`, and `evidence_sha256` or `evidence_text`, and `supersedes_fact_id`, `source_run_id`): `201`; an ontology refusal is `400` with `errors`, each `{field, code, message}`; a fact superseded twice is `409` |

Both follow the workbench's rules above (`src/lib/facts-control.ts`): off with no call while `LOOP_ENGINE_API_URL` is unset; a read for anyone signed in; an assertion for an admin from the app's own pages, written as `web:` and the signed-in person's user name (a body naming `actor` is refused); text that looks like a credential is refused.

## Scheduled loops, the open-weight lane and Run Task DAG

[Spec 0047](../specs/0047-operational-loops-scheduler-and-open-weight-lane.md) adds four things to the pages, each through loop-engine and under the workbench's rules (off with `LOOP_ENGINE_API_URL` unset: `503` `loop_control_not_configured` and no call; on: a valid session, and a change an admin's from this site with `X-Central-Hub-Action: 1`; the schedules are an admin's, reads too).

- **The schedules routes** (`src/lib/schedules-control.ts`): `GET` and `POST /api/v1/workbench/schedules`, `PATCH` and `DELETE /api/v1/workbench/schedules/{scheduleId}`, and `POST /api/v1/workbench/schedules/{scheduleId}/trigger` (Run Now, `202` with the run id), loop-engine's `/workbench/schedules*`. Every one is an admin's, the list too (a schedule holds no secret, its payload a run's inputs and `dry_run`, but the routes are admin-only); a change also needs this site's `X-Central-Hub-Action: 1` and `Origin`. The id (`sch-` and 8 to 64 hex digits), the body (name, `graph_id` as a file name or a graph id, `interval_seconds` 60 to 604,800, inputs in snake_case with nothing shaped like a key) and the query are checked before any call; the answer is rebuilt to the contract's fields, a `last_error` or input still shaped like a key masked; a refusal is the app's own sentence for loop-engine's status (`too_many_runs`, `invalid_graph`, `not_found` and the rest), never its text. In `openapi/hub-api.yaml` (77 operations then, 81 with spec 0049's skill sources) and `/harness`.
- **`/loops`** (until spec 0076, which gave it its own page; see [below](#screen-fit-pages-loops-the-control-plane-and-the-studio-builder-spec-0076)) rendered the Runs page: above the runs, a **Graph catalog** (spec 0049: **Loop Definitions**) of every valid graph from the `GET /graphs` the page already made (an admin's start form or the graph view; spec 0053: else the bundled graphs, for every visitor), the seven operational graphs badged (spec 0048: see below); and the **Scheduled Loops** panel (`src/components/ScheduledLoops.tsx`), read on each request: a head badge that says **Scheduler active · ticks every N s** or, honestly, **Scheduler paused (manual Run Now available)** when loop-engine runs without `--enable-scheduler`; each schedule's name, graph, interval in words, dry run or live, inputs, next run (or paused), its last run linked to `/runs/<id>` and its last error; an Enable/Pause switch, **Run Now**, Delete, and **New Schedule** (name, a graph from the catalog, an interval, `key=value` inputs, dry run and enabled). Anyone else sees **Admins only** and the page makes no schedules call for them.
- **The Fast Open-Weight lane on `/connect`** (`src/lib/open-weight.ts`, `src/components/LaneBadge.tsx`): a provider answers its `lane` (`api`, `open_weight_fast`, or `subscription`, an acpx harness's alone) and the last live call's `tokens_per_sec`, a model its `latency_ms` and `tokens_per_sec`; the app checks both ways (a lane the kind cannot have is `400` before any call, and an answer with one is `502`). Each provider card, model row and `/agents` roster card shows a **Speed / Lane badge**: **Subscription · acpx**, **Open-Weight · fast** or **API**, with the measured latency and tokens a second when there are some. Spec 0049 made open-weight a lane of the one Providers & Harnesses grid, not a section of its own. The quick-connect presets are cards there (OmniRoute's open-weight route at an example endpoint to replace — reached from c1 through the `vps-egress` proxy when the platform's `vpsEgressEnabled` and `vpsEgressHost` are set, as on c1 — Groq, Cerebras, Together, a local vLLM and a local Ollama): **Connect** opens the provider form filled in, its lane `open_weight_fast` and its key in the write-only vault field (`vault:providers/<id>`; none for a local server), and once saved, **Add N suggested models** adds its open-weight models. The provider form takes the lane for any provider but a harness. A chat reply's receipt adds its tokens a second.
- **Run Task DAG on `/work`** (`src/components/RunTaskDag.tsx`, `src/lib/task-dag-run.ts`): a task that is not closed and has sub-tasks (`parent_task_id`) shows its sub-task count, and to an admin on the live board **Run Task DAG** on its card, its table row and in the inspector (with **Max parallel**, 1 to 16, default 3). It starts `task-dag-execute.json` with `{"parent_task_id", "max_parallel"}` through `POST /api/v1/runs`, live when loop-engine runs live runs (the page asks `GET /graphs` for an admin) and else a dry run, which reads the board and changes nothing, and links the run it started. Spec 0056: it also sends `dispatch_child_runs` and `child_graph` (child runs are on by default, shown as a **child runs** chip; the inspector adds **Child runs** and **Child loop**, one of `CHILD_GRAPHS`, default `pr-review-loop.json`), so each ready sub-task gets a child run of its own while the DAG run waits `WAITING_CHILDREN` without holding a slot.


### The graph catalog (spec 0048; nineteen graphs since spec 0057)

[Spec 0048](../specs/0048-saga-ontology-evolve-and-topology-routing-loops.md) adds four operational graphs (sixteen then; [spec 0057](../specs/0057-graph-evolution-composer-and-e2e.md) adds three delivery graphs, nineteen in all). `src/lib/operational-graphs.ts` names the seven operational loops and their badges. They are Central Hub's own (spec 0049 corrected the claim that arXiv:2608.21156v2 names them): `G-Exec · task DAG waves`, `G-Recover · error recovery`, `G-Contradict · contradictions`, `G-Saga · compensating rollback`, `G-Onto · ontology evolution`, `G-Evolve · graph metrics`, `G-Topology · reliability routing`); every other graph is a delivery loop.

- **The Graph catalog**, headed **Loop Definitions (19)** since spec 0057 (`src/components/GraphCatalog.tsx`, a client component) on `/loops` and `/runs`: beside its heading, a pill bar **All 19**, **Operational 7**, **Delivery 12** (the counts of the graphs listed; the one shown `aria-pressed`), filtering the list in the browser with no call; each operational graph carries its badge.
- **A run's page** shows its graph's badge beside the graph id; the graph view's picker adds the short badge (`G-Saga`) to an operational graph's option.
- Tested in `tests/spec0048.test.ts`.
## The Connect workspace, brand marks and /work epics (spec 0049)

[Spec 0049](../specs/0049-brand-logos-connect-workspace-custom-marketplaces-and-work-epics.md) splits `/connect` into five sections. Each is its own route under one tab strip (`ConnectNav` in `src/components/ConnectClient.tsx`; `CONNECT_TABS` in `src/lib/workbench-catalog.ts`), read on the server as `/connect` always was:

| Route | Section | What it holds |
|---|---|---|
| `/connect` | AI Models & Harnesses | One **Providers & Harnesses** grid (`src/lib/connect-catalog.ts`): the saved providers, then each one that can be connected and is not, each once. The offers are the subscription harnesses' Quick Connect, the direct APIs' slots and the open-weight presets. Spec 0036's `ollama` slot is gone: the local Ollama is the `local-ollama` preset, and any saved Ollama on loopback or a cluster Service takes its place. Lane pills **All**, **Subscriptions**, **Open-Weight**, **API** and **Local** narrow saved and unsaved alike, with counts. Below the grid: **Available Models** and the acpx **Harness workers** |
| `/connect/identity` | Identity & Access | The sign-in provider as the app is set (`src/lib/identity.ts`, from `src/lib/auth/config.ts`'s settings, never the client secret): off, misconfigured (and why) or on, with its issuer, Keycloak realm, client, allowed and admin groups, discovery link and who is signed in. A saved Keycloak connector's status. Cards for Keycloak, authentik, Microsoft Entra ID, GitHub (through a broker) and generic OIDC, each with what pointing sign-in at it takes. Nothing here changes sign-in |
| `/connect/systems` | Systems & Infrastructure | `hub-mcp`'s `39` tools, the saved connectors and quick-connect cards. Spec 0049 adds GitHub, OpenBao, Kubernetes (c1), Paperclip and Tailscale to spec 0042's six (and spec 0078 adds Cloudflare). The connector kinds `openbao`, `kubernetes`, `paperclip` and `tailscale` are loop-engine's too, probed keyless at `/v1/sys/health`, `/version`, the URL itself and `/api/v2`. On c1, GitHub (`git_forge`), Cloudflare (public HTTPS) and Paperclip / OmniRoute on the VPS (through the enabled `vps-egress` proxy) are reachable; an in-cluster OpenBao (while `openbaoInCluster` is false), Obsidian and LAN lab hosts remain blocked by `loop-engine`'s egress NetworkPolicy and carry spec 0059's c1 egress badges |
| `/connect/extensions` | Marketplaces, Plugins & Skills | The **Sources** registry above the bundled marketplace (below) |
| `/connect/guardrails` | Guardrails & Vault | The **Secret Vault**: its backend (Kubernetes Secret, OpenBao or file; c1 uses `k8s-secret`), whether it is writable and the references it holds, an admin's only. Then spec 0036's policy gate, agent ceilings and today's spend |

`/connect?tab=connectors`, `marketplace` (or `skills`) and `policies` answer `307` to their sections. `?connect=1` still opens the provider form on `/connect`. The breadcrumb names a section (`Central Hub / Connect / Identity & Access`).

- **Brand marks** (`src/lib/brand-icons.ts`, `src/components/BrandIcon.tsx`) replace spec 0036's two-letter monograms on every provider, harness, model row, identity provider, connector and agent tile. An agent's tile is its primary model's provider's mark. A mark is vendored path data (Simple Icons, CC0) or plain geometry drawn here. Its colour is a `--brand-<slug>` token in `tokens.css`, 3:1 or more against the surface and raised fills in both themes. An unknown slug draws a box, never letters. Where each mark comes from: [brand-icons-provenance](brand-icons-provenance.md). Add a mark as that page says.
- **The skill source registry** (`src/components/SkillSourcesPanel.tsx`, `src/lib/skill-sources.ts`, `src/lib/skill-sources-control.ts`):
  - The bundled `jonhill90/skills` comes first. After it come the sources an admin adds, each with its kind, URL or line count, ref, an on/off switch, Edit and Delete.
  - **Add Marketplace / Plugin Repo** takes a name, an https repository URL on a public host and a ref. **Author Custom Skill** takes a name and a `SKILL.md`, starting from a template.
  - The routes are `GET` and `POST /api/v1/workbench/skill-sources`, and `PATCH` and `DELETE /api/v1/workbench/skill-sources/{sourceId}`. They pass to loop-engine's `/workbench/skill-sources*`, which keeps the sources in `loop.skill_sources`.
  - Every route is an admin's, the list too. A change also needs this site's `X-Central-Hub-Action: 1` and `Origin`.
  - The id (`src-` and 8 to 64 hex digits) and the body are checked before any call: an https URL on a public host, no user, query or `..`; a ref of `[A-Za-z0-9._/+-]`; no word shaped like a key; a kind fixed once made. The answer is rebuilt to the contract's fields.
  - Registering a source fetches nothing: agents are still given the pinned catalog.
- **`/work`** (`src/components/WorkBoardClient.tsx`, `src/lib/task-dag-run.ts`):
  - The New Task drawer and the inspector take a **Parent Task / Epic**, `parent_task_id`. The picker offers open tasks, never the task itself or one below it, epics first.
  - A **Depends On** multi-selector shows the chosen tasks as chips. The ids may still be typed.
  - The inspector says whether a task is an epic, a sub-task or top-level. **Add sub-task** opens the drawer under it, so an epic's DAG can be built in the browser and started with **Run Task DAG**.
  - **Auto-refresh (5s)** reads the live board and the open task's history again every 5 seconds while the tab is showing. The choice is kept in the browser under `hub-work-auto-refresh`, and it is off until chosen.
- Tested in `tests/spec0049.test.ts`.

## The living graph, the dictionary and the box builder (spec 0050)

[Spec 0050](../specs/0050-living-knowledge-graph-visual-dictionary-box-builder-and-execution.md):

- **`/facts`' living graph** (`src/components/LivingKnowledgeGraph.tsx`, model `src/lib/living-graph.ts`) is the page's default view.
  - **The picture:** a canvas of up to 250 nodes. The server, and a browser with no script, draw spec 0030's static SVG. Spec 0052 replaced spec 0050's orbits and value leaves with constellations (below).
  - **Moving around:** drag the background to pan; zoom with the wheel, **+**, **−** or **Reset**; drag a node to pin it (double-click releases it).
  - **Filters:** **Search and focus…**, the kind pills, the grade pills, and the **Bi-temporal validity scrubber** (**Valid at** and **As recorded at**).
  - **Picking a node** ripples and lights its impact neighbourhood: every fact two hops each way, upstream in blue, downstream in `--cat-3`. The inspector shows that neighbourhood, the node's live agent touches, spec 0041's blast radius and path, and each fact's provenance.
  - **Hologram · Living Brain** (on by default) draws a lattice, glow, pulses on the active edges and agent touch rings in the dark theme, and a blueprint grid in the light one.
  - **Agent touch rings** come from runtime facts' actors, live and delivered runs (the 40 changed most recently, from `HUB_FACTS_DSN`) and, with loop control on, `/work` tasks and handoffs. The page reads them with its one cookie read.
  - **Motion:** `prefers-reduced-motion`, or Reduced motion on `/profile`, stops every animation.
- **Spec 0052, the real graph** ([spec 0052](../specs/0052-real-data-facts-constellation-and-above-the-fold-ux.md)):
  - **Its own read:** with `view=graph` the page also calls `queryGraph` (`src/lib/facts.ts`). It reads up to `GRAPH_LIMIT` (1000) facts, or the address's `limit`, with relationships (an object that is a row of `entities`) first, and each named entity's `kind` and `label` from `entities` in the same read-only transaction. `/api/v1/facts`, the table and the cells keep `LIMIT_MAX` (200). In `http` mode the graph gets the API's bounded answer and no labels.
  - **Kinds and labels:** each node shows its `entities.label` (cut to 24 characters) and its `entities.kind`, else its id's prefix: the runtime's kinds and `project`, `area`, `note`, `research_batch`, `handbook_page`, `repository` (GitHub's mark), `decision` and `requirement`.
  - **Values:** a fact with a plain value is folded into its entity, shown in the inspector and the hover card. **Show values** draws them as leaves.
  - **Layout:** each entity hangs off its busiest neighbour, so notes, research batches and handbook pages gather round their project or area. The hubs are packed on a spiral fitted to the stage; springs, repulsion and collision settle it.
  - **Labels:** placed greedily in stage pixels, never overlapping, the busiest first, fading in with degree and zoom.
  - **Hover or pick:** the Neighbour Spotlight dims the rest to 0.12.
  - **The first screen:** the description and the filter form fold into **About this view** and **Filter query**, the strip into one line beside the view switch, and the time scrubbers into **Time travel**. On 1440×900 the canvas starts at about 300 px.
- **Spec 0063, `/facts` in 3D** ([spec 0063](../specs/0063-webgl-3d-graph-facts-and-home.md)): the default view is **3D WebGL** (`src/components/Graph3DStage.tsx`), drawn by `src/lib/webgl-graph-3d.ts` (WebGL 1, no package) and laid out by `src/lib/facts-graph-3d.ts`.
  - **The view switch:** **3D WebGL**, **Fibonacci Brain**, **2D Flat** and **Compiled Wiki**.
  - **Layout and picture:** a seeded 3D force layout over a Barnes-Hut octree, each constellation a cluster round its hub, with glowing sprites (lit spheres in the light theme), curved depth-faded edges, a starfield and grid floor with the hologram on, and comets on the edges agents' events name.
  - **Moving around:** drag to orbit, shift-drag to pan, wheel or pinch to zoom, double-click to fly to a node. Search and focus fly the camera.
  - **Labels:** on a 2D canvas over it, placed as above, the top 12 hubs always.
  - **Fallback:** with no WebGL the page draws 2D Flat.
  - **For the harness:** the stage publishes `window.__HUB_GRAPH_METRICS__` and `window.__FACTS_GRAPH_STATE__` (renderer, settled, `lit_pixel_ratio`, NaN positions) and carries `data-renderer="webgl-3d"` (`canvas-2d` for the 2D canvas).
- **`/dictionary`:** spec 0050's 18 terms, each with its own SVG diagram, a "not to be confused with" box and how much of it is built. [Spec 0055](../specs/0055-complete-animated-visual-dictionary.md) replaced them (below).
- **Box Builder & Templates** (`src/components/BoxTemplateBuilder.tsx`), on `/systems#systems-box-builder` since spec 0067 (`/agents?view=boxes` redirects there): an admin's saved templates, and a form for a new one:
  - **The form:** an image preset pinned by digest or your own `@sha256`, the argv keep-alive, sliders for CPU, memory, disk and timeout, the egress policy and its hosts, and the connectors it is for.
  - **The preview:** loop-engine's Job and NetworkPolicy with its checklist, or the browser's preview of the same shape (`src/lib/box-template-preview.ts`).
  - **Save**, **Delete**, and **Launch Box from Template** (a dry run by default).
- **The Live Coordination Timeline** (`src/components/CoordinationTimeline.tsx`) sits beside `/agents`' Coordination Graph. It lists handoffs, claims, runs and box launches, and **Auto-refresh (5s)** reads `/api/v1/runs`, the board and the boxes again.
- **`/work`:** **Max parallel** takes the theme's surface, border and text.

| Path | What |
|---|---|
| `/api/v1/workbench/box-templates` | `GET`: the templates (`{box_templates, count}`); `POST` one (`name`, `base_image`, and optionally `description`, `command`, `cpu_millicores`, `memory_mb`, `ephemeral_mb`, `timeout_seconds`, `egress_policy`, `allowed_hosts`, `connector_ids`): `201 {box_template}` |
| `/api/v1/workbench/box-templates/{templateId}` | `PATCH` the fields named: `{box_template}`; `DELETE`: `{deleted, template_id}` |
| `/api/v1/workbench/box-templates/preview` | `POST` an unsaved template, and optionally `agent_id`: its manifest YAML and checklist; nothing is kept |
| `/api/v1/workbench/boxes` | `POST` now takes an optional `template_id` |

Each box template route is an admin's, even to read, with loop control on. A change is checked for same-origin and carries the actor. The routes check the body as loop-engine does before any call: an argv never a shell, no metacharacter, a digest-pinned image, bounds in range, public host names only, no key.

## Honest first screens (spec 0053)

[Spec 0053](../specs/0053-honest-first-screens-and-starter-seeds.md) makes every default page say something visual and true with zero rows in schema `loop`, which is the live cluster's state and spec 0051's gate.

- **The empty state:** `src/components/EmptyStateVisual.tsx` draws every empty state: a small SVG picture, a heading, one line saying why, and an action. Use it for any new empty state; a bare "Nothing here." is refused by `tests/spec0053.test.ts`.
- **Page heads:** a top page opens with `<div className="wb-page-head"><h1><Icon size={24} aria-hidden="true" /> Title</h1>…</div>`. The shell's top-bar trail is the only breadcrumb, so a page draws none of its own.
- **Wide pages:** since [spec 0076](../specs/0076-screenfit-layout-dedicated-loops-page-and-studio-builder.md) every page's `main` is fluid, the full width beside the menu (`max-width: none`, padding `clamp(16px, 2.2vw, 48px)`); `widePage()` in `src/lib/nav.ts` still marks the graph, board and cockpit pages (`main.wide`) for rules that bleed a drawing to the column's edges. Never cap a page container in px; cap a paragraph in `ch`.
- **A second address:** `ALIASES` in `src/lib/nav.ts` maps an address served by another page to its menu link. Since spec 0076 it is empty: `/loops` has its own link.
- **`/`:**
  - **The hero:** since [spec 0066](../specs/0066-systems-map-notebook-3d-dashboard-studio-and-feedback-pins.md), the Systems × Agents map (`src/components/SystemsAgentsMap.tsx`); see [the section below](#systems-map-notebook-3d-studio-and-feedback-pins-spec-0066). Spec 0053's orbital SVG and spec 0063's 3D orbital brain are gone.
  - **An empty run board:** shows the night-shift grid, idle (spec 0054: `NightShiftDeck`, live once a job runs; `src/components/NightShiftPreview.tsx` remains `/runs`' and `/work`'s still preview).
- **`/runs`:** `RunsCockpit` always renders, with its own empty state. Loop Definitions shows to every visitor: loop-engine's list, or the bundled graphs under a **bundled with this build** pill. With loop control off, the graph view draws a bundled topology.
- **`/harness`:** the Loop graphs group is a gallery of thumbnails (`src/components/LoopGraphGallery.tsx`, `src/components/GraphThumb.tsx`, drawn with the same `layoutGraph` as `/runs`).
- **`/work`:** an empty board is one panel, with ghost lanes, the night-shift strip and **New Task**. The six columns return with the first task.
- **`/agents`:**
  - **No workbench agent, or none readable:** the editor area and the roster show the starter planner, reviewer and builder as blueprint cards (`src/components/StarterBlueprints.tsx`), each marked **Starter blueprint · not yet activated**.
  - **`/agents/<id>`:** opens on `AgentIdentity`, its only h1: a role pictogram (`src/components/RolePictogram.tsx`), capability tags and a status pill.
- **`/systems`:** a rack per Proxmox node with CPU, RAM and disk bars per host. With no snapshot it shows a dashed rack, **Awaiting live host probe**.
- **`/connect/guardrails`:** a spend gauge ring against the agents' summed daily USD caps, and a policy-gate pictogram (`src/components/GuardrailVisuals.tsx`).
- **`/notebook`:** since spec 0066, its whole vault as a 3D graph in place of spec 0053's orbit card (see below).
- **The bundled graphs:** `src/lib/bundled-graphs.json` is `scripts/sync_bundled_graphs.py`'s copy of loop-engine's graphs, because the app never reads loop-engine's files. **When a graph changes,** run `python3 -I scripts/sync_bundled_graphs.py` in the same change; CI runs it with `--check`.
- **The starter blueprints:** `src/lib/starter-blueprints.ts` writes out the agents loop-engine's `seed-starter` creates. **When the seed's agents change,** change it too; `scripts/test_spec0053_copies.py` compares the two. A page never writes a row: an admin seeds with `loop-engine seed-starter` ([the runbook](../runbooks/run-and-test-loop-engine.md)).

## What the agents are doing (spec 0054)

[Spec 0054](../specs/0054-x-research-live-visual-interactions.md) draws the agents' work on every default page from one event stream. Its coverage matrix names each pattern's component, event contract, route, reduced-motion and idle behaviour.

- **The contract:** `src/lib/hub-activity-stream.ts` defines `HubActivityEvent` (21 kinds, each with a verb) and its normalizers (`fromRuns`, `fromRunDetail`, `fromWork`, `fromFacts`, `fromContradictions`, `fromBoxes`, `normalizeActivity`). The projections each component draws are pure functions there. **When loop-engine records a new run event kind,** map it in `RUN_EVENT_KIND` (a kind named like an activity kind passes through as it is) and add it to the test's recorded day.
- **The server read:** `src/app/activity-view.ts`'s `activityView()` reads a page's first events: the newest runs, the steps of the few still going, and, with loop control on, the board's hand-offs. Pass in any source the page already read, so nothing is read twice.
- **Live:** `src/components/useHubActivityStream.ts` polls `GET /api/v1/runs` and `GET /api/v1/runs/{runId}` every 20 s, only when the page's runs read answered (`poll`). It pauses on a hidden tab and stops on unmount. `useReducedMotion()` reads the system's setting and `/profile`'s.
- **The components:** `src/components/interactions/`, one import from its `index.ts`. Each takes events (or a projection, or live counts) and draws its own idle state. Each route's deck (`decks.tsx`) calls the hook and lays out its parts: `HomeActivityDeck` and `NightShiftDeck` on `/`, `RunsActivityDeck` on `/runs`, `RunDetailActivityDeck` on `/runs/<id>`, `AgentsActivityDeck` on `/agents`, `AgentDetailDeck` on `/agents/<id>`, `WorkActivityDeck` on `/work`, and `NotebookActivityDeck` on `/notebook` (spec 0076 removed `HarnessFlowAtlas` from `/harness`). `/facts` draws the same projections on its canvas with `interactions/canvas.ts`.
- **Motion:** `src/styles/motion.css` (imported by `app/layout.tsx`) holds the eleven `hub-*` keyframes and their classes, the `--hub-dur*` and `--xr-*` tokens, and the components' `xr-*` styles. Its last block freezes them all under reduced motion. **For a new animation,** add a `hub-*` keyframe here, not in `app.css`, so the freeze covers it; `tests/spec0054.test.ts` refuses an animation that names another keyframe. Draw particles with a CSS motion path, never SMIL.
- **The rule:** a component never invents an event, a timer or a random number (the test refuses all three in `interactions/`).

## The complete visual dictionary (spec 0055)

[Spec 0055](../specs/0055-complete-animated-visual-dictionary.md) makes `/dictionary` every word of the owner's words inbox (1,453) and every term of the paper arXiv:2608.21156v2 (996), each with an animated picture, and the paper's 5,190-word page index.

- **The data:** `src/lib/dictionary-data/` (`words-entries.json`, `pdf-terms.json`, `pdf-vocab-index.json`, `manifest-meta.json`), read only by `src/lib/dictionary.ts` on the server.
  - **To refresh it** from the notebook's two manifests, from the repository root:

    ```
    python3 -I scripts/import_dictionary_data.py --owner-name <name> \
      --words-manifest <dictionary-words-manifest.json> --pdf-manifest <dictionary-pdf-manifest.json>
    ```

    Pass the same three arguments with `--check` to prove the files are the manifests' byte for byte.
  - **CI** runs `python3 -I scripts/import_dictionary_data.py --check` with no manifest: counts, ids 1 to 1,453, families and each file's sha256.
- **The pictures:** `src/lib/dictionary-visual-engine.ts`, Canvas 2D only.
  - **Sixteen seeded families**, and a routine of its own for each X-research word 1436 to 1453.
  - **Text** is never under 11px; colours are the theme's tokens.
  - **To add a family:** add it to `FAMILIES`, `FAMILY_LABELS`, `FACTORIES` and `FAMILY_PERIOD_MS`, and to the import's `FAMILIES` with its stems, then rerun the import.
- **The animation:** `src/components/dictionary/AnimatedTermVisual.tsx` registers each canvas with the page's one scheduler.
  - **Only on-screen canvases** are animated: one `IntersectionObserver` and one `requestAnimationFrame` loop.
  - **Pixel ratio:** at most 2.
  - **Reduced motion:** one still frame at t = 0.5 and no loop.
  - **Metrics:** in `window.__HUB_DICTIONARY_METRICS__`.
- **The page:** `src/app/dictionary/page.tsx` renders the first 24 cards for `?source=` (`all`, `words`, `pdf`, `xr`), `?category=`, `?q=` and `?page=`.
  - **Every later page** comes from `GET /api/v1/dictionary` (same parameters; `facets=1` adds the counts and categories), drawn by `src/components/dictionary/DictionaryExplorer.tsx`.
  - **On the page:** the coverage strip, source pills, a category menu, a debounced search with the paper's word index, a pager with jump-to-page, and a detail drawer with a larger picture, Pause and a scrub slider.

## The notebook's own word pictures (spec 0060)

[Spec 0060](../specs/0060-dictionary-bespoke-notebook-visuals.md) draws every one of the 1,453 words with its own routine: words 101 to 1453 with the owner's notebook routines, and words 1 to 100 by hand. It also draws the 99 paper terms that name one of those words with that word's routine. Every other entry gets a concept picture labelled from its meaning.

- **The packs:** `src/lib/dictionary-visuals/packs/<script>.ts`, one per notebook drawing script (thirteen), generated and never edited.
  - **Words 1 to 100:** `packs/foundations.ts` is written by hand, because the notebook draws these words as live HTML, not Canvas 2D. It reads only the theme's colour variables, so it holds no hex colour. After changing it, rerun the import below so the meta has its new sha256.
  - **Loading:** `packs/index.ts` imports each pack dynamically, so a page fetches only the chunks its cards use.
  - **The meta:** `visuals-meta.json` holds each pack's pages and word numbers, the paper-term matches and every file's sha256.
- **To refresh them** from the notebook's words folder, from the repository root:

    ```
    python3 -I scripts/import_dictionary_visuals.py --owner-name <name> --source-dir <the notebook's words folder>
    ```

    - **Proof of no drift:** pass the same arguments with `--check` to prove the packs are the scripts' byte for byte.
    - **CI** runs `--check` with no folder: each file's sha256, the pages against `words-entries.json`, and no private address, path or name.
    - **A new private example in a script** (an address, a path) fails the run. Add its replacement to `EXACT` or `CONTEXT` in the script.
- **The kit:** `src/lib/dictionary-visuals/kit.ts` runs a pack's page on a stub of the notebook page, maps the notebook's colour variables to the slate tokens, and scales each routine's 220 × 80 box into the card.
  - **A throwing routine** falls back to its concept picture.
  - **Counts** are in `window.__HUB_DICTIONARY_BESPOKE__`.
- **The cards:** `visual` (the routine's draw key, or empty) and `visualFrom` (for a paper term, the word it borrows from) come from `src/lib/dictionary.ts`. A card shows a **notebook** chip or a **concept** chip.

## The container image

```
docker build -t hub-app .
docker run --read-only --tmpfs /tmp -p 3000:3000 hub-app
```

The build context is `services/web` (the folder these commands run in) and holds its own `Dockerfile` and `.dockerignore`. CI builds and tests this image on every pull request (the `image` job). Nothing is pushed anywhere yet: where the image is stored is open ([central-hub-app D-0004](../decisions/0004-where-the-app-image-is-stored.md)).

## The API and its contract

Pages get data through one client, `src/lib/hub.ts`. It has a `local` mode (default) and an `http` mode (`HUB_API_MODE=http`, `HUB_API_URL=...`). The API is described in `openapi/hub-api.yaml` (`106` operations: `/api/v1/catalog`, `/api/v1/agents`, the notebook, systems and work paths, `/api/v1/facts` with `/api/v1/facts/stats`, `/api/v1/runs` with `/api/v1/runs/{runId}`, `/api/v1/dictionary`, `/api/v1/capabilities`, `/api/v1/workbench/paperclip/overview`, `/api/v1/studio/dashboards*`, and the workbench/control routes). It is read-only apart from the opt-in loop control `POST`s, Studio persistence and workbench changes above, which the contract tests check answer `503` while loop control is off (`contract/loop-control.test.ts`, `contract/workbench.test.ts`, `contract/capabilities.test.ts`). A replacement backend is acceptable when it passes the contract tests against its URL:

```
HUB_API_URL=http://127.0.0.1:3000 npm run contract
```

## Swappable parts

Each part has an exit path; see the [PRD](../PRD.md) and the [component register](../standards/0001-components.md).

## The graph-engineering runtime (spec 0056)

[Spec 0056](../specs/0056-graph-engineering-runtime-execution-and-saga.md) is mostly loop-engine's. On the web app's side:

- **`POST /api/v1/runs/{runId}/fork`** (`src/app/api/v1/runs/[runId]/fork/route.ts`, `loop-control.ts`'s `fork` action): `{"step": N, "run_id"?, "start"?}`, checked before any call (a whole step from 0 to 10,000, a run id, a boolean), passed to loop-engine's `POST /runs/<id>/fork` under spec 0025's rules: off without `LOOP_ENGINE_API_URL` (503, no call), admins only, from the app's own pages. `201` when the fork was made and not started, `202` when it was started. It is in `openapi/hub-api.yaml` (`forkRun`, `ForkRequest`) and `/harness` lists it (88 operations).
- **`WAITING_CHILDREN`** is a run status the runs reader, the cockpit (`⋔`), the home board's Running bucket and `/runs`' in-flight verdicts all know: a run parked while the child runs it started go on.
- **Run Task DAG** sends child runs, as above.

## Graph evolution, the composer and the new loops (spec 0057)

[Spec 0057](../specs/0057-graph-evolution-composer-and-e2e.md) is mostly loop-engine's. On the web app's side:

- **Agent messages on a run's timeline:** the run detail reads an `agent_message` event's body (`runs-pg.ts`'s `EVENTS_SQL`, `runMessage` in `src/lib/runs.ts`): its direction (`out`, `in` or `ack`), the two runs, the two agents, the channel, the type and a summary of at most 200 characters, never the payload. `/runs/<runId>`'s event table names the exchange (`messageText`), and the activity stream draws it as an `agent_coordination` event from the sending agent to the receiving one. OpenAPI's `RunEvent` has the kind and its optional `message`; the full message query stays loop-engine's `GET /runs/<id>/messages`.
- **Nineteen bundled graphs:** `bundled-graphs.json` and `tests/fixtures/loop-graphs/` gain `provenance-loop`, `hook-loop` and `zeroshot-loop`, and carry the reshaped `graph-evolve` and `ontology-evolve`; `/loops`, `/runs` and `/harness` draw all nineteen.
- Tested in `tests/spec0057.test.ts`.


## Usable agent boxes: terminal and watch (spec 0058)

[Spec 0058](../specs/0058-usable-agent-boxes-image-token-tty-and-watch.md) is mostly loop-engine's and the agent box image's. On the web app's side, behind one setting:

| Setting | Meaning |
|---|---|
| `HUB_ENABLE_BOX_TTY` | `1` or `true` (exactly) turns on a box's interactive terminal and watch view; anything else, or unset (the default), leaves them off. Read by the server on each request, not at build time, so one image serves both. loop-engine must also allow them (its `LOOP_ENGINE_BOX_TTY`) |

| Path | What |
|---|---|
| `/api/v1/workbench/boxes/{boxId}/tty` | `POST {"cols"?: 1..500, "rows"?: 1..200}`: `201 {session}`, a new terminal session in a running live box |
| `/api/v1/workbench/boxes/{boxId}/tty/{sessionId}` | `GET ?after=<byte offset>&wait_ms=<0..5000>`: `{session, output_b64, offset, next_offset, closed, truncated}`, long-polled; `POST {"input"?: ≤ 8192 characters, "cols"?, "rows"?}`: `{session}`; `DELETE`: `{session}`, closed |
| `/api/v1/workbench/boxes/{boxId}/watch` | `GET ?snapshot=1`: `{box_id, enabled, status, bind, port, detail, snapshot_b64}`, the box's read-only watch sidecar |
| `/api/v1/workbench/boxes/status` | gains `tty_transport` (`off`, `k8s`, `local`), `box_tokens_enabled` and `watch_default_enabled`, each off or false when loop-engine does not say |

- **The order** (`src/lib/box-tty.ts`): loop control off is `503` with no call; a change (`POST`, `DELETE`) not from the app's own pages is `403`; no session `401`, not an admin `403`; then, with the setting off, `404 {"error": "the box terminal is off (HUB_ENABLE_BOX_TTY)", "reason": "not_found", "code": "box_tty_off"}` and no call. The box id (`bx-` and hex), session id (`tty-` and 32 hex), query and body are checked next (`400`). Each answer is rebuilt to the contract's fields, every one checked; loop-engine's `ws_path` is not passed on. Its refusal codes `tty_disabled`, `box_not_running`, `too_many_sessions`, `no_such_session` and `session_closed` come with the app's own sentence. Every answer is `no-store`.
- **No WebSocket:** loop-engine also speaks RFC 6455 on these paths, but a Next route handler cannot upgrade a connection, so the browser uses the HTTP long poll and POSTs only.
- **The Box tab** (`AgentBoxWatch.tsx`): on, a running live box offers **Open interactive terminal** (`src/components/BoxTerminal.tsx`): xterm.js and its fit addon, loaded by a dynamic `import()` in the browser only. It opens a session at the screen's size, polls with `wait_ms=2000`, sends keystrokes gathered for 20 ms, sends a new size when the panel is resized, and **Close session** (or leaving) deletes it. A status line shows the transport, size, bytes each way and how it closed. If xterm.js cannot load, a plain-text screen and a line input take its place. Below it, the **Watch** panel (`src/components/BoxWatchPanel.tsx`) reads `/watch?snapshot=1` every 3 seconds while it is on screen, with badges for the sidecar and the snapshot as text. Off, the tab says: "Interactive terminal is off — set HUB_ENABLE_BOX_TTY=1 (and loop-engine's LOOP_ENGINE_BOX_TTY) to enable it." and "Watch sidecar disabled". The one-shot command bar stays either way.
- **Parts:** `@xterm/xterm` 6.0.0 and `@xterm/addon-fit` 0.11.0 ([component register](../standards/0001-components.md)); the plain-text fallback is the exit path.
- Tested in `tests/spec0058.test.ts` and `contract/workbench.test.ts`; `/harness` lists 93 operations.

## Actionable connectors, the approval queue, marketplace import and Paperclip (spec 0059)

[Spec 0059](../specs/0059-connectors-approval-queue-marketplace-and-paperclip.md) is mostly loop-engine's. On the web app's side:

| Path | What |
|---|---|
| `/api/v1/workbench/connectors/{connectorId}/execute` | Every action of loop-engine's catalog (`CONNECTOR_ACTIONS` in `workbench-control.ts`): GitHub (and `create_pr`), Obsidian, and the read-only inspect actions of Proxmox (`list_nodes`, `list_vms`, `node_status`), Grafana (`health`, `list_dashboards`, `list_alerts`), OPNsense (`firmware_status`, `interface_stats`, `gateway_status`), Keycloak (`realm_info`, `list_clients`, `list_groups`), OpenBao (`sys_health`, `list_mounts`, `list_kv_keys`, key names only), Kubernetes (`list_namespaces`, `list_pods`, `list_deployments`) and Paperclip. A write (`comment_issue`, `create_pr`, `append_note`, `paperclip_create_task`, `paperclip_update_status`) on an approval-gated connector answers `202` with status `queued` and `data {approval_id, approval_status}`: it waits in the queue, never run on the spot. `limit` and `number` are whole numbers, `draft` true or false |
| `/api/v1/workbench/approvals` | `GET ?status=pending\|approved\|rejected\|executed\|failed\|all&limit=1..200`: `{approvals, count, pending}`, newest first. Admins only, its reads too: a queued write's params may hold a comment's text |
| `/api/v1/workbench/approvals/{approvalId}/approve` | `POST {"note"?: ≤ 500 characters}`: `{approval, result}`, the action run once by loop-engine and its receipt kept; a decided approval is `409` `approval_not_pending` |
| `/api/v1/workbench/approvals/{approvalId}/reject` | `POST {"note"?}`: `{approval}`; it never runs |
| `/api/v1/workbench/marketplace/import` | `POST {"source_id", "path"?, "item"?, "install"?, "sha256"?}`: what a registered skill source's manifest declares (`200`), or one item installed (`201`), fetched by loop-engine at the source's pinned ref. Admins only, from the app's own pages |
| `/api/v1/workbench/paperclip/status` | `GET`: `{enabled, proxy {configured, hosts}, c1_egress, actions, connectors}`. Any signed-in caller; `enabled` is false unless loop-engine's `LOOP_ENGINE_PAPERCLIP_ENABLED` is on |
| `/api/v1/workbench/paperclip/overview` | `GET ?connector_id=&company=&limit=`: read-only live VPS Paperclip fleet overview `{enabled, connector_id, company, agents, tasks, routines, note}` surfaced on `/agents`, `/work`, `/loops` and `/chat` via `VpsFleetStrip` |

| Setting | Meaning |
|---|---|
| `LOOP_ENGINE_VPS_EGRESS_PROXY`, `LOOP_ENGINE_VPS_EGRESS_HOSTS` | The same two settings loop-engine reads (`c1-egress.ts`, `checkEndpointUrl`): with the proxy set, a connector's endpoint may be `http` with a `secret_ref` to a named host on the comma list (the VPS's tailnet name, reached through the vps-egress proxy). Unset (the default), nothing changes: an address literal, an unlisted host, or no proxy is refused as before |
| `LOOP_ENGINE_VPS_EGRESS_PORTS` | Spec 0075: the ports the proxy lets through (default `3100,20128,18789`), as loop-engine reads them; a provider's base_url is proxied only on one of them (`proxiedTarget`) |

- **The order** (`src/lib/approvals-control.ts`, `marketplace-import-control.ts`, `paperclip-control.ts`): loop control off is `503` with no call; a change not from the app's own pages `403`; no session `401`; not an admin `403` (approvals and import); then the id (`apr-` and 24 hex), query and body are checked (`400`), one call, and the answer rebuilt to the contract's fields, every one checked, a row still holding a key's shape refused whole (`502`). loop-engine's refusal `code` is passed on only from `ACTION_CODES` or the import's `IMPORT_CODES`, with the app's sentence. Every answer is `no-store`.
- **c1 egress badges** (`src/lib/c1-egress.ts`, `src/components/C1EgressBadge.tsx`): each saved connector carries loop-engine's `c1_egress` (or, from an older loop-engine, the app's own verdict by the same rule), and each quick-connect template is judged by its kind and example endpoint. loop-engine's NetworkPolicy on c1 allows DNS, facts-db and public HTTPS on 443 only, so Proxmox, OPNsense, Grafana, Keycloak and Obsidian, any loopback, cluster or private name, and any other port wear **Unreachable from c1** (danger on its fill); Paperclip, and an in-cluster OpenBao, wear **Needs egress switch** (warn) until the vps-egress proxy or `secretVault: openbao` is on; a reachable one wears nothing. The reason is the badge's title and screen-reader text; both colours pass 4.5:1 in both themes.
- **`/connect/systems` Integrations catalog (spec 0129):** `src/components/PackModsCatalog.tsx` above the client groups every integration by its manifest `category` (All plus six category filter buttons, with counts) with a search; each card shows the live state from `/api/v1/packs/probe-status` (live, auth needed, degraded, offline, or no fresh probe, never invented), a **Widgets provided by this Integration** list with **Add Widget to Workspace** (appends a `pack-widget` block to the Studio Home page) and **Inspect Live** (probe type, last measurement, expiry, mode). An integration is never a skill.
- **Harness Connect drawer (spec 0130):** every `Agent Harnesses` pack card and GitHub has **Connect**, opening `src/components/HarnessConnectDrawer.tsx` (the shared centered `Modal`) with five options: **1-Click Sign-In** (the default; `/api/v1/harnesses/connect` and `/api/v1/harnesses/connect/<sessionId>`, admin + same-origin, proxying loop-engine's in-memory `/workbench/harness/auth-sessions` broker; an honest 503 without a worker), **Browser Terminal** with the copyable login command, **VM Desktop** (noVNC / Neko), **API Key** (badged *Optional · Bills per token*, the vault quick-connect) and a copyable **SSH Command**. Addresses come from `HUB_HARNESS_TERMINAL_URL`, `HUB_HARNESS_DESKTOP_URL` and `HUB_HARNESS_SSH_TARGET` (private DNS names only; raw IPs are refused), else `/screens?filter=terminal|desktop`.
- **`/connect/systems`:** the **Approval queue** panel (`src/components/ApprovalQueue.tsx`) above the saved systems lists the pending writes (connector and action, a one-line params summary, who asked and when, the run) with **Approve** and **Reject** and an optional decision note; with none, "No write actions are waiting for approval". A viewer is told the queue is an admin's, and nothing is called. **Run Action** is on every kind with actions now, and on an approval-gated connector offers its writes too, as **Queue for approval**. A **Paperclip** card (`PaperclipStatusCard.tsx`) says "Paperclip: off (disabled switch)" until loop-engine's switch is on, with the proxy's state, the egress badge and the adapter's actions.
- **`/connect/extensions`:** each enabled skill source has **Inspect** (loop-engine fetches its manifest and answers its items, each with its version, category and declared capabilities) and then **Install** per item, pinned to the manifest's sha256 seen at inspection.
- Tested in `tests/spec0059.test.ts` and `contract/workbench.test.ts`; `/harness` lists 98 operations (99 since spec 0066).
- Spec 0075 widens the same settings to an `openai_compatible` model provider; see [its section](#omniroute-through-the-vps-egress-proxy-spec-0075).

## Systems map, notebook 3D, studio and feedback pins (spec 0066)

[Spec 0066](../specs/0066-systems-map-notebook-3d-dashboard-studio-and-feedback-pins.md) replaces three decorative pictures with views that show real wiring, and adds two tools for laying out and reviewing the app.

- **`/`: the Systems × Agents map.** `src/components/SystemsAgentsMap.tsx` draws it from `src/lib/systems-map.ts`:
  - **What it draws:** the six agents between the core services (hub-mcp, loop-engine, facts-db, Notebook) and the outside world (GitHub, c1 Cluster, VPS / Paperclip, OpenBao).
  - **Where the flows come from:** the bundled loop graphs. An agent runs in loop-engine and reads through hub-mcp. It reaches a system when a graph it has a node in names a tool bound to that system (`TOOL_SYSTEMS`). `SYSTEM_LINKS` holds the services' own wiring.
  - **The counts:** read on the request (loop graphs, hub-mcp's tools, facts, notes). One that cannot be read says **Unavailable**.
  - **Pulses:** an activity event from the last 15 minutes (`PULSE_WINDOW_MS`) pulses the system it touched and the flow from its agent. With no event the map says **Quiet**.
  - **When a loop graph names a new tool,** add its words to `TOOL_SYSTEMS` if it reaches a system.
- **`/harness`:** the loop lab has no orrery any more. The pipeline, walkthrough, tool graph, cooldowns, C4 diagram and topology graph stay (spec 0076 replaced the flow atlas with the control-plane map).
- **`/notebook`: the vault in 3D.** The page has two views, `/notebook` (the 3D graph) and `/notebook?view=folders`.
  - **Reading the vault:** `vaultFiles()` in `src/lib/notebook.ts` walks the checkout with the reader's own rules. It skips hidden folders, follows no link out of the root, and reads at most 2,500 notes of 64 KiB each.
  - **Parsing:** `src/lib/notebook-graph.ts` turns the files into notes and links: `[[target]]`, `[[target|alias]]`, `[[target#heading]]`, `[[folder/target]]` and relative `.md` links, none inside code.
  - **The API:** `hub.ts`'s `notebook.graph()`, served at `GET /api/v1/notebook/graph` (in `openapi/hub-api.yaml`). The route is behind the same sign-in as the rest of the notebook; with no notebook it answers `503`.
  - **Drawing:** `src/components/NotebookGraph3D.tsx` draws it with the same WebGL 1 engine as `/facts`; `src/lib/notebook-graph-3d.ts` is its pure half. It has folder chips, a search that flies the camera to a note, a hover spotlight, and a click or double-click to open the note.
  - **With no notebook connected,** it says so in the graph's place.
- **`/studio`: the dashboard studio** (Tools menu since spec 0067). `src/components/DashboardStudio.tsx` uses `src/lib/studio.ts`:
  - **Starting points:** five presets and twelve widgets. Eleven are live panels drawn by the same components as their pages; the twelfth is a blank prompt box.
  - **Editing:** a 12-column grid, laid out with HTML5 drag and drop or the arrow buttons. Widths are 3, 4, 6, 8 or 12 columns and heights S, M or L.
  - **Saving:** the layout is kept in `localStorage` under `central-hub-studio-v1`, checked when read back (spec 0080 also keeps it on the server; [below](#mcp-gateway-forwarding-studio-dashboards-on-the-server-and-the-cloudflare-pin-spec-0080)).
  - **Export layout brief:** copies or downloads the layout as Markdown and JSON.
  - **To add a widget,** add it to `WIDGETS` and `WIDGET_IDS` and draw it in `DashboardStudio`'s `body()`.
- **The top bar's Pin mode:** `src/components/PinFeedbackOverlay.tsx`, beside the theme toggle on every page.
  - **Pinning:** with Pin on, the element under the pointer is outlined and named. A click takes a one-line note and a severity (Fix, Replace, Remove, Idea) and leaves a numbered badge there.
  - **Saving:** pins are kept in `localStorage` under `central-hub-pins-v1` (`src/lib/feedback-pins.ts`).
  - **The Pins drawer:** lists every page's pins, jumps to or deletes one, copies a Markdown brief and downloads JSON. Nothing is sent anywhere by itself; spec 0067 adds Copy JSON and Send to /work (below).
- Tested in `tests/spec0066.test.ts`.

## Menu, program backlog, centered Agent Builder, systems cards and Pin to /work (spec 0067)

[Spec 0067](../specs/0067-nav-backlog-systems-modal-and-pin-work.md):

- **The side menu:** four sections and twelve links (see [The shell](#the-shell)). `/harness` is labelled Architecture and Profile lives in the avatar menu. Search still finds Runs by "loops" and Architecture by "harness".
- **`/work`'s Program Backlog** (`src/components/WorkBacklog.tsx`; since spec 0070 the first panel under the page's head):
  - **Reading:** `readNotebookBacklog()` in `src/lib/notebook.ts` reads `04-resources/04a-assets/04ad-data/central-hub-backlog.json` inside `HUB_NOTEBOOK_DIR`. It resolves the real path and refuses anything outside the root, refuses a file over 2 MiB (512 KiB before spec 0070), bounds the read, and never throws.
  - **Parsing:** `src/lib/backlog.ts` keeps each item's id, title, wave, status, repo, gate, dependencies, pull request and note.
  - **Showing:** a KPI bar, wave pills, status, wave and repo filters, a search box, and 50 rows at a time. With no file it says why.
  - **Closed** like the rest of the notebook while sign-in is off (unless `HUB_ALLOW_OPEN_DATA=yes`).
- **New Agent on `/agents`:** a centered modal (`.wb-center` and `.wb-dialog`), at most 780px wide and 88vh tall, with its body scrolling. Escape, a backdrop click or the close button shuts it.
- **`/systems`:**
  - **Connected Systems cards** (`src/lib/systems-overview.ts`): c1 Cluster, Proxmox, facts-db, hub-mcp, loop-engine, OpenBao, GitHub and App VPS. Each card is live, configured, degraded or off, from this request's reads only.
  - **No addresses:** a card never shows an address or a connector's name. Reasons are scrubbed of URLs and IPs.
  - **Below them:** the Proxmox racks, then the Box Builder & Templates moved from `/agents`. `systemsView()` in `src/app/workbench-view.ts` reads what the cards and the builder need.
- **The Pin:**
  - **Measuring:** a pin keeps its element's size, viewport place, font size, colours and test id (`geom` in `src/lib/feedback-pins.ts`), shown in the popover, the drawer, the brief and the JSON.
  - **Buttons:** the drawer copies Markdown or JSON. **Send to /work** posts one pin as a task to `POST /api/v1/workbench/tasks` (`pinTaskBody`).
  - **Who may send:** only when the layout's `controlAllowed()` says this viewer is an admin with loop control on. Otherwise the button is off and the drawer says why.
- Tested in `tests/spec0067.test.ts`.

## First screens, an honest backlog and a phone's polish (spec 0070)

[Spec 0070](../specs/0070-ux-overhaul-first-screen-backlog-mobile-polish-and-xr-closure.md):

- **`/work`:** the head, then the Program Backlog, then the live coordination (one row while no task event is read), then the board.
  - **Buckets** (`src/lib/backlog.ts`): Verified done (done, verified, closed), Merged (awaiting proof), Waiting on owner and Open. Merged is never counted as done; the completion bar and each wave's done count are verified done only.
  - **Views:** Active / Open (the default: everything not verified done, in progress first), Waiting on owner, Merged (awaiting proof), Verified done and All, each a pill with its count.
- **`/`:** a Program Backlog card under the first screen's grid (`src/components/BacklogSummaryCard.tsx`, from `hub().notebook.backlog()`): Verified done of the total with its bar, and the open, waiting on owner and merged counts, each linking to `/work`; with no backlog it says why. The Systems × Agents line wraps. At 640px or narrower the overnight counts and the milestone track wrap inside their cards and the map gains a touch list of its systems.
- **`/facts`:** at 640px or narrower the grade and kind pills fold behind a `Filters · N facts` button on the search's row, the stage is 320px and the dock follows it straight away, so both are on the first screen. The dock's waffle lights the squares of the facts the events touched (`waffleLive()` in `src/lib/facts-xr-dock.ts`). Each 3D node drifts a little round its place (`idleDrift()` in `src/lib/facts-graph-3d.ts`), still under reduced motion.
- **`/runs`:** with no event read, the deck's views below its top row (radar, org chart, verdict sorter) fold into one closed **More live views** row.
- **`/agents`:** an idle scene says "standing by" once.
- **`/harness`:** the C4 legend reads "CC0/MIT brand marks & custom system icons" and names the boxes drawn in-house; the hopping tag takes the first place clear of every label and dot (`placeHop()` in `src/lib/loop-topology.ts`).
- Tested in `tests/spec0070.test.ts`; the real-data gate's checks are in [the harness runbook](../runbooks/run-the-real-data-visual-harness.md).

## An ask card on every first screen and an agent roster that comes alive (spec 0071)

[Spec 0071](../specs/0071-home-ask-card-mobile-and-agents-roster-stat-sheet.md):

- **Graph runs, attributed to agents** (`src/lib/agent-roster.ts`): a loop event at a node is the event of the agent that node runs as (`graphAgents()`, `attributeToAgents()`); a run is one of an agent's sessions when a step at one of its nodes settled (`runsOfAgent()`, `agentSessions()`, `liveSessions()`).
- **`/`:** the Default-if-no-reply card is I7's NEEDS YOUR CALL card: who waits and where, the 24h deadline bar and `No reply by HH:MM UTC → stays paused (fail-closed)`, its edge pulsing. With no ask it says `All clear — no pending escalation; asks show their 24h default here.` over an empty 24h track and the default an ask would take. At 640px or narrower it comes first, before the overnight strip and the milestone track, so all three are on a phone's first screen. The head is a hero band and each first-screen card is raised in its own tone, in both themes.
- **`/agents`:** the page opens on the roster (`RosterGrid` in `src/components/interactions/AgentRoster.tsx`): one card per workbench agent or sheet, and each starter blueprint no agent has taken as a dashed ghost node. Each card has its role picture in a status aura (working, waiting, asleep, ghost), its bot head, model, box, skills, tools and loops, its live activity, its sessions and its page. The agent cursor lands on the agent acting most recently, or is parked and says so. Labels wrap; none is cut.
- **`/agents/[agent]`:** I1's stat sheet (`StatSheetI1`): the heading, the sheet's purpose, the rules, then six rows (Skills, Tools, Loops, Ceiling, Box, Runs) that fill row by row; a row the events touch is lit. Beside it the sessions list (the agent's runs: status, node, verdict badge, link to `/runs/[runId]`; the page reads the steps of its loops' newest 8 runs) and the fleet as cards with bot heads and the cursor, then the newest turn.
- Tested in `tests/spec0071.test.ts`; the real-data gate's checks are in [the harness runbook](../runbooks/run-the-real-data-visual-harness.md).

## The last XR beats, fired by recorded events (spec 0072)

[Spec 0072](../specs/0072-recorded-runs-and-facts-xr-beats.md):

- **`/runs`:** the deck's views, under the escalation bar:
  - the night shift with a thread from its brief to each filled tile, and the task pick-up sprite hopping from tile to tile in pick-up order (`PickupSprite`, `pickupHops()`), beside the terminal agent tree;
  - the newest delivered run's verified stamp (`RunStampCard`: check bars filling one by one, the stamp flashing and landing, advisor moments and the session log), beside the hand-off Sankey, whose particles travel along its bands;
  - the search fan, which a `gather` step now opens, beside the swarm.

  The compact verdict sorter sends particles along its judges' trajectories, drifts the newest verdict's lane name and climbs to its counts.
- **`/facts`:**
  - **The 3D stage:** every sphere is glossy in both themes. The busiest hubs get a cluster bubble and an orrery, lit when an event lands in them, and the newest event's agent cursor sits at its node. The Fibonacci Brain draws the bubbles and orreries too.
  - **The dock:** the spotlight draws the spotlit node's local graph.
  - **The Compiled Wiki:** it opens at `/facts#wiki`, lights and opens the entities the events touched, badges every sentence with its evidence grade, gives every entity a row of grade cells, and shows the tangle becoming the tree.
- Tested in `tests/spec0072.test.ts`; the real-data gate's checks are in [the harness runbook](../runbooks/run-the-real-data-visual-harness.md).

## The last twenty open items (spec 0073)

[Spec 0073](../specs/0073-home-start-run-facts-dock-fold-hop-target-and-beat-sheet-parity.md):

- **`/`:**
  - The hero's quick actions start with **Start a run**, which jumps to `/runs#start`, the start form (`RunControls`' `id="start"`).
  - The Default-if-no-reply card draws each ask's own question under "Needs your call", above its 24h bar. The question comes from the graph's ask node (`askQuestionMap()` over the bundled graphs); an unknown graph's ask says a question waits at its node.
  - A phone's first screen holds the hero, the ask card, the overnight strip, the milestone track and the night shift; the Systems × Agents map follows them.
- **`/facts`:**
  - On a desktop the dock rises beside the toolbar, and its spotlight, waffle and proof trail (one line a step) all end above a 1440x900 fold. On a phone it is a strip of three tiles under a 220px stage.
  - The waffle has I5's headline and five number blocks, counting up.
  - The proof trail has the fixed asserted / certified / rejected / unasked legend, says when the checker refuses a line, and marks an unverified step "returned unasked".
  - A Tangle → tree chip (the Compiled Wiki's own outline, small) opens `/facts#wiki`.
- **`/harness`:** the hopping tag has a stem from its caret to the rim of the node it names (`placeHop()`'s `stem` and `tip`, `hopTarget()`).
- **`/dictionary`:** a notebook routine that draws the same frame at every moment (`isStill()`, tried once offscreen) gets the engine's sweep (`paintSweep()`), so every card animates.
- **Beats:**
  - a contradiction's CONTRA pill;
  - the sorter's drifting label clear of its bin;
  - each agent's bot head in its own tone (`agentTone()`);
  - `/runs`' night shift footer: JOB n · its name, the jobs on hold, and READY once none is going.

  The spec lists each beat left out on purpose and what is drawn instead.
- Tested in `tests/spec0073.test.ts`; the real-data gate's checks are in [the harness runbook](../runbooks/run-the-real-data-visual-harness.md).

## The final eleven beat-sheet items (spec 0074)

[Spec 0074](../specs/0074-final-beat-sheet-visibility-real-telemetry-and-truthful-omissions.md):

- **`/facts`' dock:**
  - On a phone the stage is 184px and the three tiles are compact, not cut. The waffle tile is headed by I5's whole headline and lists its five blocks one line each. The trail tile has its verdict, its step dots, the refusal or "returned unasked" and the four-state legend.
  - The legend counts each state over the facts drawn (`trailCounts()`).
  - On a desktop each block carries its grade's cell and its meaning as its title, and "returned unasked" sits before the step's value.
- **Under `/facts`' graph** (`FactsBeats.tsx`, `facts-beats.ts`):
  - the Compiled Wiki's preview (its tree, its `COMPILED WIKI · LINKED` tag, the evidence sources fed and its entries, the touched entries), opening `#wiki`;
  - the live log: the READER / WRITER / CHECKER / REVIEW role row, then the newest agent events with their time, an agent box's terminal line as typed under its agent's tag;
  - the citation matrix;
  - Ask your brain, which sends the question to `/chat`.
  - The contradictions strip says REVIEW REQUIRED · both sources kept.
  - `/facts` and `/runs` now read the agent boxes as `/runs/[runId]` does (an admin's, loop control on).
- **`/runs`:**
  - The verdict sorter labels each filled bin with the cost its steps reported (`loop.steps.cost_usd`), or "unpriced", and its header the total, or "cost not reported".
  - The terminal tree counts the forks and marks each forked run with its source and step (the run's `forked_from_run_id` and `forked_from_step` inputs).
  - The search fan labels its active route, steps the refinement stepper and draws the metric strip (breadth, depth, tokens, exploration, critic, diversity).
  - Once a box is read, the box card sits beside the task pick-ups.
- The spec lists every beat of the eleven items: drawn, replaced, or left out with its own true reason.
- Tested in `tests/spec0074.test.ts`; the real-data gate's checks are in [the harness runbook](../runbooks/run-the-real-data-visual-harness.md).

## OmniRoute through the VPS egress proxy (spec 0075)

[Spec 0075](../specs/0075-omniroute-provider-over-vps-egress-proxy.md) lets an `openai_compatible` provider (OmniRoute on the VPS) be saved and called through the vps-egress proxy. On the web app's side:

- **Saving** (`checkBaseUrl`, `checkProvider` in `src/lib/workbench-control.ts`): an `openai_compatible` base_url, `http` or `https`, is accepted when `proxiedTarget` (`src/lib/c1-egress.ts`) allows it:
  - `LOOP_ENGINE_VPS_EGRESS_PROXY` is set;
  - the host is a name on `LOOP_ENGINE_VPS_EGRESS_HOSTS`, never an address, and the list itself names no address, loopback or cluster Service;
  - the port is on `LOOP_ENGINE_VPS_EGRESS_PORTS`.

  For example `http://<the VPS's tailnet name>:20128/v1`, with its key in a `secret_ref`. Every other kind, an unlisted host, another port, an address, or no proxy is refused as before (`400`, no call). loop-engine checks it again.
- **The badge** (`providerC1Egress`, `C1EgressBadge`): each provider row carries loop-engine's `c1_egress`, checked by `providerOut`. The AI Models & Harnesses card wears it as a connector card does:
  - **Needs egress switch** for a tailnet name, or a name on one of the proxy's ports, that the deployment does not allowlist;
  - **Unreachable from c1** for a private, loopback, cluster or off-443 host;
  - **Reachable from c1** as well on an `openai_compatible` card (`showReachable`), so a VPS provider wired through the proxy says so.
- **Chat:** loop-engine's `egress_not_allowed` refusal (the proxy unset after saving, or the host dropped from the list) is passed on as `409` with the `model_not_available` sentence, its code and its detail (`CHAT_CODES` in `src/lib/workbench-chat.ts`). **Test** on the card records `not_connected`, reason `egress_not_allowed`.
- Tested in `tests/spec0075.test.ts`.

## Screen-fit pages, /loops, the control plane and the studio builder (spec 0076)

[Spec 0076](../specs/0076-screenfit-layout-dedicated-loops-page-and-studio-builder.md):

- **Screen-fit:** `main` is fluid on every page (`max-width: none`, padding `clamp(16px, 2.2vw, 48px)`), so a 1920px or 2560px monitor has no blank band right of the page. Cap a paragraph in `ch`, never a page container in px; a wide drawing or table scrolls or zooms inside its own box so a 390px phone never scrolls sideways. `/notebook`'s graph is a `1fr` stage with a compact inspector rail. The real-data gate fails a page whose `main` stops short of the window's right edge (`main_fit`).
- **`/loops`** has its own menu link under Command (`Loops`, "Graphs & nested loops") and its own page, no longer an alias of `/runs`:
  - **The page:** `src/app/loops/page.tsx` reads the graphs as `/harness` does (loop-engine's list and topologies while loop control is on, else the bundled graphs) and shows the Scheduled Loops panel.
  - **The explorer:** `src/components/LoopsExplorer.tsx` has the All Graphs / Operational Loops / Nested & Multi-Round Loops filter, a searchable rail, and `?graph=<file>` to open one.
  - **The renderer:** `src/components/LoopGraphSvg.tsx` draws the picked graph with `src/lib/loop-graph-layout.ts`'s layered layout. Cards are as wide as their full ids, label pills never overlap, and retry loops and judge panels are nested, collapsible frames. It has zoom, pan and fit, and a Node & Edge Inspector.
  - **Styles:** `src/styles/loops.css`.
  - `/runs`' graph view keeps spec 0029's `GraphTopologySvg`.
- **`/harness`** opens on the control-plane map (`src/components/harness/PlatformControlPlane.tsx`, laid out by `src/lib/control-plane.ts`), in place of spec 0054's flow atlas.
  - Its six lanes run from the clients to the edge, the hub's services, the runtime, the stores and where work runs. Each card has its live count, or "not read".
  - Under it is the Runtime seams & API contract matrix.
  - **To add a part or a seam,** add it to `controlPlaneParts()`. `tests/spec0076.test.ts` proves the map still has no overlap and no edge behind a card. Name a host by its role, never its hostname.
- **`/studio`** is a multi-page dashboard builder (`src/lib/studio.ts`, `src/components/DashboardStudio.tsx`, `src/components/studio/StudioWidgets.tsx`, `src/styles/studio.css`):
  - **Pages:** tabs that start as Command Overview, Infra & Fleet Health and Research & Knowledge. You can add, rename and delete pages.
  - **Widgets:** 21 in a categorised picker. The nine new ones are the Slicer, Drawing / Diagram, Interactive Data Table, KPI + Sparkline, Bar / Distribution Chart, Live Agent Fleet Strip, Mini Fact Graph, Recent Runs & Activity Feed, and Markdown / Callout.
  - **Card controls:** spans `1 col`, `2 col`, `3 col` and `Full`, moving and dragging, duplicating and deleting, and Edit or Preview.
  - **Import and export:** JSON export and a checked import, as well as spec 0066's Markdown brief.
  - **Saving:** the workspace is kept under `central-hub-studio-v2`, and a `-v1` layout is migrated into a page.
  - **To add a widget,** add it to `WIDGETS` and `WIDGET_IDS` with its category, and draw it in `StudioWidgets.tsx`. If the Slicer should narrow it, let `applySlicer` filter its rows.
  - **Data:** the page reads the runs, up to 80 facts, the task board and the agents on the server. A widget never makes up a number: a source that cannot be read says so.
- Tested in `tests/spec0076.test.ts`, `tests/spec0076-loops.test.ts` and `tests/spec0076-studio.test.ts`.

## Systems command center, two connector pillars, auth replaceability and phone-first chat (spec 0077)

[Spec 0077](../specs/0077-systems-command-two-pillar-connectors-auth-replaceability-and-mobile-chat.md):

- **Styles:** all in `src/styles/workspace-v2.css`, imported once from `src/app/layout.tsx` after `app.css` and `motion.css`. Each rule is scoped under `.chw`, `.scc`, `.cp` or `.arp`.
- **`/systems`** (`SystemsCommandView.tsx`, `systems-command.ts`): the Infrastructure Command Center comes first.
  - Four health tiles: c1, the VPS app host, the hypervisor and the edge's DNS and TLS. Each carries an honesty tag saying where its state came from; the edge tile is the design, never a probe.
  - The fleet table lists the Proxmox nodes, VMs, LXCs and storage, the c1 services and the VPS services. It filters by host, status, type or words, and a row opens a detail card with links to `/runs`, `/connect` and `/facts`.
  - Spec 0067's cards, the racks and the Box Builder follow unchanged.
- **`/connect`** (`ConnectPillars.tsx`, `connector-pillars.ts`): under the tabs, two pillars.
  - **AI Connectors & Agent Gateways:** model providers and routers, agent runtimes, and the MCP Gateway (hub-mcp, other saved MCP servers, an open slot).
  - **Platform & Infrastructure Connectors:** Cloudflare, Azure, OpenBao, Proxmox, GitHub, OPNsense, Tailscale and Kubernetes. Each card shows its capability mode, its secret boundary, and Configure / Test.
  - Spec 0078: Cloudflare is a real connector kind (below), configured and tested like the other seven.
  - `ConnectClient` takes `lead` and `tail` slots for a section's own panels.
- **`/connect/identity`** (`AuthReplaceabilityPanel.tsx`, `auth-replaceability.ts`), the replaceability matrix:
  - the active provider, read live;
  - the OIDC contract;
  - Keycloak, Entra ID through Keycloak, a generic FOSS issuer, and authentik Enterprise flagged against STD-0006;
  - the exit path: replace the three files under `HUB_OIDC_DIR` (`issuer`, `client-secret`, `public-urls`) and restart. No app code changes. A provider that assigns the client id or names groups by id (Entra ID) also mounts `client-id` and `group-map` (spec 0079).
- **`/chat`** (`ChatWorkspace.tsx`, `chat-workspace.ts`):
  - The workspace fills the screen under the top bar.
  - **Desktop:** a 280px threads rail, the conversation, and a closable Context rail.
  - **Phone:** a thread-switcher bar, a slide-over threads drawer, a full-screen stream and a sticky, safe-area composer.
  - **Threads:** search; pins kept on the device (`localStorage` `hub.chat.pinned`); rename and archive through the thread PATCH; titles never a raw id; Needs approval and Active run pills from the runs read on the page.
  - **Header:** the agent and mode selector.
  - **Composer:** slash chips `/run`, `/status`, `/facts`, `/approve` and `/work`. A link opens its page; a prompt fills the composer.
  - **Replies:** Markdown drawn as elements (never HTML), with Copy on code blocks, a small Mermaid flowchart drawing, and action cards from what each turn carried.
  - **Channels strip:** `Web active · Phone responsive · Rex bridge ready for token/channel`.
  - The chat routes are unchanged.
- Tested in `tests/spec0077.test.ts`.

## Cloudflare as a platform connector and hub-mcp's chat and approval tools (spec 0078)

[Spec 0078](../specs/0078-rex-chat-mcp-tools-cloudflare-connector-and-mcp-gateway-policy.md):

- **Cloudflare:** loop-engine's `cloudflare` connector kind, restated by name in `workbench-control.ts` (`CONNECTOR_KINDS`) and `workbench-catalog.ts` (`CONNECTOR_KIND_CHOICES`, the label and a read-only quick-connect template on `https://api.cloudflare.com/client/v4` with `vault:connectors/cloudflare`).
  - `connector-pillars.ts` gives pillar 2's Cloudflare entry that kind and template: `Not connected` until one is saved, then its probe's state and Test. No pillar entry is "catalog only" now.
  - `c1-egress.ts` answers `reachable` for it, by the public-HTTPS rule. It has a Simple Icons mark (`brand-icons.ts`).
  - `/systems`' edge tile points at `/connect/systems` to connect it. The tile itself still probes nothing.
  - Its reads (`verify_token`, `list_zones`, `list_dns_records`) and its one write (`upsert_dns_record`, queued for approval on an approval-gated connector) are loop-engine's. The page runs them through the existing execute and approvals routes.
- **hub-mcp's inventory:** `TOOLS` listed 35 tools then, 22 read-only and 13 admin-gated (37, 23 and 14 in spec 0080; 39, 25 and 14 after ASK-25). The six new ones in spec 0078 were `chat_list_threads`, `chat_read_thread`, `chat_send`, `approval_list`, `approval_decide` and `gateway_policy_status`. `/connect`'s hub-mcp card and the drawings count them from that list.
- **The sender.** A turn sent through hub-mcp is kept with `metadata.actor` `mcp:<user>`, beside the web app's `web:<user>`. An approval by its own requester is loop-engine's `403 self_approval_forbidden`, whichever surface asks.
- Tested in `tests/spec0078.test.ts`.

## Live agent sprites, loop drawings without crossings and the sign-in swap (spec 0079)

[Spec 0079](../specs/0079-live-agent-sprites-zero-crossing-loops-and-oidc-swap-proof.md):

- **The live agent sprite** (`LiveAgentSprite.tsx`, `live-agents.ts`, styles in `src/styles/sprites.css`, imported once from `src/app/layout.tsx`). It is the night-shift grid's orange bot with its packet.
  - It moves only for real work. A run that is `RUNNING` hops with its packet (`working`). One at `PAUSED_ASK` stands in an amber pulse (`waiting_ask`). One at `WAITING_CHILDREN` sends its packet along an arc (`handed_off`). On c1, an acpx worker on a job or a running agent box is `working`.
  - With nothing live it is parked (still, eyes shut) where the read was made, and absent where nothing was read. Reduced motion stops every keyframe.
- **Where it perches:**
  - **`/loops`:** a graph with a live run says `live` on its rail card. Its drawing perches the sprite with a `LIVE` tag on the run's current step, or on the folded sub-loop holding that step. The inspector names the run, its step, its step count and its elapsed time.
  - **`/runs`:** each live run's card in the night-shift grid has the sprite, its step, its step count and its elapsed time; so does the graph view's latest run when it is live.
  - **`/systems`:** the sprite sits on the c1 tile, and on two fleet rows, `agent boxes` and `acpx workers`, read by `liveAgentsView()` in `src/app/workbench-view.ts`. Both reads are an admin's; a refused read is not drawn.
- **Where a run is:** the runs reader (`runs-pg.ts`) adds `current_node` (its newest step's node) and `step_count` to each run. Both are left out for a run with no step, and the OpenAPI document lists them.
- **Loop drawings** (`loop-graph-layout.ts`):
  - A long edge runs through a placeholder in each column it passes, so it crosses one gutter at a time. Columns are ordered to remove crossings, within a fixed budget, and a drawing is cached.
  - A retry still arcs over the cards. Where that would cross another edge, it is drawn back through the columns instead (`return`, dashed).
  - `countEdgeCrossings(layout)` counts the points where two edges that share no step cross. It is 0 for 16 of the 19 bundled graphs, open and folded. The other three cannot reach 0: `high-risk-security-audit-loop` (5) and `pr-review-loop` (1) contain a K3,3, and `hook-loop` (1) has a fan that every left-to-right drawing crosses.
- **The beat-sheet's last four:**
  - `XR-H02`: the dock's local graph has a yellow ring on the spotlit node and a dotted ring its neighbours sit on.
  - `XR-H12`: the 3D graph's self-turn is the pure `autoSpinYaw` (`facts-graph-3d.ts`).
  - `XR-H47`: a message between runs is its own live-log line, sender → receiver. The gate seeds one (`MESSAGE_SEED`).
  - `XR-H49`: the research fan counts a re-route (a second `gather` after a failed check) and labels it.
- Tested in `tests/spec0079.test.ts`, `tests/spec0079-auth-swap.test.ts`, `tests/spec0079-beats.test.ts` and `scripts/test_realdata_visual_harness.py`.

## MCP gateway forwarding, studio dashboards on the server and the Cloudflare pin (spec 0080)

[Spec 0080](../specs/0080-mcp-gateway-proxy-studio-persistence-and-cloudflare-ui-pin.md):

- **`/studio` follows the person.** The workspace is the dashboard `main`, kept by loop-engine (`loop.studio_dashboards`).
  - The page passes `studioSync(cookie)` from `src/lib/studio-dashboards-control.ts`: the server is offered with loop control on and a sign-in, and saving to an admin. It makes no call, and with loop control off no cookie is read.
  - `DashboardStudio` reads `GET /api/v1/studio/dashboards/main` once after the first paint; the server's copy replaces this browser's.
  - An admin's change is saved with `PUT` 800 ms after the last edit, and only once the first read found the dashboard or found none: after a failed read, this browser's copy is never saved over the server's. `localStorage` is still written on every change, so nothing is lost when a save fails or the phone is offline.
  - The chip beside Edit and Preview (`data-testid="studio-sync"`, `studio.css`) says "Saved to c1", "Saving to c1…", "Loading from c1…", "Local browser only", "Read from c1 · changes stay in this browser" (a viewer) or "Not saved to c1 · kept in this browser".
- **`/api/v1/studio/dashboards*`** (`src/app/api/v1/studio/dashboards/route.ts`, `[dashboardId]/route.ts`):
  - `GET` the list (metadata only) and `GET` one, for any signed-in caller; with loop control off, 200 `{available: false, dashboards: []}` or `dashboard: null`, and no call.
  - `PUT` and `DELETE` for an admin, from this site, with `X-Central-Hub-Actor` (loop-engine keeps it as `updated_by`); with loop control off, 503.
  - A body is `{name, payload}`: 1 to 40 pages of at most 40 cards, at most 256 KiB as UTF-8 JSON, nothing shaped like a key. A refusal names the rule, never the value.
  - `call` takes an optional read cap for this route's answer (`MAX_ANSWER`, 1 MiB), because loop-engine escapes non-ASCII text.
- **Cloudflare's endpoint in the browser:** `PINNED_CONNECTOR_ENDPOINTS` and `pinnedEndpoint`/`pinnedEndpointProblem` in `workbench-catalog.ts` restate loop-engine's pin.
  - `/connect`'s connector form refuses a `cloudflare` endpoint other than `https://api.cloudflare.com/client/v4` (a trailing `/` or `:443` is fine) before it saves a key to the vault or sends anything.
  - `checkEndpointUrl(v, secretRef, env, kind)` refuses it in the route as well, with loop-engine's sentence, and stores the pinned URL.
- **hub-mcp's inventory:** `TOOLS` listed 37 tools then, 23 read-only and 14 admin-gated, with `gateway_list_tools` and `gateway_invoke` added (39 tools total — 25 read-only and 14 admin-gated — after ASK-25 added `hub_capability_list` and `hub_capability_query`). The counts drawn from it (the C4 diagram, the control plane, the systems map, pillar 1's hub-mcp entry) follow.
- Tested in `tests/spec0080.test.ts`.

## Native workspace shell, Design Spec v1, project chat rooms and universal Studio (specs 0081–0083)

[Spec 0081](../specs/0081-native-workspace-studio-work-manager-and-agent-profiles.md), [Spec 0082](../specs/0082-zero-collision-multi-agent-synergy.md) and [Spec 0083](../specs/0083-project-rooms-and-direct-manipulation-studio.md), together with the IA v4/v5 and Design Spec v1 (`schemaVersion: 6`) passes:

- **Workspace shell & themes** (`src/lib/hub-workspace-doc.ts`, `src/lib/nav.ts`): 44 px top bar, 4 pinned core links open on SSR (`Home`, `Chat`, `Runs`, `Agents`) plus 3 collapsible drawers (`Build`, `Operate`, `System`), six theme presets (`linear-mono`, `hill90`, `paperclip`, `github`, `azure`, `light`), and dedicated routes `/developer/api`, `/knowledge/library`, `/knowledge/memories`, `/operations/approvals` and `/systems/sandboxes`.
- **Knowledge Navigator** ([spec 0134](../specs/0134-knowledge-navigator-taxonomy-and-actions.md)): `/knowledge`, and `/knowledge/library?mode=vault`, browse the notebook's notes by path category, words and tag through `GET /api/v1/notebook/browse` (`src/lib/knowledge-taxonomy.ts`). Change a category's paths there.
- **Universal Studio & direct manipulation** (`HubSelfEditor.tsx`, spec 0083): pointer drag-and-drop block reordering, route-bound Studio customization (`above`, `below` or `replace`) across built-in routes, and an action-gated tutorial HUD.
- **Project-scoped `/chat` rooms & `/agents` toggle** (spec 0083): multi-agent project rooms (`project_id`, `mode: 'direct' | 'room'`, `participants_json`, `idempotency_key`), plus `/agents` defaulting to full agent roster cards with a **Cards | Split Sheet** toggle.

## Human-only Vault workspace, `VpsFleetStrip` and ASK-25 capability registry (spec 0084 + 2026-12-16)

- **Human-only Vault workspace** ([spec 0084](../specs/0084-human-only-vault-workspace-and-credentials.md)): `/connect/guardrails?view=vault` (`src/components/VaultWorkspace.tsx`, `src/lib/vault.ts`, `src/lib/secret-vault.ts`) adds the `credentials` namespace, OpenBao & Vaultwarden links (`NEXT_PUBLIC_OPENBAO_URL`, `NEXT_PUBLIC_VAULTWARDEN_URL`), a SOPS (`age`) template helper, and an audited human-only reveal endpoint (`POST /api/v1/workbench/secrets/{namespace}/{slug}/reveal`, requiring `X-Central-Hub-Action: 1`, `X-Central-Hub-Reveal: human` and same-origin `Origin`, auto-hiding after 15 seconds, `Cache-Control: no-store`). `hub-mcp` has zero vault or reveal tools (proved by `services/mcp/tests/test_tool_inventory.py::test_no_tool_reveals_a_vault_secret`). Tested in `tests/vault-workspace.test.ts`.
- **Live VPS Paperclip fleet strip (`VpsFleetStrip`)**: `src/components/VpsFleetStrip.tsx` fetches `GET /api/v1/workbench/paperclip/overview` client-side on mount (so SSR never blocks on the gated `vps-egress` proxy) and surfaces live VPS agents, tasks and routines across `/agents`, `/work`, `/loops` and `/chat`. Tested in `tests/vps-visibility.test.ts` and `services/loop-engine/tests/test_vps_visibility.py`.
- **ASK-25 grounded capability registry (`/api/v1/capabilities` & `/systems?view=capabilities`)**: `GET /api/v1/capabilities` (`src/app/api/v1/capabilities/route.ts`, `src/lib/capability-registry.ts`, `src/data/capability_registry.json`) serves `51` capabilities across `11` primitive families with SHA-256 integrity checks and `family`, `status`, `std0006`, `ops03` quarantine and normalized `q` filters, matching `hub-mcp`'s `hub_capability_list` and `hub_capability_query` (`39` tools total: `25` read-only + `14` admin-gated). `src/components/CapabilityRegistryPanel.tsx` renders the searchable matrix at `/systems?view=capabilities`. `openapi/hub-api.yaml` and `src/lib/api-surface.ts` record `106` operations. Tested in `tests/capability-registry.test.ts` and `contract/capabilities.test.ts`.

## Visual Plain-English Execution Graph on `/signals?view=graph` (2026-12-23)

- **Graph view & lanes** (`src/components/ExecutionGraphView.tsx`, `src/lib/executionGraph.ts`, `src/components/SignalsRadar.tsx`): `/signals?view=graph` renders an interactive pure-React + semantic-SVG Execution Graph DAG using theme CSS custom properties exclusively (zero hex literals, zero added npm dependencies), grouping signals into Active Signal, Queued, Noise Queue, and Done lanes with `All`, `Active`, `Noise Queue`, and `Parallel Ready` filters, Tarjan strongly-connected-component cycle detection (including self-loops and distinct cycle arcs), and an authoritative global active-signal WIP cap (`MAX_ACTIVE_SIGNALS`) enforced across both graph and list triage.
- **Persisted `depends_on` & `done_gate` DAG editing** (`src/lib/signals-control.ts`, `src/lib/signals.ts`): `PATCH /api/v1/workbench/signals/{signalId}` accepts `status`, `depends_on` (bounded list of signal IDs validated against self-references; multi-node cycles are allowed on write and surfaced by Tarjan SCC during Execution Graph rendering so operators can break them), and `done_gate` (verification gate text), persisted by `loop-engine` across both SQLite and PostgreSQL 16 (`services/loop-engine/src/loop_engine/signals.py` and `pg_checkpoint.py`). The Inspector editor lets signed-in admins add/remove upstream blockers and edit `done_gate` with disabled inputs while saves are in flight, while blocking promotion of signals with unresolved upstream dependencies in both list and graph views. Tested in `tests/execution-graph.test.ts` and `tests/signals-radar.test.ts`.

## Screens matrix and remote Studio edits

`/screens` has three layouts: **2x2 Matrix** (the default when two or more screens can be framed), **Spotlight (1+3)** and **Cards**. It frames your own feeds beside what loop-engine reports. All are unset by default:

| Variable | Value |
|---|---|
| `HUB_LIVE_SCREENS_JSON` | a JSON array of `{"embedUrl","agentName","mode"}` objects (fields below), or CSV entries `url,label,mode` split by `;` or new lines |
| `HUB_SCREEN_1_URL` … `HUB_SCREEN_4_URL` | one feed each, with `HUB_SCREEN_n_LABEL` and `HUB_SCREEN_n_MODE` |

`mode` is `desktop` (the default), `browser`, `terminal` or `app`. At most four configured feeds are read. A display URL must be `https`, or `http` on loopback, with no user name or password in it, and every signed-in user's browser receives it.

A JSON entry also takes `url` or `embed_url` for `embedUrl`, `label` or `name` for `agentName`, `laneLabel` or `lane`, `id`, `provider`, and `probeUrl` or `probe_url`. `probeUrl` is what the web server fetches in place of the display URL, and the browser never receives it. It may be `https`, or `http` to loopback, a single-label or `*.svc[.cluster.local]` service name, or a private IPv4 address; an unsafe one leaves the tile offline.

The web server asks each feed once per wall load, with a 3 s limit: 2xx and 3xx read as live, anything else (401 and 403 included) as offline, so give a feed behind a login a `probeUrl` that answers without one. That shows the address answers, not that the screen is drawing. A loopback URL is probed from the web server but opened by the viewer's browser, so it is only meaningful when both are one machine. A page that forbids framing shows an empty pane.

### The authenticated screen proxy

A JSON entry with an internal `probeUrl` (loopback, a single-label or `*.svc[.cluster.local]` name, or a private IPv4 address) and its own `id` (`a-z`, `0-9`, `-`, at most 32) is served on the hub's own origin, and needs no `embedUrl` and no route of its own:

| `mode` | The browser frames |
|---|---|
| `desktop`, `browser` (noVNC) | `/live-screens/<id>/vnc.html?autoconnect=true&resize=scale&path=live-screens/<id>/websockify` |
| `terminal` (ttyd) | `/live-screens/<id>/` |

`app` entries are not proxied. The built `server.js` is a front door (`scripts/live-screens-proxy.mjs`) that serves `/live-screens/` and passes everything else to Next.js on a free loopback port (`HUB_INNER_PORT` fixes it). `next dev` and `next start` do not serve `/live-screens/`.

- With `HUB_AUTH=oidc` or local sign-in, every request and WebSocket needs a valid `hub_session` (`401`). A WebSocket or a write must also come from one of the hub's own origins, the same host as the request's `Host` (`403`), so a reverse proxy in front must keep `Host`. A path starting `//`, or holding `\` or `..`, is `400`. A socket is closed when its session expires. With sign-in off, only loopback is served.
- Any signed-in user, of any admitted group, can use a proxied screen, input included.
- The screen service never receives the cookie. It receives its own address as `Host` and `Origin`. It cannot set cookies or register a service worker.
- The frame is same-origin, so **script served by a screen service runs as the signed-in viewer on the hub**. Proxy only services whose pages you trust.

A pane is view-only until **Take Control** (the takeover lease) or **Interact**. This is a guard in the page: it does not stop anyone who opens the feed's URL directly. A full URL on the hub's own host is never framed; only the proxy's own paths are.

In the Studio dock, a remote edit shows its stage, elapsed time, claiming worker, diff, and the pull request when there is one.

## Loops, Graphs and the live Kanban (spec 0132)

[Spec 0132](../specs/0132-live-kanban-speed-graph-and-graphs-loops-split.md). This section supersedes the earlier names above: the `/loops` page and its menu link are **Loops**, not Workflows.

- **`/loops`:** `Blueprints` (topologies with a retry loop, plus any named by `?graph=`), `Governance` (`?view=governance`: round limits, judging steps and exits as each topology declares them) and `Schedules`.
- **`/graphs`:** its own page. `Execution DAGs` (default; filtered by `All`, `Pure DAGs` or `DAGs with bounded loops`), `Pipeline Speed Graph` (`?view=speed`) and `Knowledge Graphs` (`?view=knowledge`).
- **The speed graph's data** is written by hand in `services/web/src/lib/speed-pipeline-graph.ts`. To change a step, edit it there; a time stays `not measured` unless something measured or configures it.
- **`/work`:** columns `Queued`, `Running`, `Verifying`, `Needs Decision`, `Done`. With the task board live, `Live Sync` (on by default) reads the board, the last 20 runs, the active runs by status and the harness status every 10 seconds, each read aborted after 8 seconds; `Refresh` replaces a sync in flight. `Last synced` moves only when all of them were read; otherwise the strip says `Partial sync` or `Sync failed` and what is unavailable.
