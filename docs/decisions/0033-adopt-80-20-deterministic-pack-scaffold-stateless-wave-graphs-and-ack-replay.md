---
id: D-0033
kind: adr
title: Adopt 80 20 deterministic pack scaffold stateless wave graphs and ack replay
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w46-s1c-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: a distributed event bus or external workflow engine replaces local SQLite harness telemetry
---

# Adopt 80 20 deterministic pack scaffold stateless wave graphs and ack replay

## Context and Problem Statement

As multi-harness orchestration grows across `antigravity`, `claude-code`, `codex`, and `hermes`, the owner needs one durable inbox to inspect and acknowledge finished or blocked threads, plus honest per-stage timing and bottleneck percentages without adding heavy external dependencies.

## Decision Drivers

- Persist thread acknowledgements durably across restarts in the existing SQLite WAL store.
- Scrub all incoming notes and telemetry text before storage.
- Never fabricate `0` or mock durations for unmeasured wave stages.
- Enforce CSS-variable-only styling, zero new runtime npm deps, and `D-0013` public-repo hygiene.

## Considered Options

1. **Extend existing SQLite stores (`harness_events.py`, `wave_spans.py`, `pr_roti.py`) with durable ack state, `by_stage` breakdowns, and a CSS-variable-only `AckInboxWidget`.**
2. Introduce a separate message broker and external workflow UI.
3. Keep harness events read-only with no durable acknowledgement or replay state.

## Decision Outcome

Adopt Option 1 across all three Wave 46 surfaces:

- **80/20 Pack Scaffold & 6-Layer Admission:** Ship `scripts/pack_scaffold.py`, `pack_admission.py`, and `scripts/check_pack_admission.py` wired into `.github/workflows/ci.yml`, close `connector.additionalProperties` in `packs/schema/pack.schema.json`, enforce `gitops_pr_only: true` for `infra_claim`, and align the 6 `pack_probes.py` drifts.
- **Stateless Wave Graphs & Replay:** Ship `services/loop-engine/src/loop_engine/graphs/wave-intake-parallel.json`, `graph_replay.py` (`GET /api/v1/runs/{runId}/replay`), `/graphs` route alias + visible `Graphs` nav entry, and `LiveGraphReplayWidget.tsx`.
- **Ack Inbox & Measured ROTI:** Add `harness_thread_acks`, `ack_thread()`, and `list_threads()` to `HarnessEventsStore`, add `by_stage` to `get_wave_spans_summary()` and `attach_wave_timing()` to `pr_roti.py`, surface real durations in `SpeedrunClient.tsx`, and ship `AckInboxWidget.tsx` + `POST /api/v1/workbench/harness/threads/[threadId]/ack`.

### Consequences

- **Positive:** Durable inbox state, secret-scrubbed replay, honest stage timing bottlenecks, `$0` extra cost, zero new dependencies.
- **Negative:** One additional SQLite table inside the existing `harness_events` database file.

### Confirmation

Verified by `python3 scripts/check_pack_admission.py`, `pytest -q services/loop-engine/tests/test_pack_scaffold_and_admission.py services/loop-engine/tests/test_w46_graph_replay.py services/loop-engine/tests/test_w46_ack_inbox_and_roti.py services/loop-engine/tests/test_step_timing.py`, `npm test`, `npm run build`, 6-point `ui-browser-done-gate`, `python3 scripts/check_docs.py`, and `python3 scripts/check_adr_guards.py`.

### Exit path

Remove the W46 scaffold, admission, graph-replay, and ack-inbox files (`pack_scaffold.py`, `check_pack_admission.py`, `pack_admission.py`, `graph_replay.py`, `wave-intake-parallel.json`, `LiveGraphReplayWidget.tsx`, `AckInboxWidget.tsx`, `/graphs`, and proxy routes) and revert the additive helpers in `api.py`, `harness_events.py`, `wave_spans.py`, `pr_roti.py`, `pack_probes.py`, `hub-workspace-doc.ts`, and `SpeedrunClient.tsx`.

## Pros and Cons of the Options

### Option 1: Extend existing SQLite stores and ship `AckInboxWidget`

- **Good:** Reuses WAL SQLite stores, zero new infra, secret-scrubbed, honest unmeasured states.
- **Bad:** Scoped to single-node SQLite store.

### Option 2: Separate message broker and external workflow UI

- **Good:** Higher horizontal scale.
- **Bad:** Unnecessary ops overhead and contradicts `$0` 80/20 simplicity.

### Option 3: Read-only event log only

- **Good:** Minimal code.
- **Bad:** No way to clear acknowledged threads or reply/fork from the inbox.

## D-0005 6+2 Pillars

- **Reliability:** Durable WAL ack state and offline-safe UI fallback.
- **Security:** Scrubbed notes, strict `threadId` validation, zero `D-0013` leaks.
- **Operational Excellence:** Real per-stage durations and bottleneck percentages.
- **Cost Optimization:** `$0` extra spend; pure stdlib and existing stores.
- **Performance Efficiency:** Bounded queries and single-pass aggregation.
- **Sustainability:** Reuses existing Python stores and Next.js proxy pattern.
- **Replaceability:** Modular widget, route proxy, and helper functions.
- **Understandability:** Turn-by-turn scrubber and explicit `Unmeasured` labels.

## More Information

- Specification: `docs/specs/0110-deterministic-pack-admission-stateless-graphs-and-ack-replay-inbox.md` (`SPEC-0110`).
- Related decisions: `D-0017`, `D-0031`, `D-0032`.
