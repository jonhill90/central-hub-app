---
id: SPEC-0072
kind: spec
title: The last XR beats, fired by recorded events — /runs' verdict sorter and hand-off Sankey with particles, the night shift's threads and hopping pick-up sprite, its own verified stamp, the search fan from a research run; /facts' glossy 3D spheres, contradiction arcs from a real contradicting pair, the agent cursor, cluster orreries, the dock's local graph and a Compiled Wiki wired to the events
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The program backlog's last open XR items after spec 0071: XR-H15, XR-H27, XR-H39 and XR-H49 on /runs (no hand-off particles, no hopping sprite or brief-to-grid threads, no stamp on /runs itself, a search fan never fired by a recorded run) and XR-H02, XR-H04, XR-H12, XR-H45, XR-H47, XR-H50 and XR-HI5 on /facts (no gloss on the default 3D view, no recorded contradiction, no orrery in 3D, a wiki not wired to events and no capture of it)"
done-evidence: "This spec's pull request, feat/spec0072-recorded-runs-and-facts-xr-beats"
supersedes: []
superseded-by:
---

# Spec 0072: the last XR beats, fired by recorded events

## Context

After spec 0071 the program backlog kept eleven XR items open. Each one draws on `/runs` or `/facts`, but no gate capture showed it firing on recorded events, or a part of its beat sheet was missing.

**On `/runs`:**

- **XR-H15.** The hand-off flow had bands but no particles travelling along them. The verdict sorter had no trajectories into the judge, no drifting trace label and no climbing counts.
- **XR-H27.** The task pick-up sprite never hopped from tile to tile. The night shift drew no threads from its brief to the grid.
- **XR-H39.** The verified stamp was only on `/runs/[runId]`, never on `/runs`.
- **XR-H49.** No recorded run had a search step, so the search fan was always empty.

**On `/facts`:**

- **XR-H45, XR-H47.** The default 3D view drew no glossy spheres in the dark theme.
- **XR-H12.** No recorded `fact_contradicted` event, so a contradiction arc never fired.
- **XR-H04.** The 3D view had no orrery, and the orreries were not wired to events.
- **XR-H02, XR-HI5.** The proof trail had no local graph, and no capture showed the dock live.
- **XR-H50.** The Compiled Wiki was not wired to events, had no address and no PNG.

## Approach

### `/runs`

**The verdict sorter and the hand-off Sankey (XR-H15).** In `RunInteractions.tsx`:

- `VerdictSorter` sends one particle along each judge lane's trajectory into the judge. The newest verdict's lane name drifts along its bin's stream. The total and the bins' counts climb to their values (`CountUp`).
- `HandoffFlow` is a Sankey. Along each band travel particles, one per hand-off and at most three, from the agent that handed to the one that took it. Its total climbs too.
- `data-sorter-particles` and `data-handoff-particles` count the particles. With reduced motion there are none.

**The night shift (XR-H27).** `NightShiftGrid` takes `beats` on `/runs`:

- A thread runs from the brief's corner to each filled tile (`.xr-brief-thread`, counted in `data-threads`).
- `PickupSprite` hops from tile to tile every `HOP_MS`, in the order the jobs were picked up (`pickupHops()`). It lands last on the newest job, then starts again from the oldest.
- The server, a page with no script and reduced motion show the sprite parked on the newest tile.
- `/`'s night shift keeps its mascot.

**The verified stamp on `/runs` (XR-H39).** `RunStampCard` shows the newest run delivered with a receipt (`stampRun()`):

- its named check bars, filling one after the other;
- the stamp flashing (`hub-stamp-flash`) once the bars are full, then landing;
- its advisor moments: each judging step's verdict;
- its session log (`sessionLog()`).

The deck puts the night shift beside the terminal agent tree, and the stamp beside the hand-off Sankey, under the escalation bar.

**The search fan (XR-H49).** `SEARCH_NODE` also takes `gather`, the step that gathers sources in `deep-research-verify-loop` and `research-synthesize-loop`. `SearchFanTrace` reports:

- its branches (`data-fan-branches`);
- the route to the front (`data-fan-route`);
- whether a front is drawn (`data-fan-front`).

### `/facts`

**Gloss and the lens streak (XR-H45, XR-H47).** The point shader shades each sphere toward its rim and adds a crisp specular highlight in the dark theme's glow too (`GLOSSY_SPHERES`). The light theme's lit spheres already had one. The lens streak through the newest event's node (spec 0069) is unchanged.

