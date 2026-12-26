---
id: SPEC-0101
kind: spec
title: Passive real-PR ROTI telemetry
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0101: Passive real-PR ROTI telemetry

## Context

Synthetic benchmarks drift quickly from real engineering work. Operators need passive Return on Token Investment (ROTI) telemetry recorded on real merged PRs so the Agent Profile `Experience` tab shows empirically which `(harness, model, effort, memory, skills)` combinations perform best.

## Approach

- **SQLite WAL store** (`services/loop-engine/src/loop_engine/pr_roti.py`):
  - Pure stdlib `sqlite3` with `BEGIN IMMEDIATE` atomic upserts keyed by `pr_id` (or `repo#pr_number`).
  - Durable path configured via `LOOP_ENGINE_PR_ROTI_DB` (matching `box_score` / `step_timing` conventions).
  - Re-posting an existing `pr_id` merges non-null fields (`COALESCE`), preserving previously measured values.
  - Parameterized SQL queries only; `skills` rejects NUL bytes, caps each entry at 128 chars, and caps count at 32.
  - Strict honesty invariant: missing telemetry fields (`wall_seconds`, `input_tokens`, `output_tokens`, `pass_at_1`, `human_intervention_min`, `accepted_human_min_saved`, `roti_score`) remain `null` and are never coerced to `0`.
  - Formula: `roti_score = accepted_human_min_saved / max(1, (input_tokens + output_tokens) / 1000)`, returning `null` if any input term is missing.
- **HTTP endpoints** (`services/loop-engine/src/loop_engine/api.py`):
  - `POST /api/v1/telemetry/roti`: validates and upserts a passive PR ROTI record (returns `201`, or `400` on invalid payload, `503` if store is unconfigured).
  - `GET /api/v1/telemetry/roti`: accepts optional `harness`, `model`, `effort` filters and returns `{ records, summary }` aggregated by `(harness, model, effort)`.
- **Web proxy & UI** (`services/web`):
  - `services/web/src/app/api/v1/telemetry/roti/route.ts` uses the shared `lib/loop-control.ts` client (`LOOP_ENGINE_API_URL` + `LOOP_ENGINE_API_TOKEN_FILE`).
  - `GET` returns `{ records: [], summary: [] }` only when `LOOP_ENGINE_API_URL` is unset or unreachable; upstream non-OK HTTP responses are propagated so `AgentExperienceTab.tsx` surfaces errors honestly.
  - `POST` enforces `sameOrigin`, valid `hub_session` (`401`), and `isAdmin` (`403`) before forwarding to loop-engine.
  - `AgentExperienceTab.tsx` renders a lightweight passive real-PR ROTI summary table with `"—"` for `null` values and zero new npm dependencies.

## D-0005 6+2 Pillars

- **Reliability:** Atomic SQLite WAL writes (`BEGIN IMMEDIATE`) and null-safe arithmetic.
- **Security:** Parameterized queries, strict input validation/bounds, auth actor tagging via `_verified_actor()`.
- **Operational Excellence:** Passive per-PR collection; zero extra background services.
- **Cost Optimization:** Zero new dependencies and zero paid LLM calls.
- **Performance Efficiency:** Indexed `(harness, model, effort)` and `recorded_at` columns.
- **Sustainability:** Minimal stdlib-only footprint.
- **Replaceability:** Plain SQLite + REST JSON contract.
- **Understandability:** Explicit `null` / `"—"` instead of misleading zeroes.

## Acceptance criteria

- `pytest` in `services/loop-engine` passes, including new `tests/test_pr_roti.py` unit and HTTP API tests.
- `npx tsc --noEmit && npm test && npm run build` in `services/web` passes.
- `python3 scripts/check_docs.py` passes with zero errors.
- No private hostnames, private IPs, or local user paths appear in code or docs.
