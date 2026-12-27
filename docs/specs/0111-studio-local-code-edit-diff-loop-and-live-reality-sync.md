---
id: SPEC-0111
kind: spec
title: Studio local code edit diff loop and live reality sync
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Spec 0111: Studio local code edit diff loop and live reality sync

## Context

`FloatingStudioDock` previously only routed visual feedback (picked CSS selectors and SVG screen annotations) into a text-only reply or intake queue. On local development previews, operators need a real, fail-closed feedback-to-code-edit loop that applies minimal edits directly inside an explicitly allowlisted git worktree, previews the live unified diff, supports single-file or full revert, and copies a PR handoff summary — while keeping production strictly read-only.

## Approach

- **Fail-Closed Local-Only Worktree Gate (`services/web/src/lib/studio-code-edit.ts`):**
  - Require **all three** conditions before enabling any diff or edit operation:
    1. `HUB_AUTH_MODE=loopback-none` (or `HUB_AUTH=off`) with resolved auth config `mode === 'off'`.
    2. Loopback request URL and loopback `Host` / `X-Forwarded-Host` headers (`127.0.0.1`, `localhost`, `::1`).
    3. `STUDIO_CODE_EDIT_WORKTREE` set to an existing directory containing `.git` that passes `git rev-parse --is-inside-work-tree`.
  - Sanitize child process environments by stripping token/secret/key/password/cookie/auth/DSN keys before running `git` or local `agy`.
  - Validate every relative file path against the worktree root (rejecting `..`, absolute paths, drive prefixes, null bytes, `.git` paths, leading `:` pathspec magic, and tracked git symlink mode `120000`) and run `git --literal-pathspecs checkout -- <path>` with explicit `{ all: true }` required for full reverts.
- **Live Reality Sync Invariants (W48-S1a / W48-S1b):**
  - `pack_telemetry.py` accepts `not_configured`, `remote_probe`, and `cluster_side` and degrades unknown statuses per-pack instead of rejecting the entire batch with HTTP 400; `screen-wall.ts` uses an 8s upstream timeout and surfaces real active `rex`/`agy` tiles.
  - `/agents/[agent]` removes duplicate `Customize` tab / `Edit Layout` controls, gates all sample `W24-S1` / `142` data strictly behind `Dev Mock` (including Overview, Work tab, and Active modal), and probes `LOOP_ENGINE_API_URL/healthz` server-side with Bearer auth.
- **Local Diff, Revert, and Code-Edit API Routes:**
  - `GET /api/v1/studio/diff`: returns HTTP `200` with `{ enabled: false, reason, files: [], diff: '' }` when disabled (zero 4xx console noise during capability discovery), and `{ enabled: true, worktree, branch, files, diff, stat, truncated }` when enabled.
  - `POST /api/v1/studio/diff/revert`: fails closed with HTTP `403` when disabled or cross-origin; reverts either a validated relative `path` / `paths[]` or all tracked changes via `git checkout -- <path>` using argument arrays (never shell string interpolation).
  - `POST /api/v1/studio/code-edit`: fails closed with HTTP `403` when disabled or cross-origin; invokes local `agy --print=<prompt> --mode accept-edits --output-format text --print-timeout 110s` with `cwd: worktree` and sanitized env (never `--dangerously-skip-permissions`), then returns the updated live git diff.
- **`FloatingStudioDock` Mode Toggle & Inline Diff Drawer (`FloatingStudioDock.tsx`, `studio.css`):**
  - Probe `GET /api/v1/studio/diff` once on mount. Only when `enabled === true`, render the `Chat` / `Code Edit (Local HMR)` mode toggle and the `Diff (N)` drawer button.
  - Keep the Diff Drawer closed by default, rendered inline inside the dock (zero full-screen overlay), closable via `Escape`, with `Refresh`, `Copy PR Handoff`, per-file `Revert`, `Revert All`, and a scrollable unified diff `<pre>`.
  - Style strictly with existing CSS variables/tokens (zero hex color literals, zero new runtime npm dependencies).

## D-0005 6+2 Pillars

- **Reliability:** Clean `enabled: false` discovery prevents browser console errors; revert restores tracked files deterministically.
- **Security:** Triple fail-closed prod gate (`loopback-none` + loopback headers + explicit worktree env), child env secret scrubbing, `execFile`/`execFileSync` argument arrays, path traversal / pathspec-magic / tracked-symlink (`120000`) rejection with `git --literal-pathspecs`, explicit `{ all: true }` revert guard, and zero `--dangerously-skip-permissions`.
- **Operational Excellence:** Inline diff preview, branch badge, shortstat summary, and one-click PR handoff copy.
- **Cost Optimization:** `$0` extra spend; uses local git and existing local `agy` CLI with zero new npm dependencies.
- **Performance Efficiency:** Diff output capped at 200,000 characters; capability probe runs once per dock mount.
- **Sustainability:** Reuses existing `loadConfig`, `sameOrigin`, and `FloatingStudioDock` primitives.
- **Replaceability:** Isolated in `studio-code-edit.ts` and three `/api/v1/studio/*` routes; removable without impacting prod chat or intake.
- **Understandability:** Clear mode toggle (`Chat` vs `Code Edit (Local HMR)`) and live inline diff preview.

## Acceptance criteria

- `cd services/web && npx tsc --noEmit && npx vitest run tests/studio-code-edit.test.ts tests/spec0081.test.ts` exits `0`.
- `GET /api/v1/studio/diff` returns HTTP `200` with `enabled: false` when `STUDIO_CODE_EDIT_WORKTREE` is unset or auth is not `loopback-none`.
- `POST /api/v1/studio/diff/revert` and `POST /api/v1/studio/code-edit` return HTTP `403` when disabled.
- `python3 scripts/check_docs.py` and `python3 scripts/codex_lint.py` exit `0`.

## Exit Path

Remove `services/web/src/lib/studio-code-edit.ts`, `services/web/src/app/api/v1/studio/diff/route.ts`, `services/web/src/app/api/v1/studio/diff/revert/route.ts`, `services/web/src/app/api/v1/studio/code-edit/route.ts`, and `services/web/tests/studio-code-edit.test.ts`, and revert the additive mode toggle and inline Diff Drawer blocks in `FloatingStudioDock.tsx` and `services/web/src/styles/studio.css`.
