---
id: SPEC-0114
kind: spec
title: Self-auditing trust breadcrumbs ledger
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w51-s1a-builder
related: [D-0037, SPEC-0112, SPEC-0113]
---

# Self-auditing trust breadcrumbs ledger

## Context

Agents and operators previously had to infer whether a Central Hub subsystem was still verified by reading scattered PRs or worklogs. Stale assumptions caused unnecessary re-debugging or misplaced trust in unverified paths.

## Approach

### 1. Canonical Ledger (`docs/TRUSTED_LEDGER.json`)

- Store each tracked subsystem with `id`, `status` (`TRUSTED`, `STALE`, `UNVERIFIED`), `audited_at_utc`, `ttl_hours`, `proof_cmd`, `last_exit_code`, and `provenance`.
- Validate strictly with pure Python standard library (`services/loop-engine/src/loop_engine/trust_ledger.py`).
- Any `TRUSTED` entry whose `age_hours > ttl_hours` or `last_exit_code != 0` evaluates to `STALE`.

### 2. CLI Auditor (`scripts/audit_trust_ledger.py`)

- `--check-only` validates schema and evaluates TTL staleness without executing proofs.
- `--run-proofs` re-executes subsystem proof commands and records exit codes and timestamps.
- `--write` persists updated statuses back to the ledger JSON file.

### 3. Read-Only API & MCP Surface

- `loop-engine` exposes `GET /api/v1/trust/ledger` returning the evaluated ledger payload (`evaluated_at_utc`, `subsystems`, `counts`, `stale_ids`, `unverified_ids`, `trusted_ids`, `has_stale`).
- `_mcp_route_allowed("GET", ["api", "v1", "trust", "ledger"])` permits read-only MCP access (`requires_actor=False`).
- `hub-mcp` exposes an opt-in read-only `trust_ledger` tool gated behind `HUB_MCP_TRUST_LEDGER_ENABLED=1` that calls `GET /api/v1/trust/ledger` over HTTP via `loop_control._control`.

## Acceptance criteria

- `python3 scripts/audit_trust_ledger.py --check-only` exits `0` on the repository ledger.
- `pytest` passes for `services/loop-engine/tests/test_trust_ledger.py` (including API route and `_mcp_route_allowed` tests).
- `pytest` passes for `services/mcp/tests/test_trust_ledger_tool.py`.
- `python3 scripts/codex_lint.py` and `python3 scripts/check_docs.py` pass with zero drift.
