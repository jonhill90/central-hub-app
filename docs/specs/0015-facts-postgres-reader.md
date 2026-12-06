---
id: SPEC-0015
kind: spec
title: A read-only PostgreSQL 16 reader for the facts view
status: done
created: 2026-12-01
updated: 2026-12-06
accepted-evidence: "PR #11, commit 1eb814d"
done-evidence: "PR #12, commit 92eff4a"
---
# Spec 0015: a read-only PostgreSQL 16 reader for the facts view

## Context

The facts view (spec 0014) will be able to read the agents' fact graph from a PostgreSQL 16 database as well as from a SQLite file, behind the same two API paths, the same `HubApi.facts` methods and the same page. It will only read the database, never write it. This spec adds no code; the change that implements it will add the reader, the driver and the tests described here, and every "will" below is what that change must do.

### What and why

Spec 0014's reader opens one SQLite file named in `HUB_FACTS_DB`, and its exit path names "a PostgreSQL 16 reader with the same tables" as the replacement behind the same `HubApi` methods. The platform repository (`jonhill90/central-hub`) has since merged its fact graph PostgreSQL and delivery spec (`jonhill90/central-hub#1067`, "the platform spec" below), which plans a PostgreSQL 16 database for the graph in the platform's cluster, reachable only from `hub-mcp` and this app, and says: "The PostgreSQL reader for `central-hub-app` is that repository's own spec (0015); this spec names only what the platform gives its pod." This spec is that reader.

Nothing will change for a client: `GET /api/v1/facts` and `GET /api/v1/facts/stats` will keep the parameters, bounds, order, answer keys and errors of spec 0014 and `openapi/hub-api.yaml`, whichever store answers.

## Approach

### How the reader will be chosen

Nothing in this section exists yet; it is what the implementing change will build.

`src/lib/facts.ts` will keep spec 0014's parameter checks and choose the store on each call, in this order:

1. Parameters will be checked first, as today, so a bad one will answer `400` even while the view is closed.
2. Closed while `HUB_AUTH` is not `oidc` (`HUB_ALLOW_OPEN_DATA=yes` for tests): `{ "available": false, "reason": "..." }`, as today.
3. Both `HUB_FACTS_DSN` and `HUB_FACTS_DB` set and not empty: both paths will answer `500` with `{ "error": "set HUB_FACTS_DSN or HUB_FACTS_DB, not both" }`. The two are mutually exclusive, so a deploy will never be read from a store it did not mean.
4. Only `HUB_FACTS_DSN` set: the PostgreSQL reader below.
5. Only `HUB_FACTS_DB` set: spec 0014's SQLite reader, unchanged.
6. Neither set (or both empty): `available: false` with a reason naming both variables, so a deploy without a graph will keep working and say why.

`HUB_FACTS_DSN` will be a `postgresql://` (or `postgres://`) URI. The libpq key/value form (`host=... dbname=...`) will be refused with a `500`, because the chosen driver's parser reads only URIs: on 2026-12-01, `pg-connection-string` 2.14.1 (the version `pg` 8.23.1 installs) turned `host=db dbname=facts user=facts_reader` into a database of that whole name on host `base` `[measured locally]`. libpq, which `hub-mcp`'s driver uses, reads the same URI form, so the platform can give both pods a URI; its delivery change will need to give this app that form.

### The PostgreSQL reader

Nothing in this section exists yet; it is the contract the implementing change must meet.

The reader will be one new module, `src/lib/facts-pg.ts`, the only file in `src/` that will import `pg`. Each call will open one `pg` `Client`, run one read-only transaction and close the client in a `finally`, as spec 0014 opens and closes one SQLite connection per call. No pool will be kept.

#### Tables

The same three tables and columns as spec 0014 (`entities`, `evidence`, `facts`), in the connection's `current_schema()`, with times stored as ISO 8601 UTC text. Before each query, the reader will check `information_schema.columns` for that schema (with the table name as a bound parameter) and answer `500` naming the missing table or column, as spec 0014 does. Extra tables, columns and indexes will be ignored.

