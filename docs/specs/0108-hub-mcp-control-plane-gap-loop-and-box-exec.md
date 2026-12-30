---
id: SPEC-0108
kind: spec
title: Hub-MCP control plane, Rule-of-3 gap loop, single box_exec tool, and live multi-harness telemetry
status: accepted
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Spec 0108: Hub-MCP control plane, Rule-of-3 gap loop, single box_exec tool, and live multi-harness telemetry

## Context

Operators use multiple coding-agent harnesses (`antigravity`, `hermes`, `openclaw`) alongside the Central Hub web UI and `hub-mcp` gateway. Previously, live harness conversation events, E2E wave stage timing spans, and unified harness availability were either unmeasured or scattered across separate paths. Adding a lean control-plane surface with a single audited `box_exec` tool, a Rule-of-3 capability-gap indicator, secret-scrubbed harness telemetry, and real stage timing spans closes these observability gaps without adding new runtime dependencies.

## Approach

- **Lean `hub-mcp` control plane & single `box_exec` tool:** Keep the external MCP tool surface minimal by routing boxed execution through one audited `box_exec` tool with strict allowlists and redaction.
- **Rule-of-3 capability-gap loop:** Surface recurring capability gaps via `GET /api/v1/capability-gaps` and render a compact indicator inside the Ops Brief widget so repeated friction (`>= 3` occurrences) becomes visible before building new tooling.
- **Multi-harness dispatch (`antigravity`, `hermes`, `openclaw`):**
  - Extend `harness_worker.HARNESSES` and `build_harness_invocation()` with safe `shell=False` invocation for `openclaw`.
  - Add `unified_harnesses_status()` and `dispatch_harness_turn()` in `harness_dispatch.py` that honestly report connected vs offline worker state (returning `409 worker_offline` instead of faking dispatch).
  - Add a compact harness selector in `FloatingStudioDock.tsx` wired to `/api/v1/harnesses/status` and `/api/v1/harnesses/dispatch`.
- **Secret-scrubbed live conversation telemetry:**
  - Add `HarnessEventsStore` (SQLite WAL) in `services/loop-engine/src/loop_engine/harness_events.py` scrubbing `summary`, `message`, `tool_name`, and `metadata` through `scrub_text()` before storage.
  - Add pure Python stdlib emitter CLI `scripts/harness-telemetry-emit.py` (with `--dry-run`) that reads `transcript.jsonl`, `--summary`, or stdin JSON and POSTs sanitized events to `/api/v1/workbench/harness/events`.
- **Real E2E wave stage timing spans:**
  - Add `services/loop-engine/src/loop_engine/wave_spans.py` bridging canonical wave stages (`brief`, `parallel-build`, `local-gate`, `browser-gate`, `cross-family-review`, `github-ci`, `argocd-sync`, `notebook`) onto `StepTimingStore` and computing real bottleneck percentages.
  - Add pure Python stdlib emitter CLI `scripts/emit-wave-span.py` (with `--dry-run`) targeting `POST /api/v1/telemetry/spans`.

## D-0005 6+2 Pillars

- **Reliability:** SQLite WAL stores, explicit `worker_offline` refusals, and graceful Next.js proxy fallbacks (`available: false` when `loop-engine` is offline).
- **Security:** `shell=False` argv builders, local and server-side `scrub_text()` redaction before persistence, loopback-or-HTTPS URL validation, and `0600` token-file checks.
- **Operational Excellence:** Real wave stage timing spans replace empty speedrun/ROTI durations with measured bottleneck shares.
- **Cost Optimization:** `$0` extra spend; pure Python stdlib CLIs and SQLite WAL.
- **Performance Efficiency:** Minimal query overhead and bounded event/metadata lengths.
- **Sustainability:** Reuses existing `StepTimingStore` and `agy_adapter.scrub_text()`.
- **Replaceability:** Each emitter CLI and Next.js proxy route can be removed independently without impacting core loop execution.
- **Understandability:** Explicit offline states, Rule-of-3 gap thresholds, and canonical stage-to-category mapping.

## Acceptance criteria

- `pytest -q services/loop-engine/tests/test_multi_harness_and_telemetry.py` exits `0`.
- `pytest -q scripts/test_w44_telemetry_scripts.py` exits `0`.
- `python3 scripts/check_docs.py` exits `0`.
- `npx tsc --noEmit` in `services/web` exits `0`.
- Zero hex color literals added in `services/web/src/`.

## Exit Path

Remove `harness_events.py`, `wave_spans.py`, the two emitter scripts, and the five new Next.js proxy routes under `services/web/src/app/api/v1/`. Revert the `openclaw` addition in `harness_worker.py`/`harness_dispatch.py` and the UI selector/gap card independently.
