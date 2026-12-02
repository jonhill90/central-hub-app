---
title: Run and test hub-mcp
status: draft
kind: manual
trigger: before opening a pull request that touches services/mcp, when CI's hub-mcp job fails, or when a dependency needs a new version
runner: anyone with a checkout, the owner or an agent lane
outcome: hub-mcp's lock is checked, its tests pass (with the PostgreSQL 16 cases), it installs by hash as on c1, and it answers locally; or its lock is refreshed with every pin at least 14 days old
needs: uv 0.10.10 (CI's version) and Python 3.11 or later; a throwaway PostgreSQL 16 server for step 3 (Docker is the simplest way)
private-values: []
files: [services/mcp/pyproject.toml, services/mcp/uv.lock, services/mcp/requirements.txt, services/mcp/tests/, .github/workflows/ci.yml, docs/standards/components.md]
last-tested: "2026-12-01, builder lane, steps 1 to 5 on a macOS checkout with uv 0.10.10, Python 3.14 and a Homebrew PostgreSQL 16.16 server (password sign-in, en_US.UTF-8); the lock refresh not run, as no dependency changed"
superseded-by:
---

# Run and test hub-mcp

`hub-mcp` is the read-only MCP server for agents, in `services/mcp/`. It builds and tests from that folder and reads no other service's files ([AGENTS.md](../../AGENTS.md) rule 9). Its tools and settings are in [its README](../../services/mcp/README.md). Steps 1 to 4 run the same checks as CI's `hub-mcp` job ([`ci.yml`](../../.github/workflows/ci.yml)). Steps 1, 4 and 5 run as one block in a subshell with `set -e`: the block stops at the first failed check and ends with an `ok` line only when every check passed. Paste each block whole.

## Before you start

- `uv --version` prints `0.10.10`; `python3 --version` is 3.11 or later.
- Every command below runs in `services/mcp/`: `cd services/mcp`.
- Nothing here needs a secret.

## Steps

1. Check the lock and its export.
   ```
   (
     set -e
     uv lock --check
     uv export --frozen --no-dev --no-emit-project --no-header --format requirements-txt | diff -u requirements.txt -
     echo "lock ok"
   )
   ```
   why: `uv.lock` must match `pyproject.toml`, and `requirements.txt` (what c1 installs) must be the lock's export, or the two installs differ ([AGENTS.md](../../AGENTS.md) rule 6).
   expect: `Resolved ... packages`, no diff, then `lock ok`.

2. Run the tests: `uv run pytest`.
   why: uv makes a virtual environment from the lock, with the `dev` group's pytest, and runs `tests/`. With no PostgreSQL server named, the PostgreSQL cases are skipped.
   ※ uses the lock checked in step 1.
   expect: every test passes, with the cases in `tests/test_graph_pg.py` skipped.

3. Run the PostgreSQL 16 cases against a throwaway server.
   ```
   docker run -d --name mcp-pg -e POSTGRES_PASSWORD=local-throwaway -p 127.0.0.1:5432:5432 docker.io/library/postgres:16.10-bookworm
   TEST_PG_DSN="host=127.0.0.1 port=5432 dbname=postgres user=postgres password=local-throwaway sslmode=disable" HUB_MCP_REQUIRE_PG=1 uv run pytest -q -rs
   ```
   why: the PostgreSQL graph reader (`graph_pg.py`) is only proven against a real server. The tests create and drop a database and the roles `facts_reader` and `facts_probe`, and turn TLS on, so use a server that holds nothing else. `HUB_MCP_REQUIRE_PG=1` makes them fail, not skip, when the server is missing. CI pins the same image by digest.
   ※ same tests as step 2, now with the PostgreSQL cases on.
   expect: every test passes and none is skipped. Keep the server for step 4.

4. Install by hash, as c1 does, and run the tests on that install, as CI does.
   ```
   (
     set -e
     t=$(mktemp -d)
     trap 'rm -rf "$t"' EXIT
     uv export --frozen --only-group dev --no-emit-project --no-header --format requirements-txt > "$t/dev.txt"
     python3 -m venv "$t/venv"
     "$t/venv/bin/pip" install --require-hashes -r requirements.txt -r "$t/dev.txt"
     TEST_PG_DSN="host=127.0.0.1 port=5432 dbname=postgres user=postgres password=local-throwaway sslmode=disable" HUB_MCP_REQUIRE_PG=1 \
       PYTHONPATH=src "$t/venv/bin/python" -B -m pytest -q -p no:cacheprovider -rs
     echo "hash install ok"
   )
   docker rm -f mcp-pg
   ```
   why: on c1 the platform's chart installs `requirements.txt` with `pip --require-hashes` on the stock Python image, not with uv; CI's `hub-mcp` job runs its PostgreSQL tests on exactly this install. This proves the install works and the tests pass on it.
   ※ `requirements.txt` was checked against the lock in step 1; the server is the one from step 3.
   expect: pip installs with no hash error, every test passes with none skipped, then `hash install ok`; the server is removed either way.

5. Run it locally over HTTP, without sign-in.
   ```
   (
     set -e
     HUB_MCP_C1_MODE=disabled uv run hub-mcp --transport streamable-http --allow-insecure-local --port 8080 & pid=$!
     trap 'kill $pid 2>/dev/null' EXIT
     for i in 1 2 3 4 5 6 7 8 9 10; do curl -sf http://127.0.0.1:8080/healthz >/dev/null && break; sleep 1; done
     curl -sf http://127.0.0.1:8080/healthz | tee /dev/stderr | grep -q '"status":"ok"'
     echo "server ok"
   )
   ```
   why: over HTTP the server refuses to start without an issuer and audience; `--allow-insecure-local` is the one way round that, and works only on a loopback address. `HUB_MCP_C1_MODE=disabled` keeps `c1_read` from reaching for a jumpbox. For a local agent, `uv run hub-mcp` speaks stdio instead.
   expect: `{"status":"ok","mode":"read-only"}`, then `server ok`. To keep it running for an agent, run the `uv run hub-mcp ...` line on its own; the MCP endpoint is `http://127.0.0.1:8080/mcp`.

## Refresh the lock (a dependency changes)

6. Move `exclude-newer` in `pyproject.toml`'s `[tool.uv]` table forward, to a time at least 14 days ago, and make any version change in `dependencies`.
   why: uv resolves only releases uploaded before that time, which is how every pin stays at least 14 days old ([AGENTS.md](../../AGENTS.md) rule 6).
   expect: a one-line change to the date, plus your dependency change.

7. Lock and export.
   ```
   uv lock
   uv export --frozen --no-dev --no-emit-project --no-header --format requirements-txt -o requirements.txt
   ```
   why: the lock is the source; `requirements.txt` is its export for c1's hash-checked install.
   ※ step 1 then passes again.
   expect: `uv.lock` and `requirements.txt` change together.

8. Add any new package to the `hub-mcp` Python packages row of [the component register](../standards/components.md), then run steps 1 to 4.
   why: every part is listed with its licence ([AGENTS.md](../../AGENTS.md) rule 6), and CI fails when the lock and the export differ.
   expect: steps 1 to 4 pass.

## If it fails

- Step 1 shows a diff: `requirements.txt` is stale; run step 7's export and commit it.
- Step 3 or 4 fails with `role "postgres" does not exist` or another sign-in error: port 5432 is another PostgreSQL server, not the throwaway one. Map the container to a free host port and use that port in `TEST_PG_DSN`.
- Step 3 fails on a wrong password being accepted: the server lets anyone in without a password. Use a server that checks passwords, as the Docker image does.
- Step 3 fails with the test saying it needs a non-C locale: the server's default database uses the `C` or `POSIX` locale. Use a server made with a UTF-8 locale, as the Docker image is.
- Step 4 fails on a hash: `requirements.txt` and the lock differ, or a download was cut short; run step 1, then try again.
- Step 5 refuses to start: `--allow-insecure-local` was given with a host that is not loopback, or left out.

## Afterwards

Nothing to record for a normal run. After a lock refresh, the pull request names the packages that changed. To put a new version on c1, a pull request in `jonhill90/central-hub` sets the chart's `source.commit` to a commit of this repository's `main`.

## Related

- [hub-mcp's README](../../services/mcp/README.md): tools, settings, the PostgreSQL graph and how c1 runs it.
- [D-0009](../decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md) (why hub-mcp is here).
- [The component register](../standards/components.md).
