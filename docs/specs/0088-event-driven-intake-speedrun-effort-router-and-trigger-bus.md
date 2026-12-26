---
id: SPEC-0088
kind: spec
title: Event-driven intake, brain-dump auto-dedupe, speedrun cockpit, effort auto-shifter, and trigger bus
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0088: Event-driven intake, brain-dump auto-dedupe, speedrun cockpit, effort auto-shifter, and trigger bus

## Context

Manual triage of operator notes and static model-effort allocation create latency and wasted token budget across multi-agent waves. Three coordinated PRs added an event-driven intake and dispatch pipeline: PR #160 (`85826ff`) added the feature intake API and `hub-mcp` tools, PR #164 (`b1e6468`) added the effort auto-shifter and event trigger bus, and PR #165 (`ee00cca`) added brain-dump auto-deduplication plus the `/speedrun` cockpit UI.

## Approach

- **Event-driven feature intake** (`services/loop-engine/src/loop_engine/intake.py`, `services/loop-engine/src/loop_engine/api.py`, `services/loop-engine/src/loop_engine/cli.py`, `services/mcp/src/hub_mcp/intake.py`, `services/mcp/src/hub_mcp/server.py`): captures incoming requests as structured intake items with CLI, HTTP API, and MCP tool surfaces.
- **Brain-dump auto-dedupe and `/speedrun` cockpit** (`services/loop-engine/src/loop_engine/intake.py`, `services/web/src/app/speedrun/page.tsx`, `services/web/src/app/speedrun/SpeedrunClient.tsx`): deduplicates overlapping raw brain-dump items and renders them in the `/speedrun` web cockpit backed by `/api/v1/speedrun`.
- **Effort auto-shifter** (`services/loop-engine/src/loop_engine/effort_router.py`): classifies task complexity and routes routine work to lower-effort tiers while reserving high effort for novel architecture.
- **Event trigger bus** (`services/loop-engine/src/loop_engine/trigger_bus.py`, `services/loop-engine/src/loop_engine/api.py`, `services/loop-engine/src/loop_engine/cli.py`): provides an in-process publish/subscribe event bus building block invoked via the manual event API endpoint; automatic intake and lifecycle subscriber wiring is future work.

## Acceptance criteria

- Intake creation, listing, and brain-dump auto-dedupe pass unit tests (`services/loop-engine/tests/test_intake.py`, `services/mcp/tests/test_intake_tools.py`).
- Effort auto-shifter tiering and event trigger bus dispatch pass deterministic tests (`services/loop-engine/tests/test_high_apm_speed.py`).
- The `/speedrun` cockpit route exists and preserves existing UX invariants (`services/web/tests/ux-v5-clean-kills.test.ts`).

## Not in scope

- Automatically merging pull requests directly from the trigger bus without CI and independent review.
- Storing raw secrets or private credentials in intake payloads.
