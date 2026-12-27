---
id: SPEC-0122
kind: spec
title: Security and prod hardening for graphs RBAC, emergency-stop honesty, egress, and PG parity
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w59-s1c-builder
related: [D-0045, SPEC-0121, D-0044, SPEC-0120, D-0043]
---

# Security and prod hardening for graphs RBAC, emergency-stop honesty, egress, and PG parity

## Context

Wave 59 closes remaining security and honesty gaps discovered during hardening reviews: `POST /api/v1/graphs` lacked OIDC admin/operator RBAC enforcement via `agent-governance-guard.ts`, and `GET /api/v1/agents/[agentId]/emergency-stop` returned HTTP `200` with a false `state: 'running'` when `loop-engine` was unreachable.

## Approach

### 1. Admin/Operator RBAC on `POST /api/v1/graphs`

- Guard `POST /api/v1/graphs` (`services/web/src/app/api/v1/graphs/route.ts`) with `guardGovernanceMutation(req)` from `src/lib/agent-governance-guard.ts`.
- Under effective `oidc` auth mode, non-admin viewer sessions are rejected with HTTP `403` (`forbidden_admin_required`) and cross-origin requests are refused.
- Admin sessions continue to validate and forward graph definitions to `loop-engine`.

### 2. Honest `503` Unreachable Response on `emergency-stop`

- When `loop-engine` is unreachable or times out on `GET /api/v1/agents/[agentId]/emergency-stop`, return HTTP `503` with `{ agent_id, state: 'unknown', halted_boxes: 0, unreachable: true }` instead of faking `state: 'running'`.
- In `AgentAccessTab.tsx`, handle HTTP `503`, `unreachable === true`, and `state === 'unknown'` (as well as network rejections) by rendering an explicit `Unknown — loop-engine unreachable` badge.

### 3. Parallel Wave 59 Hardening

- Companion slices harden egress proxying, PostgreSQL parity, and X Radar persistence under the same wave contract.

## Acceptance criteria

- `POST /api/v1/graphs` returns `403` for OIDC viewers and forwards for OIDC admins.
- `GET /api/v1/agents/[agentId]/emergency-stop` returns `503` with `state: 'unknown'` and `unreachable: true` when `loop-engine` is unreachable.
- `AgentAccessTab.tsx` renders `Unknown — loop-engine unreachable` when emergency-stop status is `503`, `unreachable`, or `unknown`.
- `npx vitest run`, `npx tsc --noEmit`, `python3 scripts/check_docs.py`, and `python3 scripts/codex_lint.py` pass with zero errors.
