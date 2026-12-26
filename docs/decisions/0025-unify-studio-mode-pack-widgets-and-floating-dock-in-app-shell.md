---
id: D-0025
kind: adr
title: Unify Studio Mode, pack widgets, and floating dock in app shell
status: proposed
date: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: Studio Mode needs collaborative multi-user CRDT editing or a separate design-canvas runtime
---

# Unify Studio Mode, pack widgets, and floating dock in app shell

## Context and Problem Statement

Central Hub previously maintained three separate customization surfaces (`HubSelfEditor` on the shell, `CustomizeStudio.tsx` on `/agents`, and `StudioPresetsAndWidgets.tsx` on `/studio?view=presets`). Pack widgets could not be placed on arbitrary routes, and operators had no site-wide element picker or screen-wide annotation overlay to drive AI-assisted edits.

## Decision Drivers

- **Understandability & Sustainability:** maintain one canonical Studio editing engine instead of three drifting silos.
- **FOSS & Zero New Dependencies:** reuse existing React, Lucide icons, CSS custom properties, and `lib/studio-widget-helpers.ts` drawing primitives.
- **Security & Honesty:** avoid `dangerouslySetInnerHTML`, keep honest `live` vs `manifest_ready` badges, and fall back cleanly to localStorage when backend APIs are absent.
- **No Right-Side Drawers:** anchor contextual AI/pick/draw controls in a compact bottom-center floating dock.

## Considered Options

1. Promote `pack-widget` into `BLOCK_CATALOG`/`HubBlockRenderer`, mount a bottom-center `FloatingStudioDock` globally in `Shell.tsx`, and delete `CustomizeStudio.tsx` and `StudioPresetsAndWidgets.tsx` in the same PR.
2. Keep the three separate editors and duplicate pack-widget pickers into each page.
3. Introduce an external third-party visual builder SDK or browser extension dependency.

## Decision Outcome

Chosen option: **1** ([SPEC-0102](../specs/0102-unified-site-wide-studio-and-pack-widgets.md)).

### Consequences

- Good: every route supports all 19+ integration packs' widgets, presets, click-to-pick element chips, draw-on-screen SVG annotations, and live AI prompt ops from one bottom-center dock.
- Good: removes two disconnected silo components in the same change.
- Bad: `HubSelfEditor.tsx` and `FloatingStudioDock.tsx` carry broader responsibility and must be kept modular (`PackWidgetBlock.tsx`).

### Confirmation

Verified by `services/web/tests/w37-s1-unified-site-studio.test.ts`, updated `services/web/tests/w33-s2-studio-presets-and-widgets.test.ts`, `npx tsc --noEmit`, `npm test`, `npm run build`, and `python3 scripts/check_docs.py`.

### Exit path

Remove the `FloatingStudioDock` mount in `Shell.tsx` and disable the `pack-widget` catalog entry in `hub-workspace-doc.ts`; all persisted documents remain standard Central Hub JSON.

## Pros and Cons of the Options

- **Option 1 (Unified shell Studio + floating dock):** single source of truth, zero new deps, works on every route.
- **Option 2 (Separate silos):** ongoing drift and inconsistent UX across routes.
- **Option 3 (External SDK/extension):** adds dependency lock-in and breaks in-app portability.

## More Information

- Related spec: [SPEC-0102](../specs/0102-unified-site-wide-studio-and-pack-widgets.md).
- Related decisions: [D-0019](0019-constrain-ui-composition-to-five-schema-validated-studio-tools.md).
