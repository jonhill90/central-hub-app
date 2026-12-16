# central-hub-app

The Central Hub's own services: the web app, the agents' workbench (agents, chat, the task board, loops, facts and the Connect workspace), the MCP server agents use to read the notebook, c1, GitHub and the fact graph, and `loop-engine`, the agents' declarative work loops and the runner that executes them.

**Status.** The platform repository, `jonhill90/central-hub`, holds the deploy files and runs all three services on its cluster c1; nothing is published from here. The web app reads, apart from its pickup loop (spec 0013, off unless `HUB_LOOP=on`) and its admin-only loop control. hub-mcp reads by default; with loop control on (as on c1) it offers 14 admin-gated write tools (13 through loop-engine, one through its MCP gateway), 39 tools in all (25 read-only, including the ASK-25 grounded capability registry tools), and never writes a database directly (platform D-0073). loop-engine validates and runs the 19 bundled loop graphs with checkpoints, from a checkout, CI or its API on c1.

As of 2026-12-09, c1 runs the 19 bundled loop graphs on its live pin ([values file](https://github.com/jonhill90/central-hub/blob/main/hosts/kubernetes/home/c1/apps/loop-engine/values.yaml), [runbook](https://github.com/jonhill90/central-hub/blob/main/docs/runbooks/run-loop-engine-on-c1.md); the full table is in [`docs/architecture.md`](docs/architecture.md#how-the-platform-runs-them-on-c1)):

| Switch | On c1 |
|---|---|
| `maxConcurrentRuns` | 8 |
| `liveWorkbench`, `scheduler` (tick 30 s), `liveBoxes` (namespace `hub-agents`, `boxTokens`, `tty: k8s`), `starterSeed`, `ragSync` | on |
| `secretVault.backend` | `k8s-secret`: one Kubernetes Secret |
| `workerToken`, `workerRoute`, `paperclip`, `vpsEgressEnabled` (platform root) | on |
| `providerSecrets` | off |

| Service | What it is | Stack |
|---|---|---|
| [`services/web`](services/web) | The web app: pages and the read-only `/api/v1` | Next.js, Node 22 |
| [`services/mcp`](services/mcp/README.md) | `hub-mcp`, the MCP server agents use: reads by default, 14 admin-gated write tools (13 through loop-engine, one through its MCP gateway) | Python 3.11+, uv |
| [`services/loop-engine`](services/loop-engine/README.md) | `loop-engine`: declarative loop graphs, their static validator and their checkpointed runner (specs 0016, 0019) | Python 3.11+ standard library, uv |

![The three services: the web cockpit's pages, hub-mcp's 39 tools and loop-engine's API, 19 loop definitions and runner, with the platform's Keycloak, facts-db, OmniRoute and read sources below](docs/reference/images/central-hub-app-overview.svg)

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

The full steps, with the PostgreSQL 16 tests, the contract tests and the image, are in [the runbooks](docs/runbooks/README.md).

## Where new things go

| Kind of thing | Home |
|---|---|
| Web app code, catalog, contract, tests | `services/web/` (`src/`, `catalog/`, `contract/`, `tests/`) |
| hub-mcp code and tests | `services/mcp/` (`src/hub_mcp/`, `tests/`) |
| loop-engine code, graphs and tests | `services/loop-engine/` (`src/loop_engine/`, `graphs/`, `schemas/`, `sql/`, `tests/`) |
| A new runnable service | `services/<name>/`, with its own manifest, tests and CI job |
| Why something is the way it is | the platform's register, `jonhill90/central-hub` `docs/decisions/` (`docs/decisions/README.md` says which records cover this repository) |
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
