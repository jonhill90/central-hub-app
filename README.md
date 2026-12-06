# central-hub-app

The Central Hub's own services: the web app, the agents' workbench (agents, chat, the task board, loops, facts and the Connect workspace), the MCP server agents use to read the notebook, c1, GitHub and the fact graph, and `loop-engine`, the agents' declarative work loops and the runner that executes them.

**Status: first slice.** The web app and hub-mcp only read, with one exception: the web app's pickup loop (spec 0013, off unless `HUB_LOOP=on`) wakes agent workers and keeps one state file. loop-engine validates graph files and runs them with checkpoints from a checkout or CI; it is not deployed. Nothing is published from here yet; their deploy files live in the platform repository, `jonhill90/central-hub`.

| Service | What it is | Stack |
|---|---|---|
| [`services/web`](services/web) | The web app: pages and the read-only `/api/v1` | Next.js, Node 22 |
| [`services/mcp`](services/mcp/README.md) | `hub-mcp`, a read-only MCP server for agents | Python 3.11+, uv |
| [`services/loop-engine`](services/loop-engine/README.md) | `loop-engine`: declarative loop graphs, their static validator and their checkpointed runner (specs 0016, 0019) | Python 3.11+ standard library, uv |

![The three services: the web cockpit's pages, hub-mcp's 29 tools and loop-engine's API, 16 loop definitions and runner, with the platform's Keycloak, facts-db, OmniRoute and read sources below](docs/reference/images/central-hub-app-overview.svg)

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
| Why something is the way it is | `docs/decisions/` |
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
