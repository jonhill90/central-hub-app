---
id: SPEC-0107
kind: spec
title: Single unified editor, signal-first cockpit, and loopback dev lanes
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Spec 0107: Single unified editor, signal-first cockpit, and loopback dev lanes

## Context

The Central Hub web UI accumulated overlapping edit surfaces (multiple layout/profile edit triggers and drawers), noisy non-signal chrome on the primary cockpit view, and slow UI iteration when previewing parallel worktrees side by side. Operators and UI builders need one unified inline editor, a signal-first cockpit layout, and fast loopback-only HMR preview lanes (`:3001`, `:3002`, `:3003`) backed by the shared `:8090` loop-engine.

## Approach

- **Single unified editor:** Consolidate layout and widget editing into one toggleable inline editor surface inside the main agent profile workspace, removing duplicate edit entry points and keeping save/cancel actions deterministic.
- **Signal-first cockpit:** Surface live operational signals, active work status, and actionable alerts above secondary chrome so the landing view stays scannable at desktop and mobile viewports.
- **Loopback HMR dev lanes (`scripts/dev-lane.sh`):** Provide a lightweight shell helper (`up <lane:1|2|3> [worktree_dir]`, `down <lane:1|2|3|all>`, `status`, `--help`) that launches isolated Next.js dev servers from any `/tmp/wt-*` worktree with `NEXT_DIST_DIR=.next-lane-<lane>`, `PORT=300<lane>`, `HUB_AUTH=off`, `HUB_AUTH_MODE=loopback-none`, and `LOOP_ENGINE_URL=http://127.0.0.1:8090`, strictly bound to `127.0.0.1`.
- **Unit tests (`scripts/test_dev_lane.py`):** Verify script syntax, `--help` usage output, invalid lane rejection, non-loopback bind rejection, and `status` formatting.
- **Zero new dependencies:** Uses only bash, standard POSIX utilities, existing Next.js dev tooling, and Python stdlib/pytest.

## D-0005 6+2 Pillars

- **Reliability:** Deterministic port mapping (`1->3001`, `2->3002`, `3->3003`), isolated `.next-lane-<lane>` build directories, and PID/log tracking in `/tmp/hub-dev-lane-<lane>.{pid,log}`.
- **Security:** Strictly binds to `127.0.0.1` and refuses non-loopback `HOST`/`HOSTNAME` values; `HUB_AUTH=off` and `HUB_AUTH_MODE=loopback-none` are scoped solely to local loopback previews.
- **Operational Excellence:** Parallel UI builders can compare changes live in under five seconds without conflicting build caches or ports.
- **Cost Optimization:** `$0` extra spend; no new packages or external services.
- **Performance Efficiency:** Reuses a single shared `:8090` loop-engine backend across all preview lanes.
- **Sustainability:** One small shell script with straightforward unit tests replaces ad-hoc manual server invocations.
- **Replaceability:** Standard `next dev` invocation; deleting `scripts/dev-lane.sh` and `scripts/test_dev_lane.py` leaves runtime behavior unchanged.
- **Understandability:** Explicit `--help` output and tabular `status` reporting make active preview lanes immediately visible.

## Acceptance criteria

- `bash -n scripts/dev-lane.sh && scripts/dev-lane.sh --help` exits `0`.
- `python3 -m pytest -q scripts/test_dev_lane.py` exits `0`.
- `python3 scripts/check_docs.py` and `python3 scripts/codex_lint.py` exit `0`.
- `scripts/dev-lane.sh` refuses invalid lane identifiers and non-loopback host bindings.
- Unified editor and signal-first cockpit changes pass browser-first desktop and mobile verification.

## Exit Path

Remove `scripts/dev-lane.sh` and `scripts/test_dev_lane.py` to drop the loopback lane helper. Revert the unified editor and signal-first cockpit UI changes independently if a future layout replaces them.
