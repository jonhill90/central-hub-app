---
id: RB-run-starter-hub-locally
kind: runbook
title: Run the Starter Hub locally with Docker Compose
status: draft
created: 2026-12-24
updated: 2026-12-24
mode: manual
trigger: you want a working Central Hub on a laptop, a container host or a small VM, with nothing else installed
runner: anyone with a checkout and Docker, the owner or an agent lane
outcome: web, loop-engine and hub-mcp run from one compose file on 127.0.0.1, hub-mcp's memory tools use the built-in SQLite provider, and `docker compose down -v` removes everything
needs: Docker with Compose v2 and BuildKit, network access to Docker Hub, PyPI and npm for the first build
private-values: [LOOP_ENGINE_TOKEN, HUB_MCP_TOKEN]
files: [compose.starter.yaml, .env.starter.example, scripts/starter_hub_smoke.py, services/loop-engine/Dockerfile, services/loop-engine/docker/starter-entrypoint.sh, services/mcp/Dockerfile, services/mcp/docker/starter-entrypoint.sh, services/mcp/docker/tcp_forward.py]
last-tested: ""
superseded-by:
---

# Run the Starter Hub locally with Docker Compose

`compose.starter.yaml` starts the three services with no Kubernetes, sign-in server, secret store or PostgreSQL. Web runs in local mode (`HUB_AUTH` off); loop-engine keeps its state in a SQLite file on a named volume and needs a bearer token; hub-mcp serves streamable-http, with memory on the built-in SQLite provider (`HUB_MCP_MEMORY_PROVIDER=sqlite`) and loop control and connector reads pointed at loop-engine. Every port is published on `127.0.0.1` only. hub-mcp refuses unauthenticated HTTP off loopback, so inside its container it listens on loopback and `tcp_forward.py` exposes it to the published port. Other containers can reach that port too, so the forwarder requires `Authorization: Bearer $HUB_MCP_TOKEN` on everything but `GET /healthz`; only hub-mcp is given that token. It is plain HTTP, so do not publish it on another address.

## Prerequisites

- `docker compose version` shows v2 and `docker info` shows a server.
- Two different tokens, made on your machine with `openssl rand -hex 24`: one for loop-engine, one for hub-mcp. They go only in `.env.starter` (git-ignored by name; never commit it).

## Steps

1. **Configure.**
   - why: loop-engine and hub-mcp each refuse to start without a bearer token; hub-mcp also sends loop-engine's.
   - run: `cp .env.starter.example .env.starter` and set `LOOP_ENGINE_TOKEN=` and `HUB_MCP_TOKEN=` to your two tokens.
   - expect: `.env.starter` exists with two different, non-empty tokens.
2. **Check the file without starting anything.**
   - why: catches a bad edit before a long build.
   - run: `python3 scripts/starter_hub_smoke.py lint`
   - expect: `lint: ok`.
3. **Start it.**
   - why: builds the three images and waits for every healthcheck.
   - run: `docker compose --env-file .env.starter -f compose.starter.yaml up -d --build --wait`
   - expect: three services `healthy`.
4. **Probe it.**
   - why: proves the services answer, not only that they started.
   - run: `curl -s http://127.0.0.1:8090/healthz; curl -s http://127.0.0.1:8080/healthz; curl -sI http://127.0.0.1:3000/ | head -1`
   - expect: `{"status": "ok", ...}` twice and an `HTTP/1.1 200` line.
5. **Connect a harness.**
   - why: hub-mcp is the point of the hub.
   - run: point an MCP client at `http://127.0.0.1:8080/mcp` (streamable-http) with the header `Authorization: Bearer <HUB_MCP_TOKEN>` (no sign-in server).
   - expect: `memory_stats` answers `provider: sqlite`, and `connector_list` answers.

To run steps 3 to 5 and the teardown automatically (own Compose project and ports 13000, 18080, 18090, so a running Starter Hub and its volumes are left alone; one-off tokens that are never printed): `python3 scripts/starter_hub_smoke.py live`.

## If it fails

- **`set LOOP_ENGINE_TOKEN` or `set HUB_MCP_TOKEN in .env.starter`:** pass `--env-file .env.starter` and set both tokens.
- **An MCP client gets 401:** send `HUB_MCP_TOKEN` as its bearer token.
- **A port is in use:** set `HUB_WEB_PORT`, `HUB_MCP_PORT` or `HUB_LOOP_PORT` in `.env.starter`.
- **`hub-mcp` unhealthy:** `docker compose --env-file .env.starter -f compose.starter.yaml logs hub-mcp`; the log never holds the token.
- **State looks wrong:** `docker compose --env-file .env.starter -f compose.starter.yaml down -v` and start again (this deletes the SQLite volumes).

## Cleanup

`docker compose --env-file .env.starter -f compose.starter.yaml down -v` stops the services and deletes their volumes (all Starter Hub state). `docker image rm` the three `starter-hub-*` images to reclaim disk.

## Related

- [Run and test hub-mcp](run-and-test-mcp.md) and [Run and test loop-engine](run-and-test-loop-engine.md): the services' own tests.
- [Build and test the web app](build-and-test-web.md).
