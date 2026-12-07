---
id: SPEC-0070
kind: spec
title: First screens, the program backlog told honestly, a phone's polish and the last XR items — /work's backlog first, /'s backlog card, /facts' folded filters and live waffle, /runs' folded idle deck, one "standing by", an honest C4 legend and a hopping tag clear of every label
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The owner's look at the hub on a phone: /work showed no task or backlog on its first screen (the 268-item Program Backlog sat about 1,600px down, under two empty cards and the board), / cut its overnight counts and milestone track at the right edge, /facts pushed its 3D graph and dock under 18 wrapping filter pills, /runs filled its first screen with empty cards, /agents said STANDING BY standing by; and the program backlog's open items after spec 0069: XR-T02, XR-T03, XR-T04, XR-M42, XR-MI6, XR-AGENTS-AT-WORK, XR-HILL90-PATTERNS and DICT-RECONCILE"
done-evidence: "This spec's pull request, feat/spec0070-ux-overhaul-and-xr-closure"
supersedes: []
superseded-by:
---

# Spec 0070: first screens, an honest backlog, a phone's polish and the last XR items

## Context

The owner opened the hub on a phone and found:

- **`/work`: no tasks or backlog.** The Program Backlog (spec 0067) was the third panel, about 1,600px down, under the live coordination's two empty cards and the task board. The live backlog file is about 494 KiB, near spec 0067's 512 KiB limit. Its counts put `merged` under Done, and its table opened on All, so the first rows were Wave 0A's finished items.
- **`/`.** On a phone the Changed overnight counts and the Milestone track scrolled sideways inside their cards, cutting `Hand-off`. On a desktop the Systems × Agents line ended mid-word (`Flows from the 19 loo...`). The page showed nothing of the backlog.
- **`/facts`.** On a phone the five grade pills and the kind pills (18 in all) wrapped over several rows, pushing the 3D graph and the dock (spec 0069) off the first screen.
- **`/runs`.** With no event, the first screen was the activity deck's empty cards; the runs, Start Run and the 19 loop definitions came after them.
- **`/agents`.** An idle scene said `STANDING BY standing by`: the verb pill and the scene's text said the same thing.

Independent review also kept these backlog items open:

- **XR-T02, XR-T04.** The neighbour spotlight and the proof trail were not on a phone's first screen.
- **XR-T03.** The dock's evidence waffle never changed as events arrived.
- **XR-HILL90-PATTERNS.** Only the camera moved; no node drifted. The real-data gate never checked a neighbour hover.
- **XR-M42.** The hopping tag's default stop covered the `researcher` label.
- **XR-MI6.** The C4 legend said `CC0 or MIT brand mark`, but Keycloak, OpenBao and the VPS carry the hub's own drawings.
- **XR-AGENTS-AT-WORK.** The walking bots were proved only on a fixture, never in a browser on a real run.
- **DICT-RECONCILE.** No browser measured the dictionary cards' text.

## Approach

### `/work`: the Program Backlog first, told honestly

**Order.** The page is its head, then the Program Backlog, then the live coordination, then the task board, then the legacy threads, folded.

**The read** (`src/lib/backlog.ts`). `BACKLOG_MAX_BYTES` is 2 MiB (`BACKLOG_MAX_TEXT`, the reason a larger file gives). A larger file is still refused, never cut.

**Four buckets.**
- `done`: done, verified, closed or complete. Shown as Verified done.
- `merged`: merged, waiting for its proof. Shown as Merged (awaiting proof). It is never counted as done, whatever its owner gate.
- `owner`: waiting on the owner, by status or by gate.
- `open`: everything else.

**Counts.** `backlogSummary()` gives total, done, merged, open, owner and `active` (every item not verified done). The completion share and each wave's done count are verified done only.

**Views.** The table's views are one-click pills, each with its count (`BACKLOG_VIEWS`):
- Active / Open, the default (`DEFAULT_FILTER`);
- Waiting on owner;
- Merged (awaiting proof);
- Verified done;
- All.

The active view lists live work first: in progress (any other open status), then waiting on the owner, then not started (`todo`), then merged; the file's order within each.

**The live coordination** (`WorkActivityDeck`). With no task event read it is one row: its title, an honest line and its live badge (`data-compact="true"`). The first task event opens it out to the two cards.

### `/`: the Program Backlog card and a phone's cards

**The card** (`BacklogSummaryCard.tsx`). The page reads `hub().notebook.backlog()`, and the card sits under the first screen's grid:
- Verified done of the total, with its bar;
- the open, waiting on owner and merged counts;
- each a link to `/work`.

