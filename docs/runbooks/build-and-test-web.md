---
id: RB-build-and-test-web
kind: runbook
title: Build and test the web app
status: draft
created: 2026-12-01
updated: 2026-12-23
mode: manual
trigger: before opening a pull request that touches services/web, or when CI's app or image job fails and you want to see it locally
runner: anyone with a checkout, the owner or an agent lane
outcome: the web app is installed from its lock, audited, type-checked, unit-tested (with the PostgreSQL 16 cases), built, contract-tested, checked for sign-in and its menu and, with Docker, built and contract-tested as an image, the same checks as CI's app and image jobs
needs: Node 22 and npm; Docker for step 5's throwaway PostgreSQL 16 server and for steps 10 and 11
private-values: []
files: [services/web/package.json, services/web/package-lock.json, services/web/Dockerfile, services/web/vitest.config.ts, services/web/vitest.contract.config.ts, .github/workflows/ci.yml]
last-tested: "2026-12-06, builder lane (spec 0050), steps 3, 4, 6, 7 and 9 (606 tests, none skipped, against a throwaway en_US.UTF-8 PostgreSQL 16.16 server in HUB_FACTS_TEST_DSN; 60 contract tests and `menu links: 15` against the built app, on a free port as 3000 was taken) on a macOS checkout with Node 26; before that, 2026-12-05, builder lane (spec 0041), steps 1, 3, 4 and 5 together (415 tests, none skipped, against a throwaway en_US.UTF-8 PostgreSQL 16.16 server in HUB_FACTS_TEST_DSN; 48 contract tests against the built app) on a macOS checkout with Node 26; before that, 2026-12-05, builder lane (spec 0039), steps 1, 3, 4 and 5 together (378 tests, none skipped, against a throwaway PostgreSQL 16.16 server in HUB_FACTS_TEST_DSN; 48 contract tests against the built app) and step 8's task board checks on a macOS checkout with Node 26; before that, 2026-12-05, builder lane (spec 0038), steps 1, 3, 4 and 5 together (360 tests, none skipped, against a throwaway UTF-8 PostgreSQL 16.16 server in HUB_FACTS_TEST_DSN; 44 contract tests against the built app); before that, 2026-12-04, builder lane (spec 0035), steps 1, 3, 4 and 5 together (293 tests, none skipped, against a throwaway UTF-8 PostgreSQL 16.16 cluster in HUB_FACTS_TEST_DSN), 6, 7 (40 contract tests) and step 8's workbench checks on a macOS checkout with Node 26; earlier, builder lane (spec 0030), steps 3, 4, 6 and 7 on a macOS checkout with Node 26; earlier on 2026-12-04, steps 3, 4, 5 (against a throwaway Homebrew PostgreSQL 16.16 cluster in place of the container), 6, 7 and 8 on a macOS checkout with Node 26; 2026-12-01, builder lane, steps 1 to 9 on a macOS checkout with Node 26; step 5's tests ran against a Homebrew PostgreSQL 16.16 server in place of the container, with a stand-in for docker; steps 10 and 11 ran only with a stand-in for docker (no Docker daemon), and CI's image job runs them for real on every pull request"
superseded-by:
---

# Build and test the web app

The web app is a Next.js app in `services/web/`. It builds and tests from that folder and reads no other service's files ([AGENTS.md](../../AGENTS.md) rule 9). Its settings, stores, image and API are in [the web app reference](../reference/web-app.md). Steps 1 to 9 are the checks of CI's `app` job and steps 10 and 11 those of its `image` job ([`ci.yml`](../../.github/workflows/ci.yml)), in the same order.

Every step with more than one command is one block in a subshell with `set -e`: the block stops at the first failed check, prints why, stops or removes what it started, and ends with an `ok` line only when every check passed. Paste each block whole.

## Prerequisites

