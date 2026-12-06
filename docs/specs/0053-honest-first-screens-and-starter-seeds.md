---
id: SPEC-0053
kind: spec
title: Honest first screens on an empty workbench, the bundled loop graphs drawn for every visitor, and an explicit, idempotent starter seed
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner's Wave 2 brief, 2026-12-06: with loop.* empty on c1, the default pages showed dead text (Nothing here. in every /work column, No run yet., 0 runs. and No run matches yet. together, None to show.) and hid the loop catalog from anyone not an admin; make every first screen visual and honest with zero workbench rows, one breadcrumb and one h1 with its icon per page, a 1440px column for graph and board pages, the 16 bundled graphs drawn on /harness, /loops highlighted in the menu, and a starter seed that is explicit, idempotent and holds no secret; no new dependency, and spec 0051's gate with zero loop rows still passing"
done-evidence: "This spec's pull request, feat/wave2-spec0053-honest-first-screens"
supersedes: []
superseded-by:
---

# Spec 0053: honest first screens and an explicit starter seed

## Context

On the live cluster, schema `loop` holds no workbench row: no run, no task, no workbench agent, no template. [Spec 0051](0051-real-data-visual-verification-harness.md)'s harness photographs that state on purpose (its gate needs `loop_rows == 0`). On that empty workbench the default pages said very little:

- **`/`:** KPI tiles and a bare **"No run yet."** under Run board.
- **`/runs` and `/loops`:** **"0 runs."** and **"No run matches yet."** together. The view switcher vanished, because `RunsCockpit` rendered only with a run. The Loop Definitions catalog came only from an admin's start form or the graph view, so anyone else saw none of the 16 graphs.
- **`/loops`:** no menu item was highlighted.
- **`/work`:** six columns, each saying **"Nothing here."**.
- **`/harness`:** **"None to show."** under Loop graphs whenever loop control was off.
- **`/agents`:** a "No workbench agent yet" box and nothing to look at.
- **`/agents/<id>`:** the name twice, once as the page's h1 and again in a monogram hero.
- **`/systems`, `/areas/<id>`, `/rooms/<id>`, `/notebook`:** a breadcrumb of their own under the shell's, and an h1 with no icon or one sitting on the text's baseline.
- **`/systems`:** tables only, or "Not connected.".
- **`/areas/<id>`:** an empty grid when the area had no room.

The fix is in what each first screen draws, not in the data. This spec writes nothing on a page read and nothing at start-up. The one way to fill the workbench is a command an admin runs.

## Approach

```mermaid
flowchart LR
  subgraph Web["services/web: every default page, zero loop rows"]
    E["EmptyStateVisual<br/>picture, heading, one line, action"]
    H["/ : HomeHero orbit from real counts<br/>+ night-shift preview"]
    R["/runs, /loops: RunsCockpit always,<br/>catalog for every visitor"]
    W["/work: one empty-board panel"]
    A["/agents: starter blueprints"]
    X["/harness: 16 graph thumbnails"]
  end
  G["services/loop-engine/graphs/*.json"] -- "scripts/sync_bundled_graphs.py<br/>(CI --check)" --> B["web: src/lib/bundled-graphs.json"]
  B --> R
  B --> X
  S["loop-engine seed-starter<br/>(an admin runs it; ON CONFLICT DO NOTHING)"] --> L[("schema loop")]
  L -. "once seeded, the same pages<br/>draw the real rows" .-> Web
```

### One head, one breadcrumb, a wide column (`src/lib/nav.ts`, `src/components/Shell.tsx`, `src/styles/app.css`)

- **Page heads:** every top page opens with `.wb-page-head`, an h1 with its lucide icon, and `main h1:has(> svg)` puts the icon on the text's centre line. The pages: `/`, `/runs`, `/harness`, `/systems`, `/notebook`, `/notebook/search`, `/profile`, `/runs/<id>`, `/areas/<id>` and `/rooms/<id>`.
- **One breadcrumb:** the shell's top-bar trail is the only one. The page-level `Hub / …` lines on those pages and on `/agents/<id>` are gone. `/notebook/<path>` keeps its folder trail, which the shell's last segment alone cannot show.
- **`/loops`:** `currentLink` maps `/loops` to the Loops link through `ALIASES`, so the menu marks it current and the breadcrumb reads `Central Hub / Loops`.
- **The wide column:** `widePage()` gives `main` the class `wide` (`max-width: 1440px`) on `/`, `/facts`, `/agents`, `/runs`, `/loops`, `/work`, `/harness` and `/systems`, and their sub-pages. Reading pages keep 1180px.

