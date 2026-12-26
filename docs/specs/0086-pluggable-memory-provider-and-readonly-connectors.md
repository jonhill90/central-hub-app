---
id: SPEC-0086
kind: spec
title: Pluggable MemoryProvider interface and read-only connector assimilation tools
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0086: Pluggable MemoryProvider interface and read-only connector assimilation tools

## Context

Agents connecting to `hub-mcp` need both persistent memory recall and read-only visibility into configured external connectors without coupling `hub-mcp` to a single vector database or exposing mutating connector writes. PR #158 (`397e11f`) introduced a pluggable `MemoryProvider` seam with an HTTP facade and a local zero-dependency SQLite FTS5 backend, and PR #159 (`319f2c8`) added read-only connector assimilation tools gated by fail-closed write refusal.

## Approach

- **Pluggable `MemoryProvider` interface** (`services/mcp/src/hub_mcp/memory_providers/__init__.py`, `services/mcp/src/hub_mcp/memory_bridge.py`): defines a uniform provider contract for memory search/store operations wired into `services/mcp/src/hub_mcp/server.py`.
- **Two strict-FOSS backends**:
  - `services/mcp/src/hub_mcp/memory_providers/http_facade.py`: forwards to an external HTTP memory facade when configured.
  - `services/mcp/src/hub_mcp/memory_providers/sqlite.py`: local SQLite FTS5 full-text memory store requiring zero external services or GPU spend.
- **Read-only connector assimilation** (`services/loop-engine/src/loop_engine/api.py`, `services/mcp/src/hub_mcp/connector_bridge.py`, `services/mcp/src/hub_mcp/loop_control.py`, `services/mcp/src/hub_mcp/server.py`): exposes `connector_list`, `connector_catalog`, and `connector_read` MCP tools backed by `loop-engine` read routes. Mutating write methods are refused fail-closed.

## Acceptance criteria

- Both `http_facade` and `sqlite` FTS5 providers satisfy the `MemoryProvider` contract and pass unit tests (`services/mcp/tests/test_memory_providers.py`, `services/mcp/tests/test_memory_bridge.py`).
- `connector_list`, `connector_catalog`, and `connector_read` return read-only connector metadata and data while refusing write operations fail-closed (`services/mcp/tests/test_connector_bridge.py`, `services/loop-engine/tests/test_connector_reads_route.py`).
- Zero new proprietary SaaS dependencies; SQLite FTS5 uses Python standard library `sqlite3`.

## Not in scope

- Executing mutating write calls against external connectors from `hub-mcp`.
- Running vector embedding generation inside `hub-mcp` itself.
