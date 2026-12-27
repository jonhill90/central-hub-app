---
id: D-0029
kind: adr
title: Adopt CODEX.md, static boundary guards, and LikeC4 architecture map
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w42-s1-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: a module boundary rule needs cross-repo federation or LikeC4 is replaced by another C4 DSL
---

# Adopt CODEX.md, static boundary guards, and LikeC4 architecture map

## Context and Problem Statement

As `central-hub-app` grows across `services/web`, `services/loop-engine`, `services/mcp`, and `services/agent-box`, agents need a bounded, verified codex (`CODEX.md`) and CI needs deterministic checks preventing architectural boundary violations, glossary drift, and public-hygiene leaks.

## Decision Drivers

- Keep agent context compact (`CODEX.md <= 10,240` bytes; active preferences slice `<= 2,048` bytes).
- Enforce TypeScript and Python module boundaries automatically in CI without adding runtime dependencies (`STD-0006`).
- Maintain a machine-validated, public-safe C4 architecture model (`D-0013`).
- Preserve zero coupling to runtime packages (`package.json`, `pyproject.toml`, lockfiles untouched).

## Considered Options

1. **Adopt `CODEX.md` + `glossary.yaml` + pure-stdlib `codex_lint.py` alongside CI-only `dependency-cruiser`, `import-linter`, and `likec4`.**
2. Rely solely on prose conventions in `AGENTS.md` and manual code review.
3. Add boundary linters as runtime/dev dependencies inside `package.json` and `pyproject.toml`.

## Decision Outcome

Adopt Option 1:

- Add `CODEX.md` (`<= 10,240` bytes) with a compiled `preferences.yaml` active slice (`<= 2,048` bytes).
- Add `glossary.yaml` (`schema_version: 1`) synced with `docs/glossary.md` and `services/loop-engine/src/loop_engine/glossary.py`.
- Add pure-stdlib `scripts/codex_lint.py` and unit tests in `scripts/test_codex_lint.py`.
- Add CI-only `services/web/.dependency-cruiser.cjs` (`dependency-cruiser@18.9.1`, MIT), `services/loop-engine/.importlinter` (`import-linter==2.17`, BSD-2-Clause), and `docs/architecture/central-hub.likec4` (`likec4@1.61.1`, MIT).
- Register all three CI-only tools in `docs/standards/0001-components.md` and run them in `.github/workflows/ci.yml` (`arch-guards` job).

### Consequences

- **Positive:** Automated CI enforcement for docs hygiene, glossary parity, frontend/backend import seams, and C4 diagram validity with zero runtime dependency bloat.
- **Negative:** One additional CI job (`arch-guards`) runs on pull requests; contributors updating `preferences.yaml` or `docs/glossary.md` must keep `CODEX.md` and `glossary.yaml` in sync.

### Confirmation

Verified by `python3 scripts/codex_lint.py`, `python3 -m unittest discover -s scripts -p 'test_*.py'`, `dependency-cruiser@18.9.1`, `import-linter==2.17`, `likec4@1.61.1 validate docs/architecture`, `check_docs.py`, and `check_adr_guards.py`.

### Exit path

Remove the `arch-guards` job in `.github/workflows/ci.yml`, delete the three config/model files, and optionally delete `CODEX.md`, `glossary.yaml`, and `scripts/codex_lint.py`. Zero runtime services depend on any of them.

## Pros and Cons of the Options

### Option 1: `CODEX.md` + `glossary.yaml` + stdlib linter + CI-only `dependency-cruiser`, `import-linter`, `likec4`

- **Good:** Deterministic enforcement, zero runtime dependency changes, clean FOSS licenses and exit paths.
- **Bad:** Adds one CI job and requires keeping synced files aligned when preferences or glossary terms change.

### Option 2: Prose conventions and manual review only

- **Good:** Zero CI overhead.
- **Bad:** Drift in module boundaries, glossary terms, and context size goes undetected.

### Option 3: Install linters into `package.json` and `pyproject.toml`

- **Good:** Always available locally after install.
- **Bad:** Expands lockfile churn and dependency surface unnecessarily for CI-only checks.

## D-0005 6+2 Pillars

- **Reliability:** Deterministic CI checks catch seam violations before merge.
- **Security:** `D-0013` leak detection and zero runtime footprint.
- **Operational Excellence:** Bounded `CODEX.md` streamlines agent onboarding.
- **Cost Optimization:** `$0` extra spend; FOSS tools only.
- **Performance Efficiency:** Stdlib lint runs in milliseconds; zero runtime impact.
- **Sustainability:** Simple declarative configs.
- **Replaceability:** Every tool is CI-only with documented exit path.
- **Understandability:** Zoomable C4 model and compact table-driven `CODEX.md`.

## More Information

- Specification: `docs/specs/0106-project-codex-static-arch-guards-and-likec4-map.md` (`SPEC-0106`).
- Component register: `docs/standards/0001-components.md`.
