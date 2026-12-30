---
id: SPEC-0106
kind: spec
title: Project codex, static architecture guards, and LikeC4 map
status: accepted
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Spec 0106: Project codex, static architecture guards, and LikeC4 map

## Context

Coding agents and contributors working in `central-hub-app` need a compact, machine-checked orientation document (`CODEX.md`), a single machine-readable glossary (`glossary.yaml`), and automated CI checks that enforce module boundaries and keep a public-safe C4 architecture diagram valid as the codebase evolves.

## Approach

- **`CODEX.md` (<= 10,240 bytes):** Concise agent codex linking canonical docs and embedding a compiled active slice of `preferences.yaml` (`likes`, `dislikes`, `active_constraints` only; `retired_constraints` excluded; `<= 2,048` bytes) between `<!-- preferences:start -->` and `<!-- preferences:end -->`.
- **`glossary.yaml`:** Machine-readable canonical glossary (`schema_version: 1`) mirroring `docs/glossary.md` (`deprecated_terms`) and `services/loop-engine/src/loop_engine/glossary.py` (`plain_engineering_blocklist`), plus a `pop_culture_blocklist` banning sci-fi/pop-culture assistant aliases.
- **`scripts/codex_lint.py`:** Pure Python 3 standard-library checker enforcing size caps, active-preferences parity, glossary parity, pop-culture/D-0013 leak scans, and relative link validity, covered by `scripts/test_codex_lint.py`.
- **`services/web/.dependency-cruiser.cjs`:** CI-only `dependency-cruiser@18.9.1` rules preventing `src/components/` from importing Node/DB/server readers, preventing `src/app/` from bypassing `src/lib/hub.ts`, restricting `pg` imports to `src/lib/facts-pg.ts`, and flagging circular dependencies.
- **`services/loop-engine/.importlinter`:** CI-only `import-linter==2.17` forbidden contract preventing domain, store, and adapter modules from importing `loop_engine.api` or `loop_engine.cli`.
- **`docs/architecture/central-hub.likec4`:** Public-safe C4 model validated in CI by `likec4@1.61.1`, covering the Operator, Central Hub containers, datastores, external Local GPU endpoint, and 85/15 Integration Packs.
- **CI wiring (`.github/workflows/ci.yml`):** Adds `codex_lint.py` to `docs` and adds an `arch-guards` job executing all four checks.

## D-0005 6+2 Pillars

- **Reliability:** Deterministic static checks catch boundary drift, broken links, and oversized context files before merge.
- **Security:** `D-0013` leak scanning prevents private hostnames, private IPs, and local paths from entering governed docs; all tools run CI-only with zero runtime exposure.
- **Operational Excellence:** Single compact `CODEX.md` reduces agent onboarding tokens while staying synchronized with `preferences.yaml` and `glossary.yaml`.
- **Cost Optimization:** `$0` extra spend; pure stdlib linter plus MIT/BSD-2-Clause FOSS CI tools.
- **Performance Efficiency:** Zero runtime overhead; `codex_lint.py` runs in under one second using stdlib only.
- **Sustainability:** Declarative config files (`.dependency-cruiser.cjs`, `.importlinter`, `central-hub.likec4`) are easy to maintain and review.
- **Replaceability:** Each guard and diagram format is standalone with an explicit exit path in `docs/standards/0001-components.md`.
- **Understandability:** Concise tables and a zoomable C4 model keep module boundaries legible to both humans and agents.

## Acceptance criteria

- `CODEX.md` is `<= 10,240` bytes and its active preferences block matches `preferences.yaml` (`<= 2,048` bytes, no `retired_constraints`).
- `glossary.yaml` matches `docs/glossary.md` and `services/loop-engine/src/loop_engine/glossary.py` with `schema_version: 1`.
- `python3 scripts/codex_lint.py` and `python3 -m unittest discover -s scripts -p 'test_*.py'` exit `0`.
- `dependency-cruiser@18.9.1`, `import-linter==2.17`, and `likec4@1.61.1` validate cleanly against their respective configs.
- Zero changes to runtime `package.json`, `package-lock.json`, `pyproject.toml`, or `uv.lock`.

## Exit Path

All three external tools are CI-only. To remove them, delete the `arch-guards` job in `.github/workflows/ci.yml`, `services/web/.dependency-cruiser.cjs`, `services/loop-engine/.importlinter`, and `docs/architecture/central-hub.likec4`. `CODEX.md`, `glossary.yaml`, and `scripts/codex_lint.py` remain plain Markdown/YAML/stdlib Python with zero runtime coupling.
