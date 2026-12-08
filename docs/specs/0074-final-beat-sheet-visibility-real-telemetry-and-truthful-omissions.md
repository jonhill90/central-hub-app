---
id: SPEC-0074
kind: spec
title: The final eleven beat-sheet items — every dock beat visible on a phone and measured as drawn, the cost, forks and terminal lines loop-engine already records, a gate-proven READY, and each omission with its own true reason
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The program backlog's eleven autonomous items left open after spec 0073: XR-HI5, XR-H02, XR-H50, XR-H15, XR-H39, XR-H47, XR-H45, XR-H04, XR-H12, XR-H27 and XR-H49, each open on a beat hidden on a phone, a gate check that read presence rather than what is drawn, or an omission whose recorded reason was not true"
done-evidence: "This spec's pull request, feat/spec0074-close-final-11-beats"
supersedes: []
superseded-by:
---

# Spec 0074: the final eleven beat-sheet items

## Context

Spec 0073 drew most of these beats and recorded the rest as left out. The UX review found three kinds of gap.

**Beats hidden on a phone, and a gate that could not tell.**

- **XR-HI5.** On 390x844 the five number blocks were `display: none` and I5's headline was cut to "Evidence grade…". Spec 0073 did not record that.
- **XR-H02.** On a phone the four-state legend and "The checker refuses the line" were hidden. On a desktop the "returned unasked" marker came after the step's value, so the row's ellipsis cut it. The legend drew no counts.
- `read0073()` counted the headline and the blocks by DOM presence, and the legend by an attribute. So the gate passed on a phone while they were hidden.

**Omissions recorded on a false reason.** loop-engine already records what spec 0073 said it does not:

- **XR-H15.** `loop.steps.cost_usd` exists, and GET `/runs/<id>` returns each step's cost. Only the recorded dry runs report none.
- **XR-H39.** POST `/runs/<id>/fork` (spec 0056) records a fork's `forked_from_run_id` and `forked_from_step` in its inputs.
- **XR-H45, XR-H47.** `loop.box_events` keeps an agent box's terminal lines (kind `terminal`).
- **XR-H04.** `/chat` answers a question with this graph's runtime facts in the agent's context.
- **XR-H12.** Facts are saved on `/facts` (Assert Fact), and its 3D stage turns by itself when idle.
- **XR-H49.** Breadth, depth, tokens, verdicts and the route are recorded data, not "no gain, no re-route".

**Beats neither drawn nor recorded, or not proven.**

- **XR-H50.** Plain `/facts` showed only a small Tangle → tree chip; the Compiled Wiki and its tag were only at `/facts#wiki`.
- **XR-H47.** The SHARED CHAT, CITATION MATRIX, role row and REVIEW REQUIRED beats.
- **XR-H04.** The mem0 memory panel.
- **XR-H12.** The timed live log.
- **XR-H27.** The READY footer was proven only by a unit test. In every gate capture an ask was still paused, so `night_foot.ready` was false.

## Approach

### `/facts`' dock on every first screen (XR-HI5, XR-H02)

- **A phone's stage is 184px** (was 220). The dock's three tiles are compact, not cut:
  - the spotlight, with the Tangle → tree chip under it;
  - the waffle, headed by I5's whole headline ("N facts graded · 1 square = 1%", wrapping), then its five blocks one line each (number and grade), then the 20x5 cells;
  - the proof trail, headed by its verdict pill, then its step dots, then the refusal (clamped to two lines) or "returned unasked", then the four-state legend with its counts, one state a line.
- **On a desktop:**
  - each block carries its grade's cell (solid, half, dashed or tinted);
  - each block's title says what earns the grade, as `docs/reference` names the four trust grades: seen on the live system, from a cited source, reasoned and not observed, claimed and never checked;
  - the headline's title gives the method;
  - the waffle's cells fill in one after the other (still with motion reduced).
- **The legend counts** each state over the facts drawn (`trailCounts()`). Every fact is asserted. The other three counts are `proofTrailSteps()`' own verdicts for each fact.
- **"returned unasked"** sits before the step's value, so no ellipsis cuts it. A compact trail repeats it under the step dots for a phone.

### The beats under `/facts`' graph (XR-H50, XR-H12, XR-H45, XR-H47, XR-H04)

On the default view, with no click, the graph is followed by four cards (`FactsBeats.tsx`, from `facts-beats.ts`):

- **Compiled Wiki preview (XR-H50).**
  - The wiki's tangle → tree, drawn whole with its hubs named.
  - Its tag, `COMPILED WIKI · LINKED`.
  - "*n* evidence sources fed → *m* entries", counting up. The sources are the distinct `source_ref`s of the facts' evidence.
  - The entries the newest events touched, each with its verb.
  - A button opens the full wiki at `#wiki`.
