---
id: REF-web-app
kind: reference
title: The web app (`services/web`)
status: accepted
created: 2026-11-19
updated: 2026-12-05
---
# The web app (`services/web`)

What the web app reads, its settings, its image and its API contract. Paths in this page are relative to `services/web/`, and every command runs there.

The app shows the Central Hub lab as a map: **areas** (home lab, VPS apps, notebook and library, workshop, Azure parked) and the **rooms** inside them. The side menu and every page are built from catalog files in `catalog/`, so adding a room is a file change, not a code change. It is a plain web UI from standard parts, not a game.

## What it reads and does (disclosure)

| It does | It does not |
|---|---|
| Read `catalog/areas.yaml` and `catalog/rooms/*.yaml` from disk, in one module (`src/lib/catalog.ts`) |
| Read agent sheets from `catalog/agents/*.md` (YAML on top, notes below) in one module (`src/lib/agents.ts`), and list them read-only at `/agents`, below the workbench's agents (spec 0036); a sheet with a secret-looking key or value is rejected | Edit a sheet (pickers and saving are later specs) |
| Read a notebook checkout (a folder of markdown notes) from `HUB_NOTEBOOK_DIR`, in one module (`src/lib/notebook.ts`), and show it at `/notebook`: folders, notes, links between notes, search. Read-only; no file is written; a path that leaves the folder, a dot folder or a non-note is refused. Raw HTML in a note is shown as text and a `javascript:` link is dropped | Show notebook files other than notes, fetch the notebook from the network, or edit a note. With `HUB_NOTEBOOK_DIR` unset it says no notebook is connected, and with `HUB_AUTH` not `oidc` it stays closed (the notebook is private) |
| Read the work graph file named by `HUB_WORK_FILE` (a `.json` path inside the notebook checkout in `HUB_NOTEBOOK_DIR`), in one module (`src/lib/work.ts`), and show it at `/work` with its age: open tasks, owners, stuck work, below the task board, folded shut as Legacy Catalog Threads (spec 0039). Read-only; closed while `HUB_AUTH` is not `oidc` |
| With the workbench on, show the agents' shared task board at `/work` (spec 0039): Kanban, table and (spec 0040) Task DAG views, filters, live counts, and an inspector with the fields, checklist, claim, handoff and append-only history, changed by an admin through `/api/v1/workbench/tasks/*` as the signed-in person; with loop control off, the board read-only from schema loop through `HUB_FACTS_DSN`, or Not connected | Write the board itself, take an actor from the page, delete a task, or change a task for a viewer, from another site or with loop control off | Build the graph, change a task, wake a thread, or read any other notebook file in that module |
| Read a Proxmox snapshot file (`proxmox.json` in `HUB_FEED_DIR`), in one module (`src/lib/systems.ts`), and show it at `/systems` with its age, and say "Partial list (dev token)" when the snapshot's `source` is `proxmox-dev`, a list that shows only the dev VMs. Closed while `HUB_AUTH` is not `oidc` | Call Proxmox or any system, or change one |
| Read the agents' fact graph, a SQLite file named by `HUB_FACTS_DB` (`src/lib/facts.ts`, with Node's built-in `node:sqlite`, opened read-only) or a PostgreSQL 16 database named by `HUB_FACTS_DSN` (`src/lib/facts-pg.ts`, with `pg`, in a read-only transaction; spec 0015), and show it at `/facts` and `/api/v1/facts`: each fact with its trust grade, its valid and recorded times and its evidence, filtered by subject, predicate, `valid_at`, `recorded_at`, lowest grade and limit (spec 0014). Closed while `HUB_AUTH` is not `oidc` | Write, supersede or delete a fact, or return a fact whose evidence row is missing. Show any part of the DSN, the password or a path in an error. With neither variable set, or `HUB_FACTS_DB` naming no file, it says no graph is there; with both set it refuses |
| Read loop-engine's runs from schema `loop` (`loop.runs`, `loop.steps`, `loop.events`) in the PostgreSQL 16 database named by `HUB_FACTS_DSN` (`src/lib/runs.ts` and `src/lib/runs-pg.ts`, through the facts view's read-only connection; spec 0022), and show them at `/runs`, `/runs/<runId>`, `/api/v1/runs` and `/api/v1/runs/{runId}`: each run's status, final node, token totals, times and receipt sha256, filtered by status, and one run's steps, verdicts and events. Closed while `HUB_AUTH` is not `oidc` | Cancel a run, or show a step's output, an event's body or a steer message (steering, answering and resuming are the opt-in loop control below). Show any part of the DSN in an answer. Until schema `loop` is there and granted, or with `HUB_FACTS_DSN` unset, it answers `available: false` with `loop_schema_unavailable` |
| With `LOOP_ENGINE_API_URL` set and `HUB_AUTH=oidc`, let a signed-in admin (`LOOP_ENGINE_ADMIN_GROUPS`, default `lab-admins`) start a run, steer it, answer its question and resume it from `/runs` and `/runs/<runId>`, through `POST /api/v1/runs` and `/api/v1/runs/{runId}/steer`, `/approve` and `/resume`: one call each to `loop-engine serve`'s API, with a bearer token read from `LOOP_ENGINE_API_TOKEN_FILE` (spec 0025). List the graphs a run can start from to any signed-in person (`GET /api/v1/runs/graphs`), and offer them in the start form as a picker with each one's description (spec 0026). Off by default | Call loop-engine with the setting off (the routes answer `503`), for a viewer, for a request from another site, or by following a redirect; show the URL, the token or the token file's path in an answer or a log line; start a live run from the forms (they send `dry_run: true`) |
| With `HUB_LOOP=on` and `HUB_AUTH=oidc`, read the notebook's task notes every 2 minutes and wake a project's pickup worker through its API trigger at `api.anthropic.com`, with a token read from files the platform mounts (spec 0013). Writes one memory file in `HUB_LOOP_STATE_DIR`. Off by default | Print or keep a token, wake anything with the setting off, or wake a project more than 12 times in 24 hours |
| Show a Command Center at `/` (spec 0029, spec 0037): a pulse line and five tiles (the workbench's agents, else the agent sheets; the asks waiting on a person; connected providers and enabled models; verified facts; today's spend from the ledger, `No calls today` or `Not reported`), each read on the request (the workbench as `/agents` reads it) and marked `data-known`, or "Unavailable" with its reason, never a made-up 0; New Agent, Connect Provider and Loops actions; the asks and the run board side by side, each ask with its fail-closed default; the workspaces; and the catalog's areas in a shut Lab Map at the bottom | Store a count, answer an ask from the home page, or show a number its source did not give |
| Show who is signed in, from the session cookie read on the server, in the top bar's account menu and on `/profile` (spec 0029): name, subject, groups, session end, a link to the identity provider's own account page (`<issuer>/account`, for the password, 2FA and sessions) and sign out. List the runs paused on a question in the bell. Keep the avatar, motion and default views in the browser's `localStorage` (`hub_profile_prefs_v1`); an avatar image is a PNG, JPEG or WebP data URL of at most 64 KB, resized in the browser | Show the cookie, a secret or an internal URL to the browser; keep or change a password; send the profile choices or the avatar to any server; take an SVG upload |
| Draw loop graphs on `/runs` (`?view=graph`, with the terminal tree, night-shift grid and verdict-sorted table as the other views) and each run's graph on its page, with the run's verdicts on it and a step and event timeline, from `GET /api/v1/runs/graphs/{name}` (spec 0029); each step a card with its kind's badge and a status glyph, the step a live run is at glowing, and a picked step (click, or Enter or Space) lighting its edges and opening an inspector with what the graph file says about it, its transitions and, on a run's page, the run's steps there (spec 0037) | Read loop-engine's graph files: only its API answer is drawn |
| Show `/facts` as a knowledge graph (`?view=graph`: each predicate a tag on its edge coloured by trust grade, a picked node's one-hop neighbours lit and the rest dimmed, with an inspector and a filter-by-subject link), as evidence-grade cells (`?view=cells`: one square per fact by grade, with the picked fact's proof trail), or as the table (`?view=table`, and the page with no script and no `?view=`), with `/profile`'s `defaultFactsView` used when the address has no `?view=`; above every view a strip of the grade shares, the newest evidence and recorded times, the active and superseded counts, and whether the answer was cut (spec 0030). At most 60 nodes are drawn, the rest said; spec 0037 rings each entity by its kind (agent, system, host, db, loop-run or other, from its id's prefix, with a glyph), keeps one trust grade from pills in the graph's toolbar, and steps back through the facts' own recorded and superseded instants with an as-of slider | Send `view` to the facts query, draw a fact the query did not answer, or place a node at random |
| Show each agent's page as four tabs (`?tab=spec`, `stats`, `activity`, `raw`; spec 0030): the character spec (soul, rules, skills, tools and autonomy from the sheet, each "Not yet defined in sheet" when its fields say nothing, and the sha256 of the sheet as served), the stat sheet (counts and coverage from the sheet and the catalog; the facts about the agent, the runs those facts link and loop-engine's runs, each "Unavailable" with its reason when it cannot be read), the activity timeline, and the raw sheet | Show a level, a rating or a score; link a run to an agent except through a fact; read the sheet's Markdown file outside `src/lib/agents.ts` |
| Show `/harness` (spec 0030): loop-engine's graphs from `GET /graphs` with each valid one's entry from `GET /graphs/<name>` (at most 24) and a link to its drawing on `/runs`, while `LOOP_ENGINE_API_URL` is set and someone is signed in; the Hub API's operations from `src/lib/api-surface.ts`, a checked copy of `openapi/hub-api.yaml`'s paths; the four runtime seams; and the agents, areas and rooms, searchable and filtered by kind | Read `openapi/hub-api.yaml`, loop-engine's or hub-mcp's files at run time; call loop-engine while loop control is off |
| With `LOOP_ENGINE_API_URL` set and `HUB_AUTH=oidc`, read the workbench's agents, model providers, models and today's usage from `loop-engine serve` for any signed-in person, and let an admin create, change, delete and probe them, through `/api/v1/workbench/*` (spec 0035): one call each, under loop control's rules and token; and show them, read on the server, on `/agents` and `/connect` (spec 0036). A provider carries only a `secret_ref` (`openbao:<path>` or `env:<VARIABLE>`) and a masked `key_hint`. Off by default | Send, store or show a provider's key (text that looks like one is refused); call loop-engine with the setting off, for a viewer's change, or for a change from another site; pass on a field of loop-engine's answer the contract does not name, or loop-engine's own refusal text |
| With the workbench on, let an admin talk to a workbench agent at `/chat` through `/api/v1/workbench/chat` (spec 0038): one live turn each, behind loop-engine's policy gate on the agent's own ceilings and written to its usage ledger; each agent shown Ready, Key needed or No model from its model, provider and the provider's `secret_status`, and each reply with its receipt (model, tokens, latency, cost or `unpriced`) | Send, store or show a key; send a turn for a viewer, from another site or with loop control off; show a refused turn as a reply, or a cost the model's prices did not give; keep a conversation beyond the page |
| Show every record's status as `not connected` or `parked`, never a guessed value | Call a backend or a database server, except the facts and runs views' PostgreSQL server when `HUB_FACTS_DSN` names one (read-only, one connection per call), and loop-engine's API when `LOOP_ENGINE_API_URL` is set and an admin acts or a signed-in person reads the graphs or the workbench. With `HUB_AUTH=off` (the default) it calls nothing; with `HUB_AUTH=oidc` it calls the identity provider's token and key addresses, and only while someone signs in |
| Serve pages from one container (`output: standalone`) | Hold a secret, a hostname or a private network name; sign-in reads them at run time from files the platform mounts |
| With `HUB_AUTH=oidc`, ask visitors to sign in with an OpenID Connect provider and keep a signed, HttpOnly cookie (`hub_session`, 8 hours) and, while signing in, `hub_login` (10 minutes). It stores nothing on disk | Keep a user list, a password or a token of its own |

