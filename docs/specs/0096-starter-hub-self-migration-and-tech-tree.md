---
id: SPEC-0096
kind: spec
title: Starter Hub self-migration CLI and declarative pack tech tree
status: proposed
created: 2026-12-26
updated: 2026-12-26
---

# Starter Hub self-migration CLI and declarative pack tech tree

## Context

Operators migrating from a local Starter Hub SQLite deployment to a larger host need a deterministic, checksummed export/verify/import workflow with zero new dependencies. At the same time, operators onboarding the 19 integration packs under `packs/` need a declarative progression graph that separates unlocked packs from the next two unlockable steps.

## Approach

- Add `scripts/starter_hub_migrate.py` (standard library only):
  - `export`: uses `sqlite3.Connection.backup()` for consistent snapshots, copies pack config files, and writes `manifest.json` with SHA-256 digests, sizes, and SQLite table counts.
  - `verify`: validates manifest schema, rejects path traversal and symlinks, checks SHA-256 and byte sizes, and runs `PRAGMA integrity_check`.
  - `import`: verifies first, supports `--dry-run` with zero writes, and atomically restores SQLite via temp file + `os.replace`.
- Add `packs/tech-tree.json` mapping all 19 real integration packs across 4 tiers (`Tier 0: Starter Cave`, `Tier 1: Assimilate & Move Base`, `Tier 2: Multi-Agent Factory`, `Tier 3: Spoke Hubs`).
- Add `services/loop-engine/src/loop_engine/tech_tree.py` and expose `GET /api/v1/tech-tree` returning `unlocked` nodes and `next_available` (capped at 2).
- Document the decision in [D-0022](../decisions/0022-model-platform-progression-as-declarative-pack-tech-tree.md).

## Acceptance criteria

- `scripts/starter_hub_migrate.py` passes export -> verify -> dry-run import -> live import round-trip tests, rejects SHA-256 tampering, and rejects path traversal.
- `packs/tech-tree.json` references all 19 repository packs with valid tier orders and prerequisites.
- `GET /api/v1/tech-tree` returns live unlocked state and at most 2 `next_available` nodes.
- `python3 scripts/check_docs.py` and `python3 scripts/check_adr_guards.py` exit 0.
