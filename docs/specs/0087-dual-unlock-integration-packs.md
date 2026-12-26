---
id: SPEC-0087
kind: spec
title: Dual-Unlock Integration Pack schema, loader, API, and starter packs
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0087: Dual-Unlock Integration Pack schema, loader, API, and starter packs

## Context

Integrations in Central Hub should be shareable, validated, and discoverable by both human operators and MCP agents without hardcoding each tool inside `loop-engine` or `hub-mcp`. PR #161 (`ada10a1`) introduced the Dual-Unlock Integration Pack schema, loader, API routes, and `hub-mcp` tools (`pack_list`, `pack_inspect`), and PR #163 (`1bf2395`) shipped the first three strict-FOSS starter packs (`docker`, `github`, `mem0-qdrant`).

## Approach

- **Pack JSON Schema** (`packs/schema/pack.schema.json`): documents pack metadata, capability declarations, skill instructions, license/FOSS markers, and connector bindings.
- **Loader and API** (`services/loop-engine/src/loop_engine/packs.py`, `services/loop-engine/src/loop_engine/api.py`): discovers packs from disk, validates required fields via `validate_pack`, and exposes read API endpoints.
- **MCP discovery tools** (`services/mcp/src/hub_mcp/connector_bridge.py`, `services/mcp/src/hub_mcp/server.py`): registers `pack_list` and `pack_inspect` so agents can inspect available packs without executing arbitrary code.
- **Starter strict-FOSS packs**:
  - `packs/docker/pack.json` and `packs/docker/SKILL.md`
  - `packs/github/pack.json` and `packs/github/SKILL.md`
  - `packs/mem0-qdrant/pack.json` and `packs/mem0-qdrant/SKILL.md`

## Acceptance criteria

- Invalid pack manifests fail `validate_pack` checks in the loader (`services/loop-engine/tests/test_packs.py`).
- `pack_list` and `pack_inspect` expose validated pack summaries and details via `hub-mcp` (`services/mcp/tests/test_pack_tools.py`).
- All three starter packs (`docker`, `github`, `mem0-qdrant`) pass loader validation and MCP smoke tests (`services/loop-engine/tests/test_starter_packs.py`, `services/mcp/tests/test_starter_packs_smoke.py`).

## Not in scope

- Executing arbitrary third-party pack install scripts inside `loop-engine`.
- Adding open-core or paywalled integration packs.