## The shell

Every page sits in one shell (`src/components/Shell.tsx`, [spec 0034](../specs/0034-rolling-hill-logo-grouped-hybrid-nav-and-augmented-slate.md)): a top bar with the mark, a breadcrumb, the search box (`⌘K` or `Ctrl K`), the bell, the theme toggle and the account menu, over a side menu that folds from 232px to a 64px icon rail. The menu's workspaces are grouped as Operate (with Chat after Loops, [spec 0038](../specs/0038-secret-resolver-policy-gated-workbench-chat.md)), Build, Connect ([spec 0036](../specs/0036-a1-agents-studio-and-c1-connect-ui.md)) and Account; the catalog's areas and rooms are in the Lab Map at its bottom, shut except on an area or room page.

- **Add a page to the menu:** add its link to a section of `SECTIONS` in `src/lib/nav.ts` and its icon to `LINK_ICONS` in `Shell.tsx`; the breadcrumb and the command palette follow. `tests/nav.test.ts` lists the sections in order, so update it in the same change.
- **The browser keeps** the folded or open menu in `localStorage` under `hub_sidebar_collapsed`, and the theme under `theme`.
- **The mark** is `src/components/hill-paths.ts`, drawn by `HillLogo.tsx`; the tab icon `src/app/icon.svg` is the same drawing in the dark theme's colours, and `tests/shell.test.ts` keeps the two and `tokens.css` in step.

