---
id: D-0017
kind: adr
title: Track live capability manifest, passive box scores, and step timing
status: accepted
date: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
accepted-evidence:
  approved-by: owner
  approved-at: 2026-12-26T09:13:49Z
  approved-commit: 42888eed14904b978327c1f41e6b13398e69d16e
  approval-ref: "owner overnight approval directive (2026-12-26)"
  approval-names: "D-0017 approved by owner overnight directive and authored in commit 42888eed14904b978327c1f41e6b13398e69d16e"
  check: "merged on main in commit 42888ee with CI passing; accepted on 2026-12-26"
  merged: "merged on main as 42888ee"
revisit-when: telemetry moves to an external OpenTelemetry collector or box-score thresholds change
---

# Track live capability manifest, passive box scores, and step timing

## Context and Problem Statement

Synthetic benchmarks saturate quickly and hide real operational bottlenecks. To ground tool health, agent selection, and CI/wave optimization in measured data, PR #166 (`4ecaa1e`) added the live capability manifest and automated tool mastery runner, PR #167 (`879ae38`) added passive real-PR agent box scores with `config_hash` auto-stale invalidation, PR #168 (`0f65be3`) added end-to-end step timing and bottleneck detection, and PR #169 (`20abed8`) parallelized `loop-engine` pytest with pure-git path filtering in CI.

## Decision Drivers

- **Reliability and Honesty:** passive real-PR outcomes with `n >= 50` and `config_hash` auto-stale replace misleading `100%`-ceiling synthetic evals.
- **Performance Efficiency:** step-timing bottleneck detection identifies slow stages directly; CI parallelization reduces pytest wall-clock time.
- **Cost Optimization and Sustainability:** zero paid observability SaaS required; all telemetry runs inside `loop-engine` and `hub-mcp`.
- **Replaceability (strict FOSS):** plain JSON/SQLite outputs can be exported directly to OpenTelemetry or Prometheus later.

## Considered Options

1. Build live capability manifest, tool mastery runner, passive real-PR box scores (`config_hash` auto-stale), and step-timing telemetry inside `loop-engine` and `hub-mcp`.
2. Adopt a commercial SaaS LLM observability platform.
3. Rely only on ad-hoc manual log inspection and synthetic benchmarks.

## Decision Outcome

Chosen option: **1**. `services/loop-engine/src/loop_engine/tool_mastery.py`, `services/loop-engine/src/loop_engine/box_score.py`, and `services/loop-engine/src/loop_engine/step_timing.py` (with thin `hub-mcp` surfaces in `services/mcp/src/hub_mcp/capability_manifest.py`, `services/mcp/src/hub_mcp/box_score.py`, and `services/mcp/src/hub_mcp/step_timing.py`) provide measured, local-first observability ([spec 0089](../specs/0089-capability-manifest-box-scores-and-step-timing.md)).

### Consequences

- Good: stale agent scores automatically invalidate whenever configuration changes (`config_hash` drift).
- Good: bottlenecks are surfaced directly via CLI, API, and `hub-mcp` with zero external SaaS cost.
- Bad: passive box scores require real PR volume (`n >= 50`) before reaching statistical stability.

### Confirmation

- `services/loop-engine/tests/test_tool_mastery_and_manifest.py` and `services/mcp/tests/test_capability_manifest.py` verify the capability manifest and mastery runner.
- `services/loop-engine/tests/test_box_score.py` and `services/mcp/tests/test_box_score.py` verify passive box scores and `config_hash` auto-stale behavior.
- `services/loop-engine/tests/test_step_timing.py` and `services/mcp/tests/test_step_timing.py` verify step timing and bottleneck detection.

### Exit path

Remove the three telemetry modules and their thin `hub-mcp` wrappers, or forward `step_timing.py` spans to an external FOSS OpenTelemetry collector without altering core `loop-engine` workflows.

## Pros and Cons of the Options

### Option 1: Built-in local-first manifest, passive box scores, and step timing

- Good: `$0` spend, strict FOSS, honest real-PR measurement, automatic stale invalidation.
- Bad: limited cross-cluster aggregation compared with a dedicated observability stack.

### Option 2: Commercial SaaS observability

- Good: rich hosted dashboards.
- Bad: violates `$0` spend and strict-FOSS standards.

### Option 3: Synthetic evals and manual log reading

- Good: no telemetry code to maintain.
- Bad: prone to `100%`-ceiling false confidence and slow bottleneck diagnosis.

## More Information

- Related: [spec 0089](../specs/0089-capability-manifest-box-scores-and-step-timing.md), PR #169 (`20abed8`).