### The shared empty state (`src/components/EmptyStateVisual.tsx`)

One component draws every empty state:

- an inline SVG picture (`runs`, `board`, `agents`, `rack`, `branch`, `graph`, `notebook`, `templates`), decoration only;
- a heading;
- one plain line that says why the place is empty;
- an action, if there is one.

It has no hook, so server pages and client components both use it. It replaces:

- **Home:** "No run yet." under Run board.
- **`/runs`:** "0 runs." with "No run matches yet.".
- **`/work`:** the six "Nothing here." columns.
- **`/harness`:** "None to show.".
- **The Coordination Graph:** "No workbench agents yet.".
- **`/systems`:** the bare "Not connected.".
- **`/areas/<id>`:** the empty grid.
- **`/rooms/<id>`:** "Nothing listed.".

### Route by route

- **`/` (`CommandCenter.tsx`, `HomeHero.tsx`, `NightShiftPreview.tsx`):**
  - **The hero:** the first screen opens on an orbital "hologram pedestal". Its centre is the fact count; its three rings are the loop graphs, hub-mcp's 29 tools and the entities, one dot each (at most 64 a ring).
  - **Live counts:** each count is read on the request: `facts.stats()`, loop-engine's graph list (or else the bundled list) and `HUB_MCP_TOOL_COUNT`. A count that cannot be read is a dashed, empty ring and says "Unavailable", never 0.
  - **Actions:** **Start a run** and **Explore facts**.
  - **An empty run board:** a "No run yet: the night shift is idle" panel with a ghost 3×3 night-shift grid, `0/9 · idle · ready`.
- **`/runs` and `/loops` (`app/runs/page.tsx`, `RunsCockpit.tsx`, `GraphCatalog.tsx`):**
  - **Always the cockpit:** `RunsCockpit` renders whenever the runs can be read, so its view switcher never vanishes.
  - **No run:** its empty state replaces the old pair of lines. A status filter with no match says "No run matches this filter".
  - **The catalog for everyone:** Loop Definitions shows to any visitor. It lists loop-engine's own list when the page has it, else the bundled graphs, under a **bundled with this build** pill.
  - **The graph view:** with loop control off it draws a bundled topology instead of "Read-only mode.".
- **`/work` (`WorkBoardClient.tsx`):**
  - **No task:** one panel: "No task yet", ghost lanes for the six statuses, the night-shift strip and **New Task**.
  - **The first task:** brings the full Kanban columns back. A lane that a filter empties says "None match the filter".
- **`/harness` (`LoopGraphGallery.tsx`, `GraphThumb.tsx`):** the Loop graphs group is a gallery of every graph. Each card has a small drawing from the same `layoutGraph` the full view uses, its id, its node, edge and panel counts, its rounds, its operational or delivery badge and its description, and links to its full drawing. With loop control off the tile reads `16 bundled; loop control off / not connected`, never "Unavailable".
- **`/agents` (`StarterBlueprints.tsx`, `RolePictogram.tsx`, `src/lib/starter-blueprints.ts`):**
  - **When it shows:** while the workbench has no agent, or cannot be read.
  - **The cards:** the editor area shows the starter planner, reviewer and builder as dashed blueprint cards. Each has a role pictogram, a role badge, its skills and tools as chips, the graphs it runs in, and **Starter blueprint · not yet activated**.
  - **The roster:** lists them under "Starter blueprints".
  - **Nothing is written:** the action is **New Agent**, or the seed command below.
- **`/agents/<id>` (`AgentCharacterView.tsx`):** `AgentIdentity` is the page's only h1. It shows:
  - the role pictogram;
  - a role pill and a **sheet · meant to be** status pill;
  - the purpose;
  - capability tags: the sheet's skills and tools, else its defined sections;
  - spec 0030's revision, owner, coverage and sha256 chips.

  The monogram hero and the page's own h1 are gone.
- **`/systems` (`app/systems/page.tsx`):**
  - **With a Proxmox snapshot:** a rack per node, with a tile for the node and for each guest. Each tile has an LED, a type badge, and CPU, RAM and disk bars. A bar is hatched when its value is unknown and amber from 85%. The tables are kept under **Every row as a table**.
  - **Without one:** a dashed rack, **Awaiting live host probe**, and the reason.
