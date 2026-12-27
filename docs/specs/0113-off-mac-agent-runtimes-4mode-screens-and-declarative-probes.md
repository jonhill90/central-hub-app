---
id: SPEC-0113
kind: spec
title: Off-mac agent runtimes, 4-mode screens, and declarative pack probes
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w50-s1b-builder
related: [D-0015, D-0021, D-0032, D-0036, SPEC-0112]
---

# Off-mac agent runtimes, 4-mode screens, and declarative pack probes

## Context

Expanding Central Hub Integration Packs from 22 to 35 packs exposed three gaps:

1. `services/loop-engine/src/loop_engine/packs.py` rejected valid v1 schema optional fields (`capabilities`, `infra_claim`, `paid_edition_check`, `digest_sha256`) and omitted `core_slot` and `trust_zone` in `list_pack_widgets()`.
2. `services/loop-engine/src/loop_engine/pack_probes.py` maintained 24 hand-rolled `_probe_*` functions, did not pass `Authorization: Bearer <GITHUB_TOKEN>` on GitHub API probes, treated OpenBao standby HTTP `429` as degraded, and did not emit 4-mode screen telemetry (`mode`, `session_active`, `embed_url`, `sessions`).
3. `scripts/check_pack_admission.py` only ran the Python admission mirror without invoking `conftest test` against `policies/pack_admission.rego` when available.

## Approach

### 1. Pack Loader Drift Fix (`packs.py`)

- Add `capabilities`, `infra_claim`, `paid_edition_check`, and `digest_sha256` to `OPTIONAL_FIELDS`.
- Forward `core_slot` and `trust_zone` in `list_pack_widgets()`.

### 2. Declarative Schema-Driven Probe Runner (`pack_probes.py`)

- Replace the hand-rolled `_probe_*` functions with `run_declarative_probe()` supporting 6 pure-stdlib probe kinds: `http_json`, `cli_version`, `tcp`, `fs_count`, `sqlite_fts5`, and `composite`.
- Register declarative probe descriptors (`PROBE_SPECS`) for all 35 packs.
- Pass `Authorization: Bearer <GITHUB_TOKEN>` when `GITHUB_TOKEN` is set (never logged).
- Treat OpenBao HTTP `200`, `429`, `472`, and `473` as reachable/live.
- Emit `mode`, `session_active`, `embed_url`, and `sessions` for screen-provider packs (`ttyd-terminal` -> `terminal`, `neko-browser` -> `browser`, `novnc-desktop` -> `desktop`).

### 3. Admission Gate Parity (`scripts/check_pack_admission.py`)

- Always execute the deterministic Python 6-layer admission mirror across all 35 packs.
- Also run `conftest test --policy policies/pack_admission.rego` when `conftest` is on `PATH`.

## Acceptance criteria

- `python3 -I scripts/check_pack_admission.py` reports 35/35 admitted.
- `python3 -I scripts/check_docs.py` passes with zero drift.
- `pytest -q tests/test_pack_telemetry_e2e.py tests/test_starter_packs.py tests/test_tech_tree.py tests/test_pack_admission_rego.py` passes.
- `pytest -q tests/test_starter_packs_smoke.py tests/test_memory_providers_pgvector_qdrant.py` passes.
