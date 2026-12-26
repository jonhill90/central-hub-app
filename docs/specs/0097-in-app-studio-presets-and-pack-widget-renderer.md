---
id: SPEC-0097
kind: spec
title: In-app Studio presets, live pack widget renderer, and theme/density toggles
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0097: In-app Studio presets, live pack widget renderer, and theme/density toggles

## Context

`SPEC-0091` added the constrained 5-tool Studio Layout API (`GET/POST /api/v1/studio/rooms/{room_id}/layout`) and `SPEC-0092` added the dynamic `GET /api/v1/packs/widgets` feed across all 19 Dual-Unlock Integration Packs. Operators need a single, zero-dependency, token-driven Studio surface in `services/web` to apply 1-click room presets, pick and arrange live pack widgets with bounded Undo, and toggle `hill90` dark / `light` theme and `comfortable` / `compact` density without editing code.

## Approach

- **Next.js BFF routes**:
  - `GET /api/v1/packs/widgets` (`services/web/src/app/api/v1/packs/widgets/route.ts`): proxies to `loop-engine` when `LOOP_ENGINE_API_URL` is configured; otherwise dynamically reads `packs/*/pack.json` with honest `source: "pack-manifests"`, `status: "manifest_ready"`, and `measured: false`.
  - `GET/POST /api/v1/studio/rooms/[roomId]/layout` (`services/web/src/app/api/v1/studio/rooms/[roomId]/layout/route.ts`): validates `room_id`, `X-Central-Hub-Action: 1`, and the 5 allowed operations (`add_widget`, `move_resize_widget`, `remove_widget`, `set_widget_props`, `undo_layout`), returning honest `available: false` when `LOOP_ENGINE_API_URL` is unset.
- **Pure Studio presets & 5-tool mirror** (`services/web/src/lib/studio-presets.ts`): defines three 1-click presets (`Operator Command`, `Agent Fleet Wall`, `Minimal Focus`), bounds validation (`x + w <= 12`, `MAX_STUDIO_HISTORY = 20`), `applyRoomOpLocal()`, `buildPresetOps()`, `buildPackWidget()`, `filterPackWidgetGroups()`, and `applyAppearanceAttributes()`.
- **Studio Presets & Pack Widgets view** (`services/web/src/components/studio/StudioPresetsAndWidgets.tsx`, mounted at `/studio?view=presets` via `StudioWorkspaceClient.tsx` and `page-views.ts`):
  - Displays honest sync badge (`Live loop-engine` / `Local preview fallback`).
  - Provides 1-click room preset cards, bounded Undo, 12-column active canvas with move/resize/remove controls, and searchable picker across all 19 packs.
  - Exposes accessible `Hill90 Dark` / `Light` theme toggle (`data-theme-preset`, `data-theme`) and `Comfortable` / `Compact` density toggle (`data-density`) persisted via `HubWorkspaceProvider`.
- **Styling** (`services/web/src/styles/tinker-v2.css`): CSS custom properties only, zero hex color literals, responsive 12-column grid.

## Acceptance criteria

- `services/web/tests/w33-s2-studio-presets-and-widgets.test.ts` passes: preset application + Undo, bounds validation, pack widget picker rendering across all 19 packs, theme/density toggle attributes, zero hex literals, and locked runtime dependencies.
- `npx tsc --noEmit`, `npm test`, `npm run build`, and `python3 scripts/check_docs.py` all exit `0`.
- Zero new runtime npm dependencies in `services/web/package.json`.

## Not in scope

- Executing arbitrary HTML, SVG, or JavaScript inside Studio widgets.
- Modifying `scripts/starter_hub_migrate.py`, `packs/tech-tree.json`, or `docs/specs/0096-*`.
