---
id: D-0031
kind: adr
title: Lean hub-mcp control plane and single box_exec tool
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w44-s1c-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: a new untrusted execution runtime, multi-tenant telemetry store, or non-FOSS harness adapter is proposed
---

# Lean hub-mcp control plane and single box_exec tool

## Context and Problem Statement

As Central Hub integrates multiple agent harnesses (`antigravity`, `hermes`, `openclaw`) and collects live operational telemetry, proliferating ad-hoc MCP tools and unredacted event logs increases attack surface and cognitive load. Operators also need measured E2E wave stage timings and honest online/offline worker visibility across harnesses.

## Decision Drivers

- Keep the `hub-mcp` tool surface small and auditable via a single `box_exec` tool.
- Track recurring capability friction with a Rule-of-3 gap indicator before building custom tooling.
- Ensure live conversation telemetry scrubs tokens, API keys, and emails both client-side and server-side before persistence.
- Report real measured wave stage durations and honest harness offline states (`never fake connected`).
- Preserve strict FOSS-only dependencies (`STD-0006`) and public-repo hygiene (`D-0013`).

## Considered Options

1. **Lean `hub-mcp` control plane with one `box_exec` tool, unified multi-harness dispatch, secret-scrubbed SQLite WAL telemetry, and wave timing spans.**
2. Expose separate MCP tools per CLI/command and store raw transcripts in SQLite.
3. Rely on manual spreadsheets and per-harness status pages.

## Decision Outcome

Adopt Option 1:

- Route boxed agent execution through one audited `box_exec` surface in `hub-mcp`.
- Expose unified honest status and dispatch helpers for `antigravity`, `hermes`, and `openclaw` in `harness_dispatch.py` and `harness_worker.py` (`shell=False`).
- Persist live conversation events exclusively through `HarnessEventsStore` with `scrub_text()` redaction and provide the stdlib `scripts/harness-telemetry-emit.py` emitter.
- Bridge canonical wave stages onto `StepTimingStore` via `wave_spans.py` and `scripts/emit-wave-span.py`.
- Surface capability gaps and harness switching in the web UI using CSS design tokens only and graceful offline proxy routes.

### Consequences

- **Positive:** Smaller MCP surface, zero raw secrets in telemetry storage, real bottleneck percentages for speedrun/ROTI views, and `$0` new dependencies.
- **Negative:** Requires wiring exported handlers in `api.py` and ensuring emitter scripts run with `0600` token files against HTTPS or loopback endpoints.

### Confirmation

Verified by `pytest -q services/loop-engine/tests/test_multi_harness_and_telemetry.py`, `pytest -q scripts/test_w44_telemetry_scripts.py`, `python3 scripts/check_docs.py`, and `npx tsc --noEmit` in `services/web`.

### Exit path

Delete `harness_events.py`, `wave_spans.py`, `scripts/harness-telemetry-emit.py`, `scripts/emit-wave-span.py`, and the new Next.js proxy routes under `services/web/src/app/api/v1/`, and revert the `openclaw` entries and UI widgets.

## Pros and Cons of the Options

### Option 1: Lean control plane + single box_exec + scrubbed telemetry + wave spans

- **Good:** Minimal attack surface, honest telemetry, strict FOSS, easy rollback.
- **Bad:** Requires one small SQLite table (`harness_events`) and two stdlib CLI scripts.

### Option 2: Separate MCP tools per command and raw transcripts

- **Good:** Less upfront redaction logic.
- **Bad:** High secret-leak risk and bloated MCP tool schemas.

### Option 3: Manual tracking

- **Good:** Zero code.
- **Bad:** Leaves speedrun/ROTI durations empty and hides recurring capability gaps.

## D-0005 6+2 Pillars

- **Reliability:** SQLite WAL mode, honest `worker_offline` refusals, and graceful Next.js proxy fallbacks.
- **Security:** Single audited `box_exec` boundary, `shell=False`, double-layer secret scrubbing, and loopback/HTTPS URL guards.
- **Operational Excellence:** Real wave stage timing spans and Rule-of-3 capability-gap visibility.
- **Cost Optimization:** `$0` extra spend; stdlib Python and existing SQLite.
- **Performance Efficiency:** Bounded payload sizes and indexed SQLite queries.
- **Sustainability:** Reuses `StepTimingStore` and `agy_adapter.scrub_text()`.
- **Replaceability:** Modular files and standard REST/JSON contracts.
- **Understandability:** Clear stage-to-category mapping and honest UI offline labels.

## More Information

- Specification: `docs/specs/0108-hub-mcp-control-plane-gap-loop-and-box-exec.md` (`SPEC-0108`).
- Related decisions: `D-0017`, `D-0023`, `D-0026`, `D-0030`.
