---
id: SPEC-0014
kind: spec
title: The facts view
status: done
created: 2026-12-01
updated: 2026-12-06
accepted-evidence: "PR #9, commit 7331e98"
done-evidence: "PR #10, commit 450d86c"
---
# Spec 0014: the facts view

## Context

The app will show the agents' fact graph: what was true at a time, as known at a time, with the evidence and trust grade of each fact. It will only read the graph, never write it. This spec adds no code; the change that implements it will add the API, the reader and the page described here, and every "will" below is what that change must do.

### What and why

The agents keep a bi-temporal fact graph outside this repository, in one SQLite file: each fact about a run, a task or a check names the evidence it came from (a receipt and its sha256), carries a trust grade, and has two time ranges, when it held in the world and when the store believed it. The platform repository (`jonhill90/central-hub`) already reads it through `hub-mcp`'s `graph_query` and `graph_stats` tools; that repository's spec `docs/specs/2026-12-hub-mcp-bitemporal-graph-read.md` says under Out of scope: "A read-only `GET /api/v1/facts` in `central-hub-app`'s OpenAPI file, with the same filters and answer shape, belongs to that repository and a later change." This spec is that work: the implementing change will add two read-only paths to `openapi/hub-api.yaml` with the same filters and answer shape as those two tools, so a person, or any client of this app's API, will see the same answer the agents see.

The graph's three rules, and what will enforce each in this app:

- **G3, bi-temporal provenance.** `valid_from` and `valid_to` are world time; `recorded_at` and `superseded_at` are system time. Closing a replaced fact in both ranges, and never deleting it, is the loader's rule (the writer outside this repository); no schema constraint enforces it. The reader will only filter on these four columns and return what the file holds.
- **G4, evidence-required memory.** `facts.evidence_id` is `NOT NULL` and references `evidence`, but SQLite enforces that reference only on a writing connection with foreign keys on, so the file may hold a fact whose evidence row is missing. The reader will join each fact to its evidence with an `INNER JOIN`, so the API will never return such a fact; that join, not the file, is what enforces G4 here. The stats path will count every fact row.
- **G5, trust grades.** The graph's schema has a `CHECK` constraint, which SQLite enforces on every write, keeping `facts.trust_grade` one of `measured_live`, `sourced`, `inferred`, `not_tested`, ranked in that order. The reader will rank with those four values only, so a row with any other grade would never be returned.

## Approach

### How the data will arrive

The platform will put the graph file in the pod and name it in `HUB_FACTS_DB` (a file path, no default). The app will open it read-only and never write it. Like the notebook, systems and work views, the facts view will be closed while `HUB_AUTH` is not `oidc` (`HUB_ALLOW_OPEN_DATA=yes` for tests), since the graph is the agents' private working record.

The reader will need these tables and columns, and will ignore extra tables, columns and indexes:

| Table | Columns |
|---|---|
| `entities` | `entity_id`, `kind`, `label`, `created_at` |
| `evidence` | `evidence_id`, `source_kind`, `source_ref`, `content_sha256`, `observed_at`, `notes` |
| `facts` | `fact_id`, `subject_id`, `predicate`, `object_value`, `trust_grade`, `evidence_id`, `valid_from`, `valid_to`, `recorded_at`, `superseded_at`, `superseded_by` |

Times are ISO 8601 UTC text, `YYYY-MM-DDTHH:MM:SSZ`, so text order is time order.

### The API

Both paths will be `GET` only, described in `openapi/hub-api.yaml`, and answered by the app's local reader. Their answers will use `available`, as `hub-mcp`'s tools do, not the `connected` of the other views, so one client will be able to read both sources the same way.

#### When the graph is absent or broken

- Closed while sign-in is off, `HUB_FACTS_DB` unset or empty, or nothing at its path: both paths will answer `200` with `{ "available": false, "reason": "..." }`. So a deploy without a graph will keep working and say why.
- The path is not a regular file (a directory, a device, a pipe; a symbolic link will count by what it points to), is not a SQLite database, or lacks a table or column above: both paths will answer `500` with `{ "error": "..." }`, naming the missing table or column where one is missing.
- No reason or error will repeat the configured path, so a client will never learn the server's file layout.

#### `GET /api/v1/facts`

