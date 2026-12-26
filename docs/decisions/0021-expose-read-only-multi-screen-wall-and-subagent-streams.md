---
id: D-0021
kind: adr
title: Expose read-only multi-screen wall and subagent streams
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
revisit-when: interactive browser or PTY takeover is enabled behind audited operator auth
---

# Expose read-only multi-screen wall and subagent streams

## Context and Problem Statement

Central Hub operators run multiple parallel agents across terminals, browsers, Rex panes, and `acpx` streams. Without a unified view, monitoring requires switching between host windows. Exposing agent outputs to the web UI introduces a secret-leakage risk if raw transcripts or terminal buffers contain tokens or credentials.

## Decision Drivers

- **Security:** read-only peek by default; strict secret scrubbing before any line reaches the browser; `redirect: 'error'` on upstream probes.
- **Operational Excellence:** honest provenance (`measured_live`, `offline`, `unmeasured`) so unreachable runners are never masked as live.
- **Cost Optimization and Sustainability:** zero new npm dependencies and bounded `2500ms` timeouts with `Promise.allSettled`.
- **Replaceability:** adapter interface (`ScreenSourceAdapter`) decouples the UI from any single runner (Terminal PTY, Browser, VNC, Rex, `acpx`).

## Considered Options

1. Expose read-only `GET /api/v1/screens/wall` and `GET /api/v1/chat/subagents` with mandatory `scrubSecrets()` filtering and honest provenance badges.
2. Stream raw unfiltered PTY/VNC output directly from runners to the browser.
3. Keep multi-screen monitoring outside Central Hub in separate CLI tools.

## Decision Outcome

Chosen option: **1**. Add read-only API endpoints backed by `services/web/src/lib/screen-wall.ts`, a `/screens` Classroom tile-grid page, and a `SubagentChatFeed` component embedded in the Agent Profile Chat tab ([spec 0095](../specs/0095-multi-screen-wall-and-subagent-chat-feed.md)).

### Consequences

- Good: operators inspect all parallel lanes and subagent threads from one view with zero credential leakage.
- Good: graceful `offline` / `unmeasured` states prevent fabricated green dashboards.
- Bad: interactive control/takeover is intentionally excluded from this boundary until separately authorized.

### Confirmation

- `services/web/tests/w32-screen-wall-and-subchats.test.ts` verifies secret scrubbing, graceful fallback, and SSR output.
- `python3 scripts/check_docs.py` exits 0.
- `cd services/web && npx tsc --noEmit && npm test && npm run build` exits 0.

### Exit path

Remove `services/web/src/app/api/v1/screens/wall/route.ts`, `services/web/src/app/api/v1/chat/subagents/route.ts`, `services/web/src/app/screens/page.tsx`, `services/web/src/components/ScreenWallClient.tsx`, `services/web/src/components/SubagentChatFeed.tsx`, and `services/web/src/lib/screen-wall.ts`, and restore the route count assertion in `services/web/tests/ux-v5-clean-kills.test.ts`.

## Pros and Cons of the Options

### Option 1: Read-only scrubbed API and tile wall

- Good: safe default, zero new deps, swappable source adapters.
- Bad: read-only only; no live keystroke injection.

### Option 2: Raw unfiltered streaming

- Good: full fidelity.
- Bad: unacceptable risk of leaking tokens/keys into browser logs and screenshots.

### Option 3: External CLI tools only

- Good: zero web code.
- Bad: fragmented operator experience across parallel lanes.

## More Information

- Related: [spec 0095](../specs/0095-multi-screen-wall-and-subagent-chat-feed.md), [D-0018](0018-integrate-antigravity-via-official-cli-acp-and-conversations-api.md), [D-0020](0020-adopt-react-grid-layout-for-composable-overview-canvases.md).