## Sign-in (optional, off by default)

`HUB_AUTH=oidc` makes every page and `/api/v1/*` call need a session, except `/auth/*`, `/api/v1/health` and Next's static files. Visitors without one go to the identity provider (authorization code flow with PKCE S256), and come back to `/auth/callback`; the app checks the ID token's signature (RS256), issuer, audience, expiry and nonce. If it is on and anything is missing, the app answers 503 to everything and never falls back to open. `/auth/logout` ends the session and the provider's.

| Setting | Meaning |
|---|---|
| `HUB_AUTH` | `off` (default) or `oidc` |
| `HUB_OIDC_DIR` | A folder with three files: `issuer` (the realm address, https), `client-secret` and `public-urls` (the https origins the app is served on, one per line). Default `/var/run/hub/oidc` |
| `HUB_OIDC_CLIENT_ID` | Default `central-hub-app` |
| `HUB_OIDC_INTERNAL_URL` | Where the app itself calls the token and key addresses, when it reaches the provider by another route than the browser does. Default: the issuer |
| `HUB_OIDC_ALLOWED_GROUPS` | Comma list; empty means any account of the realm. Matches the `groups` claim |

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
| `/api/v1/workbench/chat` | `POST` `{"agent_id", "messages", "model_id"?}`: one live chat turn (spec 0038), below |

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

