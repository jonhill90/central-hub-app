---
id: D-0043
kind: adr
title: PG parity, honest UI surfaces, and dead-code subtraction
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w57-s1c-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: Postgres schema changes require new event cursor fields or pack admission expands to additional executable artifact types
---

# PG parity, honest UI surfaces, and dead-code subtraction

## Context and Problem Statement

`c1` Postgres lacked full parity with SQLite for incremental harness events and ontology projections, several backend safety/observability checks were incomplete (`.jsonl` transcript routing, `hub-mcp` live session notifications, `.py`/`.wasm` SHA-256 pack checks, `RB-0317` adapter flag guard, and 500 traceback logging), and `services/web/src/` carried `2,044` LOC of unreferenced components.

## Decision Drivers

- Maintain behavioral parity between local SQLite development and `c1` Postgres production.
- Close concrete safety and integrity gaps in pack admission, adapter invocation, and error observability.
- Keep UI surfaces honest by binding them to live data and exact persisted filenames.
- Subtract verified dead code to reduce maintenance surface and bundle/test noise.

## Considered Options

1. **Unified Wave 57 parity, hardening, and subtraction:** add the missing Postgres methods, harden backend handlers, wire honest live UI surfaces, and delete all 13 verified zero-import frontend files.
2. Defer Postgres parity and dead-code cleanup until a future major refactor.
3. Keep unused legacy components archived in `services/web/src/` behind dead exports.

## Decision Outcome

Adopt Option 1:

- Implement `PgHarnessEventsStore.list_events(after_id=...)` and `PgPreferencesStore.get_ontology_projection()`.
- Route `.jsonl` transcripts in `hub-brain-index.py`, register live `hub-mcp` sessions with `notify_tools_list_changed`, verify `.py`/`.wasm` SHA-256 hashes in `pack_admission.py`, guard `--sandbox` + `--dangerously-skip-permissions` in `agy_adapter.py` (`RB-0317`), and log 500 errors via `logging.exception` in `api.py`.
- Wire `VisualGraphAuthor` exact saved filenames and honest live data for `AgentExperienceTab`, `HubBlockRenderer`, and `TechTreeWidget`.
- Delete the 13 verified zero-non-test-import frontend files (`2,044` LOC).

### Consequences

- **Positive:** Smaller frontend codebase (`-2,044` LOC), full SQLite/Postgres parity for events and ontology projections, stronger pack integrity and adapter safety, and clearer production error diagnostics.
- **Negative:** Removing dead components deletes historical prototype code from `HEAD` (recoverable from git history if ever needed).

### Confirmation

Verified by `python3 scripts/check_docs.py`, `python3 scripts/codex_lint.py`, and frontend typecheck/test/build checks.

### Exit path

Restore any removed component from git history if a future feature requires it; revert individual backend hardening commits independently via `git revert`.

## Pros and Cons of the Options

### Option 1: Unified Wave 57 parity, hardening, and subtraction

- **Good:** Closes live parity and safety gaps immediately while removing `2,044` LOC of dead code.
- **Bad:** Touches multiple subsystems in a coordinated wave.

### Option 2: Defer cleanup and parity

- **Good:** Zero short-term churn.
- **Bad:** Leaves `c1` Postgres drifting from SQLite and retains unverified `.py`/`.wasm` pack artifacts.

### Option 3: Keep unused components in tree

- **Good:** Avoids file deletions.
- **Bad:** Bloats search results and maintenance overhead without providing live value.

## More Information

- Specification: `docs/specs/0120-pg-parity-honest-ui-and-dead-code-subtraction.md` (`SPEC-0120`).
- Related decisions: `D-0038`, `D-0041`, `D-0042`.
