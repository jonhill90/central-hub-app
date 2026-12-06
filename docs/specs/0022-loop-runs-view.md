---
id: SPEC-0022
kind: spec
title: a read-only runs view, /runs and /api/v1/runs, over loop-engine's schema loop in PostgreSQL 16
status: done
date: 2026-12-03
created: 2026-12-03
updated: 2026-12-06
accepted-evidence: "PR #24, commit 8248e18"
done-evidence: "PR #24, commit 8248e18"
supersedes: []
superseded-by:
---

# Spec 0022: a read-only runs view over loop-engine's schema `loop`

## Context

[Spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md) let agents read loop-engine's runs through hub-mcp's `loop_runs` and `loop_run_detail`, but a person still had no page for them. This change gives the web app a page, `/runs`, and two read-only API paths, `GET /api/v1/runs` and `GET /api/v1/runs/{runId}`, over the same schema `loop` in the same PostgreSQL 16 database the facts view reads ([spec 0015](0015-facts-postgres-reader.md)). It only reads; it never steers, answers, resumes or cancels a run.

### What and why

loop-engine writes every run, settled step and event to `loop.runs`, `loop.steps` and `loop.events` ([spec 0020](0020-loop-engine-pg-checkpoints-and-cli-builder.md)). The owner's brief for this lane, on 2026-12-03, asked for a page in the slate and Hill90 look of `/facts` that shows each run's status, final node, tokens and receipt sha256, filters by status and opens one run's steps, verdicts and events; for the two API paths in the OpenAPI contract ([D-0003](../decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md), [spec 0003](0003-api-contract-and-contract-tests.md)); for the facts view's read-only login and connection; for `available: false` rather than an error until the platform applies schema `loop` and grants it; and for no new package.

## Approach

### The reader

- `src/lib/runs.ts` checks parameters, chooses the store and shapes answers; `src/lib/runs-pg.ts` holds the fixed SQL and runs it through `src/lib/facts-pg.ts`'s `withReader`: one `pg` client per call, `default_transaction_read_only=on`, `statement_timeout` and connect timeout of 5 seconds, `BEGIN READ ONLY`, `ROLLBACK`, closed in a `finally`, the password from the file in `PGPASSFILE`, and the DSN refused if it holds a password, `options` or `statement_timeout`. `facts-pg.ts` stays the only module that imports `pg`; its error now also carries the SQLSTATE it ends with, so `runs-pg.ts` can tell a missing schema from a fault.
- The store is `HUB_FACTS_DSN`, the facts view's variable: the platform plans schema `loop` in the same `facts-db`. `HUB_FACTS_DB` (a SQLite fact graph) is not read for runs.
- It never imports or reads loop-engine ([AGENTS.md](../../AGENTS.md) rule 9). The columns of loop-engine's `sql/loop_schema.sql` are the contract; `tests/runs-fixture.ts` copies the ones it uses, and CI's `docs` job checks that every table and column there is in loop-engine's file.
- Every caller value is a bound parameter (`$1::text`, `$2::int`); the SQL text is one fixed statement per read. A `runId` must match `loop.runs`' own `CHECK`, `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`, and is refused with `400` before any connection.
- Times are PostgreSQL `timestamptz`, returned as UTC `YYYY-MM-DDTHH:MM:SS.ffffffZ` whatever the session's time zone. `total_tokens_in` and `total_tokens_out` are the sums of the run's steps. `finished_at` is the run's `updated_at` once its status is `DELIVERED`, `ABORTED` or `FAILED` (the time loop-engine wrote that status, as its `emit-facts` takes it), else `null`. Runs are ordered newest change first (`updated_at DESC`, then `run_id` in byte order), as loop-engine's own list.
- One run's answer holds its newest 500 steps and 500 events, oldest first, with `steps_total` and `events_total`. It holds no step `output`, no event `body` and no receipt body: those can hold model text or a person's steer message, which the summary does not need.

#### When there is nothing to read

| Case | Answer |
|---|---|
| `HUB_AUTH` is not `oidc` (`HUB_ALLOW_OPEN_DATA=yes` for tests) | `200`, `{ "available": false, "reason": "sign_in_off", "detail": "..." }` |
| `HUB_FACTS_DSN` unset or blank | `200`, `{ "available": false, "reason": "loop_schema_unavailable", "detail": "HUB_FACTS_DSN is not set" }` |
| SQLSTATE `42P01` or `3F000` (no schema `loop` or table), or `42501` (no grant) | `200`, `{ "available": false, "reason": "loop_schema_unavailable", "detail": "<fixed text> (<code>)" }` |
| A refused DSN, an unreachable server or any other error | `500`, `{ "error": "<fixed text>" }`, followed only by a SQLSTATE or Node code |
| No run has the `runId` | `404`, `{ "error": "no run has this runId" }` |
| A bad parameter, a repeated or empty one, or a bad `runId` | `400`, `{ "error": "..." }`, checked first, even while closed |

