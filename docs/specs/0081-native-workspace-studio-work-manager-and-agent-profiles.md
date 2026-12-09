---
id: SPEC-0081
kind: spec
title: Native workspace shell, 3-pane self-editor studio, live /work task manager, split-stage /chat, and composable agent profile builder
status: done
created: 2026-12-09
updated: 2026-12-09
accepted-evidence: "Owner approval on 2026-12-09 to replace the legacy shell, Home, Studio, Work, and Chat surfaces with the v2 Paperclip Matte theme, native 3-pane workspace self-editor, live /work task manager, split-stage /chat, and composable Agent Profile Builder with real retrieval benchmark measurements"
done-evidence: "This spec's pull request, feat/tinker-sandbox-v2"
supersedes: []
superseded-by:
---

# Spec 0081: Native workspace studio, /work task manager, split-stage /chat, and composable agent profiles

## Context

- **One native, self-editable workspace across Home, Dashboards, and custom pages.** Earlier specs built separate read-only views for `/` (spec 0029, spec 0070), `/studio` (spec 0066, spec 0076), and the sidebar shell (spec 0034, spec 0067, spec 0076). Editing page blocks, columns, themes, and navigation drawers required switching between separate tools or editing source code.
- **Calm collapsible navigation and theme presets.** The 13-link expanded sidebar occupied vertical space on every viewport and paired a single light/dark toggle with the feedback pin overlay.
- **Unified `/work` task management.** Tasks from `loop-engine` (`/api/v1/workbench/tasks`) and the program backlog (`hub().notebook.backlog()`) needed one board, list, and wave roadmap view that writes through the real API when `loop-engine` is configured and degrades honestly to a local preview fallback when offline.
- **Side-by-side Live Stage + Chat.** `/chat` needed a zero-dependency resizable split view pairing live desktop/terminal/diff/loop inspection with the agent conversation column.
- **Composable Agent Profile Builder with honest retrieval benchmarks.** `/agents` needed a portable strict-FOSS `agent-profile/v1` schema viewer/exporter and a benchmark matrix populated only with measured retrieval numbers (`not tested` for unmeasured backends).

## Approach

### 1. Native shell & theme presets (`Shell.tsx`, `CleanSidebarNav.tsx`, `tokens.css`, `tinker-v2.css`)

- **Supersedes the legacy shell layout** of specs 0034, 0036, 0038, 0053, 0066, 0067, and 0076:
  - The left rail renders six core links (`Home`, `Dashboards`, `Chat`, `Tasks`, `Agents`, `Knowledge`) plus four collapsible navigation drawers (`Infra`, `Connect`, `Build`, `Admin`) driven by `HubWorkspaceDoc`.
  - The top bar replaces `<PinFeedbackOverlay />` and `<ThemeToggle />` with the `Studio` launcher pill and the theme preset cycler (`Paperclip`, `Hill90`, `GitHub`, `Azure`, `Light`), alongside search (`Cmd/Ctrl+K`), the live asks bell, and the account avatar menu.
  - All preset color tokens live in `src/styles/tokens.css` (using CSS `rgb()` for preset overrides so WCAG 2.2 AA contrast checks and the zero-hex rule outside `tokens.css` both stay enforced).
  - The standalone CI menu check verifies the 6 core links rendered in `<nav id="side">` without client JavaScript.

### 2. Native 3-pane self-editor & `/studio` server sync (`HubWorkspaceProvider.tsx`, `HubPageView.tsx`, `HubSelfEditor.tsx`, `HubBlockRenderer.tsx`, `hub-workspace-doc.ts`)

- **Supersedes `/` (`CommandCenter`) and `/studio` (`DashboardStudio`)** of specs 0029, 0066, 0070, and 0076 while preserving spec 0080's server-side dashboard persistence and sync status indicator:
  - `/`, `/studio`, and `/p/[slug]` render `HubPageView` backed by `HubWorkspaceDoc` (stored in `localStorage` and persisted to `PUT /api/v1/studio/dashboards/hub-workspace` with `X-Central-Hub-Action: 1` when `loop-engine` is configured).
  - `/studio` calls `studioSync()` on the server with zero upstream network calls and renders `data-testid="studio-sync"` (`Loading from c1…` when loop control is on and signed in, `Local browser only` when off), preserving spec 0080's sync observability contract.
  - `HubSelfEditor` provides block insertion, recursive column nesting, undo/redo, viewport preview, sidebar drawer editing, and JSON export with zero vendor lock-in.

