---
id: SPEC-0069
kind: spec
title: Remaining XR polish — /facts' first-screen dock (neighbour spotlight, evidence waffle, proof trail), /runs' verdict sorter on the first screen and the shell brand mark's glow
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The program backlog's open XR items after spec 0068: XR-T02, XR-T03 and XR-T04 (on /facts the neighbour spotlight, the evidence-grade waffle and the proof trail sit behind the Evidence cells tab or a pick, off the default first screen), XR-T08 (/runs' verdict sorter is four rows down the activity deck) and XR-HILL90-PATTERNS (the shell's brand mark glows only while a run is running, so one of the five patterns is rarely seen)"
done-evidence: "This spec's pull request, feat/spec0069-xr-facts-runs-hill90-patterns"
supersedes: []
superseded-by:
---

# Spec 0069: /facts' first-screen dock, /runs' verdict sorter and the shell's glow

## Context

Spec 0068 left these XR items open on the program backlog:

- **XR-T02, XR-T03, XR-T04 on `/facts`.** The default view is the 3D graph. The other three views were all off its first screen at 1440x900:
  - the evidence-grade waffle was only on the Evidence cells tab;
  - a proof trail showed only in the inspector, after a node was picked;
  - the neighbour spotlight dimmed the 3D graph round a hovered node, but drew no halo, no lens streak and no list.
- **XR-T08 on `/runs`.** The verdict sorter was in the fourth row of the activity deck, under the radar, the org chart, the escalation bar and the night shift.
- **XR-HILL90-PATTERNS.** Four of the five `hill90-app` patterns are always visible:
  - gradient edges;
  - idle drift;
  - neighbour hover;
  - the frosted glass side panel.

  The fifth, the logo glow, lit only while a run was `RUNNING`, so on a quiet hub nobody saw it.

## Approach

### `/facts`: the dock (`FactsXrDock.tsx`, `src/lib/facts-xr-dock.ts`)

The living graph's stage and its inspector now share a grid (`.fg-wrap.has-insp`, the stage and a 320px column), whether or not a node is picked.

**Where it sits.** The column (`.lkg-side`) holds the dock, a `glass-panel` with `data-testid="facts-xr-dock"`, and under it the inspector when a node is picked.
- At 1440x900 the stage stays `clamp(420px, 62vh, 680px)`, which is 558px.
- The dock is never taller than the stage; it scrolls inside itself.
- Under 1100px the column falls under the stage, as the inspector already did.

**On the first paint.** The dock is drawn from the static graph on the server, and from the living graph once the browser has a canvas, through `dockGraph()`:
- the static graph's busiest twelve entities stand in for the hubs;
- each node's 1-hop neighbours come from the edges drawn.

So the dock is on the first paint, with or without script, and nothing moves when the 3D stage arrives.

**What is spotlit.** `dockFocus()` picks one node, in this order:
1. the hovered node, which both stages report through `onHover`;
2. the picked node;
3. the node of the newest agent event drawn on the graph (`latestEventNode()`);
4. the busiest hub;
5. with no node, none.

The dock says which of these it is.

**The three parts.**
- **Neighbour spotlight (XR-T02).**
  - The spotlit node's name and its neighbour count.
  - Up to eight neighbour chips, each one focusing its node, with "+N more" after them.
  - With an event, the agent and its verb.
  - With no event at all, one honest line: `No agent event yet: N entities, M hubs; hover or pick a node.`
- **Evidence-grade waffle (XR-T03).** `waffleShares()` makes 100 squares, each 1% of the facts drawn, in grade order (measured live, sourced, inferred, not tested).
  - The squares are shared by largest remainder, so they always add up to 100.
  - The legend gives each grade's real count.
  - With no fact, all 100 squares are empty, every count is 0 and the head says `0 facts`.
- **Proof trail (XR-T04).** The spec 0054 `ProofTrailPanel` over `dockFact()`:
  - the newest event's own fact, when it touches the spotlit node;
  - else the node's first relationship before a plain value, and the active before the superseded.

  It ends certified, rejected or unverified, as it does in the inspector.

**On the 3D canvas.** `Graph3DStage` takes a `spot` (the newest event's node). The spotlit node (hovered, else picked, else `spot`) gets:
- a thin `--info` halo on each of its 1-hop neighbours;
- a wider halo on itself;
- the 2D stage's lens streak (`paintLensStreak`).

A `spot` only draws the halo and the streak. It never becomes the focus, so nothing dims and the labels are placed as before: `top_hubs_labelled`, `label_overlap_ratio` and the brain checks read the same frame they did.

### `/runs`: the verdict sorter on the first screen (XR-T08)

`RunsActivityDeck` puts a compact verdict sorter beside the radar and the org chart, in `<div data-testid="runs-verdict-sorter">`, in one top row (`.runs-top-row`).
- At 1440 it has its own column (300 to 360px).
- Under 1200px it takes a row of its own.
- Under 860px, everything is one column.

**The compact sorter.** `VerdictSorter`'s `compact` prop draws the same lanes, judge and bins 340 units wide rather than 560:
- lane names cut to 12 characters;
- no outcome word after a lane's count.

Its particles follow the same bin paths, and stop when motion is reduced. With no verdict it shows its idle note.

**Further down.** The deck no longer draws the sorter a second time. The hand-off flow pairs with the search fan, the swarm plume with the bundled runs, and the task pick-up strip takes the last row.

### The shell's brand mark (XR-HILL90-PATTERNS)

`.logo-link` always breathes `hub-logo-ambient`, a 6s pulse from no shadow to a 3px `drop-shadow` in 55% of the existing `--logo-glow` token.
- The live glow (`.hub-logo-glow`, or a page's `data-hub-live`) comes after it in `app.css`, so it overrides the ambient pulse while a run is `RUNNING`.
- `prefers-reduced-motion: reduce` and the Reduced motion preference (`html[data-motion="reduced"]`) turn the ambient glow off completely, with no animation and no filter.
- `Shell.tsx` is unchanged.

## Rules

- No new dependency. The dock and the compact sorter are plain React and CSS.
- The dock never invents activity. With no event it shows the graph's own counts and hub, and the 3D stage draws no halo until a node is hovered or picked.
- The dock reads only what the page already read. The seam (spec 0001) is unchanged.

## Not in scope

- The Evidence cells view and the inspector keep their own waffle and proof trail.
- The 2D Flat and Fibonacci Brain stages keep their own spotlight. They report hover to the dock, but take no `spot`.

## Acceptance criteria

1. **XR-T03:** `tests/spec0069.test.ts` covers:
   - `waffleShares()`: the real counts, 100 squares by largest remainder in grade order, all empty at 0;
   - the recorded run's runtime facts filling it;
   - the dock's `0 facts` head and its 100 empty squares.
2. **XR-T02 and XR-T04:** `tests/spec0069.test.ts` covers:
   - `dockFocus()`'s order (hover, pick, event, hub, none) and a node that is not drawn being skipped;
   - `dockGraph()`'s neighbours;
   - `latestEventNode()` on loop-engine's recorded runtime facts;
   - `dockFact()` choosing the event's fact, then a relationship before a value.
3. **The dock:** `tests/spec0069.test.ts` covers:
   - its `glass-panel` aside with its three test ids;
   - the honest idle line and no verb pill with no event;
   - the recorded event's agent, verb and certified trail;
   - the dock on the living graph's server render, in `.lkg-side` inside `.fg-wrap.has-insp`;
   - the 558px stage at 900px high and the phone's single column.
4. **The 3D halo:** `tests/spec0069.test.ts` covers:
   - the neighbour halo, the lens streak and `spot` redrawing the stage;
   - `spot` never being the focus, so labels are placed as before;
   - hover reported by both stages and passed from the living graph.
5. **XR-T08:** `tests/spec0069.test.ts` covers:
   - the compact sorter in the deck's top row before the night shift and the hand-off flow, drawn once, with the recorded runs' verdicts and a PASS bin;
   - its idle note with no run;
   - the full-size layout unchanged, and no particle when still;
   - the three breakpoints.
6. **XR-HILL90-PATTERNS:** `tests/spec0069.test.ts` covers the ambient keyframes in the `--logo-glow` token, the live glow coming after it, `Shell.tsx` unchanged, and both reduced-motion guards turning it off.
7. **The checks:**
   - `python3 scripts/check_docs.py`;
   - `npm run lint`, `npm test` and `npm run build` in `services/web`.

## Decision log

- 2026-12-07: The dock is a column beside the stage, not a panel over it. A panel over the 3D stage would hide hub labels that the real-data gate counts as visible. The column narrows the stage at 1440 (as a picked node already did) but keeps its 558px height.
- 2026-12-07: The waffle in the dock is proportional (1 square = 1%), not one square per fact like the Evidence cells view. One square per fact, capped to fit, would draw only the best-graded facts of a big graph.
- 2026-12-07: A live event's node is haloed but does not take the focus. Taking the focus would dim the graph and move the labels each time an agent acted.
