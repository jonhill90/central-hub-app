---
id: SPEC-0027
kind: spec
title: A cross-service proof of hub-mcp, loop-engine serve, PostgreSQL 16 and the fact graph, with no mocks
status: done
created: 2026-12-03
updated: 2026-12-06
accepted-evidence: "PR #31, commit bec33ce"
done-evidence: "PR #31, commit bec33ce"
supersedes: []
superseded-by:
---

# Spec 0027: the cross-service loop, MCP and facts proof

## Context

Each service tests its side of the loop contract alone. hub-mcp's loop control tools are tested against a loopback stand-in for `loop-engine serve` ([spec 0024](0024-hub-mcp-loop-control-tools.md)), its loop reads against a copy of loop-engine's schema file ([spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md)), and loop-engine's `emit-facts` against a copy of `facts-db`'s tables. Nothing ran the real processes together, so a change to a route, a body, a column, a status or a grant on one side could pass every job and still break the other. This slice adds one script that runs them together on a real PostgreSQL 16 server, and a CI job that runs it on every pull request. It changes no service's code and deploys nothing.

### What and why

The owner's brief for this slice, on 2026-12-03, asked for a zero-mock end-to-end proof: real `loop-engine` processes and real hub-mcp tools over real HTTP and a real PostgreSQL 16 database, through the whole run lifecycle (list graphs, a dry run to `DELIVERED`, a high-risk run paused for a person, then steered, approved and resumed), the facts round trip from `emit-facts` into the fact graph and back out through `graph_query`, and the bearer token and admin checks; with a CI job so contract drift between the services fails a pull request.

## Approach

### 1. Where it lives