- `node --version` prints `v22` (CI and the image use Node 22; a newer one has worked, but 22 is what is checked).
- Every command below runs in `services/web/`: `cd services/web`.
- Host ports 3000 to 3004 are free, and 5432 too for step 5 (`lsof -iTCP:5432 -sTCP:LISTEN` prints nothing), or change the port in that block.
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
   why: Vitest runs every file in `tests/`, among them the seam test that only `src/lib/catalog.ts` reads the catalog (`tests/seam.test.ts`), the loop control tests, which start their own loopback mock of loop-engine (`tests/loop-control.test.ts`, [spec 0025](../specs/0025-web-loop-control-actions.md); `tests/loop-graphs.test.ts`, [spec 0026](../specs/0026-loop-graph-catalog-and-discovery.md), with spec 0029's one-graph route; `tests/runs-cockpit.test.ts`, [spec 0029](../specs/0029-command-center-runs-cockpit-and-profile.md)), the workbench and UI suites (`tests/workbench-ui.test.ts`, `tests/vault-workspace.test.ts`, `tests/capability-registry.test.ts`, `tests/vps-visibility.test.ts`), and the `/signals?view=graph` Execution Graph DAG and persistence suites (`tests/execution-graph.test.ts`, `tests/signals-radar.test.ts`). `tests/harness.test.ts` checks `/harness`'s copy of the API's operations, `src/lib/api-surface.ts`, against `openapi/hub-api.yaml` (`105` operations, [spec 0030](../specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md)). The graph layout's tests draw this app's own copy of the nineteen bundled loop graphs in `tests/fixtures/loop-graphs/` and `src/lib/bundled-graphs.json`; CI's `docs` job checks them against `services/loop-engine/graphs/`. With no PostgreSQL server named, the facts and runs readers' server cases are skipped.
   expect: every test file passes, with the PostgreSQL server cases skipped when `HUB_FACTS_TEST_DSN` is unset.

5. Run the PostgreSQL 16 cases against a throwaway server.
   ```
   (
     set -e
     n=hub-pg-$$
     trap 'docker rm -f "$n" >/dev/null 2>&1' EXIT
     docker run -d --name "$n" -e POSTGRES_PASSWORD=local-throwaway -p 127.0.0.1:5432:5432 docker.io/library/postgres:16.10-bookworm >/dev/null
     for i in $(seq 30); do docker exec "$n" pg_isready -h 127.0.0.1 -U postgres -q && break; sleep 1; done
     docker exec "$n" pg_isready -h 127.0.0.1 -U postgres
     HUB_FACTS_TEST_DSN='postgresql://postgres@127.0.0.1:5432/postgres?sslmode=disable' PGPASSWORD=local-throwaway npm test
     echo "postgres ok"
   )
   ```
   why: the facts view's PostgreSQL reader ([spec 0015](../specs/0015-facts-postgres-reader.md)) is only proven against a real server. Each run makes and drops its own database and role, so the server is a container made for this block, named for this run (`hub-pg-<shell pid>`) so no other container is touched, and removed when the block ends, pass or fail, even if `docker run` itself fails. The readiness check uses TCP, which the image opens only once its first-start setup is done. CI pins the same image by digest.
   ※ same tests as step 4, now with the skipped cases on.
   expect: every test passes and none is skipped, then `postgres ok`; the container is gone either way.

6. Build: `npm run build`.
   why: `next build` with `output: standalone` writes the server that steps 7 to 9 and the image all run.
   expect: the route list, then `.next/standalone/server.js`.

7. Run the contract tests against the built app.
   ```
   (
     set -e
     pid=""
     trap 'kill $pid 2>/dev/null' EXIT
     PORT=3000 HOSTNAME=127.0.0.1 node .next/standalone/server.js & pid=$!
     for i in 1 2 3 4 5 6 7 8 9 10; do curl -sf http://127.0.0.1:3000/api/v1/catalog >/dev/null && break; sleep 1; done
     HUB_API_URL=http://127.0.0.1:3000 npm run contract
     echo "contract ok"
   )
   ```
   why: the contract suite in `contract/` checks the running API against `openapi/hub-api.yaml` over HTTP only, the test any replacement backend must pass ([central-hub-app D-0003](../decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md)).
   ※ needs the build from step 6.
   expect: every contract test passes, then `contract ok`.

8. Check that the built app enforces sign-in, with the same checks as CI's step "Sign-in is enforced by the built app".
   ```
   (
     set -e
     d=""; pid=""; pid2=""; pid3=""
     trap 'kill $pid $pid2 $pid3 2>/dev/null; [ -z "$d" ] || rm -rf "$d"' EXIT
     d=$(mktemp -d)
     printf '%s' https://sso.example.com/realms/lab > "$d/issuer"
     printf '%s' local-test-secret > "$d/client-secret"
     printf '%s\n' https://hub.example.com > "$d/public-urls"
     PORT=3002 HOSTNAME=127.0.0.1 HUB_AUTH=oidc HUB_OIDC_DIR="$d" node .next/standalone/server.js & pid=$!
     PORT=3003 HOSTNAME=127.0.0.1 HUB_AUTH=oidc HUB_OIDC_DIR=/nonexistent node .next/standalone/server.js & pid2=$!
     PORT=3004 HOSTNAME=127.0.0.1 HUB_AUTH=oidc HUB_OIDC_DIR="$d" LOOP_ENGINE_API_URL=http://127.0.0.1:9 node .next/standalone/server.js & pid3=$!
     for i in 1 2 3 4 5 6 7 8 9 10; do curl -s -o /dev/null http://127.0.0.1:3002/api/v1/health && curl -s -o /dev/null http://127.0.0.1:3003/api/v1/health && curl -s -o /dev/null http://127.0.0.1:3004/api/v1/health && break; sleep 1; done
     code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
     check() { [ "$1" = "$2" ] || { echo "FAIL: $3 answered $1, expected $2"; exit 1; }; }
     check "$(code http://127.0.0.1:3002/api/v1/health)" 200 "health"
     check "$(code http://127.0.0.1:3002/api/v1/catalog)" 401 "catalog without a session"
     check "$(code http://127.0.0.1:3002/)" 307 "home without a session"
     for p in /api/v1/runs /api/v1/runs/run-1/steer /api/v1/runs/run-1/approve /api/v1/runs/run-1/resume; do
       check "$(code -X POST -H 'content-type: application/json' -H 'x-central-hub-action: 1' -d '{}' "http://127.0.0.1:3002$p")" 503 "POST $p with loop control off"
     done
     check "$(code http://127.0.0.1:3002/api/v1/runs/graphs)" 503 "GET the graph list with loop control off"
     check "$(code http://127.0.0.1:3002/api/v1/runs/graphs/supervised-lane-loop.json)" 503 "GET one graph with loop control off"
     check "$(code http://127.0.0.1:3002/api/v1/workbench/agents)" 503 "GET the workbench's agents with loop control off"
     check "$(code -X DELETE -H 'x-central-hub-action: 1' http://127.0.0.1:3002/api/v1/workbench/models/m1)" 503 "DELETE a workbench model with loop control off"
     check "$(code -X POST -H 'content-type: application/json' -H 'x-central-hub-action: 1' -d '{}' http://127.0.0.1:3002/api/v1/workbench/chat)" 503 "POST a chat turn with loop control off"
     check "$(code http://127.0.0.1:3002/api/v1/workbench/tasks)" 503 "GET the task board with loop control off"
     check "$(code -X POST -H 'content-type: application/json' -H 'x-central-hub-action: 1' -d '{}' http://127.0.0.1:3002/api/v1/workbench/tasks/t1/claim)" 503 "POST a claim with loop control off"
     check "$(code http://127.0.0.1:3002/profile)" 307 "profile without a session"
     curl -s -D - -o /dev/null -H 'Host: hub.example.com' http://127.0.0.1:3002/areas/x | grep -qi '^location: https://hub.example.com/auth/login?next=%2Fareas%2Fx'
     loc=$(curl -s -D - -o /dev/null http://127.0.0.1:3002/auth/login | tr -d '\r' | grep -i '^location:')
     echo "$loc" | grep -q 'https://sso.example.com/realms/lab/protocol/openid-connect/auth?'
     echo "$loc" | grep -q 'code_challenge_method=S256'
     echo "$loc" | grep -q 'redirect_uri=https%3A%2F%2Fhub.example.com%2Fauth%2Fcallback'
     lc=$(curl -s -D - -o /dev/null http://127.0.0.1:3002/auth/login | tr -d '\r' | sed -n 's/^[Ss]et-[Cc]ookie: hub_login=\([^;]*\);.*/\1/p')
     test -n "$lc"
     check "$(code -H "Cookie: hub_session=$lc" http://127.0.0.1:3002/api/v1/catalog)" 401 "catalog with the login cookie as a session"
     for p in /api/v1/runs /api/v1/runs/run-1/steer /api/v1/runs/run-1/approve /api/v1/runs/run-1/resume; do
       check "$(code -X POST -H 'content-type: application/json' -H 'x-central-hub-action: 1' -d '{}' "http://127.0.0.1:3004$p")" 401 "POST $p with loop control on, without a session"
     done
     check "$(code http://127.0.0.1:3004/api/v1/runs/graphs)" 401 "GET the graph list with loop control on, without a session"
     check "$(code http://127.0.0.1:3004/api/v1/runs/graphs/supervised-lane-loop.json)" 401 "GET one graph with loop control on, without a session"
     check "$(code http://127.0.0.1:3004/api/v1/workbench/agents)" 401 "GET the workbench's agents with loop control on, without a session"
     check "$(code -X POST -H 'content-type: application/json' -H 'x-central-hub-action: 1' -d '{}' http://127.0.0.1:3004/api/v1/workbench/providers/p/test)" 401 "POST a provider probe with loop control on, without a session"
     check "$(code -X POST -H 'content-type: application/json' -H 'x-central-hub-action: 1' -d '{}' http://127.0.0.1:3004/api/v1/workbench/chat)" 401 "POST a chat turn with loop control on, without a session"
     check "$(code http://127.0.0.1:3004/api/v1/workbench/tasks)" 401 "GET the task board with loop control on, without a session"
     check "$(code -X PATCH -H 'content-type: application/json' -H 'x-central-hub-action: 1' -d '{}' http://127.0.0.1:3004/api/v1/workbench/tasks/t1)" 401 "PATCH a task with loop control on, without a session"
     check "$(code http://127.0.0.1:3003/api/v1/health)" 200 "health with no settings"
     curl -sf http://127.0.0.1:3003/api/v1/health | grep -q 'not configured'
     check "$(code http://127.0.0.1:3003/)" 503 "home with no settings"
     check "$(code http://127.0.0.1:3003/api/v1/catalog)" 503 "catalog with no settings"
     echo "sign-in ok"
   )
   ```
   why: with `HUB_AUTH=oidc` every page and API call needs a session except the health check, the login goes to the provider with PKCE, the login cookie never opens the app, and missing settings close everything with 503 rather than falling back to open ([spec 0007](../specs/0007-sign-in-with-openid-connect.md), [central-hub-app D-0005](../decisions/0005-sign-in-without-an-auth-library.md)); the four loop control POSTs, the graph list's GET ([spec 0026](../specs/0026-loop-graph-catalog-and-discovery.md)) and one graph's GET ([spec 0029](../specs/0029-command-center-runs-cockpit-and-profile.md)) answer `503` while loop control is off and need a session once it is on (the server on port 3004 points it at a closed loopback port, so nothing is called; [spec 0025](../specs/0025-web-loop-control-actions.md)). The provider settings here are made up; nothing calls them until someone signs in.
   ※ the same build as step 7.
   expect: `sign-in ok`; otherwise a `FAIL:` line naming the check, or the block stops at the failed `grep`.

9. Check that the side menu is plain links.
   ```
   (
     set -e
     pid=""
     trap 'kill $pid 2>/dev/null' EXIT
     PORT=3001 HOSTNAME=127.0.0.1 node .next/standalone/server.js & pid=$!
     for i in 1 2 3 4 5 6 7 8 9 10; do curl -sf http://127.0.0.1:3001/ >/dev/null && break; sleep 1; done
     n=$(curl -sf http://127.0.0.1:3001/ | grep -o '<nav id="side".*</nav>' | grep -o '<a ' | wc -l)
     echo "menu links: $n"
     test "$n" -eq 4
     echo "menu ok"
   )
   ```
   why: the menu must work without scripts, so it has to be in the server's HTML as links ([spec 0006](../specs/0006-menu-groups-phone-drawer-and-command-palette.md)). Since design spec fnv1a-7e19f85e 1A (`src/lib/design-spec.json`, workspace doc schemaVersion 6) the server renders the four pinned links (Home, Chat, Runs, Agents) open and the Build, Operate and System drawers closed; CI's `Menu is plain links without scripts` step checks the same count.
   expect: `menu links: 4`, then `menu ok`.

10. Build the image: `docker build -t hub-app .`
    why: the build context is `services/web` with its own `Dockerfile`; the base image is pinned by digest ([spec 0004](../specs/0004-container-image-and-test.md)). Nothing is pushed: where the image is stored is open ([central-hub-app D-0004](../decisions/0004-where-the-app-image-is-stored.md)).
    expect: an image tagged `hub-app`.

11. Run the image read-only as a non-root user, contract-test it, and scan what it ships.
    ```
    (
      set -e
      n=hub-$$; t=""
      trap 'docker rm -f "$n" >/dev/null 2>&1; [ -z "$t" ] || rm -rf "$t"' EXIT
      t=$(mktemp -d)
      docker run -d --name "$n" --read-only --tmpfs /tmp -p 3000:3000 hub-app >/dev/null
      for i in $(seq 15); do curl -sf http://127.0.0.1:3000/api/v1/catalog >/dev/null && break; sleep 1; done
      uid=$(docker exec "$n" id -u)
      [ "$uid" != "0" ] || { echo "FAIL: the image runs as root"; exit 1; }
      HUB_API_URL=http://127.0.0.1:3000 npm run contract
      docker cp "$n:/app" "$t/"
      rc=0
      grep -RIEn --exclude-dir=node_modules '(BEGIN [A-Z ]*PRIVATE KEY|ts\.net|100\.[0-9]+\.[0-9]+\.[0-9]+|10\.[0-9]+\.[0-9]+\.[0-9]+)' "$t" || rc=$?
      case $rc in
        1) ;;
        0) echo "FAIL: private-looking text in the image"; exit 1 ;;
        *) echo "FAIL: the scan itself failed (grep exit $rc)"; exit 1 ;;
      esac
      echo "image ok (user $uid)"
    )
    ```
    why: the image must serve the same API as the built app in step 7, with a read-only root and no root user, and the public repository's rule against keys and private addresses ([AGENTS.md](../../AGENTS.md) rule 3) holds for the app's own files in the image too (library code under `node_modules` is left out), as CI's `image` job checks.
    ※ the same contract suite as step 7, on the same port 3000; step 7's block has stopped its server.
    expect: every contract test passes, then `image ok` with a user other than 0; otherwise a `FAIL:` line. `grep` finding nothing (exit 1) is the only pass; a match or a scan error fails. The container (`hub-<shell pid>`) is removed either way.

## Work on it locally

`npm run dev` serves the app at `http://localhost:3000` and reloads on change. It reads the catalog in `catalog/`; the notebook, work, systems and facts views stay closed while `HUB_AUTH` is not `oidc` ([the web app reference](../reference/web-app.md)).

## If it fails

- Step 1 fails on the lock: `package.json` changed without `package-lock.json`. Run `npm install` to update the lock, check any new part against [the component register](../standards/0001-components.md), and commit both.
- Step 2 reports a vulnerability: move the package to a fixed version that is at least 14 days old ([AGENTS.md](../../AGENTS.md) rule 6), or tell the owner if there is none.
- Step 5 fails at `docker run` with the port already in use, or the tests fail to sign in: port 5432 belongs to another PostgreSQL server. Change `127.0.0.1:5432:5432` and the port in `HUB_FACTS_TEST_DSN` to a free host port.
- Step 7, 8, 9 or 11 fails with a refused connection or `000`: the server took longer than the block's wait to start; run the block again. Each block stops its own server, so a rerun starts clean.
- Step 4 fails in `tests/harness.test.ts` with "update src/lib/api-surface.ts to": `openapi/hub-api.yaml` gained, lost or changed an operation. Paste the printed list into `src/lib/api-surface.ts`, in the same order, and run step 4 again.
- A failure in CI that you cannot reproduce here: compare Node versions first (step "Prerequisites").

## Cleanup

Each step that starts a container or a server, or makes a temporary folder, removes it in its own `trap ... EXIT`, which runs when the step fails too. Nothing else is left behind.

## Afterwards

Nothing to record for a normal run. If you replayed every step on a fresh machine, a pull request may set `status: tested` and fill `last-tested`.

## Related

- [The web app reference](../reference/web-app.md): settings, stores, image and API.
- [central-hub-app D-0003](../decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md) (the contract), [central-hub-app D-0004](../decisions/0004-where-the-app-image-is-stored.md) (the image), [central-hub-app D-0005](../decisions/0005-sign-in-without-an-auth-library.md) (sign-in), [central-hub-app D-0009](../decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md) (the services layout), [D-0012](../decisions/0012-allow-audited-human-only-vault-reveal-and-credentials-namespace.md) (human-only Vault UI).
- [Spec 0003](../specs/0003-api-contract-and-contract-tests.md), [spec 0004](../specs/0004-container-image-and-test.md), [spec 0006](../specs/0006-menu-groups-phone-drawer-and-command-palette.md), [spec 0007](../specs/0007-sign-in-with-openid-connect.md), [spec 0015](../specs/0015-facts-postgres-reader.md).
