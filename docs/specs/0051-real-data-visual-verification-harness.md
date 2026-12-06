---
id: SPEC-0051
kind: spec
title: A real-data visual and metrics harness that draws the default pages from the notebook's fact dump with an empty workbench, measures them and binds the proof to the dump's sha256
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner's Wave 0C brief, 2026-12-06: a reusable Playwright and PostgreSQL 16 harness loaded only from facts-graph.sql through the production schema and loader, with an empty schema loop as on the live cluster, default routes with no click in three viewports, DOM and canvas metrics, a proof manifest, and a gate mode for Wave 1; no new dependency"
done-evidence: "This spec's pull request, feat/wave0c-realdata-visual-harness"
supersedes: []
superseded-by:
---

# Spec 0051: the real-data visual verification harness

## Context

The live `/facts` page drew 26 grey stick figures in a ring in a green fog. Spec 0050's screenshots looked nothing like that, because they were taken against a 27-node fixture, not the notebook's real graph. The pages were never checked against the data the live cluster actually holds:

- **the fact graph:** 224 entities, 224 evidence rows and 858 facts, from the notebook's export `facts-graph.sql`;
- **an empty workbench:** zero rows in every `loop.*` table.

A picture alone also proves little. It does not say which dump, which commit or which numbers it shows. Wave 1 of the owner's plan will rebuild `/facts`, and it needs a gate that can fail. This spec builds that gate first, and its baseline run measures the bug as it is today.

It adds no third-party dependency: the parts list in [STD-0001](../standards/0001-components.md) gains only a row for Playwright and Chromium, used as an outside tool the way `psql` is, never installed by this repository. The harness is Python standard library and plain Node.

## Approach

### The pipeline

```mermaid
flowchart LR
  SQL["--facts-sql<br/>facts-graph.sql<br/>(sha256 taken)"] --> LOAD
  subgraph PG["Throwaway PostgreSQL 16"]
    SCHEMA["facts-db's 3 tables<br/>+ grants"] --> MIG["loop-engine migrate<br/>(schema loop, 0 rows)"] --> LOAD["psql --single-transaction<br/>as facts_loader"]
  end
  LOAD --> COUNT["Row counts<br/>entities, evidence, facts,<br/>entity edges, loop rows"]
  PG --> SERVE["loop-engine serve<br/>(bearer token)"]
  PG --> WEB["next build -> standalone server<br/>HUB_AUTH=oidc, sealed session"]
  SERVE --> WEB
  WEB --> PW["Playwright, headless Chromium<br/>9 routes x 3 viewports<br/>no click, no scroll"]
  PW --> PNG["54 PNGs<br/>(first screen + whole page)"]
  PW --> MET["metrics.json<br/>DOM + canvas numbers"]
  COUNT --> MAN["proof-manifest.json<br/>git sha, dump sha256, counts,<br/>PNG sha256s, assertions"]
  PNG --> MAN
  MET --> MAN
  MAN --> EXIT{"--mode"}
  EXIT -->|baseline| ZERO["exit 0, failures reported"]
  EXIT -->|gate| GATE["exit 1 unless Wave 1 holds"]
```

### The data, as production loads it (`scripts/realdata_visual_harness.py`)

- **The server:**
  - **By default:** a throwaway PostgreSQL 16 cluster under `/tmp`, on a free loopback port. `initdb` and `pg_ctl` come from `PATH` or the usual PostgreSQL 16 folders, found as `scripts/e2e_loop_mcp_facts.py` finds them. The cluster uses scram sign-in and the `en_US.UTF-8` locale (`--pg-locale`).
  - **Or:** a throwaway server named by the superuser URI in `REALDATA_PG_DSN`, a container for example.
  - **Either way:** every role signs in with a random password from a libpq password file.
- **The schema:**
  - **The fact graph:** facts-db's three tables (`services/loop-engine/tests/facts_db_tables.sql`, the platform's `init.sql` copied unchanged). `facts_loader` gets `SELECT`, `INSERT` and `TRUNCATE`, because the dump starts with a `TRUNCATE`. `facts_reader` gets `SELECT`, and every session it starts is read-only.
  - **The loop schema:** `loop-engine migrate` applies `sql/loop_schema.sql`. `facts_reader` gets the runs view's grant on schema `loop`.
- **The source:** `--facts-sql` must be a real export.
  - **Refused:** a file inside this repository, or one whose path names `fixture` or `seed` (any case), stops the run (exit 2, `NOT_A_REAL_EXPORT`).
  - **`--allow-fixture-self-test`:** lets such a file run, with `mode` `fixture-self-test`, never `realdata-empty-workbench`. `--mode gate` is then refused, and `gate_pass` is always `false`.
  - **Provenance:** a real export must carry its `-- Rows:` header (`NO_EXPORT_HEADER`), and the database must hold exactly those counts after the load (`COUNTS_MISMATCH`).
  - **The floor:** at least 100 entities and 300 facts (`BELOW_REAL_FLOOR`), unless `--expect-sha256` matched.
  - **`--expect-sha256`:** stops the run (exit 2, `SHA256_MISMATCH`) when the dump's sha256 differs; the manifest records `facts_sql_sha256_expected`.
