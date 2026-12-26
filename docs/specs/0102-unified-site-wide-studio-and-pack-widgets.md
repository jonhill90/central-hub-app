---
id: SPEC-0102
kind: spec
title: Unified site-wide Studio Mode, 19-pack widgets on every route, and floating bottom dock
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0102: Unified site-wide Studio Mode, 19-pack widgets on every route, and floating bottom dock

## Context

Previously, Central Hub fragmented customization across three disconnected surfaces: the site-wide `HubSelfEditor` (which lacked integration pack widgets and a floating AI edit dock), `CustomizeStudio.tsx` on `/agents`, and `StudioPresetsAndWidgets.tsx` on `/studio?view=presets`. Operators need one unified Studio Mode across EVERY route, with all discovered integration pack widgets available as first-class blocks and a bottom-center floating dock combining element picking, screen-wide annotation drawing, and live AI prompt execution.

## Approach

- **First-class `pack-widget` block (`services/web/src/lib/hub-workspace-doc.ts`, `services/web/src/components/studio/PackWidgetBlock.tsx`, `services/web/src/components/studio/HubBlockRenderer.tsx`):**
  - Registers `pack-widget` in `BLOCK_CATALOG` storing `{ packId, widgetId, title, kind, colSpan }` plus optional `description`, `accent`, `dataSource`, `packName`, and `status`.
  - Renders all 8 typed widget kinds (`stat-strip`, `status-list`, `data-table`, `log-stream`, `timeline`, `key-value`, `action-bar`, `live-feed`) using shared cached fetches from `GET /api/v1/packs/widgets` with honest `live` vs `manifest_ready` badges and inline Studio Mode resize/kind-swap/move/delete controls.
- **Unified Studio Editor (`services/web/src/components/studio/HubSelfEditor.tsx`):**
  - Adds a searchable `Packs` tab grouped by all discovered packs from `/api/v1/packs/widgets`, 1-click page presets (`STUDIO_PRESETS`), and full `pack-widget` inspector controls alongside existing theme and density settings.
- **Global Bottom-Center Floating Studio Dock (`services/web/src/components/studio/FloatingStudioDock.tsx`, mounted in `Shell.tsx`):**
  - Anchored at bottom-center as a collapsible pill/bar whenever Studio Mode is active on any route (no right-side slide-out drawers).
  - **Pick Element:** highlights hovered DOM elements using CSS-token outlines and captures `{ selector, blockId, packId, widgetId, tag, role, label, rect }` as a removable chip (`Escape` or click exits).
  - **Draw on Screen:** toggles a transparent full-viewport SVG annotation overlay over any live route reusing `lib/studio-widget-helpers.ts` drawing primitives (`pen`, `circle`, `rect`, `arrow`, undo, clear, `Escape` exits) and attaches the annotated SVG markup and viewport coordinates straight into the floating AI chat prompt payload.
  - **Floating AI Chat Bar:** displays live `GET /api/v1/harnesses/agy/status` (`connected` / `cli_available`), immediately executes multi-pack `add_widget`, `remove_widget`, `move_widget`, `apply_preset`, theme/density switching, and `undo` against `HubWorkspaceProvider` + `/api/v1/studio/rooms/[roomId]/layout` (with localStorage fallback), and compiles/dispatches deeper edits via `POST /api/v1/prompt/compile` (`{ text, context }` -> `clean_prompt`) and `POST /api/v1/intake` (`{ title, prompt, source_harness }`).
- **Silo subtraction:**
  - Deletes `services/web/src/components/agent-profiles/CustomizeStudio.tsx` and migrates `AgentBentoTabs.tsx` to launch global Studio Mode for `/agents`.
  - Deletes `services/web/src/components/studio/StudioPresetsAndWidgets.tsx` and migrates `StudioWorkspaceClient.tsx` (`?view=presets`) into a launcher for the unified `HubSelfEditor`.

## Acceptance criteria

- `pack-widget` renders across all 8 typed widget kinds on every route via `HubBlockRenderer` and `PackWidgetBlock`.
- `FloatingStudioDock` exposes **Pick Element**, **Draw on Screen**, and the live AI chat bar with `agy` status on every route when Studio Mode is ON.
- Both legacy silo files are deleted with zero new npm dependencies, zero hex color literals in touched `services/web/src/` files, zero right-side slide-out drawers, and zero private host/path leaks.
- `npx tsc --noEmit`, `npm test`, `npm run build`, and `python3 scripts/check_docs.py` all exit `0`.

## Not in scope

- Executing arbitrary scripts or injecting unsanitized HTML/SVG inside widgets.
- Changing backend `loop-engine` room layout persistence contracts.
