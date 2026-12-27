---
id: SPEC-0110
kind: spec
title: Deterministic pack admission, stateless wave graphs, and ack replay inbox
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Spec 0110: Deterministic pack admission, stateless wave graphs, and ack replay inbox

## Context

Central Hub needs a low-friction 80/20 workflow for admitting new packs deterministically, executing stateless wave graphs, and letting the owner review, scrub, acknowledge, reply to, or fork live harness threads without leaking secrets or fabricating timing telemetry.

## Approach

- **Deterministic Pack Scaffold & 6-Layer Strict-FOSS Admission (`scripts/pack_scaffold.py`, `services/loop-engine/src/loop_engine/pack_admission.py`, `scripts/check_pack_admission.py`, `packs/schema/pack.schema.json`, `pack_probes.py`):**
  - Generate `pack.json`, `SKILL.md` (`<= 80` lines), optional `tech-tree.json` entry, and Option A GitOps `infra_claim.yaml` (`gitops_pr_only: true`) deterministically with `--check` drift detection.
  - Enforce 6 fail-closed admission layers in CI (`.github/workflows/ci.yml`): strict schema + `D-0013` public-repo hygiene, `STD-0006` OSI SPDX allowlist + 4 Core Slots bounds, secret/AST `shell=False`/SSRF guard, SHA-256 manifest digest pin, tiered isolation classification, and quarantine status.
  - Align `pack_probes.py` with `pack.json` across the 6 RB-0315 manifest-vs-probe drifts (`obsidian-notebook`, `memory-providers`, `hermes`, `kubernetes`, `docker`, `github`).
- **Stateless Wave Graph & Live Replay (`services/loop-engine/src/loop_engine/graphs/wave-intake-parallel.json`, `graph_replay.py`, `services/web/src/app/graphs/page.tsx`, `LiveGraphReplayWidget.tsx`, `api/v1/runs/[runId]/replay/route.ts`):**
  - Define the 7-stage stateless-node wave graph (`intake -> brief -> parallel_build -> static_gate -> browser_gate -> cross_family_review -> release_sync`) with durable checkpoint boundaries.
  - Serve `GET /api/v1/runs/{runId}/replay` with scrubbed events and exact per-node `duration_ms`, restore the visible `Graphs` nav entry + `/graphs` route alias, and expose the drop-in `Live Graph Execution & Replay` widget in `RightWidgetDrawer` and Agent Profile.
- **Durable Thread Ack & Replay Store (`services/loop-engine/src/loop_engine/harness_events.py`):**
  - Add `harness_thread_acks` table (`thread_id`, `action` in `ack | reply | spawn_fresh`, `note`, `actor`, `acked_at`, `last_event_id`).
  - Add `ack_thread()` scrubbing `note` through `scrub_text()` and appending a scrubbed `note` event for `reply` and `spawn_fresh`.
  - Add `list_threads()` grouping events by `session_id` (falling back to `event_id`) with oldest-first replay order and accurate `needs_ack` tracking.
- **Measured Stage Durations & Bottleneck `%` (`wave_spans.py`, `pr_roti.py`, `SpeedrunClient.tsx`):**
  - Extend `get_wave_spans_summary()` with per-stage `by_stage` breakdowns (`duration_ms`, `share_pct`, `span_count`, `open_span_count`, `started_at`, `ended_at`, `bottleneck`), keeping unmeasured stages `null`.
  - Add `attach_wave_timing()` in `pr_roti.py` to enrich `/api/v1/telemetry/roti` with real `stage_timing`.
  - Update `SpeedrunClient.tsx` to display measured stage durations and bottleneck `%` (showing `Unmeasured` when no spans exist).
- **`Needs Your Ack` Inbox & Replay Widget (`AckInboxWidget.tsx`):**
  - Provide a CSS-variable-only inbox with thread list, badge count, turn-by-turn replay scrubber, and `Acknowledge`, `Reply`, and `Spawn Fresh Thread` actions wired to `POST /api/v1/workbench/harness/threads/{threadId}/ack`.
- **Next.js Proxy (`services/web/src/app/api/v1/workbench/harness/threads/[threadId]/ack/route.ts`):**
  - Mirror the existing harness events route with strict `threadId` validation, bearer-token forwarding, `no-store`, and timeout guards.

## D-0005 6+2 Pillars

- **Reliability:** Durable SQLite WAL ack persistence and graceful fallback when upstream telemetry is offline.
- **Security:** Every free-text field and reply note scrubbed via `scrub_text()`; strict `threadId` validation; zero `D-0013` private hostnames/IPs.
- **Operational Excellence:** Clear `needs_ack_count`, real `by_stage` bottleneck shares, and exact replay turn indices.
- **Cost Optimization:** `$0` extra spend; pure stdlib SQLite and zero new runtime npm dependencies.
- **Performance Efficiency:** Bounded thread queries and single-pass `by_stage` aggregation.
- **Sustainability:** Reuses existing `HarnessEventsStore`, `StepTimingStore`, and `PrRotiStore`.
- **Replaceability:** Modular widget and route proxy can be swapped or removed independently.
- **Understandability:** Chronological replay scrubber and explicit `Unmeasured` labels prevent telemetry confusion.

## Acceptance criteria

- `python3 scripts/check_pack_admission.py` exits `0` (`22/22` packs admitted, `0` quarantined).
- `pytest -q services/loop-engine/tests/test_pack_scaffold_and_admission.py services/loop-engine/tests/test_w46_graph_replay.py services/loop-engine/tests/test_w46_ack_inbox_and_roti.py services/loop-engine/tests/test_step_timing.py` exits `0`.
- `npx vitest run tests/w46-graph-replay.test.ts` and `npm test` + `npm run build` exit `0`.
- `python3 scripts/check_docs.py` and `python3 scripts/check_adr_guards.py` exit `0`.

## Exit Path

Remove `scripts/pack_scaffold.py`, `scripts/check_pack_admission.py`, `pack_admission.py`, `graph_replay.py`, `graphs/wave-intake-parallel.json`, `src/app/graphs/page.tsx`, `LiveGraphReplayWidget.tsx`, `AckInboxWidget.tsx`, `runs/[runId]/replay/route.ts`, `threads/[threadId]/ack/route.ts`, and the W46 tests, and revert the additive helpers in `api.py`, `harness_events.py`, `wave_spans.py`, `pr_roti.py`, `pack_probes.py`, `hub-workspace-doc.ts`, and `SpeedrunClient.tsx`.
