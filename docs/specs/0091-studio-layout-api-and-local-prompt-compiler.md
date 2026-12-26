---
id: SPEC-0091
kind: spec
title: Constrained 5-tool Studio Layout API and local prompt compiler
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0091: Constrained 5-tool Studio Layout API and local prompt compiler

## Context

Allowing agents to emit arbitrary HTML or JavaScript to compose dashboard UIs creates security and maintainability risks. Meanwhile, raw operator prompts often lack structured objectives, grounded capability pointers, and complexity-matched model/effort routing.

## Approach

- **Constrained 5-tool Studio Layout API** (`services/loop-engine/src/loop_engine/studio_api.py`): pure-Python stdlib SQLite-persisted 12-column room widget layout store with bounded per-room undo history (`MAX_HISTORY = 20`), strict grid bounds (`x` in `0..11`, `w` in `1..12`, `x + w <= 12`, `y >= 0`, `h` in `1..24`), allowlisted widget types, and regex rejection of HTML tags, scripts, and inline event handlers.
- **HTTP routes** (`services/loop-engine/src/loop_engine/api.py`): `GET /api/v1/studio/rooms/{room_id}/layout` and `POST /api/v1/studio/rooms/{room_id}/layout` dispatching `add_widget`, `move_resize_widget`, `remove_widget`, `set_widget_props`, and `undo_layout`.
- **Opt-in `hub-mcp` tools** (`services/mcp/src/hub_mcp/studio.py`, `services/mcp/src/hub_mcp/server.py`): registered only when `HUB_MCP_STUDIO_ENABLED=1`, preserving the default 39-tool inventory contract.
- **On-the-fly local prompt compiler** (`services/loop-engine/src/loop_engine/prompt_compiler.py`, `POST /api/v1/prompt/compile`): combines `effort_router` (`W27-S2`) with grounded capability pointers and an optional fail-open local OpenAI-compatible GPU endpoint (`LOCAL_PROMPT_COMPILER_URL`, timeout capped at `3.0s`), returning D-0005 6+2 pillar checks and `compiler_backend` (`local_gpu` or `deterministic_local`).

## Acceptance criteria

- All 5 Studio operations plus undo, 12-column bounds validation, HTML/JS injection rejection, history capping, and SQLite persistence pass in `services/loop-engine/tests/test_studio_api_and_prompt_compiler.py`.
- `compile_prompt` deterministic fallback, downshift warnings, grounded pointers, and mocked local GPU compilation pass in `services/loop-engine/tests/test_studio_api_and_prompt_compiler.py`.
- Opt-in `hub-mcp` Studio tools remain hidden by default (`services/mcp/tests/test_tool_inventory.py`) and register when `HUB_MCP_STUDIO_ENABLED=1` (`services/mcp/tests/test_studio_tools.py`).

## Not in scope

- Executing arbitrary HTML, SVG, or JavaScript inside Studio widgets.
- Sending secrets or credentials to `LOCAL_PROMPT_COMPILER_URL`.
