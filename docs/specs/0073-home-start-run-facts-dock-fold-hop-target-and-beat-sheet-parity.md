---
id: SPEC-0073
kind: spec
title: The last twenty open items — Start a run and the ask's question on /'s first screen (a phone's too), /facts' whole dock above the fold, /harness' hopping tag pointing at its own node, the dictionary's sampled reconciliation, and beat-sheet parity with every deliberate omission recorded
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The program backlog's twenty autonomous items left open after spec 0072: ROUTE-HOME, XR-T09 and XR-HI7 on /; XR-T02, XR-T03 and XR-T04 on /facts' dock; XR-M42 on /harness; DICT-RECONCILE; and XR-H02, XR-H04, XR-H12, XR-H15, XR-H26, XR-H27, XR-H39, XR-H45, XR-H47, XR-H49, XR-H50 and XR-HI5, each open on a beat missing from its beat sheet and not recorded as left out"
done-evidence: "This spec's pull request, feat/spec0073-close-remaining-20-xr-and-home-gaps"
supersedes: []
superseded-by:
---

# Spec 0073: the last twenty open items, and the beat sheets' omissions on record

## Context

After spec 0072 the UX review left twenty autonomous items open.

**On `/`:**

- **ROUTE-HOME.** No first screen had a start-a-run action: the hero offered New Agent, Connect Provider and Loops, and "Start a run" was below the fold. A phone's first screen also had no room for the night shift.
- **XR-T09.** The ask card was on every first screen, but no gate capture showed it firing. The only proof was a replay test over the recorded fixture.
- **XR-HI7.** The card drew "Needs your call", the deadline and the pulsing edge, but not the ask's own question line.

**On `/facts`' dock:**

- **XR-T02, XR-T03.** On a 390x844 phone only the spotlight's top showed. After the recorded run the stage started at y877, so the spotlight and the waffle were off the first screen.
- **XR-T04.** At 1440x900 only the proof trail's heading showed, at about y890. On a phone it started near y1210.

**On `/harness`:**

- **XR-M42.** The hopping tag covered no label, but placeHop lifted it lines above its node. On the default stop "agent · reviewer" ended about 9px above researcher's dot, so it labelled the wrong node.

**The dictionary (DICT-RECONCILE).** The only reconciliation record predated the merge it described. It had no `static_fallback_cards` and no `min_card_text_px`. The gate measured a fixed page 1 (24 of 2,449 cards), not a random sample, and nothing measured whether every card animates.

**The beat sheets.** XR-H02, XR-H04, XR-H12, XR-H15, XR-H26, XR-H27, XR-H39, XR-H45, XR-H47, XR-H49, XR-H50 and XR-HI5 are each wired to live events on their route. Each still lacks beats of its showcase beat sheet, and no spec recorded them as left out.

## Approach

### `/` (ROUTE-HOME, XR-T09, XR-HI7)

- **Start a run.** It leads the hero's quick actions (`data-testid="home-start-run"`). It goes to `START_RUN_HREF`, `/runs#start`, the start form's own anchor (`RunControls`' `id="start"`). On a phone the other three actions keep their icons and lose their words, so the row stays one line.
- **The ask's question line.** `askQuestionMap()` maps each ask node of the graphs to its `question`, by graph id and node, and also by graph id alone for a graph with one ask. These are the words loop-engine records with the ask (`runner.py` pauses with `spec[node]["question"]`). `askCountdowns()` takes the map, and `DefaultIfNoReplyCard` draws `.xr-ask-question` under "Needs your call" and above the deadline bar.
  - The Command Center passes the map of the bundled graphs through `HomeActivityDeck`.
  - When a run's graph is not known, the card says a question waits at its node and to open the run. It never makes up a question.
- **A phone's first screen.** The deck reads: the hero with Start a run, the ask card, the overnight strip, the milestone track, then the night shift, with the Systems × Agents map after it (`grid-template-areas: "ask" "ov" "ms" "ns" "hero"`). Each card is tighter:
  - the night shift's tiles are one line each;
  - the overnight strip drops its newest-change line;
  - the milestone track is one row of six;
  - an open ask's who-and-where line is one line;
  - the night shift's third row is left out when all its tiles are free (the brief still counts every job).

  So the night shift still ends on the first screen while an ask waits.

### `/facts`' dock (XR-T02, XR-T03, XR-T04, XR-HI5, XR-H02, XR-H50)

- **On a desktop (above 1100px)** the graph's section is a two-column grid. The dock spans the toolbar's row and the stage's row, so it starts beside the toolbar, not under it.
- **The three panels are compact:**
  - **The spotlight:** a 72px local graph, the event's verb on the focus line, and two neighbour chips.
  - **The waffle:** 25 columns. It gets I5's headline ("N facts graded") and five number blocks: the four grades and the facts touched live. Each block counts up to its real count (`CountUp`).
  - **The proof trail:** one line a step (`ProofTrailPanel compact`), with the step's detail as its title.

  All four rows of the trail end above the 900px fold, even with the contradictions strip above.
- **On a phone** the dock is a strip of three tiles straight under a 220px stage:
  - the spotlight's name, its count and a small local graph;
  - a 20x5 mini-waffle;
  - the trail's verdict and its four step dots.

  The contradictions strip drops its explanation, and each contradiction is one row that scrolls inside itself. The agents bar moves below the dock (it is not a first-screen part) and is one scrolling row. The activity chip shares its row with the search. The stage, all three tiles and the tree chip fit on the 390x844 first screen in both phases.
- **The proof trail (XR-H02):**
  - It draws the beat sheet's fixed legend: asserted, certified, rejected, unasked. The state the trail is in is on.
  - A rejected trail says "The checker refuses the line" and names the fact's line.
  - An unverified trail marks its last step "returned unasked": no checker has been asked of it yet.
- **Tangle → tree on the default view (XR-H50).** `TangleTreeChip` closes the dock. It draws the Compiled Wiki's own `tangleTree()`, small and with no label, and the counts of hubs and kinds. It links to `/facts#wiki`, and it is lit by the same events as the wiki.

### `/harness` (XR-M42)

`placeHop()` returns the tag's pointer, `stem`: a line from the caret's tip to `tip`, the point on its own node's rim facing the caret.

- A place whose stem would pass within three units of another dot costs more than any covered label, so the tag never seems to point at another node.
- `LoopTopologyGraph` draws the stem and a dot at the tip (`data-hop-tip`).
- `hopTarget()` names the node a tip is nearest, by distance to the dot's rim. The test and the gate both use it.

### The dictionary: every card animates (DICT-RECONCILE)

The gate's first sampled audit found 8 of 32 cards still: their notebook routines draw the same frame at every moment. `bespokePainter` now tries each routine once on an offscreen canvas, at three moments of its cycle (`isStill()`). A routine that draws the same pixels at all three gets the engine's sweep (`paintSweep()`): a soft band of light crossing its picture every `SWEEP_S` cycles. The routine's own drawing is unchanged. Reduced motion holds the sweep still with the rest.

### Beat-sheet parity: what is now drawn

- **XR-H12.** A contradiction's tag is the CONTRA pill (a filled red pill, "CONTRA · n"), on the canvas stages and the static graph.
- **XR-H15.** The sorter's drifting label rides its own path. That path stops short of its bin, with the text anchored at its end, so it never covers the bin's "PASS n" (it did on desktop-light).
- **XR-H26.** Every bot head is drawn in its agent's own tone (`agentTone()`). The six catalog agents each get a fixed one, and any other agent one picked from its name. Every head used to be orange.
- **XR-H27.** The night shift on `/runs` ends in the beat sheet's footer, from the real jobs (`nightFooter()`):
  - `JOB n · <name>`, the newest job picked up;
  - how many are on hold (waiting on a person);
  - once none is going or held, `READY · HH:MM UTC · n jobs settled`.
- **XR-HI5.** The headline, the five number blocks and the counting up, above.
- **XR-H02, XR-H50.** The legend, the caption, the unasked marker and the tree chip, above.

### The real-data gate (`scripts/realdata_visual_harness.py`, `scripts/realdata_playwright.mjs`)

- **`/#recorded-run`.** The recorded-run phase also photographs `/` while `gate-contradiction` waits on its ask (route key `/#recorded-run`, `<viewport>-home-recorded-run.png`). Like `/facts#recorded-run`, its raw error strings are dropped (`REDACTED_RUN_ROUTES`).
- **`read0073()`** reads, as boxes, counts and flags only:
  - `/`'s six first-screen parts, each whole on the screen or not, Start a run's address, the ask items, their question lines (known, on screen, above the bar) and the deadline bars;
  - `/facts`' stage, each dock panel, the trail's rows, I5's headline and blocks, the legend and the tree chip;
  - `/harness`' hop pointer: whether its tip is nearest the node the tag names, and how far from that dot's rim;
  - `/runs`' night-shift footer.
- **The dictionary audit (`dictionaryAudit()`, desktop-dark).** It reads the dictionary through the app's own API, every page, and counts the words `w1`..`w1453` and the paper terms it serves. It then takes 32 categories by a seeded shuffle (`DICT_AUDIT`), and in each a seeded page and card.
  - Every rendered card of each visited page is checked for its smallest text and for falling back to a static picture.
  - Each sampled card is checked for animating: its canvas is read up to six times, 0.9s apart, and must change (some routines step every few seconds).
  - Only counts leave the page.
- **`evaluate_spec0073()`** needs:
  - **On `/`:** in every viewport, the six parts whole and Start a run going to `/runs#start`.
  - **On `/#recorded-run`:** the card firing, every ask drawing its known question above its bar.
  - **On `/facts` and `/facts#recorded-run`:** in every viewport, the spotlight, the waffle, the trail and all four of its rows whole on the first screen, the headline and five blocks, the four-state legend, the tree chip on the first screen going to `#wiki`, and on a phone a stage at most 230px.
  - **On `/harness`:** the stem, with its tip on the named node (at most 0.5 from its dot).
  - **On `/dictionary`:**
    - 32 cards from 32 categories, all animated;
    - no static fallback and no text under 11px, among the rendered cards and the sampled ones;
    - 1,453 of 1,453 words, 996 of 996 paper terms, and 2,449 cards served.
  - **On `/runs#recorded-run`:** the footer naming a job.
- **The manifest.**
  - `FIRST_SCREEN_PHONE` adds the hero, Start a run, the ask card and the night shift, and `FIRST_SCREEN` adds the hero and Start a run for a desktop.
  - `assert_spec0073_pass` is part of `gate_pass`.
  - `dictionary_reconcile` records the backlog item's own metrics from this run's audit: `words_present`/`words_expected`, `pdf_terms_present`/`pdf_terms_expected`, `static_fallback_cards`, `min_card_text_px`, and the sample's size, categories and animated cards. These are numbers only.

## Deliberate omissions and their real-data replacements

The hub draws only what its rows record. A showcase beat that needs a scripted sequence, a made-up message or a number loop-engine does not record is left out on purpose. Each one is below with what the hub draws in its place.

- **XR-H02 (proof trail + local graph):**
  - The checker's rings and chips round the forged line are left out: there is no checker process with a ring of its own. The legend's state, the verdict pill and "The checker refuses the line" carry it.
- **XR-H04 (agent brain bubbles + orrery):**
  - The ASK YOUR BRAIN query, its answer card, the climbing counters, the ticker and the role cards are left out. They play a scripted question and answer; the hub has no question-answering over the graph to record one. The bubbles and orreries are lit by real events (spec 0072), the pedestal's real counts climb (`CountUp`), and the agents bar names the agents on the graph.
  - The EPICENTER orbit is left out. A lit cluster's moon turns three times as fast instead.
- **XR-H12 (cursor, link pulse, contradiction):**
  - The red dashed line between two notes is replaced by the dashed arc round one node with its CONTRA pill. A real contradiction here is two values of one predicate on one subject. The values are literals folded into that subject, not a second node, so there is no second note to draw the line to.
  - The self-turning sphere is left out: the 3D stage is orbited by the reader, and nodes drift (spec 0070).
  - The folder outlines are replaced by the cluster bubbles; the graph has no folders.
  - The rolling counters are the pedestal's `CountUp`.
  - The save glow is left out: nothing is saved on `/facts`.
- **XR-H15 (verdict sorter + Sankey):**
  - The climbing per-bucket cost is left out. loop-engine records tokens per step but no cost per verdict, and the recorded dry runs use 0 tokens. The bins' counts climb instead, and the entropy trace shows the tokens.
- **XR-H26 (agent cursor + bot heads + fleet):**
  - Heads moving between clusters on a graph view are left out of `/agents/[agent]`; there an agent's cursor lands on its card. `/facts`' agent orbs hop between the nodes each agent's events name (spec 0054).
  - The dashed line from a head to its card is left out: each head sits inside its own card.
  - The Missing links list is left out. No row records a link that should exist and does not, and a list of guesses would be made up.
- **XR-H27 (night shift + pick-up sprite):**
  - The hold counter's countdown and the 06:00 brief are left out. The footer counts the jobs on hold, and READY carries the read's own time.
  - ONE MESSAGE is left out. No run records a single summary message, so READY says how many jobs settled.
- **XR-H39 (verified stamp + tree + escalation bar):** besides spec 0072's three omissions:
  - The fork counter is left out. loop-engine records no forks of a session; the tree's branch count (`data-tree-branches`) is the number of runs as branches.
  - The advisor-to-session line is left out. The advisor moments are the judges' recorded verdicts, shown as chips above the session log, which is the run's own log.
  - The "commit becomes ok" row is replaced by the stamp's receipt sha256, the record a delivered run really has.
- **XR-H45 (spotlight + verb tag + contradiction):**
  - The whole-type highlight is replaced by the kind pills: each one shows or hides a whole ontology kind on the stage.
  - The dimming spotlight with its tooltip still needs a hover on the stage. The dock's Neighbour spotlight is its no-click form on the first screen: it follows the newest event's node, else the busiest hub.
- **XR-H47 (verb tag + agent orb + contradiction):**
  - The inspector card's READ ONLY · 0 MUTATIONS is left out because it would be untrue: agents do assert facts on this graph. The picked node's inspector shows its real facts and touches.
  - The per-role command lines and the write queue are left out: no row records an agent's command line or a queue of writes to the graph.
  - The checker bars are the proof trail's steps.
  - The DAILY and WEEKLY conflict tags are left out: contradictions carry no schedule. The CONTRA pill counts the values that disagree.
- **XR-H49 (search fan + entropy trace):**
  - The fan is one branch and the trace is flat in the gate's captures because the recorded research run gathers once and its dry-run steps use 0 tokens. More branches and a curve come from more searching steps and real tokens; nothing is drawn that the run did not do.
  - The refinement stepper, the metric strip, the search-gain curve, the labelled active route and the re-routing are left out. loop-engine records no gain per search step and no re-route. The fan draws the route to its front (`data-fan-route`).
- **XR-H50 (compiled wiki + tangle → tree):**
  - The source-to-compiler particles are left out: no event records a source being compiled.
  - The 50-square gold-to-teal waffle is replaced by the dock's 100-square evidence-grade waffle in the hub's grade colours.
  - The tag flip is replaced by the wiki's touched entities, lit with the newest verb.
- **XR-HI5 (evidence-grade cells):**
  - One cell per item lives in the Evidence cells tab and in the wiki's per-entity cells. The dock keeps one square per 1% so it fits the first screen.
  - The five number blocks are the four grades and the facts touched live.

## Rules

- No new dependency.
- The seam (spec 0001) is unchanged. The ask's question comes from the graph definitions the page already holds (the bundled graphs); no new read.
- **Nothing is invented.**
  - An ask whose graph is not known says a question waits; it never shows a made-up one.
  - The footer, the blocks and the tones come from real rows or names.
- Reduced motion holds still the counts, which show their final numbers.
- `proof-manifest.json` names no run, node, entity, agent, term, category or label. The `/#recorded-run` capture keeps its error counts and drops its raw error strings.
- `REALDATA_PG_DSN` still names a loopback host only.

## Not in scope

- The beats in "Deliberate omissions" above.
- `/runs/[runId]`'s own ask form, which already prints the question.

## Acceptance criteria

1. **ROUTE-HOME:** `tests/spec0073.test.ts` covers Start a run leading the hero's actions and going to `/runs#start`, the start form's anchor, and a phone's order (the night shift before the map).
2. **XR-T09, XR-HI7:** `tests/spec0073.test.ts` covers:
   - `askQuestionMap()` and `askQuestion()` over every bundled ask node;
   - the recorded paused run firing the card with its question above the deadline bar;
   - an unknown graph's honest line, and the idle card unchanged.

   The gate's `/#recorded-run` capture fires it in Chromium.
3. **XR-M42:** `tests/spec0073.test.ts` covers, at every stop and zoom:
   - the tip on its own dot's rim and every other dot farther;
   - the stem through no other dot;
   - 0 labels covered;
   - reviewer's tip never on researcher;
   - the server drawing the stem and the tip.
4. **XR-T02, XR-T03, XR-T04, XR-HI5, XR-H02, XR-H50:** `tests/spec0073.test.ts` covers:
   - the compact dock: four trail rows, the legend, the headline, five blocks and the tree chip;
   - the refusal caption and the unasked marker;
   - the local graph's height;
   - the desktop grid and the phone strip.

   The gate measures every panel and row on each first screen.
5. **DICT-RECONCILE:**
   - `tests/spec0073.test.ts` covers:
     - the cards' 1:1 reconciliation with the manifest (every `w1`..`w1453` and all 996 paper terms);
     - `isStill()` and `paintSweep()`;
     - the gate's sample audit.
   - `scripts/test_realdata_visual_harness.py` (`Spec0073`) covers each audit check passing and failing.
   - The gate's `dictionary_reconcile` records the run's numbers.
6. **XR-H12, XR-H15, XR-H26, XR-H27:** `tests/spec0073.test.ts` covers the CONTRA pill, the drift label's path short of its bin, one tone per catalog agent, and the night shift's footer (its job, its holds, READY).
7. **The gate:** `scripts/test_realdata_visual_harness.py` (`Spec0073`) covers:
   - each check of `evaluate_spec0073()` passing and failing;
   - the `/#recorded-run` capture and its redaction;
   - `gate_pass` needing all of it;
   - a manifest naming nothing.

   A real-data run in gate mode passes with `--notebook-dir`.
8. **The checks:**
   - `python3 scripts/check_docs.py`;
   - `npm run lint` and `npm test` in `services/web`;
   - `python3 -I scripts/test_realdata_visual_harness.py`.

## Decision log

- 2026-12-07: The ask's question comes from the graph definition's ask node, not from the run's recorded `ask` event. They are the same words (loop-engine pauses with the node's `question`), and the definitions are already on the page, so `/` reads nothing new and the home page's reads stay as they were.
- 2026-12-07: The hopping tag keeps its place clear of every label and gains a stem to its node, rather than being pinned next to its dot. Pinned, it covered labels again (spec 0070); with the stem, it does both.
- 2026-12-07: The dictionary audit samples 32 categories of 151, one card each, rather than all of them. One page load and one animation check (at most about 5s) per category keep the audit to a few minutes; the seed makes every run sample the same cards, and every card of each visited page is checked too.
- 2026-12-07: A still notebook routine gets a sweep laid over it rather than being redrawn. The routines are the owner's notebook's own drawings, ported as they are (spec 0060). The sweep moves every card without changing what any of them draws, and only the routines found still get it.
- 2026-12-07: The desktop dock rises beside the toolbar (a CSS grid over the graph's section) rather than shrinking further. That keeps its panels readable and puts the proof trail's rows above the fold even under the contradictions strip.
