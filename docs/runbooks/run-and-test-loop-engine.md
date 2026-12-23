---
id: RB-run-and-test-loop-engine
kind: runbook
title: Run and test loop-engine
status: draft
created: 2026-12-02
updated: 2026-12-23
mode: manual
trigger: before opening a pull request that touches services/loop-engine, when CI's loop-engine or e2e job fails, or when a dependency needs a new version
runner: anyone with a checkout, the owner or an agent lane
outcome: loop-engine's lock is checked, its tests pass (also on a hash-checked install, and with its PostgreSQL 16 tests run, not skipped), the starter graphs validate and dry-run without any package, and the cross-service proof passes; or its lock is refreshed with every pin at least 14 days old
needs: uv 0.10.10 (CI's version), Python 3.11 or later, git, and PostgreSQL 16's psql with either its initdb and pg_ctl or a throwaway server's DSN
private-values: []
files: [services/loop-engine/pyproject.toml, services/loop-engine/src/loop_engine/graph_evolve.py, services/loop-engine/src/loop_engine/ontology_evolve.py, services/loop-engine/src/loop_engine/embeddings.py, services/loop-engine/src/loop_engine/composer.py, services/loop-engine/src/loop_engine/api.py, services/loop-engine/src/loop_engine/dispatch.py, services/loop-engine/src/loop_engine/cli_builder.py, services/loop-engine/src/loop_engine/facts_emit.py, services/loop-engine/src/loop_engine/workbench_chat.py, services/loop-engine/src/loop_engine/secret_resolver.py, services/loop-engine/src/loop_engine/secret_vault.py, services/loop-engine/src/loop_engine/ontology.py, services/loop-engine/src/loop_engine/work_store.py, services/loop-engine/src/loop_engine/signals.py, services/loop-engine/src/loop_engine/synergy.py, services/loop-engine/src/loop_engine/glossary.py, services/loop-engine/src/loop_engine/workbench_live.py, services/loop-engine/src/loop_engine/fault_localization.py, services/loop-engine/uv.lock, services/loop-engine/requirements.txt, services/loop-engine/tests/, services/loop-engine/graphs/, services/loop-engine/sql/loop_schema.sql, scripts/e2e_loop_mcp_facts.py, .github/workflows/ci.yml, docs/standards/0001-components.md]
last-tested: "2026-12-06, builder lane, step 2 (spec 0057: candidate graphs and their replay, ontology versions, the embedding producer, agent messages, the Loop Composer, the three new loops and the Wave 5 end-to-end test) on a macOS checkout, the tests through uv run from the lock with LOOP_ENGINE_REQUIRE_PG=1 and a throwaway PostgreSQL 16 cluster: 2137 tests, none skipped; the cross-service proof (step 5) not run this time; before that, 2026-12-06, builder lane, steps 2 and 5 (spec 0056, the graph-engineering runtime: parked runs, child-run assignment, the repo gate, repeated-trial pass@k, ingest_facts, worker tools, the effect ledger, the saga rollback and forks) on a macOS checkout, the tests through uv run --frozen from the lock with LOOP_ENGINE_REQUIRE_PG=1 and a throwaway PostgreSQL 16 cluster: 2090 tests, none skipped, and the cross-service proof 15 checks passed; before that, 2026-12-06, builder lane, steps 2 and 5 (spec 0050, box templates, the box runner's namespace and keep-alive, deliver_plan, child runs and eval_passk) on a macOS checkout, the tests through uv run --frozen from the lock with LOOP_ENGINE_REQUIRE_PG=1 and a throwaway PostgreSQL 16 cluster: 2029 tests, none skipped, and the cross-service proof 15 checks passed; before that, 2026-12-06, builder lane, steps 2 and 5 (spec 0048, the saga, ontology-evolve, graph-evolve and topology-route loops) on a macOS checkout, the tests through uv run from the lock with LOOP_ENGINE_REQUIRE_PG=1 and a throwaway PostgreSQL 16 cluster: 1878 tests, none skipped, and the cross-service proof 15 checks passed; before that, 2026-12-06, builder lane, steps 2 and 5 (spec 0047, the operational loops, the scheduler and the open-weight lane) on a macOS checkout, the tests through uv run from the lock with LOOP_ENGINE_REQUIRE_PG=1 and a throwaway PostgreSQL 16 cluster: 1840 tests, none skipped, and the cross-service proof 14 checks passed; before that, 2026-12-06, builder lane, steps 2 and 5 (spec 0046, live boxes and connector actions) on a macOS checkout, the tests through uv sync --frozen from the lock with LOOP_ENGINE_REQUIRE_PG=1 and a throwaway PostgreSQL 16 cluster: 1779 tests, none skipped, and the cross-service proof 13 checks passed; before that, 2026-12-06, builder lane, steps 2 and 5 (spec 0045, the secret vault and the ontology projection) on a macOS checkout, the tests through uv sync --frozen from the lock with LOOP_ENGINE_REQUIRE_PG=1 and a throwaway PostgreSQL 16 cluster: 1682 tests, none skipped; before that, 2026-12-05, builder lane, steps 2 and 5 (spec 0041, the knowledge graph) on a macOS checkout, the tests through uv run --frozen from the lock, with a throwaway en_US.UTF-8 PostgreSQL 16.16 server in TEST_PG_DSN and E2E_PG_DSN: 1454 tests, none skipped, and 12 checks passed; before that, 2026-12-05, builder lane, steps 2 and 5 (spec 0039, the task board) on a macOS checkout, the tests on a hash-checked install of the lock, with a throwaway PostgreSQL 16.16 server in TEST_PG_DSN and E2E_PG_DSN: 1346 tests, none skipped, and 11 checks passed; before that, 2026-12-05, builder lane, steps 2 and 5 (spec 0038) on a macOS checkout with a throwaway UTF-8 PostgreSQL 16.16 server in TEST_PG_DSN and E2E_PG_DSN: 1275 tests, none skipped, and 10 checks passed; before that, 2026-12-04, builder lane, steps 2 and 5 (spec 0035) on a macOS checkout, the tests on a hash-checked install of the lock, with a throwaway en_US.UTF-8 PostgreSQL 16.16 server in TEST_PG_DSN and E2E_PG_DSN: 1136 tests, none skipped, and 9 checks passed; before that, steps 2 and 5 (spec 0032) on a macOS checkout with a throwaway UTF-8 PostgreSQL 16.16 server in TEST_PG_DSN and E2E_PG_DSN: 802 tests, none skipped, and 9 checks passed; before that, steps 1, 2 and 5 (spec 0031) on a macOS checkout with uv 0.10.10 and a throwaway UTF-8 PostgreSQL 16.16 server in TEST_PG_DSN and E2E_PG_DSN: 695 tests, none skipped, and 9 checks passed; before that, steps 2 and 5 (spec 0028); earlier, on 2026-12-03, step 5 (spec 0027) the initdb cluster way and steps 1 to 4 (spec 0023); the lock refresh (steps 6 to 8) last ran to add the pg extra"
superseded-by:
---

# Run and test loop-engine

`loop-engine` holds the agents' loop graphs, their static validator, their checkpointed runner, its PostgreSQL store and migration, its CLI builder (bound by `run` and resumable across processes), the receipt-to-facts emitter and the read and control API with its `POST /runs` dispatch, in `services/loop-engine/` ([spec 0016](../specs/0016-loop-engine-graph-schema-and-validator.md), [spec 0019](../specs/0019-loop-engine-runtime-and-checkpoints.md), [spec 0020](../specs/0020-loop-engine-pg-checkpoints-and-cli-builder.md), [spec 0021](../specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md), [spec 0023](../specs/0023-loop-engine-cli-builder-wiring-and-run-dispatch.md)). It builds and tests from that folder and reads no other service's files ([AGENTS.md](../../AGENTS.md) rule 9). The graph format is in [its README](../../services/loop-engine/README.md). Steps 1 to 4 run the same checks as CI's `loop-engine` job ([`ci.yml`](../../.github/workflows/ci.yml)), apart from the job's network namespace, which needs Linux; step 5 runs its `e2e` job's proof.

Every step with more than one command is one block in a subshell with `set -e`: the block stops at the first failed check, removes what it made, and ends with an `ok` line only when every check passed. Paste each block whole.

## Prerequisites

- `uv --version` prints `0.10.10`; `python3 --version` is 3.11 or later.
- Every command below runs in `services/loop-engine/`: `cd services/loop-engine`.
- Nothing here needs a secret or a network connection after the packages are downloaded, and no test calls a model or pushes to a remote: every connection a test makes is refused unless it is to loopback, and the CLI builder's tests use their own git repositories under pytest's temporary directory, with no remote. `tests/test_cli_run_and_dispatch.py` runs `loop-engine run` and `serve` as processes, their judges a mock OpenAI-compatible endpoint on loopback.
- Spec 0056's runtime tests (`tests/test_spec0056_runtime.py`) start real dispatcher threads whose child runs park and wake their parents, make small git repositories with no remote under pytest's temporary directory for the repo gate (`git` and `python3` on `PATH`), and, on PostgreSQL 16, make the roles `facts_reader` and `facts_loader` in a throwaway database to check the effect ledger's grants.
- Spec 0057's tests (`tests/test_spec0057.py`) replay recorded runs through the runner on in-memory stores, apply and roll back ontology versions, ingest through a stub `/embeddings` transport (no network: the transport is a Python callable), exchange messages over `serve` on loopback, and run `loop-engine compose` and `ontology-versions` as processes. The end-to-end test (`tests/test_wave5_e2e.py`) drives one goal through plan-decompose, a task DAG with two pr-review children at once (a git repository with no remote under pytest's temporary directory for their repo gate), agent messages, a repeated-trial eval and a saga rollback, its only model a stub provider; on PostgreSQL 16 too, so with `LOOP_ENGINE_REQUIRE_PG=1` it fails rather than skips without a server. Neither needs anything beyond the above.
- Spec 0047's operational loops and scheduler tests (`tests/test_spec0047.py`) start real dispatcher threads on SQLite files and race four scheduler ticks for one firing; they need nothing beyond the above.
- Spec 0050's box templates and box runner (`tests/test_spec0050_boxes.py`) run the `/workbench/box-templates` routes through `serve` on SQLite and a PostgreSQL 16 database, post a live box's Job to a mock Kubernetes API, migrate a database made by `tests/loop_schema_before_0050.sql` (twice) and an old SQLite file, and check facts_reader's SELECT-only grant; its execution tests (`tests/test_spec0050_execution.py`) deliver a plan to the board, start child runs through the dispatcher and measure pass@k on both stores. They need nothing beyond the above.
- Spec 0049's skill sources and new connector kinds (`tests/test_spec0049.py`) run the `/workbench/skill-sources` routes through `serve` on SQLite and a PostgreSQL 16 database, migrate a database made by `tests/loop_schema_before_0049.sql` (twice) and an old SQLite file, and check facts_reader's SELECT-only grant; they need nothing beyond the above.
- Spec 0048's four operational loops (`tests/test_spec0048.py`) run each graph end to end through real dispatcher threads, once on SQLite files and once on a PostgreSQL 16 database; they need nothing beyond the above.
- Spec 0046's box and connector tests (`tests/test_spec0046.py`) need `openssl` too: a mock Kubernetes API (its exec WebSocket included), GitHub and Obsidian over HTTPS on loopback, a made-up public name pinned to loopback through an injected resolver.
- Spec 0045's vault tests (`tests/test_spec0045.py`) need `openssl` on `PATH`: they make a throwaway self-signed certificate for `localhost` and `127.0.0.1` under pytest's temporary directory and run a mock Kubernetes API server and OpenBao over HTTPS on loopback with it; without `openssl` those tests skip.
- The PostgreSQL tests (`tests/test_loop_schema_pg.py` through `psql`; `test_pg_checkpoint.py`, `test_cli_builder.py`, `test_cli_run_and_dispatch.py`, `test_migrate_and_facts_emit.py` and `test_api.py` through psycopg, the `pg` extra, which the dev group also holds) need a PostgreSQL 16 server, found one of two ways:
  - **A throwaway cluster** (the default on a checkout): with no `TEST_PG_DSN`, the tests run PostgreSQL 16's `initdb` and `pg_ctl` (on `PATH`, or in `/usr/lib/postgresql/16/bin` or Homebrew's `postgresql@16`) to start clusters in new directories under `/tmp` (`le-pg-*` for the schema tests; `le-pg16-*`, with a random password and scram-sha-256 sign-in, for the store's), listening on a Unix socket only, and stop and remove them afterwards.
  - **A server you name**: `TEST_PG_DSN` set to a key=value libpq string for a superuser of a throwaway server, without `dbname` (for example `host=127.0.0.1 port=5432 user=postgres password=... sslmode=disable`). The tests create and drop their own databases on it; the store's tests move the password into a password file of their own, as the store refuses a DSN holding one. Never point it at a server that matters.

  With neither, they skip; `export LOOP_ENGINE_REQUIRE_PG=1`, as CI does, makes them fail instead.

## Steps

1. Check the lock and its export.
   ```
   (
     set -e
     uv lock --check
     uv export --frozen --no-dev --extra pg --no-emit-project --no-header --format requirements-txt | diff -u requirements.txt -
     echo "lock ok"
   )
   ```
   why: `uv.lock` must match `pyproject.toml`, and `requirements.txt` must be the lock's runtime export with the `pg` extra ([AGENTS.md](../../AGENTS.md) rule 6): psycopg and psycopg-binary 3.3.9, the same pins as hub-mcp's, and their markers. Nothing else is a runtime package.
   expect: `Resolved ... packages`, no diff, then `lock ok`.

2. Run the tests: `LOOP_ENGINE_REQUIRE_PG=1 uv run pytest -rs`.
   why: uv makes a virtual environment from the lock, with the `dev` group's pytest, jsonschema and psycopg, and runs `tests/`: the validator, the runner on scripted executors, the OmniRoute adapter against a loopback mock server, the checkpoint schema, the PostgreSQL store and its run lock on PostgreSQL 16, the CLI builder in real git worktrees, `loop-engine run` with the builder paused, killed and resumed in a new process, `migrate` run twice and `emit-facts` loaded into a copy of `facts-db`'s tables, the API served on loopback with `POST /runs`, spec 0033's chunker, pinned fetcher (against a loopback server, through an injected resolver and connector) and retrieval store on SQLite and PostgreSQL 16, spec 0035's workbench store, provider probe and `/workbench/*` routes on both, spec 0038's secret resolver and chat turn, Spec 0082's workspace leases, handoff packets, ID minting and `docs/glossary.md` parity (`tests/test_synergy.py`), verified OIDC actor attribution and opt-in route-narrowed `--mcp-token-env` (`tests/test_verified_actor_and_mcp_token.py`), and signals `depends_on` and `done_gate` DAG persistence across SQLite and PostgreSQL 16 (`tests/test_signals.py`).
   ※ uses the lock checked in step 1, and the PostgreSQL server from "Prerequisites".
   expect: every test passes, none skipped; `ls -d /tmp/le-pg-* /tmp/le-pg16-*` then finds nothing. To run only the Wave 5 end-to-end test: `LOOP_ENGINE_REQUIRE_PG=1 uv run pytest -rs tests/test_wave5_e2e.py` (2 passed: SQLite and PostgreSQL 16).

3. Run the tests on a hash-checked install.
   ```
   (
     set -e
     t=$(mktemp -d)
     trap 'rm -rf "$t"' EXIT
     uv export --frozen --only-group dev --no-emit-project --no-header --format requirements-txt > "$t/dev.txt"
     python3 -m venv "$t/venv"
     "$t/venv/bin/pip" install --require-hashes -r requirements.txt -r "$t/dev.txt"
     LOOP_ENGINE_REQUIRE_PG=1 PYTHONPATH=src "$t/venv/bin/python" -B -m pytest -q -p no:cacheprovider -rs
     echo "hash install ok"
   )
   ```
   why: CI installs exactly this way; `--require-hashes` refuses any package whose hash is not in the lock.
   ※ `requirements.txt` was checked against the lock in step 1.
   expect: pip reports no hash error, every test passes, then `hash install ok`.

4. Validate and dry-run the starter graphs.
   ```
   (
     set -e
     t=$(mktemp -d)
     trap 'rm -rf "$t"' EXIT
     python3 -m venv "$t/bare"
     le() { PYTHONPATH=src "$t/bare/bin/python" -B -m loop_engine "$@"; }
     le validate --validate-only graphs/*.json
     for f in graphs/*.json; do
       le run --dry-run "$f" || [ $? -eq 3 ]
       le run --dry-run "$f" --changed-file hosts/x.yaml || [ $? -eq 3 ]
     done
     echo "graphs ok"
   )
   ```
   why: the graphs in `graphs/` are the ones the runner starts from; each must stay valid and reach its `deliver` with every judge passing. The second dry run of `pr-review-loop` routes to `full_panel`, the first to `base_panel`; the second of `high-risk-security-audit-loop` stops at its `signoff` ask (`PAUSED_ASK`, exit 3), since a person signs off every high-risk change ([spec 0026](../specs/0026-loop-graph-catalog-and-discovery.md)); both dry runs of `plan-decompose-loop` and `infra-change-loop` stop at their owner's ask (exit 3), which is on their happy path ([spec 0040](../specs/0040-security-hardening-gated-live-loops-and-task-dag.md)). A bare venv, with no package at all, shows that validating and dry-running need no driver.
   expect: nineteen `valid` lines, one per graph, then for each dry run a `DELIVERED` line and its steps (a `PAUSED_ASK` line for the audit's high-risk run, for both runs of `plan-decompose-loop` and `infra-change-loop`, and for the operational loops whose path waits on a person's approval: `contradiction-resolve`, `ontology-evolve`, `saga-compensate` and `topology-route`), then `graphs ok`.

5. Run the cross-service proof: hub-mcp, `serve`, PostgreSQL 16 and the fact graph together ([spec 0027](../specs/0027-cross-service-loop-mcp-facts-e2e-proof.md)).
   ```
   (
     set -e
     cd ../..
     t=$(mktemp -d)
     trap 'rm -rf "$t"' EXIT
     for s in mcp loop-engine; do
       (cd "services/$s" && uv export --frozen --only-group dev --no-emit-project --no-header --format requirements-txt > "$t/$s-dev.txt")
       python3 -m venv "$t/$s"
       "$t/$s/bin/pip" install -q --require-hashes -r "services/$s/requirements.txt" -r "$t/$s-dev.txt"
     done
     PYTHONPATH=services/mcp/src "$t/mcp/bin/python" -B scripts/e2e_loop_mcp_facts.py --loop-engine-python "$t/loop-engine/bin/python"
     echo "e2e ok"
   )
   ```
   why: each service's own tests use a stand-in for the other side; this runs the real processes together, so a changed route, body, column, status or grant fails here. It runs from the repository root, imports only `hub_mcp`, and runs loop-engine only as processes under its own venv. With no `E2E_PG_DSN` it makes its own PostgreSQL 16 cluster under `/tmp/e2e-pg-*` (the same `initdb` and `pg_ctl` as step 2) and removes it; with `E2E_PG_DSN`, a superuser key=value DSN for a throwaway server as `TEST_PG_DSN` is, it makes and drops a database and the roles `e2e_loop_engine`, `facts_loader` and `facts_reader` there. CI's `e2e` job runs it the second way.
   ※ needs `psql` on `PATH`: the facts are loaded as the loader would load them.
   expect: fifteen `ok` lines (schema, auth, loop_graphs, dry run, pause and resume, facts, mcp over http, override, pressure and reclaim, workbench chat, task board, knowledge graph, agent boxes, scheduled loops, operational loops, teardown), then `e2e: 15 checks passed` and `e2e ok`; `ls -d /tmp/e2e-pg-*` then finds nothing.

## Give a workbench its starter rows (optional)

Spec 0053 ([spec](../specs/0053-honest-first-screens-and-starter-seeds.md)). An empty workbench stays empty on purpose: `migrate`, `serve` and the web app never write a row, and the real-data visual harness checks schema loop holds none. Run this only when you want a starting point, after `migrate`, from `services/loop-engine` with the DSN in `LOOP_ENGINE_PG_DSN` (or `--db FILE` for a SQLite workbench file):

```
uv run loop-engine seed-starter --pg-dsn-env --dry-run
uv run loop-engine seed-starter --pg-dsn-env
uv run loop-engine seed-starter --pg-dsn-env
```

It writes three box templates, the jonhill90/skills source, three keyless providers turned off, the starter model `claude-subscription` on the first, six draft agents (`planner`, `reviewer`, `builder`, `researcher`, `synthesizer`, `operator`, every one a bundled graph names) with it as their primary model (spec 0062), one dry-run eval trigger turned off and four starter tasks; the rows are listed in [the README](../../services/loop-engine/README.md#starter-seed).
expect: the dry run prints `would write` lines and changes nothing; the first run prints `wrote 3`, `wrote 1`, `wrote 3`, `wrote 3`, `wrote 1` and `wrote 4` for the six tables; the second prints `wrote 0` for each with the same `present` counts. Exit 1 means the database refused (no schema loop: run `migrate`) and nothing was written.

## Refresh the lock (a dependency changes)

6. Move `exclude-newer` in `pyproject.toml`'s `[tool.uv]` table forward, to a time at least 14 days ago, and make any version change in `dependencies` or the `dev` group.
   why: uv resolves only releases uploaded before that time, which is how every pin stays at least 14 days old ([AGENTS.md](../../AGENTS.md) rule 6).
   expect: a one-line change to the date, plus your dependency change.

7. Lock and export.
   ```
   (
     set -e
     uv lock
     uv export --frozen --no-dev --extra pg --no-emit-project --no-header --format requirements-txt -o requirements.txt
     echo "lock and export ok"
   )
   ```
   why: the lock is the source; `requirements.txt` is its export.
   ※ step 1 then passes again.
   expect: `lock and export ok`; `uv.lock` and `requirements.txt` change together.

8. Add any new package to the loop-engine row of [the component register](../standards/0001-components.md), then run steps 1 to 5.
   why: every part is listed with its licence ([AGENTS.md](../../AGENTS.md) rule 6), and CI fails when the lock and the export differ.
   expect: steps 1 to 5 pass.

## If it fails

- Step 1 shows a diff: `requirements.txt` is stale; run step 7 and commit both files.
- Step 2 fails in `tests/test_schema.py::test_published_schema_is_the_generated_one`: `JSON_SCHEMA` in `src/loop_engine/schema.py` changed and the published copy did not; run `PYTHONPATH=src python3 -m loop_engine schema > schemas/graph.schema.json`.
- Step 3 fails on a hash: `requirements.txt` and the lock differ, or a download was cut short; run step 1, then step 3 again.
- Step 2 fails in `tests/test_loop_schema_pg.py` with "PostgreSQL is required": no server was found; install PostgreSQL 16 (its `initdb`, `pg_ctl` and `psql`) or set `TEST_PG_DSN`. On macOS, a cluster that will not start with "postmaster became multithreaded" needs `LC_ALL` set; the tests set `LC_ALL=C` for it.
- Step 2 fails in `tests/test_checkpoint.py::test_sqlite_tables_match_the_postgres_schema_file` or `test_loop_schema_pg.py::test_columns_match_the_sqlite_store`: `SCHEMA` in `src/loop_engine/checkpoint.py` and `sql/loop_schema.sql` differ; change both together.
- A crashed test run left a cluster: `ls -d /tmp/le-pg-* /tmp/le-pg16-*` names it; stop it with `pg_ctl -D <dir>/data -m immediate stop`, then remove the directory.
- Step 2 fails in `tests/test_cli_builder.py` with a git error: the tests need git 2.28 or later (`git init --initial-branch`) and `git worktree`; a leftover worktree from a killed run shows in `git worktree list` of pytest's temporary repository only, never in your checkout.
- Step 2 fails in `tests/test_cli_run_and_dispatch.py` with "the judges were never called" or exit 4: the run did not reach its panel within the wait, or PostgreSQL had not yet dropped the killed process's session; the test retries a held run for about 10 seconds. `git worktree list --porcelain -z` (the builder's re-attach) needs git 2.36 or later.
- Step 2 fails in `tests/test_migrate_and_facts_emit.py::test_migrate_runs_twice_on_postgres_16_and_keeps_every_row`: a statement of `sql/loop_schema.sql` is not safe to run again; give it `IF NOT EXISTS` or `OR REPLACE`.
- CI's `docs` job fails on "hub-mcp's copy of loop-engine's schema": `sql/loop_schema.sql` changed; copy it to `services/mcp/tests/loop_schema.sql` below that file's two-line header.
- Step 4 exits 1: a graph broke a check; the line names the code (V01 to V08), the JSON pointer and the node or edge. The codes are in [spec 0016](../specs/0016-loop-engine-graph-schema-and-validator.md#the-checks).
- Step 5 prints `e2e: FAILED: <check>`: the services no longer agree; the message names what differed (a status, a reason code, a count), and the `ok` lines before it show how far the lifecycle got. Run that side's own tests (step 2 here, or [hub-mcp's runbook](run-and-test-mcp.md)) first. `e2e: could not set up` with exit 2 is the server, `psql` or a venv, not the services.
- A killed step 5 left a cluster: `ls -d /tmp/e2e-pg-*` names it; stop and remove it as below. With `E2E_PG_DSN`, drop its `e2e_*` database and the roles `e2e_loop_engine`, `facts_loader` and `facts_reader` on that throwaway server.

## Cleanup

The tests and step 5 stop and remove their own throwaway PostgreSQL clusters, and each step's temporary folder is removed by its `trap ... EXIT`, which runs when the step fails too. A cluster left by a crashed run is removed as in [If it fails](#if-it-fails).

## Afterwards

Nothing to record for a normal run. After a lock refresh, the pull request names the packages that changed. To put a new version on c1, a reviewed pull request in `jonhill90/central-hub` updates `source.commit` in `hosts/kubernetes/home/c1/apps/loop-engine/values.yaml` to a commit of this repository's `main`.

## Related

- [loop-engine's README](../../services/loop-engine/README.md): the graph format, the checks and how to change them.
- [Spec 0016](../specs/0016-loop-engine-graph-schema-and-validator.md), [spec 0019](../specs/0019-loop-engine-runtime-and-checkpoints.md), [spec 0020](../specs/0020-loop-engine-pg-checkpoints-and-cli-builder.md), [spec 0021](../specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md) and [spec 0023](../specs/0023-loop-engine-cli-builder-wiring-and-run-dispatch.md).
- [The component register](../standards/0001-components.md).
