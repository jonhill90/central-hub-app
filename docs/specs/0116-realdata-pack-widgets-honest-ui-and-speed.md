---
id: SPEC-0116
kind: spec
title: Real-data pack widgets honest UI and verification speed
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w53-s1c-builder
related: [D-0039, SPEC-0115, D-0038]
---

# Real-data pack widgets honest UI and verification speed

## Context

Operators need real-data pack widgets with interactive inspection, refresh, and TTL staleness visibility, accurate taste-constraint editing, honest empty states with zero manufactured decisions in live mode, and faster local and CI verification loops.

## Approach

### 1. Real-Data Pack Widgets & Honest UI

- Pack widgets support interactive Inspect and Refresh actions plus TTL staleness indicators backed by live status timestamps.
- `TasteConstraintDeck` edits canonical preference buckets directly without drifting or dropping unknown fields.
- `HubWorkManager`, `SignalFirstHome`, `LiveFeatureWidgets`, and `RightWidgetDrawer` render honest live state and remove manufactured fake decisions in live mode.
- Development-only `react-grab` tooling is isolated to non-production builds.

### 2. Local Multi-Lane Preview & Isolated Build Dirs

- `services/web/next.config.mjs` wires `distDir: process.env.NEXT_DIST_DIR || '.next'` so concurrent dev lanes never share build output.
- `scripts/dev-lane.sh` exports `LOOP_ENGINE_API_URL` alongside `LOOP_ENGINE_URL` and seeds missing `node_modules` via macOS APFS copy-on-write (`cp -cR`) with a safe copy fallback.

### 3. Parallelized Playwright & CI Build Caching

- `scripts/realdata_playwright.mjs` replaces serial viewport-by-route loops with bounded parallel browser contexts (`PLAYWRIGHT_CONCURRENCY`, default `4`), keeping per-task context isolation, deterministic result ordering, and error assertions intact.
- Fixed `2100ms` sleep on `/runs` sprite verification is replaced with a deterministic `waitForFunction` poll.
- `.github/workflows/ci.yml` caches `services/web/.next/cache` in the `app` job keyed on OS, `package-lock.json`, and web source hashes.

## Acceptance criteria

- `bash -n scripts/dev-lane.sh` and `node --check scripts/realdata_playwright.mjs` pass.
- `python3 scripts/check_docs.py` and `python3 scripts/codex_lint.py` pass with zero `D-0013` leaks.
- Web CI job reuses `.next/cache` across runs and all unit/contract/auth checks pass.
