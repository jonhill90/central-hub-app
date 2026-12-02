---
title: Build and test the web app
status: draft
kind: manual
trigger: before opening a pull request that touches services/web, or when CI's app or image job fails and you want to see it locally
runner: anyone with a checkout, the owner or an agent lane
outcome: the web app is installed from its lock, audited, type-checked, unit-tested (with the PostgreSQL 16 cases), built, contract-tested, checked for sign-in and its menu and, with Docker, built and contract-tested as an image, the same checks as CI's app and image jobs
needs: Node 22 and npm; a throwaway PostgreSQL 16 server for step 5 (Docker is the simplest way); Docker for steps 10 and 11
private-values: []
files: [services/web/package.json, services/web/package-lock.json, services/web/Dockerfile, services/web/vitest.config.ts, services/web/vitest.contract.config.ts, .github/workflows/ci.yml]
last-tested: "2026-12-01, builder lane, steps 1 to 9 on a macOS checkout with Node 26 and a Homebrew PostgreSQL 16.16 server; steps 10 and 11 not run locally (no Docker daemon), CI's image job runs them on every pull request"
superseded-by:
---

# Build and test the web app

The web app is a Next.js app in `services/web/`. It builds and tests from that folder and reads no other service's files ([AGENTS.md](../../AGENTS.md) rule 9). Its settings, stores, image and API are in [the web app reference](../reference/web-app.md). Steps 1 to 9 are the checks of CI's `app` job and steps 10 and 11 those of its `image` job ([`ci.yml`](../../.github/workflows/ci.yml)), in the same order; `ci.yml` stays the full list, with a few more sign-in cases than step 8 shows.

## Before you start

- `node --version` prints `v22` (CI and the image use Node 22; a newer one has worked, but 22 is what is checked).
- Every command below runs in `services/web/`: `cd services/web`.
- Nothing here needs a secret. Sign-in is off by default (`HUB_AUTH=off`); step 8 turns it on with made-up values and never reaches a provider.

## Steps

1. Install from the lock: `npm ci`.
   why: `npm ci` installs exactly what `package-lock.json` pins, the versions the component register lists ([AGENTS.md](../../AGENTS.md) rule 6), and fails if the lock and `package.json` disagree.
   expect: no error; a `node_modules/` folder.

2. Audit what ships: `npm audit --omit=dev`.
   why: the runtime packages are what the app serves with; a known vulnerability in one fails CI here, before any test.
   ※ reads the lock installed in step 1.
   expect: `found 0 vulnerabilities`.

3. Type-check: `npm run lint`.
   why: the lint script is `tsc --noEmit`, so a type error fails here before any test runs.
   ※ needs the packages from step 1.
   expect: no output, exit 0.

4. Run the unit tests: `npm test`.
   why: Vitest runs every file in `tests/`, among them the seam test that only `src/lib/catalog.ts` reads the catalog (`tests/seam.test.ts`). With no PostgreSQL server named, the facts reader's server cases are skipped.
   expect: every test file passes, with 5 tests skipped (the PostgreSQL cases).

5. Run the PostgreSQL 16 cases against a throwaway server.
   ```
   docker run -d --name hub-pg -e POSTGRES_PASSWORD=local-throwaway -p 127.0.0.1:5432:5432 docker.io/library/postgres:16.10-bookworm
   HUB_FACTS_TEST_DSN='postgresql://postgres@127.0.0.1:5432/postgres?sslmode=disable' PGPASSWORD=local-throwaway npm test
   ```
   why: the facts view's PostgreSQL reader ([spec 0015](../specs/0015-facts-postgres-reader.md)) is only proven against a real server. Each run makes and drops its own database and role, so use a server that holds nothing else. CI pins the same image by digest.
   ※ same tests as step 4, now with the skipped cases on.
   expect: every test passes and none is skipped. Remove the server afterwards: `docker rm -f hub-pg`.

6. Build: `npm run build`.
   why: `next build` with `output: standalone` writes the server that steps 7 to 9 and the image all run.
   expect: the route list, then `.next/standalone/server.js`.

7. Run the contract tests against the built app.
   ```
   PORT=3000 HOSTNAME=127.0.0.1 node .next/standalone/server.js &
   HUB_API_URL=http://127.0.0.1:3000 npm run contract
   kill %1
   ```
   why: the contract suite in `contract/` checks the running API against `openapi/hub-api.yaml` over HTTP only, the test any replacement backend must pass ([D-0003](../decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md)).
   ※ needs the build from step 6.
   expect: every contract test passes.

