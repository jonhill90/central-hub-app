---
id: REF-web-app
kind: reference
title: The web app (`services/web`)
status: accepted
created: 2026-11-19
updated: 2026-12-03
---
# The web app (`services/web`)

What the web app reads, its settings, its image and its API contract. Paths in this page are relative to `services/web/`, and every command runs there.

The app shows the Central Hub lab as a map: **areas** (home lab, VPS apps, notebook and library, workshop, Azure parked) and the **rooms** inside them. The side menu and every page are built from catalog files in `catalog/`, so adding a room is a file change, not a code change. It is a plain web UI from standard parts, not a game.

## What it reads and does (disclosure)

| It does | It does not |
|---|---|
| Read `catalog/areas.yaml` and `catalog/rooms/*.yaml` from disk, in one module (`src/lib/catalog.ts`) |
| Read agent sheets from `catalog/agents/*.md` (YAML on top, notes below) in one module (`src/lib/agents.ts`), and show them read-only at `/agents`; a sheet with a secret-looking key or value is rejected | Edit a sheet (pickers and saving are later specs) |
| Read a notebook checkout (a folder of markdown notes) from `HUB_NOTEBOOK_DIR`, in one module (`src/lib/notebook.ts`), and show it at `/notebook`: folders, notes, links between notes, search. Read-only; no file is written; a path that leaves the folder, a dot folder or a non-note is refused. Raw HTML in a note is shown as text and a `javascript:` link is dropped | Show notebook files other than notes, fetch the notebook from the network, or edit a note. With `HUB_NOTEBOOK_DIR` unset it says no notebook is connected, and with `HUB_AUTH` not `oidc` it stays closed (the notebook is private) |
| Read the work graph file named by `HUB_WORK_FILE` (a `.json` path inside the notebook checkout in `HUB_NOTEBOOK_DIR`), in one module (`src/lib/work.ts`), and show it at `/work` with its age: open tasks, owners, stuck work. Read-only; closed while `HUB_AUTH` is not `oidc` | Build the graph, change a task, wake a thread, or read any other notebook file in that module |
| Read a Proxmox snapshot file (`proxmox.json` in `HUB_FEED_DIR`), in one module (`src/lib/systems.ts`), and show it at `/systems` with its age, and say "Partial list (dev token)" when the snapshot's `source` is `proxmox-dev`, a list that shows only the dev VMs. Closed while `HUB_AUTH` is not `oidc` | Call Proxmox or any system, or change one |
| Read the agents' fact graph, a SQLite file named by `HUB_FACTS_DB` (`src/lib/facts.ts`, with Node's built-in `node:sqlite`, opened read-only) or a PostgreSQL 16 database named by `HUB_FACTS_DSN` (`src/lib/facts-pg.ts`, with `pg`, in a read-only transaction; spec 0015), and show it at `/facts` and `/api/v1/facts`: each fact with its trust grade, its valid and recorded times and its evidence, filtered by subject, predicate, `valid_at`, `recorded_at`, lowest grade and limit (spec 0014). Closed while `HUB_AUTH` is not `oidc` | Write, supersede or delete a fact, or return a fact whose evidence row is missing. Show any part of the DSN, the password or a path in an error. With neither variable set, or `HUB_FACTS_DB` naming no file, it says no graph is there; with both set it refuses |
| Read loop-engine's runs from schema `loop` (`loop.runs`, `loop.steps`, `loop.events`) in the PostgreSQL 16 database named by `HUB_FACTS_DSN` (`src/lib/runs.ts` and `src/lib/runs-pg.ts`, through the facts view's read-only connection; spec 0022), and show them at `/runs`, `/runs/<runId>`, `/api/v1/runs` and `/api/v1/runs/{runId}`: each run's status, final node, token totals, times and receipt sha256, filtered by status, and one run's steps, verdicts and events. Closed while `HUB_AUTH` is not `oidc` | Steer, answer, resume or cancel a run, or show a step's output, an event's body or a steer message. Show any part of the DSN in an answer. Until schema `loop` is there and granted, or with `HUB_FACTS_DSN` unset, it answers `available: false` with `loop_schema_unavailable` |
| With `HUB_LOOP=on` and `HUB_AUTH=oidc`, read the notebook's task notes every 2 minutes and wake a project's pickup worker through its API trigger at `api.anthropic.com`, with a token read from files the platform mounts (spec 0013). Writes one memory file in `HUB_LOOP_STATE_DIR`. Off by default | Print or keep a token, wake anything with the setting off, or wake a project more than 12 times in 24 hours |
| Show every record's status as `not connected` or `parked`, never a guessed value | Call a backend or a database server, except the facts and runs views' PostgreSQL server when `HUB_FACTS_DSN` names one (read-only, one connection per call). With `HUB_AUTH=off` (the default) it calls nothing; with `HUB_AUTH=oidc` it calls the identity provider's token and key addresses, and only while someone signs in |
| Serve pages from one container (`output: standalone`) | Hold a secret, a hostname or a private network name; sign-in reads them at run time from files the platform mounts |
| With `HUB_AUTH=oidc`, ask visitors to sign in with an OpenID Connect provider and keep a signed, HttpOnly cookie (`hub_session`, 8 hours) and, while signing in, `hub_login` (10 minutes). It stores nothing on disk | Keep a user list, a password or a token of its own |

