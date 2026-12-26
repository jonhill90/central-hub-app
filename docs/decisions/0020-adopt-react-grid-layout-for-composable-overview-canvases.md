---
id: D-0020
kind: adr
title: Adopt MIT react-grid-layout for composable agent overview canvases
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
revisit-when: CSS Grid subgrid drag-and-drop primitives replace the need for a client grid library
accepted-evidence:
  approved-by: owner
  approved-at: 2026-12-26T09:13:49Z
  approved-commit: 1327bc8173f6462e8384215fd27a6fcb2adc67b2
  approval-ref: owner overnight approval directive (2026-12-26T09:13:49Z) authorizing W31-S3 formalization of MIT react-grid-layout as the 10th runtime dependency; approved-commit records the origin/main base commit at approval time, prior to the W31-S3 implementation commit
  approval-names: owner (overnight approval directive 2026-12-26T09:13:49Z; base origin/main 1327bc8173f6462e8384215fd27a6fcb2adc67b2)
  check: python3 scripts/check_docs.py
  merged: promoted on branch w31/s3-linkedin-profile-and-agy-ui
---

# Adopt MIT react-grid-layout for composable agent overview canvases

## Context and Problem Statement

The redesigned Agent Profile Overview (`OverviewWidgetGrid.tsx`) lets operators drag, resize, persist, and reset modular widget cards (About, role KPIs, activity, active run, memory, routing) without building a fragile custom pointer-math grid engine. Central Hub enforces strict FOSS-only dependencies (`STD-0006`) and a locked runtime dependency inventory in `services/web/package.json`.

## Decision Drivers

- **Replaceability (strict FOSS, STD-0006):** `react-grid-layout` is MIT-licensed with no open-core paywalled edition.
- **Cost Optimization:** `$0` license cost and `@types/react-grid-layout` kept strictly in `devDependencies`.
- **Reliability and Operational Excellence:** mature drag/resize collision handling, responsive breakpoints, and deterministic `localStorage` serialization (`hub.overviewGrid.v1.<agent>`).
- **Sustainability:** single focused runtime addition bringing `services/web/package.json` from 9 to 10 locked runtime dependencies.

## Considered Options

1. Add MIT `react-grid-layout` (`^3.1.0`) as the 10th runtime dependency in `services/web/package.json` (with `@types/react-grid-layout` in `devDependencies`).
2. Maintain a custom pointer-event drag/resize layout engine in-house.
3. Freeze Overview cards into a static non-composable layout.

## Decision Outcome

Chosen option: **1**. Add `react-grid-layout` (`^3.1.0`, MIT) to `services/web/package.json` `dependencies` and `@types/react-grid-layout` (`^1.3.6`, MIT) to `devDependencies`, updating the runtime dependency lock assertions from 9 to 10 dependencies ([spec 0094](../specs/0094-agent-profile-v2-in-app-agy-and-nav-cleanup.md)).

### Consequences

- Good: operators get reliable drag/resize widget composition on Agent Profile Overview without custom drag math.
- Good: strict FOSS compliance is preserved (`MIT`, `$0`, zero lock-in).
- Bad: adds one runtime npm package (`react-grid-layout`) to the web bundle.

### Confirmation

- `services/web/package.json` lists `react-grid-layout` in `dependencies` (10 runtime deps total) and `@types/react-grid-layout` in `devDependencies`.
- `services/web/tests/spec0081.test.ts` and `services/web/tests/design-spec-v1.test.ts` pass against the 10-dep lock.
- `cd services/web && npx tsc --noEmit && npm test && npm run build` exits 0.

### Exit path

Remove `react-grid-layout` and `@types/react-grid-layout` from `services/web/package.json`, replace `OverviewWidgetGrid.tsx`'s grid wrapper with a static CSS Grid layout reading the same widget IDs from `localStorage`, and update the runtime dependency lock back to 9 packages.

## Pros and Cons of the Options

### Option 1: Adopt MIT react-grid-layout

- Good: battle-tested MIT grid engine, responsive breakpoints, minimal custom code.
- Bad: one additional runtime dependency to track and audit.

### Option 2: Custom drag/resize engine

- Good: zero added dependency.
- Bad: high maintenance cost and edge-case bugs across viewports and touch devices.

### Option 3: Static Overview layout

- Good: simplest implementation and zero added dependency.
- Bad: removes operator-controlled layout composition.

## More Information

- Related: [spec 0094](../specs/0094-agent-profile-v2-in-app-agy-and-nav-cleanup.md), [D-0019](0019-constrain-ui-composition-to-five-schema-validated-studio-tools.md).
