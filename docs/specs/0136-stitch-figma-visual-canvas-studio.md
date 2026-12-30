---
id: SPEC-0136
kind: spec
title: Stitch/Figma visual canvas studio and deterministic publish
status: accepted
created: 2026-12-29
updated: 2026-12-29
supersedes: []
superseded-by:
---

# Stitch/Figma visual canvas studio and deterministic publish

## Context

Earlier Studio iterations ([SPEC-0111](0111-studio-local-code-edit-diff-loop-and-live-reality-sync.md),
[SPEC-0126](0126-remote-studio-code-edit-and-live-pack-probes.md)) mixed DOM inspection controls with a remote
`studio-edit` queue that left dirty edits in the worker checkout and stopped at a tracked diff. Operators need a
visual artboard workflow inspired by Google Stitch / Figma: generate multiple design variants cleanly from the same
base commit, compare them side by side, and approve one variant to open a draft PR through a deterministic, non-LLM
publish lane.

## Approach

- **Visual artboard canvas.** Studio presents clean visual artboards for reviewing layout variants and subtracts
  DOM/devtools selector theater from the default canvas flow.
- **Fresh-worktree multi-variant `studio-edit`.** `_studio_result(base)` returns `baseSha` and `diffSha256` alongside
  `diff`, `truncated`, and `prUrl`. After capturing `_studio_result(base)`, the worker always resets its linked
  `feat/*` worktree back to `base` (`git reset --hard <base>` and `git clean -fd`) in a `finally:` block so sequential
  variants (Option A, Option B, Option C) run cleanly on the same Studio worker without hitting a dirty-worktree error.
- **Deterministic non-LLM `studio-publish`.** `POST /workbench/studio/publish` (admin auth) and
  `POST /api/v1/studio/publish` (admin session + same-origin check) enqueue a `loop_step` job with
  `agent_id="studio-publish"`, `step_id="studio-publish"`, and `harness="antigravity"`.
  - Studio workers (`studio=True`) claim both `studio-edit` and `studio-publish` jobs; non-studio workers exclude both.
  - `studio-publish` never invokes an LLM. It validates `baseSha`, `diffSha256`, non-empty non-truncated `diff`,
    secret scrubbing identity (`scrub_text(redact(diff)) == diff`), sensitive-path exclusions, and a clean linked
    `feat/*` worktree under `/tmp/wt-*` with the `jonhill90/central-hub-app` origin.
  - It creates a temporary branch `studio/<safe-slug>-<diffSha256[:8]>` from `baseSha`, runs `git apply --check -`
    and `git apply -`, commits with the `Author-Lane: studio-publish` trailer (no raw prompts), pushes the branch,
    opens a draft PR via `gh pr create --draft`, validates the returned PR URL, and returns
    `{ prUrl, branch, baseSha, diffSha256 }`.
  - In `finally:`, the worker resets and cleans the worktree, checks out the original branch, and best-effort deletes
    the temporary branch.

## Acceptance criteria

- `services/loop-engine/tests/test_studio_publish.py` verifies `baseSha` and `diffSha256` in `_studio_result`,
  worktree reset between sequential `studio-edit` variants, `enqueue_studio_publish` validation, `claim_job` routing
  for studio vs non-studio workers, mocked `studio-publish` happy path and cleanup, and rejection of mismatched
  `diffSha256`, sensitive diffs, and `truncated: true`.
- `services/web/tests/spec0136-studio-publish-api.test.ts` verifies `POST /api/v1/studio/publish` auth, `sameOrigin`,
  `truncated` rejection, `diffSha256` validation, and `GET /api/v1/studio/publish/[jobId]`.
