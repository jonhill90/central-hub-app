---
id: SPEC-0089
kind: spec
title: Live capability manifest, tool mastery runner, passive box scores, and step-timing bottleneck engine
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0089: Live capability manifest, tool mastery runner, passive box scores, and step-timing bottleneck engine

## Context

To improve reliability and cycle time using measured data rather than guesswork, Central Hub needs live introspection of available tools, passive scoring of real pull-request outcomes, and step-level timing telemetry. PR #166 (`4ecaa1e`) added the live capability manifest and automated tool mastery runner, PR #167 (`879ae38`) added passive real-PR agent box scores with `config_hash` auto-stale invalidation, PR #168 (`0f65be3`) added end-to-end step timing and bottleneck detection, and PR #169 (`20abed8`) parallelized `loop-engine` pytest with pure-git path filtering in CI.

## Approach

- **Live capability manifest & tool mastery runner** (`services/loop-engine/src/loop_engine/tool_mastery.py`, `services/loop-engine/src/loop_engine/api.py`, `services/loop-engine/src/loop_engine/cli.py`, `services/mcp/src/hub_mcp/capability_manifest.py`, `services/mcp/src/hub_mcp/server.py`): publishes a live manifest of registered capabilities and runs automated mastery checks against tools.
- **Passive real-PR agent box scores** (`services/loop-engine/src/loop_engine/box_score.py`, `services/mcp/src/hub_mcp/box_score.py`): records real PR outcomes passively, marks scores stale automatically whenever `config_hash` changes, and requires sufficient sample size (`n >= 50`) before treating scores as stable.
- **Step-timing & bottleneck detection** (`services/loop-engine/src/loop_engine/step_timing.py`, `services/mcp/src/hub_mcp/step_timing.py`): tracks per-step durations across end-to-end runs and flags bottleneck steps via CLI, API, and `hub-mcp`.
- **CI parallelization & path filtering** (`.github/workflows/ci.yml`, `services/loop-engine/pyproject.toml`, `services/mcp/pyproject.toml`): PR #169 (`20abed8`) parallelized `loop-engine` pytest execution and added pure-git path filtering to reduce CI wall-clock time without external CI SaaS add-ons.

## Acceptance criteria

- Capability manifest generation and tool mastery runner checks pass tests (`services/loop-engine/tests/test_tool_mastery_and_manifest.py`, `services/mcp/tests/test_capability_manifest.py`).
- Passive box scores compute correctly and auto-stale on `config_hash` drift (`services/loop-engine/tests/test_box_score.py`, `services/mcp/tests/test_box_score.py`).
- Step-timing recording and bottleneck detection pass tests (`services/loop-engine/tests/test_step_timing.py`, `services/mcp/tests/test_step_timing.py`).

## Not in scope

- Synthetic `100%`-ceiling benchmarks as a substitute for passive real-PR box scores.
- Replacing human architectural decisions with automated box-score rankings.
