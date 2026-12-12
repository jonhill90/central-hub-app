---
id: SPEC-0083
kind: spec
title: Project rooms, direct-manipulation Studio drag-and-drop and action-gated tutorial HUD
status: proposed
created: 2026-12-12
updated: 2026-12-12
supersedes: []
superseded-by:
---

# Spec 0083: Project rooms, direct-manipulation Studio drag-and-drop and action-gated tutorial HUD

## Context

`/chat` threads in spec 0043 bind each thread to one `agent_id` (`409 thread_agent_mismatch`) and display a flat thread list, while Studio (`HubSelfEditor.tsx`) appends palette blocks only to the end of a page and reorders blocks one step at a time via arrow buttons. Multi-agent collaboration across projects and direct canvas manipulation need four upgrades without adding external dependencies:

| Area | Baseline | Spec 0083 upgrade |
|---|---|---|
| Thread scoping & multi-agent collaboration | Single-agent `chat_threads`, no project filter, no retry idempotency | Project-scoped `chat_threads` (`project_id`, `mode: 'direct' \| 'room'`, `parent_thread_id`, `participants_json`) and `chat_messages` (`sender_agent_id`, per-thread `idempotency_key`) |
| `/chat` left rail & composer | Flat agent channel and thread list | Project Switcher -> Coordinator -> Multi-Agent Rooms (`#topic`) -> 1:1 Sessions with room participant pills, turn `sender_agent_id` badges, and `@agent` quick-mention chips |
| Studio layout manipulation | Append-only `+` click and `-1 / +1` arrow buttons | Pure `moveBlockToTarget` (with cycle guard) and `moveNavItem` helpers driving zero-dependency HTML5/pointer drag-and-drop across palette, nested `Columns` slots, and `Nav` drawers |
| Interactive onboarding | Static help copy | Opt-in `TutorialHud` (`Guide · 0/4`) persisted in `localStorage` (`hub_tutorial_progress_v1`) with `<= 14`-word action prompts advancing on live events |

## Approach

```mermaid
flowchart LR
  Proj["Project Switcher (All Projects | general | project_id)"]
  Coord["Coordinator Threads"]
  Room["Multi-Agent Topic Rooms (mode=room, #topic)"]
  Direct["1:1 Direct Sessions (mode=direct)"]
  LE["loop-engine (chat_threads + chat_messages, SQLite & PostgreSQL)"]

  Proj --> Coord --> LE
  Proj --> Room --> LE
  Proj --> Direct --> LE
```

### 1. Multi-agent topic rooms & per-thread idempotency (`chat_threads.py`, `workbench_chat.py`, `pg_checkpoint.py`)

- Additive `ALTER TABLE` migrations on both SQLite and PostgreSQL (`loop.chat_threads` and `loop.chat_messages`) add:
  - `chat_threads.project_id` (`TEXT NOT NULL DEFAULT 'general'`), `mode` (`'direct' | 'room'`, default `'direct'`), `parent_thread_id` (nullable `ct-...`), and `participants_json` (`TEXT NOT NULL DEFAULT '[]'`).
  - `chat_messages.sender_agent_id` (nullable `TEXT`) and `idempotency_key` (nullable `TEXT`, guarded by partial unique index `(thread_id, idempotency_key) WHERE idempotency_key IS NOT NULL`).
- `resolve_thread` preserves `409 thread_agent_mismatch` on `mode = 'direct'` threads and relaxes it when `mode = 'room'`, allowing multiple agents and human actors (`web:*`, `mcp:*`) to post sequentially in one room while recording `sender_agent_id` and merging participants into `participants_json`.
- When `POST /workbench/chat` (or `append_turn`) receives a `(thread_id, idempotency_key)` that already exists in `chat_messages`, it returns the original `cm-...` receipt without calling the upstream model provider or writing duplicate messages or usage rows.
- `GET /workbench/chat/threads` accepts optional `?project_id=` and `?mode=` filters; `services/web/src/lib/workbench-chat.ts` validates and forwards all new fields cleanly while rejecting credential-shaped values.

### 2. Project Switcher, Coordinator, Rooms & `@agent` composer (`TinkerChat.tsx`, `tinker-chat-state.ts`)

- The left rail adds a compact Project Switcher (`All Projects`, `general`, plus dynamic `project_id` slugs from threads) and a `+ Room / Thread` modal supporting `mode: 'room' | 'direct'`, `project_id`, lead agent selection, and sub-thread forking (`parent_thread_id`).
- Conversations group under **Coordinator**, **Multi-Agent Rooms**, and **1:1 Sessions**. Room headers display participant badges, message turns display `sender_agent_id` badges, and `@agent` quick-mention chips insert mentions and route room turns to the mentioned agent.

### 3. Direct-manipulation Studio drag-and-drop & Tutorial HUD (`hub-workspace-doc.ts`, `HubSelfEditor.tsx`, `HubBlockRenderer.tsx`, `TutorialHud.tsx`)

- `moveBlockToTarget(blocks, blockId, targetParentId, targetColIndex, targetIndex)` refuses self and ancestor-into-descendant cycles, adjusts same-list insertion indices, and feeds the 40-step undo/redo stack in `HubWorkspaceProvider.tsx`. `moveNavItem(items, itemId, targetGroup, targetIndex)` reorders items within or across sidebar drawers.
- Palette cards, canvas blocks, `Columns` slots, and `Nav` drawer items expose `<GripVertical>` drag handles with visible insertion bars while preserving `+` click and `ArrowUp` / `ArrowDown` keyboard controls for WCAG 2.2 AA accessibility.
- `TutorialHud.tsx` mounts opt-in (`Guide · 0/4`) in both Studio and `/chat`, persists completed checkpoints in `hub_tutorial_progress_v1`, dismisses on `Escape`, and advances strictly in order on real `hub-tutorial` events.

## Not in scope

- Dedicated `loop.projects` CRUD routes beyond slug-validated `chat_threads.project_id`.
- Automatic multi-hop autonomous agent-to-agent fan-out loops without an explicit turn request.

## Acceptance criteria

- Additive migrations upgrade pre-0083 SQLite and PostgreSQL databases in place, preserving existing rows and column ordering (`tests/test_chat_threads.py`, `tests/test_loop_schema_pg.py`).
- `mode='room'` threads accept sequential turns across `@coordinator`, `@builder-core`, `@reviewer`, external agents, and human actors with `sender_agent_id` and `participants` recorded, while `mode='direct'` threads still enforce `409 thread_agent_mismatch` (`test_multi_agent_room_relaxes_agent_mismatch_records_senders_and_updates_participants`).
- Retrying a turn with a matching `(thread_id, idempotency_key)` returns the original `cm-...` receipt with zero extra provider calls or duplicate rows (`test_idempotency_key_deduplicates_retries_per_thread_without_duplicate_calls_or_rows`).
- `moveBlockToTarget` refuses ancestor-into-descendant cycles and handles cross-column and top-level moves; `moveNavItem` moves items across drawers; `TutorialHud` enforces `<= 14`-word prompts and ordered event progression; `/chat` groups Coordinator, Multi-Agent Rooms, and 1:1 Sessions cleanly (`services/web/tests/project-rooms-studio-dnd.test.ts`).
- Zero new npm or Python dependencies, zero hex color literals in `services/web/src/`, and default `hub-mcp` tool inventory unchanged at 37 tools.
