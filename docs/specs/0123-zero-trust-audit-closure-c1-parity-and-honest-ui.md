---
id: SPEC-0123
kind: spec
title: Zero-trust audit closure for c1 parity and honest UI
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w61-s1b-frontend
related: [D-0046, SPEC-0122, D-0045, SPEC-0121, D-0044]
---

# Zero-trust audit closure for c1 parity and honest UI

## Context

The 2026-12-27 zero-trust audit identified P1/P2 honesty and wiring defects across the web UI and Next.js proxy layer:

- `toLoopEngineGraphV1` omitted `max_rounds`/`on_exhausted` on bounded retry loops, `/api/v1/graphs` masked upstream 4xx/5xx responses as HTTP `200 offline`, and `VisualGraphAuthor` hardcoded `dry_run: true`.
- `/screens` `delegate_human` toggled local React state only without calling backend takeover routes.
- `LiveAgentTraceWidget` fetched `/api/v1/radar/x` instead of `/api/v1/runs`.
- `AgentProfileData.ts` leaked sample mock values (`jumpbox.example.test`, `Claude Sonnet 5.6`, `18.4k tokens`, `184 entities · 612 edges`, `sampleRuns`, hardcoded `PASS` verdicts, and fake Access change history) in Live mode; hero Pause mutated local state only; `AgentAccessTab` did not sync fetched `stopState` upward.
- `HubBrainWidget` showed green `"No staleness or contradictions detected"` when `totalScanned === 0`, `PackWidgetBlock` fell back to `manifest_ready` on fetch failure, and `emergency-stop` returned `state: 'running'` when `LOOP_ENGINE_API_URL` was unset.

## Approach

### 1. VisualGraphAuthor and `/api/v1/graphs` (F-10)

- Emit `max_rounds` (clamped `1..10`) and `on_exhausted: 'abort_run'` on cycle-closing `FAIL` edges in `toLoopEngineGraphV1` and compile verifier/gate nodes to `kind: 'script', check: 'done_gate'`.
- Propagate real upstream HTTP statuses from `GET`/`POST /api/v1/graphs` instead of masking errors as HTTP `200 offline`.
- Add a `Dry Run` / `Live Run` toggle in `VisualGraphAuthor.tsx` defaulting to `dry_run: true`.

### 2. Interactive `/screens` Takeover Proxies (F-12)

- Add `GET /api/v1/screens/takeovers` and `POST`/`DELETE /api/v1/screens/[tileId]/takeover` proxying to `loop-engine`.
- Hydrate active takeovers on mount in `ScreenWallClient.tsx`, call `POST`/`DELETE` with `x-central-hub-action: 1`, and display an explicit error alert on failure without faking local state.

### 3. Live Agent Trace & Profile Honesty (F-13, F-14)

- Switch `LiveAgentTraceWidget` in `HubBlockRenderer.tsx` to `GET /api/v1/runs?limit=10` with an honest empty/offline state.
- Remove Live-mode mock fallbacks in `AgentProfileData.ts`, derive run verdicts (`PASS`/`FAIL`/`UNMEASURED`), return `[]` for Live `changeHistory`, wire hero Pause to `POST /api/v1/agents/{id}/emergency-stop`, and sync fetched `stopState` upward in `AgentAccessTab.tsx`.

### 4. Empty Index, Pack Catalog & Unconfigured Emergency-Stop (F-04 UI)

- Render amber `"Not indexed yet"` in `HubBrainWidget.tsx` when `totalScanned === 0`.
- Surface `error` freshness state in `PackWidgetBlock.tsx` when `/api/v1/packs/widgets` fails.
- Return `{ state: 'unknown', configured: false }` in `GET /api/v1/agents/[agentId]/emergency-stop` when `LOOP_ENGINE_API_URL` is unset.

## Acceptance criteria

- `toLoopEngineGraphV1` emits `max_rounds` and `on_exhausted` on cycle-closing `FAIL` edges and `check: 'done_gate'` on gate nodes.
- `/api/v1/graphs` propagates upstream 4xx/5xx statuses.
- `/screens` takeover routes proxy to `loop-engine` and `ScreenWallClient` surfaces errors instead of faking local takeover state.
- `LiveAgentTraceWidget` fetches `/api/v1/runs?limit=10` and renders `"No live runs yet."` when empty.
- Live-mode `AgentProfileData` omits hardcoded mock defaults and `emergency-stop` returns `state: 'unknown'` when unconfigured.
- `npx tsc --noEmit`, `npm test -- --run`, `NEXT_DIST_DIR=.next-w61 npm run build`, `python3 scripts/check_docs.py`, and `python3 scripts/codex_lint.py` pass with zero errors.