With no backlog it says `Not connected:` and why, and shows no number.

**The Systems × Agents line** wraps rather than cutting a word.

**On a phone** (640px or narrower, after spec 0068's block in `app.css`):
- the overnight counts wrap inside their card;
- the milestone track is three columns by two rows, each stop whole;
- the map gains a touch list: each system with its count, a 44px tap target linking to its page, and the agents named under it.

### `/facts`: a phone's first screen, the live waffle and the idle drift

**Filters.** A `Filters · N facts` button (`data-testid="facts-filter-toggle"`) folds the grade and kind pills on a phone. On a desktop the button is hidden and the pills always show. So on a phone the 3D stage (256px tall) and the dock come up the first screen.

**The live waffle (XR-T03).** `waffleLive()` (`facts-xr-dock.ts`) finds the facts the dock's events touched: an event naming the fact, or acting on its subject.
- Each grade lights as many of its own squares as its touched share, at least one when any of its facts was touched.
- The dock marks those squares `live` and puts `+N live` in each grade's legend.
- As `useHubActivityStream` replays or brings events, the dock redraws with them.
- With no event nothing is lit.
- The lit squares pulse, and hold still under reduced motion.

**Idle drift (XR-HILL90-PATTERNS).** `idleDrift()` (`facts-graph-3d.ts`) moves each node round its laid-out place:
- three sines with periods of 7.3 to 11.3 s, each node a golden angle out of phase with the next;
- about 1% of the cloud's radius, between 0.6 and 4 world units (`driftAmplitude()`).

`Graph3DStage` draws, labels and picks the drifted places. The layout and the positions kept for the next graph stay where the layout put them. Under reduced motion the amplitude is 0, so every node stays exactly in place.

**The harness state.** `__FACTS_GRAPH_STATE__` adds:
- `hovered`, the node under the pointer;
- `drift`, the amplitude;
- `probe`, the busiest labelled hub well inside the stage, in stage pixels.

### `/runs`: an idle deck folds under its top row

The radar, the org chart and the compact verdict sorter (spec 0069, XR-T08) keep the top row. With no event read, the deck's other views fold into one closed `<details class="runs-deck-more">`:
- the escalations, the night shift and the agent tree;
- the hand-offs, the search fan and the swarm;
- the bundled runs and the task pick-ups.

Each is still drawn, with its own idle note. Start Run, the loop definitions and the runs list come up the first screen. With any event nothing is folded and the deck is spec 0069's.

### `/agents`: one "standing by"

An idle scene shows only its verb pill, `standing by`, with no scene text after it. Every other scene keeps its text.

### `/harness`: an honest legend and a tag clear of every label

**XR-MI6.** The legend reads `CC0/MIT brand marks & custom system icons`, and names the level's boxes drawn in-house (from `BRAND_MARKS`' source), for example Keycloak and OpenBao.

