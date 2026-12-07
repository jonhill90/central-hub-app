---
id: RB-run-the-real-data-visual-harness
kind: runbook
title: Run the real-data visual harness
status: draft
created: 2026-12-06
updated: 2026-12-07
mode: manual
trigger: before opening a pull request that changes how a default page looks (Wave 1 and later), or to take a new baseline after the notebook's fact dump changes
runner: anyone with a checkout and the notebook's facts-graph.sql, the owner or an agent lane
outcome: one PNG of the first screen and one of the whole page for each of 22 routes (spec 0066) in three viewports, plus `/facts` in its Fibonacci Brain view and one seeded run's `/runs/<runId>`, metrics.json with each page's DOM numbers and /facts' canvas numbers, and proof-manifest.json binding them to the commit and the dump's sha256, with Wave 1's /facts assertions passed or failed
needs: Node 22 or later with npm; PostgreSQL 16's psql, initdb and pg_ctl (or a throwaway server's superuser URI); uv; playwright-core installed outside this repository with a Chromium or chrome-headless-shell; the notebook's facts-graph.sql
private-values: [the path of the notebook's facts-graph.sql, and of a notebook checkout for --notebook-dir, each passed on the command line only]
files: [scripts/realdata_visual_harness.py, scripts/realdata_playwright.mjs, scripts/test_realdata_visual_harness.py, services/web/src/lib/living-graph.ts, services/web/src/components/LivingKnowledgeGraph.tsx, services/web/src/lib/facts.ts, services/web/src/components/SystemsAgentsMap.tsx, services/web/src/components/NotebookGraph3D.tsx]
last-tested: "2026-12-07, spec 0064, steps 1 to 4 on a macOS checkout with Node 26, Homebrew PostgreSQL 16 and the cached chrome-headless-shell: gate exit 0 (gate_pass, ui_layout_pass, assert_spec0062_pass, assert_spec0063_pass, assert_brain_pass and assert_run_detail_pass true) over 21 routes, the brain view and the seeded run in three viewports, against the notebook's dump (224 entities, 224 evidence, 858 facts, 0 loop rows before the seed)"
superseded-by:
---

# Run the real-data visual harness

The harness ([spec 0051](../specs/0051-real-data-visual-verification-harness.md)) loads the notebook's real fact dump into a throwaway PostgreSQL 16 database. Schema `loop` stays empty, as on the live cluster. The harness then runs `loop-engine serve` and the web app's production server signed in, and photographs and measures the default pages with no click. Every command runs from the repository root.

## Prerequisites

- `psql --version`, and `initdb --version` or a PostgreSQL 16 folder the harness knows (`/opt/homebrew/opt/postgresql@16/bin`, `/usr/local/opt/postgresql@16/bin`, `/usr/lib/postgresql/16/bin`), print 16.
  - **No `initdb`?** Set `REALDATA_PG_DSN` to a throwaway server's superuser URI instead, for example a `postgres:16.10-bookworm` container on a loopback port. The harness makes the database `hub_facts` and the roles `loop_engine`, `facts_loader` and `facts_reader` there, so use no other server.
- `playwright-core` is installed outside this repository, for example with `npm install -g playwright-core` or as part of `@playwright/cli`. Chromium is installed with `npx playwright install chromium-headless-shell` or is already in Playwright's cache.
  - **Somewhere else?** Pass `--playwright-module <its folder>` and `--chromium <the browser>`.
- The notebook's `facts-graph.sql` is on this machine. Its path is passed with `--facts-sql` and never written in this repository.

## Steps

1. Give loop-engine its PostgreSQL driver: `(cd services/loop-engine && uv sync --extra pg --frozen)`.
   why: `loop-engine migrate` and `serve` need psycopg, the `pg` extra. The harness uses `services/loop-engine/.venv` unless `--loop-engine-python` names another interpreter.
   expect: `.venv` made from the lock, no error.

2. Run the harness's own tests: `python3 -I -m unittest discover -s scripts -p 'test_realdata*.py'`. Spec 0062: the web app's `/facts` layout test reads the same dump when it is named, `(cd services/web && HUB_REALDATA_FACTS_SQL=<facts-graph.sql> npx vitest run tests/spec0062-facts.test.ts tests/spec0063.test.ts)` (spec 0063 adds the 3D layout and labels): it checks the dump's `-- Rows:` header against the rows it parses and Wave 1's numbers, with every top 12 hub labelled, at 1440 and 390 px; without the variable that test is skipped and says so.
   why: they check the manifest, the sha256 binding, gate mode's refusal of the current `/facts` numbers and the sealed cookie without starting anything. They use a made-up fixture, which is never a proof.
   expect: `OK`.

3. Take a baseline.
   ```
   python3 -I scripts/realdata_visual_harness.py --facts-sql <path to facts-graph.sql> \
     --out <a folder outside the repository> --mode baseline --expect-counts 224,224,858
   ```
   why: the harness builds the web app (`npm ci` if needed, then `next build`), loads the dump and drives Chromium over 22 routes in three viewports (the nine default pages, since spec 0062 `/agents/builder`, `/systems`, `/areas/home-lab`, `/rooms/c1`, `/connect/systems`, `/connect/guardrails`, `/notebook` and `/profile`, since spec 0064 `/chat`, `/connect/identity`, `/connect/extensions` and `/notebook/search`, and since spec 0066 `/studio`). Spec 0066: `--notebook-dir <a notebook checkout>` lets the web app read the notebook (read-only) so `/notebook` draws the whole vault in 3D; without it `/notebook` shows its honest empty state, and the manifest's `notebook_connected` says which. The path is never written out. Spec 0064 adds two captures: `/facts` once more after one click on the Fibonacci Brain switch (`<viewport>-facts-brain.png`, the run's only click), and a recorded-run phase. Only after every empty-workbench page is driven and schema `loop`'s rows are counted (so the 0-row check stays the empty workbench's) does it start one real dry run of `pr-review-loop.json` through `serve`'s own `POST /runs` (`gate-pr-review`), wait for it to settle, and photograph `/runs/gate-pr-review` (`<viewport>-runs-detail.png`); `loop_rows_after_seed` records the rows that run wrote. It prints a summary, the counts and `/facts`' numbers with every failed assertion. `--expect-counts` stops the run if the database holds a different dump; drop it, or change the numbers, when the notebook's export grows. `--skip-build` reuses a build already made. The dump must be a real export from outside the repository, not named fixture or seed, whose `-- Rows:` header the database matches, with at least 100 entities and 300 facts; `--expect-sha256 <sha256>` binds it by hash (and lifts that floor). `--allow-fixture-self-test` runs a fixture as mode `fixture-self-test`, which never gates.
   ※ needs step 1.
   expect: exit 0. The folder holds 144 PNGs, `metrics.json` and `proof-manifest.json`, and the manifest's `counts_match_header` and `loop_workbench_empty` are `true`.

