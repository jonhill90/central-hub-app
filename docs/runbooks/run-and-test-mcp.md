---
id: RB-run-and-test-mcp
kind: runbook
title: Run and test hub-mcp
status: draft
created: 2026-12-01
updated: 2026-12-23
mode: manual
trigger: before opening a pull request that touches services/mcp, when CI's hub-mcp job fails, or when a dependency needs a new version
runner: anyone with a checkout, the owner or an agent lane
outcome: hub-mcp's lock is checked, its tests pass (with the PostgreSQL 16 cases, also on the hash-checked install c1 uses), and it answers locally; or its lock is refreshed with every pin at least 14 days old
needs: uv 0.10.10 (CI's version) and Python 3.11 or later; Docker for step 3's throwaway PostgreSQL 16 server
private-values: []
files: [services/mcp/pyproject.toml, services/mcp/uv.lock, services/mcp/requirements.txt, services/mcp/tests/, .github/workflows/ci.yml, docs/standards/0001-components.md]
last-tested: "2026-12-06, builder lane, step 3's tests (spec 0050, hub-mcp's copy of schema loop with loop.box_templates) through uv run --frozen from the lock against a throwaway en_US.UTF-8 PostgreSQL 16.16 cluster with password sign-in in TEST_PG_DSN: 806 tests, none skipped; before that, 2026-12-05, builder lane, step 3's tests (spec 0041, the knowledge graph tools over the fact graph and the runtime facts in its copy of schema loop) through uv run --frozen from the lock against a throwaway en_US.UTF-8 PostgreSQL 16.16 cluster in TEST_PG_DSN: 786 tests, none skipped; before that, 2026-12-05, builder lane, step 3's tests (spec 0039, the work_* tools and the task board in its copy of schema loop) on a hash-checked install against a throwaway en_US.UTF-8 PostgreSQL 16.16 cluster in TEST_PG_DSN: 747 tests, none skipped; before that, 2026-12-04, builder lane, step 3's tests (spec 0035, the workbench tables in its copy of schema loop) on a hash-checked install against a throwaway en_US.UTF-8 PostgreSQL 16.16 cluster in TEST_PG_DSN: 704 tests, none skipped; 2026-12-03, builder lane, steps 1 to 3 on a macOS checkout with uv 0.10.10, with spec 0024's loop control tools (660 tests, none skipped); step 3's tests ran against a throwaway Homebrew PostgreSQL 16 cluster (initdb with password sign-in, en_US.UTF-8, on a spare port, LC_ALL set when starting it) in place of the container; step 4 not run this time; the lock refresh not run, as no dependency changed"
superseded-by:
---

# Run and test hub-mcp

`hub-mcp` is the MCP server for agents, in `services/mcp/`: `39` default tools (`25` read-only including ASK-25's `hub_capability_list` and `hub_capability_query`, and `14` admin-gated: `13` calling `loop-engine` when `HUB_MCP_LOOP_API_URL` is set plus `gateway_invoke`, [spec 0024](../specs/0024-hub-mcp-loop-control-tools.md), [D-0010](../decisions/0010-forward-external-mcp-tools-through-hub-mcp-gateway.md)), plus opt-in tool groups (`HUB_MCP_SYNERGY_ENABLED=1` adds `7` Spec 0082 synergy tools = `46` tools on c1, [D-0011](../decisions/0011-coordinate-multi-agent-writes-with-workspace-leases-and-handoffs.md); `HUB_MCP_PAPERCLIP_ENABLED=1`; `HUB_MCP_SIGNALS_ENABLED=1`; `HUB_MCP_CODE_GRAPH_DIR` adds read-only `code_graph_query` and `code_graph_neighbors`; and `HUB_MCP_MEMORY_ENABLED=1` + `HUB_MCP_MEMORY_UPSTREAM_URL` adds read-only `memory_search` and `memory_stats`, merged on `main`). It builds and tests from that folder and reads no other service's files ([AGENTS.md](../../AGENTS.md) rule 9). Its tools and settings are in [its README](../../services/mcp/README.md). Steps 1 to 3 run the same checks as CI's `hub-mcp` job ([`ci.yml`](../../.github/workflows/ci.yml)).

Every step with more than one command is one block in a subshell with `set -e`: the block stops at the first failed check, stops or removes what it started, and ends with an `ok` line only when every check passed. Paste each block whole.

## Prerequisites

- `uv --version` prints `0.10.10`; `python3 --version` is 3.11 or later.
- Every command below runs in `services/mcp/`: `cd services/mcp`.
- Host port 5432 is free (`lsof -iTCP:5432 -sTCP:LISTEN` prints nothing), or change the port in step 3's block.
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
   expect: every test passes (including `tests/test_tool_inventory.py`, `tests/test_verified_actor_attribution.py`, `tests/test_code_graph.py`, and `tests/test_memory_bridge.py`), with the server cases in `tests/test_graph_pg.py` and `tests/test_loops_read.py` skipped. `tests/test_loop_control.py` starts its own mock of `loop-engine serve` and uvicorn servers on loopback ports; it needs no loop-engine checkout.

3. Run the PostgreSQL 16 cases against a throwaway server, with uv and then on a hash-checked install.
   ```
   (
     set -e
     n=mcp-pg-$$; t=""
     trap 'docker rm -f "$n" >/dev/null 2>&1; [ -z "$t" ] || rm -rf "$t"' EXIT
     t=$(mktemp -d)
     docker run -d --name "$n" -e POSTGRES_PASSWORD=local-throwaway -p 127.0.0.1:5432:5432 docker.io/library/postgres:16.10-bookworm >/dev/null
     for i in $(seq 30); do docker exec "$n" pg_isready -h 127.0.0.1 -U postgres -q && break; sleep 1; done
     docker exec "$n" pg_isready -h 127.0.0.1 -U postgres
     export TEST_PG_DSN="host=127.0.0.1 port=5432 dbname=postgres user=postgres password=local-throwaway sslmode=disable" HUB_MCP_REQUIRE_PG=1
     uv run pytest -q -rs
     uv export --frozen --only-group dev --no-emit-project --no-header --format requirements-txt > "$t/dev.txt"
     python3 -m venv "$t/venv"
     "$t/venv/bin/pip" install --require-hashes -r requirements.txt -r "$t/dev.txt"
     PYTHONPATH=src "$t/venv/bin/python" -B -m pytest -q -p no:cacheprovider -rs
     echo "postgres and hash install ok"
   )
   ```
   why: the PostgreSQL graph reader (`graph_pg.py`) and the loop tools' reads of schema `loop` (`loops.py`, [spec 0021](../specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md)) are only proven against a real server. The tests create and drop databases and the roles `facts_reader`, `facts_probe`, `loop_reader` and `loop_probe`, apply `tests/loop_schema.sql`, and turn TLS on, so the server is a container made for this block, named for this run (`mcp-pg-<shell pid>`) so no other container is touched, and removed when the block ends, pass or fail, even if `docker run` itself fails. `HUB_MCP_REQUIRE_PG=1` makes the tests fail, not skip, when the server is missing. The second run installs `requirements.txt` with `pip --require-hashes`, as the platform's chart does on c1 and as CI's `hub-mcp` job tests it. The readiness check uses TCP, which the image opens only once its first-start setup is done. CI pins the same image by digest.
   ※ same tests as step 2, now with the PostgreSQL cases on; `requirements.txt` was checked against the lock in step 1.
   expect: both runs pass with none skipped, pip reports no hash error, then `postgres and hash install ok`; the container is gone either way.

4. Run it locally over HTTP, without sign-in.
   ```
   (
     set -e
     pid=""
     trap 'kill $pid 2>/dev/null' EXIT
     HUB_MCP_C1_MODE=disabled uv run hub-mcp --transport streamable-http --allow-insecure-local --port 8080 & pid=$!
     for i in 1 2 3 4 5 6 7 8 9 10; do curl -sf http://127.0.0.1:8080/healthz >/dev/null && break; sleep 1; done
     curl -sf http://127.0.0.1:8080/healthz | tee /dev/stderr | grep -q '"status":"ok"'
     uv run python -m hub_mcp.smoke --url http://127.0.0.1:8080 --allow-unauth
     echo "server ok"
   )
   ```
   why: over HTTP the server refuses to start without an issuer and audience; `--allow-insecure-local` is the one way round that, and works only on a loopback address. `HUB_MCP_C1_MODE=disabled` keeps `c1_read` from reaching for a jumpbox. The smoke client ([spec 0018](../specs/0018-mcp-oauth-discovery-and-smoke-client.md)) then runs an MCP session against it; with no sign-in there is no OAuth metadata, so those two steps say `SKIP`. For a local agent, `uv run hub-mcp` speaks stdio instead.
   expect: `{"status":"ok","mode":"read-only"}` (with `HUB_MCP_LOOP_API_URL` set in your shell, `read+loop-control`; the smoke client accepts both and never calls a control tool), a receipt with five `PASS` and two `SKIP` lines and `verdict: PASS`, then `server ok`. To keep it running for an agent, run the `uv run hub-mcp ...` line on its own; the MCP endpoint is `http://127.0.0.1:8080/mcp`, and an agent's first call there can be `hub_orient` ([spec 0017](../specs/0017-hub-mcp-orient-tool.md)), which with nothing configured answers each part `available: false`.

## Refresh the lock (a dependency changes)

5. Move `exclude-newer` in `pyproject.toml`'s `[tool.uv]` table forward, to a time at least 14 days ago, and make any version change in `dependencies`.
   why: uv resolves only releases uploaded before that time, which is how every pin stays at least 14 days old ([AGENTS.md](../../AGENTS.md) rule 6).
   expect: a one-line change to the date, plus your dependency change.

6. Lock and export.
   ```
   (
     set -e
     uv lock
     uv export --frozen --no-dev --no-emit-project --no-header --format requirements-txt -o requirements.txt
     echo "lock and export ok"
   )
   ```
   why: the lock is the source; `requirements.txt` is its export for c1's hash-checked install.
   ※ step 1 then passes again.
   expect: `lock and export ok`; `uv.lock` and `requirements.txt` change together.

7. Add any new package to the `hub-mcp` Python packages row of [the component register](../standards/0001-components.md), then run steps 1 to 3.
   why: every part is listed with its licence ([AGENTS.md](../../AGENTS.md) rule 6), and CI fails when the lock and the export differ.
   expect: steps 1 to 3 pass.

## If it fails

- Step 1 shows a diff: `requirements.txt` is stale; run step 6 and commit both files.
- Step 3 fails at `docker run` with the port already in use, or the tests fail with `role "postgres" does not exist` or another sign-in error: port 5432 belongs to another PostgreSQL server. Change `127.0.0.1:5432:5432` and `port=5432` in the block to a free host port.
- Step 3 fails on a wrong password being accepted, or with the test saying it needs a non-C locale: the tests reached a server other than the container (one that lets anyone in, or uses the `C` locale). Check the port, as above.
- Step 3 fails on a hash: `requirements.txt` and the lock differ, or a download was cut short; run step 1, then run step 3 again.
- CI's `docs` job fails on "hub-mcp's copy of loop-engine's schema": `services/loop-engine/sql/loop_schema.sql` changed; copy it to `tests/loop_schema.sql` below its two-line header, and check that `loops.py` still reads columns that exist.
- `tests/test_orient.py` fails on the size budget: a change made `hub_orient`'s fixed parts (contract, tool hints, folder lists) or its caps bigger; the budget is 6,000 bytes of the indented JSON the SDK sends ([spec 0017](../specs/0017-hub-mcp-orient-tool.md)).
- Step 4 refuses to start: `--allow-insecure-local` was given with a host that is not loopback, or left out; or port 8080 is taken (change `--port` and the two URLs).

## Cleanup

Each step that starts a container or a server, or makes a temporary folder, removes it in its own `trap ... EXIT`, which runs when the step fails too. Nothing else is left behind.

## Afterwards

Nothing to record for a normal run. After a lock refresh, the pull request names the packages that changed. To put a new version on c1, a pull request in `jonhill90/central-hub` sets the chart's `source.commit` to a commit of this repository's `main`.

## Related

- [hub-mcp's README](../../services/mcp/README.md): tools, settings, the PostgreSQL graph, the loop tools and how c1 runs it.
- [Connect a harness to hub-mcp](connect-harnesses-to-hub-mcp.md): connecting front ends to the deployed server.
- [central-hub-app D-0009](../decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md) (why hub-mcp is here), [D-0010](../decisions/0010-forward-external-mcp-tools-through-hub-mcp-gateway.md) (external MCP gateway), [D-0011](../decisions/0011-coordinate-multi-agent-writes-with-workspace-leases-and-handoffs.md) (synergy tools).
- [The component register](../standards/0001-components.md).
