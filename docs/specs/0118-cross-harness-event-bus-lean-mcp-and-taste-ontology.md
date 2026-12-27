---
id: SPEC-0118
kind: spec
title: Cross-harness event bus lean hub-mcp profile taste ontology and transcripts
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w55-s1a-builder
related: [D-0041, SPEC-0115, SPEC-0117, D-0038, D-0040]
---

# Cross-harness event bus lean hub-mcp profile taste ontology and transcripts

## Context

Multi-harness coordination across `rex`, `t3`, `grok`, and existing runtimes needs monotonic cursor pagination and step-timing fields on a unified event endpoint, a lean `<=18`-tool `hub-mcp` profile to reduce prompt overhead, a live API projection from stored preferences into Living Knowledge Graph edges, and opt-in secret-scrubbed session transcript recall in `HubBrain`.

## Approach

### 1. Cross-Harness Event Bus (`GET/POST /api/v1/events`)

- Extend `ALLOWED_HARNESSES` in `services/loop-engine/src/loop_engine/harness_events.py` with `rex`, `t3`, and `grok`.
- Add optional step-timing fields (`brief`, `build`, `review`, `ci`, `tokens_per_sec`) and context fields (`host`, `model`) with idempotent SQLite column migration.
- Expose monotonic integer cursor pagination (`?after_id=...` returning ascending `id > after_id` and `next_after_id`) on `GET /api/v1/events` and `GET /api/v1/workbench/harness/events`.

### 2. Lean `hub-mcp` Profile (`HUB_MCP_PROFILE=lean` / `?profile=lean`)

- Add `services/mcp/src/hub_mcp/profile.py` defining `LEAN_TOOLS` (15 curated high-frequency tools, `<= 18`).
- Keep `full` as the default profile so the existing 39-tool inventory contract remains unchanged unless opted in via `HUB_MCP_PROFILE=lean` or `?profile=lean`.
- Provide `register_tools_changed_listener` and `notify_tools_list_changed` emitting JSON-RPC `notifications/tools/list_changed` notifications when dynamic pack tools update.

### 3. Taste-to-Ontology Projection (`GET /api/v1/preferences/ontology`)

- Wire `taste_ontology.project_preferences_to_graph` into `PreferencesStore.get_ontology_projection`.
- Expose `GET /api/v1/preferences/ontology` returning Living Graph `facts`, `meta`, and `counts` with `PREFERS`, `CONSTRAINS`, and `DECIDED_BY` edges while keeping `GET /api/v1/preferences` backward-compatible.

### 4. Opt-in Scrubbed Session Transcript Indexing (`HubBrain`)

- Add `--include-transcripts` and `--transcripts-dir` to `scripts/hub-brain-index.py` plus `HubBrain.index_transcripts`.
- Support `.jsonl`, `.md`, and `.txt` transcripts with incremental SHA-256 skip, strict `scrub_document_text()` redaction before storage, and hard exclusion of any `profile/Jon` or private credential path.

## Acceptance criteria

- `rex`, `t3`, and `grok` events validate, persist step-timing fields, and paginate monotonically via `?after_id=...` with `next_after_id`.
- `HUB_MCP_PROFILE=lean` and `?profile=lean` filter `hub-mcp` to `<= 18` tools while `full` preserves all 39 default tools, and `notify_tools_list_changed` dispatches `notifications/tools/list_changed`.
- `GET /api/v1/preferences/ontology` returns `PREFERS`, `CONSTRAINS`, and `DECIDED_BY` edges while `GET /api/v1/preferences` stays backward-compatible.
- `HubBrain.index_transcripts` scrubs secrets, excludes `profile/Jon` and credential files, skips unchanged SHA-256 files, and searches in `< 50ms` on local test corpora.
- `python3 scripts/check_docs.py` and `python3 scripts/codex_lint.py` pass with zero `D-0013` leaks.
