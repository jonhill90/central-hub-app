---
id: D-0019
kind: adr
title: Constrain UI composition to five schema-validated studio tools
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
  approved-commit: 1327bc8173f6462e8384215fd27a6fcb2adc67b2
  approval-ref: "owner overnight approval directive (2026-12-26)"
  approval-names: "D-0019 approved by owner overnight directive and authored in commit 1327bc8173f6462e8384215fd27a6fcb2adc67b2"
  check: "merged on main in commit 1327bc8 with CI passing; accepted on 2026-12-26"
  merged: "merged on main as 1327bc8"
revisit-when: a new widget primitive or collaborative layout engine replaces the SQLite 12-column store
---

# Constrain UI composition to five schema-validated studio tools

## Context and Problem Statement

Giving agents direct control over dashboard layout via arbitrary HTML/JS generation introduces XSS risks and brittle layouts. Operators also need a low-latency, zero-extra-spend way to compile messy requests into structured briefs with grounded capability pointers and effort routing.

## Decision Drivers

- **Security:** reject arbitrary HTML, scripts, iframes, and inline event handlers in widget titles and props; keep `hub-mcp` Studio tools behind `HUB_MCP_STUDIO_ENABLED=1`.
- **Reliability:** persist room layouts in SQLite with a bounded per-room undo stack (`MAX_HISTORY = 20`) and fail-open deterministic prompt compilation.
- **Cost Optimization and Performance Efficiency:** use pure Python stdlib and optional `$0` local GPU compilation with a `<= 3s` timeout fallback.
- **Replaceability (strict FOSS):** isolated modules (`studio_api.py`, `prompt_compiler.py`) with zero proprietary SDK dependencies.

## Considered Options

1. Constrain agent UI composition to five schema-validated Studio operations plus undo, and add a fail-open local prompt compiler.
2. Allow agents to emit raw HTML/React fragments into room layouts.
3. Require external cloud LLM calls for every prompt compilation.

## Decision Outcome

Chosen option: **1**. `services/loop-engine/src/loop_engine/studio_api.py` enforces 12-column grid bounds, allowlisted widget types, and HTML/JS rejection; `services/loop-engine/src/loop_engine/prompt_compiler.py` pairs `effort_router` with grounded pointers and an optional local GPU endpoint ([spec 0091](../specs/0091-studio-layout-api-and-local-prompt-compiler.md)).

### Consequences

- Good: agents can safely assemble and undo room layouts without arbitrary code execution risk.
- Good: default `hub-mcp` tool inventory stays at 39 tools unless `HUB_MCP_STUDIO_ENABLED=1` is set.
- Bad: custom visual widgets outside the allowlisted types require a schema update.

### Confirmation

- `services/loop-engine/tests/test_studio_api_and_prompt_compiler.py` covers layout ops, bounds, XSS rejection, persistence, and prompt compilation.
- `services/mcp/tests/test_studio_tools.py` and `services/mcp/tests/test_tool_inventory.py` confirm opt-in MCP gating.

### Exit path

Unset `HUB_MCP_STUDIO_ENABLED`, remove `studio_api.py` and `prompt_compiler.py`, and revert the `/api/v1/studio/rooms/*/layout` and `/api/v1/prompt/compile` handlers in `api.py`.

## Pros and Cons of the Options

### Option 1: Five schema-validated tools + undo and local prompt compiler

- Good: strong XSS protection, deterministic undo, `$0` fallback.
- Bad: fixed widget type catalog until explicitly extended.

### Option 2: Raw HTML/React generation

- Good: unrestricted visual flexibility.
- Bad: severe XSS and maintenance risk.

### Option 3: Mandatory cloud prompt compiler

- Good: higher ceiling on complex rewrites.
- Bad: added spend, latency, and external availability dependency.

## More Information

- Related: [spec 0091](../specs/0091-studio-layout-api-and-local-prompt-compiler.md), [D-0016](0016-add-event-driven-intake-speedrun-effort-router-and-trigger-bus.md).
