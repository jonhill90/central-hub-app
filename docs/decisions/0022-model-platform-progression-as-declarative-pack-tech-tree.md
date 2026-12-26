---
id: D-0022
kind: adr
title: Model platform progression as declarative pack tech tree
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
revisit-when: pack prerequisites become dynamic or tenant-scoped
---

# Model platform progression as declarative pack tech tree

## Context and Problem Statement

Central Hub includes 19 integration packs under `packs/`. Without a declarative dependency graph, onboarding shows an undifferentiated list of packs rather than a staged path from Starter Hub to Spoke Hubs. Starter Hub users also need a safe, stdlib-only migration CLI to move local SQLite state and pack configs between hosts.

## Decision Drivers

- **Security:** fail-closed SHA-256 verification and path-traversal guards on migration bundles; no secrets or local paths stored in manifests.
- **Reliability:** atomic SQLite backup (`sqlite3.Connection.backup`) and temp-file replacement during import.
- **Cost Optimization and Sustainability:** stdlib-only Python CLI and pure JSON tech tree with zero new third-party dependencies.
- **Replaceability:** declarative `packs/tech-tree.json` decouples progression data from API and UI code.

## Considered Options

1. Store progression in a declarative `packs/tech-tree.json` evaluated by `GET /api/v1/tech-tree`, paired with stdlib `scripts/starter_hub_migrate.py`.
2. Hardcode progression tiers and prerequisites inside frontend React components.
3. Introduce an external workflow engine or database table solely for pack progression.

## Decision Outcome

Chosen option: **1**. Add `packs/tech-tree.json`, `services/loop-engine/src/loop_engine/tech_tree.py`, `GET /api/v1/tech-tree`, and `scripts/starter_hub_migrate.py` ([spec 0096](../specs/0096-starter-hub-self-migration-and-tech-tree.md)).

### Consequences

- Good: progression stays synchronized with real pack IDs in CI tests and adds zero runtime dependencies.
- Good: Starter Hub migrations verify SHA-256 checksums and SQLite integrity before writing targets.
- Bad: prerequisite edges are static until tenant-scoped overrides are needed.

### Confirmation

- `scripts/test_starter_hub_migrate.py` passes export/verify/dry-run/import, tamper rejection, and path-traversal tests.
- `services/loop-engine/tests/test_tech_tree.py` verifies all 19 packs and the `next_available` cap.
- `python3 scripts/check_docs.py` and `python3 scripts/check_adr_guards.py` exit 0.

### Exit path

Remove `scripts/starter_hub_migrate.py`, `scripts/test_starter_hub_migrate.py`, `packs/tech-tree.json`, `services/loop-engine/src/loop_engine/tech_tree.py`, `services/loop-engine/tests/test_tech_tree.py`, and the `GET /api/v1/tech-tree` route in `services/loop-engine/src/loop_engine/api.py`.

## Pros and Cons of the Options

### Option 1: Declarative JSON tech tree and stdlib migration CLI

- Good: testable, versioned in git, zero extra dependencies.
- Bad: requires a PR to adjust tier edges.

### Option 2: Hardcoded frontend tiers

- Good: no backend endpoint needed.
- Bad: drifts from `packs/` and cannot be queried by CLIs or agents.

### Option 3: External workflow engine

- Good: supports dynamic branching.
- Bad: unnecessary operational overhead for a 19-node DAG.

## More Information

- Related: [spec 0096](../specs/0096-starter-hub-self-migration-and-tech-tree.md), [D-0013](0013-adopt-starter-hub-docker-runtime-and-pluggable-auth.md), [D-0015](0015-adopt-dual-unlock-integration-packs.md).
