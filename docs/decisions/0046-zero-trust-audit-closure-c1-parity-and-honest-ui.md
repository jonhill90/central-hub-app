---
id: D-0046
kind: adr
title: Zero-trust audit closure for c1 parity and honest UI
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w61-s1b-frontend
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: graph authoring adds server-side schema dry-run validation or governance change history moves to a dedicated event stream
---

# Zero-trust audit closure for c1 parity and honest UI

## Context and Problem Statement

The 2026-12-27 zero-trust audit found that several web routes and components masked errors, missing configuration, or empty indexes with optimistic local state or sample fixtures. Operators need every live view and mutation path to reflect actual backend state without silent mock fallbacks.

## Decision Drivers

- Never fake `running`, `PASS`, `manifest_ready`, or clean-index status when data is missing or upstream requests fail.
- Keep all mutations routed through real same-origin/RBAC-guarded API endpoints.
- Preserve the locked 9-dependency `services/web/package.json` footprint and zero-hex design token rule.

## Considered Options

1. **Close all frontend honesty and wiring gaps directly in existing routes and components.**
2. Hide incomplete controls behind a feature flag and defer backend wiring.
3. Keep optimistic local fallbacks while adding warning tooltips.

## Decision Outcome

Adopt Option 1:

- Update `toLoopEngineGraphV1`, `/api/v1/graphs`, and `VisualGraphAuthor.tsx` to preserve bounded retry semantics, propagate real HTTP error codes, and expose a `Dry Run` / `Live Run` toggle.
- Add `/api/v1/screens/takeovers` and `/api/v1/screens/[tileId]/takeover` proxy routes and wire `ScreenWallClient.tsx` to them with explicit error reporting.
- Point `LiveAgentTraceWidget` to `/api/v1/runs?limit=10`, strip Live-mode mock leaks from `AgentProfileData.ts`, wire hero Pause and `AgentAccessTab` stop-state sync to `emergency-stop`, and render explicit `Not indexed yet`, `error`, and `unknown` states in `HubBrainWidget.tsx`, `PackWidgetBlock.tsx`, and `emergency-stop/route.ts`.

### Consequences

- **Positive:** Operators see real upstream failures, real run traces, and truthful empty/unconfigured states across `/graphs`, `/screens`, `/agents/[id]`, and Studio widgets.
- **Negative:** Callers relying on HTTP `200` error masking from `/api/v1/graphs` or synthetic `state: 'running'` from unconfigured `emergency-stop` must handle honest error and `unknown` responses.

### Confirmation

Verified by `npx tsc --noEmit`, `npm test -- --run`, `NEXT_DIST_DIR=.next-w61 npm run build`, `python3 scripts/check_docs.py`, and `python3 scripts/codex_lint.py`.

### Exit path

Revert the Wave 61 S1b commit cleanly via `git revert`.

## Pros and Cons of the Options

### Option 1: Close gaps directly

- **Good:** Eliminates false-green states and fake local controls with minimal diff surface.
- **Bad:** Exposes backend gaps visibly until companion backend slices deploy.

### Option 2: Feature-flag controls

- **Good:** Avoids surfacing unconfigured backend errors.
- **Bad:** Leaves operators without working takeover or live-run controls.

### Option 3: Keep fallbacks with tooltips

- **Good:** Minimal behavior change.
- **Bad:** Fails zero-trust honesty standards and still misleads automated checks.

## More Information

- Specification: `docs/specs/0123-zero-trust-audit-closure-c1-parity-and-honest-ui.md` (`SPEC-0123`).
- Related decisions: `D-0045`, `D-0044`, `D-0043`.
