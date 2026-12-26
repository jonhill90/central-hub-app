---
id: SPEC-0095
kind: spec
title: Classroom multi-screen agent wall and inspectable subagent chat feed
status: proposed
created: 2026-12-26
updated: 2026-12-26
---

# Classroom multi-screen agent wall and inspectable subagent chat feed

## Context

Operators overseeing multiple parallel agent lanes need two read-only visibility surfaces without opening separate terminals:
- A **Classroom multi-screen agent wall** (`/screens` backed by `GET /api/v1/screens/wall`) showing terminal PTY, browser, desktop VNC, Rex pane, and `acpx` stream tiles in a responsive grid.
- An **inspectable subagent / `acpx` chat feed** (`GET /api/v1/chat/subagents`) surfaced directly in the Agent Profile Chat tab so operators can inspect child-agent conversations without leaving Central Hub.

## Approach

- Add `services/web/src/lib/screen-wall.ts` defining:
  - `scrubSecrets(input)` to redact bearer tokens, API keys, JWTs, PEM private key blocks, and sensitive `KEY=VALUE` environment assignments.
  - `ScreenSourceAdapter` abstraction so Terminal PTY, Browser, Desktop VNC, Rex, and `acpx` sources can be swapped independently.
  - `probeScreenWall()` running bounded parallel `Promise.allSettled` probes (`2500ms` timeout, `redirect: 'error'`) with honest `measured_live`, `offline`, and `unmeasured` provenance.
  - `probeSubagentChatFeed()` probing `LOOP_ENGINE_API_URL` conversations and scrubbing every transcript message.
- Add `GET /api/v1/screens/wall` (`?source=`, `?agent=`) and `GET /api/v1/chat/subagents` (`?agent=`).
- Add `services/web/src/components/ScreenWallClient.tsx` and `services/web/src/app/screens/page.tsx` using only existing CSS variables (zero hex color literals, zero new npm dependencies).
- Add `services/web/src/components/SubagentChatFeed.tsx` and wire it into `services/web/src/components/agent-profiles/AgentChatTab.tsx`.
- Document the read-only boundary in [D-0021](../decisions/0021-expose-read-only-multi-screen-wall-and-subagent-streams.md).

## Acceptance criteria

- `GET /api/v1/screens/wall` and `GET /api/v1/chat/subagents` degrade gracefully to `offline` / `unmeasured` when `LOOP_ENGINE_API_URL` is unset or unreachable.
- `scrubSecrets` redacts bearer tokens, API keys, JWTs, PEM private keys, and sensitive env assignments before returning previews or transcripts.
- `/screens` renders a filterable tile grid with `view_only` vs `takeover_ready` badges and a focused read-only inspection drawer.
- `cd services/web && npx tsc --noEmit && npm test && npm run build` exits 0.
- `python3 scripts/check_docs.py` exits 0 with 0 errors.
