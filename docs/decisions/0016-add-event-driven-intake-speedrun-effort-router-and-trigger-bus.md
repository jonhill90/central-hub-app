---
id: D-0016
kind: adr
title: Add event-driven intake, speedrun cockpit, effort auto-shifter, and trigger bus
status: accepted
date: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
accepted-evidence:
  approved-by: owner
  approved-at: 2026-12-26T09:13:49Z
  approved-commit: 42888eed14904b978327c1f41e6b13398e69d16e
  approval-ref: "owner overnight approval directive (2026-12-26)"
  approval-names: "D-0016 approved by owner overnight directive and authored in commit 42888eed14904b978327c1f41e6b13398e69d16e"
  check: "merged on main in commit 42888ee with CI passing; accepted on 2026-12-26"
  merged: "merged on main as 42888ee"
revisit-when: an external message broker replaces the in-process trigger bus or effort routing moves to a separate service
---

# Add event-driven intake, speedrun cockpit, effort auto-shifter, and trigger bus

## Context and Problem Statement

Capturing raw operator requests, deduplicating overlapping notes, routing task complexity to appropriate model effort tiers, and dispatching lifecycle events were previously manual steps. PR #160 (`85826ff`) added the feature intake API and MCP tools, PR #164 (`b1e6468`) added the effort auto-shifter and event trigger bus, and PR #165 (`ee00cca`) added brain-dump auto-deduplication plus the `/speedrun` cockpit UI.

## Decision Drivers

- **Cost Optimization and Performance Efficiency:** `effort_router.py` downshifts routine tasks to lower-effort tiers and reserves high effort for novel architecture.
- **Operational Excellence and Understandability:** brain-dump auto-dedupe and `/speedrun` turn noisy notes into clean, inspectable intake items.
- **Reliability and Security:** `validate_emit_payload` validates event payload shape, JSON format, and size (callers must keep secrets out of event payloads because the bus does not scrub secrets), with zero unreviewed auto-merges.
- **Replaceability (strict FOSS):** pure Python modules in `services/loop-engine/` with no external proprietary workflow SaaS dependency.

## Considered Options

1. Implement intake, auto-dedupe, effort routing, and an in-process trigger bus inside `loop-engine` with a `/speedrun` web cockpit.
2. Deploy a separate external message broker (Kafka/Temporal) for early intake and event routing.
3. Keep all intake triage and effort selection manual in chat prompts.

## Decision Outcome

Chosen option: **1**. `services/loop-engine/src/loop_engine/intake.py`, `services/loop-engine/src/loop_engine/effort_router.py`, and `services/loop-engine/src/loop_engine/trigger_bus.py` provide the backend, exposed via `services/loop-engine/src/loop_engine/api.py`, `services/mcp/src/hub_mcp/intake.py`, and `services/web/src/app/speedrun/page.tsx` (`SpeedrunClient.tsx`) ([spec 0088](../specs/0088-event-driven-intake-speedrun-effort-router-and-trigger-bus.md)).

### Consequences

- Good: zero extra infrastructure containers required for event-driven intake and effort routing.
- Good: auto-dedupe prevents duplicate work items from accumulating during rapid brain-dumps.
- Bad: the in-process trigger bus is single-node and will need an external broker if horizontal multi-replica fan-out is later required.

### Confirmation

- `services/loop-engine/tests/test_intake.py` and `services/mcp/tests/test_intake_tools.py` verify intake and auto-dedupe.
- `services/loop-engine/tests/test_high_apm_speed.py` verifies effort routing and trigger bus dispatch.

### Exit path

Disable trigger bus subscriptions and remove `services/web/src/app/speedrun/page.tsx` or swap `trigger_bus.py` for a FOSS broker (such as Valkey Streams or NATS) behind the same publish/subscribe interface.

## Pros and Cons of the Options

### Option 1: In-process `loop-engine` intake, effort router, trigger bus + `/speedrun`

- Good: low operational overhead, `$0` extra spend, clean local tests.
- Bad: single-node event delivery only.

### Option 2: External broker from day one

- Good: horizontal durability out of the box.
- Bad: premature operational complexity and RAM overhead.

### Option 3: Manual triage only

- Good: zero code to maintain.
- Bad: high latency and inconsistent effort allocation.

## More Information

- Related: [spec 0088](../specs/0088-event-driven-intake-speedrun-effort-router-and-trigger-bus.md), [D-0008](0008-run-the-pickup-loop-in-the-app.md).