4. Gate a change: the same command with `--mode gate`.
   why: Wave 1 and later must pass the `/facts` assertions (at least 150 entity nodes, at most 10% kind `other`, no value leaves, at least 0.8 entity edges per entity node, at least 12 labels at the fitted zoom on desktop and 6 on mobile, at most 5% label overlap), every page's health checks and an empty schema `loop`.
   ※ the same inputs as step 3.
   expect: exit 0 and `gate_pass` true. Since [spec 0052](../specs/0052-real-data-facts-constellation-and-above-the-fold-ux.md) it passes on the notebook's export; before Wave 1 it exited 1. When it fails, `facts_failures` names each failing number. Since [spec 0062](../specs/0062-g9-closing-ux-runtime-and-gate-coverage.md) the gate also needs `ui_layout_pass` (one breadcrumb and one flex h1 on every page) and `assert_spec0062_pass` (all top 12 hubs labelled and the activity chip on the first screen of `/facts`, the night shift, milestones and default-if-no-reply on a desktop's first screen of `/`, the 19 loop definition cards on `/runs`, and the c1 egress badges of Obsidian, a lab host and Paperclip on `/connect/systems`); `ui_layout_failures` and `spec0062_failures` name what failed. Since [spec 0063](../specs/0063-webgl-3d-graph-facts-and-home.md) it also needs `assert_spec0063_pass`: `/facts` and `/` drawn by WebGL in 3D in every viewport (`data-renderer="webgl-3d"`, not the 2D or SVG fallback), the graph's own pixels lighting the stage (`lit_pixel_ratio`, so a blank canvas fails) and no NaN position on `/facts`; `spec0063_failures` names what failed, and the summary's `webgl` shows each viewport's 3D state. Headless Chromium draws WebGL through ANGLE and SwiftShader with no extra flag; a Chromium with WebGL turned off fails this check by design. Since [spec 0064](../specs/0064-visual-polish-c4-diff-and-gate-coverage.md) it also needs `assert_brain_pass` (the brain view drawn, its switch pressed and its 2D stage lit) and `assert_run_detail_pass` (the seeded run `DELIVERED` with a receipt, its page showing the `VERIFIED` stamp and its org chart, with one breadcrumb and one flex h1), and `/` must also show the one-row Changed overnight strip on a desktop's first screen; `brain_failures` and `run_detail_failures` name what failed. Since [spec 0066](../specs/0066-systems-map-notebook-3d-dashboard-studio-and-feedback-pins.md) `/` is no longer a WebGL route (its hero is the Systems × Agents map, an SVG), and the gate also needs `assert_spec0066_pass`: the top bar's Pin toggle on every page; `home-systems-map` on a desktop's first screen of `/`, with 6 agents, 8 systems and their flows; `/studio`'s palette and grid on a desktop's first screen, with at least one card; and `/notebook`'s graph card, drawn by WebGL, lit and with no NaN position when `--notebook-dir` is given, or its empty state when not. `spec0066_failures` names what failed. Since [spec 0068](../specs/0068-ux-polish-layout-c4-force-agents-dict.md) every page's layout check (`ui_layout_pass`, and the seeded run's page in `assert_run_detail_pass`) also needs no page-level breadcrumb trail of its own beside the shell's (`page_trails`, a line in the page that starts `Hub /`) and no sideways scroll (`overflow_x`); a phone's first screen of `/` must show the Changed overnight strip and the milestone track; and with `--notebook-dir` the harness also drives the first folder (by name) that holds a Markdown note and that note, recorded as `/notebook#folder` and `/notebook#note` (`<viewport>-notebook-folder.png`, `<viewport>-notebook-note.png`), never by their paths or titles. Add `--baseline <an earlier run's --out>` to report each first screen's change against that run (`first_screen_delta` in `metrics.json`: the share of pixels changed, by route and viewport, and the baseline's commit); it is a report and never fails the gate. Since [spec 0070](../specs/0070-ux-overhaul-first-screen-backlog-mobile-polish-and-xr-closure.md) the gate also needs `assert_spec0070_pass`: `/work`'s Program Backlog on every first screen, opening on its active view with no verified-done row first (and, with `--notebook-dir`, connected with its counts on the first screen), and its idle live coordination one row; `/`'s Program Backlog card, no clipped item in the overnight or milestone card and an uncut Systems × Agents line; `/facts`' stage and at least 120px of its dock on every first screen, the filter pills folded on a phone, and on a desktop its nodes drifting and a pointer on the stage's probe hub spotlighting that node with its neighbours (`<viewport>-facts-hover.png`); `/runs`' idle deck ending on a desktop's first screen; one "standing by" per scene on `/agents`; `/harness`' hopping tag covering no label; every `/dictionary` card's text at least 11px with no static fallback (`dictionary_cards` in `metrics.json`); and the recorded-run phase's `/agents` capture (route key `/agents#recorded-run`, `<viewport>-agents-recorded-run.png`) showing a working agent and a walking bot. `spec0070_failures` names what failed, and the summary's `spec0070` shows each page's numbers.

## If it fails

- **Exit 2, `could not set up`:** the line says why. `MISSING_SOURCE` means `--facts-sql` names no file; `--out must be outside the repository` means what it says; `NOT_A_REAL_EXPORT`, `NO_EXPORT_HEADER`, `COUNTS_MISMATCH`, `BELOW_REAL_FLOOR` and `SHA256_MISMATCH` mean the dump is not a real export, or not the one named; `psql as ... exited` carries the server's last words.
- **`no playwright-core`:** install it outside this repository (Prerequisites), or pass `--playwright-module`.
- **The browser does not start:** pass `--chromium` with a Chromium or `chrome-headless-shell` that runs, from Playwright's cache for example.
- **`the web app did not start` or `loop-engine serve did not start`:** the logs are in a temporary folder that is removed. Run step 1 of [build and test the web app](build-and-test-web.md) or [run and test loop-engine](run-and-test-loop-engine.md) to see the error.
- **On macOS, the cluster stops at once:** pass `--pg-locale` with a locale this machine has, as `LC_ALL` must name one.

## Cleanup

The harness stops `serve`, the web server and the cluster it made, and removes the cluster and its temporary folder, whatever happens. With `REALDATA_PG_DSN`, drop the database `hub_facts` and the three roles by hand, or remove the container. The output folder is yours: it is never committed.

## Afterwards

- In the pull request, name the command, the manifest's `git_sha`, `facts_sql_sha256`, `db_counts`, `assert_facts_pass`, `ui_layout_pass`, `assert_spec0062_pass`, `assert_spec0063_pass`, `assert_spec0066_pass`, `notebook_connected`, `assert_brain_pass`, `assert_run_detail_pass`, `assert_spec0070_pass` and `gate_pass`, and with `--baseline` the `first_screen_delta` means.
- Look at the PNGs yourself. The numbers say what was drawn, not whether it reads well.

## Related

- [Spec 0051](../specs/0051-real-data-visual-verification-harness.md): what the harness measures and why.
- [Build and test the web app](build-and-test-web.md) and [run and test loop-engine](run-and-test-loop-engine.md): the services it starts.