| Parameter | Accepts | Effect |
|---|---|---|
| `subject` | 1 to 256 characters, no NUL | will keep facts whose `subject_id` equals it exactly |
| `predicate` | 1 to 256 characters, no NUL | will keep facts whose `predicate` equals it exactly |
| `valid_at` | ISO 8601 date and time with whole seconds and `Z` or a `+HH:MM`/`-HH:MM` offset | world time: will keep facts with `valid_from <= valid_at AND (valid_to IS NULL OR valid_to > valid_at)` |
| `recorded_at` | the same form as `valid_at` | system time: will keep facts with `recorded_at <= recorded_at AND (superseded_at IS NULL OR superseded_at > recorded_at)` |
| `min_trust` | `measured_live`, `sourced`, `inferred` or `not_tested` | will keep facts whose grade ranks at or above it |
| `limit` | a whole number from 1 to 200, digits only (default 50) | will return at most this many facts |

- Each time will be turned into UTC `YYYY-MM-DDTHH:MM:SSZ` before it is compared; a date that does not exist (such as February 30) will be refused.
- A value outside "Accepts", an empty value, a parameter given twice, or a parameter not in the table will answer `400` with `{ "error": "..." }` naming the parameter. Nothing will be clamped or guessed. Parameters will be checked before the graph is looked at, so a bad one will be refused even while the view is closed.
- When neither `valid_at` nor `recorded_at` is given, `recorded_at` will default to the current UTC time, so the default answer will be what the store holds as current. The filters will combine with AND.
- Order will be: trust grade, highest first, then `subject_id`, `predicate`, `valid_from`, `recorded_at`, `fact_id`; the limit will apply after that order.
- The answer: `{ "available": true, "filters": {...}, "limit": n, "count": n, "truncated": bool, "facts": [...] }`. `filters` will hold the five filters as applied (`null` when not given, the normalised times, the defaulted `recorded_at`); `truncated` will be true when more facts matched than `limit`. Each fact will hold the eleven `facts` columns above and `evidence`, the joined row's six columns.

#### `GET /api/v1/facts/stats`

No parameters. The answer will be: `{ "available": true, "entities": n, "evidence": n, "facts": n, "active_facts": n, "superseded_facts": n, "by_trust": { "measured_live": n, "sourced": n, "inferred": n, "not_tested": n } }`. An active fact is one with no `superseded_at`; every grade will be present, with 0 when no fact has it.

### The page

`/facts` will be a server page with a `Facts` link in the side menu after `Work`. It will show:

- the stats line (entities, evidence rows, facts, active, superseded);
- a plain `GET` form (no script) with the six filters; empty fields will be left out of the query, so an empty form will show current facts;
- one row per fact: a trust-grade pill (one style per grade), subject, predicate, value, valid range, recorded range, and its evidence (kind, reference, the first 12 characters of the sha256, observed time and notes);
- "Not connected" with the reason when the graph is absent, the error when a filter is refused or the graph is broken, and "No fact matches these filters" when the answer is empty.

### Seam and exit path

