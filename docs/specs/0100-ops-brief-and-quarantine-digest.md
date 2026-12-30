---
id: SPEC-0100
kind: spec
title: Ops brief, SQLite FTS5 store, and quarantine digest
status: accepted
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0100: Ops brief, SQLite FTS5 store, and quarantine digest

## Context

Operators need a zero-flattery, stdlib-only ops assistant surface inside `services/loop-engine` that reports health and pending work under a strict `[Result | Proof | Decision Needed]` contract, surfaces quarantined `unverified_candidates` without auto-promoting raw frustration into rules, and blocks sensitive dispatch categories behind explicit owner approval.

## Approach

- **Portable SQLite FTS5 + edge store** (`services/loop-engine/src/loop_engine/ops_brief.py`):
  - Uses Python stdlib `sqlite3` with FTS5 (`ops_brief_memory_fts`), `ops_brief_nodes`, `ops_brief_edges`, and `ops_brief_candidates`.
  - DB path configured via `OPS_BRIEF_DB_PATH` (default: `$XDG_STATE_HOME/central-hub/ops_brief.db` or `~/.local/state/central-hub/ops_brief.db`, directory `0o700`, file `0o600`).
  - Optional Mem0/Qdrant enrichment hook via `OPS_BRIEF_MEM0_ENDPOINT` / `OPS_BRIEF_QDRANT_URL` degrades cleanly when unset.
- **4 MVP HTTP endpoints** in `services/loop-engine/src/loop_engine/api.py`:
  - `GET /api/v1/ops/brief`: returns blunt ops triage (`health`, `open_prs`, `ci_latency`, `pending_asks`, `quarantine_count`) under `[Result | Proof | Decision Needed]`.
  - `GET /api/v1/ops/candidates` and `POST /api/v1/ops/candidates`: ingests `unverified_candidates` into `pending_owner_confirm` (never auto-promotes) and returns `< 5` (max 4) per digest.
  - `POST /api/v1/ops/candidates/{candidate_id}/decide`: `approve` or `drop` with optional `note`, returning 400 on invalid decision and 404 on unknown ID.
  - `POST /api/v1/ops/dispatch`: runs reversible triage (`health`, `open_prs`, `ci_latency`, `pending_asks`) immediately; blocks `money`, `outbound`, `destructive`, and `access` with `status: "approval_required"`.

## D-0005 6+2 Pillars

- **Reliability:** SQLite WAL mode with deterministic schema init and explicit error mapping (400/404).
- **Security:** Never auto-promotes quarantined candidates; sensitive dispatch actions always fail closed to `approval_required`.
- **Operational Excellence:** Every response follows the machine-checkable `[Result | Proof | Decision Needed]` contract.
- **Cost Optimization:** Zero external dependencies and zero paid LLM calls required for MVP triage.
- **Performance Efficiency:** FTS5 BM25 search and capped digest (`<= 4` rows).
- **Sustainability:** Stdlib-only implementation with minimal maintenance footprint.
- **Replaceability:** Clean module boundary with optional Mem0/Qdrant hook (see `D-0024`).
- **Understandability:** Single cohesive module (`ops_brief.py`) and focused pytest suite (`test_ops_brief.py`).

## Acceptance criteria

- `uv run pytest tests/test_ops_brief.py -q` passes.
- `python3 scripts/check_docs.py` passes with zero errors.
- No private hostnames, private IPs, or local user paths appear in code or docs.
