---
id: SPEC-0021
kind: spec
title: loop-engine slice 3b, an idempotent schema migration, a receipt-to-facts emitter, a read and control API, and hub-mcp's read-only loop tools
status: done
date: 2026-12-03
created: 2026-12-03
updated: 2026-12-06
accepted-evidence: "PR #23, commit 3ae50f5"
done-evidence: "PR #23, commit 3ae50f5"
supersedes: []
superseded-by:
---

# Spec 0021: loop-engine slice 3b, migrate, emit facts, a control API, and hub-mcp's loop reads

## Context

[Spec 0020](0020-loop-engine-pg-checkpoints-and-cli-builder.md) put a run's checkpoints in PostgreSQL's schema `loop`, but left the schema to be applied by hand, a finished run's receipt outside the fact graph, and a paused or running run reachable only through the command line on the controller's own machine. Its "Out of scope" named the facts evidence written from a receipt as slice 3b. This slice gives the building blocks a deployment needs, and still deploys nothing: no host changes, no chart, no role or grant on `facts-db`.

### What and why

Four pieces, each usable alone:

1. **`loop-engine migrate`** applies `sql/loop_schema.sql`, and applying it again is safe, so a deploy step or a person can run it on every start without first asking whether the schema is there.
2. **`loop-engine emit-facts RUN_ID`** turns a finished run's receipt into facts (the platform's goals G8, measured outcomes as facts, and G9, every fact traced to evidence), so the fact graph records what each loop delivered, with the receipt's sha256 as the evidence.
3. **`loop-engine serve`** is a small read and control API over HTTP: list runs, read one, leave a steer note, answer a paused ask. A person or an agent can steer or answer without a shell on the controller's machine.
4. **hub-mcp's `loop_runs` and `loop_run_detail`** let any agent read the runs, read-only, through the MCP server it already uses, from the same `facts-db` once schema `loop` is there, and answer `available: false` until then, so today's deployment does not break.

The owner's brief for this slice, on 2026-12-03, asked for these four with no new third-party package (the standard library's `http.server`, `urllib`, `json` and `hashlib`, plus the `pg` extra's psycopg already pinned), hub-mcp reading schema `loop` with its own SQL rather than importing loop-engine ([AGENTS.md](../../AGENTS.md) rule 9), and both services tested against a real PostgreSQL 16.

## Approach

### 1. The migration

`sql/loop_schema.sql` now creates only what is missing: `CREATE SCHEMA IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION` and `CREATE OR REPLACE TRIGGER` (PostgreSQL 14 and later). It is one transaction (`BEGIN` ... `COMMIT`) that first takes `pg_advisory_xact_lock(1819242352)` (the bytes of `loop`), so two migrations at once take turns instead of racing on the catalog. Applying it again changes no table, index, function or trigger and drops no row. The tables, columns, checks and triggers are spec 0019's, unchanged.

`loop-engine migrate [--pg-dsn-env [VAR]]` (default `LOOP_ENGINE_PG_DSN`, the `pg` extra) runs the file through psycopg with the same DSN rules as the store: no password in the DSN, no DSN or driver text in any message. It prints `schema loop ready (events, runs, steer_inbox, steps)` and exits 0; a database that refuses (a role that may not create the schema, say) exits 1 naming only the SQLSTATE, and since the file is one transaction nothing is left half-made; a usage error exits 2. The role in the DSN must own schema `loop` or be allowed to create it; the store's own role, which only reads and writes rows, never runs it. `psql -v ON_ERROR_STOP=1 -f sql/loop_schema.sql` stays an equal way.

### 2. Receipts as facts

`src/loop_engine/facts_emit.py` (standard library only) reads a run from either store and, only when the run is `DELIVERED` or `ABORTED`, its receipt is `loop-engine-receipt/v1`, and the receipt's `receipt_sha256` is both the sha256 of its own canonical JSON and the run row's `receipt_sha256`, writes plain SQL for the fact graph's three tables, as `facts-db`'s `init.sql` in the platform repository defines them (every time column is `TEXT`, `YYYY-MM-DDTHH:MM:SSZ`):

