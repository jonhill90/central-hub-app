---
id: D-0035
kind: adr
title: Persist all loop engine stores in postgres and execute waves as stateless graphs
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w49a-s1c-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: a dedicated workflow orchestrator replaces loop-engine's in-repo graph runner
---

# Persist all loop engine stores in postgres and execute waves as stateless graphs

## Context and Problem Statement

`loop-engine` stores need durable persistence across restarts in PostgreSQL, `emit-wave-span.py` failed with `HTTP 401` when bearer tokens were supplied via environment variables without `X-Central-Hub-Actor`, and `wave-intake-parallel.json` lacked an executable runner to emit real stage timing spans and verify replay.

## Decision Drivers

- Durable PostgreSQL persistence for all `loop-engine` runtime stores.
- Zero `HTTP 401` regressions on token-protected `loop-engine` and Gateway endpoints while preserving keyless loopback dev.
- Pure-stdlib, zero-dependency wave graph runner with replay verification.
- Strict fail-closed token file permission checks (`chmod 600`) and HTTPS enforcement for non-loopback URLs.

## Considered Options

1. **Standardize token resolution + `X-Central-Hub-Actor` in `emit-wave-span.py`, add pure-stdlib `scripts/run-wave-graph.py` with replay verification, and persist all `loop-engine` stores in PostgreSQL.**
2. Keep wave graphs purely declarative and emit timing spans manually.
3. Introduce a third-party Python workflow engine dependency.

## Decision Outcome

Adopt Option 1:

- `scripts/emit-wave-span.py` resolves tokens in priority order (`--token-file`, `LOOP_ENGINE_API_TOKEN_FILE`, `LOOP_ENGINE_API_TOKEN`, `HUB_MCP_LOOP_TOKEN`) and sends `X-Central-Hub-Actor`.
- `scripts/run-wave-graph.py` executes wave graphs in topological order as stateless nodes, emits real timing spans to `POST /api/v1/telemetry/spans`, and verifies `GET /api/v1/runs/{run_id}/replay`.
- `loop-engine` runtime stores are persisted in PostgreSQL rather than ephemeral process memory.

### Consequences

- **Positive:** Real end-to-end timing spans and replay verification across both local dev and authenticated Gateway deployments with zero new dependencies.
- **Negative:** Requires keeping `NODE_TO_STAGE` mapping in `run-wave-graph.py` aligned with canonical wave stages.

### Confirmation

Verified by `pytest scripts/test_w44_telemetry_scripts.py services/loop-engine/tests/test_run_wave_graph.py` and `python3 scripts/check_docs.py`.

### Exit path

Remove `scripts/run-wave-graph.py` and `services/loop-engine/tests/test_run_wave_graph.py`, revert token-env/actor additions in `scripts/emit-wave-span.py` if an external workflow runner replaces it, and keep PostgreSQL schemas behind the standard store interface.

## Pros and Cons of the Options

### Option 1: Standardize emitters, pure-stdlib runner, and PG stores

- **Good:** Zero new runtime dependencies, testable in-process, works for both loopback dev and authenticated Gateways.
- **Bad:** Covers only the linear happy-path graph traversal in the initial CLI.

### Option 2: Keep wave graphs purely declarative

- **Good:** Zero runner code.
- **Bad:** Leaves span emission manual and replay unverified.

### Option 3: Third-party workflow engine

- **Good:** Built-in DAG UI and retries.
- **Bad:** Adds heavy operational overhead and new dependencies.

## D-0005 6+2 Pillars

- **Reliability:** Verified replay check at the end of every live graph run.
- **Security:** `chmod 600` token file enforcement, HTTPS-only non-loopback validation, and explicit `X-Central-Hub-Actor`.
- **Operational Excellence:** Structured JSON run summary for CI and operator logs.
- **Cost Optimization:** `$0` extra spend; pure Python stdlib.
- **Performance Efficiency:** Single-pass topological traversal with minimal HTTP overhead.
- **Sustainability:** Reuses existing `loop-engine` HTTP endpoints and wave graph JSON format.
- **Replaceability:** Self-contained CLI scripts behind standard HTTP APIs.
- **Understandability:** Small, readable stdlib modules with direct unit tests.

## More Information

- Specification: `docs/specs/0112-durable-pg-stores-mcp-route-parity-and-executable-wave-graphs.md` (`SPEC-0112`).
- Related decisions: `D-0031`, `D-0033`.
