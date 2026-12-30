---
id: ARCH
kind: architecture
title: Architecture
status: accepted
created: 2026-12-01
updated: 2026-12-23
---
# Architecture

## Overview

How the parts fit today. This file is living: it changes with each pull request that changes how the parts fit. It holds no "why" (see [`decisions/`](decisions/README.md)) and no steps (see [`runbooks/`](runbooks/README.md)). Settings and stores are in [the web app reference](reference/web-app.md) and [hub-mcp's README](../services/mcp/README.md).

Status: the code on `main` as of 2026-12-23 (specs `0001` through `0136`: `81` `done`, `38` `accepted`, `17` `proposed`; app ADRs [`D-0001`](decisions/0001-start-from-a-new-repository-with-a-catalog-seam.md)–[`D-0012`](decisions/0012-allow-audited-human-only-vault-reveal-and-credentials-namespace.md) under full MADR 4 parity, `/signals?view=graph` Execution Graph DAG UI with persisted `depends_on` and `done_gate`, verified OIDC actor attribution and opt-in `--mcp-token-env`, opt-in pure-stdlib read-only `code_graph_*` and `memory_*` MCP bridges, live VPS Paperclip fleet visibility via `VpsFleetStrip`, and the ASK-25 grounded capability registry). Four services in this repository (`services/web`, `services/mcp`, `services/loop-engine`, and the `services/agent-box` container image), with the three runtime pods deployed on c1 by the platform repository, `jonhill90/central-hub`, which pins each chart's `source.commit` by full SHA via reviewed pull request and runs all 19 bundled loop graphs (as of `2026-12-23`, c1 runs commit `dbbc3303`, covering `/signals?view=graph`, verified OIDC actor attribution, `--mcp-token-env`, and opt-in `code_graph_*`; the `#140` `memory_*` bridge is built and merged on `main` and not yet pinned live on c1 per platform D-0074; the live c1 switches are in [How the platform runs them on c1](#how-the-platform-runs-them-on-c1)). The web app reads, apart from its pickup loop (off unless `HUB_LOOP=on`) and its opt-in, admin-only loop control, workbench (including `/signals?view=graph` `depends_on` and `done_gate` DAG editing), Studio persistence, and human-only Vault UI (`spec 0084`, [`D-0012`](decisions/0012-allow-audited-human-only-vault-reveal-and-credentials-namespace.md)). `hub-mcp` reads by default; with loop control on it offers `39` default tools — `25` read-only (including ASK-25's `hub_capability_list` and `hub_capability_query`, with `chat_list_threads`, `chat_read_thread` and `approval_list` also requiring `HUB_MCP_ADMIN_GROUPS`) and `14` admin-gated write tools (`13` through `loop-engine`'s HTTP API with its API token, plus `gateway_invoke` through its MCP gateway, [`D-0010`](decisions/0010-forward-external-mcp-tools-through-hub-mcp-gateway.md)) — and on c1 `HUB_MCP_SYNERGY_ENABLED=1` adds the `7` Spec 0082 synergy tools ([`D-0011`](decisions/0011-coordinate-multi-agent-writes-with-workspace-leases-and-handoffs.md), `3` read-only, `4` admin-gated) for `46` tools in all. Additional opt-in pure-stdlib read-only extensions preserve the `39`-tool default contract: `HUB_MCP_CODE_GRAPH_DIR` registers `code_graph_query` and `code_graph_neighbors`, and `HUB_MCP_MEMORY_ENABLED=1` with `HUB_MCP_MEMORY_UPSTREAM_URL` registers `memory_search` and `memory_stats` (built and merged on `main`; not yet deployed live on c1). `hub-mcp` never writes a database directly (platform D-0073), enforces server-side verified OIDC actor attribution (`X-Central-Hub-Actor`, anti-spoofing across all 6 task-board write tools and `facts_assert`, fail-closed `forbidden_verified_actor_required` on admin writes; paired with `loop-engine serve --mcp-token-env`, platform D-0073 rule 5), has zero access to the secret vault or human-only reveal (`spec 0084`, [`D-0012`](decisions/0012-allow-audited-human-only-vault-reveal-and-credentials-namespace.md)), and authenticates clients against Keycloak realm `lab` via OAuth PKCE with static `client_id="hub-mcp"` (anonymous dynamic client registration disabled): on the VPS Hermes fleet, `default` uses all `46` tools while read-only specialists (`architect`, `researcher`, `curator`, `ops`) are allowlisted to `27` read-only tools with zero write tools (`builder` and `verifier` keep `hub-mcp` unwired). `loop-engine` validates its 19 bundled loop graphs (`12` delivery, `7` operational) and runs them with checkpoints, from a checkout, CI, or its API on c1.

Platform boundaries verified as of `2026-12-23`: Hermes Agent runs authoritatively on the VPS under Docker Compose while `c1` runs a `hermes-agent` pilot, nightly SQLite backup CronJob, and scoped `hermes-c1-ops` write lane, and GKE Autopilot (`hermes-autopilot`, deployed via keyless GitHub WIF at `replicaCount: 0` alongside `billing-guard` `dry_run=true` and Cloud Audit Logs export) serves as the cloud portability target; live `c1` move/restore drills and a GKE Autopilot move drill completed on `2026-12-22` (SQLite integrity and `hermes sessions list` passed; optional tool-key `hermes doctor` advisories and formal cutover remain open under proposed platform D-0075, D-0076, and [platform spec 0025](https://github.com/jonhill90/central-hub/blob/main/docs/specs/0025-portable-hermes-k8s-move-cutover-and-restore.md)). For knowledge and memory (platform D-0077), `c1` `facts-db` exports an outbound read-only snapshot (`c1-facts-db`) into the VPS 4-store `interoperable-context` graph (`agent-notebook`, `c1-facts-db`, `hermes`, `openclaw`, with OpenClaw parity and zero-token supersession-aware querying), paired with deterministic AST-only `Graphify` code graphs (`central-hub`, `central-hub-app`, `agent-notebook`, mounted read-only under `/opt/hermes-ro/*` so `bubblewrap` `home_default_deny: all` preserves all 7 read-only binds) and `Mem0` OSS + `Qdrant` snapshot portability (`hermes-qdrant-snapshot.py`, active on `default`, `architect`, `researcher`, `curator`, and `ops`, while `builder` and `verifier` stay stateless on the built-in baseline).

![The three services and what they use: a person reaches the web cockpit, an agent reaches hub-mcp's 39 tools (25 read-only, 14 admin-gated), both reach loop-engine only through its HTTP API, the stores below are the platform's, and the VPS is reached via vps-egress](reference/images/central-hub-app-overview.svg)

The drawings on this page come from [`reference/images/build.py`](reference/images/README.md); the zoomable C4 model lives at [`architecture/central-hub.likec4`](architecture/central-hub.likec4) (validated in CI by `likec4`), and the Mermaid diagrams below hold the full detail.

## Data flow

### The services

```mermaid
flowchart LR
  person(["Person, in a browser"])
  agent(["Agent, an MCP client"])
  idp["Keycloak (OIDC)"]

  subgraph web["services/web: the web app"]
    pages["Pages: /, /work, /agents, /chat, /runs, /loops, /facts, /signals?view=graph, /systems?view=capabilities, /connect/guardrails?view=vault, /studio, /notebook, /dictionary, /harness, /profile, /developer/api"]
    client["One data client (hub.ts) + 106-op /api/v1"]
    readers["Readers: catalog, agents, notebook, facts, runs, capabilities"]
    control["Loop control, workbench, Vault UI, VpsFleetStrip"]
    pickup["Pickup loop (off unless HUB_LOOP=on)"]
    pages --> client
    client --> readers
    pages -.->|"admin forms & live reads"| control
  end

  subgraph mcp["services/mcp: hub-mcp, 39 default tools (46 on c1 with Spec 0082 synergy)"]
    reads["25 default reads (+3 synergy reads on c1): hub_orient, notebook, c1_read, github_read, graph_query, facts_*, work_list, loop_runs, rag_search, chat_read_thread, approval_list, gateway_*, hub_capability_*"]
    writes["13 default admin writes (+4 synergy writes on c1): loop_start, loop_steer, work_*, facts_assert, chat_send, approval_decide"]
    gw["MCP gateway: gateway_invoke (admin), default-deny policy, pinned schemas"]
  end

  subgraph le["services/loop-engine"]
    leapi["serve: HTTP API"]
    runner["Runner, checkpointed"]
    graphs[("19 loop graphs (graphs/*.json)")]
    sched["Scheduler (triggers)"]
    hq["Harness queue and worker routes"]
    vault["Vault (human-only reveal)"]
    board["Task board"]
    skills["Skill sources"]
    boxt["Box templates"]
    studio["Studio dashboards"]
    leapi --> runner
    runner --> graphs
    sched --> runner
    leapi --> hq
    leapi --> vault
    leapi --> board
    leapi --> skills
    leapi --> boxt
    leapi --> studio
  end

  subgraph plat["The platform's stores and services"]
    factsdb[("facts-db: fact graph and schema loop")]
    notebook[("Notebook checkout")]
    catalog[("catalog/ files")]
    c1api["c1 API (read)"]
    gh["GitHub"]
    omni["VPS: OmniRoute, Paperclip, OpenClaw (via vps-egress)"]
  end

  extmcp["External MCP servers (https, only those a policy allows)"]
  liveboxes["Live boxes: Jobs in hub-agents"]
  worker["acpx worker on the agent box"]

  person -->|"HTTPS"| pages
  pages -.->|"sign-in"| idp
  agent -->|"MCP over HTTP, bearer token"| reads
  agent --> writes
  agent --> gw
  reads -->|"gateway_list_tools"| extmcp
  gw -->|"tools/call, no caller token"| extmcp
  reads -.->|"token check"| idp
  readers --> catalog
  readers --> notebook
  readers -->|"read-only role"| factsdb
  reads --> notebook
  reads -->|"read-only role"| factsdb
  reads --> c1api
  reads --> gh
  writes -->|"API token"| leapi
  control -->|"API token"| leapi
  pickup --> notebook
  runner -->|"checkpoints, runtime facts"| factsdb
  board --> factsdb
  leapi -->|"Kubernetes API"| liveboxes
  worker -->|"pulls jobs (workerRoute on c1)"| hq
  leapi -->|"vps-egress proxy"| omni
  runner -.->|"judges and workers"| omni
  leapi -->|"git_forge & cloudflare"| gh
```

*In words:* a person's browser asks the web app's pages, which get every piece of data through one client. The client reads through one reader module per store, either in the same process (`local`) or over the read-only `/api/v1` described by the OpenAPI file (`http`), so a backend that passes the contract tests can replace the readers. With `HUB_AUTH=oidc` the app signs people in against an OIDC provider and opens the private views (notebook, work, systems, facts, runs); the runs view reads loop-engine's schema `loop` from the facts view's PostgreSQL database with that view's read-only connection and its own SQL, answering `available: false` until the schema is there ([spec 0022](specs/0022-loop-runs-view.md)). `hub-mcp` gives agents read-only tools over the same notebook and fact graph, plus c1 and GitHub, and `hub_orient`, one bounded summary of all of them for a session's first call ([spec 0017](specs/0017-hub-mcp-orient-tool.md)); over HTTP it refuses any request without a token from that provider, and its refusal names its OAuth metadata so a client can find that provider and sign in ([spec 0018](specs/0018-mcp-oauth-discovery-and-smoke-client.md)). loop-engine's validator reads only the graph files it is given and answers valid, or invalid with coded problems; it reaches no network, model or database ([spec 0016](specs/0016-loop-engine-graph-schema-and-validator.md)). Its runner validates a graph first and runs nothing when it is invalid; then it walks the graph, computes risk facts from the diff itself, runs each panel's judges in parallel through OmniRoute, runs script checks in a checkout, and writes every settled step to an append-only checkpoint store, so a stopped run resumes without repeating a step and ends with a sha256 receipt ([spec 0019](specs/0019-loop-engine-runtime-and-checkpoints.md)). The store is a SQLite file or PostgreSQL's schema `loop`, where an advisory lock lets one controller at a time hold a run; a CLI builder can do a worker's step in its own git worktree, and its diff is what the judges review and what it commits ([spec 0020](specs/0020-loop-engine-pg-checkpoints-and-cli-builder.md)). `loop-engine migrate` applies that schema, safe to run again; `emit-facts` prints a finished run's receipt as append-only SQL for the fact graph, which the graph's loader applies; `serve` lists and reads runs and takes a steer note or a person's answer over HTTP, on loopback unless a bearer token is set; and hub-mcp's `loop_runs` and `loop_run_detail` read schema `loop` with their own SQL, answering `available: false` where it does not exist yet ([spec 0021](specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md)). `run --branch --builder-cmd` binds the CLI builder from the command line and keeps its worktree under `--worktree-root`, so a run paused or killed in one process resumes in another without repeating a settled step; `serve --graphs-dir` also validates and starts dry runs of the graphs in that one folder (`POST /runs`, `POST /runs/<id>/resume`) on a bounded number of threads ([spec 0023](specs/0023-loop-engine-cli-builder-wiring-and-run-dispatch.md)). hub-mcp's `loop_start`, `loop_steer`, `loop_approve` and `loop_resume` (and its task board, `facts_assert`, `chat_send` and `approval_decide` writes, 13 loop-engine write tools plus `gateway_invoke` = 14 admin-gated tools, alongside 25 read-only tools including ASK-25's `hub_capability_list` and `hub_capability_query` = 39 tools total) call those routes over HTTP, never importing loop-engine or writing a database; they are off unless `HUB_MCP_LOOP_API_URL` is set, and over HTTP with sign-in only a caller in `HUB_MCP_ADMIN_GROUPS` may use them ([spec 0024](specs/0024-hub-mcp-loop-control-tools.md)). The web app's `POST /api/v1/runs` and `/api/v1/runs/<id>/steer`, `/approve` and `/resume` call the same routes, and `/runs` shows their forms, only when `LOOP_ENGINE_API_URL` is set and the signed-in person is in `LOOP_ENGINE_ADMIN_GROUPS`, and only for requests from the app's own pages; otherwise the routes answer `503`, `403` or `401` with no call and the pages stay read-only ([spec 0025](specs/0025-web-loop-control-actions.md)). `serve`'s `GET /graphs` lists the 19 bundled graphs (or whatever `--graphs-dir` holds) by file name, id, description and size, never a path; hub-mcp's read-only `loop_graphs` and the web app's `GET /api/v1/runs/graphs` pass it on to any signed-in caller once loop control is on, and the start form on `/runs` offers it as a picker ([spec 0026](specs/0026-loop-graph-catalog-and-discovery.md)). `GET /graphs/<name>` answers one graph's nodes, panels and edges, with no connection or path; the web app's `GET /api/v1/runs/graphs/{name}` passes it on under the graph list's rules, and `/runs` and each run's page draw it, the latter with the run's verdicts on it ([spec 0029](specs/0029-command-center-runs-cockpit-and-profile.md)). `/harness` lists the same graphs, each valid one's entry from its drawing, beside the API's operations from a checked copy of the OpenAPI file and the agents, areas and rooms, and `/facts` and each agent's page draw the fact graph and the sheet in more than one view, all through the same data client ([spec 0030](specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md)). The layout reads who is signed in from the session cookie on the server, and the runs paused on a question through the data client, for the top bar's account menu and bell; `/profile`'s choices stay in the browser. Before `POST /runs` takes a slot, `serve` refuses a run whose `changed_files` overlap an open run's (`409`, unless a `force_reason` is recorded), counts an `UNKNOWN` run, one whose end was not seen, as holding a slot, and with `--pressure-gate` refuses (`503`) while Linux's `/proc` shows load, low memory or swapping, or cannot be read ([spec 0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md)). A model executor wrapped in loop-engine's `GatedProvider` runs only when a deny-all policy names its model and the principal's calls in the last minute, and tokens and reported cost since midnight UTC, are within limits; it reads them from an append-only usage ledger (`loop.usage_ledger`, or SQLite) and refuses when it cannot. A delegate's policy is never wider than its parent's, and a usage row that cannot be written is counted in `usage_write_gaps` ([spec 0032](specs/0032-ai-policy-budget-and-delegation-gate.md)). loop-engine's `safe_fetch` resolves a URL's host once, refuses unless every address is public, connects to the address it checked and follows no redirect; `chunk_document` cuts a text into overlapping windows named by its sha256, the key facts-db's evidence holds; and a retrieval store (`loop.rag_*`, or SQLite) ranks chunks by `0.6` vector and `0.4` text, says `vector_search_ok=False` and why whenever the vector half did not run, and logs every search append-only ([spec 0033](specs/0033-hybrid-retrieval-chunker-and-ssrf-pinned-fetcher.md)). `serve` also keeps the workbench's agents, model providers and models (`loop.workbench_*`, or the `--db` file), changed in place, and sums today's usage from the ledger; a provider holds a reference to its key (`secret_ref`) and a masked hint, never the key, and its reachability probe goes through `safe_fetch`, or straight to a local Ollama only. The web app's `/api/v1/workbench/*` passes reads to any signed-in person and changes to an admin from its own pages, under loop control's setting, token and rules, keeping each answer to the contract's fields ([spec 0035](specs/0035-workbench-agents-providers-models-api.md)). loop-engine also keeps runtime facts, append-only in `loop.runtime_facts`, which facts-db's notebook refresh never touches: each is checked against a versioned ontology, and a run `serve` takes to `DELIVERED` appends its receipt's facts. The web app's facts reader and hub-mcp's `facts_*` tools merge them with the notebook's facts, each labelled by its source, and walk the merged graph for neighbours, paths, the blast radius and contradictions ([spec 0041](specs/0041-knowledge-graph-engine-ontology-and-runtime-facts.md)). A run `serve` starts holds a lease it heartbeats, and one whose lease ran out with no controller holding it is reclaimed before the next start; a model with no key, an `acpx_harness` subscription, is reached through a pull queue on loop-engine's database (`loop.harness_jobs`) that a standard-library worker on an agent box drains through `acpx`, opening every connection itself, and every prompt carries the agent's verified skills, the most relevant runtime facts and the ontology's summary ([spec 0044](specs/0044-acpx-meta-harness-leases-and-context-injection.md)). No service reads another's files; one script, `scripts/e2e_loop_mcp_facts.py`, runs hub-mcp's tools against a real `serve`, its schema `loop` and the fact graph's tables on one PostgreSQL 16 database, through a dry run, a paused run that is steered, approved and resumed, and its facts loaded by `emit-facts` and read back by `graph_query` ([spec 0027](specs/0027-cross-service-loop-mcp-facts-e2e-proof.md)).

In short, for the drawing above: the web app's loop control and hub-mcp's 13 loop-engine write tools reach loop-engine only through its API, with its token (optionally narrowed via `serve --mcp-token-env`, which refuses `/workbench/secrets*` and unrelated admin routes with `403 mcp_token_route_forbidden`, platform D-0073 rule 5) and server-derived `X-Central-Hub-Actor` attribution; `/signals?view=graph` renders the Visual Plain-English Execution Graph DAG over loop-engine's persisted `depends_on` and `done_gate` signal columns (SQLite and PostgreSQL 16, edited via `PATCH /api/v1/workbench/signals/{signalId}`); hub-mcp's MCP gateway (spec 0080, [`D-0010`](decisions/0010-forward-external-mcp-tools-through-hub-mcp-gateway.md)) reaches an external MCP server only over https to a public address, for a tool its policy allows and whose pinned schema still matches, and never sends the caller's token; opt-in pure-stdlib read-only bridges add `code_graph_query`/`code_graph_neighbors` (`HUB_MCP_CODE_GRAPH_DIR`) and `memory_search`/`memory_stats` (`HUB_MCP_MEMORY_ENABLED=1` + `HUB_MCP_MEMORY_UPSTREAM_URL`, merged on `main`, not yet deployed on c1); both `hub-mcp` (`hub_capability_list`, `hub_capability_query`) and `services/web` (`GET /api/v1/capabilities`, `/systems?view=capabilities`) serve the ASK-25 grounded capability registry (51 capabilities across 11 primitive families, SHA-256 verified); `/studio`'s dashboards are kept by loop-engine (spec 0080); `VpsFleetStrip` surfaces live read-only VPS Paperclip agents, tasks and routines across `/agents`, `/work`, `/loops` and `/chat` via `GET /api/v1/workbench/paperclip/overview`; loop-engine alone writes schema `loop` in `facts-db` (checkpoints, the task board, signals with `depends_on` and `done_gate`, runtime facts, synergy leases and handoff packets from spec 0082 / [`D-0011`](decisions/0011-coordinate-multi-agent-writes-with-workspace-leases-and-handoffs.md)); its scheduler starts the bundled graphs' triggers; it starts live boxes as Jobs in `hub-agents` through the Kubernetes API; on c1, `workerToken` and `workerRoute` are on (exposing only `POST /workbench/harness/*` and `GET /healthz` through Gateway `apps`), `paperclip` is on, and `vpsEgressEnabled` is on at the platform root (with `vpsEgressHost` set on c1, routing `central-hub-app` and `loop-engine` one way through `vps-egress:1056` to Paperclip, OmniRoute and OpenClaw on the VPS), while `localLlmEnabled` gates access to the local GPU host for dense embeddings and System-1 pre-triage. Keys saved on `/connect` go to loop-engine's vault (write-only to agents and rows; since spec 0084 a signed-in admin can reveal a value on `/connect/guardrails?view=vault`, each reveal recorded, while `hub-mcp` has zero vault or reveal tools), which on c1 is the `k8s-secret` backend: one Kubernetes Secret in loop-engine's namespace, written only by loop-engine. That is an exception to the platform's rule that secrets come from OpenBao through External Secrets, which still give each app its own deploy secrets (database passwords, API tokens); it stands until the owner moves the vault to the app's `openbao` backend (platform D-0010, proposed).

### One loop-engine run

![One run: POST /runs passes the pressure gate, the changed_files check and validation, walks checkpointed nodes to a blind judge panel, may pause as PAUSED_ASK for a person, is delivered with a SHA-256 receipt, and emit-facts turns the receipt into append-only SQL for facts-db](reference/images/loop-engine-lifecycle.svg)

```mermaid
stateDiagram-v2
  [*] --> RUNNING: POST /runs, past the guards and validation
  [*] --> Refused: 503 pressure gate, 409 changed_files
  RUNNING --> PAUSED_ASK: an ask with no answer
  PAUSED_ASK --> RUNNING: steer or answer, then resume
  RUNNING --> DELIVERED: a passing panel, or yes
  RUNNING --> ABORTED
  RUNNING --> FAILED
  UNKNOWN --> FAILED: reclaimed, on positive evidence only
  DELIVERED --> [*]: emit-facts
```

*In words:* a run starts only after `serve`'s guards and the graph's validation pass; a refused request takes no slot and stores nothing. A running run writes each settled step before the next, so it can pause at an ask (`PAUSED_ASK`) and resume without rerunning a step. It ends `DELIVERED`, `ABORTED` or `FAILED`, each with a receipt, and a delivered run's receipt is what `emit-facts` turns into facts. `UNKNOWN`, a run whose end was not seen, keeps its slot until it is reclaimed to `FAILED`; nothing in `serve` writes it yet ([spec 0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md)).

### The fact graph

![The fact graph: entities, facts and evidence tables; one fact replaced on the world and system clocks, closed and never deleted; and the four trust grades, measured_live, sourced, inferred and not_tested](reference/images/facts-bitemporal-model.svg)

*In words:* every fact names one entity and the evidence it came from, carries one of four trust grades, and holds on two time ranges, world time (`valid_from` to `valid_to`) and system time (`recorded_at` to `superseded_at`). A replaced fact is closed on both, never deleted, so `graph_query` as of any time sees what held then, as the store knew it then ([spec 0014](specs/0014-facts-view.md), [spec 0015](specs/0015-facts-postgres-reader.md)). Beyond `c1`, `facts-db` also emits an outbound read-only snapshot (`c1-facts-db`) into the VPS 4-store `interoperable-context` graph (`agent-notebook`, `c1-facts-db`, `hermes`, `openclaw`) with OpenClaw parity, complementing AST-only `Graphify` code graphs and `Mem0`+`Qdrant` snapshot portability (platform D-0077). The words are in [the glossary](glossary.md).

## Components

### Parts

| Part | Code | Reads | Replaceable by |
|---|---|---|---|
| Pages | `services/web/src/app/`, `src/components/` | the client only, never files or databases ([seam test](../services/web/tests/seam.test.ts)) | any front end that calls the same API |
| Client and API | `services/web/src/lib/hub.ts`, `src/app/api/v1/`, `openapi/hub-api.yaml` | the readers | any backend that passes `npm run contract` ([central-hub-app D-0003](decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md)) |
| Catalog and agent sheets | `src/lib/catalog.ts`, `src/lib/agents.ts` | `catalog/`, shipped with the app | an API client ([central-hub-app D-0001](decisions/0001-start-from-a-new-repository-with-a-catalog-seam.md), [central-hub-app D-0002](decisions/0002-show-agent-sheets-from-files-and-reject-secrets.md)) |
| Notebook and work views | `src/lib/notebook.ts`, `src/lib/work.ts` | the notebook checkout in `HUB_NOTEBOOK_DIR` | any reader of the same API paths ([central-hub-app D-0007](decisions/0007-read-the-notebook-from-files-in-the-app.md)) |
| Systems view | `src/lib/systems.ts` | the Proxmox snapshot in `HUB_FEED_DIR` | another snapshot file |
| Facts view | `src/lib/facts.ts` (SQLite), `src/lib/facts-pg.ts` (PostgreSQL 16) | `HUB_FACTS_DB` or `HUB_FACTS_DSN`, never both, read-only | another store behind the same two readers ([spec 0015](specs/0015-facts-postgres-reader.md)) |
| Runs view | `src/lib/runs.ts`, `src/lib/runs-pg.ts` (through `facts-pg.ts`'s connection) | schema `loop` in the database `HUB_FACTS_DSN` names, read-only | any reader behind `HubApi.runs`, such as a client of loop-engine's `serve` ([spec 0022](specs/0022-loop-runs-view.md)) |
| Sign-in | `src/proxy.ts`, `src/lib/auth/`, `src/app/auth/` | the provider's settings, from mounted files | an auth library behind the same guard ([central-hub-app D-0005](decisions/0005-sign-in-without-an-auth-library.md)) |
| Loop control | `src/lib/loop-control.ts`, the `POST` routes and `graphs/` under `src/app/api/v1/runs/`, `src/components/RunControls.tsx`; the workbench and its chat (`src/lib/workbench-control.ts`, `src/lib/workbench-chat.ts`) and the task board (`src/lib/work-board.ts`, spec 0039) | opt-in: loop-engine's API at `LOOP_ENGINE_API_URL`, its token from `LOOP_ENGINE_API_TOKEN_FILE`; the session's groups | any client of `serve`'s routes, such as hub-mcp's tools ([spec 0025](specs/0025-web-loop-control-actions.md)) |
| Pickup loop | `src/lib/loop.ts`, `src/lib/loop-run.ts` | the notebook's task notes | another runner of the same pure decisions ([central-hub-app D-0008](decisions/0008-run-the-pickup-loop-in-the-app.md)) |
| hub-mcp | `services/mcp/src/hub_mcp/` | the notebook, the fact graph (`HUB_MCP_GRAPH_DB` or `HUB_MCP_GRAPH_DSN`), loop-engine's schema `loop` in the same database or its SQLite file (`HUB_MCP_LOOP_DB`), c1, GitHub; opt-in, loop-engine's API at `HUB_MCP_LOOP_API_URL` (with verified OIDC `X-Central-Hub-Actor` attribution), local AST snapshots (`HUB_MCP_CODE_GRAPH_DIR`), and a read-only memory facade (`HUB_MCP_MEMORY_ENABLED=1`, `HUB_MCP_MEMORY_UPSTREAM_URL`) | another MCP server with the same tools ([central-hub-app D-0009](decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md), [D-0010](decisions/0010-forward-external-mcp-tools-through-hub-mcp-gateway.md)) |
| loop-engine | `services/loop-engine/src/loop_engine/`, `graphs/`, `schemas/graph.schema.json`, `sql/loop_schema.sql` | `validate`: only the graph files named on its command line; `run`: the graph, its checkpoint file or the PostgreSQL DSN in `LOOP_ENGINE_PG_DSN`, a git checkout and, outside dry runs, OmniRoute from `LOOP_ENGINE_OMNIROUTE_*`; `migrate`, `emit-facts` and `serve`: the checkpoint store, and `serve` tokens from `--bearer-token-env`, optional `--worker-token-env`, and optional route-narrowed `--mcp-token-env` (platform D-0073 rule 5), the graph files in `--graphs-dir` and, with `--pressure-gate`, Linux's `/proc`; signals store (`signals.py`, SQLite and PostgreSQL 16 `depends_on` and `done_gate` DAG persistence); a `GatedProvider`: its usage ledger, a SQLite file or `loop.usage_ledger`; a retrieval store: a SQLite file or the `loop.rag_*` tables; `serve`'s workbench: the `--db` file or the `loop.workbench_*` tables and `loop.usage_ledger`, and a provider probe's one model-list address; `serve`'s chat (spec 0038): the same tables and ledger, a provider's key from an allowlisted environment variable or a file under `LOOP_ENGINE_PROVIDER_SECRETS_DIR`, and one call to that provider's chat address (the pinned public address, or a loopback or cluster gateway); `safe_fetch`: the one public address it checked for a URL's host; a builder run: the `--repo` checkout and its worktrees under `--worktree-root` | any runner that reads the published JSON Schema; the graphs are plain JSON and the checkpoints plain SQLite or PostgreSQL ([spec 0016](specs/0016-loop-engine-graph-schema-and-validator.md), [spec 0019](specs/0019-loop-engine-runtime-and-checkpoints.md), [spec 0020](specs/0020-loop-engine-pg-checkpoints-and-cli-builder.md), [spec 0021](specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md), [spec 0023](specs/0023-loop-engine-cli-builder-wiring-and-run-dispatch.md), [spec 0026](specs/0026-loop-graph-catalog-and-discovery.md), [spec 0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md), [spec 0032](specs/0032-ai-policy-budget-and-delegation-gate.md), [spec 0033](specs/0033-hybrid-retrieval-chunker-and-ssrf-pinned-fetcher.md), [spec 0035](specs/0035-workbench-agents-providers-models-api.md), [spec 0038](specs/0038-secret-resolver-policy-gated-workbench-chat.md), [D-0011](decisions/0011-coordinate-multi-agent-writes-with-workspace-leases-and-handoffs.md), [D-0012](decisions/0012-allow-audited-human-only-vault-reveal-and-credentials-namespace.md)) |
| Live box image | `services/agent-box/`: `Dockerfile`, `Dockerfile.watch` and their entrypoints | nothing at build time but its pinned base, Debian's archive and ttyd's checked release; at run time its `/workspace`, `/tmp`, its box token's read-only file (when loop-engine mounts one) and loop-engine's box routes | any image with the same tools, user and entrypoint contract; its watch sidecar by any read-only terminal server on the pod's loopback ([spec 0058](specs/0058-usable-agent-boxes-image-token-tty-and-watch.md)) |

## How the platform runs them on c1

All three runtime services run on c1 with all 19 bundled loop graphs. As of 2026-12-23, the platform repository, `jonhill90/central-hub`, pins each chart's `source.commit` by full SHA via reviewed pull request (currently `dbbc3303`, `central-hub#1333`, which includes `/signals?view=graph` with persisted `depends_on` and `done_gate`, verified OIDC actor attribution and `--mcp-token-env`, and opt-in `code_graph_*`, while `#140` `memory_bridge` is built and merged on `main` and not yet live on c1 per platform D-0074). `loop-engine` runs in namespace `loop-engine`, its checkpoints in `facts-db`'s schema `loop`, and both the web app's and `hub-mcp`'s loop control are on, so each holds `loop-engine`'s API token. How to run it there: the platform's runbook [Run loop-engine on c1](https://github.com/jonhill90/central-hub/blob/main/docs/runbooks/run-loop-engine-on-c1.md).

`loop-engine`'s switches on c1, from [its values file](https://github.com/jonhill90/central-hub/blob/main/hosts/kubernetes/home/c1/apps/loop-engine/values.yaml) (`hosts/kubernetes/home/c1/apps/loop-engine/values.yaml`) and the platform's root values (`hosts/kubernetes/home/c1/root/values.yaml`), as of 2026-12-23:

| Switch | On c1 | What it means |
|---|---|---|
| `maxConcurrentRuns` | `8` | at most eight runs hold a slot at once |
| `providerSecrets.enabled` | `false` | no model keys mounted from OpenBao |
| `liveWorkbench.enabled` | `true` | live runs are allowed (`serve --allow-live-workbench`), each still behind its own gate; a run is dry unless asked to be live |
| `secretVault.backend` | `k8s-secret` | keys saved on `/connect` go to one Kubernetes Secret (`workbench-secrets`) in `loop-engine`'s namespace, write-only to agents with audited human-only reveal on `/connect/guardrails?view=vault` (spec 0084); not External Secrets or OpenBao (platform D-0010, proposed) |
| `workerToken.enabled` | `true` | `acpx` worker token synced from OpenBao (`c1/loop-engine` `worker-token`) for subscription harness workers |
| `workerRoute.enabled` | `true` | path-restricted Gateway HTTPRoute exposing `POST /workbench/harness/*` and `GET /healthz` only |
| `liveBoxes.enabled` | `true` | live boxes run as Jobs in namespace `hub-agents` with `boxTokens: true` and `tty: k8s` |
| `scheduler.enabled` | `true`, tick 30 s | triggers start runs, dry unless a trigger's payload says `dry_run: false` |
| `starterSeed.enabled` | `true` | idempotent `seed-starter` init container seeds starter templates, providers and draft agents |
| `ragSync.enabled` | `true`, `45 */6 * * *` | periodic RAG corpus sync CronJob ingests platform docs and knowledge folders through `loop-engine`'s API |
| `paperclip.enabled` | `true` | `LOOP_ENGINE_PAPERCLIP_ENABLED=1`: Paperclip adapter actions and live VPS overview enabled |
| `vpsEgressEnabled` (root values) | `true` | with `vpsEgressHost` set on c1, enables the `vps-egress` proxy (`port 1056`) and switches on `vpsEgress.enabled` for `loop-engine` and `central-hub-app`, routing one way to Paperclip, OmniRoute and OpenClaw on the VPS |
| `localLlmEnabled` (root values) | `true` | with `localLlmCidr` set on c1, enables `loop-engine`'s `localLlm` egress for dense embeddings and System-1 pre-triage |
| `hermesAgentEnabled` (root values) | `true` | runs the `hermes-agent` pilot and nightly SQLite backup CronJob in namespace `hermes-agent`, with throwaway move and restore drills executed via scoped `hermes-c1-ops` on `2026-12-22` (authoritative Hermes remains on the VPS; GKE Autopilot `hermes-autopilot` holds `replicaCount: 0` after a `2026-12-22` move drill; optional tool-key `hermes doctor` advisories and formal cutover remain open under proposed platform D-0075, D-0076, [platform spec 0025](https://github.com/jonhill90/central-hub/blob/main/docs/specs/0025-portable-hermes-k8s-move-cutover-and-restore.md)) |
| `clients` (ingress) | `hub-mcp`, `central-hub-app`, Gateway (`workerRoute`) | only these clients may call `loop-engine`; a live box in `hub-agents` is refused at `loop-engine`'s ingress NetworkPolicy |
| `hub-mcp` `loopControl` | `enabled: true`, `confirmed: true` | `hub-mcp` holds `loop-engine`'s API token and enabling `loopControl` also sets `HUB_MCP_SYNERGY_ENABLED=1` (platform chart `hosts/kubernetes/home/c1/apps/hub-mcp/templates/app.yaml`), serving `46` tools on c1 (`39` default + `7` Spec 0082 synergy: `28` read-only + `18` admin-gated); over Keycloak realm `lab` static PKCE (`client_id="hub-mcp"`), Hermes `default` uses all `46` tools while specialists (`architect`, `researcher`, `curator`, `ops`) allowlist `27` read-only tools with zero write tools |

Of the connectors, `git_forge` (GitHub) and `cloudflare` work over public HTTPS on 443, and `paperclip` and `omniroute` work through the enabled `vps-egress` proxy. An in-cluster OpenBao (while `openbaoInCluster` is false), Obsidian and the LAN lab hosts (Proxmox, Grafana, OPNsense, Keycloak) remain probe-only / blocked by `loop-engine`'s egress NetworkPolicy and are badged on `/connect` ([spec 0059](specs/0059-connectors-approval-queue-marketplace-and-paperclip.md)). Platform decision records live in one register ([index](https://github.com/jonhill90/central-hub/blob/main/docs/decisions/README.md)): D-0009 (`acpx` worker route), D-0010 (`k8s-secret` vault), D-0014 (live boxes in `hub-agents`), D-0068 (task board), D-0069 (live runs, scheduler and operational loops), D-0070 (runtime facts and ontology), D-0071 (skills and connectors' read actions), D-0072 (provider lanes), D-0073 (`hub-mcp`'s write tools), D-0074 (an app spec's `done` means built and merged, not live on c1), D-0075 (portable Hermes across VPS, c1 and GKE with scoped `hermes-c1-ops`), D-0076 (GKE Autopilot `billing-guard` and GCP `agent-platform` audit foundation) and D-0077 (AST-only `Graphify`, `Mem0`+`Qdrant` snapshot portability, runtime-only `hub-mcp` and `interoperable-context` parity).

### How a commit reaches c1

```mermaid
flowchart LR
  subgraph app_repo["central-hub-app, here"]
    sweb["services/web"]
    smcp["services/mcp"]
    sle["services/loop-engine"]
  end
  subgraph platform["jonhill90/central-hub"]
    values["Chart values: source.commit, a full sha"]
  end
  subgraph c1["Cluster c1"]
    argo["Argo CD, reads central-hub main"]
    podweb["central-hub-app pod (npm ci, npm run build)"]
    podmcp["hub-mcp pod (pip --require-hashes)"]
    podle["loop-engine pod (pip --require-hashes)"]
    db[("facts-db, PostgreSQL 16")]
    gw["Gateway: hub and mcp names"]
  end

  values --> argo
  argo --> podweb
  argo --> podmcp
  argo --> podle
  sweb -.->|"pinned sha"| podweb
  smcp -.->|"pinned sha"| podmcp
  sle -.->|"pinned sha"| podle
  podweb -->|"read-only role"| db
  podmcp -->|"read-only role"| db
  podle -->|"schema loop"| db
  gw --> podweb
  gw --> podmcp
```

*In words:* nothing is pushed from here and no image is published ([central-hub-app D-0004](decisions/0004-where-the-app-image-is-stored.md)). The platform repository pins one commit of this repository per service by its full sha, by reviewed pull request. On c1, Argo CD applies the platform's charts. Each pod's init container fetches its service's folder at that commit: the web app's runs `npm ci` and `npm run build`, and hub-mcp's and loop-engine's install `requirements.txt` with `pip --require-hashes`. The Gateway serves them on their own names. The fact graph's PostgreSQL 16 database, `facts-db`, is the platform's, reached by the web app and hub-mcp with a read-only role and by loop-engine with its own role for schema `loop`. Which of these are switched on (hub-mcp, `facts-db`, loop-engine, sign-in, loop control) is set in the platform's chart values, and how to run each is in the platform's runbooks, for example `docs/runbooks/run-the-central-hub-app-on-c1.md` there.


### The c1 deployment view

```mermaid
flowchart TB
  subgraph nsweb["namespace central-hub-app"]
    app["central-hub-app (loopControl on, VpsFleetStrip)"]
  end
  subgraph nsmcp["namespace hub-mcp"]
    hubmcp["hub-mcp (loopControl + synergy on, 46 tools)"]
  end
  subgraph nsle["namespace loop-engine"]
    le["loop-engine (maxConcurrentRuns 8, scheduler on, liveWorkbench on, workerRoute on)"]
    vaultsecret[("k8s-secret vault: one Secret")]
  end
  subgraph nsfacts["namespace facts-db"]
    pg[("facts-db, PostgreSQL 16, port 5432")]
  end
  subgraph nsagents["namespace hub-agents"]
    box["Live box Jobs (liveBoxes on, tty k8s)"]
  end
  subgraph nsvps["namespace vps-egress"]
    proxy["vps-egress proxy (vpsEgressEnabled true, port 1056)"]
  end
  vps["OmniRoute, Paperclip and OpenClaw on the VPS"]

  app -->|"allowed: API"| le
  hubmcp -->|"allowed: API"| le
  app -->|"5432"| pg
  hubmcp -->|"5432"| pg
  le -->|"5432"| pg
  le --> vaultsecret
  le -->|"Kubernetes API: create Jobs"| box
  box -.->|"refused at loop-engine ingress"| le
  le -->|"allowed: 1056"| proxy
  proxy -->|"one-way tailnet"| vps
```

*In words:* each service runs in its own namespace on c1, and NetworkPolicies decide who reaches whom. The web app and `hub-mcp` may call `loop-engine`'s API (and Gateway `apps` forwards only `POST /workbench/harness/*` and `GET /healthz` for `workerRoute`); all three reach `facts-db` on 5432; `loop-engine` starts live boxes in `hub-agents` through the Kubernetes API, and a live box calling back into `loop-engine` is refused at `loop-engine`'s ingress. With `vpsEgressEnabled` on at the platform root (and `vpsEgressHost` set on c1), `loop-engine` reaches OmniRoute, Paperclip and OpenClaw on the VPS one way through the `vps-egress` proxy on port 1056. In the opposite direction, narrow `/32` `tcp:443` Tailscale ACL grants allow the VPS Hermes fleet to reach `hub-mcp` on c1's Gateway via static PKCE `client_id="hub-mcp"` (`46` tools on `default`, `27` read-only tools on specialists), while outbound `c1-facts-db` snapshots feed the VPS 4-store `interoperable-context` graph alongside AST-only `Graphify` and `Mem0`+`Qdrant` snapshot portability (platform D-0077), and namespace `hermes-agent` hosts the c1 pilot, nightly SQLite backup, and throwaway move/restore drills (executed `2026-12-22` ahead of formal cutover; platform D-0075). Keys saved on `/connect` stay in one Kubernetes Secret in `loop-engine`'s namespace, with human-only audited reveal on `/connect/guardrails?view=vault` and zero access from `hub-mcp`.

## What checks what

- CI runs seven jobs on every pull request ([`ci.yml`](../.github/workflows/ci.yml)): `app` and `image` for `services/web`, `agent-box` for `services/agent-box` (both images built, never pushed, and smoke-tested: tools, UID 1000, read-only root, SIGTERM, a loopback-only sidecar; [spec 0058](specs/0058-usable-agent-boxes-image-token-tty-and-watch.md)), `hub-mcp` for `services/mcp`, `loop-engine` for `services/loop-engine` (which also validates the starter graphs in a network namespace with only loopback), `e2e`, which runs hub-mcp, `loop-engine serve` and the fact graph together on PostgreSQL 16 with no mock between them ([spec 0027](specs/0027-cross-service-loop-mcp-facts-e2e-proof.md)), and `docs` for the whole repository (which also checks that hub-mcp's test copy of `sql/loop_schema.sql` is loop-engine's file, and that hub-mcp's and the web app's copies of `schemas/ontology.json` are loop-engine's, runs [`scripts/check_docs.py`](../scripts/check_docs.py) on `docs/` and [`scripts/check_adr_guards.py`](../scripts/check_adr_guards.py) over `docs/` and top-level docs against [`docs/decisions/CORRECTIONS.md`](decisions/CORRECTIONS.md) and `services/` staleness, as [the docs README](README.md#the-doc-standards-check) says, and checks that the drawings are what [`reference/images/build.py`](reference/images/README.md) draws). The steps to run the same checks locally are in [the runbooks](runbooks/README.md).
- The platform's own CI checks that hub-mcp's ClusterRole on c1 equals its own allowlist of kinds, kept by hand in step with `INCLUSTER_RESOURCES` in `services/mcp/src/hub_mcp/c1.py` here. That check does not read this repository, so a new kind is added in both ([hub-mcp's README](../services/mcp/README.md), "Change it").
