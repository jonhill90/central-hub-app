---
id: SPEC-0064
kind: spec
title: Two overlap fixes, the holo card held still, a C4 diagram and topology graph on /harness, a unified diff preview, the overnight strip, recorded-event tests and wider real-data gate coverage
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The owner's brief of 2026-12-07 after spec 0063's real-data gate (935a433): reviewers caught text overlapping on /agents/builder's stat sheet and on /connect/guardrails' gauge; close XR-HOLO-CARD, XR-MI6, XR-M24, XR-M42 and XR-MILESTONE-OVERNIGHT, replay the remaining XR components on recorded events, and photograph the routes and views the gate still missed"
done-evidence: "This spec's pull request, feat/spec0064-visual-polish-xr-and-gate"
supersedes: []
superseded-by:
---

# Spec 0064: visual polish, the C4 diagram, the diff preview and wider gate coverage

## Context

Spec 0063's real-data gate passed, but its screenshots showed two overlaps:

- **`/agents/builder`.** The stat sheet put two stats on one line. The label `VERIFICATION RATE` ran over the value `26/32`.
- **`/connect/guardrails`.** In the spend gauge, `Not reported` (12 px, about 74 units wide) ran over the dashes of a ring that is about 75 units across inside. The `deny-all gate` label also touched the top of the shield.

Five X-research items were still open:

- XR-HOLO-CARD: the holo card's reduced motion;
- XR-MI6: an architecture diagram;
- XR-M24: a turn's real diff;
- XR-M42: a large topology graph;
- XR-MILESTONE-OVERNIGHT: Changed overnight on the first screen.

Some XR components had never been replayed on what loop-engine really emitted. The gate also missed five routes, the Fibonacci Brain view and a run's own page.

## Approach

### The two overlaps

- **The stat sheet.** `app.css` gives every `dl` `grid-template-columns: 120px 1fr`. The stat sheet's `dl.xr-stat20` inherited it, so its row `div`s flowed two to a line. `.xr-stat20` now sets one column (`minmax(0, 1fr)`), and each row's middle column is `minmax(0, 1fr)`.
- **The gauge.** `gaugeLabel` (`GuardrailVisuals.tsx`) chooses the label's lines, font size and baselines:
  - A label over 8 characters with a space breaks onto two lines (`Not` / `reported`).
  - The font then steps down from 12 to 8 until each line, centred, fits inside the ring's inner chord at its own height with 3 units to spare. It measures a glyph as 0.62 em.
  - The share's line goes under the label.
  - The font size is an inline style, because the `.sg-n` rule's `font` shorthand would override an SVG attribute.
- **The policy gate.** Its viewBox starts 4 units higher, and its label sits 6 units above the shield.

### XR-HOLO-CARD

`holoSheen` and `holoRest` (`HoloAgentCard.tsx`) are the card's pointer handlers. Under reduced motion (the system's setting or `/profile`'s switch, through `useReducedMotion`) they write nothing, so `--mx` and `--my` keep their values and the sheen does not move. Before, only its transition was dropped.

### XR-M24: the unified diff preview

- **The PostgreSQL reader.** `runs-pg.ts` reads a run's `changed_files_json` (through `to_jsonb`, so an older schema reads as none). From a step's output it reads only two keys, never the rest: `diff`, a unified diff a worker left as text (its first 12,000 characters, `DIFF_MAX`), and `changed_files`, as the CLI builder records them.
- **The run reader.** `runs.ts` passes them on as `changed_files` on the run and `diff` and `changed_files` on the step. `pathList` caps the lists at 200 paths, each under 500 characters.
- **The parser.** `parseUnifiedDiff` (`harness-visuals.ts`) splits git's or `diff -u`'s text into files, hunks and signed lines. It follows each hunk header's line counts, so a removed line that begins with `-- ` stays content. It keeps 8 files and 120 lines in all, and counts what it drops.
- **The turn.** The diff is the turn's own step's, or else the newest step in the run that left one, named by its node (`diffNode`).
- **The turn card.** `DiffPreview` draws each file's hunks: added lines on `--accent-soft`, removed lines on `--danger-bg`. With paths but no hunk, it lists the paths and says no step left its diff. With neither, it says no diff was recorded.
- **Which run.** The newest run of a graph with the agent's node may never have reached that node. On the recording, hook-loop's run never reaches a builder node. `turnRuns` gives the newest 4 such runs, and the page reads them in turn until one holds the agent's turn.

