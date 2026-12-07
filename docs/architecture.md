---
id: ARCH
kind: architecture
title: Architecture
status: accepted
created: 2026-12-01
updated: 2026-12-05
---
# Architecture

## Overview

How the parts fit today. This file is living: it changes with each pull request that changes how the parts fit. It holds no "why" (see [`decisions/`](decisions/README.md)) and no steps (see [`runbooks/`](runbooks/README.md)). Settings and stores are in [the web app reference](reference/web-app.md) and [hub-mcp's README](../services/mcp/README.md).

Status: the code on `main` as of 2026-12-04. Three services: the web app and hub-mcp, both read-only apart from the web app's pickup loop and both services' opt-in, admin-only loop control, which the platform repository, `jonhill90/central-hub`, deploys; and loop-engine, a validator for loop graphs and a runner that executes them with checkpoints, run from a checkout or CI and not deployed.

![The three services and what they use: a person reaches the web cockpit, an agent reaches hub-mcp's 29 tools (18 read-only, 11 admin-gated), both reach loop-engine only through its HTTP API, and the stores below are the platform's](reference/images/central-hub-app-overview.svg)

The drawings on this page come from [`reference/images/build.py`](reference/images/README.md); the Mermaid diagrams below hold the full detail.

## Data flow

### The services

```mermaid
flowchart LR
  person(["Person, in a browser"])
  agent(["Agent, an MCP client"])
  idp["OIDC provider<br/>(the platform's Keycloak)"]

  subgraph web["services/web: Next.js"]
    pages["Pages"] --> client["One client<br/>src/lib/hub.ts"]
    client -->|"local mode"| readers["Readers, one module each<br/>catalog · agents · notebook<br/>work · systems · facts · runs"]
    client -.->|"http mode"| api["/api/v1, read-only<br/>openapi/hub-api.yaml"]
    api --> readers
    pickup["Pickup loop<br/>off unless HUB_LOOP=on"]
    control["Loop control routes<br/>POST /api/v1/runs, steer, approve, resume<br/>(opt-in, admins only)<br/>GET /api/v1/runs/graphs and /graphs/{name}<br/>(opt-in, signed in)"]
    pages -.->|"admin forms on /runs"| control
  end

  subgraph mcp["services/mcp: hub-mcp, Python"]
    tools["Tools: hub_orient · notebook<br/>c1_read · github_read · graph<br/>loop_runs · loop_run_detail<br/>loop_start · steer · approve · resume<br/>(opt-in, admins only)<br/>loop_graphs (opt-in, signed in)"]
  end

  subgraph le["services/loop-engine: Python, standard library"]
    validator["validate --validate-only<br/>checks V01 to V08"]
    graphs[("graphs/*.json<br/>schemas/graph.schema.json")]
    runner["run: pre-flight, walk,<br/>parallel judge panels,<br/>risk facts from the diff"]
    checkpoints[("Checkpoints, append-only<br/>SQLite; sql/loop_schema.sql<br/>for PostgreSQL 16")]
    leapi["serve: read and control API, POST /runs,<br/>GET /graphs, GET /graphs/name; loopback, bearer token off it"]
    emit["emit-facts: a receipt<br/>as append-only SQL"]
  end

  subgraph data["Read-only data, given by the platform"]
    catalog[("catalog/ files")]
    notebook[("Notebook checkout")]
    feed[("Proxmox snapshot file")]
    facts[("Fact graph<br/>SQLite file or PostgreSQL 16")]
  end

  person -->|"HTTPS"| pages
  pages -.->|"sign-in, HUB_AUTH=oidc"| idp
  agent -->|"streamable HTTP + bearer token"| tools
  tools -.->|"token check"| idp
  readers --> catalog
  readers --> notebook
  readers --> feed
  readers --> facts
  tools --> notebook
  tools --> facts
  tools --> c1api["c1 API, get and list only"]
  tools --> gh["GitHub, read"]
  pickup --> notebook
  pickup -->|"wake, with a mounted token"| routines["Agent routine API"]
  caller(["Person, agent or CI"]) -->|"loop-engine validate FILE"| validator
  validator --> graphs
  caller -->|"loop-engine run GRAPH"| runner
  runner -->|"validate first"| validator
  runner --> checkpoints
  runner -.->|"judges and workers,<br/>OpenAI-compatible, key from env"| omniroute["OmniRoute"]
  runner -.->|"script checks, no shell;<br/>git diff BASE..HEAD"| checkout[("A git checkout")]
  caller -->|"loop-engine migrate"| checkpoints
  caller -->|"HTTP: runs, steer, answer"| leapi
  leapi --> checkpoints
  emit --> checkpoints
  emit -.->|"SQL text, applied by the loader"| facts
  tools -.->|"read-only, schema loop"| checkpoints
  tools -.->|"opt-in, admins only: POST over HTTP"| leapi
  control -.->|"opt-in, admins only: POST over HTTP"| leapi
  readers -.->|"runs view, read-only, schema loop"| checkpoints
```

*In words:* a person's browser asks the web app's pages, which get every piece of data through one client. The client reads through one reader module per store, either in the same process (`local`) or over the read-only `/api/v1` described by the OpenAPI file (`http`), so a backend that passes the contract tests can replace the readers. With `HUB_AUTH=oidc` the app signs people in against an OIDC provider and opens the private views (notebook, work, systems, facts, runs); the runs view reads loop-engine's schema `loop` from the facts view's PostgreSQL database with that view's read-only connection and its own SQL, answering `available: false` until the schema is there ([spec 0022](specs/0022-loop-runs-view.md)). `hub-mcp` gives agents read-only tools over the same notebook and fact graph, plus c1 and GitHub, and `hub_orient`, one bounded summary of all of them for a session's first call ([spec 0017](specs/0017-hub-mcp-orient-tool.md)); over HTTP it refuses any request without a token from that provider, and its refusal names its OAuth metadata so a client can find that provider and sign in ([spec 0018](specs/0018-mcp-oauth-discovery-and-smoke-client.md)). loop-engine's validator reads only the graph files it is given and answers valid, or invalid with coded problems; it reaches no network, model or database ([spec 0016](specs/0016-loop-engine-graph-schema-and-validator.md)). Its runner validates a graph first and runs nothing when it is invalid; then it walks the graph, computes risk facts from the diff itself, runs each panel's judges in parallel through OmniRoute, runs script checks in a checkout, and writes every settled step to an append-only checkpoint store, so a stopped run resumes without repeating a step and ends with a sha256 receipt ([spec 0019](specs/0019-loop-engine-runtime-and-checkpoints.md)). The store is a SQLite file or PostgreSQL's schema `loop`, where an advisory lock lets one controller at a time hold a run; a CLI builder can do a worker's step in its own git worktree, and its diff is what the judges review and what it commits ([spec 0020](specs/0020-loop-engine-pg-checkpoints-and-cli-builder.md)). `loop-engine migrate` applies that schema, safe to run again; `emit-facts` prints a finished run's receipt as append-only SQL for the fact graph, which the graph's loader applies; `serve` lists and reads runs and takes a steer note or a person's answer over HTTP, on loopback unless a bearer token is set; and hub-mcp's `loop_runs` and `loop_run_detail` read schema `loop` with their own SQL, answering `available: false` where it does not exist yet ([spec 0021](specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md)). `run --branch --builder-cmd` binds the CLI builder from the command line and keeps its worktree under `--worktree-root`, so a run paused or killed in one process resumes in another without repeating a settled step; `serve --graphs-dir` also validates and starts dry runs of the graphs in that one folder (`POST /runs`, `POST /runs/<id>/resume`) on a bounded number of threads ([spec 0023](specs/0023-loop-engine-cli-builder-wiring-and-run-dispatch.md)). hub-mcp's `loop_start`, `loop_steer`, `loop_approve` and `loop_resume` call those routes over HTTP, never importing loop-engine; they are off unless `HUB_MCP_LOOP_API_URL` is set, and over HTTP with sign-in only a caller in `HUB_MCP_ADMIN_GROUPS` may use them ([spec 0024](specs/0024-hub-mcp-loop-control-tools.md)). The web app's `POST /api/v1/runs` and `/api/v1/runs/<id>/steer`, `/approve` and `/resume` call the same routes, and `/runs` shows their forms, only when `LOOP_ENGINE_API_URL` is set and the signed-in person is in `LOOP_ENGINE_ADMIN_GROUPS`, and only for requests from the app's own pages; otherwise the routes answer `503`, `403` or `401` with no call and the pages stay read-only ([spec 0025](specs/0025-web-loop-control-actions.md)). `serve`'s `GET /graphs` lists the six graphs (or whatever `--graphs-dir` holds) by file name, id, description and size, never a path; hub-mcp's read-only `loop_graphs` and the web app's `GET /api/v1/runs/graphs` pass it on to any signed-in caller once loop control is on, and the start form on `/runs` offers it as a picker ([spec 0026](specs/0026-loop-graph-catalog-and-discovery.md)). `GET /graphs/<name>` answers one graph's nodes, panels and edges, with no connection or path; the web app's `GET /api/v1/runs/graphs/{name}` passes it on under the graph list's rules, and `/runs` and each run's page draw it, the latter with the run's verdicts on it ([spec 0029](specs/0029-command-center-runs-cockpit-and-profile.md)). `/harness` lists the same graphs, each valid one's entry from its drawing, beside the API's operations from a checked copy of the OpenAPI file and the agents, areas and rooms, and `/facts` and each agent's page draw the fact graph and the sheet in more than one view, all through the same data client ([spec 0030](specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md)). The layout reads who is signed in from the session cookie on the server, and the runs paused on a question through the data client, for the top bar's account menu and bell; `/profile`'s choices stay in the browser. Before `POST /runs` takes a slot, `serve` refuses a run whose `changed_files` overlap an open run's (`409`, unless a `force_reason` is recorded), counts an `UNKNOWN` run, one whose end was not seen, as holding a slot, and with `--pressure-gate` refuses (`503`) while Linux's `/proc` shows load, low memory or swapping, or cannot be read ([spec 0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md)). A model executor wrapped in loop-engine's `GatedProvider` runs only when a deny-all policy names its model and the principal's calls in the last minute, and tokens and reported cost since midnight UTC, are within limits; it reads them from an append-only usage ledger (`loop.usage_ledger`, or SQLite) and refuses when it cannot. A delegate's policy is never wider than its parent's, and a usage row that cannot be written is counted in `usage_write_gaps` ([spec 0032](specs/0032-ai-policy-budget-and-delegation-gate.md)). loop-engine's `safe_fetch` resolves a URL's host once, refuses unless every address is public, connects to the address it checked and follows no redirect; `chunk_document` cuts a text into overlapping windows named by its sha256, the key facts-db's evidence holds; and a retrieval store (`loop.rag_*`, or SQLite) ranks chunks by `0.6` vector and `0.4` text, says `vector_search_ok=False` and why whenever the vector half did not run, and logs every search append-only ([spec 0033](specs/0033-hybrid-retrieval-chunker-and-ssrf-pinned-fetcher.md)). `serve` also keeps the workbench's agents, model providers and models (`loop.workbench_*`, or the `--db` file), changed in place, and sums today's usage from the ledger; a provider holds a reference to its key (`secret_ref`) and a masked hint, never the key, and its reachability probe goes through `safe_fetch`, or straight to a local Ollama only. The web app's `/api/v1/workbench/*` passes reads to any signed-in person and changes to an admin from its own pages, under loop control's setting, token and rules, keeping each answer to the contract's fields ([spec 0035](specs/0035-workbench-agents-providers-models-api.md)). loop-engine also keeps runtime facts, append-only in `loop.runtime_facts`, which facts-db's notebook refresh never touches: each is checked against a versioned ontology, and a run `serve` takes to `DELIVERED` appends its receipt's facts. The web app's facts reader and hub-mcp's `facts_*` tools merge them with the notebook's facts, each labelled by its source, and walk the merged graph for neighbours, paths, the blast radius and contradictions ([spec 0041](specs/0041-knowledge-graph-engine-ontology-and-runtime-facts.md)). A run `serve` starts holds a lease it heartbeats, and one whose lease ran out with no controller holding it is reclaimed before the next start; a model with no key, an `acpx_harness` subscription, is reached through a pull queue on loop-engine's database (`loop.harness_jobs`) that a standard-library worker on an agent box drains through `acpx`, opening every connection itself, and every prompt carries the agent's verified skills, the most relevant runtime facts and the ontology's summary ([spec 0044](specs/0044-acpx-meta-harness-leases-and-context-injection.md)). No service reads another's files; one script, `scripts/e2e_loop_mcp_facts.py`, runs hub-mcp's tools against a real `serve`, its schema `loop` and the fact graph's tables on one PostgreSQL 16 database, through a dry run, a paused run that is steered, approved and resumed, and its facts loaded by `emit-facts` and read back by `graph_query` ([spec 0027](specs/0027-cross-service-loop-mcp-facts-e2e-proof.md)).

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
| Client and API | `services/web/src/lib/hub.ts`, `src/app/api/v1/`, `openapi/hub-api.yaml` | the readers | any backend that passes `npm run contract` ([D-0003](decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md)) |
| Catalog and agent sheets | `src/lib/catalog.ts`, `src/lib/agents.ts` | `catalog/`, shipped with the app | an API client ([D-0001](decisions/0001-start-from-a-new-repository-with-a-catalog-seam.md), [D-0002](decisions/0002-show-agent-sheets-from-files-and-reject-secrets.md)) |
| Notebook and work views | `src/lib/notebook.ts`, `src/lib/work.ts` | the notebook checkout in `HUB_NOTEBOOK_DIR` | any reader of the same API paths ([D-0007](decisions/0007-read-the-notebook-from-files-in-the-app.md)) |
| Systems view | `src/lib/systems.ts` | the Proxmox snapshot in `HUB_FEED_DIR` | another snapshot file |
| Facts view | `src/lib/facts.ts` (SQLite), `src/lib/facts-pg.ts` (PostgreSQL 16) | `HUB_FACTS_DB` or `HUB_FACTS_DSN`, never both, read-only | another store behind the same two readers ([spec 0015](specs/0015-facts-postgres-reader.md)) |
| Runs view | `src/lib/runs.ts`, `src/lib/runs-pg.ts` (through `facts-pg.ts`'s connection) | schema `loop` in the database `HUB_FACTS_DSN` names, read-only | any reader behind `HubApi.runs`, such as a client of loop-engine's `serve` ([spec 0022](specs/0022-loop-runs-view.md)) |
| Sign-in | `src/proxy.ts`, `src/lib/auth/`, `src/app/auth/` | the provider's settings, from mounted files | an auth library behind the same guard ([D-0005](decisions/0005-sign-in-without-an-auth-library.md)) |
| Loop control | `src/lib/loop-control.ts`, the `POST` routes and `graphs/` under `src/app/api/v1/runs/`, `src/components/RunControls.tsx`; the workbench and its chat (`src/lib/workbench-control.ts`, `src/lib/workbench-chat.ts`) and the task board (`src/lib/work-board.ts`, spec 0039) | opt-in: loop-engine's API at `LOOP_ENGINE_API_URL`, its token from `LOOP_ENGINE_API_TOKEN_FILE`; the session's groups | any client of `serve`'s routes, such as hub-mcp's tools ([spec 0025](specs/0025-web-loop-control-actions.md)) |
| Pickup loop | `src/lib/loop.ts`, `src/lib/loop-run.ts` | the notebook's task notes | another runner of the same pure decisions ([D-0008](decisions/0008-run-the-pickup-loop-in-the-app.md)) |
| hub-mcp | `services/mcp/src/hub_mcp/` | the notebook, the fact graph (`HUB_MCP_GRAPH_DB` or `HUB_MCP_GRAPH_DSN`), loop-engine's schema `loop` in the same database or its SQLite file (`HUB_MCP_LOOP_DB`), c1, GitHub; opt-in, loop-engine's API at `HUB_MCP_LOOP_API_URL` | another MCP server with the same tools ([D-0009](decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md)) |
| loop-engine | `services/loop-engine/src/loop_engine/`, `graphs/`, `schemas/graph.schema.json`, `sql/loop_schema.sql` | `validate`: only the graph files named on its command line; `run`: the graph, its checkpoint file or the PostgreSQL DSN in `LOOP_ENGINE_PG_DSN`, a git checkout and, outside dry runs, OmniRoute from `LOOP_ENGINE_OMNIROUTE_*`; `migrate`, `emit-facts` and `serve`: the checkpoint store, and `serve` a token from the variable `--bearer-token-env` names, the graph files in `--graphs-dir` and, with `--pressure-gate`, Linux's `/proc`; a `GatedProvider`: its usage ledger, a SQLite file or `loop.usage_ledger`; a retrieval store: a SQLite file or the `loop.rag_*` tables; `serve`'s workbench: the `--db` file or the `loop.workbench_*` tables and `loop.usage_ledger`, and a provider probe's one model-list address; `serve`'s chat (spec 0038): the same tables and ledger, a provider's key from an allowlisted environment variable or a file under `LOOP_ENGINE_PROVIDER_SECRETS_DIR`, and one call to that provider's chat address (the pinned public address, or a loopback or cluster gateway); `safe_fetch`: the one public address it checked for a URL's host; a builder run: the `--repo` checkout and its worktrees under `--worktree-root` | any runner that reads the published JSON Schema; the graphs are plain JSON and the checkpoints plain SQLite or PostgreSQL ([spec 0016](specs/0016-loop-engine-graph-schema-and-validator.md), [spec 0019](specs/0019-loop-engine-runtime-and-checkpoints.md), [spec 0020](specs/0020-loop-engine-pg-checkpoints-and-cli-builder.md), [spec 0021](specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md), [spec 0023](specs/0023-loop-engine-cli-builder-wiring-and-run-dispatch.md), [spec 0026](specs/0026-loop-graph-catalog-and-discovery.md), [spec 0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md), [spec 0032](specs/0032-ai-policy-budget-and-delegation-gate.md), [spec 0033](specs/0033-hybrid-retrieval-chunker-and-ssrf-pinned-fetcher.md), [spec 0035](specs/0035-workbench-agents-providers-models-api.md), [spec 0038](specs/0038-secret-resolver-policy-gated-workbench-chat.md)) |
| Agent box | `services/agent-box/`: `Dockerfile`, `Dockerfile.watch` and their entrypoints | nothing at build time but its pinned base, Debian's archive and ttyd's checked release; at run time its `/workspace`, `/tmp`, its box token's read-only file (when loop-engine mounts one) and loop-engine's box routes | any image with the same tools, user and entrypoint contract; its watch sidecar by any read-only terminal server on the pod's loopback ([spec 0058](specs/0058-usable-agent-boxes-image-token-tty-and-watch.md)) |

## How the platform runs them on c1

This covers the web app and hub-mcp. loop-engine is not deployed: it runs only in CI and on a checkout, its API serves nothing on c1, and its PostgreSQL schema has not been applied to any server but CI's throwaway one, so hub-mcp's loop tools answer `available: false` there, and its loop control tools and the web app's are off (`HUB_MCP_LOOP_API_URL` and `LOOP_ENGINE_API_URL` unset).

```mermaid
flowchart LR
  subgraph app_repo["central-hub-app, here"]
    sweb["services/web"]
    smcp["services/mcp"]
  end
  subgraph platform["jonhill90/central-hub"]
    values["Chart values<br/>source.commit, a full sha<br/>source.path"]
  end
  subgraph c1["Cluster c1"]
    argo["Argo CD, reads central-hub main"]
    podweb["central-hub-app pod<br/>init: git fetch, npm ci, npm run build"]
    podmcp["hub-mcp pod<br/>init: git fetch, pip --require-hashes"]
    db[("facts-db<br/>PostgreSQL 16")]
    gw["Gateway<br/>names hub and mcp"]
  end

  values --> argo
  argo --> podweb
  argo --> podmcp
  sweb -.->|"pinned sha"| podweb
  smcp -.->|"pinned sha"| podmcp
  podweb -->|"read-only role"| db
  podmcp -->|"read-only role"| db
  gw --> podweb
  gw --> podmcp
```

*In words:* nothing is pushed from here and no image is published ([D-0004](decisions/0004-where-the-app-image-is-stored.md)). The platform repository pins one commit of this repository per service by its full sha, by reviewed pull request. On c1, Argo CD applies the platform's charts. Each pod's init container fetches its service's folder at that commit: the web app's runs `npm ci` and `npm run build`, and hub-mcp's installs `requirements.txt` with `pip --require-hashes`. The Gateway serves them on their own names. The fact graph's PostgreSQL 16 database, `facts-db`, is the platform's, reached by both pods with a read-only role. Which of these are switched on (hub-mcp, `facts-db`, sign-in, the loop) is set in the platform's chart values, and how to run each is in the platform's runbooks, for example `docs/runbooks/run-the-central-hub-app-on-c1.md` there.

## What checks what

- CI runs seven jobs on every pull request ([`ci.yml`](../.github/workflows/ci.yml)): `app` and `image` for `services/web`, `agent-box` for `services/agent-box` (both images built, never pushed, and smoke-tested: tools, UID 1000, read-only root, SIGTERM, a loopback-only sidecar; [spec 0058](specs/0058-usable-agent-boxes-image-token-tty-and-watch.md)), `hub-mcp` for `services/mcp`, `loop-engine` for `services/loop-engine` (which also validates the starter graphs in a network namespace with only loopback), `e2e`, which runs hub-mcp, `loop-engine serve` and the fact graph together on PostgreSQL 16 with no mock between them ([spec 0027](specs/0027-cross-service-loop-mcp-facts-e2e-proof.md)), and `docs` for the whole repository (which also checks that hub-mcp's test copy of `sql/loop_schema.sql` is loop-engine's file, and that hub-mcp's and the web app's copies of `schemas/ontology.json` are loop-engine's, runs [`scripts/check_docs.py`](../scripts/check_docs.py) on `docs/`, as [the docs README](README.md#the-doc-standards-check) says, and checks that the drawings are what [`reference/images/build.py`](reference/images/README.md) draws). The steps to run the same checks locally are in [the runbooks](runbooks/README.md).
- The platform's own CI checks that hub-mcp's ClusterRole on c1 equals its own allowlist of kinds, kept by hand in step with `INCLUSTER_RESOURCES` in `services/mcp/src/hub_mcp/c1.py` here. That check does not read this repository, so a new kind is added in both ([hub-mcp's README](../services/mcp/README.md), "Change it").
