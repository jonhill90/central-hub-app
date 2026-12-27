---
id: D-0030
kind: adr
title: Unify agent profile editor, signal cockpit, and FOSS memory providers
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w43-s1d-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: a new editor surface, remote preview lane requirement, or non-FOSS memory provider is proposed
---

# Unify agent profile editor, signal cockpit, and FOSS memory providers

## Context and Problem Statement

Parallel UI iteration and daily operation of Central Hub highlighted three points of friction: duplicate edit controls across the agent profile workspace, secondary UI chrome competing with live operational signals on the cockpit view, and the need to keep memory provider integrations strictly FOSS with fast local preview lanes for side-by-side comparison.

## Decision Drivers

- Keep one clear edit mode across the agent profile workspace to reduce UI complexity and state drift.
- Prioritize live signals and actionable status on the primary cockpit view.
- Enforce strict loopback-only preview lanes (`127.0.0.1:3001-3003`) so parallel worktrees can iterate quickly without exposing unauthenticated surfaces.
- Preserve strict FOSS-only dependencies (`STD-0006`) and public-repo hygiene (`D-0013`).

## Considered Options

1. **Unify into a single inline editor + signal-first cockpit + loopback `scripts/dev-lane.sh` + strict-FOSS memory providers.**
2. Retain separate edit drawers and ad-hoc manual `next dev` commands per worktree.
3. Introduce a hosted preview proxy or proprietary memory backend.

## Decision Outcome

Adopt Option 1:

- Consolidate agent profile and widget editing into one unified inline editor mode.
- Promote operational signals to the top of the cockpit view.
- Add `scripts/dev-lane.sh` (with `scripts/test_dev_lane.py`) to launch/stop/inspect up to three isolated loopback-only Next.js HMR lanes (`:3001`, `:3002`, `:3003`) backed by the shared loopback `:8090` loop-engine.
- Keep all memory provider backends strictly FOSS behind the existing pluggable interface (`D-0014`).

### Consequences

- **Positive:** Faster side-by-side UI iteration, simpler editor state, clearer cockpit signal density, and zero new runtime dependencies.
- **Negative:** Loopback dev lanes require a locally running `:8090` loop-engine; contributors must keep `dev-lane.sh` bound strictly to `127.0.0.1`.

### Confirmation

Verified by `bash -n scripts/dev-lane.sh`, `scripts/dev-lane.sh --help`, `python3 -m pytest -q scripts/test_dev_lane.py`, `python3 scripts/check_docs.py`, and `python3 scripts/codex_lint.py`.

### Exit path

Delete `scripts/dev-lane.sh` and `scripts/test_dev_lane.py` to remove the preview lane helper. Revert the unified editor or cockpit view independently without affecting backend contracts or `D-0014` memory provider interfaces.

## Pros and Cons of the Options

### Option 1: Single editor + signal-first cockpit + loopback dev lanes + strict-FOSS memory providers

- **Good:** Reduces UI duplication, speeds up local previews, keeps `$0` FOSS posture, and enforces loopback-only safety.
- **Bad:** Requires maintaining one small helper script alongside unit tests.

### Option 2: Separate edit drawers and ad-hoc manual `next dev` commands

- **Good:** No new helper script.
- **Bad:** Port/cache collisions across worktrees and fragmented edit flows.

### Option 3: Hosted preview proxy or proprietary memory backend

- **Good:** Managed infrastructure.
- **Bad:** Violates strict FOSS and `$0` spend constraints.

## D-0005 6+2 Pillars

- **Reliability:** Deterministic lane ports and isolated `.next-lane-<lane>` directories.
- **Security:** Strict `127.0.0.1` loopback binding; refuses non-loopback host values.
- **Operational Excellence:** Fast side-by-side UI previews and cleaner cockpit triage.
- **Cost Optimization:** `$0` extra spend; FOSS only.
- **Performance Efficiency:** Shared `:8090` loop-engine across preview lanes.
- **Sustainability:** Minimal bash helper and pytest suite.
- **Replaceability:** Standard `next dev` and pluggable `D-0014` memory interface.
- **Understandability:** Single edit flow and tabular `status` output.

## More Information

- Specification: `docs/specs/0107-single-unified-editor-signal-cockpit-and-dev-lanes.md` (`SPEC-0107`).
- Related decisions: `D-0014`, `D-0028`, `D-0029`.
