---
id: SPEC-0121
kind: spec
title: A11 governance, brokered egress secret proxy, passive ROTI collector, and OpenAPI pack forge
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w58-s1c-builder
related: [D-0044, SPEC-0120, D-0043, SPEC-0101, RB-0315]
---

# A11 governance, brokered egress secret proxy, passive ROTI collector, and OpenAPI pack forge

## Context

Wave 58 hardens agent execution boundaries and eliminates synthetic telemetry gaps across four areas: A11 governance with parent-to-child `chbx1` scope attenuation, a brokered egress secret proxy closing direct outbound `:443` from agent boxes, a passive real-PR ROTI and run-receipt collector wired into CI, and an OpenAPI 3.x to OPA Pack Forge in `scripts/pack_scaffold.py`.

## Approach

### 1. A11 Governance & Parent-to-Child `chbx1` Scope Attenuation

- Enforce fail-closed parent-to-child scope attenuation on `chbx1` capability tokens so delegated child runs can never widen parent permissions, TTL, or allowed tool/egress sets.

### 2. Brokered Egress Secret Proxy

- Route outbound HTTPS from isolated agent boxes through the brokered egress proxy (`box_egress_proxy.py`), injecting scoped upstream credentials server-side and closing raw direct `:443` egress from box containers.

### 3. Passive Real-PR ROTI & Trajectory Collector

- Add pure-stdlib `scripts/record_pr_roti.py` to collect real `git diff --numstat` counts, CI duration seconds, optional test counts, and optional trajectory summaries.
- POST collected records to `POST {HUB_API_URL}/api/v1/telemetry/roti` and `POST {HUB_API_URL}/api/v1/receipts/run` with optional `HUB_API_TOKEN` bearer auth.
- Operate as an offline-safe no-op (printing JSON summary and exiting `0`) whenever `HUB_API_URL` is unset or empty.
- Wire a non-blocking step in `.github/workflows/ci.yml` invoking `python3 scripts/record_pr_roti.py`.

### 4. OpenAPI 3.x -> OPA Pack Forge

- Extend `scripts/pack_scaffold.py` with `--from-openapi <path>` (plus `--id`, `--license`, `--out-dir`).
- Extract only safe read-only (`GET`/`HEAD`) operations from OpenAPI 3.x `paths` into deterministic `pack.json` actions, skipping mutating `POST`/`PUT`/`DELETE`/`PATCH` operations by default and never embedding secrets.
- Emit `SKILL.md` (`<= 80` lines) and per-pack `admission.rego` allowing only the forged read-only actions and denying unlisted or unsafe operations.
- Generated packs pass `scripts/check_pack_admission.py`.

## Acceptance criteria

- `scripts/record_pr_roti.py` exits `0` offline with valid JSON when `HUB_API_URL` is unset, and posts valid payloads to `/api/v1/telemetry/roti` and `/api/v1/receipts/run` against an in-process `loop-engine` server.
- `scripts/pack_scaffold.py --from-openapi` generates `pack.json`, `SKILL.md` (`<= 80` lines), and `admission.rego`, and passes `evaluate_pack_admission` / `check_pack_admission.py`.
- `python3 scripts/check_docs.py` and `python3 scripts/codex_lint.py` pass with zero errors.