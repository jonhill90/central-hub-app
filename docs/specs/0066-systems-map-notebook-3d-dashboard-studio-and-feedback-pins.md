---
id: SPEC-0066
kind: spec
title: A Systems × Agents live map on /, the whole notebook in 3D on /notebook, a drag-and-drop dashboard studio and the top bar's visual feedback pins
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The owner's feedback of 2026-12-07 on spec 0064's real-data gate: the spinning hologram on /, the Loop orrery on /harness and the dot-globe on /notebook decorate and show no real interaction; show agents wired to the hub's systems instead, the whole notebook (every note and wikilink) in 3D, a studio to lay out a dashboard and hand it to an agent, and a way to point at anything in the app and leave a note"
done-evidence: "This spec's pull request, feat/spec0066-studio-notebook3d-pin"
supersedes: []
superseded-by:
---

# Spec 0066: the Systems × Agents map, the notebook in 3D, the dashboard studio and feedback pins

## Context

Spec 0064's real-data gate passed. Looking at its screenshots, the owner found three pictures that only decorate:

- the orbital hologram on `/`, which spec 0053 drew and spec 0063 made 3D;
- the Loop orrery on `/harness` (spec 0062, XR-M10);
- the dot-globe on `/notebook` (spec 0053's orbit card).

None of them shows an agent doing anything to a system. `/notebook`'s globe drew the fact graph's entities, not the notebook's notes.

The owner asked for four things:

- a map of the agents wired to the systems they use, lit by what the agents really did;
- every note of the notebook, and the links between them, in 3D;
- a studio to lay out a dashboard and hand the layout to an agent to build;
- a way to point at any element of any page and leave a note on it.

## Approach

### `/`: the Systems × Agents map

`src/lib/systems-map.ts` works out the map and `src/components/SystemsAgentsMap.tsx` draws it. It takes the hero's place in the Command Center's first grid. `HomeHero.tsx` and `HomeBrain3D.tsx` are deleted.

**Nodes.**
- The six agents the bundled loop graphs run as: Builder, Reviewer, Planner, Researcher, Operator and Synthesizer.
- The core services on the left: hub-mcp, loop-engine, facts-db and the Notebook.
- The outside world on the right: GitHub, the c1 Cluster, the VPS / Paperclip lane and OpenBao.

**Flows.** Each comes from the graphs or the platform's own wiring:
- loop-engine runs each agent's nodes; the count is the agent's nodes and loops.
- Each agent reads the hub through hub-mcp.
- An agent reaches a system when a graph it has a node in calls a tool bound to that system. A tool is a check, judge criteria, engine or delivery action, and `TOOL_SYSTEMS` binds it by its words. For example, `ready_pull_request` binds to GitHub, `infra_preflight` to c1 and `external_gate` to the VPS lane.
- The services' own wiring (`SYSTEM_LINKS`): hub-mcp to loop-engine and facts-db, and loop-engine to facts-db.

**Counts.**
- Read on the request: the loop graphs (loop-engine's list or the bundled ones), hub-mcp's tool count, the fact graph's facts and the notebook's notes.
- A count that cannot be read says "Unavailable", never 0.
- An outside system shows how many agents reach it.

**Pulses.**
- The page's activity events and the live stream (`useHubActivityStream`) name the system each event touched, by where it was read:
  - a run, step or task is loop-engine's;
  - a runtime fact is facts-db's;
  - a box event is c1's;
  - a note read is the Notebook's.
- They also name the acting agent, by its id or by the graph node it ran.
- An event from the last 15 minutes (`PULSE_WINDOW_MS`) pulses its system with a ring and a count badge. The flow from its agent animates in the accent colour.
- Older events are counted but do not pulse. With no event the status line says "Quiet. No agent touched a system in this read".

**Interaction.**
- Pointing at or focusing a node lights it, its flows and its neighbours, dims the rest, and says why each flow exists.
- Each system links to its page.
- facts-db, loop-engine and hub-mcp keep the linked-brushing keys (`facts`, `graphs`, `tools`), as do the runs-read and asks-waiting chips under the map.
- Under reduced motion nothing moves.

### `/harness`: no orrery

`LoopOrrery.tsx` is deleted, along with `orreryLayout`, the Bayer dither helpers and `nodeDegrees` in `harness-visuals.ts`, which only it used.

The loop lab keeps its graph picker, the amber pipeline beside the walkthrough, the tools-to-loops graph and the cooldown rings. The page keeps the flow atlas, the C4 diagram and the topology graph.

### `/notebook`: the whole vault in 3D

**The walk.** `vaultFiles()` in `notebook.ts` stays the only reader of the checkout. It walks the vault with the reader's own rules:
- dot-files and `.git`, `.obsidian`, `node_modules` and the other hidden folders are skipped;
- a symlink is followed only when its real path stays inside the root;
- paths are read in order, at most `VAULT_MAX_FILES` (2,500) notes and the first `VAULT_MAX_BYTES` (64 KiB) of each;
- `truncated` says when more exist.

**The parse.** `src/lib/notebook-graph.ts` is pure.
- A note's label is its front matter's title, else its first heading, else its file name. Its folder is its top-level folder. Its tags come from its front matter.
- An edge is a `[[wikilink]]`. It may be `[[target]]`, `[[target|alias]]`, `[[target#heading]]` or `[[folder/target]]`, resolved by path, then file name, then title, case-insensitively, as the note reader resolves one. A relative markdown link to a `.md` note is an edge too.
- Links inside code fences or spans are not links. A web link, a link to itself and a link out of the root are left out.
- A link to no note is counted (`unresolved`), not drawn. Two notes linked twice are one edge.

**The API.**
- `hub.ts` gains `notebook.graph()`. Locally it composes the two modules; over HTTP it calls the new route.
- `GET /api/v1/notebook/graph` answers `{nodes, edges, folders, unresolved, truncated}`, or `503` with the reason when the notebook is closed or not connected. It sits behind the same sign-in and open-data rule as `/api/v1/notebook`.
- It is in `openapi/hub-api.yaml` (`NotebookGraph`) and `api-surface.ts`, so `/harness` counts 99 operations.

**The drawing.** `src/components/NotebookGraph3D.tsx` uses the WebGL 1 engine `/facts` uses (`webgl-graph-3d.ts`: `Layout3D`, `Graph3DRenderer`). Its pure half is `src/lib/notebook-graph-3d.ts`.
- Each top-level folder is a cluster round its own anchor, in its own colour slot (`FOLDER_TONES`, theme tokens only).
- Folder chips filter folders in and out.
- A search box lists the matching notes and flies the camera to the one picked, or to the first on Enter.
- Pointing at a note lights it and its neighbours and labels them. A click picks it, and a card names its folder, path, links and tags with **Open note**. A double-click opens the note.
- The busiest notes are labelled, and no two labels overlap.
- Drag turns the view and the wheel zooms. When idle, the camera turns slowly.
- Under reduced motion the layout settles before the first frame.
- `window.__NOTEBOOK_GRAPH_STATE__` tells the gate what was drawn.

**The page.**
- `/notebook` has two views, as links: `/notebook` (the 3D graph) and `/notebook?view=folders`.
- With no notebook connected, the graph's place says so in one line, with the reason. Nothing is drawn from elsewhere.
- `NotebookOrbitCard.tsx` and `notebook-orbit.ts` are deleted. The page still reads the fact graph's runtime facts for its notes-read deck.

### `/studio`: the dashboard studio

`/studio` is in the side menu under Build and is a wide page. `src/app/studio/page.tsx` reads what the Command Center reads:
- the runs and asks;
- the fact graph's counts;
- the workbench;
- the loop graphs;
- the notebook's state and top folders;
- the agents' activity.

`src/components/DashboardStudio.tsx` draws the studio. `src/lib/studio.ts` is its pure half.

**Presets.** Five starting points borrow their density from well-known dashboards:
- *Command Ops* (Grafana Night): dense telemetry and live runs.
- *Focus Desk* (Linear): asks and the agents on them first.
- *SRE Systems* (Datadog): the systems map, C4 and guardrails.
- *Morning Briefing*: overnight, notebook and facts.
- *Blank Canvas*.

**Widgets.** Eleven live widgets draw only what the page read and the live stream, with the components their own pages use:
- Systems × Agents Map, Live Runs & Night Shift, Asks & Escalations, Key Metrics Strip, Milestone & Overnight;
- Fact Graph Summary, Notebook Vault Summary, Agent Fleet Status, C4 Architecture, Loop Topology, Guardrails & Spend.

The twelfth is the **Custom Wireframe / Prompt Box**, a blank dashed card the person titles and writes instructions in.

**The grid.**
- It has 12 columns. A card is 3, 4, 6, 8 or 12 columns wide and S, M or L tall (180, 320 or 460 px).
- A palette item is added with **+ Add**, or dragged onto the grid before a card or at the end (HTML5 drag and drop).
- A card is dragged by its grip, or moved with its arrow buttons. Width and height buttons resize it; it can also be duplicated or deleted. **Undo** reverses a preset switch or a delete.
- A layout holds at most 40 cards.

**Saving.**
- The layout is kept in `localStorage` under `central-hub-studio-v1`.
- `parseLayout` checks it when read back. An unknown widget is dropped; a width or height off the scale takes the widget's default; titles (80) and prompts (2,000) are cut; control characters are removed.

**Export layout brief.**
- It gives Markdown: the grid row by row, each live widget with its data source, and every prompt box's instructions, with the layout's JSON at the end.
- It can be copied, or downloaded as `.md` or `.json`.

### The top bar's Pin mode

`src/components/PinFeedbackOverlay.tsx` sits beside the theme toggle in the shell, so it is on every page. `src/lib/feedback-pins.ts` is its pure half.

**Pinning.**
- **Pin** turns Pin mode on. Hovering any element outlines its box (dashed, in the accent) with a label: route · test id, or section heading, or tag.
- A click opens a popover by the click: a one-line note and a severity (Fix, Replace, Remove, Idea).
- Saving leaves a numbered badge on that spot. The spot is the element's selector and the click's place inside its box, or the page point when the element is gone.
- While Pin mode is on, the page's own clicks are held. Escape or the button leaves it.

**The drawer.**
- It lists every pin of every page, by route, and can jump to or delete each.
- **Copy Feedback Brief (Markdown)** groups the pins by route, each with its number, severity, note and element.
- **Download JSON** saves every pin.

**Storage.**
- Pins are kept in `localStorage` under `central-hub-pins-v1` and checked when read back. An unknown severity, a route that is not a path, or a note over 280 characters is dropped or cut. At most 200 pins are kept.
- Nothing is sent anywhere.

### The real-data gate

`scripts/realdata_visual_harness.py`:
- adds `/studio` to `ROUTES` (22);
- drops `/` from `WEBGL_ROUTES`, since the map is SVG;
- adds `spec0066_checks`. `assert_spec0066_pass` is part of `gate_pass`.

The checks:
- every page has the top bar's Pin toggle;
- `/` shows `home-systems-map` on a desktop's first screen, with 6 agents, 8 systems and their flows;
- `/studio` shows its palette and grid on a desktop's first screen, with at least one card;
- `/notebook` shows its graph card.

With the new `--notebook-dir`, the gate gives the web app `HUB_NOTEBOOK_DIR` (read-only). The vault must then be drawn by WebGL, lit (`NOTEBOOK_MIN_LIT`) and with no NaN position. Without it, `/notebook` must show its empty state. The manifest's `notebook_connected` says which. The path is never written out.

The driver reads the new state (`__NOTEBOOK_GRAPH_STATE__`, waiting for the layout to settle) and no longer reads `__HOME_BRAIN_STATE__`.

`docs/reference/images/build.py` counts 14 pages; its overview drawing is regenerated.

## Rules

- No new package. The studio uses HTML5 drag and drop and CSS grid. The 3D graph uses the existing WebGL 1 engine.
- No hex colour outside `tokens.css`. The new styles keep the slate rules: radii through `--radius`, the accent only in `motion.css`'s live and pin styles, and animations reusing the `hub-*` keyframes.
- `notebook.ts` stays the only reader of the notebook checkout. `notebook-graph.ts` parses what it is handed, and only `hub.ts` imports either.
- Nothing is made up. A count that cannot be read says so; the map pulses only on read events; the notebook graph draws only the vault's own notes and links.
- The studio's layout and the pins stay in the browser. Neither is sent anywhere.

## Not in scope

- **Live topologies for the map's flows.** The map derives its flows from the bundled graphs. The live list gives the count, but its topologies would cost one read per graph on every visit to `/`.
- **Sharing a studio layout or a pin set between browsers.** The export and the JSON download are the hand-off.
- **Label collision across the whole vault.** The 3D graph labels its busiest notes, the focus and its neighbours; the rest show on hover.

## Acceptance criteria

1. **The map:** `services/web/tests/spec0066.test.ts`:
   - six agents and eight systems, with their flows and live counts, and "Unavailable" for an unread count;
   - every box inside the drawing, none overlapping;
   - each event's system and agent;
   - replayed on `tests/fixtures/recorded/loop-engine-runs.json`: live within 15 minutes, counted but still a day later, quiet with none.
   `tests/spec0062-home-runs.test.ts` and `tests/command-center.test.ts` cover its place in the first grid.
2. **The vault graph:** `spec0066.test.ts` on a temporary multi-folder vault:
   - wikilinks with aliases, headings and folders, relative links, code, hidden folders and a symlink out of the root;
   - nodes, folders, tags, edges and unresolved links;
   - closed and not connected;
   - the route's schema and its `503`;
   - the bounds;
   - the 3D layout of 2,500 notes with no NaN;
   - `/notebook`'s two views and its empty state.
   Also `contract/notebook.test.ts`, `contract/openapi.test.ts` and `tests/harness.test.ts` (99 operations).
3. **The studio:** `spec0066.test.ts`:
   - five presets and twelve widgets;
   - add, move, nudge, resize, retitle, duplicate, delete and the card cap;
   - checking a stored layout;
   - the exported brief;
   - the server markup of `/studio`;
   - the menu entry.
4. **The pins:** `spec0066.test.ts`:
   - naming an element;
   - numbering, deleting and checking stored pins;
   - the brief and JSON;
   - the toggle beside the theme toggle in the shell, with no network call.
5. **What was taken out:** `spec0066.test.ts`, `tests/spec0062-harness-agents.test.ts`, `tests/spec0053.test.ts` and `tests/spec0063.test.ts`:
   - the deleted files;
   - no orrery on `/harness`, with its other parts kept;
   - no `.hh-`, `.nbo` or orrery styles.
6. **The gate:**
   - `scripts/test_realdata_visual_harness.py` (`Spec0066`);
   - a gate run of the notebook's export with `gate_pass`, `ui_layout_pass` and `assert_spec0066_pass` true;
   - the PNGs of `/`, `/harness`, `/notebook`, `/studio` and `/facts` in dark and light.

## Decision log

- 2026-12-07: The map's flows come from the loop graphs' own tool names, bound to systems by their words, rather than from a hand-drawn diagram. A new graph that calls a GitHub or infrastructure tool then lights its agent's flow without a change here.
- 2026-12-07: The vault walk lives in `notebook.ts` and the parser in its own pure module, so the seam test's rule that one module reads the checkout holds. `hub.ts` composes them.
- 2026-12-07: `/notebook`'s views are links (`?view=folders`), not client state, so a view has an address and the page works with no script.
- 2026-12-07: The studio's and the pins' state stays in `localStorage`. They are a person's own drafts for an agent, not shared data, and need no API or table.