- **The load:** `--facts-sql` is loaded unchanged, as its header says: `psql -X --single-transaction -v ON_ERROR_STOP=1` as `facts_loader`. Nothing else is written. There is no seed and no made-up fact.
- **The counts:** `entities`, `evidence`, `facts`, `active_facts`, `entity_to_entity_edges` (facts whose object is a row of `entities`), and every `loop.*` table's rows.
  - **`loop_rows`:** counted after the capture. It leaves out the three `ontology_*` tables, which serve fills from `ontology.json` when it starts (spec 0045); they are a projection, not workbench data.
  - **`--expect-counts`:** stops the run (exit 2) when the database holds other counts.
  - **The dump's header:** its own `-- Rows:` claim is compared with the database (`counts_match_header`).

### The app, as the image runs it

- **loop-engine:** `loop-engine serve` runs on a free port with a random bearer token and the starter graphs.
- **The web app:** `next build`, then the standalone server with `.next/static` and `catalog/` copied beside it, as `services/web/Dockerfile` does. It is the production server; for a standalone build, Next.js says to run `server.js` rather than `next start`. Its settings:
  - `HUB_AUTH=oidc`, with made-up provider settings that nothing calls;
  - `HUB_FACTS_DSN` as `facts_reader`;
  - `LOOP_ENGINE_API_URL` and `LOOP_ENGINE_API_TOKEN_FILE`, so loop control is on, as on the live cluster.
- **Sign-in:** the harness seals a `hub_session` cookie the way `src/lib/auth/crypto.ts` does (HKDF-SHA-256 of the client secret for the session purpose, then an HMAC), for a `lab-admins` session. No route is mocked, and the proxy and every page check the cookie as they do in production.

### The pages (`scripts/realdata_playwright.mjs`)

- **What it opens:** `/`, `/facts`, `/agents`, `/runs`, `/work`, `/loops`, `/connect`, `/dictionary` and `/harness`.
- **The viewports:** 1440×900 dark, 1440×900 light and 390×844 dark (mobile, touch). The colour scheme is set by emulation, not by a stored preference.
- **No interaction:** each page is opened with no click, no tab switch and no scroll.
  - **Waits:** for the network to go idle; on `/facts`, also for the canvas's layout to settle.
  - **PNGs:** one of the first screen and one of the whole page, captured without scrolling. The numbers are read before either.
- **Where Playwright comes from:** `playwright-core` is loaded from `--playwright-module`, else found under Node's global root.
- **Which Chromium:** Playwright's own if it is installed, else the newest `chrome-headless-shell` or Chromium in Playwright's cache (`--chromium` names one).
- **What each page records:**
  - **Health:** document status, whether it was signed in, `console_errors`, `page_errors`, `http_5xx`, `http_4xx`, failed requests and the first bad responses.
  - **Content:** title and `h1`, the empty-state phrases found (`Nothing here.`, `No run yet.`, `None to show.`, `Not connected`, …), the visible `.needs` notes, text length and page height.
  - **What is on screen:** canvases and the first canvas's top edge, SVGs, images, cards and buttons on the first screen, table rows, links, and the menu entry marked current.

### The canvas's numbers (`window.__HUB_GRAPH_METRICS__`)

The canvas is a picture, so the DOM cannot count what it drew. The living graph now publishes each frame's own numbers as a frozen object, `window.__HUB_GRAPH_METRICS__` (`graphMetrics()` in `src/lib/living-graph.ts`, called at the end of `draw()` in `src/components/LivingKnowledgeGraph.tsx`). It only reads: nothing drawn changes.

- **The numbers:**
  - `facts_loaded`, `drawn_facts`;
  - `rendered_entity_nodes`, `literal_leaf_nodes`;
  - `entity_edges` (both ends entities), `entity_kinds`, `share_kind_other`;
  - `visible_labels` (labels drawn whose centre lies on the stage: `0 <= x <= width` and `0 <= y <= height`);
  - `label_overlap_ratio` (the share of those that overlap another);
  - `zoom`, the stage size, and `settled` (the simulation at rest).
- **The harness adds** `facts_total_in_db`.

### The assertions and the two modes