### XR-MILESTONE-OVERNIGHT

`ChangedOvernightStrip` is the overnight digest as one row:

- the five counts, each a link to its page;
- the newest change, or "Quiet overnight".

It sits in the Command Center's top grid, in a new `ov` area under the milestone track. At 1440 by 900 the hero, the night shift, the asks, the milestone track and the strip are all above the fold. Below 1180 px the strip wraps. The full digest stays further down the page.

### XR-MI6: the C4 diagram on `/harness`

`C4ArchitectureDiagram.tsx` is a deterministic SVG with three levels, switched by `aria-pressed` buttons:

- **Context.** A person in a browser, an agent (an MCP client), Central Hub and its neighbours.
- **Containers.**
  - Central Hub's four containers: `central-hub-app`, `hub-mcp` with its tool count (`HUB_MCP_TOOL_COUNT`, 29, of which 11 are admin-gated), `loop-engine` with its graph count (`BUNDLED_GRAPHS.length`, 19), and `facts-db` (PostgreSQL 16).
  - Outside Central Hub: Keycloak (OIDC), OpenBao, GitHub, and the gated VPS lane (vps-egress), drawn dashed while it is off.
- **Components.** Each container's parts.

Interaction:

- Hovering or focusing a box lights it and its relationships, dims the rest, and says what it is.
- Picking the system or a container zooms in.

`c4Model` and `c4Routes` are pure. Tests check that no two boxes overlap, every box is inside the viewBox, no line crosses a box it does not join, and no label covers a box or another label.

### XR-M42: the loop topology graph on `/harness`

`loop-topology.ts` builds the graph from the bundled loop graphs:

- **Nodes.** The 19 loops, the 6 agents their nodes run as, and 93 tools. A tool is a name a node really references: a script's `check`, a judge's `criteria`, a branch's `engine` or a delivery's `action`.
- **Edges.** 148 in all: loop to agent, loop to tool, and agent to tool.
- **Layout.** A 320-tick force simulation, seeded from the node ids (`seedOf` and `rng`), with positions rounded so the server and the browser agree.

`LoopTopologyGraph.tsx` draws it:

- Drag a node to pin it; double-click or Enter releases it. Drag the background to pan, and use the wheel or a pinch to zoom.
- Hovering or focusing a node lights it and its neighbours. The arrow keys move a focused node.
- Under reduced motion nothing animates.

### Recorded-event tests

