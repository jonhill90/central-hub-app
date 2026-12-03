---
id: RB-run-and-test-loop-engine
kind: runbook
title: Run and test loop-engine
status: draft
created: 2026-12-02
updated: 2026-12-03
mode: manual
trigger: before opening a pull request that touches services/loop-engine, when CI's loop-engine job fails, or when a dependency needs a new version
runner: anyone with a checkout, the owner or an agent lane
outcome: loop-engine's lock is checked, its tests pass (also on a hash-checked install, and with its PostgreSQL 16 tests run, not skipped), and the starter graphs validate and dry-run without any package; or its lock is refreshed with every pin at least 14 days old
needs: uv 0.10.10 (CI's version), Python 3.11 or later, git, and PostgreSQL 16's psql with either its initdb and pg_ctl or a throwaway server's DSN
private-values: []
files: [services/loop-engine/pyproject.toml, services/loop-engine/src/loop_engine/api.py, services/loop-engine/src/loop_engine/dispatch.py, services/loop-engine/src/loop_engine/cli_builder.py, services/loop-engine/src/loop_engine/facts_emit.py, services/loop-engine/uv.lock, services/loop-engine/requirements.txt, services/loop-engine/tests/, services/loop-engine/graphs/, services/loop-engine/sql/loop_schema.sql, .github/workflows/ci.yml, docs/standards/components.md]
last-tested: "2026-12-03, builder lane, steps 1 to 4 on a macOS checkout with uv 0.10.10 and PostgreSQL 16 (the initdb cluster way), 504 tests, none skipped (spec 0023); the lock refresh (steps 5 to 7) last ran to add the pg extra"
superseded-by:
---

# Run and test loop-engine

`loop-engine` holds the agents' loop graphs, their static validator, their checkpointed runner, its PostgreSQL store and migration, its CLI builder (bound by `run` and resumable across processes), the receipt-to-facts emitter and the read and control API with its `POST /runs` dispatch, in `services/loop-engine/` ([spec 0016](../specs/0016-loop-engine-graph-schema-and-validator.md), [spec 0019](../specs/0019-loop-engine-runtime-and-checkpoints.md), [spec 0020](../specs/0020-loop-engine-pg-checkpoints-and-cli-builder.md), [spec 0021](../specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md), [spec 0023](../specs/0023-loop-engine-cli-builder-wiring-and-run-dispatch.md)). It builds and tests from that folder and reads no other service's files ([AGENTS.md](../../AGENTS.md) rule 9). The graph format is in [its README](../../services/loop-engine/README.md). Steps 1 to 4 run the same checks as CI's `loop-engine` job ([`ci.yml`](../../.github/workflows/ci.yml)), apart from the job's network namespace, which needs Linux.

Every step with more than one command is one block in a subshell with `set -e`: the block stops at the first failed check, removes what it made, and ends with an `ok` line only when every check passed. Paste each block whole.

## Prerequisites

- `uv --version` prints `0.10.10`; `python3 --version` is 3.11 or later.
- Every command below runs in `services/loop-engine/`: `cd services/loop-engine`.
- Nothing here needs a secret or a network connection after the packages are downloaded, and no test calls a model or pushes to a remote: every connection a test makes is refused unless it is to loopback, and the CLI builder's tests use their own git repositories under pytest's temporary directory, with no remote. `tests/test_cli_run_and_dispatch.py` runs `loop-engine run` and `serve` as processes, their judges a mock OpenAI-compatible endpoint on loopback.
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
   why: uv makes a virtual environment from the lock, with the `dev` group's pytest, jsonschema and psycopg, and runs `tests/`: the validator, the runner on scripted executors, the OmniRoute adapter against a loopback mock server, the checkpoint schema, the PostgreSQL store and its run lock on PostgreSQL 16, the CLI builder in real git worktrees, `loop-engine run` with the builder paused, killed and resumed in a new process, `migrate` run twice and `emit-facts` loaded into a copy of `facts-db`'s tables, and the API served on loopback with `POST /runs`.
   ※ uses the lock checked in step 1, and the PostgreSQL server from "Prerequisites".
   expect: every test passes, none skipped (504 on 2026-12-03); `ls -d /tmp/le-pg-* /tmp/le-pg16-*` then finds nothing.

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
       le run --dry-run "$f"
       le run --dry-run "$f" --changed-file hosts/x.yaml || [ $? -eq 3 ]
     done
     echo "graphs ok"
   )
   ```
   why: the graphs in `graphs/` are the ones the runner starts from; each must stay valid and reach its `deliver` with every judge passing. The second dry run of `pr-review-loop` routes to `full_panel`, the first to `base_panel`; the second of `high-risk-security-audit-loop` stops at its `signoff` ask (`PAUSED_ASK`, exit 3), since a person signs off every high-risk change ([spec 0026](../specs/0026-loop-graph-catalog-and-discovery.md)). A bare venv, with no package at all, shows that validating and dry-running need no driver.
   expect: five `valid` lines, then for each dry run a `DELIVERED` line and its steps (a `PAUSED_ASK at signoff` line for the audit's high-risk run), then `graphs ok`.

## Refresh the lock (a dependency changes)

5. Move `exclude-newer` in `pyproject.toml`'s `[tool.uv]` table forward, to a time at least 14 days ago, and make any version change in `dependencies` or the `dev` group.
   why: uv resolves only releases uploaded before that time, which is how every pin stays at least 14 days old ([AGENTS.md](../../AGENTS.md) rule 6).
   expect: a one-line change to the date, plus your dependency change.

6. Lock and export.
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

7. Add any new package to the loop-engine row of [the component register](../standards/components.md), then run steps 1 to 4.
   why: every part is listed with its licence ([AGENTS.md](../../AGENTS.md) rule 6), and CI fails when the lock and the export differ.
   expect: steps 1 to 4 pass.

## If it fails

- Step 1 shows a diff: `requirements.txt` is stale; run step 6 and commit both files.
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

## Cleanup

The tests stop and remove their own throwaway PostgreSQL clusters, and each step's temporary folder is removed by its `trap ... EXIT`, which runs when the step fails too. A cluster left by a crashed run is removed as in [If it fails](#if-it-fails).

## Afterwards

Nothing to record for a normal run. After a lock refresh, the pull request names the packages that changed. Nothing is deployed from this service yet.

## Related

- [loop-engine's README](../../services/loop-engine/README.md): the graph format, the checks and how to change them.
- [Spec 0016](../specs/0016-loop-engine-graph-schema-and-validator.md), [spec 0019](../specs/0019-loop-engine-runtime-and-checkpoints.md), [spec 0020](../specs/0020-loop-engine-pg-checkpoints-and-cli-builder.md), [spec 0021](../specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md) and [spec 0023](../specs/0023-loop-engine-cli-builder-wiring-and-run-dispatch.md).
- [The component register](../standards/components.md).
