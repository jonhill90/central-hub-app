---
id: ARCH
kind: architecture
title: Architecture
status: accepted
created: 2026-12-01
updated: 2026-12-06
---
# Architecture

## Overview

How the parts fit today. This file is living: it changes with each pull request that changes how the parts fit. It holds no "why" (see [`decisions/`](decisions/README.md)) and no steps (see [`runbooks/`](runbooks/README.md)). Settings and stores are in [the web app reference](reference/web-app.md) and [hub-mcp's README](../services/mcp/README.md).

Status: the code on `main` as of 2026-12-06 (specs up to 0060). Three services, all three deployed on c1 by the platform repository, `jonhill90/central-hub` (as of 2026-12-06, c1 runs app commit `b60a2655`, spec 0055, which bundles 16 of today's 19 loop graphs; the switches are in [How the platform runs them on c1](#how-the-platform-runs-them-on-c1)). The web app reads, apart from its pickup loop and its opt-in, admin-only loop control. hub-mcp reads by default; with loop control on (as on c1) it offers 13 admin-gated write tools, 35 tools in all (37 with `HUB_MCP_PAPERCLIP_ENABLED=1`), which call loop-engine with its API token and never write a database (platform D-0073, proposed, which amends platform D-0046 rule 21, "hub-mcp stays read-only"; [index](https://github.com/jonhill90/central-hub/blob/main/docs/decisions/README.md)). loop-engine validates its 19 bundled loop graphs and runs them with checkpoints, from a checkout, CI, or its API on c1.

![The three services and what they use: a person reaches the web cockpit, an agent reaches hub-mcp's 37 tools (23 read-only, 14 admin-gated), both reach loop-engine only through its HTTP API, and the stores below are the platform's](reference/images/central-hub-app-overview.svg)

The drawings on this page come from [`reference/images/build.py`](reference/images/README.md); the Mermaid diagrams below hold the full detail.

## Data flow

### The services

```mermaid
flowchart LR
  person(["Person, in a browser"])
  agent(["Agent, an MCP client"])
  idp["Keycloak (OIDC)"]

  subgraph web["services/web: the web app"]
    pages["Pages: /work, /agents, /chat, /runs, /loops, /facts, /connect, /dictionary, /harness"]
    client["One data client (hub.ts)"]
    readers["Readers: catalog, agents, notebook, facts, runs"]
    control["Loop control and workbench routes (admins)"]
    pickup["Pickup loop (off unless HUB_LOOP=on)"]
    pages --> client
    client --> readers
    pages -.->|"admin forms"| control
  end

  subgraph mcp["services/mcp: hub-mcp, 37 tools"]
    reads["23 reads: hub_orient, notebook, c1_read, github_read, graph_query, facts_neighbors, work_list, loop_runs, rag_search, chat_read_thread, approval_list, gateway_policy_status, gateway_list_tools"]
    writes["13 admin-gated writes: loop_start, loop_steer, work_create, facts_assert, chat_send, approval_decide and more"]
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
    omni["OmniRoute (off from c1)"]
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
  worker -.->|"pulls jobs (route off on c1)"| hq
  runner -.->|"judges and workers"| omni
  leapi -->|"git_forge connector"| gh
```

*In words:* a person's browser asks the web app's pages, which get every piece of data through one client. The client reads through one reader module per store, either in the same process (`local`) or over the read-only `/api/v1` described by the OpenAPI file (`http`), so a backend that passes the contract tests can replace the readers. With `HUB_AUTH=oidc` the app signs people in against an OIDC provider and opens the private views (notebook, work, systems, facts, runs); the runs view reads loop-engine's schema `loop` from the facts view's PostgreSQL database with that view's read-only connection and its own SQL, answering `available: false` until the schema is there ([spec 0022](specs/0022-loop-runs-view.md)). `hub-mcp` gives agents read-only tools over the same notebook and fact graph, plus c1 and GitHub, and `hub_orient`, one bounded summary of all of them for a session's first call ([spec 0017](specs/0017-hub-mcp-orient-tool.md)); over HTTP it refuses any request without a token from that provider, and its refusal names its OAuth metadata so a client can find that provider and sign in ([spec 0018](specs/0018-mcp-oauth-discovery-and-smoke-client.md)). loop-engine's validator reads only the graph files it is given and answers valid, or invalid with coded problems; it reaches no network, model or database ([spec 0016](specs/0016-loop-engine-graph-schema-and-validator.md)). Its runner validates a graph first and runs nothing when it is invalid; then it walks the graph, computes risk facts from the diff itself, runs each panel's judges in parallel through OmniRoute, runs script checks in a checkout, and writes every settled step to an append-only checkpoint store, so a stopped run resumes without repeating a step and ends with a sha256 receipt ([spec 0019](specs/0019-loop-engine-runtime-and-checkpoints.md)). The store is a SQLite file or PostgreSQL's schema `loop`, where an advisory lock lets one controller at a time hold a run; a CLI builder can do a worker's step in its own git worktree, and its diff is what the judges review and what it commits ([spec 0020](specs/0020-loop-engine-pg-checkpoints-and-cli-builder.md)). `loop-engine migrate` applies that schema, safe to run again; `emit-facts` prints a finished run's receipt as append-only SQL for the fact graph, which the graph's loader applies; `serve` lists and reads runs and takes a steer note or a person's answer over HTTP, on loopback unless a bearer token is set; and hub-mcp's `loop_runs` and `loop_run_detail` read schema `loop` with their own SQL, answering `available: false` where it does not exist yet ([spec 0021](specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md)). `run --branch --builder-cmd` binds the CLI builder from the command line and keeps its worktree under `--worktree-root`, so a run paused or killed in one process resumes in another without repeating a settled step; `serve --graphs-dir` also validates and starts dry runs of the graphs in that one folder (`POST /runs`, `POST /runs/<id>/resume`) on a bounded number of threads ([spec 0023](specs/0023-loop-engine-cli-builder-wiring-and-run-dispatch.md)). hub-mcp's `loop_start`, `loop_steer`, `loop_approve` and `loop_resume` (and, later, its task board and `facts_assert` writes, 11 in all) call those routes over HTTP, never importing loop-engine or writing a database; they are off unless `HUB_MCP_LOOP_API_URL` is set, and over HTTP with sign-in only a caller in `HUB_MCP_ADMIN_GROUPS` may use them ([spec 0024](specs/0024-hub-mcp-loop-control-tools.md)). The web app's `POST /api/v1/runs` and `/api/v1/runs/<id>/steer`, `/approve` and `/resume` call the same routes, and `/runs` shows their forms, only when `LOOP_ENGINE_API_URL` is set and the signed-in person is in `LOOP_ENGINE_ADMIN_GROUPS`, and only for requests from the app's own pages; otherwise the routes answer `503`, `403` or `401` with no call and the pages stay read-only ([spec 0025](specs/0025-web-loop-control-actions.md)). `serve`'s `GET /graphs` lists the 19 bundled graphs (or whatever `--graphs-dir` holds) by file name, id, description and size, never a path; hub-mcp's read-only `loop_graphs` and the web app's `GET /api/v1/runs/graphs` pass it on to any signed-in caller once loop control is on, and the start form on `/runs` offers it as a picker ([spec 0026](specs/0026-loop-graph-catalog-and-discovery.md)). `GET /graphs/<name>` answers one graph's nodes, panels and edges, with no connection or path; the web app's `GET /api/v1/runs/graphs/{name}` passes it on under the graph list's rules, and `/runs` and each run's page draw it, the latter with the run's verdicts on it ([spec 0029](specs/0029-command-center-runs-cockpit-and-profile.md)). `/harness` lists the same graphs, each valid one's entry from its drawing, beside the API's operations from a checked copy of the OpenAPI file and the agents, areas and rooms, and `/facts` and each agent's page draw the fact graph and the sheet in more than one view, all through the same data client ([spec 0030](specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md)). The layout reads who is signed in from the session cookie on the server, and the runs paused on a question through the data client, for the top bar's account menu and bell; `/profile`'s choices stay in the browser. Before `POST /runs` takes a slot, `serve` refuses a run whose `changed_files` overlap an open run's (`409`, unless a `force_reason` is recorded), counts an `UNKNOWN` run, one whose end was not seen, as holding a slot, and with `--pressure-gate` refuses (`503`) while Linux's `/proc` shows load, low memory or swapping, or cannot be read ([spec 0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md)). A model executor wrapped in loop-engine's `GatedProvider` runs only when a deny-all policy names its model and the principal's calls in the last minute, and tokens and reported cost since midnight UTC, are within limits; it reads them from an append-only usage ledger (`loop.usage_ledger`, or SQLite) and refuses when it cannot. A delegate's policy is never wider than its parent's, and a usage row that cannot be written is counted in `usage_write_gaps` ([spec 0032](specs/0032-ai-policy-budget-and-delegation-gate.md)). loop-engine's `safe_fetch` resolves a URL's host once, refuses unless every address is public, connects to the address it checked and follows no redirect; `chunk_document` cuts a text into overlapping windows named by its sha256, the key facts-db's evidence holds; and a retrieval store (`loop.rag_*`, or SQLite) ranks chunks by `0.6` vector and `0.4` text, says `vector_search_ok=False` and why whenever the vector half did not run, and logs every search append-only ([spec 0033](specs/0033-hybrid-retrieval-chunker-and-ssrf-pinned-fetcher.md)). `serve` also keeps the workbench's agents, model providers and models (`loop.workbench_*`, or the `--db` file), changed in place, and sums today's usage from the ledger; a provider holds a reference to its key (`secret_ref`) and a masked hint, never the key, and its reachability probe goes through `safe_fetch`, or straight to a local Ollama only. The web app's `/api/v1/workbench/*` passes reads to any signed-in person and changes to an admin from its own pages, under loop control's setting, token and rules, keeping each answer to the contract's fields ([spec 0035](specs/0035-workbench-agents-providers-models-api.md)). loop-engine also keeps runtime facts, append-only in `loop.runtime_facts`, which facts-db's notebook refresh never touches: each is checked against a versioned ontology, and a run `serve` takes to `DELIVERED` appends its receipt's facts. The web app's facts reader and hub-mcp's `facts_*` tools merge them with the notebook's facts, each labelled by its source, and walk the merged graph for neighbours, paths, the blast radius and contradictions ([spec 0041](specs/0041-knowledge-graph-engine-ontology-and-runtime-facts.md)). A run `serve` starts holds a lease it heartbeats, and one whose lease ran out with no controller holding it is reclaimed before the next start; a model with no key, an `acpx_harness` subscription, is reached through a pull queue on loop-engine's database (`loop.harness_jobs`) that a standard-library worker on an agent box drains through `acpx`, opening every connection itself, and every prompt carries the agent's verified skills, the most relevant runtime facts and the ontology's summary ([spec 0044](specs/0044-acpx-meta-harness-leases-and-context-injection.md)). No service reads another's files; one script, `scripts/e2e_loop_mcp_facts.py`, runs hub-mcp's tools against a real `serve`, its schema `loop` and the fact graph's tables on one PostgreSQL 16 database, through a dry run, a paused run that is steered, approved and resumed, and its facts loaded by `emit-facts` and read back by `graph_query` ([spec 0027](specs/0027-cross-service-loop-mcp-facts-e2e-proof.md)).

In short, for the drawing above: the web app's loop control and hub-mcp's 13 loop-engine write tools reach loop-engine only through its API, with its token; hub-mcp's MCP gateway (spec 0080) reaches an external MCP server only over https to a public address, for a tool its policy allows and whose pinned schema still matches, and never sends the caller's token; `/studio`'s dashboards are kept by loop-engine (spec 0080); loop-engine alone writes schema `loop` in `facts-db` (checkpoints, the task board, runtime facts); its scheduler starts the bundled graphs' triggers; it starts live boxes as Jobs in `hub-agents` through the Kubernetes API; an acpx worker on the agent box would pull harness jobs over the worker routes, which are off on c1; and OmniRoute, on the VPS, is not reachable from c1 while the platform's `vpsEgressEnabled` is false (platform D-0072, proposed). Keys saved on `/connect` go to loop-engine's vault (write-only to agents and rows; since spec 0084 a signed-in admin can reveal a value on `/connect/guardrails?view=vault`, each reveal recorded), which on c1 is the `k8s-secret` backend: one Kubernetes Secret in loop-engine's namespace, written only by loop-engine. That is an exception to the platform's rule that secrets come from OpenBao through External Secrets, which still give each app its own deploy secrets (database passwords, API tokens); it stands until the owner moves the vault to the app's `openbao` backend (platform D-0010, proposed).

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

*In words:* every fact names one entity and the evidence it came from, carries one of four trust grades, and holds on two time ranges, world time (`valid_from` to `valid_to`) and system time (`recorded_at` to `superseded_at`). A replaced fact is closed on both, never deleted, so `graph_query` as of any time sees what held then, as the store knew it then ([spec 0014](specs/0014-facts-view.md), [spec 0015](specs/0015-facts-postgres-reader.md)). The words are in [the glossary](glossary.md).

## Components

### Parts

| Part | Code | Reads | Replaceable by |
|---|---|---|---|
| Pages | `services/web/src/app/`, `src/components/` | the client only, never files or databases ([seam test](../services/web/tests/seam.test.ts)) | any front end that calls the same API |
| Client and API | `services/web/src/lib/hub.ts`, `src/app/api/v1/`, `openapi/hub-api.yaml` | the readers | any backend that passes `npm run contract` ([central-hub-app D-0003 (retired)](decisions/README.md#retired-records)) |
| Catalog and agent sheets | `src/lib/catalog.ts`, `src/lib/agents.ts` | `catalog/`, shipped with the app | an API client ([central-hub-app D-0001 (retired)](decisions/README.md#retired-records), [central-hub-app D-0002 (retired)](decisions/README.md#retired-records)) |
| Notebook and work views | `src/lib/notebook.ts`, `src/lib/work.ts` | the notebook checkout in `HUB_NOTEBOOK_DIR` | any reader of the same API paths ([central-hub-app D-0007 (retired)](decisions/README.md#retired-records)) |
| Systems view | `src/lib/systems.ts` | the Proxmox snapshot in `HUB_FEED_DIR` | another snapshot file |
| Facts view | `src/lib/facts.ts` (SQLite), `src/lib/facts-pg.ts` (PostgreSQL 16) | `HUB_FACTS_DB` or `HUB_FACTS_DSN`, never both, read-only | another store behind the same two readers ([spec 0015](specs/0015-facts-postgres-reader.md)) |
| Runs view | `src/lib/runs.ts`, `src/lib/runs-pg.ts` (through `facts-pg.ts`'s connection) | schema `loop` in the database `HUB_FACTS_DSN` names, read-only | any reader behind `HubApi.runs`, such as a client of loop-engine's `serve` ([spec 0022](specs/0022-loop-runs-view.md)) |
| Sign-in | `src/proxy.ts`, `src/lib/auth/`, `src/app/auth/` | the provider's settings, from mounted files | an auth library behind the same guard ([central-hub-app D-0005 (retired)](decisions/README.md#retired-records)) |
| Loop control | `src/lib/loop-control.ts`, the `POST` routes and `graphs/` under `src/app/api/v1/runs/`, `src/components/RunControls.tsx`; the workbench and its chat (`src/lib/workbench-control.ts`, `src/lib/workbench-chat.ts`) and the task board (`src/lib/work-board.ts`, spec 0039) | opt-in: loop-engine's API at `LOOP_ENGINE_API_URL`, its token from `LOOP_ENGINE_API_TOKEN_FILE`; the session's groups | any client of `serve`'s routes, such as hub-mcp's tools ([spec 0025](specs/0025-web-loop-control-actions.md)) |
| Pickup loop | `src/lib/loop.ts`, `src/lib/loop-run.ts` | the notebook's task notes | another runner of the same pure decisions ([central-hub-app D-0008 (retired)](decisions/README.md#retired-records)) |
| hub-mcp | `services/mcp/src/hub_mcp/` | the notebook, the fact graph (`HUB_MCP_GRAPH_DB` or `HUB_MCP_GRAPH_DSN`), loop-engine's schema `loop` in the same database or its SQLite file (`HUB_MCP_LOOP_DB`), c1, GitHub; opt-in, loop-engine's API at `HUB_MCP_LOOP_API_URL` | another MCP server with the same tools ([central-hub-app D-0009 (retired)](decisions/README.md#retired-records)) |
| loop-engine | `services/loop-engine/src/loop_engine/`, `graphs/`, `schemas/graph.schema.json`, `sql/loop_schema.sql` | `validate`: only the graph files named on its command line; `run`: the graph, its checkpoint file or the PostgreSQL DSN in `LOOP_ENGINE_PG_DSN`, a git checkout and, outside dry runs, OmniRoute from `LOOP_ENGINE_OMNIROUTE_*`; `migrate`, `emit-facts` and `serve`: the checkpoint store, and `serve` a token from the variable `--bearer-token-env` names, the graph files in `--graphs-dir` and, with `--pressure-gate`, Linux's `/proc`; a `GatedProvider`: its usage ledger, a SQLite file or `loop.usage_ledger`; a retrieval store: a SQLite file or the `loop.rag_*` tables; `serve`'s workbench: the `--db` file or the `loop.workbench_*` tables and `loop.usage_ledger`, and a provider probe's one model-list address; `serve`'s chat (spec 0038): the same tables and ledger, a provider's key from an allowlisted environment variable or a file under `LOOP_ENGINE_PROVIDER_SECRETS_DIR`, and one call to that provider's chat address (the pinned public address, or a loopback or cluster gateway); `safe_fetch`: the one public address it checked for a URL's host; a builder run: the `--repo` checkout and its worktrees under `--worktree-root` | any runner that reads the published JSON Schema; the graphs are plain JSON and the checkpoints plain SQLite or PostgreSQL ([spec 0016](specs/0016-loop-engine-graph-schema-and-validator.md), [spec 0019](specs/0019-loop-engine-runtime-and-checkpoints.md), [spec 0020](specs/0020-loop-engine-pg-checkpoints-and-cli-builder.md), [spec 0021](specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md), [spec 0023](specs/0023-loop-engine-cli-builder-wiring-and-run-dispatch.md), [spec 0026](specs/0026-loop-graph-catalog-and-discovery.md), [spec 0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md), [spec 0032](specs/0032-ai-policy-budget-and-delegation-gate.md), [spec 0033](specs/0033-hybrid-retrieval-chunker-and-ssrf-pinned-fetcher.md), [spec 0035](specs/0035-workbench-agents-providers-models-api.md), [spec 0038](specs/0038-secret-resolver-policy-gated-workbench-chat.md)) |
| Live box image | `services/agent-box/`: `Dockerfile`, `Dockerfile.watch` and their entrypoints | nothing at build time but its pinned base, Debian's archive and ttyd's checked release; at run time its `/workspace`, `/tmp`, its box token's read-only file (when loop-engine mounts one) and loop-engine's box routes | any image with the same tools, user and entrypoint contract; its watch sidecar by any read-only terminal server on the pod's loopback ([spec 0058](specs/0058-usable-agent-boxes-image-token-tty-and-watch.md)) |

## How the platform runs them on c1

All three services run on c1. As of 2026-12-06, c1 runs app commit `b60a2655` for each of them; the platform repository, `jonhill90/central-hub`, pins it in each chart's `source.commit`. loop-engine runs in namespace `loop-engine`, its checkpoints in `facts-db`'s schema `loop`, and both the web app's and hub-mcp's loop control are on, so each holds loop-engine's API token. How to run it there: the platform's runbook [Run loop-engine on c1](https://github.com/jonhill90/central-hub/blob/main/docs/runbooks/run-loop-engine-on-c1.md).

loop-engine's switches on c1, from [its values file](https://github.com/jonhill90/central-hub/blob/main/hosts/kubernetes/home/c1/apps/loop-engine/values.yaml) (`hosts/kubernetes/home/c1/apps/loop-engine/values.yaml`) and the platform's root values, as of 2026-12-06:

| Switch | On c1 | What it means |
|---|---|---|
| `maxConcurrentRuns` | `2` | at most two runs hold a slot at once |
| `providerSecrets.enabled` | `false` | no model keys mounted from OpenBao |
| `liveWorkbench.enabled` | `true` | live runs are allowed (`serve --allow-live-workbench`), each still behind its own gate; a run is dry unless asked to be live |
| `secretVault.backend` | `k8s-secret` | keys saved on `/connect` go to one Kubernetes Secret in loop-engine's namespace, write-only; not External Secrets or OpenBao (platform D-0010, proposed); the app's `openbao` backend is not used on c1 |
| `workerToken.enabled` | `false` | no acpx worker token, so no subscription harness worker |
| `workerRoute.enabled` | `false` | no route from outside c1 to the worker paths |
| `liveBoxes.enabled` | `true` | live boxes run as Jobs in namespace `hub-agents` |
| `scheduler.enabled` | `true`, tick 30 s | triggers start runs, dry unless a trigger's payload says `dry_run: false` |
| `clients` (ingress) | hub-mcp, central-hub-app | only these two may call loop-engine; a live box in `hub-agents` is refused at loop-engine's ingress NetworkPolicy |
| `vpsEgressEnabled` (root values) | `false` | no vps-egress proxy, so OmniRoute and Paperclip on the VPS are not reachable from c1 |
| hub-mcp `loopControl` | `enabled: true`, `confirmed: true` | hub-mcp holds loop-engine's API token and offers its 11 write tools |

Of the connectors, only `git_forge` (GitHub) does useful work from c1: loop-engine's egress allows DNS, `facts-db` and public HTTPS on 443. Paperclip, an in-cluster OpenBao, Obsidian and the lab hosts (Proxmox, Grafana, OPNsense, Keycloak) are probe-only cards, marked on `/connect` ([spec 0059](specs/0059-connectors-approval-queue-marketplace-and-paperclip.md)). These open decisions are all platform records, kept in one register ([index](https://github.com/jonhill90/central-hub/blob/main/docs/decisions/README.md)): D-0009 (acpx worker route), D-0010 (the `k8s-secret` vault), D-0014 (live boxes in `hub-agents`), D-0068 (task board), D-0069 (live runs, scheduler and operational loops), D-0070 (runtime facts and ontology), D-0071 (skills and connectors' read actions), D-0072 (provider lanes), D-0073 (hub-mcp's write tools) and D-0074 (an app spec's `done` means built and merged, not live on c1), all proposed.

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

*In words:* nothing is pushed from here and no image is published ([central-hub-app D-0004 (retired)](decisions/README.md#retired-records)). The platform repository pins one commit of this repository per service by its full sha, by reviewed pull request. On c1, Argo CD applies the platform's charts. Each pod's init container fetches its service's folder at that commit: the web app's runs `npm ci` and `npm run build`, and hub-mcp's and loop-engine's install `requirements.txt` with `pip --require-hashes`. The Gateway serves them on their own names. The fact graph's PostgreSQL 16 database, `facts-db`, is the platform's, reached by the web app and hub-mcp with a read-only role and by loop-engine with its own role for schema `loop`. Which of these are switched on (hub-mcp, `facts-db`, loop-engine, sign-in, loop control) is set in the platform's chart values, and how to run each is in the platform's runbooks, for example `docs/runbooks/run-the-central-hub-app-on-c1.md` there.


### The c1 deployment view

```mermaid
flowchart TB
  subgraph nsweb["namespace central-hub-app"]
    app["central-hub-app (loopControl on)"]
  end
  subgraph nsmcp["namespace hub-mcp"]
    hubmcp["hub-mcp (loopControl on, 37 tools)"]
  end
  subgraph nsle["namespace loop-engine"]
    le["loop-engine (maxConcurrentRuns 2, scheduler on, liveWorkbench on)"]
    vaultsecret[("k8s-secret vault: one Secret")]
  end
  subgraph nsfacts["namespace facts-db"]
    pg[("facts-db, PostgreSQL 16, port 5432")]
  end
  subgraph nsagents["namespace hub-agents"]
    box["Live box Jobs (liveBoxes on)"]
  end
  subgraph nsvps["namespace vps-egress (not made)"]
    proxy["vps-egress proxy (vpsEgressEnabled false)"]
  end
  vps["OmniRoute and Paperclip on the VPS"]

  app -->|"allowed: API"| le
  hubmcp -->|"allowed: API"| le
  app -->|"5432"| pg
  hubmcp -->|"5432"| pg
  le -->|"5432"| pg
  le --> vaultsecret
  le -->|"Kubernetes API: create Jobs"| box
  box -.->|"refused at loop-engine ingress"| le
  le -.->|"off"| proxy
  proxy -.->|"off"| vps
```

*In words:* each service runs in its own namespace on c1, and NetworkPolicies decide who reaches whom. The web app and hub-mcp may call loop-engine's API; all three reach `facts-db` on 5432; loop-engine starts live boxes in `hub-agents` through the Kubernetes API, and a live box calling back into loop-engine is refused at loop-engine's ingress, since only hub-mcp and central-hub-app are its clients. The vps-egress proxy is not made while `vpsEgressEnabled` is false, so OmniRoute and Paperclip on the VPS are out of reach (dashed lines: refused or off). Keys saved on `/connect` stay in one Kubernetes Secret in loop-engine's namespace.

## What checks what

- CI runs seven jobs on every pull request ([`ci.yml`](../.github/workflows/ci.yml)): `app` and `image` for `services/web`, `agent-box` for `services/agent-box` (both images built, never pushed, and smoke-tested: tools, UID 1000, read-only root, SIGTERM, a loopback-only sidecar; [spec 0058](specs/0058-usable-agent-boxes-image-token-tty-and-watch.md)), `hub-mcp` for `services/mcp`, `loop-engine` for `services/loop-engine` (which also validates the starter graphs in a network namespace with only loopback), `e2e`, which runs hub-mcp, `loop-engine serve` and the fact graph together on PostgreSQL 16 with no mock between them ([spec 0027](specs/0027-cross-service-loop-mcp-facts-e2e-proof.md)), and `docs` for the whole repository (which also checks that hub-mcp's test copy of `sql/loop_schema.sql` is loop-engine's file, and that hub-mcp's and the web app's copies of `schemas/ontology.json` are loop-engine's, runs [`scripts/check_docs.py`](../scripts/check_docs.py) on `docs/`, as [the docs README](README.md#the-doc-standards-check) says, and checks that the drawings are what [`reference/images/build.py`](reference/images/README.md) draws). The steps to run the same checks locally are in [the runbooks](runbooks/README.md).
- The platform's own CI checks that hub-mcp's ClusterRole on c1 equals its own allowlist of kinds, kept by hand in step with `INCLUSTER_RESOURCES` in `services/mcp/src/hub_mcp/c1.py` here. That check does not read this repository, so a new kind is added in both ([hub-mcp's README](../services/mcp/README.md), "Change it").
