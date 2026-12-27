---
id: SPEC-0120
kind: spec
title: Postgres parity, honest UI surfaces, and dead-code subtraction
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w57-s1c-builder
related: [D-0043, SPEC-0119, D-0042, D-0041, D-0038]
---

# Postgres parity, honest UI surfaces, and dead-code subtraction

## Context

Wave 57 closes parity gaps between the SQLite local store and the `c1` Postgres backend, tightens runtime safety and observability across `hub-brain-index.py`, `hub-mcp`, `pack_admission.py`, `agy_adapter.py`, and `api.py`, replaces stubbed or misleading UI displays with honest live data, and subtracts verified zero-import frontend components.

## Approach

### 1. `c1` Postgres Parity

- Implement `PgHarnessEventsStore.list_events(after_id=...)` so incremental event polling matches the SQLite store contract on `c1`.
- Implement `PgPreferencesStore.get_ontology_projection()` so ontology preference projections resolve identically on Postgres without falling back to empty defaults.

### 2. Indexing, MCP Sessions, and Pack Integrity

- Route `.jsonl` transcript files in `hub-brain-index.py` so session transcripts are indexed through the structured transcript handler instead of generic text fallback.
- Register live sessions in `hub-mcp` and emit `notify_tools_list_changed` when the available toolset updates.
- Extend `pack_admission.py` SHA-256 verification coverage to include `.py` and `.wasm` pack artifacts alongside existing manifest files.

### 3. Adapter Safety, API Logging, and Visual Graph Author

- Enforce the `--sandbox` + `--dangerously-skip-permissions` mutual-exclusion/safety guard in `agy_adapter.py` (`RB-0317`).
- Log unhandled HTTP 500 errors with `logging.exception` in `api.py` so production failures retain tracebacks.
- Persist and display the exact saved filename in `VisualGraphAuthor`.

### 4. Honest-UI Live Surfaces

- Bind `AgentExperienceTab`, `HubBlockRenderer`, and the `TechTreeWidget` link to live backend data and real routes, removing placeholder or dead display paths.

### 5. Verified Dead-Code Subtraction

- Remove 13 verified zero-non-test-import files under `services/web/src/` (`2,044` LOC total):
  - `components/studio/StudioWidgets.tsx` (`206` LOC) and its sole consumer target `lib/studio.ts` (`625` LOC)
  - `components/AgentRosterSheet.tsx` (`144` LOC)
  - `components/BacklogSummaryCard.tsx` (`35` LOC)
  - `components/ChatActionDrawers.tsx` (`149` LOC)
  - `components/CoordinationGraphSvg.tsx` (`268` LOC)
  - `components/CoordinationTimeline.tsx` (`92` LOC)
  - `components/GraphCatalog.tsx` (`48` LOC)
  - `components/GraphThumb.tsx` (`18` LOC)
  - `components/HomeBrush.tsx` (`28` LOC)
  - `components/PinFeedbackOverlay.tsx` (`274` LOC)
  - `components/RunTaskDag.tsx` (`50` LOC)
  - `components/WorkDagSvg.tsx` (`107` LOC)

## Acceptance criteria

- `PgHarnessEventsStore.list_events(after_id=...)` and `PgPreferencesStore.get_ontology_projection()` match SQLite behavior.
- `hub-brain-index.py` routes `.jsonl` transcripts properly; `hub-mcp` registers live sessions and emits `notify_tools_list_changed`.
- `pack_admission.py` hashes `.py` and `.wasm` files; `agy_adapter.py` enforces `RB-0317`; `api.py` logs 500 tracebacks with `logging.exception`.
- `VisualGraphAuthor` reports the exact saved filename; `AgentExperienceTab`, `HubBlockRenderer`, and `TechTreeWidget` render honest live state.
- All 13 deleted frontend files have zero remaining imports, and `npx tsc --noEmit`, `npm test`, and `npm run build` pass.
- `python3 scripts/check_docs.py` and `python3 scripts/codex_lint.py` pass with zero errors.
