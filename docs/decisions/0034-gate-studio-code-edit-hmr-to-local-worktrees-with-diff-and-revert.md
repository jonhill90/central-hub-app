---
id: D-0034
kind: adr
title: Gate studio code edit hmr to local worktrees with diff and revert
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w48-s1c-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: remote ephemeral sandbox containers replace local workstation dev previews
---

# Gate studio code edit hmr to local worktrees with diff and revert

## Context and Problem Statement

Operators previewing UI changes locally need `FloatingStudioDock` to turn picked CSS selectors and SVG screen annotations into real, revertable edits inside a local git worktree with hot module reload (HMR). At the same time, production deployments must remain 100% read-only with zero ability to execute local CLI edits or inspect server-side git working trees.

## Decision Drivers

- Guarantee zero code-edit or git-mutation surface in production.
- Avoid 4xx browser console noise when checking whether local HMR code-edit is enabled.
- Prevent command injection, path traversal, pathspec magic, tracked symlink (`120000`) checkout, and secret leakage to child processes.
- Keep zero new runtime dependencies and CSS-variable-only styling.

## Considered Options

1. **Triple fail-closed local gate (`loopback-none` + loopback headers + explicit `STUDIO_CODE_EDIT_WORKTREE`) with dedicated `/api/v1/studio/{diff,diff/revert,code-edit}` routes and inline Diff Drawer.**
2. Reuse the existing `agy` chat/conversations proxy route for direct file edits without a separate worktree gate.
3. Run code edits inside production containers against a mounted repository volume.

## Decision Outcome

Adopt Option 1:

- `services/web/src/lib/studio-code-edit.ts` enforces the triple gate, scrubs child environment variables, validates relative paths against the canonicalized worktree root, and runs `git` and `agy --mode accept-edits` via argument arrays only.
- `GET /api/v1/studio/diff` returns HTTP `200` with `enabled: false` when gated off (avoiding console 4xx errors during dock mount discovery).
- `POST /api/v1/studio/diff/revert` and `POST /api/v1/studio/code-edit` fail closed with HTTP `403` when gated off or cross-origin.
- `FloatingStudioDock.tsx` only reveals the `Chat` / `Code Edit (Local HMR)` toggle and inline `Diff (N)` drawer when `GET /api/v1/studio/diff` reports `enabled: true`.

### Consequences

- **Positive:** Real visual-feedback-to-code-edit loop on local dev previews with live diff, single-file revert, and PR handoff copy; zero prod mutation risk.
- **Negative:** Requires setting `STUDIO_CODE_EDIT_WORKTREE` explicitly when launching a local dev preview.

### Confirmation

Verified by `cd services/web && npx tsc --noEmit && npx vitest run tests/studio-code-edit.test.ts tests/spec0081.test.ts` and `python3 scripts/check_docs.py`.

### Exit path

Remove `studio-code-edit.ts`, the three `/api/v1/studio/*` routes, and `studio-code-edit.test.ts`, and revert the mode toggle and inline Diff Drawer additions in `FloatingStudioDock.tsx` and `studio.css`.

## Pros and Cons of the Options

### Option 1: Triple fail-closed local gate with dedicated routes

- **Good:** Strong isolation between local HMR editing and prod; clean capability discovery; easy revert and handoff.
- **Bad:** Three small additional route files to maintain.

### Option 2: Reuse existing `agy` chat proxy route

- **Good:** Fewer files.
- **Bad:** Blurs read-only chat/intake with local filesystem mutation.

### Option 3: Enable direct file edits in production containers

- **Good:** Works without a local checkout.
- **Bad:** Violates immutable GitOps production boundaries and introduces unnecessary risk.

## D-0005 6+2 Pillars

- **Reliability:** Clean `enabled: false` discovery and deterministic git revert.
- **Security:** Triple fail-closed gate, env scrubbing, argument-array execution, `git --literal-pathspecs`, path/pathspec/tracked-symlink (`120000`) validation, and explicit `{ all: true }` revert guard.
- **Operational Excellence:** Inline diff preview and one-click PR handoff copy.
- **Cost Optimization:** `$0` extra spend; zero new dependencies.
- **Performance Efficiency:** Diff preview capped at 200k characters.
- **Sustainability:** Reuses existing auth config and same-origin helpers.
- **Replaceability:** Self-contained library and routes; cleanly removable.
- **Understandability:** Explicit mode toggle and live diff view.

## More Information

- Specification: `docs/specs/0111-studio-local-code-edit-diff-loop-and-live-reality-sync.md` (`SPEC-0111`).
- Related decisions: `D-0018`, `D-0019`, `D-0028`.
