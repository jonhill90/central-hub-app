---
id: SPEC-0117
kind: spec
title: Interactive 4-mode screens live triggers visual graphs and pack actions
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w54-s1c-builder
related: [D-0040, SPEC-0116, D-0039, D-0036]
---

# Interactive 4-mode screens live triggers visual graphs and pack actions

## Context

Operators need real interactive 4-mode `/screens` backed by live readiness probes, production event-to-graph subscribers on `trigger_bus`, visual graph authoring in `/graphs`, callable pack action adapters across HTTP and `hub-mcp`, and digest-pinned container publishing for `central-hub-box-watch`.

## Approach

### 1. Real Interactive 4-Mode `/screens`

- Terminal tiles mount the native `BoxTerminal.tsx` xterm component directly instead of static placeholder output.
- Browser, Desktop, and App transports verify readiness over HTTP and expose `delegate_human` takeover when human intervention is required.
- Failed HTTP readiness probes render honest unavailable states with zero fake active sessions.
- Existing `mode` and `sessions` telemetry fields are preserved for operators and status widgets.

### 2. Live Production Event-to-Graph Subscribers

- `trigger_bus` wires production subscribers for `pr.merged`, `signal.created`, `pack.degraded`, `trust.expired`, and `brain.contradiction`.
- Delivery uses idempotent event-ID deduplication so retried events never launch duplicate graph runs.
- `GET /api/v1/triggers/subscriptions` lists active subscriber mappings and `POST /api/v1/triggers/test-fire` exercises delivery on demand.

### 3. Visual Graph Authoring in `/graphs`

- `/graphs` adds a visual authoring mode with a node/edge editor and live cycle and reachability validation before save.
- `POST /api/v1/graphs` persists validated graph definitions, with 1-click launch from the editor.
- A Trigger Subscriptions panel surfaces active `trigger_bus` mappings and test-fire controls alongside authored graphs.

### 4. Callable Pack Action Adapters & Protocol-Level Probes

- `POST /api/v1/packs/{pack_id}/actions/{action}` invokes declared pack action adapters over the existing HTTP API seam.
- `hub-mcp` exposes the matching `pack_action` tool calling `loop-engine` over HTTP only.
- Protocol-level Postgres and Valkey probes separate `cli_ready` (local client availability) from `service_live` (verified live protocol handshake).

### 5. Digest-Pinned `box-watch` Image Publishing

- CI publishes `ghcr.io/jonhill90/central-hub-box-watch` by immutable digest on pushes to `main`.
- Runtime configuration wires `LOOP_ENGINE_BOX_WATCH_IMAGE` to the digest-pinned reference.

## Acceptance criteria

- `/screens` mounts `BoxTerminal.tsx` in Terminal mode, reports zero fake active sessions on failed readiness probes, and preserves `mode`/`sessions` telemetry.
- `GET /api/v1/triggers/subscriptions` and `POST /api/v1/triggers/test-fire` cover all five event types with idempotent event-ID deduplication.
- `/graphs` validates cycles and reachability before `POST /api/v1/graphs` save and exposes 1-click launch and the Trigger Subscriptions panel.
- `POST /api/v1/packs/{pack_id}/actions/{action}` and `hub-mcp` `pack_action` pass contract tests, and PG/Valkey probes distinguish `cli_ready` from `service_live`.
- `python3 scripts/check_docs.py` and `python3 scripts/codex_lint.py` pass with zero `D-0013` leaks.
