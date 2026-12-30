# central-hub-app

The Central Hub's own services: the web app (operator cockpit, workbench, human-only Vault UI, `/signals?view=graph` Execution Graph DAG UI, ASK-25 capability registry, live VPS Paperclip `VpsFleetStrip`, and Studio), the MCP server `hub-mcp` (`39` default tools: `25` read-only + `14` admin-gated; `46` on c1 with Spec 0082 synergy enabled; plus `55` opt-in env-gated tool registrations — `94` total in `services/mcp/src/hub_mcp/`), `loop-engine` (`19` bundled declarative work loops and their checkpointed runner), and `services/agent-box` (digest-pinned agent-box image and loopback-only watch sidecar).

**Status.** The platform repository, `jonhill90/central-hub`, holds the deploy files and runs the three pods (`central-hub-app`, `hub-mcp`, `loop-engine`) on its cluster c1; nothing is published from here. The web app reads, apart from its pickup loop (spec 0013, off unless `HUB_LOOP=on`) and its opt-in, admin-only loop control, workbench (including persisted `/signals?view=graph` `depends_on` and `done_gate` DAG editing), Studio persistence, and human-only Vault UI (`spec 0084`, [`D-0012`](docs/decisions/0012-allow-audited-human-only-vault-reveal-and-credentials-namespace.md)). `hub-mcp` reads by default; with loop control on it offers `39` default tools (`25` read-only, including the ASK-25 grounded capability registry tools `hub_capability_list` and `hub_capability_query`, plus `14` admin-gated write tools: `13` through `loop-engine` and `gateway_invoke` through its MCP gateway, [`D-0010`](docs/decisions/0010-forward-external-mcp-tools-through-hub-mcp-gateway.md)), and on c1 `HUB_MCP_SYNERGY_ENABLED=1` adds the `7` Spec 0082 synergy tools ([`D-0011`](docs/decisions/0011-coordinate-multi-agent-writes-with-workspace-leases-and-handoffs.md), `46` tools total). Additional opt-in pure-stdlib read-only extensions preserve the `39`-tool default contract: `HUB_MCP_CODE_GRAPH_DIR` registers `code_graph_query` and `code_graph_neighbors`, and `HUB_MCP_MEMORY_ENABLED=1` with `HUB_MCP_MEMORY_UPSTREAM_URL` registers `memory_search` and `memory_stats` (built and merged on `main`; not yet deployed live on c1 per platform D-0074). `hub-mcp` never writes a database directly (platform D-0073), enforces verified server-side OIDC actor attribution (`X-Central-Hub-Actor`, fail-closed `forbidden_verified_actor_required` on admin writes; paired with `loop-engine serve --mcp-token-env`, platform D-0073 rule 5), has zero access to the secret vault or human-only reveal, and authenticates clients over Keycloak realm `lab` OAuth PKCE with static `client_id="hub-mcp"` (anonymous dynamic client registration disabled): on the VPS Hermes fleet, `default` uses all `46` tools while read-only specialists (`architect`, `researcher`, `curator`, `ops`) are allowlisted to `27` read-only tools with zero write tools. `loop-engine` validates and runs the 19 bundled loop graphs (`12` delivery, `7` operational) with checkpoints, from a checkout, CI or its API on c1.