### 3. Live `/work` task manager (`src/app/work/page.tsx`, `HubWorkManager.tsx`)

- **Supersedes `/work` (`WorkBacklog` + `WorkActivityDeck` + `WorkBoardClient`)** of specs 0039, 0054, 0067, and 0070:
  - Server-side `src/app/work/page.tsx` reads live tasks through `workBoardView()` and program backlog items through `hub().notebook.backlog()` — preserving the `src/lib/hub.ts` data seam with zero `node:fs` imports in pages or components.
  - `HubWorkManager` renders Board, List, and Waves views with a slide-over inspector and `+ New Task` modal.
  - `+ New Task` calls `POST /api/v1/workbench/tasks` and task edits (including wave `labels`) call `PATCH /api/v1/workbench/tasks/[taskId]` with `expected_version` via `send()` (`X-Central-Hub-Action: 1`, `credentials: 'same-origin'`).
  - Snapshots pre-edit server state and rolls back both task state and inspector drafts on any non-offline `PATCH` failure (`400`/`401`/`403`/`5xx`); handles `409` stale version reloads and surfaces an explicit error notice if the conflict reload fails; degrades to a local browser preview fallback with an explicit inline notice only when `loop-engine` is offline (`503 loop_control_not_configured`, network error, or `loop_api_unreachable`).

### 4. Split-stage `/chat` (`src/app/chat/page.tsx`, `TinkerChat.tsx`)

- **Supersedes `/chat` (`ChatWorkspaceClient`)** of spec 0038:
  - Renders `TinkerChat` with a channel rail, Live Stage (`Desktop VNC`, `Terminal`, `Diff`, `Loop`) and Focus modes, and a zero-dependency pointer-drag split divider (keeping `package.json` at the exact 9 locked runtime dependencies).
  - Sends live chat turns to `POST /api/v1/workbench/chat` with `X-Central-Hub-Action: 1` and `credentials: 'same-origin'`.

### 5. Composable Agent Profile Builder & Empirical Benchmark Matrix (`AgentSheetForge.tsx`, `agent-sheet-v1.ts`)

- Mounted on `/agents` above the existing agent studio and available as the `AgentProfileBuilder` Studio block.
- Uses plain engineering terminology (`Researcher`, `Builder`, `Verifier`, `Knowledge Steward`) and Apache-2.0 portable JSON export.
- Records measured retrieval benchmark results (`KT-01` through `KT-04` over 3,495 Markdown files and 13,190 graph edges using pure stdlib SQLite FTS5 + link graph) for `Markdown Vault` and `Hybrid BM25 + Graph`, while keeping unmeasured backends (`Fact Graph`, `Episodic Skills`) explicitly labeled `not tested`.

## Acceptance criteria

1. **Zero new runtime dependencies and zero vulnerabilities:** `services/web/package.json` keeps the exact 9 locked runtime `dependencies` and `npm audit --omit=dev` exits 0 with 0 vulnerabilities.
2. **Data seam, token, contrast, and public hygiene invariants hold:** `seam.test.ts`, `slate.test.ts`, `contrast.test.ts`, `spec0060.test.ts` (including built `.next`), and CI public hygiene grep all pass with zero private domains, IPs, home paths, owner names, or game terminology.
3. **Live `/work` API wiring and `/studio` sync status verified:** `HubWorkManager` sends `POST`/`PATCH` requests to `/api/v1/workbench/tasks*` with `X-Central-Hub-Action: 1` and `expected_version`, falls back locally only when offline, and `/studio` renders `data-testid="studio-sync"` with `Loading from c1…` / `Local browser only` (`spec0080.test.ts` passes).
4. **Full CI gate passes:** `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run build`, `npm run contract`, `.github/workflows/ci.yml`'s menu link check (6 core links in `<nav id="side">`), `scripts/check-links.py`, and `scripts/check_docs.py` all pass with zero failures.