Each extra field is checked and left out when it is not what it should be; `detail` is one line, any word that looks like a key masked again.

## The workbench pages

`/agents` and `/connect` ([spec 0036](../specs/0036-a1-agents-studio-and-c1-connect-ui.md)) are the workbench above as pages. Each reads the agents, providers, models and today's usage on the server before its first paint (`loadWorkbench` in `src/lib/workbench-control.ts`, by the routes' own rules: off, no cookie read and no call, while `LOOP_ENGINE_API_URL` is unset; no call without a session), and changes them only through `/api/v1/workbench/*` with the `X-Central-Hub-Action: 1` header (`src/components/workbench-api.ts`). Only an admin with loop control on gets working change buttons; anyone else sees the same page read-only, and with loop control off each page says **Not connected** and shows no number it did not read.

- **`/agents`, the Agents Studio:** a roster of the workbench's agents (and, below them, the read-only agent sheets, each linking to `/agents/<id>`), and the chosen agent's five tabs: Identity & Soul, Skills, Tools & MCP, Model & Policy, Box / Sandbox. **Save** sends the version it read and a `409` asks for a reload; an empty daily USD cap is saved as unset (`null`), never `0`; a rule kept as policy is saved with the prefix `[locked] `. **New Agent** opens a drawer with four templates. `?agent=<id>`, `?tab=identity|skills|tools|policy|box` and `?new=1` choose what opens first.
- **`/connect`, Connect & Guardrails:** every saved provider with its status, latency and `secret_ref` (Test, Configure, Remove), a slot for each common provider not yet saved, and four tabs, `?tab=models|connectors|marketplace|policies` (`?tab=skills` opens the marketplace): the models with their on/off switches and an Add Model form; hub-mcp and the saved connectors (spec 0042, below); the marketplace of pinned skills and plugins; today's calls, tokens and spend ("Not reported" when the ledger has no cost) with the policy gate's rules and each agent's ceilings. `?connect=1` opens the provider form. A key is never typed in: the form takes where it is kept.
- **`/connect`, spec 0038:** each saved provider also shows its key status (Key mounted, No key needed, Key not mounted, No secret_ref, secret_ref not allowed) beside its `secret_ref`, and the models table each model's price a million tokens in and out, or Unpriced; Add Model takes the two prices. An OpenAI-style slot's base URL ends at `/v1`.
- **`/chat`, spec 0038:** the agents on the left, each with its role, primary model and readiness (Ready, Key needed or No model, from its model, provider and `secret_status`, never a guess), `?agent=<id>` choosing one; on the right the agent's header (Edit in Studio, Clear), a strip with its model, skills, tools and MCP, box and policy ceiling, an amber notice naming the provider and `secret_ref` with a link to `/connect` when its key is not there, the conversation (three one-click starters when empty; each reply with its receipt) and a composer with its primary and fallback models (`Enter` sends, `Shift+Enter` for a line). A refused turn goes back into the composer, its refusal shown above it with the code, the detail and the gate's counts. Only an admin with loop control on may send; under 900px the agents become a picker. The conversation is kept in the page only. `/agents` has **Open in Chat** for the selected agent.
- **Change the lists:** the skills, tools, templates, provider slots and connectors are plain data in `src/lib/workbench-catalog.ts`; `tests/workbench-ui.test.ts` keeps hub-mcp's tool names and the restated rules equal to the server's.