**XR-M42.** `placeHop()` (`loop-topology.ts`) places the hopping tag at the first of its candidate places that covers no label (its own node's included), no other node's dot and stays on the stage:
- above its node, then below it;
- each one to four lines further out;
- each centred, then shifted left and right.

If no place is free, it takes the one that covers least. Below a node the pill hangs from an upward caret (`data-hop-side`). `hopOverlaps()` lists the labels a placed tag covers.

### The real-data gate (`scripts/realdata_visual_harness.py`, `scripts/realdata_playwright.mjs`)

The driver's `read0070()` reads each page's own numbers with no click. `evaluate_spec0070()` holds them to these checks (`spec0070_checks`, `assert_spec0070_pass`, part of `gate_pass`):

- **`/work`.**
  - The backlog starts on every first screen.
  - With a notebook, it is connected and its counts end on the first screen.
  - It opens on the active view, and its first row is not verified done.
  - A desktop shows at least one row.
  - The idle live coordination is one row.
- **`/`.**
  - The backlog card is there, and connected with a notebook.
  - No item is clipped in the overnight or milestone card.
  - The Systems × Agents line is not cut.
- **`/facts`.**
  - The stage starts on the first screen, with at least `FACTS_DOCK_MIN_VISIBLE` (120px) of the dock.
  - A phone folds the pills.
  - On a desktop the nodes drift (`gl_state.drift`).
  - On a desktop the pointer is moved onto the stage's probe hub (`hoverProbe()`). The dock must then spotlight the node the stage says is hovered, with its neighbours. That page is photographed as `<viewport>-facts-hover.png`. The harness records only flags, counts and pointer pixels (`hovered`, `spotlight_matches`, `near`, `x`, `y`), never a node's id or label; `gl_state` keeps `hovered` as a flag and `probe` as its pixels only.
- **`/runs`.** The verdict sorter is there, and on a desktop an idle deck ends on the first screen.
- **`/agents`.** No scene says "standing by" twice.
- **`/harness` (XR-M42).** The hopping tag covers no label. Only the count is recorded (`overlaps`), never the covered labels' text. Its box and the labels are read from their attributes, in graph units, so the drop-in animation does not move it.
- **`/dictionary` (DICT-RECONCILE).**
  - Every drawn card's smallest text is at least 11px (`min_card_font_px`).
  - No card fell back from its notebook routine to a static concept picture (`static_fallback_cards`).
  - Both are in `metrics.json` under `dictionary_cards`.
- **XR-AGENTS-AT-WORK.** The recorded-run phase also photographs `/agents` after the seeded run, route key `/agents#recorded-run` (`<viewport>-agents-recorded-run.png`). Its strip must show `data-working` above 0 and a walking bot (`evaluate_agents_run()`, `agents_run_checks`).

## Rules

- No new dependency.
- The seam (spec 0001) is unchanged: `/` reads the backlog through `hub()`, and the card and the panel only draw what the page read.
- Nothing is invented. Merged is never counted as done. The backlog card, the compact deck and the folded runs views each say plainly when they have nothing. The waffle lights only what events touched.
- Reduced motion holds the drift and the lit squares still.

## Not in scope

- The Evidence cells view keeps its own one-square-per-fact waffle.
- The 2D Flat and Fibonacci Brain stages do not drift; their own motion is unchanged.
- Spec 0067's tests that encoded `merged` as done, the 512 KiB limit and the backlog under the board now hold this spec's behaviour; spec 0068's legend test holds the new wording.

## Acceptance criteria

1. **`/work`:** `tests/spec0070.test.ts` covers:
   - the 2 MiB limit and its reason;
   - the four buckets, `merged` never done, and the summary's verified-only share;
   - the active view's order and the five views;
   - the panel's six counts, view pills and first rows;
   - the page's order;
   - the one-row idle deck opening out on the first task event;
   - the phone's wrapping pills.
2. **`/`:** `tests/spec0070.test.ts` covers:
   - the backlog card, connected and not;
   - the page's read and the card's place;
   - the wrapping Systems × Agents line and the phone's touch list;
   - the phone's overnight and milestone rules after spec 0068's.
3. **`/facts`:** `tests/spec0070.test.ts` covers:
   - the Filters button and its phone-only fold;
   - `waffleLive()` with no event, one subject and the recorded run's events replayed in slices, counting up;
   - the dock's lit squares and live counts;
   - `idleDrift()` at 0 and above, bounded, phased and deterministic;
   - the stage drawing, labelling and picking the drifted places while keeping the layout's own;
   - the reduced-motion guards.
4. **`/runs` and `/agents`:** `tests/spec0070.test.ts` covers the idle deck's fold under the top row, the unfolded deck with events, and one "standing by" per idle scene.
5. **`/harness`:** `tests/spec0070.test.ts` covers:
   - the legend's wording and its in-house list (XR-MI6);
   - every hop stop, the default first, covering no label at three zooms and staying on the stage;
   - the server drawing the default stop where `placeHop()` puts it (XR-M42).
6. **The gate:** `scripts/test_realdata_visual_harness.py` (`Spec0070`) covers:
   - each check of `evaluate_spec0070()` passing and failing;
   - the recorded-run `/agents` capture needing a working agent and a walking bot;
   - `gate_pass` needing all of it.

   A real-data run in gate mode passes with `--notebook-dir`.
7. **The checks:**
   - `python3 scripts/check_docs.py`;
   - `npm run lint`, `npm test` and `npm run build` in `services/web`;
   - `python3 -I scripts/test_realdata_visual_harness.py`.

## Decision log

- 2026-12-07: Merged is its own bucket rather than a kind of done. A merged change has not yet shown its proof, and the owner reads Done as finished.
- 2026-12-07: The backlog panel moves above the board rather than into a tab. A tab would hide it on the first paint without script, and the board's empty state already says how to start.
- 2026-12-07: On `/runs` the idle views fold into one `<details>` rather than leaving the page. Each keeps its honest idle note and its test ids, and opens out by itself once an event is read.
- 2026-12-07: The drift moves the drawn positions, not the layout. The positions kept for the next graph and the layout's settledness stay the layout's own, and picking follows what is drawn.