- **Wave 1's `/facts` gate** (the owner's plan), checked for every viewport:
  - `rendered_entity_nodes >= 150`;
  - `share_kind_other <= 0.10`;
  - `literal_leaf_nodes == 0`;
  - `entity_edges >= 0.8 × rendered_entity_nodes`;
  - `visible_labels >= 12` on a viewport at least 1000 px wide, `>= 6` on a narrower (mobile) one;
  - `label_overlap_ratio <= 0.05`;
  - the layout settled.
- **Every page's health:** signed in, status 200, and no console error, page error or 5xx answer.
- **`gate_pass`:** both of the above, `loop_rows == 0`, `counts_match_header`, and `mode` `realdata-empty-workbench`.
- **`--mode baseline`:** exits 0 and reports every failure in the files.
- **`--mode gate`:** exits 1 unless `gate_pass` holds. Wave 1 and later pull requests run it.

### The files

- **Where they go:** to `--out`, which must be outside the repository. Screenshots are not committed.
- **`metrics.json`:**
  - every route by viewport;
  - `facts` (the canvas numbers by viewport);
  - `facts_assertions`, `route_checks`, `db_counts` and the thresholds.
- **`proof-manifest.json`:**
  - `git_sha` and `git_dirty`;
  - the dump's file name, size, `facts_sql_sha256`, `facts_sql_sha256_expected` and header counts;
  - `db_counts`, `counts_match_header`, `loop_workbench_empty`;
  - the PostgreSQL version, `timestamp_utc`, `mode` (`realdata-empty-workbench`, or `fixture-self-test`), `run_mode`, the routes and viewports;
  - every PNG with its route, viewport, capture and `sha256`;
  - `metrics_sha256`;
  - `assert_facts_pass` with `facts_failures`, `assert_routes_pass` with `route_failures`, and `gate_pass`.
- **What they never hold:** an absolute path, a password, the token or a DSN.

How to run it: [the runbook](../runbooks/run-the-real-data-visual-harness.md).

### The baseline, measured

The first run was against the notebook's real dump, on this spec's branch with the instrumented build. These are the numbers in its `proof-manifest.json` and `metrics.json`:

- **The dump:**
  - `facts_sql_sha256`: `e8c66c56c1b9f38111021f7cca0aa079a6434322b1ab097d1242af907bedca05`.
  - The database held 224 entities, 224 evidence rows and 858 facts (all active), which `counts_match_header` confirms.
  - There are 317 facts between two entities: `in_area` 203, `in_project` 92 and `cites_repository` 22. The plan's figure of 333 is not what the dump holds.
  - `loop_rows` was 0 across 29 `loop.*` tables, before serve started and after the capture. The ontology projection held 33 rows.
- **`/facts` in every viewport:**
  - `facts_loaded` 50 of 858;
  - `rendered_entity_nodes` 26, all `other` (`share_kind_other` 1.0);
  - `literal_leaf_nodes` 49;
  - `entity_edges` 1;
  - `visible_labels` 0, at a fitted zoom of 0.534 on desktop and 0.344 on mobile.
- **Where the graph sits:** on 1440×900 the canvas's top edge is at 930 px, so the graph is below the first screen.
- **The gate:** `assert_facts_pass` is false, with five failures in each viewport: entity nodes, kind `other`, value leaves, entity edges and labels. Label overlap passes only because no label is drawn. `--mode gate` exited 1 on the same dump.
- **Page health:** every page answered 200 signed in, with 0 console errors, 0 page errors and 0 5xx answers (`assert_routes_pass` true).
- **Empty states:** `/` shows `No run yet.` and `/work` shows `Nothing here.` in each column.

## Non-goals

- **Fixing `/facts`.** That is Wave 1. This spec only measures the graph, and the hook changes nothing drawn.
- **Running in CI.** CI runs the harness's unit tests and the metric's vitest. A proof run needs the notebook's dump, which is private and never in this repository.
- **Pixel diffs between runs.** The manifest's sha256s say which picture is which. Comparing pictures is a later wave's job.
- **The notebook, systems and areas pages.** Their data comes from mounted folders, not from the fact graph or schema `loop`.

## Acceptance criteria

### Automated

1. **The manifest and its binding:** `scripts/test_realdata_visual_harness.py`:
   - `test_binds_the_dump_and_every_png_by_sha256`;
   - `test_records_counts_mode_viewports_and_the_header_check`;
   - `test_names_no_path_outside_its_folder`.
2. **Gate mode:** in the same file:
   - `test_gate_rejects_the_stick_figures_with_every_reason`;
   - `test_baseline_reports_the_same_failures_and_exits_0`;
   - `test_gate_passes_wave_1s_numbers`;
   - `test_each_threshold_alone_fails`;
   - `test_mobile_needs_6_labels_and_desktop_12`;
   - `test_a_fixture_self_test_never_passes_the_gate`;
   - `test_a_header_the_database_does_not_match_fails_the_gate`;
   - `test_no_canvas_metrics_fail`;
   - `test_a_broken_page_fails_the_gate_with_good_facts`;
   - `test_rows_in_schema_loop_fail_the_gate`;
   - `test_route_health`.