## Sign-in (optional, off by default)

`HUB_AUTH=oidc` makes every page and `/api/v1/*` call need a session, except `/auth/*`, `/api/v1/health` and Next's static files. Visitors without one go to the identity provider (authorization code flow with PKCE S256), and come back to `/auth/callback`; the app checks the ID token's signature (RS256), issuer, audience, expiry and nonce. If it is on and anything is missing, the app answers 503 to everything and never falls back to open. `/auth/logout` ends the session and the provider's.

| Setting | Meaning |
|---|---|
| `HUB_AUTH` | `off` (default) or `oidc` |
| `HUB_OIDC_DIR` | A folder with three files: `issuer` (the realm address, https), `client-secret` and `public-urls` (the https origins the app is served on, one per line). Default `/var/run/hub/oidc` |
| `HUB_OIDC_CLIENT_ID` | Default `central-hub-app` |
| `HUB_OIDC_INTERNAL_URL` | Where the app itself calls the token and key addresses, when it reaches the provider by another route than the browser does. Default: the issuer |
| `HUB_OIDC_ALLOWED_GROUPS` | Comma list; empty means any account of the realm. Matches the `groups` claim |

Spec: [0007](../specs/0007-sign-in-with-openid-connect.md).

## The facts view's store

The facts view (`/facts`, `/api/v1/facts`) reads one of two stores, never both, and only while sign-in is on ([spec 0014](../specs/0014-facts-view.md), [spec 0015](../specs/0015-facts-postgres-reader.md)):

| Setting | Meaning |
|---|---|
| `HUB_FACTS_DB` | Path of a SQLite file with the graph's `entities`, `evidence` and `facts` tables |
| `HUB_FACTS_DSN` | A `postgresql://` or `postgres://` URI for a PostgreSQL 16 database with those tables in the login's current schema, for example `postgresql://facts_reader@db.example:5432/facts?sslmode=verify-full&sslrootcert=/path/to/ca.crt`. The key/value form (`host=... dbname=...`) is refused, and so is a URI with a password in it or with `options` or `statement_timeout`, which the reader sets itself |
| `PGPASSFILE` | The libpq password file the PostgreSQL reader takes the password from: the first `host:port:database:user:password` line that matches, with `*` and `\:` as libpq reads them |

Setting both `HUB_FACTS_DB` and `HUB_FACTS_DSN` answers 500; setting neither answers `available: false`. The PostgreSQL reader opens one connection per call with `default_transaction_read_only=on` and a 5 second statement and connect timeout, runs one `BEGIN READ ONLY` transaction and rolls it back. Give it a role that can only read the three tables.

## The runs view's store

The runs view (`/runs`, `/api/v1/runs`, [spec 0022](../specs/0022-loop-runs-view.md)) reads loop-engine's schema `loop` from the same `HUB_FACTS_DSN` and `PGPASSFILE`, with the same read-only connection, and only while sign-in is on. `HUB_FACTS_DB` is not read for runs. Give the login `USAGE` on schema `loop` and `SELECT` on `loop.runs`, `loop.steps` and `loop.events`, nothing more. Without `HUB_FACTS_DSN`, without schema `loop` (SQLSTATE `42P01` or `3F000`) or without that grant (`42501`), both paths answer `200` with `{ "available": false, "reason": "loop_schema_unavailable", "detail": "..." }`; any other failure is a `500` naming only a code.

`tests/facts-pg.test.ts` and `tests/runs-pg.test.ts` have server cases that run only with `HUB_FACTS_TEST_DSN` set to an admin login of a throwaway PostgreSQL 16 server; each run makes and drops its own database and role. CI's `app` job runs one as a service:

```
HUB_FACTS_TEST_DSN='postgresql://postgres@127.0.0.1:5432/postgres?sslmode=disable' PGPASSWORD=... npm test
```

## The container image

```
docker build -t hub-app .
docker run --read-only --tmpfs /tmp -p 3000:3000 hub-app
```

The build context is `services/web` (the folder these commands run in) and holds its own `Dockerfile` and `.dockerignore`. CI builds and tests this image on every pull request (the `image` job). Nothing is pushed anywhere yet: where the image is stored is open ([decision 0004](../decisions/0004-where-the-app-image-is-stored.md)).

## The API and its contract

Pages get data through one client, `src/lib/hub.ts`. It has a `local` mode (default) and an `http` mode (`HUB_API_MODE=http`, `HUB_API_URL=...`). The API is read-only and described in `openapi/hub-api.yaml` (`/api/v1/catalog`, `/api/v1/agents`, the notebook, systems and work paths, `/api/v1/facts` with `/api/v1/facts/stats`, and `/api/v1/runs` with `/api/v1/runs/{runId}`). A replacement backend is acceptable when it passes the contract tests against its URL:

```
HUB_API_URL=http://127.0.0.1:3000 npm run contract
```

## Swappable parts

Each part has an exit path; see the [PRD](../PRD.md) and the [component register](../standards/components.md).
