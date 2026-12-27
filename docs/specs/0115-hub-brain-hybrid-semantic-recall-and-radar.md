---
id: SPEC-0115
kind: spec
title: Hub-Brain hybrid semantic recall and radar
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w52-backend-builder
related: [D-0038, SPEC-0114, D-0037]
---

# Hub-Brain hybrid semantic recall and radar

## Context

Agents and operators need fast, local, privacy-safe search and drift detection across Central Hub documentation, ADRs, specs, and ledgers without adding external vector-database dependencies or spend.

## Approach

### 1. SQLite WAL + FTS5 Engine (`services/loop-engine/src/loop_engine/hub_brain.py`)

- Pure Python standard-library SQLite WAL + FTS5 engine with incremental SHA-256 indexing, `0600` database file permissions, secret redaction, and strict exclusion of private `profile/Jon/` paths (including symlinks).
- Optional dense embedding vectors fused via Reciprocal Rank Fusion (RRF), gracefully falling back to BM25 FTS5 when embeddings are disabled or unavailable.
- `get_stats()` returns privacy-safe counts (`total_docs`, `embedded_docs`, `by_repo`, `by_type`, `mode`, `last_indexed_at`) with zero local filesystem paths exposed.
- Contradiction & Staleness Radar (`scan_radar()`) surfaces expired ledger dates, stale repo SHAs, proposed ADRs, and conflicting ID statuses.
- Environment helpers `resolve_brain_db_path()` (`HUB_BRAIN_DB_PATH`) and `resolve_brain_roots()` (`HUB_BRAIN_ROOTS`).

### 2. HTTP API Surface (`services/loop-engine/src/loop_engine/api.py`)

- `POST /api/v1/brain/index`: incremental index run accepting optional `roots`, `embed`, and `delete_missing`.
- `GET /api/v1/brain/search`: query params `q` (required), `limit` (`1..50`), `doc_type`, `source_repo`, `use_embeddings`.
- `GET /api/v1/brain/stats`: privacy-safe index statistics.
- `GET /api/v1/brain/radar`: radar report using optional `TRUSTED_LEDGER.json` live heads.
- `_mcp_route_allowed()` permits `GET` on `search`, `stats`, and `radar` (`requires_actor=False`) and `POST` on `index` (`requires_actor=True`).

### 3. Opt-In MCP Tools (`services/mcp/src/hub_mcp/brain.py`)

- Gated behind `HUB_MCP_BRAIN_ENABLED=1` to preserve `hub-mcp`'s default 39-tool inventory.
- `brain_search(q, limit=10, doc_type=None, source_repo=None)` routes over HTTP to `GET /api/v1/brain/search`.
- `brain_radar()` routes over HTTP to `GET /api/v1/brain/radar`.

## Acceptance criteria

- `pytest` passes for `test_hub_brain.py`, `test_hub_brain_api.py`, and `test_brain_tools.py`.
- `python3 scripts/codex_lint.py` passes with `CODEX.md <= 10,240` bytes.
- Zero private hostnames, RFC1918/CGNAT IPs, or local home paths leak in tracked docs or API stats.