**The agent cursor, link pulses and contradiction arcs (XR-H12).** `Graph3DStage` draws the newest event's agent cursor at its node (`paintAgentCursor`). The 2D stages and the static graph keep their own. A real contradicting pair fires the arc. No path is new: `contradictions()` finds the pair, `fromContradictions()` makes the event and `contradictionArcs()` draws the arc.

**Clusters and orreries (XR-H04).**

- On the 3D stage, the busiest `ORRERY_HUBS` hubs each get a bubble round their cluster and an orrery ring round the hub.
- On the Fibonacci Brain, every hub gets an orrery and a bubble sized by its members.
- A cluster an agent's event names is lit, and its moon turns three times as fast.

**What the stage reports.** The frame reports what it drew in `__FACTS_GRAPH_STATE__.xr`: the gloss, the lens, and how many tags, pulses, arcs, orbs, bubbles and orreries, how many orreries are lit, and the cursor. The brain reports its counts in `__FACTS_BRAIN_STATE__`. Only counts and flags.

**The dock (XR-H02, XR-HI5).** The neighbour spotlight draws the spotlit node's local graph (`LocalGraph`):

- the node in the middle and its neighbours round it;
- a link to a node an event touched is lit;
- a node a contradiction names is ringed red.

The evidence waffle (spec 0070) and the proof trail are unchanged. They now show the recorded pair: squares lit and a rejected trail.

**The Compiled Wiki (XR-H50).**

- **Its address.** `/facts#wiki` opens it, and switching to or from it updates the address.
- **Wired to events.** `FactsWiki` takes the graph's events. `wikiTouches()` finds the entities they touched; each is lit with the newest verb (and marked when contradicted), and its hub opens.
- **Evidence grades.** Every sentence carries its evidence-grade badge, and every entity a row of evidence-grade cells (`gradeCells()`).
- **Tangle → tree.** `TangleToTree` draws the hubs and their busiest members as a tangle with their real links, the outline they become (wiki → kind → hub), and each hub gliding from one to the other (`tangleTree()`).

### The real-data gate (`scripts/realdata_visual_harness.py`, `scripts/realdata_playwright.mjs`)

The empty-workbench phase is unchanged: 22 routes, `loop_rows` 0, `loop_workbench_empty` true.

**The recorded-run phase.** After seeding `gate-pr-review` it also:

- starts `deep-research-verify-loop.json` (`gate-deep-research`) through serve's own `POST /runs`;
- makes a task through `/workbench/tasks`; builder claims it and hands it to reviewer;
- asserts, through `POST /workbench/facts` as `researcher`, a contradicting pair on `db:facts-db`. The ontology takes no dump entity as a subject (their kinds are the notebook's), so it first ties `db:facts-db` to the dump's busiest entity, the hub of its biggest cluster, by `backup` (whose range takes any value). A second later it asserts two different `status` values. The hub is picked in the database and never written out;
- then starts `contradiction-resolve.json` (`gate-contradiction`). It pulls the live contradiction, drafts its resolution and pauses on its owner's ask. Started before the pair, it would find none and deliver at once.

**The captures.** It then photographs:

- `/runs` (route key `/runs#recorded-run`, `<viewport>-runs-recorded-run.png`);
- `/facts` (`/facts#recorded-run`, `<viewport>-facts-recorded-run.png`);
- `/facts#wiki` (`<viewport>-facts-wiki.png`).

**What the driver reads.** `read0072()` reads counts and flags only. On `/runs` it reads the sprite's tile twice, 2.1 s apart, so the gate sees it move.

**What `evaluate_spec0072()` needs:**

- **`/runs#recorded-run`:**
  - the sorter's verdicts and particles;
  - the Sankey's bands and particles;
  - the night shift's filled slots, with one thread each;
  - the sprite, hopping;
  - the VERIFIED stamp with checks and a log;
  - the tree's branches;
  - the escalation bar with the paused ask;
  - the fan's branches and front;
  - the trace's points.
- **`/facts#recorded-run`:**
  - gloss and the lens streak;
  - arcs, tags, pulses, orbs, bubbles, orreries and a lit orrery;
  - the cursor;
  - the dock's live waffle, proof trail and local graph with its contradiction;
  - the cursor bar.
- **`/facts#wiki`:** the tangle and the tree, the badges, and the touched entities lit and their hubs open.
- **`/facts#brain`:** bubbles and orreries.

**The manifest.** `assert_spec0072_pass` is part of `gate_pass`. `spec0072_seeds` keeps the seeds' outcome as flags.

## Rules

- No new dependency.
- The seam (spec 0001) is unchanged. The pages read what they read before; the components draw what they are passed.
- **Nothing is invented.**
  - Every beat fires on recorded rows: loop-engine's runs, steps and events, the task board's hand-off and runtime facts.
  - With no event, each part says so, as before.
- Reduced motion holds still the particles, the drifting label, the sprite, the threads' flow, the stamp's flash, the bars' fill, the wiki's glide and the cursor's bob.
- `proof-manifest.json` names no run, node, entity, agent or label.

## Not in scope

- `/runs/[runId]` keeps spec 0064's stamp; `RunStampCard` is `/runs`' own.
- **Parts of the beat sheets left out:**
  - The stamp sequence does not wait 36 seconds. Its bars fill in 0.6 s steps, and the session log is the run's real log, not a scripted one.
  - The check bars are the run's own judging steps, as many as it had, not three named ones.
  - The advisor moments are the judges' recorded verdicts, not advisor messages, which loop-engine does not record.

## Acceptance criteria

1. **XR-H15:** `tests/spec0072.test.ts` covers:
   - the sorter's trajectory particles, its drifting label and final counts on the recording, and none with reduced motion;
   - the Sankey's particles per hand-off, the board's hand-off among them, and none when still.
2. **XR-H27:** `tests/spec0072.test.ts` covers:
   - `pickupHops()` in pick-up order, landing on the newest job;
   - `spriteStop()` moving to another tile on each tick, `HOP_MS` apart, and the sprite's tile at two ticks;
   - the threads, one per filled tile, and the sprite on `/runs`'s night shift, with `/` keeping its mascot.
3. **XR-H39:** `tests/spec0072.test.ts` covers:
   - `stampRun()` and `sessionLog()`;
   - `RunStampCard`'s staggered bars, its flash after them, its advisor moments and log, and none of it moving when still;
   - the deck on the recording with the stamp, the tree's branches and the paused ask's escalation.
4. **XR-H49:** `tests/spec0072.test.ts` covers the fan from the recorded `gather`, the route to its front and the trace's points.
5. **XR-H12, XR-H45, XR-H47:** `tests/spec0072.test.ts` covers:
   - the contradicting pair read through `runtimeFact()`, found by `contradictions()` and made one event by `fromContradictions()`;
   - its arc, the researcher's orb hopping with a link pulse, the verb tags and the cursor;
   - the shader's gloss in both themes, and the stage's lens streak, arcs and cursor;
   - the static graph's arc and cursor bar.
6. **XR-H02, XR-HI5:** `tests/spec0072.test.ts` covers the dock's local graph on the pair (its links lit, the contradicted node ringed), the rejected trail and the live waffle, and the idle local graph.
7. **XR-H04:** `tests/spec0072.test.ts` covers a lit cluster's bubble and orrery drawn stronger, and the stage and the brain drawing and reporting them.
8. **XR-H50:** `tests/spec0072.test.ts` covers:
   - `wikiTouches()`, `tangleTree()` and `gradeCells()`;
   - the wiki lighting and opening the touched entities, a badge per sentence and the tangle → tree;
   - its idle state;
   - the `#wiki` address.
9. **The gate:** `scripts/test_realdata_visual_harness.py` (`Spec0072`) covers:
   - each check of `evaluate_spec0072()` passing and failing;
   - the seeds' flags;
   - `gate_pass` needing all of it;
   - a manifest naming no run, entity, agent or task.

   A real-data run in gate mode passes with `--notebook-dir`.
10. **The checks:**
    - `python3 scripts/check_docs.py`;
    - `npm run lint` and `npm test` in `services/web`;
    - `python3 -I scripts/test_realdata_visual_harness.py`.

## Decision log

- 2026-12-07: `gather` is a search node. It is the step that goes out for sources in both research loops, so a recorded research run fans the search out without loop-engine recording anything new.
- 2026-12-07: The contradicting pair is asserted through serve's own `POST /workbench/facts`, on an entity the dump really holds, rather than written into the database. The event the page draws then comes from the same rows and code a person's or an agent's assertion would.
- 2026-12-07: The pair's subject is `db:facts-db`, tied by `backup` to the dump's busiest hub, not a dump entity. Serve's ontology refuses every dump entity's kind as a subject, so the first gate run recorded no pair. The tie puts the contradicted node in a real cluster, so its orrery lights and the dock's local graph has a neighbour.
- 2026-12-07: `REALDATA_PG_DSN` must name a loopback host (`127.0.0.1`, `::1` or `localhost`). The harness makes roles and writes runs and facts, so it never points at a server off the machine. The `/facts#recorded-run` and `/facts#wiki` captures keep their error counts but not the driver's raw error strings, as the notebook's captures do.
- 2026-12-07: The wiki's address is a fragment (`/facts#wiki`), not a query parameter. The server reads and renders the same page either way, and the view stays the browser's choice, as the view switch's is.