No answer holds any part of the DSN, the login, the password, the host, the port or the database, nor the driver's or server's own message text.

#### Sign-in

With `HUB_AUTH=oidc`, `src/proxy.ts` answers `401` to both paths without a valid session, as to every other `/api/` path, and sends `/runs` to sign in. CI's `app` job checks the two `401`s on the built app.

### The API

`openapi/hub-api.yaml` gains `GET /api/v1/runs` (`status`, one of `RUNNING`, `PAUSED_ASK`, `DELIVERED`, `ABORTED`, `FAILED`; `limit`, 1 to 200, default 50) answering `RunsState`, and `GET /api/v1/runs/{runId}` answering `RunDetailState`, with `400`, `404` and `500` as `Error`. `src/lib/hub.ts`'s `HubApi` gains `runs.list` and `runs.get`, in local and http mode; the http client turns `400`, `404` and `500` into the same `RunsError` the local reader throws.

### The pages

`/runs` (with a **Runs** entry in the side menu) shows a filter form (status, limit), a line with the count and a table: a status pill, the run id linking to `/runs/<runId>`, its graph, final node, tokens in and out, start and finish (or last update) time, and the first 12 characters of its receipt sha256. `/runs/<runId>` shows the run's summary with the full sha256, then its steps (index, node, round, status, verdict, tokens, receipt) and its events (kind, node, step, time). Both are server-rendered with no script, like `/facts`. Each status has its own pill (`.pill.run.run-<STATUS>`), each from colour pairs the contrast test already checks and none using `--accent` ([the slate theme](../standards/0002-slate-theme.md)): `DELIVERED` bold with a solid border, `RUNNING` with a dashed border, `PAUSED_ASK` and `FAILED` in the warning colours (`FAILED` bold with a border), `ABORTED` muted. Not connected, schema not there yet, refused filter, unreadable database, no run yet and no such run (`404`) each have their own line.

## Components (STD-0006)

None added. `pg` 8.23.1 is already pinned for the facts view; [the register](../standards/0001-components.md) is unchanged.

## Out of scope

