---
id: D-0037
kind: adr
title: Adopt self-auditing trust breadcrumbs ledger
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w51-s1a-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: trust verification moves to an external attestation or SLSA provenance service
---

# Adopt self-auditing trust breadcrumbs ledger

## Context and Problem Statement

Without a machine-readable, TTL-bounded record of which subsystems were verified live and when, coding agents risk trusting stale subsystems or repeating redundant verification across waves.

## Decision Drivers

- Pure-stdlib validation and evaluation shared by CLI and `loop-engine`.
- Automatic staleness flipping when TTL expires or proof exit codes are non-zero.
- Read-only HTTP API (`GET /api/v1/trust/ledger`) and opt-in `hub-mcp` tool (`trust_ledger`) preserving the HTTP-only boundary.
- Public-safe JSON ledger committed in Git with zero secrets or private hostnames.

## Considered Options

1. **Adopt a Git-backed JSON trust ledger (`docs/TRUSTED_LEDGER.json`) with a pure-stdlib evaluator, CLI auditor, `GET /api/v1/trust/ledger`, and opt-in `hub-mcp` `trust_ledger` tool.**
2. Track trust status only in ad-hoc markdown notes or coordinator state.
3. Require an external policy/attestation database for subsystem verification records.

## Decision Outcome

Adopt Option 1:

- `docs/TRUSTED_LEDGER.json` records each subsystem's verification state, TTL, proof command, exit code, and provenance.
- `services/loop-engine/src/loop_engine/trust_ledger.py` evaluates staleness deterministically.
- `scripts/audit_trust_ledger.py` checks or refreshes entries.
- `GET /api/v1/trust/ledger` serves the evaluated ledger payload (allowed read-only for `hub-mcp`).
- `services/mcp/src/hub_mcp/trust_ledger.py` exposes the opt-in `trust_ledger` tool gated by `HUB_MCP_TRUST_LEDGER_ENABLED=1`.

### Consequences

- **Positive:** Agents get a single deterministic source of truth for subsystem trust with automatic TTL expiry.
- **Negative:** Subsystems must periodically re-run proof commands to stay `TRUSTED`.

### Confirmation

Verified by `python3 scripts/audit_trust_ledger.py --check-only`, `pytest` on `test_trust_ledger.py` and `test_trust_ledger_tool.py`, `python3 scripts/codex_lint.py`, and `python3 scripts/check_docs.py`.

### Exit path

Remove `docs/TRUSTED_LEDGER.json`, `scripts/audit_trust_ledger.py`, `trust_ledger.py`, and the `/api/v1/trust/ledger` route, or point consumers to an external attestation store returning the same JSON schema.

## Pros and Cons of the Options

### Option 1: Git-backed JSON ledger + stdlib evaluator

- **Good:** Zero new dependencies, auditable diffs in Git, instant offline checks.
- **Bad:** Requires periodic commits when proof timestamps are refreshed.

### Option 2: Ad-hoc markdown notes

- **Good:** Zero code.
- **Bad:** Not machine-checkable and drifts silently without TTL enforcement.

### Option 3: External attestation database

- **Good:** Scales to high-frequency continuous attestation.
- **Bad:** Adds operational overhead and new dependencies not justified yet.

## D-0005 6+2 Pillars

- **Reliability:** Expired or failed proofs automatically flip to `STALE`.
- **Security:** Read-only API and MCP tool; zero secrets in ledger entries.
- **Operational Excellence:** Single CLI auditor (`--check-only`, `--run-proofs`, `--write`).
- **Cost Optimization:** `$0` extra spend; pure Python stdlib.
- **Performance Efficiency:** Fast local JSON validation and in-memory evaluation.
- **Sustainability:** Simple schema with clear exit path.
- **Replaceability:** Any service returning the same JSON shape can back `GET /api/v1/trust/ledger`.
- **Understandability:** Concise flat JSON entries with explicit `proof_cmd` and `provenance`.

## More Information

- Specification: `docs/specs/0114-self-auditing-trust-breadcrumbs-ledger.md` (`SPEC-0114`).
- Related decisions: `D-0029`, `D-0035`, `D-0036`.