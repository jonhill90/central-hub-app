---
id: D-0040
kind: adr
title: Adopt interactive screens event graph subscribers and pack actions
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w54-s1c-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: trigger_bus event volume requires an external broker or pack actions need asynchronous job queuing
---

# Adopt interactive screens event graph subscribers and pack actions

## Context and Problem Statement

`/screens` previously lacked live interactive transports, `trigger_bus` had no production event-to-graph subscribers, `/graphs` lacked visual authoring and validation, pack actions had no callable HTTP/`hub-mcp` seam, PG/Valkey probes conflated CLI presence with live service health, and `box-watch` lacked digest-pinned CI publishing.

## Decision Drivers

- Interactive, honest 4-mode `/screens` with `BoxTerminal.tsx`, verified transports, `delegate_human` takeover, and zero fake active sessions.
- Idempotent event-driven graph execution across `pr.merged`, `signal.created`, `pack.degraded`, `trust.expired`, and `brain.contradiction`.
- Self-service visual graph authoring with cycle and reachability validation before persistence.
- Callable pack actions over the existing HTTP-only `hub-mcp` seam and strict FOSS (`STD-0006`) compliance.

## Considered Options

1. **Adopt in-app interactive `/screens`, `trigger_bus` event-to-graph subscribers with event-ID dedup, visual `/graphs` authoring, callable pack action adapters with protocol-level probes, and digest-pinned `box-watch` CI publishing.**
2. Keep read-only screen placeholders and manual graph/pack invocation.
3. Introduce an external commercial workflow orchestrator and hosted terminal broker.

## Decision Outcome

Adopt Option 1:

- Mount `BoxTerminal.tsx` in Terminal tiles on `/screens`, verify Browser/Desktop/App transports over HTTP with `delegate_human` takeover, emit zero fake active sessions on failed probes, and preserve `mode`/`sessions` telemetry.
- Register idempotent `trigger_bus` subscribers for `pr.merged`, `signal.created`, `pack.degraded`, `trust.expired`, and `brain.contradiction`, exposed via `GET /api/v1/triggers/subscriptions` and `POST /api/v1/triggers/test-fire`.
- Add visual graph authoring in `/graphs` with live cycle/reachability validation, `POST /api/v1/graphs` save, 1-click launch, and a Trigger Subscriptions panel.
- Expose `POST /api/v1/packs/{pack_id}/actions/{action}` plus `hub-mcp` `pack_action` (HTTP-only), separate `cli_ready` from `service_live` in PG/Valkey probes, and publish `ghcr.io/jonhill90/central-hub-box-watch` by digest on `main` for `LOOP_ENGINE_BOX_WATCH_IMAGE`.

### D-0005 6+2 Pillar Trade-offs

- **Reliability:** Idempotent event-ID deduplication prevents duplicate runs; honest probe failures prevent phantom sessions.
- **Security:** `hub-mcp` remains HTTP-only; `delegate_human` keeps privileged interactions explicit; digest pinning prevents mutable-tag drift.
- **Operational Excellence:** `GET /api/v1/triggers/subscriptions`, `POST /api/v1/triggers/test-fire`, and split `cli_ready`/`service_live` probes shorten triage time.
- **Cost Optimization:** Zero extra spend using in-app FOSS components and existing Postgres/Valkey/CI infrastructure.
- **Performance Efficiency:** In-process `trigger_bus` dispatch and direct HTTP readiness probes avoid external broker hops.
- **Sustainability:** Reuses existing `loop-engine` and `BoxTerminal.tsx` primitives with no idle external services.
- **Replaceability:** Standard HTTP OpenAPI endpoints, portable graph JSON, and OCI digest references keep every seam swappable (`STD-0006`).
- **Understandability:** Visual graph validation and explicit Trigger Subscriptions panel make event routing inspectable before launch.

### Consequences

- **Positive:** End-to-end interactive screens, automated idempotent event-to-graph routing, validated visual graph authoring, callable pack actions, and reproducible `box-watch` deployments.
- **Negative:** Slightly higher state complexity inside `trigger_bus` deduplication and `/graphs` client validation.

### Confirmation

Verified by `python3 scripts/check_docs.py`, `python3 scripts/codex_lint.py`, API/unit tests, and CI publishing of `ghcr.io/jonhill90/central-hub-box-watch`.

### Exit path

Disable `trigger_bus` subscriber registration via configuration, revert `/graphs` to JSON view, disable `pack_action` in `hub-mcp`, and clear `LOOP_ENGINE_BOX_WATCH_IMAGE` to fall back to local builds.

## Pros and Cons of the Options

### Option 1: In-app FOSS interactive screens, subscribers, visual graphs, and pack actions

- **Good:** Strictly FOSS (`STD-0006`), zero new external brokers, preserves the single HTTP data seam.
- **Bad:** In-process `trigger_bus` is bounded to single-instance throughput unless later externalized.

### Option 2: Read-only placeholders and manual triggers

- **Good:** Lower code surface.
- **Bad:** Forces manual terminal/CLI hops and leaves event-driven automation incomplete.

### Option 3: External commercial orchestrator and terminal broker

- **Good:** Offloads scaling.
- **Bad:** Violates strict FOSS (`STD-0006`) and zero-extra-spend constraints.

## More Information

- Specification: `docs/specs/0117-interactive-4mode-screens-live-triggers-visual-graphs-and-pack-actions.md` (`SPEC-0117`).
- Related decisions: `D-0036`, `D-0039`.