- Steering, answering, resuming or cancelling a run (loop-engine's `serve`, spec 0021), and showing step outputs or steer messages.
- Applying schema `loop` on `facts-db` and granting the app's login `USAGE` on it and `SELECT` on the three tables: the platform's.
- A SQLite runs store for the web app.

## Acceptance criteria

### Automated

In `services/web/`, run by CI's `app` job (with its PostgreSQL 16 service and `HUB_FACTS_TEST_DSN`) and by [its runbook](../runbooks/build-and-test-web.md):

- [ ] Parameters and `runId` are refused with `400` before any query, even while closed: `tests/runs.test.ts` "refuses a bad status, limit or parameter, and checks the runId before any query"; through the routes, with only an `error` key: `tests/runs-route.test.ts` "answers 400 with only an error for a bad parameter or runId, even while the view is closed".
- [ ] Closed, no `HUB_FACTS_DSN`, `42P01`, `3F000` and `42501` answer `available: false` and never an error, leaking nothing: `tests/runs.test.ts` "answers available false, never an error, while closed, without HUB_FACTS_DSN, or without schema loop"; as `200` through the routes: `tests/runs-route.test.ts` "answers 200 with the runs or the run, 404 for no such run, and available false and why".
- [ ] Any other failure, and a DSN with a password or in key/value form, is a `500` with fixed text and only a code, naming no part of the DSN: `tests/runs.test.ts` "any other failure is a 500 with fixed text and only a code, naming no part of the DSN", `tests/runs-route.test.ts` "answers 500 for a database that cannot be read, naming no part of the DSN".
- [ ] Order, totals, `finished_at`, filter, `limit` and `truncated`, with one fixed statement and bound parameters: `tests/runs.test.ts` "lists runs newest change first with token totals, finished_at and truncation, each value a bound parameter"; one run's steps, verdicts, events and `404`: "reads one run with its steps in order, verdicts, tokens, receipts and events; no such run is 404".
- [ ] Without a session under `oidc`, both paths answer `401`: `tests/runs-route.test.ts` "without a session, sign-in answers 401 on both paths, as on /api/v1/facts", and CI's `app` job step "Sign-in is enforced by the built app".
- [ ] The http client equals the local reader: `tests/runs-route.test.ts` "the http client returns what the local reader returns, and throws the same refusals".
- [ ] The pages: `tests/runs-page.test.ts` "lists runs with a status pill each, token counts, receipts, links and the filter form", "filters by status, leaving empty form fields out of the query", "opens one run: its steps, verdicts, token counts, receipts and events", "shows the not-connected, unmigrated, refused, broken and empty states"; the menu: `tests/nav.test.ts` "has the Runs link (spec 0022)"; no `--accent` outside links: `tests/slate.test.ts`, unchanged.
- [ ] (server) On PostgreSQL 16 with the fixture in schema `loop`, a session time zone far from UTC and a login granted only `USAGE` and `SELECT`: `tests/runs-pg.test.ts` "server: lists runs newest change first, with summed tokens, UTC times and finished_at only when final", "server: reads one run with its steps in order, verdicts, tokens, receipts and events; 404 for no such run", "server: SQL-injection strings match nothing and change nothing", "server: no schema loop, or no grant on it, answers loop_schema_unavailable, naming nothing of the DSN", "server: the reader's connection refuses writes to schema loop".
- [ ] Only `facts-pg.ts` imports `pg`; only `facts.ts` and `runs-pg.ts` import it; only `runs.ts` imports `runs-pg.ts`; only `hub.ts` imports `runs.ts`: `tests/seam.test.ts` "only src/lib/facts-pg.ts imports pg, and only facts.ts and runs-pg.ts import it" and "pages import data only from src/lib/hub.ts; only hub.ts imports the readers".
- [ ] Against the running app, both paths answer as `openapi/hub-api.yaml` says, `400` for a bad parameter or `runId`, `405` for other methods: `contract/runs.test.ts`; the path list: `contract/openapi.test.ts`.

In the whole repository, CI's `docs` job: "The web app's runs fixture uses only loop-engine's tables and columns (spec 0022)".

### Manual (what the owner checks)

- [ ] With sign-in on and `facts-db` holding schema `loop` granted to the app's login, open `/runs`, filter by `DELIVERED`, open a run and see its steps, verdicts and receipt sha256.

## Not tested

- `[not tested]` No deployed `facts-db` has schema `loop` or a grant on it for the app's login; until the platform adds both, the deployed page answers "Not connected" with `loop_schema_unavailable`.
- `[not tested]` `sslmode=verify-full` for this reader, as for the facts view's (spec 0015).
- `[not tested]` A run with more than 500 steps or events was not loaded; the cap is proved on a smaller `max` against the server.

## Exit path

Removing it: delete `src/lib/runs.ts`, `src/lib/runs-pg.ts`, `src/components/RunParts.tsx`, `src/app/runs/`, `src/app/api/v1/runs/`, the `runs` methods in `hub.ts`, the nav entry, the `.run-*` styles, the two OpenAPI paths and their schemas, the tests and the two CI steps; revert `PgFactsError`'s `code` and `withReader`'s `what` if nothing else uses them. Replacing the reader: any module behind `HubApi.runs` (a client of loop-engine's `serve` or of hub-mcp's tools) that passes `contract/runs.test.ts`. The data stays loop-engine's; nothing here writes it.

## Points to (read when)

- [The web app reference](../reference/web-app.md): read for `HUB_FACTS_DSN`, `PGPASSFILE` and what the app reads.
- [Spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md): read for the same reads through hub-mcp, and loop-engine's own API.
- [Spec 0015](0015-facts-postgres-reader.md): read for the read-only connection this reader shares.

## Decision log

- 2026-12-03: the runs reader shares `facts-pg.ts`'s connection rather than opening its own, so there is one `pg` importer, one DSN check and one read-only setup to review.
- 2026-12-03: `loop_schema_unavailable` covers an unset DSN as well as a missing schema or grant, as the brief asked; `detail` says which, from fixed text.
- 2026-12-03: `finished_at` is `updated_at` once final, not the last `finished` event's time, since a `FAILED` run can be resumed and loop-engine takes `updated_at` as a final run's time.
- 2026-12-03: one run opens on its own page, `/runs/<runId>`, rather than in place, so the list stays one query and a run has an address to share.
