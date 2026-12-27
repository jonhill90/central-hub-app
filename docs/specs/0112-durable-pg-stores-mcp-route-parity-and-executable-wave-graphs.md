---
id: SPEC-0112
kind: spec
title: Durable PG stores, MCP route parity, and executable wave graphs
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w49a-s1c-builder
related: [D-0031, D-0033, D-0035, SPEC-0108, SPEC-0110]
---

# Durable PG stores, MCP route parity, and executable wave graphs

## Context

Wave 44–48 delivered the `hub-mcp` control plane, `emit-wave-span.py`, and declarative wave graphs, but three gaps remained:

1. `scripts/emit-wave-span.py` only checked `--token-file`, causing `HTTP 401` against token-protected `loop-engine` / Gateway endpoints when tokens were passed via `LOOP_ENGINE_API_TOKEN_FILE`, `LOOP_ENGINE_API_TOKEN`, or `HUB_MCP_LOOP_TOKEN`, and did not send `X-Central-Hub-Actor`.
2. `wave-intake-parallel.json` was declarative only; there was no pure-stdlib executable runner traversing nodes in topological order, emitting real timing spans, and verifying `GET /api/v1/runs/{run_id}/replay`.
3. `loop-engine` stores need full PostgreSQL durability parity alongside MCP route allowlist parity (`_mcp_route_allowed`).

## Approach

### 1. Token Resolution & Actor Header (`scripts/emit-wave-span.py`)

`resolve_token()` resolves bearer tokens in strict priority order:

1. `--token-file` CLI flag (must be `chmod 600`)
2. `LOOP_ENGINE_API_TOKEN_FILE` environment variable (must be `chmod 600`)
3. `LOOP_ENGINE_API_TOKEN` environment variable
4. `HUB_MCP_LOOP_TOKEN` environment variable

When a token is present, `post_span()` sends both `Authorization: Bearer <token>` and `X-Central-Hub-Actor: <actor>` (default `mcp:wave-span-emitter`, overridable via `--actor`). Loopback dev servers running without a token continue to work with no headers required.

### 2. Executable Stateless-Node Wave Graph Runner (`scripts/run-wave-graph.py`)

Pure Python stdlib CLI accepting:

- `--graph <path>` (defaults to `services/loop-engine/src/loop_engine/graphs/wave-intake-parallel.json`; supports JSON and optional YAML)
- `--wave-id <id>`
- `--hub-url <url>` (defaults to `http://127.0.0.1:8090`; enforces HTTPS for non-loopback hosts)
- `--token-file`, `--actor`, and `--dry-run`

It traverses the graph's happy path in topological order from `entry`, emits real `started_at`/`ended_at`/`duration_ms` spans to `POST /api/v1/telemetry/spans`, verifies `GET /api/v1/runs/{run_id}/replay`, and prints a JSON summary (`run_id`, `wave_id`, `graph`, `dry_run`, `nodes_executed`, `spans_emitted`, `replay_verified`).

### 3. Durable PostgreSQL Stores & MCP Route Parity

Tracks persisting all `loop-engine` runtime stores in PostgreSQL (coordinated by sibling slices in W49A) and aligning `_mcp_route_allowed` with the `hub-mcp` control plane routes.

## Acceptance criteria

- `pytest scripts/test_w44_telemetry_scripts.py services/loop-engine/tests/test_run_wave_graph.py`
- `uv run --extra pg pytest -q services/loop-engine/tests/test_pg_stores.py`
- `uv run --extra pg pytest -q services/loop-engine/tests/test_hub_mcp_live_routes.py`
- `python3 scripts/check_docs.py`
