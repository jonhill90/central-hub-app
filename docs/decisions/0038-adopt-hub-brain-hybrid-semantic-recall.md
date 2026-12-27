---
id: D-0038
kind: adr
title: Adopt Hub-Brain hybrid semantic recall
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w52-backend-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: corpus size or concurrency exceeds single-host SQLite WAL + FTS5 capacity
---

# Adopt Hub-Brain hybrid semantic recall

## Context and Problem Statement

Central Hub documentation, ADRs, specs, and ledgers are spread across multiple repositories. Agents and operators need sub-50ms local recall plus automated staleness and contradiction checks without introducing a new external database service or recurring cost.

## Decision Drivers

- Pure-stdlib SQLite WAL + FTS5 baseline with `$0` extra dependencies.
- Graceful hybrid BM25 + dense RRF fusion when an embedding endpoint is configured.
- Hard privacy boundary excluding private personal profile folders and scrubbing secrets.
- HTTP-only `hub-mcp` access via opt-in `HUB_MCP_BRAIN_ENABLED=1` tools.

## Considered Options

1. **Adopt `HubBrain` (SQLite WAL + FTS5 with optional dense RRF) inside `loop-engine`, exposed via `/api/v1/brain/*` and opt-in `hub-mcp` tools.**
2. Deploy a dedicated external vector database service for repository search.
3. Rely on ad-hoc shell grep scans inside each agent session.

## Decision Outcome

Adopt Option 1:

- `services/loop-engine/src/loop_engine/hub_brain.py` provides incremental SHA-256 indexing, `0600` DB permissions, secret redaction, strict privacy exclusion, BM25 + optional RRF search, `get_stats()`, and `scan_radar()`.
- `loop-engine` exposes `POST /api/v1/brain/index`, `GET /api/v1/brain/search`, `GET /api/v1/brain/stats`, and `GET /api/v1/brain/radar` with explicit `_mcp_route_allowed()` guards.
- `services/mcp/src/hub_mcp/brain.py` exposes opt-in `brain_search` and `brain_radar` tools over HTTP only.

### Consequences

- **Positive:** Fast offline-capable recall and drift detection with zero new runtime dependencies.
- **Negative:** Dense vector scans are linear in-memory over SQLite BLOBs, suited to small/medium corpora.

### Confirmation

Verified by `pytest` on `test_hub_brain.py`, `test_hub_brain_api.py`, and `test_brain_tools.py`, plus `python3 scripts/codex_lint.py` and `python3 scripts/check_docs.py`.

### Exit path

Remove `hub_brain.py`, `brain.py`, and `/api/v1/brain/*` routes, or swap the search backend behind the same `/api/v1/brain/*` JSON contract.

## Pros and Cons of the Options

### Option 1: SQLite WAL + FTS5 + optional dense RRF

- **Good:** Zero new infrastructure, instant local startup, `0600` file security, graceful BM25 fallback.
- **Bad:** Single-writer SQLite and brute-force cosine scoring above tens of thousands of embedded docs.

### Option 2: External vector database

- **Good:** Scales to millions of dense vectors with ANN indexes.
- **Bad:** Adds operational overhead, memory footprint, and backup complexity not justified yet.

### Option 3: Ad-hoc grep scans

- **Good:** Zero code.
- **Bad:** No ranking, no semantic fusion, no secret scrubbing, and no contradiction radar.

## More Information

- Specification: `docs/specs/0115-hub-brain-hybrid-semantic-recall-and-radar.md` (`SPEC-0115`).
- Related decisions: `D-0029`, `D-0037`.