`tests/spec0064.test.ts` replays `tests/fixtures/recorded/loop-engine-runs.json` (spec 0062's recording) through the pages' own normalizers:

- **3D stage (XR-T01, H12, H45).**
  - `stageAnimates`, the stage's own rule, is true for the recording's verb tags, orbs, link pulses and comets, false under reduced motion, and false with no event.
  - The real painters draw the tags (`AGENT / VERB`), orbs and pulses at 3D-projected points on the stage.
  - The comets' heads move between two times, and stand still under reduced motion.
- **Hand-offs, pick-ups and the trace.** The hand-off flow (H15), the task pick-up strip (H27) and the entropy trace (H49) draw the recording, not their idle state.
- **Agent page (T10, M24, H26).**
  - Builder's turn comes from the newest run that reached a builder node.
  - With git's own diff (made by `git diff --no-index` in the test) on the build step, the turn card draws its hunks with `+` and `-` tinted. With none it says so.
  - The stat sheet has five rows, and the agents' cursors are lit.
- **Agents at work.** At least one bot head floats, and the float's keyframe moves it a non-zero distance.

The recording has no contradiction and no search node, so XR-H47's contradiction arc and the search fan are checked to stay dark rather than be made up.

### The real-data gate

- **Routes.** `scripts/realdata_visual_harness.py` drives 21 routes, adding `/chat`, `/connect/identity`, `/connect/extensions` and `/notebook/search`. UI-LAYOUT (one breadcrumb, one flex `h1`) holds on all of them.
- **`/` first screen.** It must also show `home-changed-overnight`.
- **The brain view.** `/facts` is photographed once more after one click on the Fibonacci Brain switch (`<viewport>-facts-brain.png`). This is the run's only click. `assert_brain_pass` needs:
  - `[data-graph-mode="brain"]`;
  - the switch pressed;
  - the 2D stage drawn and lit.
- **The recorded-run phase.**
  - It starts only after every empty-workbench page is driven and schema `loop`'s rows are counted. `loop_rows` and `loop_workbench_empty` are those counts.
  - The harness then starts one real dry run of `pr-review-loop.json` through `serve`'s own `POST /runs` (`gate-pr-review`) and waits for it to settle.
  - It photographs `/runs/gate-pr-review` (`<viewport>-runs-detail.png`). `loop_rows_after_seed` records what the run wrote.
  - `assert_run_detail_pass` needs the run `DELIVERED` with a receipt, the `VERIFIED` stamp, the org chart and UI-LAYOUT.
- **`gate_pass`** needs both new assertions.
- **Loop cards.** `/runs`' loop definition cards are counted by `[data-loop-graph]`, which `GraphCatalog.tsx` puts on each card's link, not by a CSS class.

## Rules

- No new dependency; only SVG, Canvas 2D and TypeScript. No hex colour outside `tokens.css`.
- No made-up activity or diff: what the recording or the run's record does not hold stays an honest empty state.
- A step's output is never shown beyond its `diff` and `changed_files`.
- The gate's empty-workbench assertions are counted before anything is seeded.

## Not in scope

- **A diff recorded by loop-engine itself.** The CLI builder records `changed_files`, not its diff's text. The reader and the card draw a `diff` when a step's worker leaves one; making the builder leave it is loop-engine's change.
- **Label collision in the topology graph.** Labels have a halo, but a few in its crowded centre can overlap until a node is spotlit or the view is zoomed.

## Acceptance criteria

1. **The overlaps:** `services/web/tests/spec0064.test.ts`:
   - one stat per row, with the global `dl` rule overridden;
   - every gauge label fitting inside the ring;
   - the real-data PNGs `desktop-dark-agents-builder.png` and `desktop-dark-connect-guardrails.png` from the gate run.
2. **XR-HOLO-CARD:** `spec0064.test.ts` shows `--mx` and `--my` never written under reduced motion.
3. **XR-M24:**
   - `spec0064.test.ts`: the reader's SQL reads only `diff` and `changed_files`, `pathList` checks its input, git's diff is parsed, and the card draws the hunks or its empty state;
   - the recorded turn of `rec-supervised-lane`.
4. **XR-MI6 and XR-M42:** `services/web/tests/spec0064-harness.test.ts`:
   - the containers and their live counts;
   - no overlapping box and no blocked label;
   - all 19 loops in a deterministic layout with no NaN;
   - the server markup of `/harness`.
5. **XR-MILESTONE-OVERNIGHT:**
   - `spec0064.test.ts` and `tests/spec0062-home-runs.test.ts`: the strip in the top grid under the milestones;
   - the gate's first-screen check of `home-changed-overnight` at 1440 by 900.
6. **Recorded events:** `spec0064.test.ts`, as listed under "Recorded-event tests".
7. **The gate:**
   - `scripts/test_realdata_visual_harness.py` (`Spec0064`);
   - a gate run of the notebook's export with `gate_pass`, `ui_layout_pass`, `assert_spec0062_pass`, `assert_spec0063_pass`, `assert_brain_pass` and `assert_run_detail_pass` all true, and 0 loop rows before the seed.

## Decision log

- 2026-12-07: The overnight strip is a row of its own under the milestone track rather than inside the asks card. The asks card grows with the asks, and the strip must stay one row above the fold.
- 2026-12-07: The brain capture is the harness's one click. The view is component state with no address of its own, and giving it one only for the harness would add a route nothing else uses.
- 2026-12-07: The run for `/runs/[runId]` is a real dry run through `serve`, not rows written by hand, so the stamp, receipt and org chart are loop-engine's own. It runs after the empty-workbench pass, so that pass's 0-row assertion stays pure.
- 2026-12-07: The loop card's attributes are on its link, not its `li`, because spec 0048's test matches the bare `li`.