### Connectors, the marketplace and the agent box

[Spec 0042](../specs/0042-skills-marketplace-connectors-and-agent-box-builder.md) makes what an agent may use real. `/connect` reads the connectors and the marketplace on the same first read (`loadWorkbench(..., ['connectors', 'marketplace'])`; the other pages never read them), and `src/components/ConnectCapabilities.tsx` draws both tabs:

- **MCP & Connectors:** hub-mcp, then each saved connector (`loop.workbench_connectors`) with its probe status, endpoint host, latency, access mode (read-only or approval-gated), `secret_ref`, masked hint and whether loop-engine can find its key; **Test** asks its keyless health path once. **Connect System** opens a drawer (kind, id, name, endpoint, access mode, `secret_ref`, hint, notes), and a quick-connect card is shown for each of Proxmox, Grafana, OPNsense, Keycloak, Obsidian and Azure OpenTofu not yet saved, each with an example endpoint to replace. An endpoint is https to a named host, or http to loopback or a cluster Service only for a connector with no `secret_ref`, and holds nothing that looks like a key (checked again in every answer); an `env:` reference names a `HUB_CONNECTOR_*` or `LOOP_ENGINE_CONNECTOR_*` variable.
- **Marketplace & Skills:** jonhill90/skills at the pinned commit (`src/lib/skills-catalog.json`, the same bytes as loop-engine's, which CI compares), 44 skills and three plugins, searchable and filtered by category or installed, each with its sha256 prefix and pin; **Install**, an enabled switch and uninstall change `loop.workbench_plugins`, and **Assign to agent** adds a skill to an agent at the version read. With loop control off it shows the bundled catalog and changes nothing.

On `/agents`, the Skills tab is the same catalog with `pinned @ 8f57ba5` and a pin badge on each skill, and an amber **unverified slug** pill for each saved skill the catalog does not have. The Box tab keeps its controls and adds **K8s Job & NetworkPolicy Spec**, read from `GET /api/v1/workbench/agents/<id>/box-spec` when the tab opens: the target's readiness (`Manifest ready · c1`, `Talos cluster not attached`, `Azure OpenTofu not attached` or `No box configured`), the security chips and checklist read back from the manifests, and the YAML with **Copy YAML**. Nothing is applied from the hub.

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

- **Views:** Knowledge graph, Evidence cells, Table and **Ontology** (`?view=ontology`, also a default on `/profile`): the ontology's version and where it came from (loop-engine's live copy when loop control is on and answers, else the app's bundled `src/lib/ontology.json`, a byte-for-byte copy of loop-engine's `schemas/ontology.json` that CI compares), its entity kinds, predicates (with `single-valued` and `dependency` badges), trust grades with the evidence each needs, evidence kinds and rules.
- **Contradictions (N):** an amber strip when two active facts give one subject different values of a single-valued predicate (`status`, `version`, `verdict`, `model`, `delivered_receipt`), each with its values and sources and a **Focus** that opens the subject on the graph, where it is ringed amber.
- **Source badges:** every fact says `runtime` (blue) or `notebook` (slate), in the table, the graph's inspector and the cells.
- **Blast radius and path:** picking an entity on the graph shows **Blast radius (N impacted downstream)** (what fails with it, along `runs_on`, `reads`, `writes`, `depends_on`, `uses`, `blocked_by` and `includes`, each pill with its hop) and **Find path to…**, whose shortest chain of facts is listed and lit on the graph. `?focus=<entity>&path_to=<entity>` opens the graph so.
- **+ Assert Fact** (admins, loop control on): a drawer with the entity kind and slug, the ontology's predicates, the object, the trust grade with the evidence kinds it allows, the evidence reference and text (hashed by loop-engine, never kept) and the runtime fact it supersedes, if any; it posts and reads the page again. `?assert=1` opens it.

