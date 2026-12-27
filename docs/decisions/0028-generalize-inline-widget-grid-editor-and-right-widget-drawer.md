---
id: D-0028
kind: adr
title: Generalize inline widget-grid editor and approve right widget drawer
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w41-s1-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: react-grid-layout is replaced or Studio editing needs collaborative multi-user CRDT sync
---

# Generalize inline widget-grid editor and approve right widget drawer

## Context and Problem Statement

Central Hub previously mounted a duplicate full-screen modal editor (`HubSelfEditor.tsx`) alongside the inline `react-grid-layout` `OverviewWidgetGrid` pattern. The owner requested removing the duplicate modal editor, generalizing inline widget-grid editing across every user page, locking only fixed Meta-Platform foundation pages, and adding a right-docked Widget Catalog Drawer (closed by default) that surfaces all 11 built features as real drop-in widgets.

## Decision Drivers

- Eliminate the duplicate second edit layout and avoid opaque full-screen overlays when entering Studio Mode.
- Reuse the existing FOSS `react-grid-layout` dependency with zero new runtime packages (`STD-0006`).
- Respect the explicit owner override permitting a right-docked `RightWidgetDrawer` strictly for the `+ Add Widget` catalog when toggled open.
- Keep auth, setup, settings, and integrations/packs pages protected from accidental layout edits.

## Considered Options

1. **Delete `HubSelfEditor.tsx`, generalize inline `HubInlineWidgetGrid.tsx`, and mount right-docked `RightWidgetDrawer.tsx` on demand.**
2. Keep `HubSelfEditor.tsx` as a secondary modal editor alongside inline editing.
3. Place the widget catalog in a bottom modal instead of a right-docked drawer.

## Decision Outcome

Adopt Option 1:

- Remove `HubSelfEditor.tsx` and extract shared `HUB_ICONS` / `STUDIO_NAV_DRAG_MIME` into `hub-icons.ts`.
- Edit every user page inline inside `<main>` via `HubInlineWidgetGrid.tsx` (`replace`, `above`, `below` route slot modes supported).
- Lock only fixed Meta-Platform foundation pages via `isFixedMetaPlatformPath()` (`/profile`, `/developer/*`, `/connect`, `/connect/*`, `/setup`, `/login`, `/auth/*`).
- Approve the right-docked `RightWidgetDrawer.tsx` (`data-testid="right-widget-drawer"`, `position: fixed; right: 0; top: 56px; bottom: 0; width: min(380px, 92vw); z-index: 60`, closed by default, dismissible via `X` and `Escape`) while keeping non-Studio detail popups as centered modals.
- Register all 11 built features as live drop-in widget types in `BLOCK_CATALOG` and `HubBlockRenderer.tsx`.

### Consequences

- **Positive:** One consistent inline editing model across the app, zero modal overlap, real drop-in widgets for every major Central Hub feature, and less code to maintain (`HubSelfEditor.tsx` deleted).
- **Negative:** Existing tests referencing `HubSelfEditor.tsx` must be updated to target `hub-icons.ts`, `HubInlineWidgetGrid.tsx`, and `RightWidgetDrawer.tsx`.

### Confirmation

Verified by `services/web/tests/w41-unified-inline-widget-editor.test.ts`, `npx tsc --noEmit`, `npm test`, `npm run build`, `python3 scripts/check_docs.py`, `python3 scripts/check_adr_guards.py`, and live browser screenshot proof in Orchestrator.

### Exit path

All workspace layouts remain plain JSON `HubWorkspaceDoc` objects independent of `react-grid-layout`. Any future grid renderer can read the same `gridX`/`gridY`/`gridW`/`gridH` block props directly.

## Pros and Cons of the Options

### Option 1: Delete `HubSelfEditor.tsx`, generalize inline `HubInlineWidgetGrid.tsx`, and mount right-docked `RightWidgetDrawer.tsx`

- **Good:** Single editing model across every user page, zero opaque full-screen modal, zero new npm dependencies.
- **Bad:** Requires updating tests that previously asserted against `HubSelfEditor.tsx`.

### Option 2: Keep `HubSelfEditor.tsx` as a secondary modal editor

- **Good:** Zero short-term migration cost.
- **Bad:** Keeps duplicate editing layouts and violates the owner directive to delete the modal editor.

### Option 3: Put the widget catalog in a bottom modal

- **Good:** Avoids a right-docked drawer.
- **Bad:** Obscures lower grid rows while adding widgets and contradicts the explicit owner override.

## D-0005 6+2 Pillars

- **Reliability:** Graceful empty/offline states on all live widgets; untouched route pages pruned on exit.
- **Security:** Fixed Meta-Platform foundation routes stay locked; zero new runtime dependencies.
- **Operational Excellence:** Removes duplicate edit surface and consolidates Studio triggers into the inline toolbar + `FloatingStudioDock`.
- **Cost Optimization:** `$0` extra spend; pure FOSS reuse of `react-grid-layout`.
- **Performance Efficiency:** Drawer is unmounted until opened; live widgets lazy-fetch asynchronously.
- **Sustainability:** CSS custom properties only (zero hex literals); shared `hub-icons.ts` module.
- **Replaceability:** Plain JSON `HubWorkspaceDoc` schema; grid renderer is swappable.
- **Understandability:** Clear inline toolbar controls, keyboard `Escape` precedence (Pick/Draw -> Drawer -> Studio), and direct unit tests.

## More Information

- Specification: `docs/specs/0105-unified-inline-widget-grid-editor-and-right-widget-drawer.md` (`SPEC-0105`).
- Supersedes no existing ADR; narrows `D-0025` for the owner-approved right-docked `+ Add Widget` catalog drawer only.
