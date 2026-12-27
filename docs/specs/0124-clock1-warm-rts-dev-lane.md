---
id: SPEC-0124
kind: spec
title: Clock-1 warm RTS dev lane
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Clock-1 warm RTS dev lane

## Context

This local development companion to [Starter Hub](0085-starter-hub-runtime-and-pluggable-auth.md)
shares its spec number. Use the filename to distinguish the two.

## Approach

Use an isolated worktree on a single-user macOS APFS machine with Homebrew PostgreSQL 16
on PATH, Python 3, uv, Git, Node and npm. Run `npm --prefix services/web ci` after
lockfile changes. Start with `scripts/dev-lane.sh up`. Repeat to reapply the
idempotent loop schema through loop-engine migrate. Next dev serves HMR on
http://127.0.0.1:3000 and loop-engine serves dry runs on port 8088.
PostgreSQL listens locally on 55432. The cluster uses local trust authentication.
Any local process can access it. Keep private data and credentials out of this
checkout and its environment files. Open data is enabled for local reads.
No VPS routes or firewall changes are required (D-0046).

Inspect `scripts/dev-lane.sh status` and the logs in `~/.cache/central-hub-rts`.
Run `scripts/dev-lane.sh down` before switching checkouts. It retains the pg16
directory for reuse. The numbered preview commands in spec 0107 remain independent.
To roll back, stop the lane and revert the launcher and Python helper together.

## Acceptance criteria

- Run `scripts/dev-lane.sh verify` after two starts. Require 60 or more loop tables,
  healthy engine and web responses, the four rendered pages and an available runs reader.
  Empty local run history is valid.
- For the reload test, record the engine PID from status, touch an engine source Python
  file and repeat verify after the PID changes. The web PID must stay fixed.
- Time `scripts/dev-lane.sh worktree smoke-cow` on warm APFS. Expect under five seconds,
  detached origin/main and cloned web dependencies. Run `scripts/dev-lane.sh worktree-rm smoke-cow`
  to remove the unchanged checkout. Branch or commit work before retaining it elsewhere.
- Run `python3 -m pytest scripts/test_dev_lane.py` for CLI compatibility and path guards.
  Run `npm --prefix services/web test` for Studio safety, profile controls and dictionary rendering.
