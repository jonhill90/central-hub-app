---
id: D-0036
kind: adr
title: Declarative pack probes and 4 mode screen viewing
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w50-s1b-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: pack probes move to an external OpenTelemetry or WASM runner
---

# Declarative pack probes and 4 mode screen viewing

## Context and Problem Statement

As the pack catalog grew to 35 integration packs, maintaining hand-rolled `_probe_*` functions in `pack_probes.py` caused drift, missing auth headers (`GITHUB_TOKEN`), false standby failures (`openbao` HTTP `429`), and missing 4-mode screen telemetry for `/api/v1/screens/wall`.

## Decision Drivers

- Pure-stdlib, strict `shell=False` probe execution across all 35 packs.
- Zero secret leakage in logs or telemetry payloads.
- Honest reachability reporting for standby services (OpenBao HTTP `429`, `472`, `473`).
- Structured 4-mode screen telemetry (`terminal`, `browser`, `desktop`, `app`).

## Considered Options

1. **Replace hand-rolled `_probe_*` functions with a single declarative runner (`PROBE_SPECS`) supporting 6 probe kinds and 4-mode screen telemetry.**
2. Continue adding per-pack `_probe_<id>` functions in Python.
3. Introduce an external agent daemon dependency for pack probing.

## Decision Outcome

Adopt Option 1:

- `pack_probes.py` executes declarative descriptors (`http_json`, `cli_version`, `tcp`, `fs_count`, `sqlite_fts5`, `composite`) for all 35 packs.
- Screen providers emit `mode`, `session_active`, `embed_url`, and `sessions`.
- `packs.py` accepts all v1 schema optional fields and forwards `core_slot` and `trust_zone`.
- `scripts/check_pack_admission.py` runs both the Python admission mirror and `conftest` (when available).

### Consequences

- **Positive:** Adding a new pack probe requires one declarative entry instead of custom Python code, and screen wall consumers receive uniform telemetry.
- **Negative:** Highly custom multi-step probe logic must be expressed via `composite` steps.

### Confirmation

Verified by `python3 -I scripts/check_pack_admission.py`, `python3 -I scripts/check_docs.py`, and the loop-engine and mcp pytest suites.

### Exit path

Revert `pack_probes.py` to per-pack functions or replace `PROBE_SPECS` execution with an external probe worker posting the same JSON snapshot schema to `/workbench/harness/packs/telemetry`.

## Pros and Cons of the Options

### Option 1: Declarative runner with 6 probe kinds

- **Good:** Small, testable, zero new dependencies, covers all 35 packs uniformly.
- **Bad:** Less arbitrary flexibility than imperative Python per pack.

### Option 2: Hand-rolled `_probe_*` functions

- **Good:** Arbitrary per-pack logic.
- **Bad:** Duplicated code, drift, and inconsistent auth/status handling.

### Option 3: External probe daemon

- **Good:** Language-agnostic plugin model.
- **Bad:** Adds operational complexity and new dependencies.

## D-0005 6+2 Pillars

- **Reliability:** Bounded timeouts, parallel execution, and accurate OpenBao standby handling.
- **Security:** Strict `shell=False`, scrubbed outputs, and unlogged `GITHUB_TOKEN` bearer headers.
- **Operational Excellence:** Uniform JSON output and optional `conftest` policy parity in CI.
- **Cost Optimization:** `$0` extra spend; pure Python stdlib.
- **Performance Efficiency:** Bounded `ThreadPoolExecutor` across 35 packs.
- **Sustainability:** Single declarative runner replaces 24 ad-hoc functions.
- **Replaceability:** Telemetry ingestion accepts any JSON snapshot matching the existing schema.
- **Understandability:** Concise `PROBE_SPECS` mapping in one file.

## More Information

- Specification: `docs/specs/0113-off-mac-agent-runtimes-4mode-screens-and-declarative-probes.md` (`SPEC-0113`).
- Related decisions: `D-0015`, `D-0021`, `D-0032`.