`scripts/e2e_loop_mcp_facts.py`, since it covers more than one service ([the repository's layout](../../README.md)). It is not named `test_*.py`, so the `docs` job's unittest discovery of `scripts/` does not pick it up. Every service still builds and tests from its own folder ([AGENTS.md](../../AGENTS.md) rule 9): the script runs under hub-mcp's interpreter and imports only `hub_mcp` and psycopg; loop-engine runs only as processes (`migrate`, `serve`, `emit-facts`) under its own interpreter, given by `--loop-engine-python`, from `services/loop-engine/`. No service imports another.

### 2. The server and the database

The server is the superuser key=value DSN in `E2E_PG_DSN` (CI's `postgres:16.10-bookworm` service), or, without it, a cluster the script makes with PostgreSQL 16's `initdb` and `pg_ctl` under `/tmp`, on a Unix socket only, and removes afterwards. It refuses a server that is not 16. In a new database it:

- creates the roles `e2e_loop_engine` (loop-engine's own: `CREATE` on the database, for schema `loop`), `facts_loader` (`SELECT` and `INSERT` on the three tables) and `facts_reader` (`SELECT` on the three tables, and after `migrate` `USAGE` on schema `loop` and `SELECT` on `loop.runs`, `loop.steps` and `loop.events`, never `loop.steer_inbox`; every session read-only), as hub-mcp's README describes the reader;
- applies `facts-db`'s three tables from `services/loop-engine/tests/facts_db_tables.sql`, the copy of the platform's `init.sql`;
- signs every role in with a random password from a libpq password file, so no DSN a service is given holds one, as both services require. Only `E2E_PG_DSN`, the superuser's, may hold a password: CI's is the fixed test value of that job's loopback server, as `TEST_PG_DSN` is in the other jobs.

Each process gets only the variables it needs. The script drops the database and the roles at the end, pass or fail.

### 3. The processes

`loop-engine serve --pg-dsn-env --host 127.0.0.1 --port 0 --bearer-token-env LOOP_ENGINE_API_TOKEN --graphs-dir graphs` with a random 32-byte token, its URL read from its first line. hub-mcp's tools are called in process through `hub_mcp.server`'s tool functions, with `HUB_MCP_LOOP_API_URL`, the token in a `0600` file named by `HUB_MCP_LOOP_API_TOKEN_FILE`, and `HUB_MCP_GRAPH_DSN` as `facts_reader`; the caller is set as hub-mcp's `BearerAuthMiddleware` sets it for a signed-in request. Then hub-mcp itself is started as `--transport streamable-http --allow-insecure-local` on a free loopback port, and the same tools are called over a real MCP session with hub-mcp's own smoke client. Both processes are stopped in `finally`.

Every run is started and driven over HTTP. The paused run is started by `loop_start(graph="high-risk-security-audit-loop.json", dry_run=True, changed_files=["hosts/x.yaml"])`, which sends `POST /runs` with those changed files ([spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md), [spec 0024](0024-hub-mcp-loop-control-tools.md)), so the audit's risk diamond answers yes and the run stops at `signoff`; everything after that goes through hub-mcp and `serve` too.

## Components (STD-0006)

None added. `pyproject.toml`, `uv.lock`, `requirements.txt`, `package.json` and `package-lock.json` are unchanged in all three services. The CI job installs each Python service's own locked packages by hash, in two virtual environments, and uses the runner's `psql`.

## Out of scope

- The web app: its runs reader and control routes are Node, tested by spec 0022's fixture check and spec 0025's route tests; adding Node to this job is a later slice.
- Live runs, OIDC sign-in with a real provider, and TLS to PostgreSQL.
- Any change to a service's schema, graphs or CLI. The one code change since, `changed_files` on `POST /runs` and `loop_start`, is spec 0023's and 0024's.

## Acceptance criteria

### Automated

Each line is one `ok N <name>` line of `scripts/e2e_loop_mcp_facts.py`, which exits 0 only when all eight pass; CI's job `e2e` runs it on every pull request with `E2E_PG_DSN` set.

1. **schema**: `facts-db`'s three tables with `facts_loader`'s and `facts_reader`'s grants, and `loop-engine migrate` run twice with the same answer; a third run after a run exists keeps it (checked in step 4).
2. **auth**: `serve` answers `GET /healthz` `200` without a token, `GET /graphs` `401` without a token and with a wrong one, and `200` with it; hub-mcp with a wrong token file answers `loop_api_unauthorized`; a `lab-viewers` caller may call `loop_graphs`, while its `loop_start` answers `forbidden_admin_required` and makes no run.
3. **loop_graphs**: hub-mcp's `loop_graphs` returns the six files of `services/loop-engine/graphs/` from live `GET /graphs`, each valid, and `GET /graphs/supervised-lane-loop.json` answers that file's nodes and edges ([spec 0028](0028-supervisor-graph-pressure-gate-and-topology-api.md)).
4. **dry run**: `loop_start(graph="pr-review-loop.json", dry_run=True)` answers `202`; `loop_run_detail`, read from PostgreSQL as `facts_reader`, reaches `DELIVERED` with a receipt that matches its sha256; `loop_runs(status="DELIVERED")` lists it.
5. **pause and resume**: `loop_start` refuses `changed_files` of `["../secret"]`, `["/etc/passwd"]` and 201 entries with a tool error before any call, and `serve` answers the same bodies `422` itself, with no run made; `loop_start(graph="high-risk-security-audit-loop.json", dry_run=True, changed_files=["hosts/x.yaml"])` answers `202`, and the run is `PAUSED_ASK` at `signoff` with an `ask` event and no `answer`; `loop_resume` before an answer is refused `conflict`; `loop_steer(run_id, "proceed with audit")`, `loop_approve(run_id, "YES")` and `loop_resume(run_id)` succeed; the run reaches `DELIVERED` with an `answer` event; `facts_reader` cannot read `loop.steer_inbox`.
6. **facts**: `loop-engine emit-facts` for both runs, each loaded twice through `psql -v ON_ERROR_STOP=1` as `facts_loader`, gives exactly as many `measured_live` facts as the emitted SQL inserts, 12 (six predicates per run), on 2 entities, so the second load added nothing; `graph_query(subject="loop_run:<id>", min_trust="measured_live")` returns the run's `status` `DELIVERED`, `final_node` and `steps_count`, each with evidence whose `content_sha256` is the run's `receipt_sha256`; `valid_at` at the fact's `valid_from` finds it and `recorded_at` a day earlier does not; `graph_stats` counts them.
7. **mcp over http**: over hub-mcp's own streamable HTTP, `initialize`, `tools/list` (exactly hub-mcp's 14 tools, none twice), `loop_graphs` (six), `loop_run_detail` (`DELIVERED`) and `graph_stats` (the same count).
8. **teardown**: `serve` and hub-mcp's HTTP server are stopped and their ports closed; the database and roles are dropped, and a cluster the script made is stopped and removed.
9. Every doc passes `python3 scripts/check_docs.py` and `scripts/check-links.py` in CI's `docs` job.

### Manual (what the owner checks)

- [ ] Run the proof on a checkout as [the loop-engine runbook](../runbooks/run-and-test-loop-engine.md)'s step 5 says, and see `e2e: 8 checks passed`.

## Not tested

- `[not tested]` The web app against the same server (out of scope above).
- `[not tested]` A deployed `facts-db` and its real roles: the grants here follow hub-mcp's README and spec 0015, on a throwaway server.
- `[not tested]` OIDC: the caller's groups are set as the middleware sets them, and the HTTP session runs without sign-in on loopback.

## Exit path

Removing this slice: delete `scripts/e2e_loop_mcp_facts.py`, CI's `e2e` job, step 5 of the loop-engine runbook and its rows in the README and `docs/architecture.md`. No service depends on it. Replacing it: any harness that runs the same processes against the same kind of server, for example a container compose file, checking the same eight lines.

## Points to (read when)

- [Spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md), [spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md), [spec 0024](0024-hub-mcp-loop-control-tools.md) and [spec 0026](0026-loop-graph-catalog-and-discovery.md): read for the routes, tools, tables and graphs this proves together.
- [hub-mcp's README](../../services/mcp/README.md): read for the reader role's grants.
- [The loop-engine runbook](../runbooks/run-and-test-loop-engine.md): read to run the proof.

## Decision log

- 2026-12-03: the brief's `pr-build-review-loop.json` does not exist; the dry run uses `pr-review-loop.json`, the starter PR graph.
- 2026-12-03: the paused run was first made by `loop-engine run --changed-file`, because `serve`'s dry runs carried no changed files and so never reached the audit graph's sign-off; changing `serve` to take changed files was a feature, not a proof.
- 2026-12-03: that feature landed as `changed_files` on `POST /runs` and `loop_start` (specs 0023 and 0024), so the paused run is now started by `loop_start` too and the proof starts no run from the command line.
- 2026-12-03: hub-mcp's tools are called in process for the lifecycle, where the caller's groups can be set, and again over its real streamable HTTP for the reads, so both the tool code and the MCP transport are covered without an identity provider.
- 2026-12-03: the script lives in `scripts/` with a name outside `test_*.py`, so it is never collected by a service's or the `docs` job's test run, and needs both interpreters only in its own CI job.
- 2026-12-04: spec 0028 added a sixth graph and `GET /graphs/<name>`; checks 3 and 7 count six graphs, and check 3 reads one graph's topology.