- **`/areas/<id>`, `/rooms/<id>`:** "No room in this area yet" and "Not connected to another room yet", each with its picture.
- **`/connect/guardrails` (`GuardrailVisuals.tsx`):**
  - **The spend gauge:** today's spend as an SVG ring against the sum of the agents' daily USD caps. It is dashed and says "no daily cap set" or "usage not read" when either side is unknown.
  - **The policy gate:** a pictogram: call → deny-all gate → allowed or refused.
- **`/notebook` (`NotebookOrbitCard.tsx`, `src/lib/notebook-orbit.ts`):**
  - **The orbit card:** the fact graph's entities as dots on a golden-angle sphere (plain SVG), coloured by kind. Beside it are the live counts by kind and the most used predicates, read through the graph view's own read (`queryGraph`).
  - **No notebook checkout:** the card still shows, above an illustrated empty state.
  - **Profile:** `/profile` gets the same page head.

### The bundled graphs (`scripts/sync_bundled_graphs.py`, `src/lib/bundled-graphs.json`)

- **What it copies:** the web app never reads loop-engine's files (AGENTS.md rule 9). So `sync_bundled_graphs.py` writes the web app's own copy of `services/loop-engine/graphs/*.json`. Each graph keeps only the fields loop-engine's `GET /graphs/<name>` answers: id, format, description, entry, nodes, panels, edges and a model alias. It never copies a connection.
- **Kept in step:** CI's docs job runs `--check`.
- **Trusted no more than a live answer:** `tests/spec0053.test.ts` passes every entry through `graphTopology()`, the check a live answer passes.
- **Client-safe:** `src/lib/bundled-graphs.ts` imports types only, so the client components that draw it stay free of loop-control's server reads.

### The starter seed (`services/loop-engine/src/loop_engine/starter_seed.py`)

`python -m loop_engine seed-starter (--db FILE | --pg-dsn-env [VAR]) [--json] [--dry-run]` writes these sourced, non-secret rows:

| Table | Rows |
|---|---|
| `box_templates` | `python-research`, `node-web-builder`, `ops-readonly`: public images pinned by digest (the Box Builder's presets) and https allowlists of named public hosts or loop-engine only |
| `skill_sources` | the `jonhill90/skills` git marketplace, at the commit `skills_catalog.json` pins |
| `workbench_agents` | `planner`, `reviewer`, `builder`, as drafts with no model |
| `workbench_providers` | `anthropic-acpx`, `openai-acpx` (keyless subscription harnesses) and `ollama-local` (loopback), all disabled, no `secret_ref` and no `key_hint` |
| `scheduled_triggers` | one `scheduled-eval-loop.json` trigger, off (`enabled` false, `next_run_at` NULL), its payload `{"inputs": {}, "dry_run": true}` |
| `work_tasks` | four starter plan tasks, each citing the document it comes from |

- **Checked first:** every row passes its store's own rules and the key-shape refusers before it is written.
- **Idempotent:** every insert is `INSERT … ON CONFLICT DO NOTHING`, in one transaction, so a second run writes nothing and the counts stay the same. A row an admin has since changed is left as it is.
- **The trail:** a row the seed did write gets one `created` entry, actor `starter-seed`, on the change trail or the board's events.
- **Never automatic:** nothing calls it on its own: not `migrate`, not `serve`'s start, not a page. Spec 0051's gate keeps `loop_rows == 0`.
- **The web app's copy:** `src/lib/starter-blueprints.ts` writes out the same three agents for the blueprints. `scripts/test_spec0053_copies.py` holds the two to the same ids, skills and tools.

### Non-goals

- **The animation catalogue's live patterns:** verb tags, the terminal agent tree's travelling dot, the verdict sorter's particles and the holo card are a later wave. The night-shift grid here is a still preview.
- **Writing on read:** a page never seeds. The blueprints and the bundled graphs are pictures of what the seed and loop-engine provide.
- **An API change:** `openapi/hub-api.yaml` is unchanged; every number comes from a read the pages already made.
- **A new dependency:** React, TypeScript, CSS and SVG in the web app; the Python standard library (and the existing `pg` extra) in loop-engine.

## Acceptance criteria

### Automated

In `services/web/tests/spec0053.test.ts` unless named otherwise:

1. **The empty state:**
   - `draws a picture, a heading, one line and its action`;
   - `replaces every bare dead-text empty state in the app`.
2. **Heads, breadcrumbs, the wide column and `/loops`:**
   - `/loops highlights Loops and its breadcrumb is Central Hub / Loops`;
   - `the graph, board and cockpit pages use main.wide; reading pages keep 1180px`;
   - `no page draws a breadcrumb of its own where the shell has one, and every top page has an h1 with its icon`.
3. **The bundled graphs:**
   - `are all sixteen, each a valid drawing that passes the live answer's own check`;
   - `stand in only when loop-engine's list cannot be read`;
   - `the gallery draws every graph as a thumbnail with its counts, never "None to show."`;
   - in `scripts/test_spec0053_copies.py`: `test_the_web_copy_is_the_graphs` and `test_sixteen_graphs_and_no_connection`.
4. **Home:**
   - `draws one ring per real count, at most 64 dots a ring, and "Unavailable" for a count it could not read`;
   - in `tests/command-center.test.ts`, `says all clear with no ask waiting, and not connected when the runs cannot be read`: the empty run board's illustrated state and idle night-shift grid.
5. **`/runs`:**
   - in `tests/runs-page.test.ts`, `shows the not-connected, unmigrated, refused, broken and empty states`: the cockpit and its view switcher with no run, no "0 runs.", and Loop Definitions (16);
   - in `tests/runs-cockpit.test.ts`, `says why there is no drawing while loop control is off, reading no cookie`: the bundled drawing.
6. **`/work`:** `is one illustrated panel with ghost lanes, the night-shift strip and New Task, not six "Nothing here." columns`.
7. **`/agents`:**
   - `are planner, reviewer and builder, each a ghost card marked not yet activated, with its role and capabilities`;
   - `a role is read from an agent's words`;
   - in `tests/workbench-ui.test.ts`, the empty and not-connected roster showing `data-starter-blueprints="3"`;
   - in `scripts/test_spec0053_copies.py`, `test_the_web_blueprints_are_the_seeds_agents`.
8. **`/agents/<id>`:** `has one h1, the identity header's, with a role pictogram, capability tags and a status pill, and no page breadcrumb`.
9. **`/harness`:** in `tests/harness.test.ts`, `the page says loop control is off with no call, and still lists the API, agents and rooms`, now with 16 thumbnails and `16 bundled`.
10. **`/areas` and `/systems`:**
    - `an area with no room says so with a picture instead of a blank grid`;
    - `/systems with no snapshot is a dashed rack awaiting the live host probe`.
11. **`/notebook` and the guardrails:**
    - `counts entities by their own kind and facts by predicate, one dot each up to the cap`;
    - `the gauge shows a share only when both the spend and a cap are known`.
12. **The starter seed,** in `services/loop-engine/tests/test_spec0053_starter_seed.py`:
    - `test_the_starter_rows_are_the_ones_the_spec_names_and_hold_no_key`;
    - `test_sqlite_twice_writes_each_row_once` and `test_pg_twice_writes_each_row_once_and_passes_every_check` (PostgreSQL 16: the same counts after two runs, the second writing none);
    - `test_a_dry_run_writes_nothing` and `test_pg_dry_run_writes_nothing`;
    - `test_a_row_an_admin_changed_is_left_as_it_is`;
    - `test_migrate_alone_seeds_nothing` (the empty workbench the gate relies on);
    - `test_pg_without_the_schema_is_refused`;
    - `test_the_cli_exit_codes`;
    - `test_nothing_but_the_command_calls_the_seed`.
13. **The theme's rules still hold:** `tests/slate.test.ts`'s radius and `--accent` rules, and `tests/seam.test.ts`'s data seam.

### Manual

1. **The real-data gate:**
   - **How:** [run the real-data visual harness](../runbooks/run-the-real-data-visual-harness.md) with `--mode gate` against the notebook's `facts-graph.sql`, on a clean commit.
   - **Expect:** exit 0, `gate_pass` true, `loop_rows` 0, every route signed in with status 200 and no console or page error, and spec 0052's `/facts` numbers unchanged.
2. **The first screens:** in the harness's `desktop-dark` PNGs:
   - `/` shows the hero above the fold;
   - `/runs` and `/loops` show the cockpit's empty state and Loop Definitions (16);
   - `/work` shows one empty-board panel;
   - `/agents` shows three blueprint cards;
   - `/harness` shows 16 thumbnails;
   - none shows "Nothing here.", "No run yet.", "0 runs." or "None to show.".
3. **The seed, twice:** run `loop-engine seed-starter --pg-dsn-env` twice against a throwaway database. The second run reports 0 inserted in every table, and the first screens then draw the seeded rows.
