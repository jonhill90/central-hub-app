---
id: SPEC-0094
kind: spec
title: Agent Profile v2, in-app agy controls, and navigation cleanup
status: accepted
created: 2026-12-26
updated: 2026-12-26
---

# Agent Profile v2, in-app agy controls, and navigation cleanup

## Context

The workbench design branch introduced the Agent Profile v2 layout (`services/web/src/components/agent-profiles/`, `services/web/src/styles/agent-profiles-gallery.css`, `live-telemetry` route), consolidated the navigation drawers (`Build`, `Knowledge`, `Operate`, `System`), and removed legacy `/agents?view=builder|graph|sheet` views. Meanwhile, W30-S1 and W30-S2 added `GET /api/v1/harnesses/agy/status`, `GET /api/v1/harnesses/agy/conversations`, and `POST /api/v1/prompt/compile` on `loop-engine`.

Promoting the UI safely onto `main` requires:
- formalizing MIT `react-grid-layout` as the 10th runtime dependency ([D-0020](../decisions/0020-adopt-react-grid-layout-for-composable-overview-canvases.md)),
- scrubbing all private hostnames, local paths, and owner identifiers from promoted files,
- keeping zero hex color literals in promoted `src/` and stylesheet files, and
- wiring the live `agy` and Prompt Compiler endpoints with graceful `not connected` fallback when unavailable on `c1`.

## Approach

- **Agent Profile v2 UI:** promote `services/web/src/components/agent-profiles/` (Overview, Chat, Screen, Experience, Access, `OverviewWidgetGrid`, `AgentAvatar`, `useLiveTelemetry`), `services/web/src/styles/agent-profiles-gallery.css`, `services/web/src/app/api/v1/agents/live-telemetry/route.ts`, `.agents/rules/ui-taste-and-locks.md`, `AGENTS.md`, and `DESIGN.md`.
- **Overlay preservation:** leave `tools/hub-chrome-overlay/` untouched from W30-S3.
- **Navigation cleanup:** promote the `Knowledge` drawer split and removal of legacy `/agents?view=builder|graph` and `/agents?layout=sheet` views while preserving the `Dictionary` -> `Knowledge` placement.
- **Runtime dependency lock:** add MIT `react-grid-layout` (`^3.1.0`) to `dependencies` (10 runtime deps total) and move `@types/react-grid-layout` (`^1.3.6`) to `devDependencies`.
- **In-app `agy` & Prompt Compiler controls:**
  - Add Next.js proxy routes under `services/web/src/app/api/v1/harnesses/agy/status/route.ts`, `services/web/src/app/api/v1/harnesses/agy/conversations/route.ts`, and `services/web/src/app/api/v1/prompt/compile/route.ts` backed by `services/web/src/lib/agy-proxy.ts` (`LOOP_ENGINE_API_URL`, 3s timeout, clean `not_connected` fallback).
  - Add typed client helpers in `services/web/src/components/agent-profiles/agyClient.ts`.
  - Wire live status badge, conversation list, and `Compile brief` action into `AgentChatTab.tsx` and the live harness status panel into `AgentAccessTab.tsx`.
- **Public-repo hygiene:** replace private domains, paths, and owner identifiers with `*.example.test`, `docs-vault`, and neutral `owner`/`operator` terms; keep zero hex color literals in promoted `src/` and CSS files; keep agent avatars free of human faces (robot/fluid dot/SVG signal only).

## Acceptance criteria

- `cd services/web && npx tsc --noEmit && npm test && npm run build` exits 0, including the 10-dep runtime lock and `design-spec-v1.test.ts` assertions.
- `python3 scripts/check_docs.py` exits 0 with 0 violations covering `D-0020` and `SPEC-0094`.
- `services/web/tests/w31-agy-ui.test.ts` proves graceful `not connected` fallback and live rendering for `agy` status, `agy` conversations, and `POST /api/v1/prompt/compile`.
- `git diff origin/main...HEAD` has 0 matches for private hostnames, Tailscale suffixes, private IPs, or local home paths.
- Promoted `services/web/src/` files and `services/web/src/styles/agent-profiles-gallery.css` have 0 hex color literals.
