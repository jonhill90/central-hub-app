---
title: Build and test the web app
status: draft
kind: manual
trigger: before opening a pull request that touches services/web, or when CI's app or image job fails and you want to see it locally
runner: anyone with a checkout, the owner or an agent lane
outcome: the web app is installed from its lock, type-checked, unit-tested (with the PostgreSQL 16 cases), built, contract-tested and, with Docker, built and contract-tested as an image, the same checks as CI's app and image jobs
needs: Node 22 and npm; a throwaway PostgreSQL 16 server for step 4 (Docker is the simplest way); Docker for steps 7 and 8
private-values: []
files: [services/web/package.json, services/web/package-lock.json, services/web/Dockerfile, services/web/vitest.config.ts, services/web/vitest.contract.config.ts, .github/workflows/ci.yml]
last-tested: "2026-12-01, builder lane, steps 1 to 6 on a macOS checkout with Node 26 and a Homebrew PostgreSQL 16.16 server; steps 7 and 8 not run locally (no Docker daemon), CI's image job runs them on every pull request"
superseded-by:
---

# Build and test the web app

The web app is a Next.js app in `services/web/`. It builds and tests from that folder and reads no other service's files ([AGENTS.md](../../AGENTS.md) rule 9). Its settings, stores, image and API are in [the web app reference](../reference/web-app.md). These steps run the same checks as CI's `app` and `image` jobs ([`ci.yml`](../../.github/workflows/ci.yml)), in the same order.

## Before you start

- `node --version` prints `v22` (CI and the image use Node 22; a newer one has worked, but 22 is what is checked).
- Every command below runs in `services/web/`: `cd services/web`.
- Nothing here needs a secret. Sign-in is off by default (`HUB_AUTH=off`), so no identity provider is called.

## Steps

1. Install from the lock: `npm ci`.
   why: `npm ci` installs exactly what `package-lock.json` pins, the versions the component register lists ([AGENTS.md](../../AGENTS.md) rule 6), and fails if the lock and `package.json` disagree.
   expect: no error; a `node_modules/` folder.

2. Type-check: `npm run lint`.
   why: the lint script is `tsc --noEmit`, so a type error fails here before any test runs.
   ※ needs the packages from step 1.
   expect: no output, exit 0.

3. Run the unit tests: `npm test`.
   why: Vitest runs every file in `tests/`, among them the seam test that only `src/lib/catalog.ts` reads the catalog (`tests/seam.test.ts`). With no PostgreSQL server named, the facts reader's server cases are skipped.
   expect: every test file passes, with 5 tests skipped (the PostgreSQL cases).

4. Run the PostgreSQL 16 cases against a throwaway server.
   ```
   docker run -d --name hub-pg -e POSTGRES_PASSWORD=local-throwaway -p 127.0.0.1:5432:5432 docker.io/library/postgres:16.10-bookworm
   HUB_FACTS_TEST_DSN='postgresql://postgres@127.0.0.1:5432/postgres?sslmode=disable' PGPASSWORD=local-throwaway npm test
   ```
   why: the facts view's PostgreSQL reader ([spec 0015](../specs/0015-facts-postgres-reader.md)) is only proven against a real server. Each run makes and drops its own database and role, so use a server that holds nothing else. CI pins the same image by digest.
   ※ same tests as step 3, now with the skipped cases on.
   expect: every test passes and none is skipped. Remove the server afterwards: `docker rm -f hub-pg`.

5. Build: `npm run build`.
   why: `next build` with `output: standalone` writes the server the contract tests and the image both run.
   expect: the route list, then `.next/standalone/server.js`.

6. Run the contract tests against the built app.
   ```
   PORT=3000 HOSTNAME=127.0.0.1 node .next/standalone/server.js &
   HUB_API_URL=http://127.0.0.1:3000 npm run contract
   kill %1
   ```
   why: the contract suite in `contract/` checks the running API against `openapi/hub-api.yaml` over HTTP only, the test any replacement backend must pass ([D-0003](../decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md)).
   ※ needs the build from step 5.
   expect: every contract test passes.

7. Build the image: `docker build -t hub-app .`
   why: the build context is `services/web` with its own `Dockerfile`; the base image is pinned by digest ([spec 0004](../specs/0004-container-image-and-test.md)). Nothing is pushed: where the image is stored is open ([D-0004](../decisions/0004-where-the-app-image-is-stored.md)).
   expect: an image tagged `hub-app`.

8. Run the image read-only as a non-root user, and contract-test it.
   ```
   docker run -d --name hub --read-only --tmpfs /tmp -p 3000:3000 hub-app
   docker exec hub id -u
   HUB_API_URL=http://127.0.0.1:3000 npm run contract
   docker rm -f hub
   ```
   why: the image must serve the same API as the built app in step 6, with a read-only root and no root user.
   ※ the same contract suite as step 6; stop the server from step 6 first, as both use port 3000.
   expect: `id -u` prints a number other than `0`, and every contract test passes.

## Work on it locally

`npm run dev` serves the app at `http://localhost:3000` and reloads on change. It reads the catalog in `catalog/`; the notebook, work, systems and facts views stay closed while `HUB_AUTH` is not `oidc` ([the web app reference](../reference/web-app.md)).

## If it fails

- Step 1 fails on the lock: `package.json` changed without `package-lock.json`. Run `npm install` to update the lock, check any new part against [the component register](../standards/components.md), and commit both.
- Step 4 fails to connect: the server is not ready yet (wait for `docker logs hub-pg` to say it accepts connections), or port 5432 is taken by another server; use another host port and change it in `HUB_FACTS_TEST_DSN`.
- Step 6 or 8 fails with a refused connection: the server had not started yet; wait a second and run the contract step again.
- A failure in CI that you cannot reproduce here: compare Node versions first (step "Before you start").

## Afterwards

Nothing to record for a normal run. If you replayed every step on a fresh machine, a pull request may set `status: tested` and fill `last-tested`.

## Related

- [The web app reference](../reference/web-app.md): settings, stores, image and API.
- [D-0003](../decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md) (the contract), [D-0004](../decisions/0004-where-the-app-image-is-stored.md) (the image), [D-0009](../decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md) (the services layout).
- [Spec 0003](../specs/0003-api-contract-and-contract-tests.md), [spec 0004](../specs/0004-container-image-and-test.md), [spec 0015](../specs/0015-facts-postgres-reader.md).
