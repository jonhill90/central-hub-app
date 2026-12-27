---
id: D-0044
kind: adr
title: A11 governance, brokered egress proxy, passive ROTI collector, and OpenAPI pack forge
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w58-s1c-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: brokered egress needs additional upstream protocols beyond HTTP/HTTPS or pack forge adds explicit write-action allowlisting
---

# A11 governance, brokered egress proxy, passive ROTI collector, and OpenAPI pack forge

## Context and Problem Statement

Agent boxes needed tighter credential and delegation boundaries (parent-to-child `chbx1` scope attenuation and brokered egress instead of direct `:443`), CI needed a zero-dependency passive PR ROTI collector without synthetic benchmarks, and pack authoring needed a deterministic OpenAPI 3.x to OPA Rego forge.

## Decision Drivers

- Prevent delegated child boxes from escalating parent `chbx1` capabilities or exfiltrating upstream API secrets.
- Collect real PR telemetry passively without adding CI flakiness or external dependencies.
- Keep forged Integration Packs strict-FOSS, read-only by default, and admission-gated by OPA Rego policies.

## Considered Options

1. **Unified Wave 58 governance, egress proxy, passive ROTI collector, and OpenAPI pack forge:** enforce `chbx1` attenuation, broker outbound egress, add stdlib `record_pr_roti.py`, and extend `pack_scaffold.py --from-openapi`.
2. Defer egress proxying and OpenAPI pack forging to manual configuration per pack.
3. Rely on synthetic benchmark scripts for ROTI tracking instead of passive CI collection.

## Decision Outcome

Adopt Option 1:

- Enforce parent-to-child `chbx1` scope attenuation under A11 governance and broker outbound HTTPS through `box_egress_proxy.py` with direct `:443` closed.
- Add offline-safe stdlib `scripts/record_pr_roti.py` wired into `.github/workflows/ci.yml` to post real PR stats to `/api/v1/telemetry/roti` and `/api/v1/receipts/run`.
- Extend `scripts/pack_scaffold.py` with `--from-openapi` to emit read-only `pack.json`, `SKILL.md` (`<= 80` lines), and per-pack `admission.rego`.

### Consequences

- **Positive:** Stronger fail-closed delegation and egress isolation, zero-dep passive PR telemetry in CI, and deterministic admission-passing pack scaffolding from OpenAPI specs.
- **Negative:** Adds one non-blocking CI step and requires packs needing mutating actions to be explicitly reviewed outside the default forge output.

### Confirmation

Verified by `pytest services/loop-engine/tests/test_w58_roti_and_openapi_forge.py`, `python3 scripts/check_pack_admission.py`, `python3 scripts/check_docs.py`, and `python3 scripts/codex_lint.py`.

### Exit path

Revert individual commits independently via `git revert`; unset `HUB_API_URL` to keep `record_pr_roti.py` in offline no-op mode.

## Pros and Cons of the Options

### Option 1: Unified Wave 58 governance, egress proxy, passive ROTI collector, and OpenAPI pack forge

- **Good:** Closes live security and telemetry gaps in one cohesive, reversible wave.
- **Bad:** Spans runtime proxy, CI collector, and pack scaffolding.

### Option 2: Manual per-pack configuration

- **Good:** Smaller initial diff.
- **Bad:** Leaves direct `:443` egress open and risks inconsistent OPA policies.

### Option 3: Synthetic ROTI benchmarks

- **Good:** Produces numbers even without PR activity.
- **Bad:** Violates honest-telemetry rules and adds CI noise.

## More Information

- Specification: `docs/specs/0121-a11-governance-brokered-egress-and-pack-forge.md` (`SPEC-0121`).
- Related decisions: `D-0043`.