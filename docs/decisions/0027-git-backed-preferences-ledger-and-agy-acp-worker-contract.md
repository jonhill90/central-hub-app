---
id: D-0027
kind: adr
title: Git-backed preferences ledger and agy ACP worker contract
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: builder-w40-s1a
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: preferences.yaml exceeds 100 KB or multi-tenant isolation requires per-user database partitioning
---

# Git-backed preferences ledger and agy ACP worker contract

## Context and Problem Statement

Wave 40 fixes a live contract mismatch in `agy_adapter.py` (where `--acp` and `--cwd` flags were emitted instead of the `agy acp` subcommand and `subprocess.Popen(..., cwd=...)`) and introduces a durable operator Taste & Constraint Ledger (`preferences.yaml` projected into SQLite `loop_preferences` plus `loop_decision_cards`).

## Decision Drivers

- Match the exact official `agy` CLI contract without shell interpolation or argv prompt exposure.
- Keep operator preferences and constraints reviewable in Git while supporting fast API reads/writes.
- Prevent prompt bloat with a hard `<= 2048`-byte compiled context slice and stale-constraint decay tracking.
- Stay strictly FOSS with zero extra paid dependencies.

## Considered Options

1. **Git-backed `preferences.yaml` with SQLite projection + `agy acp` / stdin `stream-json` contract.**
2. Database-only preferences with no Git-tracked seed file.
3. Passing prompts and working directories as ad-hoc CLI flags.

## Decision Outcome

Adopt Option 1:

- `preferences.yaml` at the repository root is the canonical human-readable seed and atomic write-back target for `likes`, `dislikes`, `active_constraints`, and `retired_constraints`.
- `loop-engine` projects those records into SQLite (`loop_preferences` and `loop_decision_cards`) with `timeout=30.0` and `PRAGMA busy_timeout=30000`, exposes `/api/v1/preferences` and `/api/v1/decisions/cards`, and compiles a deterministic `<= 2048`-byte slice.
- `agy_adapter.py` emits `["agy", "acp", ...]` for ACP mode, rejects `--acp` and `--cwd` flags, validates working directories via `validate_cwd()`, and passes headless prompts on stdin to `agy -p --output-format stream-json`.

### Consequences

- Prompts never appear in `/proc/<pid>/cmdline` or `ps` output for `antigravity` worker jobs.
- Stale constraints (`age_days > ttl_days`) are surfaced explicitly for 1-click retire or restore.
- Atomic write-back keeps `preferences.yaml` synchronized with API mutations.

### Confirmation

- `test_agy_adapter.py` validates `agy acp`, `--acp`/`--cwd` rejection, stdin prompt passing, and `stream-json` extraction.
- `test_preferences.py` validates stale decay, `<= 2048`-byte cap, retire/restore, voting, and A/B decision card HTTP routes.
- `test_intake.py` passes 5 consecutive runs with zero SQLite lock errors.

### Exit path

Remove `services/loop-engine/src/loop_engine/preferences.py`, delete the `/api/v1/preferences` and `/api/v1/decisions/cards` routes from `api.py`, and keep `preferences.yaml` as a plain static documentation file; revert `agy_adapter.py` to a single plain-text `-p` invocation if `stream-json` output format changes.

## Pros and Cons of the Options

- **Option 1 (Chosen):** Auditable in Git, zero extra dependencies, safe stdin execution, bounded prompt slice.
- **Option 2 (DB-only):** Harder to diff/review in pull requests and lacks a clean seed file.
- **Option 3 (CLI flags):** Incompatible with current `agy` CLI and exposes prompt text in process listings.

## More Information

- Implements [SPEC-0104](../specs/0104-agy-acp-bridge-and-taste-constraint-control-surface.md).
- Builds on [D-0018](0018-integrate-antigravity-via-official-cli-acp-and-conversations-api.md) and [D-0026](0026-outbound-polling-workstation-bridge-for-live-agy-and-pack-telemetry.md).
