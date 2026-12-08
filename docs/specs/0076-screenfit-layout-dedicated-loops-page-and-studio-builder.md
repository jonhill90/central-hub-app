---
id: SPEC-0076
kind: spec
title: Screen-fit layout on every page, a dedicated /loops page with a layered graph renderer and nested loops, a control-plane map in place of /harness' flow atlas, and the studio as a multi-page dashboard builder
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The owner's live screenshots and review: a blank band down the right of every page on a 1920px and wider monitor; truncated node ids and stacked edge labels in saga-compensate and graph-evolve; the loop graphs buried in Architecture; the radial Harness flow atlas saying nothing; and a studio with one page and no tables, charts, slicers or diagrams"
done-evidence: "This spec's pull request, feat/spec0076-screenfit-loops-studio"
supersedes: []
superseded-by:
---

# Spec 0076: screen-fit layout, a dedicated /loops page, the control-plane map and the studio builder

## Context

The owner reviewed the live app on wide monitors and a phone and found four gaps.

**Dead space on wide screens.** `main` was capped at 1180px (1440px on the "wide" pages, `main.wide`), so on a 1920px monitor about 40% of the window, right of the page, stayed blank, and on 2560px more. `/notebook`'s 3D graph stopped halfway across.

**The loop graphs.** `/loops` was an alias of `/runs`, and the menu had no link of its own for it; the loop definitions were otherwise reached through Architecture (`/harness`). In the drawing (`GraphTopologySvg`, spec 0029's layout) a node card is 160px wide and its id is cut to 19 characters (`nothing_to_compensa…`, `classify_opportunit…`), and an edge's label is placed on its curve with only the labels in the same gap pushed apart, so in `saga-compensate` and `graph-evolve` `PASS`, `BLOCKED`, `FAIL` and `OTHERWISE` stacked, and long edges ran behind cards. Nothing showed a retry loop as a loop.

**The flow atlas.** `/harness` opened on spec 0054's radial atlas: a core with eight spokes, each a count. It said a part exists, not how the parts connect, which way a request travels, or what contract each seam keeps.

**The studio.** Spec 0066's `/studio` had one layout, five presets and twelve live panels. It had no table, chart, filter or diagram, no second page and no way to bring a layout back in.

## Approach

### Screen-fit layout (`src/styles/app.css`)

- `main` is fluid on every page: `max-width: none`, full width beside the menu, padding `clamp(16px, 2.2vw, 48px)`. `main.wide` and the facts page's own cap are `max-width: none` too. `widePage()` still marks the graph, board and cockpit pages, and `/notebook` joins them.
- A paragraph keeps its reading measure in `ch` (the page head's 90ch, a note's 120ch); a layout container is never capped in px.
- `/notebook`'s graph is a `1fr` stage and a compact inspector rail (`clamp(240px, 18vw, 320px)`), the stage `clamp(520px, 70vh, 960px)` tall.
- Wide drawings (the control-plane map, a loop graph, the seam matrix, a studio table) scroll or zoom inside their own box, so a 390px phone never scrolls sideways.
- The real-data gate measures it: `realdata_playwright.mjs` reads `main_fit` (how far `main` stops short of the window's right edge), and `evaluate_layout()` fails a page whose gap is more than `MAIN_RIGHT_GAP_MAX` (2px).

### `/loops`, its own page (`src/lib/nav.ts`, `src/app/loops/page.tsx`)

- The menu's Command section gains **Loops** (`/loops`, hint "Graphs & nested loops", keywords that find it by "loops", "graphs" or "nested"), after Runs and apart from Architecture. `ALIASES` is empty; `/loops` highlights Loops and its breadcrumb says Loops. The menu has thirteen links, and CI's count of the home page's links is seventeen.
- The page reads the graphs as `/harness` does (loop-engine's list with each valid graph's topology while loop control is on, else the bundled graphs, and says which), and shows the Scheduled Loops panel as `/runs` does.
- `LoopsExplorer` lays the page out: a filter `All Graphs` / `Operational Loops` / `Nested & Multi-Round Loops` with counts, a searchable rail of graph cards, and the picked graph drawn full width by `LoopGraphSvg`, with a link to its runs.

### The loop graph renderer (`src/lib/loop-graph-layout.ts`, `src/components/LoopGraphSvg.tsx`)

- **A layered layout.** A depth-first walk finds the back edges (the retries); the rest are ranked by longest path, the main lane holds row 0, and barycentre sweeps order each column to cut crossings.
- **Whole names.** A card is as wide as its full id needs; no id is cut. Each card has its kind's accent bar, its kind badge (▶ on the entry), its full id and a status pill (entry, terminal, or the agent or model it names).
- **Routing.** An edge to the next column is a smooth curve in the gutter; one that spans columns runs through a free channel above or below the cards it passes; a retry arcs overhead in its own lane; an edge to an abort or a deliver off the main lane drops to a lower lane; a self-loop is a side bracket.
- **Labels that never stack.** Each edge's pill is placed on its own segment and moved along it until it overlaps no pill and no card.
- **Nested loops.** A retry loop (the cycle a back edge with `max_rounds` closes) is drawn as a labelled frame round its body, "Retry loop · ≤N rounds", which collapses to one sub-loop card and opens again; a judge panel is a nested group of its judges.
- **Tools.** Zoom in, zoom out, fit to screen and reset; Ctrl or Cmd with the wheel zooms; dragging pans. Nodes take focus and Enter or Space picks one. The Node & Edge Inspector on the right says what the graph file holds for a node (spec 0037's `inspectNode`) or an edge (its ends, verdict, round limit and exhausted target).
- `/runs`' own graph view (`GraphTopologySvg`, `graph-layout.ts`) is unchanged; `/harness`' gallery cards now open a graph on `/loops`.

### `/harness`: the control-plane map (`src/lib/control-plane.ts`, `src/components/harness/PlatformControlPlane.tsx`)

- `HarnessFlowAtlas`, its export and its styles are gone. `/harness` opens on **Platform architecture & control plane**, full width: a C4 container map in six lanes, left to right as a request travels. The lanes are:
  - clients: a browser, a phone, an agent's MCP client;
  - the edge: the ingress gateway, Keycloak;
  - the hub's services: central-hub-app, hub-mcp;
  - the runtime: loop-engine, OpenBao;
  - the stores: facts-db, the notebook;
  - where work runs or leaves: the agent boxes and their acpx worker on the jump host, GitHub, and the VPS behind its gated egress lane.
- Each card has its brand mark, its technology, whether the hub needs it (optional ones dashed) and its live count from the code or read that owns it (API operations, MCP tools, loop graphs, facts, notes, boxes). A count that could not be read says "not read".
- Each edge is a seam with its protocol on a pill; a seam that calls loop-engine says off while loop control is off.
- Hover or focus a part to light its seams; click it to pin it and open its details (role, technology, count, seams, link).
- Under the map, the **Runtime seams & API contract matrix** lists all sixteen seams with protocol, contract, auth, direction, gate, what it carries and its live state; picking a row lights its edge.
- The layout is fixed and proved: no two cards overlap, no pill covers a card or a pill, and no edge runs behind a card other than its own ends.
- No hostname is named; the jump host and the VPS are named by role (AGENTS.md rule 3).

### `/studio`: the dashboard and page builder (`src/lib/studio.ts`, `src/components/DashboardStudio.tsx`, `src/components/studio/StudioWidgets.tsx`)

- **Pages.** A workspace of pages in tabs: **Command Overview**, **Infra & Fleet Health** and **Research & Knowledge** start it. A page can be added (blank, or from any starter page or spec 0066 preset), renamed, deleted (never the last; at most `MAX_PAGES`) and switched. The workspace is kept under `central-hub-studio-v2`; a spec 0066 layout under `central-hub-studio-v1` becomes a page.
- **Nine new widgets**, in a categorised picker (Filters, Charts & KPIs, Tables & Feeds, Diagrams & Graphs, Live Hub Panels, Notes & Wireframes) with search:
  - **Slicer** (`slicer`): time window, status, evidence grade and agent pills, with options read from the data. It filters the page's table, bar chart, KPI sparkline, activity feed, fleet strip and mini graph (`applySlicer`).
  - **Drawing / Diagram** (`diagram`): a Mermaid-style flowchart source (`A --> B: label`), parsed and laid out as SVG by `parseDiagram` and `layoutDiagram`, with presets.
  - **Interactive Data Table** (`data_table`): sortable and searchable over Runs, Facts, Work Tasks or Agents.
  - **KPI + Sparkline** (`kpi_spark`): a count and its trend by day from the rows' own times, with its tone.
  - **Bar / Distribution Chart** (`bar_chart`): run status, evidence grade or verdicts.
  - **Live Agent Fleet Strip** (`fleet_strip`): the agents with their status, model and box.
  - **Mini Fact Graph** (`mini_graph`): the read facts as a small graph, linking to `/facts`.
  - **Recent Runs & Activity Feed** (`activity_feed`): the newest runs and verdicts.
  - **Markdown / Callout** (`markdown`): a note, runbook or alert tone. Every character is escaped before any tag is added.
- **Builder controls.**
  - Span `1 col`, `2 col`, `3 col`, `Full` (3, 6, 9 and 12 of 12 columns), and height S, M or L.
  - Move left or right, or drag to reorder; duplicate; delete.
  - **Edit** or **Preview**: Preview hides every tool, and the grid takes the full width.
  - Export the workspace as JSON (copy or download), and import JSON pasted or from a file, checked card by card with a plain error when refused. Spec 0066's Markdown brief stays.
- **Real data only.** The page passes what it reads on the server: the runs list, up to 80 facts, the task board, and the agents (the workbench's, else the agent sheets). A source that cannot be read is null, and its widget says so.

## Rules

- No new dependency; no hex colour, hostname, private network name or personal detail in a new file.
- The seam (spec 0001) is unchanged: every new read goes through `hub.ts`, and components touch no file or database.
- Nothing is invented: every count, bar, sparkline point and table row comes from the server's reads; a read that fails says so.
- At 1440x900 and 390x844 no page scrolls sideways; at 1440, 1920 and 2560 `main` reaches the window's right edge.

## Not in scope

- `/runs`' graph view and a run's page keep spec 0029's drawing.
- No graph today calls another graph. A sub-loop in this spec is a retry cycle or a judge panel inside one graph.
- The loop lab, the C4 levels diagram and the topology graph stay on `/harness`, under the new map.

## Acceptance criteria

1. **Screen-fit:** `tests/spec0076.test.ts` covers:
   - `main`, `main.wide` and the facts page with no px cap, and the fluid padding;
   - no page container capped at 1000px or more in any stylesheet;
   - `/notebook`'s `1fr` stage and compact rail;
   - the phone rules that keep wide drawings inside their boxes.

   `scripts/test_realdata_visual_harness.py` covers `evaluate_layout()` failing a capped `main`.
2. **`/loops` in the menu:** `tests/spec0076.test.ts`, `tests/nav.test.ts`, `tests/shell.test.ts`, `tests/spec0053.test.ts`, `tests/spec0050.test.ts` and `tests/spec0067.test.ts` cover Loops as its own Command link, its highlight, breadcrumb and search, the thirteen links and CI's count of seventeen.
3. **The loop graph renderer:** `tests/spec0076-loops.test.ts` covers, for every bundled graph:
   - no overlapping cards;
   - no pill on a pill or a card;
   - every full id fitting its card and drawn whole;
   - forward edges clear of cards;
   - frames containing their members, and `saga-compensate`'s retry-loop frame;
   - the filters' counts;
   - the same layout each time;
   - the `/loops` page's render.
4. **The control plane:** `tests/spec0076.test.ts` covers:
   - the six lanes and fourteen parts with the owners' counts and "not read" for an unread one;
   - the sixteen seams and their states with loop control off and on;
   - no card overlap, no pill on a card or a pill, and no edge behind a card;
   - the server render with the matrix;
   - `/harness` opening on it with the flow atlas, its export and its styles gone.

   `tests/spec0054.test.ts` and `tests/spec0066.test.ts` no longer expect the atlas. The gate needs `harness-control-plane` to start on a desktop's first screen.
5. **The studio:** `tests/spec0076-studio.test.ts` covers:
   - the nine new widget types rendered from fixture data;
   - `applySlicer` filtering runs, facts and agents;
   - the spans, reordering, duplicating and removing;
   - Preview hiding the tools;
   - adding, renaming, removing and migrating pages;
   - import and export round-trips and refusals;
   - the diagram parser;
   - Markdown escaping;
   - no hex colour.

   `tests/spec0066.test.ts` keeps spec 0066's presets and widgets as a subset.
6. **The checks:**
   - `python3 -I scripts/test_realdata_visual_harness.py`;
   - `python3 scripts/check_docs.py` and `python3 scripts/check-links.py`;
   - `npm run lint`, `npm test` and `npm run build` in `services/web`.

## Decision log

- 2026-12-07: `main` is fluid rather than capped at a larger number. Any cap leaves a band on some monitor; text keeps its own `ch` measure instead.
- 2026-12-07: `/loops` gets a new renderer rather than changing spec 0029's. `/runs`' graph view, a run's marks and its inspector are proved by many older tests; the explorer can change its geometry freely while they stay as they are.
- 2026-12-07: A "nested sub-loop" is a retry cycle or a judge panel. No bundled graph invokes another graph, and drawing one that does not exist would be invented.
- 2026-12-07: The control-plane map names the jump host and the VPS by role, not by hostname: this repository is public.
- 2026-12-07: The details rail sits beside the map only from 1800px. Below that the map takes the full width, so its text stays readable at 1440px.
