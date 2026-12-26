---
id: D-0026
kind: adr
title: Use outbound-polling workstation bridge for live agy and pack telemetry
status: proposed
date: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: workstations require direct streaming WebSockets or multi-replica telemetry coordination beyond single-node JSON persistence
---

# Use outbound-polling workstation bridge for live agy and pack telemetry

## Context and Problem Statement

`loop-engine` runs inside the cluster and needs to (1) dispatch live prompts to workstation-installed official CLIs (`antigravity`, `claude-code`, `codex`, `hermes`) alongside existing `*-acpx` harnesses, and (2) display real-time health telemetry for all 19 Integration Packs without opening inbound ports on developer workstations or adding new database migrations or third-party dependencies.

## Decision Drivers

- **Security:** keep workstations free of inbound listeners and scope worker tokens strictly to `/workbench/harness/*` POST routes (including `POST /workbench/harness/packs/telemetry`) and the `POST /api/v1/packs/telemetry` alias.
- **Reliability and Honesty:** enforce bounded parallel probes with strict TTL expiration so stale or missing data never appears `live`.
- **Zero-dependency Simplicity:** pure Python stdlib implementation with optional atomic JSON persistence (`HUB_PACK_TELEMETRY_PATH`) and no new PostgreSQL tables.

## Considered Options

1. Extend `harness_worker.py` to support official direct harnesses (`antigravity`, `hermes`, `claude-code`, `codex`) and periodic `--push-pack-telemetry` pushes to `POST /api/v1/packs/telemetry`, backed by a TTL-bounded `PackTelemetryStore` and pure-stdlib `pack_probes.py`.
2. Expose an inbound HTTP/SSH server on each operator workstation for cluster-initiated polling and execution.
3. Add a new PostgreSQL telemetry table and external agent daemon (e.g. Telegraf/Prometheus exporter) for pack probes.

## Decision Outcome

Chosen option: **1**. Extend the existing outbound-polling worker boundary ([SPEC-0103](../specs/0103-live-workstation-harness-bridge-and-pack-telemetry.md)) so `c1` dispatches `antigravity` prompts via `harness_dispatch` and receives live 19-pack snapshots over the existing worker bearer token.

### Consequences

- Good: zero inbound ports on workstations; zero new pip dependencies; zero PostgreSQL table migrations.
- Good: remote-worker-aware `/api/v1/harnesses/agy/*` routes work seamlessly alongside loopback `agy` mode.
- Bad: telemetry is TTL-cached in memory (with optional single-file JSON persistence), so multi-replica `loop-engine` deployments need a shared store later.

### Confirmation

Verified by `services/loop-engine/tests/test_pack_probes_and_telemetry.py`, `python3 -m loop_engine.pack_probes --once`, `bash -n scripts/run-workstation-bridge.sh`, and `python3 scripts/check_docs.py`.

### Exit path

Swap `PackTelemetryStore` behind the same `record_snapshot` / `get_pack_telemetry` interface for a shared PostgreSQL or Valkey store when running multiple `loop-engine` replicas.

## Pros and Cons of the Options

- **Option 1 (outbound worker + TTL store):** strongest security posture, minimal operational footprint, clean exit path.
- **Option 2 (inbound workstation server):** expands attack surface and breaks behind NAT/firewalls.
- **Option 3 (new PG table + external daemon):** unnecessary complexity and migration risk for ephemeral health snapshots.

## More Information

- Related spec: [SPEC-0103](../specs/0103-live-workstation-harness-bridge-and-pack-telemetry.md).
