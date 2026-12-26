---
id: SPEC-0100
kind: spec
title: Jarvis-core blunt ops brief, SQLite FTS5 store, and quarantine digest
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0100: Jarvis-core blunt ops brief, SQLite FTS5 store, and quarantine digest

## Context

Operators need a zero-flattery, stdlib-only ops assistant surface inside `services/loop-engine` that reports health and pending work under a strict `[Result | Proof | Decision Needed]` contract, surfaces quarantined `unverified_candidates` without auto-promoting raw frustration into rules, and blocks sensitive dispatch categories behind explicit owner approval.

## Approach

- **Portable SQLite FTS5 + edge store** (`services/loop-engine/src/loop_engine/jarvis.py`):
  - Uses Python stdlib `sqlite3` with FTS5 (`jarvis_memory_fts`), `jarvis_nodes`, `jarvis_edges`, and `jarvis_candidates`.
  - DB path configured via `JARVIS_DB_PATH` (default: `$XDG_STATE_HOME/central-hub/jarvis.db` or `~/.local/state/central-hub/jarvis.db`, directory `0o700`, file `0o600`).
  - Optional Mem0/Qdrant enrichment hook via `JARVIS_MEM0_ENDPOINT` / `JARVIS_QDRANT_URL` degrades cleanly when unset.
- **4 MVP HTTP endpoints** in `services/loop-engine/src/loop_engine/api.py`:
  - `GET /api/v1/jarvis/brief`: returns blunt ops triage (`health`, `open_prs`, `ci_latency`, `pending_asks`, `quarantine_count`) under `[Result | Proof | Decision Needed]`.
  - `GET /api/v1/jarvis/candidates` and `POST /api/v1/jarvis/candidates`: ingests `unverified_candidates` into `pending_owner_confirm` (never auto-promotes) and returns `< 5` (max 4) per digest.
  - `POST /api/v1/jarvis/candidates/{candidate_id}/decide`: `approve` or `drop` with optional `note`, returning 400 on invalid decision and 404 on unknown ID.
  - `POST /api/v1/jarvis/dispatch`: runs reversible triage (`health`, `open_prs`, `ci_latency`, `pending_asks`) immediately; blocks `money`, `outbound`, `destructive`, and `access` with `status: "approval_required"`.

## D-0005 6+2 Pillars

- **Reliability:** SQLite WAL mode with deterministic schema init and explicit error mapping (400/404).
- **Security:** Never auto-promotes quarantined candidates; sensitive dispatch actions always fail closed to `approval_required`.
- **Operational Excellence:** Every response follows the machine-checkable `[Result | Proof | Decision Needed]` contract.
- **Cost Optimization:** Zero external dependencies and zero paid LLM calls required for MVP triage.
- **Performance Efficiency:** FTS5 BM25 search and capped digest (`<= 4` rows).
- **Sustainability:** Stdlib-only implementation with minimal maintenance footprint.
- **Replaceability:** Clean module boundary with optional Mem0/Qdrant hook (see `D-0024`).
- **Understandability:** Single cohesive module (`jarvis.py`) and focused pytest suite (`test_jarvis_core.py`).

## Acceptance criteria

- `uv run pytest tests/test_jarvis_core.py -q` passes.
- `python3 scripts/check_docs.py` passes with zero errors.
- No private hostnames, private IPs, or local user paths appear in code or docs.
