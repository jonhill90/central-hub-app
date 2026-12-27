---
id: D-0045
kind: adr
title: Security and prod hardening for graphs RBAC, emergency-stop honesty, egress, and PG parity
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w59-s1c-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: graph authoring moves to per-graph fine-grained ACLs or emergency-stop state is cached in a replicated read store
---

# Security and prod hardening for graphs RBAC, emergency-stop honesty, egress, and PG parity

## Context and Problem Statement

Two web API boundaries needed tightening before production promotion: `POST /api/v1/graphs` allowed authenticated non-admin viewers to overwrite executable graph definitions under OIDC mode, and `GET /api/v1/agents/[agentId]/emergency-stop` masked `loop-engine` outages by returning HTTP `200` with `state: 'running'`.

## Decision Drivers

- Reuse the existing `guardGovernanceMutation` helper so all mutating governance and graph-authoring routes enforce identical same-origin and OIDC admin checks.
- Never report a synthetic `running` status when the authoritative `loop-engine` control plane cannot be reached.
- Keep all changes minimal, reversible, and covered by deterministic Vitest regression tests.

## Considered Options

1. **Reuse `guardGovernanceMutation` on `POST /api/v1/graphs` and return `503` `unknown` on unreachable `emergency-stop`.**
2. Add a separate inline RBAC check in `graphs/route.ts` and keep `200` with an extra warning field on `emergency-stop`.
3. Defer RBAC and outage honesty until a full authorization service is introduced.

## Decision Outcome

Adopt Option 1:

- Call `guardGovernanceMutation(req)` at the top of `POST /api/v1/graphs` to enforce same-origin and OIDC admin role checks.
- Return HTTP `503` with `{ agent_id, state: 'unknown', halted_boxes: 0, unreachable: true }` when `GET /api/v1/agents/[agentId]/emergency-stop` cannot reach `loop-engine`.
- Render an explicit `Unknown — loop-engine unreachable` status badge in `AgentAccessTab.tsx` for `503`, `unreachable: true`, or `state: 'unknown'` responses.

### Consequences

- **Positive:** Viewers cannot overwrite executable graphs under OIDC; operators immediately see when emergency-stop state is unknown instead of falsely believing an agent is running.
- **Negative:** Monitoring checks that previously treated HTTP `200` on unreachable `emergency-stop` as healthy will now correctly observe HTTP `503`.

### Confirmation

Verified by `npx vitest run tests/w59-security-and-prod-hardening.test.ts tests/w58-a11-governance.test.ts`, `npx tsc --noEmit`, `python3 scripts/check_docs.py`, and `python3 scripts/codex_lint.py`.

### Exit path

Revert the route or component commits independently via `git revert`.

## Pros and Cons of the Options

### Option 1: Reuse `guardGovernanceMutation` and return `503` `unknown`

- **Good:** Single auth guard seam and truthful HTTP semantics for outages.
- **Bad:** Callers must handle `503` explicitly on unreachable `emergency-stop`.

### Option 2: Inline check and keep `200`

- **Good:** Preserves `200` status code.
- **Bad:** Duplicates auth logic and continues to hide outages from HTTP callers.

### Option 3: Defer

- **Good:** No immediate change.
- **Bad:** Leaves an unauthorized graph-write path and false `running` status open.

## More Information

- Specification: `docs/specs/0122-security-prod-hardening-egress-and-pg-x-radar.md` (`SPEC-0122`).
- Related decisions: `D-0044`, `D-0043`.
