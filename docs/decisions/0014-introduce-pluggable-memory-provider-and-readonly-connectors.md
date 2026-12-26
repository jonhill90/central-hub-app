---
id: D-0014
kind: adr
title: Introduce pluggable memory provider interface and readonly connectors
status: accepted
date: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
accepted-evidence:
  approved-by: owner
  approved-at: 2026-12-26T09:13:49Z
  approved-commit: 42888eed14904b978327c1f41e6b13398e69d16e
  approval-ref: "owner overnight approval directive (2026-12-26)"
  approval-names: "D-0014 approved by owner overnight directive and authored in commit 42888eed14904b978327c1f41e6b13398e69d16e"
  check: "merged on main in commit 42888ee with CI passing; accepted on 2026-12-26"
  merged: "merged on main as 42888ee"
revisit-when: hub-mcp needs write-capable connector execution or replaces SQLite FTS5 as the default local provider
---

# Introduce pluggable MemoryProvider interface and read-only connector tools

## Context and Problem Statement

`hub-mcp` needed persistent memory recall that works both against a remote HTTP memory facade and locally with zero external services, plus read-only visibility into configured connectors without exposing mutating writes to LLM agents. PR #158 (`397e11f`) added the pluggable `MemoryProvider` seam and PR #159 (`319f2c8`) added read-only connector assimilation tools.

## Decision Drivers

- **Security:** connector tools (`connector_list`, `connector_catalog`, `connector_read`) must refuse write operations fail-closed.
- **Cost Optimization and Performance Efficiency:** local SQLite FTS5 (`services/mcp/src/hub_mcp/memory_providers/sqlite.py`) runs at `$0` with zero GPU or external vector DB latency.
- **Replaceability (strict FOSS):** clean `MemoryProvider` seam allows swapping between `http_facade` and `sqlite` (or future FOSS stores) with zero vendor lock-in.
- **Reliability and Operational Excellence:** uniform contract tested independently in `services/mcp/tests/test_memory_providers.py` and `services/mcp/tests/test_connector_bridge.py`.

## Considered Options

1. Add a pluggable `MemoryProvider` interface (`http_facade` + local `sqlite` FTS5) and strictly read-only connector MCP tools.
2. Hardcode a single external vector database client inside `hub-mcp`.
3. Expose unrestricted read/write connector proxy tools directly to agents.

## Decision Outcome

Chosen option: **1**. `hub-mcp` adopts `services/mcp/src/hub_mcp/memory_providers/__init__.py` with `http_facade.py` and `sqlite.py` backends wired through `services/mcp/src/hub_mcp/memory_bridge.py`, alongside read-only connector tools in `services/mcp/src/hub_mcp/connector_bridge.py` backed by `services/loop-engine/src/loop_engine/api.py` ([spec 0086](../specs/0086-pluggable-memory-provider-and-readonly-connectors.md)).

### Consequences

- Good: Starter Hub and unit tests run persistent memory locally with Python stdlib `sqlite3` FTS5.
- Good: agents gain safe read-only connector discovery with zero blast radius on external mutating endpoints.
- Bad: SQLite FTS5 is lexical rather than semantic; semantic recall requires configuring `http_facade` or a future provider.

### Confirmation

- `services/mcp/tests/test_memory_providers.py` and `services/mcp/tests/test_memory_bridge.py` validate both providers.
- `services/mcp/tests/test_connector_bridge.py` and `services/loop-engine/tests/test_connector_reads_route.py` validate read-only access and fail-closed write refusal.

### Exit path

Select `http_facade` exclusively via configuration to stop using local SQLite FTS5, or remove `services/mcp/src/hub_mcp/memory_providers/sqlite.py` and the three connector read tools in `services/mcp/src/hub_mcp/connector_bridge.py` without altering `loop-engine` storage schemas.

## Pros and Cons of the Options

### Option 1: Pluggable `MemoryProvider` + read-only connector tools

- Good: zero-dependency local option, strict FOSS, safe read-only agent surface.
- Bad: lexical-only search when running solely on SQLite FTS5.

### Option 2: Hardcoded external vector DB

- Good: semantic search out of the box.
- Bad: breaks zero-dependency local startup and creates lock-in.

### Option 3: Unrestricted read/write connector tools

- Good: fewer approval steps for mutating actions.
- Bad: unacceptably widens prompt-injection blast radius.

## More Information

- Related: [spec 0086](../specs/0086-pluggable-memory-provider-and-readonly-connectors.md), [D-0010](0010-forward-external-mcp-tools-through-hub-mcp-gateway.md).
