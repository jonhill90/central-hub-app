---
id: SPEC-0105
kind: spec
title: Unified inline widget-grid editor and right widget drawer
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Spec 0105: Unified inline widget-grid editor and right widget drawer

## Context

Prior to Wave 41, Central Hub had two competing edit layouts:

1. The legacy left-sidebar modal editor (`HubSelfEditor.tsx`), which covered the live page with an opaque overlay whenever Studio Mode opened.
2. The inline `OverviewWidgetGrid` (`react-grid-layout`) pattern already used cleanly on Agent Profile pages.

Operators asked to collapse both into ONE clean inline visual workspace builder across every user page (while keeping fixed Meta-Platform foundation pages locked), add an owner-approved right-docked Widget Catalog Drawer (`RightWidgetDrawer.tsx`, closed by default), and expose all 11 built features as real, live drop-in widgets.

## Approach

- **Delete `HubSelfEditor.tsx`:** Extract `HUB_ICONS` and `STUDIO_NAV_DRAG_MIME` into `services/web/src/components/studio/hub-icons.ts`, update `CleanSidebarNav.tsx`, and remove all imports/mounts of `HubSelfEditor`.
- **Generalize Inline Editing (`HubInlineWidgetGrid.tsx`):** Reuse `react-grid-layout` (`GridLayout` + `useContainerWidth`, zero new npm dependencies) directly inside `<main>` on native Studio pages (`/`, `/studio`, `/p/[slug]`) and on every editable route page. Include drag handles, move up/down, width cycling/config, remove, Undo/Redo, Reset / Restore built-in, and 3-mode route slot toggle (`replace`, `above`, `below`).
- **Lock Fixed Meta-Platform Pages (`isFixedMetaPlatformPath`):** Keep only Settings (`/profile`, `/developer/*`), Integrations/Packs (`/connect`, `/connect/*`), and Auth/Starter Setup (`/setup`, `/login`, `/auth/*`) non-editable in Studio.
- **Right-Docked Widget Catalog Drawer (`RightWidgetDrawer.tsx`, `D-0028`):** Closed on default load; opens on the right (`width: min(380px, 92vw); z-index: 60`) when `+ Add Widget` is clicked; dismissible via Close button and `Escape`. Searches and filters all catalog blocks plus all discovered pack telemetry widgets.
- **11 Real Live Feature Widgets (`LiveFeatureWidgets.tsx` + `BLOCK_CATALOG`):**
  1. `OpsBrief` (`/api/v1/ops/brief`)
  2. `Speedrun` (`/api/v1/speedrun`)
  3. `TechTree` (`/api/v1/tech-tree`)
  4. `NowStrip` (`<NowStrip />`)
  5. `TasteConstraintDeck` (`<TasteConstraintDeck />`)
  6. `DecisionCards` (`<DecisionCards />`)
  7. `AgentRoster` (live `agents`)
  8. `SubagentChat` (`/api/v1/chat/subagents`)
  9. `ScreensWall` (`/api/v1/screens/wall`)
  10. `Dictionary` (`/api/v1/dictionary`)
  11. `pack-widget` (19-pack telemetry via `PackWidgetBlock` + `/api/v1/packs/widgets`)

## D-0005 6+2 Pillars

- **Reliability:** Graceful standby states for 503/offline API routes; untouched route pages are automatically pruned on close.
- **Security:** Fixed Meta-Platform routes (auth, setup, integrations, settings) stay locked outside Studio editing; no raw HTML injection or new runtime deps.
- **Operational Excellence:** One canonical inline editor removes modal-vs-grid confusion and keeps page state persisted via existing `HubWorkspaceProvider`.
- **Cost Optimization:** `$0` extra dependencies; reuses `react-grid-layout` already in `package.json`.
- **Performance Efficiency:** Live feature widgets lazy-fetch on mount so initial page paint is never blocked; `RightWidgetDrawer` is unmounted when closed.
- **Sustainability:** CSS variables only (zero hex color literals) and clean single-module icon registry (`hub-icons.ts`).
- **Replaceability:** All pages and widgets serialize to plain JSON `HubWorkspaceDoc` with zero vendor lock-in.
- **Understandability:** Explicit toolbar, per-card drag handles, searchable right drawer, and focused Vitest coverage (`w41-unified-inline-widget-editor.test.ts`).

## Acceptance criteria

- `services/web/src/components/studio/HubSelfEditor.tsx` is deleted with zero remaining imports or mounts.
- Every user page is editable inline via `HubInlineWidgetGrid.tsx`; only `isFixedMetaPlatformPath()` routes stay locked.
- `RightWidgetDrawer.tsx` is closed by default, docks on the right (`right: 0`, `z-index: 60`), and closes on `X` and `Escape`.
- All 11 live feature widget types are registered in `BLOCK_CATALOG` and rendered by `HubBlockRenderer.tsx`.
- Zero new runtime npm dependencies, zero hex color literals in touched/new files, and `tsc`, `vitest`, `next build`, `check_docs.py`, and `check_adr_guards.py` pass.

## Exit Path

All workspace pages and widget layouts serialize to plain JSON `HubWorkspaceDoc` records (`gridX`, `gridY`, `gridW`, `gridH`, `colSpan`, `routeSlotMode`) independent of `react-grid-layout`. Any replacement grid engine can consume the same JSON document directly with zero migration loss.
