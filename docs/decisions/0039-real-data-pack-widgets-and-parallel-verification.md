---
id: D-0039
kind: adr
title: Real-data pack widgets and parallel verification
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w53-s1c-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: Playwright concurrency or Next.js cache keys cause flaky or stale verification output
---

# Real-data pack widgets and parallel verification

## Context and Problem Statement

Live widgets previously risked displaying stale or manufactured state, multi-lane local previews collided on `.next` and `LOOP_ENGINE_API_URL`, and serial Playwright runs with fixed sleeps slowed down verification.

## Decision Drivers

- Honest live UI with zero fake decisions in live mode and explicit TTL staleness indicators.
- Isolated, fast multi-lane local previews using `NEXT_DIST_DIR` and APFS copy-on-write `node_modules` seeding.
- Deterministic, bounded-parallel browser verification and cached Next.js compilation in CI.

## Considered Options

1. **Adopt live-data widgets with honest empty states, isolated `NEXT_DIST_DIR` lanes, bounded-parallel Playwright contexts, and CI `.next/cache`.**
2. Keep serial Playwright verification and shared `.next` build directories.
3. Move browser verification to an external hosted grid service.

## Decision Outcome

Adopt Option 1:

- Surface interactive Inspect/Refresh and TTL staleness on pack widgets, canonical bucket edits in `TasteConstraintDeck`, and honest live states across `HubWorkManager`, `SignalFirstHome`, `LiveFeatureWidgets`, and `RightWidgetDrawer`.
- Configure `distDir: process.env.NEXT_DIST_DIR || '.next'` in `services/web/next.config.mjs`, export `LOOP_ENGINE_API_URL` and seed `node_modules` via `cp -cR` in `scripts/dev-lane.sh`.
- Parallelize `scripts/realdata_playwright.mjs` across bounded browser contexts (`PLAYWRIGHT_CONCURRENCY`, default `4`) with deterministic `waitForFunction` readiness polling.
- Cache the Next.js build cache (`.next/cache`) in `.github/workflows/ci.yml`.

### Consequences

- **Positive:** Faster local lane startup, shorter Playwright wall-clock runs, cached CI web builds, and honest live widget telemetry.
- **Negative:** Parallel Playwright contexts temporarily increase local browser memory usage (tunable via `PLAYWRIGHT_CONCURRENCY`).

### Confirmation

Verified by `bash -n scripts/dev-lane.sh`, `node --check scripts/realdata_playwright.mjs`, `python3 scripts/check_docs.py`, `python3 scripts/codex_lint.py`, and CI `app`/`docs` jobs.

### Exit path

Set `PLAYWRIGHT_CONCURRENCY=1` to return to serial capture, unset `NEXT_DIST_DIR` to use `.next`, and remove the `actions/cache` step from `.github/workflows/ci.yml`.

## Pros and Cons of the Options

### Option 1: Isolated lanes + parallel Playwright + `.next/cache`

- **Good:** Zero new runtime dependencies (`react-grab` is pinned strictly in `devDependencies` and `NODE_ENV === 'development'` guarded), faster feedback loops, deterministic per-context isolation.
- **Bad:** Higher peak CPU/RAM when `PLAYWRIGHT_CONCURRENCY` is raised.

### Option 2: Serial verification and shared `.next`

- **Good:** Simplest script.
- **Bad:** Slow runs and cross-lane build collisions.

### Option 3: External hosted browser grid

- **Good:** Offloads compute.
- **Bad:** Adds cost and external network dependency.

## More Information

- Specification: `docs/specs/0116-realdata-pack-widgets-honest-ui-and-speed.md` (`SPEC-0116`).
- Related decisions: `D-0028`, `D-0038`.