#### Read-only, and who enforces it

| Rule | Enforced by |
|---|---|
| The reader's role can only read the three tables | PostgreSQL: the platform's role `facts_reader` will have only `CONNECT`, `USAGE` on the schema and `SELECT` on `entities`, `evidence` and `facts`, with `TEMPORARY` revoked from `PUBLIC` (the platform spec's Track A). This app will grant nothing; the grant is the guard that holds even against a bug in this reader |
| Every session starts read-only | PostgreSQL, from two settings: the platform's `ALTER ROLE facts_reader SET default_transaction_read_only = on`, and the reader's own `options: '-c default_transaction_read_only=on'` sent at connect |
| Each call's transaction is read-only | PostgreSQL: the reader will open every transaction with `BEGIN READ ONLY` and end it with `ROLLBACK`, so any write in it would be refused |
| No statement runs longer than 5 seconds | PostgreSQL: the reader's `statement_timeout: 5000` (sent at connect) and the platform's role setting; the reader will also set `connectionTimeoutMillis: 5000` so a connection attempt to an unreachable server will give up after 5 seconds |
| No caller-written SQL | the reader: one fixed statement per path, every caller value and every grade name passed as a bound parameter (`$1` to `$N`, each with an explicit cast such as `$1::text`), never joined into the SQL text. A value such as `x' OR '1'='1` will be compared as data and match nothing |
| The server is who it says it is | `pg` and Node's TLS: the DSN's `sslmode=verify-full` and `sslrootcert` (the CA file the platform mounts); the reader will not force a mode, the DSN will choose it, so local tests can use `sslmode=disable` against a throwaway server on loopback |
| No secret in the DSN | the reader: a DSN with a password in it will be refused with a `500` that names neither the DSN nor the password. The password will come from a libpq password file named in `PGPASSFILE` (the platform's delivery), read by the reader's own `password` function, which will take the first line whose host, port, database and user match (with `*` and `\:` as libpq reads them). `pg` 8.23.1's built-in `PGPASSFILE` lookup will not be used: it prints a notice that it is deprecated and "will be removed in pg@9.0" (read in its `lib/client.js` on 2026-12-01) |

#### The graph's three rules

- **G3, bi-temporal provenance.** Closing a replaced fact in both ranges, and never deleting it, is the loader's rule (the writer outside this repository). The reader will filter with exactly spec 0014's bounds: `valid_from <= valid_at AND (valid_to IS NULL OR valid_to > valid_at)`, and `recorded_at <= recorded_at AND (superseded_at IS NULL OR superseded_at > recorded_at)`, with `recorded_at` defaulted to now when neither time is given.
- **G4, evidence-required memory.** PostgreSQL enforces the schema's `REFERENCES` on every write, but the reader will not rely on the schema it is given: it will join each fact to its evidence with an `INNER JOIN`, so the API will never return a fact whose evidence row is missing; that join is what enforces G4 in this app. The stats path will count every fact row.
- **G5, trust grades.** PostgreSQL enforces the schema's `CHECK` on `facts.trust_grade` on every write. The reader will rank with the four grades only (`measured_live`, `sourced`, `inferred`, `not_tested`, highest first), so a row with any other grade would never be returned.

#### Same answers as the SQLite reader

- Order will be spec 0014's: trust grade, then `subject_id`, `predicate`, `valid_from`, `recorded_at`, `fact_id`. Every text comparison and sort will use `COLLATE "C"`, so order is byte order, as SQLite's default `BINARY` collation gives, whatever the database's own collation is.
- `limit` will apply after that order; the reader will fetch `limit + 1` rows to set `truncated`.
- NULLs will come back as `null`, never as empty strings. `COUNT(*)` comes back from `pg` as text (PostgreSQL's `bigint`), and the reader will turn each count into a number.

#### Errors that leak nothing

No `reason` or `error` will hold the DSN, the user, the password, the host, the port, the database name or a file path. A connection or query error will answer `500` with a fixed message, followed only by the error's code when it is a five-character SQLSTATE (such as `57014`, statement cancelled) or a Node code such as `ECONNREFUSED`; the driver's and the server's own message text will never be passed on, since both can name the host or the user.

### Seam and exit path

The seam will hold as `AGENTS.md` rule 5 and spec 0014 set it:

- Pages will still reach the graph only through `src/lib/hub.ts`; `HubApi.facts.query` and `HubApi.facts.stats` will not change, and `src/app/` and `src/components/` will not change.
- `src/lib/facts-pg.ts` will be imported only by `src/lib/facts.ts`, and it will not import `./facts` itself (that would make it a second importer of the reader under `tests/seam.test.ts`'s first rule).
- `openapi/hub-api.yaml` will not change; `contract/facts.test.ts` will pass unchanged against a running app.

Exit path (`AGENTS.md` rule 4):

- **The driver.** Replace `src/lib/facts-pg.ts` with another reader behind the same functions (another PostgreSQL client, or a `hub-mcp` client over HTTP); no route, OpenAPI path or page will change. Removing it: delete the module and `pg`, and unset `HUB_FACTS_DSN`; spec 0014's SQLite reader stays.
- **The data.** The platform spec's exit path moves the graph from PostgreSQL back to SQLite with NULLs kept: `psql -At -c "SELECT json_agg(t) FROM <table> t"` per table, then `json_each(readfile(...))` in the `sqlite3` shell (that spec marks the `psql` half `[not tested]`); `HUB_FACTS_DB` then names the file and this app reads it with spec 0014's reader. No CSV export, which would turn NULLs into empty strings.

### Driver: `pg` 8.23.1

Read from the npm registry (`npm view`) and GitHub's API on 2026-12-01 `[sourced]`, with a throwaway `npm install --ignore-scripts pg@8.23.1` outside this repository `[measured locally]`:

| Package | Version | Licence | Published | Note |
|---|---|---|---|---|
| `pg` | 8.23.1 | MIT (npm; GitHub `brianc/node-postgres`: MIT) | 2026-09-30, 62 days before 2026-12-01 | chosen |
| `postgres` | 4.2.0 | Unlicense | 2026-11-29, 2 days before | not chosen: fails rule 6's 14-day minimum |

`pg` 8.23.1 installs 14 packages in all, `pg` and 13 dependencies, each MIT or ISC and each published at least 14 days before 2026-12-01: `pg-cloudflare` 1.4.1 (optional), `pg-connection-string` 2.14.1, `pg-int8` 1.0.1 (ISC), `pg-pool` 3.14.0, `pg-protocol` 1.16.1, `pg-types` 2.2.0, `pgpass` 1.0.5, `postgres-array` 2.0.0, `postgres-bytea` 1.0.1, `postgres-date` 1.0.7, `postgres-interval` 1.2.0, `split2` 4.2.0 (ISC), `xtend` 4.0.2. `npm audit --omit=dev` on that install reported 0 vulnerabilities. `pg-native` is an optional peer and will not be installed.

This spec PR changes no package: the implementing change will add `pg` at exactly `8.23.1` to `package.json` and `package-lock.json`, add its row to `docs/standards/0001-components.md` (rule 6), and update `README.md` for `HUB_FACTS_DSN` (rule 8). For its tests it will also run the platform's `postgres:16.10-bookworm` image, pinned by digest, as a service in the CI `app` job, and add that row to the register.

## Acceptance criteria

Nothing in this table exists yet: each row is a requirement the implementing change must meet, and that change will add the test the row names. Rows marked "server" will run against a PostgreSQL 16 server named in `HUB_FACTS_TEST_DSN`; they will be skipped where it is unset, and CI's `app` job will set it.

1. Closed, or neither variable set: `available: false` with a reason, no throw; both set: `500` naming neither value. Test that will prove it: `tests/facts-pg.test.ts` "chooses the store: closed, neither, both, DSN or file".
2. A key/value DSN and a DSN with a password will be refused with a `500` that holds no part of the DSN. Test that will prove it: `tests/facts-pg.test.ts` "refuses a key/value DSN and a DSN with a password, echoing neither".
3. The `PGPASSFILE` lookup will match host, port, database and user, with `*` and `\:`, and take the first match. Test that will prove it: `tests/facts-pg.test.ts` "reads the password from PGPASSFILE as libpq does".
4. An unreachable server and a server error will answer `500` with a fixed message and only the code; the host, user and database will not appear. Test that will prove it: `tests/facts-pg.test.ts` "unreachable or failing server: 500 with only a code, no host, user or database".
5. (server) `INSERT`, `UPDATE`, `DELETE`, `DROP` and `CREATE TEMP TABLE` will be refused on the reader's connection, also after `SET default_transaction_read_only = off` inside its `BEGIN READ ONLY`. Test that will prove it: `tests/facts-pg.test.ts` "server: the reader's transaction refuses every write".
6. (server) A statement over 5 seconds (`pg_sleep(6)` on the reader's connection options) will be cancelled with `57014`. Test that will prove it: `tests/facts-pg.test.ts` "server: statement_timeout cancels after 5 seconds".
7. (server) For the same fixture as `tests/facts-fixture.ts`, both paths will give the same answers from PostgreSQL as from SQLite: G3 bounds, G4 join (the fixture's PostgreSQL tables made without `REFERENCES`, so an orphan fact exists and is never returned), G5 filter and order, `limit`, `truncated`, NULLs and stats. Test that will prove it: `tests/facts-pg.test.ts` "server: answers equal the SQLite reader's for the same fixture".
8. (server) SQL-injection strings as `subject` or `predicate` will match nothing and change nothing. Test that will prove it: `tests/facts-pg.test.ts` "server: SQL-injection strings match nothing and change nothing".
9. (server) A missing table or column will be a `500` naming it. Test that will prove it: `tests/facts-pg.test.ts` "server: names a missing table or column".
10. Only `src/lib/facts-pg.ts` will import `pg`; only `src/lib/facts.ts` will import `./facts-pg`; nothing in `src/app/` or `src/components/` will import a database driver. Test that will prove it: `tests/seam.test.ts` "only src/lib/facts-pg.ts imports pg, and only facts.ts imports it".
11. CI's `app` job will run the PostgreSQL service by digest and set `HUB_FACTS_TEST_DSN`, so the server rows cannot be skipped there. Test that will prove it: `tests/workflows.test.ts` "the app job runs PostgreSQL 16 by digest and sets HUB_FACTS_TEST_DSN".
12. The two paths will still match `openapi/hub-api.yaml`. Test that will prove it: `contract/facts.test.ts` "answer 200 with a state valid against the schema (facts, or available false and why)", unchanged.
13. With neither variable set, the reason will name both `HUB_FACTS_DSN` and `HUB_FACTS_DB` (spec 0014's case "answers available false while closed, unset, empty or naming no file" in `tests/facts.test.ts` will expect the new reason; its other cases will pass unchanged). Test that will prove it: `tests/facts-pg.test.ts` "with neither variable set, the reason names HUB_FACTS_DSN and HUB_FACTS_DB".

## Not tested

- Nothing here has run: no reader, driver install in this repository, CI service or test exists until the implementing change.
- No PostgreSQL 16 server has run the graph's schema with the platform's role and grants; rows 5 and 6 will use a test-only role made by the test with the same settings.
- `sslmode=verify-full` against the platform's CA will be proved only in the platform's cluster, after the platform's delivery change `[not tested]`.
- Whether `next build`'s standalone output carries `pg` and its dependencies without a bundler change will be shown by the implementing change's `npm run build` and the `image` job `[not tested]`.
- No deployed pod will have `HUB_FACTS_DSN` set by the implementing change; the platform's database waits for the platform's Phase 4B disk and the owner's go for its secrets, so the view will keep answering `available: false` there.

## Not in this spec

Writing the graph, the platform's database, its roles, secrets and network policy (the platform spec), and a `hub-mcp` client in place of either reader.