3. **The parts:** in the same file:
   - `test_header_counts`;
   - `test_hkdf_matches_rfc_5869_case_1`;
   - `test_seals_a_session_the_app_can_open`;
   - `test_facts_sql_is_required_and_has_no_default`;
   - `test_refuses_an_output_folder_inside_the_repository`;
   - `test_a_missing_dump_is_missing_source`.
4. **The source:** class `Provenance` in the same file:
   - `test_the_repositorys_fixture_is_rejected_in_real_data_mode`;
   - `test_a_dump_inside_the_repository_or_named_fixture_or_seed_is_rejected`;
   - `test_allow_fixture_self_test_records_its_mode_and_refuses_gate`;
   - `test_an_expect_sha256_mismatch_fails`;
   - `test_a_real_export_needs_its_header`;
   - `test_the_database_must_match_the_header`;
   - `test_a_small_export_needs_its_sha256`.
5. **No home folder:** `test_no_file_of_the_harness_names_a_home_folder`, over the harness, its test, its fixture, this spec, the runbook and the instrumented web files. The fixture `scripts/fixtures/realdata-harness-sample.sql` is made up and serves these tests only.
6. **The canvas's numbers:** `services/web/tests/spec0051.test.ts`:
   - `counts entities, values, entity-to-entity edges and the share of kind other`;
   - `counts only labels on the stage, and the share of those that overlap another`;
   - `counts a label only when its centre lies inside the stage`;
   - `answers zero shares for an empty graph`.
7. **The whole:**
   - `python3 -I -m unittest discover -s scripts -p 'test_*.py'`;
   - `python3 scripts/check_docs.py` (0 violations);
   - `npm test` and `npm run build` in `services/web`.

### By hand

8. **The baseline run:** `python3 -I scripts/realdata_visual_harness.py --facts-sql <the notebook's facts-graph.sql> --out <a folder outside the repository> --mode baseline --expect-counts 224,224,858` exits 0. Its manifest records the numbers under "The baseline, measured", 54 PNGs with their sha256 and `gate_pass: false`. The same command with `--mode gate` exits 1.

## Not tested

- **The `REALDATA_PG_DSN` path.** It was not run here: the baseline used a throwaway Homebrew PostgreSQL 16.16 cluster.
- **The Linux paths** for `initdb` and Playwright's browser cache: the baseline ran on macOS.
- **Running Playwright's own installed browser.** The baseline used `playwright-core` from the global `@playwright/cli` install with the cached `chrome-headless-shell` 151.

## Exit path

- **Removing it:** delete the two scripts, their test and fixture, the metric's test and runbook, `graphMetrics()`, and the `publishMetrics` call in `LivingKnowledgeGraph.tsx`. Nothing else reads `window.__HUB_GRAPH_METRICS__`.
- **Replacing the browser driver:** the driver is one Node file that writes `results.json`. Any browser driver that writes the same fields can replace it.

## Points to (read when)

- [The runbook](../runbooks/run-the-real-data-visual-harness.md): when running the harness or reading its output.
- [Spec 0050](0050-living-knowledge-graph-visual-dictionary-box-builder-and-execution.md): the living graph being measured.
- [Spec 0027](0027-cross-service-loop-mcp-facts-e2e-proof.md): the cross-service proof this harness's database setup follows.
- [The web app reference](../reference/web-app.md): the settings the harness gives the app.

## Decision log

- 2026-12-06: **one run, not two.** "Real data" and "the live cluster's empty workbench" are the same run: the real dump in `public` and zero rows in `loop`. That is what the live cluster holds, and `gate_pass` requires both.
- 2026-12-06: **the canvas publishes its own numbers.** Counting pixels would not be deterministic, so the canvas reports what it drew. The hook reads only and is published every frame drawn.
- 2026-12-06: **Playwright stays outside the repository.** It is loaded from the runner's own install, as `psql` and `initdb` are, so `package.json` and the locks do not change.
- 2026-12-06: **the gate checks all three viewports.** Wave 1 must draw a readable graph on a phone too.
- 2026-12-06: **a fixture is never a real-data run.** Review found the harness labelled any loadable file, its own fixture included, `realdata-empty-workbench`. It now refuses a file in the repository or named fixture or seed, requires the export's header to match the database and a real-sized graph (or a matched sha256), and runs fixtures only as an explicit `fixture-self-test` that cannot gate.
- 2026-12-06: **a phone needs fewer labels, and a label must be readable.** A 390 px stage holds about half the labels a desktop one does, so mobile needs 6, desktop 12. A label counts only when its centre is on the stage, not when a sliver of it is.