The reader will be one module, `src/lib/facts.ts`, the only file in `src/` that will import `node:sqlite` (Node's built-in SQLite, in the Node 22 runtime the image already runs, so no new package). Pages will reach it only through `src/lib/hub.ts`, whose `HubApi` will gain `facts.query` and `facts.stats`: the local reader by default, or the HTTP client against the two paths above with `HUB_API_MODE=http`. `tests/seam.test.ts` will prove the module boundary.

Security rules the reader will hold, each enforced by the named part:

- **Read-only:** SQLite will refuse writes because the connection will be opened with `readOnly: true`; `PRAGMA query_only = ON` will make SQLite refuse even a temporary table; `PRAGMA trusted_schema = OFF` will limit what the file's own views, triggers and defaults can call. Each call will open a new connection and close it when the call ends. Extension loading will stay off (the `node:sqlite` default).
- **No caller-written SQL:** one fixed statement; every value will reach SQLite as a bound parameter (`?`). A value such as `x' OR '1'='1` will be compared as data and match nothing.
- **Bounded answers:** `limit` will be at most 200, each string filter at most 256 characters.

Exit path: a PostgreSQL 16 reader with the same tables, or a client of `hub-mcp` over HTTP, can replace `src/lib/facts.ts` behind the same `HubApi` methods, or any backend that passes the contract tests can serve the two paths with `HUB_API_MODE=http`; the page and the OpenAPI paths will not change. Removing the view: delete `src/lib/facts.ts`, the two routes, the page and the menu entry; the graph stays with the agents.

## Acceptance criteria

Nothing in this table exists yet: each row is a requirement the implementing change must meet, and that change will add the test the row names.

1. Closed while sign-in is off, or `HUB_FACTS_DB` unset, empty or naming nothing: the reader will answer `available: false` with a reason and not throw. Test that will prove it: `tests/facts.test.ts` "answers available false while closed, unset, empty or naming no file".
2. A directory, a file that is not SQLite, and a graph missing a table or column will be errors that name the table or column and never the path. Test that will prove it: `tests/facts.test.ts` "refuses a directory, a non-SQLite file and a missing table or column, never naming the path".
3. The reader's connection will refuse `INSERT`, `UPDATE`, `DELETE`, `DROP` and `CREATE TEMP TABLE`, and the file's bytes will be unchanged after reads. Test that will prove it: `tests/facts.test.ts` "opens read-only: writes are refused and the file is unchanged".
4. G3: a fact superseded at T will be returned for a `valid_at` or `recorded_at` before T, its replacement after T, and with no time only the current fact. Test that will prove it: `tests/facts.test.ts` "G3: answers what held at valid_at as known at recorded_at".
5. G4: each fact will carry its joined evidence row, all six fields, and a fact whose evidence row is missing will never be returned. Test that will prove it: `tests/facts.test.ts` "G4: joins evidence and never returns a fact without its evidence row".
6. G5: `min_trust` will keep grades at or above it, the order will be by grade first, and an unknown grade will be refused. Test that will prove it: `tests/facts.test.ts` "G5: min_trust keeps grades at or above it, highest first".
7. `limit` 0, 201, `-1`, `1.5`, `5x` and an empty value will be refused; 1 and 200 will be accepted; `truncated` will be right on both sides of the limit. Test that will prove it: `tests/facts.test.ts` "limit is 1 to 200, digits only, and truncated is exact".
8. A time with no offset, a fraction of a second, a date only, or a date that does not exist will be refused; `+02:00` will be normalised to UTC. Test that will prove it: `tests/facts.test.ts` "times need whole seconds and an offset, and are normalised to UTC".
9. SQL-injection strings as `subject` or `predicate` will match nothing and change nothing. Test that will prove it: `tests/facts.test.ts` "SQL-injection strings match nothing and change nothing".
10. Unknown, repeated and empty parameters will be refused. Test that will prove it: `tests/facts.test.ts` "refuses unknown, repeated and empty parameters".
11. Stats will count entities, evidence, facts, active and superseded facts, and every grade. Test that will prove it: `tests/facts.test.ts` "stats count every row and every grade".
12. The routes will answer `400` with an error for a bad parameter, `500` without the path for a broken graph, and `200` otherwise. Test that will prove it: `tests/facts-route.test.ts`.
13. The page will show grade pills, evidence, the filter form, and the not-connected, refused and empty states. Test that will prove it: `tests/facts-page.test.ts`.
14. The menu will have a `Facts` link. Test that will prove it: `tests/nav.test.ts` "has the Facts link".
15. Only `src/lib/facts.ts` will import `node:sqlite`, pages will reach it only through `src/lib/hub.ts`, and no component will import `node:sqlite`. Test that will prove it: `tests/seam.test.ts`.
16. `/api/v1/facts` and `/api/v1/facts/stats` will be in `openapi/hub-api.yaml`, `GET` only, and the running app's answers and `400` errors will match it. Test that will prove it: `contract/openapi.test.ts`, `contract/facts.test.ts`.
17. The schema will reject an invented trust grade, a fact without evidence, `limit` 201, and `available: false` without a reason. Test that will prove it: `contract/mutation.test.ts` "rejects wrong fact answers".

## Not tested

- No deployed pod will have `HUB_FACTS_DB` set by the implementing change; the chart in the platform repository will not be changed, so the view will answer `available: false` there until a later platform change mounts a graph.
- Reading while the loader writes: the reader will see the last committed state, or fail with an error if SQLite reports the file busy; no test will run both at once.
- On Node 22 the first import of `node:sqlite` prints an experimental-feature warning (seen on `node:22.21.1-alpine`, the image's base, on 2026-12-01); the reader will use only `DatabaseSync` with `readOnly`, `exec`, `prepare` and `close`, which the tests will run.

## Not in this spec

Writing the graph, a PostgreSQL reader (it needs a driver, a new part under rule 6, and its own spec), and the platform change that mounts the graph into the pod.