- **Live log (XR-H12, XR-H45, XR-H47).**
  - The role row: READER, WRITER, CHECKER and REVIEW, each lit and counted by the events of its verb (reading, asserting, verifying, contradicting).
  - Then the six newest agent events with their UTC time and the agent as the line's tag.
  - An agent box's terminal line is drawn as typed, `$` command or `#` note. Its lifecycle lines stay on `/runs`. When newer events would push the newest terminal line out of the six, it takes the oldest line's place.
  - `/facts` now reads the agent boxes the way `/runs/[runId]` does (an admin's, loop control on); with loop control off it reads nothing.
- **Citation matrix (XR-H47).** The five entities with the most active facts, against the five evidence kinds those facts cite most. Each cell is a count.
- **Ask your brain (XR-H04).** A card that sends the question to `/chat`. There an agent answers with the most relevant active runtime facts of this graph in its context, and keeps their fact ids with the reply.

The contradictions strip now says **REVIEW REQUIRED · both sources kept**. Both facts stay active, each with its evidence, until a person supersedes one.

### `/runs` (XR-H15, XR-H39, XR-H45, XR-H47, XR-H49, XR-H27)

- **Cost (XR-H15).**
  - `runs-pg.ts` reads each step's `cost_usd`, and each run's reported sum and priced-step count. It reads them through `to_jsonb`, so an older schema reads as none reported.
  - The verdict sorter labels each filled bin with its steps' reported USD (`usd()`), or "unpriced" when none reported one. Its header gives the total, or "cost not reported".
  - A NULL cost is never drawn as `$0`. A step that reported 0 is drawn as `$0.00`.
- **Forks (XR-H39).**
  - The runs reader reads only the two fork inputs, `forked_from_run_id` and `forked_from_step`.
  - The terminal tree counts the forks in its header ("*n* forks") and marks each forked run "⑂ fork of *run* @ step *n*".
  - A forked branch comes right after the active ones, so the eight-branch cap never cuts the lineage its counter names.
- **Box terminal lines (XR-H45, XR-H47).**
  - `/runs` reads the agent boxes too. Once a box is read, the box card sits beside the task pick-ups: its launches, its ends, and each terminal line under its agent's tag.
  - With no box event, the pick-ups stand alone as before.
  - `/runs/[runId]`'s box card draws terminal lines the same way.
- **The search fan (XR-H49), from recorded rows only:**
  - **The active route's label:** "route *n* · depth *d* · *h* hops". *n* is the branch it ends on, *d* the hops from the root to the front, and *h* the search steps.
  - **The refinement stepper:**
    - EXPLORE: a search step settled.
    - SEARCH FRONT: the newest search step is the front.
    - SELECT ROUTE: a judge of the same run ruled after it.
    - SETTLE: that run delivered.
  - **The metric strip:**
    - breadth: search branches;
    - depth: the route's hops;
    - tokens: output tokens over the steps read (loop-engine records no entropy, and the trace's measure is tokens);
    - exploration: search steps;
    - critic: verdicts judged;
    - diversity: distinct nodes that settled a step.
  - The front's label names its branch and step ("gather · step 0": the research run's gather is its step 0).
- **READY (XR-H27).** The footer is unchanged. The gate now proves it in Chromium (below).

### The real-data gate (`scripts/realdata_visual_harness.py`, `scripts/realdata_playwright.mjs`)

- **What counts as drawn.** `read0074()` counts an element only when it is drawn:
  - it and every ancestor are displayed and visible (`getComputedStyle`: `display` is not `none`, `visibility` is not `hidden`);
  - its box is not empty, and lies across the viewport's width;
  - and, for a first-screen beat, its box is also within the viewport's height.

  A text is *cut* when its scroll box is wider or taller than its client box. `read0073()`'s headline, blocks, legend and panels are now read the same way, never by presence or an attribute.
- **Recorded-run phase seeds** (through serve's own routes, flags only):
  - **The fork:** `FORK_SEED` forks `gate-pr-review` from step 0 (POST `/runs/gate-pr-review/fork`) and awaits its delivery.
  - **The box:**
    - `BOX_SEED` makes a workbench agent for the box (POST `/workbench/agents`, owner `realdata-harness`);
    - it launches one dry run of its box for `gate-pr-review` (POST `/workbench/boxes`, `dry_run`: the manifests are built and nothing is applied);
    - it types one note into the box's terminal (POST `/workbench/boxes/<id>/exec`), which loop-engine keeps as a `loop.box_events` terminal line.
- **The settle phase.** After the recorded captures:
  - `gate-contradiction`'s ask is answered (POST `/runs/<id>/answer` `YES`, then `/resume`);
  - the handed-off task is moved to done by the agent it was handed to (PATCH `/workbench/tasks/<id>`);
  - every run is awaited until settled;
  - `/runs` is photographed again (route key `/runs#settled`, `<viewport>-runs-settled.png`).
- **`evaluate_spec0074()`** needs, as counts and flags:
  - **On `/facts` and `/facts#recorded-run`, every viewport's first screen:**
    - I5's headline drawn and uncut;
    - the five blocks with their numbers and no label cut;
    - the legend's four states with their counts;
    - the refusal for a rejected trail, or "returned unasked" for an unverified one;
    - the spotlight, the waffle, the trail and the tree chip.
  - **Under `/facts`' graph:**
    - the wiki preview, with its tag, sources, entries and tree, opening `#wiki`;
    - the live log with its four roles;
    - the citation matrix with a filled cell;
    - Ask your brain going to `/chat`.
  - **After the recorded run:** the log's lines, a lit role, a box terminal line, a touched wiki entry and REVIEW REQUIRED.
  - **On `/runs#recorded-run`:**
    - every filled bin's cost label, and the total;
    - the fork counted, and its lineage line;
    - the route label, six metrics and four stepper stages;
    - a box terminal line.
  - **On `/runs/gate-pr-review`:** a box terminal line.
  - **On `/runs#settled`:** the READY footer drawn, nothing on hold, and the page healthy.
  - **The seeds:** fork, box line, answered ask, task done, runs settled.
- **The gate.** `assert_spec0074_pass` is part of `gate_pass`.
  - The manifest's `spec0074_seeds` holds booleans only, and `spec0074_failures` names what failed.
  - No run id, agent, box id or typed line leaves the harness.

## Beat-by-beat: drawn, replaced, or left out with its own true reason

The hub draws only what its rows record. Each beat below is drawn, replaced by a named real-data part, or left out with a reason that is true of loop-engine and the web app today. Where this list differs from spec 0073's omissions, this one stands.

- **XR-HI5 (evidence-grade cells):**
  - Drawn:
    - the headline;
    - the five blocks, counting up;
    - the grade legend, as each block's cell and title;
    - the method, as the headline's title;
    - the cells filling in.
  - Phone simplification: each block keeps its number and grade but not its cell swatch (its left border carries the grade's colour). Each grade's "+*n* live" is left to a desktop; the phone's "touched live" block counts them all.
  - Replaced: one cell per item lives in the Evidence cells tab and the wiki's per-entity cells. The dock keeps one square per 1% so it fits the first screen.
- **XR-H02 (proof trail + local graph):**
  - Drawn: the local graph, the rejected ring, the refusal caption, the four-state legend with real counts (in place of the clip's fixed 420 / 257 / 1 / 1), and "returned unasked".
  - Phone simplification: the trail tile's "Proof trail" heading gives way to its verdict pill. The refusal is clamped to two lines, so a long fact line ends in an ellipsis.
  - Left out: the checker's rings and chips round the forged line. No checker process has a ring of its own.
- **XR-H50 (compiled wiki + tangle → tree):**
  - Drawn on the default view: the wiki's tangle → tree and its tag. "sources fed" is drawn as *n* evidence sources → *m* entries, counting up; there is no fixed 50.
  - Drawn on the default view: the touched entries lit with their verb, and the chip on the first screen. The full wiki is at `#wiki`.
  - The tag does not flip from "STILL A PLAIN SEARCH ENGINE": the wiki is compiled from the facts at every read, so there is no uncompiled state to flip from.
  - Left out:
    - The source-to-compiler particles: no event records a source being compiled.
    - The "pile of notes vs the other kind" panels and the "none of them is your second brain" caption: a fixed comparison of other products and a slogan, which no row records.
  - Replaced: the 50-square gold-to-teal waffle is the dock's evidence-grade waffle.
  - Not animated: the preview and the chip are still drawings of the tree. The tangle-to-tree glide is the wiki's own (`#wiki`).
- **XR-H15 (verdict sorter + Sankey):**
  - Drawn:
    - each bin's reported cost (or "unpriced"), and the total;
    - the trajectories, streams, climbing counts and the drifting label;
    - the hand-off Sankey and its particles.
  - The cost is printed, not counted up. The recorded dry runs report no cost, so the gate's bins say "unpriced".
  - Only the newest verdict's label drifts; the older ones are in the bins' counts.
- **XR-H39 (verified stamp + tree + escalation bar):**
  - Drawn:
    - the fork counter, and each fork's lineage;
    - the stamp, its check bars, the advisor chips and the session log;
    - the tree and the escalation bar.
  - The fork layer's sharp/split bars are the escalation bar's pass-share meters: at or above the 60% line a run reads sharp, below it the decision goes to a person.
  - Replaced: the receipt sha256 stands in for "commit becomes ok".
  - Left out: the advisor's own messages and the 36s timing. loop-engine has no advisor process; its judges' verdicts are the chips.
- **XR-H45 (spotlight + verb tag + contradiction):**
  - Drawn:
    - the typed command line with its tag (the live log's terminal lines);
    - gloss, the lens streak and the verb tags;
    - the CONTRA arc, and the dock's no-click spotlight.
  - The tag is the box's agent. A box event names its agent, not a role, so the clip's LOADER / RULES / SKILL / MEMORY / AUDIT are not drawn.
  - Replaced:
    - the whole-type highlight by the kind pills;
    - INSPECTOR by the picked node's inspector;
    - CONNECTIONS by the dock's spotlight and local graph;
    - TYPES by the kind pills with their counts;
    - GRAPH INDEX by the pedestal's counts.
  - Left out:
    - The file card with the rule's text, and FILE INSPECTOR: a box event is one terminal line, and no row records the file a command opened or its text.
    - LOAD QUEUE: no row records a queue of loads.
- **XR-H47 (verb tag + agent orb + contradiction):**
  - Drawn:
    - the command lines (live log);
    - the CITATION MATRIX;
    - the role row (READER / WRITER / CHECKER / REVIEW: the hub's own verbs, so the clip's LIBRARIAN is WRITER);
    - REVIEW REQUIRED · both sources kept;
    - the orbs, verb tags and CONTRA pill.
  - SHARED CHAT is the live log's message lines: the agents' hand-offs and the messages between runs (`agent_message`, spec 0057). `/chat` threads are one person's chat with one agent, not shared. The gate's recorded runs send no `agent_message`.
  - Left out:
    - READ ONLY · 0 MUTATIONS: untrue, because agents assert facts here.
    - The write queue: no row records one.
    - DAILY and WEEKLY: contradictions carry no schedule.
  - Replaced: the checker bars are the proof trail's steps.
- **XR-H04 (agent brain bubbles + orrery):**
  - Drawn: the bubbles and orreries lit by real events, the cursor, and the pedestal's counts climbing (`CountUp`: relationships, hubs, touched).
  - ASK YOUR BRAIN is the card that sends the question to `/chat`, which does answer over this graph's runtime facts. The typed question and its answer card are not drawn on `/facts`, for two reasons:
    - A question, its reply and its fact ids are kept per chat thread (`loop.chat_messages`), which `/chat` reads on the visitor's own session. `/facts` does not read a person's chat threads.
    - The gate cannot make a reply: a dry run calls no model.
  - Replaced: the role cards by the agents bar (each agent on the graph with its newest verb) and the live log's role row.
  - Left out:
    - MEMORIES and the mem0 panel: loop-engine keeps no memory store. No table or route turns a sentence into memories.
    - The ticker: a fixed scrolling line of product names and slogans.
    - The EPICENTER orbit: a lit cluster's moon turns three times as fast instead.
- **XR-H12 (cursor, link pulse, contradiction):**
  - Drawn:
    - the cursor, the link pulses and the CONTRA pill;
    - the self-turning sphere (the 3D stage yaws by itself after 2.5s idle);
    - the timed live log.
  - The save glow is the ASSERTING verb tag's ring, which grows and fades on the node an agent saved a fact about. Its count shows in the pedestal's "touched by agents".
  - The caption "showing both" is the contradictions strip, which shows both values and REVIEW REQUIRED.
  - Replaced:
    - the rolling counters by the pedestal's `CountUp`;
    - the sessions list by the agents bar (each agent's sessions are on `/agents/[agent]`, spec 0071);
    - the folders by the cluster bubbles (the graph has no folders).
  - The line between two notes is the arc round one node: a contradiction's two values are literals of one subject, not a second node.
- **XR-H27 (night shift + pick-up sprite):**
  - Drawn:
    - JOB *n* · name;
    - the hold count;
    - READY · HH:MM UTC · *n* jobs settled, proven in Chromium by `/runs#settled`;
    - the threads and the hopping sprite.
  - Left out:
    - The hold countdown and the 06:00 brief: READY carries the read's own time.
    - ONE MESSAGE: no run records a single summary message.
  - Each tile has one fill bar, not the clip's small charts, and the brief's jobs counter is one "done/taken" count.
- **XR-H49 (search fan + entropy trace):**
  - Drawn: the fan, its labelled route, the refinement stepper, the metric strip and the trace.
  - The gate's fan is one branch and its trace flat: the recorded research run gathers once, and dry steps use 0 tokens.
  - The next cycle's re-route (corrected by spec 0079): both research graphs route a failed panel back to `gather` (`deep-research-verify-loop`'s `verify_panel` and `research-synthesize-loop`'s `cross_check`, FAIL → `gather`, up to two rounds). A run that does records a second `gather` step, a further leaf on the fan's branch that becomes the front, and the route label counts it ("↻ *n* re-route"). The gate's recorded research run passes its panel, so it records none.
  - Left out:
    - The search-gain curve: loop-engine records no gain per search step.
    - The entropy number: tokens are the recorded measure.

## Rules

- No new dependency.
- The seam (spec 0001) is unchanged.
  - The new reads are in `lib/`: the step cost and fork inputs in `runs-pg.ts`, and the box reads through `activity-view.ts`' existing `boxRead`.
  - Of a run's inputs, only the two fork keys are read.
- **Nothing is invented.**
  - A cost no step reported is "unpriced", never `$0`.
  - A role tag is the agent the box ran for.
  - The legend's counts and the metrics are counts of rows.
- The harness's seeds go through serve's own routes. The typed note is the harness's, written as a note (`# …`), never a command.
- `proof-manifest.json` names no run, node, entity, agent, box or line. `REALDATA_PG_DSN` still names a loopback host only. `REDACTED_RUN_ROUTES` is unchanged.

## Not in scope

- The beats left out above.
- A prefilled question on `/chat`.
- The night shift tiles' small charts.

## Acceptance criteria

1. **XR-HI5, XR-H02:** `tests/spec0074.test.ts` covers:
   - no spec 0074 phone rule hiding the blocks, legend, refusal or unasked cue;
   - the headline whole;
   - the blocks' titles;
   - the cells filling;
   - the legend's counts matching every fact's trail verdict;
   - "returned unasked" before the value, and its phone cue.

   The gate (`read0074`) needs each of them drawn on every first screen, a phone's included.
2. **XR-H50, XR-H12, XR-H45, XR-H47, XR-H04:** `tests/spec0074.test.ts` covers:
   - the wiki preview;
   - the live log, with a box's terminal line as typed and the role row;
   - the citation matrix against the facts;
   - Ask your brain going to `/chat`;
   - REVIEW REQUIRED.

   The gate needs them drawn on `/facts`, and after the recorded run a terminal line.
3. **XR-H15, XR-H39, XR-H49:** `tests/spec0074.test.ts` covers:
   - the cost columns and "unpriced" for the recording;
   - a reported cost in its bin;
   - `usd()`;
   - the fork inputs, the counter and the lineage;
   - the route label, stepper and metric strip over the recorded research run.

   The gate needs them on `/runs#recorded-run`.
4. **XR-H27:** `tests/spec0074.test.ts` covers READY once the recording's paused ask is delivered. The gate's `/runs#settled` needs READY drawn with nothing on hold.
5. **The gate:** `scripts/test_realdata_visual_harness.py` (`Spec0074`) covers:
   - each check of `evaluate_spec0074()` passing and failing;
   - the seeds;
   - the settled capture;
   - `gate_pass` needing all of it;
   - the driver reading visibility, not presence;
   - a manifest naming nothing.

   A real-data run in gate mode passes with `--notebook-dir`.
6. **The checks:**
   - `python3 scripts/check_docs.py`;
   - `python3 scripts/check-links.py`;
   - `npm run lint` and `npm test` in `services/web`;
   - `python3 -I scripts/test_realdata_visual_harness.py`.

## Decision log

- 2026-12-07: A phone's dock keeps every beat compact rather than hiding any. To make room, the stage drops from 220 to 196px, then to 184px with the contradictions strip's head on one line, so the waffle and the tree chip end above 844px (it still labels well over spec 0062's six hubs on a phone), and the tree chip moves under the spotlight.
- 2026-12-07: The settle phase answers the ask and closes the task through serve's own routes, after every recorded capture. So READY is proven on real settled rows, and the recorded captures are unchanged.
- 2026-12-07: The fork and the box are seeded on `gate-pr-review`, the run the gate already photographs. Its page then shows the box's terminal line, and `/runs` the fork's lineage.
- 2026-12-07: `/facts` sends a question to `/chat` rather than reading chat threads itself. A thread is a person's own, read on their session; the fact graph's page stays a read of the graph and its agents' activity.