| Path | What |
|---|---|
| `/api/v1/workbench/ontology` | `GET`: loop-engine's ontology, checked for its shape |
| `/api/v1/workbench/facts` | `GET` with `subject`, `predicate`, `trust_grade`, `include_superseded`, `limit` (1 to 1,000): loop-engine's runtime facts; `POST` one fact (`subject`, `predicate`, `object`, `trust_grade`, `evidence_kind`, `evidence_ref`, and `evidence_sha256` or `evidence_text`, and `supersedes_fact_id`, `source_run_id`): `201`; an ontology refusal is `400` with `errors`, each `{field, code, message}`; a fact superseded twice is `409` |

Both follow the workbench's rules above (`src/lib/facts-control.ts`): off with no call while `LOOP_ENGINE_API_URL` is unset; a read for anyone signed in; an assertion for an admin from the app's own pages, written as `web:` and the signed-in person's user name (a body naming `actor` is refused); text that looks like a credential is refused.

## The container image

```
docker build -t hub-app .
docker run --read-only --tmpfs /tmp -p 3000:3000 hub-app
```

The build context is `services/web` (the folder these commands run in) and holds its own `Dockerfile` and `.dockerignore`. CI builds and tests this image on every pull request (the `image` job). Nothing is pushed anywhere yet: where the image is stored is open ([decision 0004](../decisions/0004-where-the-app-image-is-stored.md)).

## The API and its contract

Pages get data through one client, `src/lib/hub.ts`. It has a `local` mode (default) and an `http` mode (`HUB_API_MODE=http`, `HUB_API_URL=...`). The API is described in `openapi/hub-api.yaml` (`/api/v1/catalog`, `/api/v1/agents`, the notebook, systems and work paths, `/api/v1/facts` with `/api/v1/facts/stats`, and `/api/v1/runs` with `/api/v1/runs/{runId}`). It is read-only but for the four opt-in loop control `POST`s and the workbench's changes above, which the contract tests check answer `503` while loop control is off (`contract/loop-control.test.ts`, `contract/workbench.test.ts`). A replacement backend is acceptable when it passes the contract tests against its URL:

```
HUB_API_URL=http://127.0.0.1:3000 npm run contract
```

## Swappable parts

Each part has an exit path; see the [PRD](../PRD.md) and the [component register](../standards/0001-components.md).