As of 2026-12-23, c1 runs commit `dbbc3303` (`central-hub#1333`, including `/signals?view=graph` with persisted `depends_on` and `done_gate`, verified OIDC actor attribution and `--mcp-token-env`, and opt-in `code_graph_*`, while `memory_*` bridge `#140` is merged on `main` and not yet pinned on c1 per platform D-0074) with the 19 bundled loop graphs ([values file](https://github.com/jonhill90/central-hub/blob/main/hosts/kubernetes/home/c1/apps/loop-engine/values.yaml), [runbook](https://github.com/jonhill90/central-hub/blob/main/docs/runbooks/run-loop-engine-on-c1.md); the full table is in [`docs/architecture.md`](docs/architecture.md#how-the-platform-runs-them-on-c1)):

| Switch | On c1 |
|---|---|
| `maxConcurrentRuns` | 8 |
| `liveWorkbench`, `scheduler` (tick 30 s), `liveBoxes` (namespace `hub-agents`, `boxTokens`, `tty: k8s`), `starterSeed`, `ragSync` | on |
| `secretVault.backend` | `k8s-secret`: one Kubernetes Secret (human-only reveal on `/connect/guardrails?view=vault`, Spec 0084; never exposed to `hub-mcp`) |
| `workerToken`, `workerRoute`, `paperclip`, `vpsEgressEnabled` (platform root), `localLlmEnabled` (platform root), `hub-mcp` `loopControl` (also sets `HUB_MCP_SYNERGY_ENABLED=1`) | on |
| `providerSecrets` | off |

Platform integrations verified as of `2026-12-23` (tracked in `jonhill90/central-hub`):

- **Portable Hermes (platform D-0075, D-0076, [platform spec 0025](https://github.com/jonhill90/central-hub/blob/main/docs/specs/0025-portable-hermes-k8s-move-cutover-and-restore.md)):** Hermes Agent stays authoritative on the VPS while `c1` runs a `hermes-agent` pilot, nightly SQLite backup CronJob, and scoped `hermes-c1-ops` write lane, and GKE Autopilot (`hermes-autopilot`, deployed via keyless GitHub WIF at `replicaCount: 0` with `billing-guard` `dry_run=true` and Cloud Audit Logs export) serves as the cloud portability target; live `c1` move/restore drills and a GKE Autopilot move drill completed on `2026-12-22` (DB integrity and `hermes sessions list` passed; optional tool-key `hermes doctor` advisories and formal cutover remain open under proposed `D-0075` / `spec 0025`).
- **Knowledge & memory (platform D-0077):** `c1` `facts-db` feeds `central-hub-app`, `hub-mcp`, and `loop-engine` and emits an outbound read-only snapshot (`c1-facts-db`) into the VPS 4-store `interoperable-context` graph (with OpenClaw parity), alongside deterministic AST-only `Graphify` code graphs (`central-hub`, `central-hub-app`, `agent-notebook`, mounted read-only under `/opt/hermes-ro/*`) and `Mem0` OSS + `Qdrant` snapshot portability (`hermes-qdrant-snapshot.py`).

| Service | What it is | Stack |
|---|---|---|
| [`services/web`](services/web) | The web app: operator cockpit, workbench, `/signals?view=graph` Execution Graph DAG UI, human-only Vault UI, `/systems?view=capabilities` (ASK-25), `VpsFleetStrip`, `38` `page.tsx` routes, and `/api/v1` (`106` OpenAPI operations across `78` paths) | Next.js, Node 22 |
| [`services/mcp`](services/mcp/README.md) | `hub-mcp`, the MCP server agents use: `39` default tools (`25` read-only incl. ASK-25 capability registry, `14` admin-gated: `13` through `loop-engine`, `1` `gateway_invoke` through its MCP gateway), verified OIDC `X-Central-Hub-Actor` attribution, plus opt-in `HUB_MCP_SYNERGY_ENABLED=1` (`46` tools on c1; `27` read-only allowlisted on Hermes specialists), `HUB_MCP_CODE_GRAPH_DIR` (`code_graph_*`), and `HUB_MCP_MEMORY_ENABLED=1` (`memory_*`, merged on `main`) | Python 3.11+, uv |
| [`services/loop-engine`](services/loop-engine/README.md) | `loop-engine`: `19` bundled declarative loop graphs, static validator, checkpointed runner, policy gate, scheduler, live boxes, signals DAG (`depends_on`, `done_gate`), route-narrowed `--mcp-token-env`, and workbench API | Python 3.11+ standard library, uv |
| [`services/agent-box`](services/agent-box) | Digest-pinned agent-box container image and loopback-only `ttyd` watch sidecar (spec 0058) | Debian slim, bash, Python 3 |

![The three services: the web cockpit's pages, hub-mcp's 39 tools and loop-engine's API, 19 loop definitions and runner, with the platform's Keycloak, facts-db, read sources and the VPS (OmniRoute, Paperclip and OpenClaw via vps-egress)](docs/reference/images/central-hub-app-overview.svg)

How the parts fit, with one run's path through loop-engine and the fact graph's model, is drawn in [`docs/architecture.md`](docs/architecture.md); the drawings come from [`docs/reference/images/build.py`](docs/reference/images/README.md).

## Run it

```
cd services/web
npm ci
npm run lint && npm test && npm run build
npm run dev        # http://localhost:3000
```

```
cd services/mcp
uv run pytest
uv run python -m hub_mcp.smoke --url https://mcp.<zone>   # check a running server, read-only
```

```
cd services/loop-engine
uv run pytest
uv run loop-engine validate --validate-only graphs/*.json
uv run loop-engine run --dry-run graphs/pr-review-loop.json   # walks the graph with stub executors, spends nothing
```

**Starter Hub (one command, Docker only):** `cp .env.starter.example .env.starter`, set `LOOP_ENGINE_TOKEN` and `HUB_MCP_TOKEN` (two different tokens), then `docker compose --env-file .env.starter -f compose.starter.yaml up -d --build` runs the web app, loop-engine and hub-mcp (SQLite memory) on `127.0.0.1`. See [Run the Starter Hub locally](docs/runbooks/run-starter-hub-locally.md).

The full steps, with the PostgreSQL 16 tests, the contract tests and the image, are in [the runbooks](docs/runbooks/README.md).

## Where new things go

| Kind of thing | Home |
|---|---|
| Web app code, catalog, contract, tests | `services/web/` (`src/`, `catalog/`, `contract/`, `tests/`) |
| hub-mcp code and tests | `services/mcp/` (`src/hub_mcp/`, `tests/`) |
| loop-engine code, graphs and tests | `services/loop-engine/` (`src/loop_engine/`, `graphs/`, `schemas/`, `sql/`, `tests/`) |
| Agent-box container image and watch sidecar | `services/agent-box/` (`Dockerfile`, `Dockerfile.watch`, entrypoints) |
| A new runnable service | `services/<name>/`, with its own manifest, tests and CI job |
| Why something is the way it is | app decisions in [`docs/decisions/`](docs/decisions/README.md) (MADR 4, logged in [`CORRECTIONS.md`](docs/decisions/CORRECTIONS.md)); platform and infrastructure decisions in `jonhill90/central-hub` `docs/decisions/` |
| A change to build, with its acceptance tests | `docs/specs/` |
| Rules every change follows (parts, theme), numbered `STD-NNNN` | `docs/standards/`, listed in its `README.md` |
| Settings, stores and APIs you look up | `docs/reference/` (drawings: `docs/reference/images/`, drawn by its `build.py`) |
| How to do one job, step by step | `docs/runbooks/` |
| How the parts fit today | `docs/architecture.md` |
| A script for the whole repository | `scripts/`; a script for one service lives in that service |
| CI | `.github/workflows/ci.yml`, one job per service plus `docs` and `e2e` (the services together) |

## Start here

- What the app is for: [`docs/PRD.md`](docs/PRD.md)
- How the parts fit today: [`docs/architecture.md`](docs/architecture.md)
- How the docs are sorted: [`docs/README.md`](docs/README.md)
- The web app's settings, stores, image and API: [`docs/reference/web-app.md`](docs/reference/web-app.md)
- hub-mcp's tools and settings: [`services/mcp/README.md`](services/mcp/README.md)
- Connect an agent front end (Claude Code, Codex, VS Code and others) to hub-mcp and prove it reads: [`docs/runbooks/connect-harnesses-to-hub-mcp.md`](docs/runbooks/connect-harnesses-to-hub-mcp.md)
- loop-engine's graph format and checks: [`services/loop-engine/README.md`](services/loop-engine/README.md)
- Why things are the way they are: [`docs/decisions/README.md`](docs/decisions/README.md)
- Changes built or in progress: [`docs/specs/`](docs/specs)
- How to do one job, step by step: [`docs/runbooks/README.md`](docs/runbooks/README.md)
- Words used here: [`docs/glossary.md`](docs/glossary.md)
- Rules for agents: [`AGENTS.md`](AGENTS.md)