8. Check that the built app enforces sign-in.
   ```
   d=$(mktemp -d)
   printf '%s' https://sso.example.com/realms/lab > "$d/issuer"
   printf '%s' local-test-secret > "$d/client-secret"
   printf '%s\n' https://hub.example.com > "$d/public-urls"
   PORT=3002 HOSTNAME=127.0.0.1 HUB_AUTH=oidc HUB_OIDC_DIR="$d" node .next/standalone/server.js &
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3002/api/v1/health
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3002/api/v1/catalog
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3002/
   kill %1; rm -rf "$d"
   ```
   why: with `HUB_AUTH=oidc` every page and API call needs a session except the health check ([spec 0007](../specs/0007-sign-in-with-openid-connect.md), [D-0005](../decisions/0005-sign-in-without-an-auth-library.md)). The provider settings here are made up; nothing calls them until someone signs in. CI also checks the login redirect, that the login cookie does not open the app, and that a missing settings folder answers 503.
   ※ the same build as step 7.
   expect: `200`, `401`, `307` (the home page redirects to sign-in).

9. Check that the side menu is plain links.
   ```
   PORT=3001 HOSTNAME=127.0.0.1 node .next/standalone/server.js &
   n=$(curl -sf http://127.0.0.1:3001/ | grep -o '<nav id="side".*</nav>' | grep -o '<a ' | wc -l)
   kill %1
   echo "menu links: $n"; test "$n" -ge 15
   ```
   why: the menu must work without scripts, so it has to be in the server's HTML as links ([spec 0006](../specs/0006-menu-groups-phone-drawer-and-command-palette.md)).
   expect: `menu links:` and a number of 15 or more; the `test` fails below 15.

10. Build the image: `docker build -t hub-app .`
    why: the build context is `services/web` with its own `Dockerfile`; the base image is pinned by digest ([spec 0004](../specs/0004-container-image-and-test.md)). Nothing is pushed: where the image is stored is open ([D-0004](../decisions/0004-where-the-app-image-is-stored.md)).
    expect: an image tagged `hub-app`.

11. Run the image read-only as a non-root user, contract-test it, and scan what it ships.
    ```
    docker run -d --name hub --read-only --tmpfs /tmp -p 3000:3000 hub-app
    test "$(docker exec hub id -u)" != "0" && echo non-root
    HUB_API_URL=http://127.0.0.1:3000 npm run contract
    t=$(mktemp -d); docker cp hub:/app "$t/"
    grep -RIEn --exclude-dir=node_modules '(BEGIN [A-Z ]*PRIVATE KEY|ts\.net|100\.[0-9]+\.[0-9]+\.[0-9]+|10\.[0-9]+\.[0-9]+\.[0-9]+)' "$t" || echo "no private-looking text"
    rm -rf "$t"; docker rm -f hub
    ```
    why: the image must serve the same API as the built app in step 7, with a read-only root and no root user, and the public repository's rule against keys and private addresses ([AGENTS.md](../../AGENTS.md) rule 3) holds for the app's own files in the image too (library code under `node_modules` is left out).
    ※ the same contract suite as step 7; stop the server from step 7 first, as both use port 3000.
    expect: `non-root` (the `test` fails if the user is root), every contract test passes, and `no private-looking text`; any line the `grep` prints is a finding to fix before merging.

## Work on it locally

`npm run dev` serves the app at `http://localhost:3000` and reloads on change. It reads the catalog in `catalog/`; the notebook, work, systems and facts views stay closed while `HUB_AUTH` is not `oidc` ([the web app reference](../reference/web-app.md)).

## If it fails

- Step 1 fails on the lock: `package.json` changed without `package-lock.json`. Run `npm install` to update the lock, check any new part against [the component register](../standards/components.md), and commit both.
- Step 2 reports a vulnerability: move the package to a fixed version that is at least 14 days old ([AGENTS.md](../../AGENTS.md) rule 6), or tell the owner if there is none.
- Step 5 fails to connect: the server is not ready yet (wait for `docker logs hub-pg` to say it accepts connections), or port 5432 is taken by another server; use another host port and change it in `HUB_FACTS_TEST_DSN`.
- Step 7, 8, 9 or 11 fails with a refused connection or `000`: the server had not started yet; wait a second and run the check again.
- A failure in CI that you cannot reproduce here: compare Node versions first (step "Before you start").

## Afterwards

Nothing to record for a normal run. If you replayed every step on a fresh machine, a pull request may set `status: tested` and fill `last-tested`.

## Related

- [The web app reference](../reference/web-app.md): settings, stores, image and API.
- [D-0003](../decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md) (the contract), [D-0004](../decisions/0004-where-the-app-image-is-stored.md) (the image), [D-0005](../decisions/0005-sign-in-without-an-auth-library.md) (sign-in), [D-0009](../decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md) (the services layout).
- [Spec 0003](../specs/0003-api-contract-and-contract-tests.md), [spec 0004](../specs/0004-container-image-and-test.md), [spec 0006](../specs/0006-menu-groups-phone-drawer-and-command-palette.md), [spec 0007](../specs/0007-sign-in-with-openid-connect.md), [spec 0015](../specs/0015-facts-postgres-reader.md).