| Table | Row |
|---|---|
| `public.entities` | `('loop_run:<run id>', 'loop_run', '<graph> (<run id>)', <ts>)` |
| `public.evidence` | `('evidence:loop-run:<run id>', 'loop_receipt', 'loop-engine/<graph>/<run id>', <receipt sha256>, <ts>, <notes: the receipt format, the run id and the graph's sha256>)` |
| `public.facts` | one per predicate, `fact:loop-run:<run id>:<predicate>`: `status` (`DELIVERED` or `ABORTED`), `final_node`, `steps_count` (the receipt's settled steps), `tokens_in`, `tokens_out`, and `reviewed_diff_sha256` when the run reviewed a change; each `trust_grade = 'measured_live'`, subject the entity, evidence the row above, `valid_from` and `recorded_at` `<ts>`, no `valid_to` or supersession |

`<ts>` is the run row's last change (when it finished), in UTC whole seconds. Every statement is `INSERT ... ON CONFLICT (<key>) DO NOTHING`, inside `BEGIN`, `SET LOCAL standard_conforming_strings = on` and `COMMIT`; values are literals with their quotes doubled, and a NUL is refused. Ids and times come from the run, never from a clock, so the same run gives the same text, and loading it twice adds nothing: the graph stays append-only.

`loop-engine emit-facts RUN_ID (--db FILE | --pg-dsn-env [VAR])` prints that SQL and exits 0; a run that is missing, not finished, or whose receipt does not match its sha256 exits 1 and prints nothing to stdout; a usage error (neither store, both, or a `--db` file that does not exist, which is never created) exits 2. loop-engine writes no fact itself: the loader applies the text as a role allowed to insert into the three tables (`facts-db`'s `facts_loader`), for example `loop-engine emit-facts r1 --pg-dsn-env | psql -v ON_ERROR_STOP=1`.

### 3. The read and control API

`src/loop_engine/api.py`, standard library only (`http.server.ThreadingHTTPServer`), started by `loop-engine serve (--db FILE | --pg-dsn-env [VAR]) [--host H] [--port P] [--bearer-token-env VAR]`:

| Route | Answer |
|---|---|
| `GET /healthz` | `200 {"status": "ok"}`; never needs a token |
| `GET /runs?limit=N&status=S` | The newest runs, last changed first: `run_id`, `graph_id`, `status`, `final_node`, `receipt_sha256`, `created_at`, `updated_at`. `limit` 1 to 50 (default 20), `status` one of the five run statuses |
| `GET /runs/<run id>` | The run (without its inputs) and its `graph_sha256`, the frontier (settled steps, next step index and node), the waiting question, the last 200 steps (without their output) and events, their totals, and the receipt |
| `POST /runs/<run id>/steer` | Body exactly `{"message": "..."}`, 1 to 4,000 characters, no NUL: `enqueue_steer`, then `202`. A `DELIVERED` or `ABORTED` run is `409` |
| `POST /runs/<run id>/answer` | Body exactly `{"answer": "YES"}` or `{"answer": "NO"}`, for a `PAUSED_ASK` run with a question waiting: `answer_ask`, then `202`; otherwise `409`. It holds the run's lock while it answers, so it is `409` while a controller holds the run |

It runs no step and resumes nothing: the steer waits in the run's inbox and the answer in its events until a controller resumes the run (`loop-engine run --resume`). Each request opens its own store and closes it. A body is JSON (`415` otherwise), with a `Content-Length` (`411`) of at most 16 KiB (`413`). A run id in a path must match the store's pattern (`400`); an unknown run is `404`, an unknown path `404`, a wrong method `405`.

**Fail closed.** It listens on `127.0.0.1:8090` by default. A host that is not loopback is refused at start (exit 2) unless `--bearer-token-env VAR` names a variable holding a token of at least 16 characters; with a token, every path but `/healthz` needs `Authorization: Bearer <token>`, compared in constant time, and anything else is `401` with `WWW-Authenticate: Bearer realm="loop-engine"`. The server speaks plain HTTP: off loopback it belongs behind a TLS-terminating proxy. Answers are JSON with fixed error texts; a store error is `503` "the checkpoint store is unavailable", anything unexpected `500` "internal error"; no answer, log line or start-up message holds the token, the DSN, a password, the driver's text or a stack trace. The access log is the request line and status only, never a header.

### 4. hub-mcp's loop tools

`services/mcp/src/hub_mcp/loops.py` reads schema `loop` with its own fixed statements; it imports nothing of loop-engine, and the columns of `loop.runs`, `loop.steps` and `loop.events` are the contract. The store is the SQLite checkpoint file in `HUB_MCP_LOOP_DB` (opened `mode=ro`, `query_only`, `trusted_schema` off), or the PostgreSQL database in `HUB_MCP_GRAPH_DSN` through `graph_pg.py`'s read-only connection (`default_transaction_read_only`, a 5-second statement and connect timeout, `BEGIN READ ONLY`, rolled back and closed; `graph_pg.py` is still the only module that imports psycopg). Both set is `loop_store_misconfigured`. Every caller value is a bound parameter, and PostgreSQL sorts text with `COLLATE "C"`, so both stores give the same answer for the same rows.

- `loop_runs(status=None, limit=20)`: `{"available": true, "store", "filters", "limit", "count", "truncated", "runs": [...]}`, the newest first, `limit` 1 to 50.
- `loop_run_detail(run_id)`: the run with its `graph_sha256`; the receipt's summary (format, status, final node, outcome, graph and diff hashes, token totals, rounds, step count, `receipt_sha256`) and `receipt_sha256_matches`, whether that hash is the run row's and the sha256 of the receipt's canonical JSON; the newest 100 steps (no output) and events, in order, with totals and `truncated` flags. Steer messages are never read.

A store that is not there is an answer, not an error: `{"available": false, "reason": <code>}`, the code one of `not_configured`, `loop_store_misconfigured`, `loop_store_unreachable`, `loop_store_error`, `loop_schema_unavailable` (the database or file has no `runs`, `steps` and `events` of schema `loop`, as `facts-db` today), `loop_schema_unreadable` (SQLSTATE 42501: the role has no `USAGE` or `SELECT` on schema `loop`), `loop_store_timeout` and `run_not_found`; never built from a path, DSN or driver's text. Whether the tables exist is read from `pg_catalog`, which every role may read. A bad argument (an unknown status, a limit outside 1 to 50, a run id not matching the store's pattern) raises before any store is opened.

hub-mcp lists nine tools; `hub_orient`'s tool map names both new ones and stays within its 6,000 bytes, and the smoke client's `EXPECTED_TOOLS` has all nine. For the tests, `services/mcp/tests/loop_schema.sql` is a copy of `services/loop-engine/sql/loop_schema.sql` under a two-line header, and CI's `docs` job fails when the two differ.

## Components (STD-0006)

None added. loop-engine's new modules use the standard library; `migrate` uses the `pg` extra's psycopg 3.3.9; hub-mcp uses what it has. Both `requirements.txt` and `uv.lock` files are unchanged. `validate`, `run --dry-run`, `emit-facts --db` and `serve --db` need no package.

## Out of scope

- Deploying anything: the API as a Service, its token as a Secret, a TLS proxy, applying schema `loop` on `facts-db`, the `USAGE` and `SELECT` grants for hub-mcp's reader role, and a job that pipes `emit-facts` into the loader.
- Resuming a run from the API, cancelling a run, and notifying a person of an ask or its deadline.
- Sign-in with OIDC on the API: one bearer token is enough for a loopback or in-cluster caller in this slice.

## Acceptance criteria

### Automated

In `services/loop-engine/`, run by CI's `loop-engine` job with `LOOP_ENGINE_REQUIRE_PG=1` against PostgreSQL 16, and by [its runbook](../runbooks/run-and-test-loop-engine.md):

- [ ] Specs 0016, 0019 and 0020's tests pass, with `tests/test_checkpoint.py::test_sqlite_tables_match_the_postgres_schema_file` reading the `IF NOT EXISTS` form.
- [ ] `migrate` runs three times on PostgreSQL 16 with exit 0 and no error, keeping every table, index, function, trigger and row, and the triggers still refuse what they refused: `tests/test_migrate_and_facts_emit.py::test_migrate_runs_twice_on_postgres_16_and_keeps_every_row`; over a schema applied the old way: `test_migrate_applies_over_a_schema_applied_by_psql_or_the_old_way`; three at once: `test_two_migrations_at_once_take_turns`; a role without privilege leaves nothing and names only the SQLSTATE: `test_migrate_without_privilege_changes_nothing_and_names_only_the_sqlstate`; a DSN with a password or an unreachable server never shows the DSN: `test_migrate_refuses_a_password_in_the_dsn_and_never_echoes_it`, `test_migrate_on_an_unreachable_server_says_so_without_the_dsn`. `tests/test_loop_schema_pg.py` applies the file through `psql` as before.
- [ ] A delivered and an aborted run's facts load into `facts-db`'s own `init.sql` tables (`tests/facts_db_tables.sql`) with every REFERENCES and CHECK, all `measured_live`, the evidence's `content_sha256` the receipt's real 64-hex sha256, the same text each time, and twice adds nothing: `test_emit_facts_loads_into_facts_db_tables_measured_live_and_twice_adds_nothing`; from a SQLite file: `test_emit_facts_from_a_sqlite_checkpoint_file`; refused for a missing, running or paused run and for a forged receipt: `test_emit_facts_refuses_a_run_that_is_missing_or_not_finished`, `test_emit_facts_refuses_a_receipt_that_does_not_match_its_sha256`; literals: `test_literals_double_quotes_and_refuse_nul`.
- [ ] The API on a real loopback server: `/healthz`, `/runs` and `/runs/<id>`: `tests/test_api.py::test_healthz_runs_and_detail`; steer: `test_steer_queues_a_message_for_the_next_worker`, `test_steer_bodies_are_strict`, `test_steer_needs_json_and_a_bounded_length`; answer, then a resume delivers: `test_answer_records_yes_or_no_for_a_paused_run_and_a_resume_delivers`; bad requests: `test_bad_requests_are_refused_with_fixed_json`; `401` on every path but `/healthz` without the token: `test_a_token_is_required_on_every_path_but_healthz`; no host but loopback without a token: `test_a_host_other_than_loopback_needs_a_token`, `test_the_serve_command_refuses_to_start`; no leak: `test_store_failures_and_crashes_leak_nothing`, `test_the_serve_command_listens_on_loopback_and_never_logs_the_token`; on PostgreSQL 16, the same answers as SQLite, and `409` while a controller holds the run: `test_the_api_over_postgres_answers_as_over_sqlite`, `test_an_answer_is_refused_while_a_controller_holds_the_run`, `test_serve_over_postgres_starts_and_never_shows_the_dsn`, `test_serve_with_an_unreachable_database_refuses_to_start_without_the_dsn`.

In `services/mcp/`, run by CI's `hub-mcp` job with `HUB_MCP_REQUIRE_PG=1` against PostgreSQL 16, and by [its runbook](../runbooks/run-and-test-mcp.md):

- [ ] A database like `facts-db` today, with no schema `loop`, answers `{"available": false, "reason": "loop_schema_unavailable"}` from both tools and `graph_stats` still answers: `tests/test_loops_read.py::test_pg_facts_db_without_loop_schema_is_available_false_and_never_fails`; the same for a SQLite fact-graph file: `test_a_fact_graph_file_without_loop_tables_is_schema_unavailable`.
- [ ] With `tests/loop_schema.sql` applied twice and the same rows in SQLite, both stores give the same answers: `test_pg_answers_equal_sqlite_for_the_same_rows`; the reads change nothing: `test_pg_reads_change_nothing`, `test_sqlite_reads_change_nothing`; a role without `USAGE` on `loop` is `loop_schema_unreadable`: `test_pg_a_role_without_usage_on_loop_is_unreadable_not_an_error`; through the MCP server: `test_pg_through_the_mcp_server`, `test_the_server_lists_and_calls_both_tools`.
- [ ] Order, filters and caps: `test_sqlite_runs_newest_first_with_filters_and_limits`, `test_sqlite_detail_caps_steps_and_events_at_the_newest_100`; no step output or steer message: `test_sqlite_detail_has_the_receipt_steps_and_events_but_no_outputs_or_steer`; a forged receipt shows `receipt_sha256_matches: false`: `test_a_forged_receipt_is_shown_as_not_matching`; arguments checked before any store opens: `test_bad_arguments_raise_before_any_store_is_opened`; fixed reasons with no path, DSN or driver text: `test_every_reason_is_a_fixed_code`, `test_an_unreachable_server_is_available_false_and_leaks_nothing`, `test_a_dsn_with_a_password_is_misconfigured_and_leaks_nothing`, `test_a_missing_or_broken_file_is_available_false_without_the_path`; bound parameters: `test_pg_statements_bind_every_value_and_sort_by_bytes`; still only `graph_pg.py` imports psycopg: `tests/test_graph_pg.py::test_only_graph_pg_imports_psycopg`.
- [ ] Nine tools over stdio and HTTP, and in `hub_orient`'s map within budget: `tests/test_hub_mcp.py::test_mcp_stdio_initialize_list_call`, `tests/test_http_auth.py`, `tests/test_orient.py`; the smoke client expects nine: `tests/test_oauth_metadata_and_smoke.py`.

In the whole repository, CI's `docs` job: hub-mcp's copy of the schema is loop-engine's file.

### Manual (what the owner checks)

- [ ] Run `loop-engine serve --db runs.sqlite` on a checkout, `curl -s 127.0.0.1:8090/runs`, and see the runs; restart it with `--host 0.0.0.0` and see it refuse.

## Not tested

- `[not tested]` No deployed `facts-db`: the facts were loaded into a copy of its tables on a throwaway server, not through `facts_loader`'s grants, and hub-mcp's reader role on c1 has no `USAGE` on schema `loop` yet.
- `[not tested]` The API behind a TLS proxy or in a cluster; only loopback was served.
- `[not tested]` Two answers to one run on a SQLite file at the same instant: that store's run lock holds nothing, so both could be recorded; a resumed run takes the first (`answer_for`). On PostgreSQL the second waits for no one and gets `409`.

## Exit path

Removing this slice: delete `src/loop_engine/api.py`, `src/loop_engine/facts_emit.py`, `migrate` in `pg_checkpoint.py`, the three commands in `cli.py` and their tests; delete `services/mcp/src/hub_mcp/loops.py`, its two tools in `server.py` and `orient.py`'s map, its tests and schema copy, and the CI check. Facts already loaded stay, as every fact does; they are found by `kind = 'loop_run'` and `source_kind = 'loop_receipt'` if they must be superseded. The schema file's `IF NOT EXISTS` form is harmless to keep. Replacing the API: any server over the same store methods (`list_runs`, `run_summary`, `enqueue_steer`, `answer_ask`); replacing the emitter: any writer of the same rows.

## Points to (read when)

- [loop-engine's README](../../services/loop-engine/README.md): read to migrate, emit facts or serve the API.
- [hub-mcp's README](../../services/mcp/README.md): read for the two tools and `HUB_MCP_LOOP_DB`.
- [Spec 0020](0020-loop-engine-pg-checkpoints-and-cli-builder.md): read for the PostgreSQL store and run lock this slice reads.

## Decision log

- 2026-12-03: `emit-facts` prints SQL instead of writing `facts-db`, so loop-engine never holds the loader's role, and the text can be reviewed, kept and applied twice without harm.
- 2026-12-03: the facts' times are the run's last change, not the time of loading, so the emitted text is deterministic; a reload is a no-op instead of a second, later fact.
- 2026-12-03: hub-mcp reads the `loop` tables with its own statements and a copied schema for its tests (checked equal in CI) rather than importing loop-engine, as rule 9 asks; the columns are the contract.
- 2026-12-03: a missing schema is `available: false`, not an error, so hub-mcp can ship these tools before `facts-db` has schema `loop`.
- 2026-12-03: `migrate` is a separate, explicit command run by the schema's owner; the store still refuses a database without schema `loop` rather than creating it (spec 0020).
