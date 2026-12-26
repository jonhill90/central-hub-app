---
id: D-0024
kind: adr
title: Adopt SQLite FTS5 ops-brief with quarantine gate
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
revisit-when: ops memory grows beyond single-node SQLite FTS5 or requires multi-writer HA
---

# Adopt SQLite FTS5 ops-brief with quarantine gate

## Context and Problem Statement

`services/loop-engine` needs a lightweight, FOSS-only memory and ops-brief layer (`ops-brief`) that supports full-text search, simple graph edges, a `< 5` owner quarantine digest for unverified candidates, and a fail-closed dispatch gate for sensitive actions.

## Decision Drivers

- **FOSS and Replaceability:** avoid lock-in to non-FOSS graph stores; keep an optional enrichment hook for Mem0/Qdrant.
- **Security:** prevent unverified candidates from auto-promoting into rules and block `money`, `outbound`, `destructive`, and `access` actions behind owner approval.
- **Operational Simplicity:** stdlib `sqlite3` with FTS5 requires zero extra containers or runtime dependencies.

## Considered Options

1. Use Python stdlib `sqlite3` with FTS5 + edge tables in `ops_brief.py`, with optional Mem0/Qdrant enrichment hook via environment variables.
2. Require an external Qdrant/Mem0 or proprietary graph database from day one.
3. Keep ops brief and quarantine state purely in memory without persistence.

## Decision Outcome

Chosen option: **1**. Implement `services/loop-engine/src/loop_engine/ops_brief.py` and wire the four `/api/v1/ops/*` endpoints into `api.py` ([spec 0100](../specs/0100-ops-brief-and-quarantine-digest.md)).

### Consequences

- Good: portable, zero-dependency, works cleanly in local dev and CI.
- Good: strict `[Result | Proof | Decision Needed]` contract and fail-closed quarantine/dispatch gates.
- Bad: single-file SQLite limits concurrent multi-node writers until a future enrichment backend is enabled.

### Confirmation

Verified by `services/loop-engine/tests/test_ops_brief.py` covering FTS5 search, edge traversal, digest cap, never-auto-promote invariant, and owner-approval blocking.

### Exit path

Swap `OpsBriefStore` behind the same endpoint contract with an external Mem0/Qdrant or PostgreSQL-backed store when multi-node scale is required.

## Pros and Cons of the Options

- **Option 1 (SQLite FTS5 + optional hook):** zero extra infra, portable, clean exit path.
- **Option 2 (mandatory external DB):** higher ops burden and violates MVP simplicity.
- **Option 3 (in-memory only):** loses quarantine candidates on restart.

## More Information

- Related spec: [SPEC-0100](../specs/0100-ops-brief-and-quarantine-digest.md).
