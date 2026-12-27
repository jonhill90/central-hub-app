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

- `pytest -q services/loop-engine/tests/test_w46_ack_inbox_and_roti.py services/loop-engine/tests/test_step_timing.py` exits `0`.
- `python3 scripts/check_docs.py` exits `0`.
- `python3 scripts/check_adr_guards.py` exits `0`.

## Exit Path

Remove `AckInboxWidget.tsx`, `threads/[threadId]/ack/route.ts`, and `test_w46_ack_inbox_and_roti.py`, and revert the additive helpers in `harness_events.py`, `wave_spans.py`, `pr_roti.py`, and `SpeedrunClient.tsx`.
