---
id: SPEC-0068
kind: spec
title: UX polish and backlog gap closure — one breadcrumb, C4 brand marks and legend, an uncluttered topology with a hopping tag, walking bots, 11px dictionary text and a phone's Command Center
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The program backlog's open UX items after spec 0067: UI-LAYOUT (a notebook page draws its own Hub / Notebook trail beside the shell's breadcrumb, /runs is headed Loops while the menu says Runs, a run's page scrolls sideways on a phone), XR-MI6 (the C4 boxes carry no product marks and do not say what the hub needs), XR-M42 (the topology's centre labels collide), XR-AGENTS-AT-WORK (awake bots only float), DICT-RECONCILE (ported dictionary pictures label at 8 to 10px) and XR-MILESTONE-OVERNIGHT (a phone's first screen of / shows neither the milestones nor the overnight strip)"
done-evidence: "This spec's pull request, feat/spec0068-ux-polish-layout-c4-force-dict"
supersedes: []
superseded-by:
---

# Spec 0068: UX polish and backlog gap closure

## Context

Spec 0067 left six UX items open on the program backlog:

- **UI-LAYOUT.**
  - A notebook folder or note drew its own `Hub / Notebook / …` line above its h1, beside the shell's breadcrumb, and its h1 had no icon.
  - `/runs` was headed Loops while the menu calls it Runs.
  - At 390px a run's page scrolled sideways.
  - The real-data gate counted only `nav[aria-label=Breadcrumb]`, so it could not see a trail drawn by a page.
- **XR-MI6.** The C4 diagram on `/harness` named its parts in words only. Nothing said which parts the hub cannot run without.
- **XR-M42.** In the loop, agent and tool topology, the labels of the busy centre's agents and loops ran into each other.
- **XR-AGENTS-AT-WORK.** On `/agents`, an awake bot's head only floated in place.
- **DICT-RECONCILE.** Some of the notebook's own pictures, ported in spec 0060, label their drawings at 8 to 10px. The painter then scales them down further, so they drew under the 11px floor that spec 0055 set for the engine's own pictures.
- **XR-MILESTONE-OVERNIGHT.** On a phone, the milestone track and the overnight strip sat below the map, the night shift and the asks, far under the fold. The strip's counts also pushed the page sideways.

## Approach

### UI-LAYOUT

**One breadcrumb.** For `/notebook/<folders>/<note>`, `breadcrumb()` in `src/lib/nav.ts` now gives every folder its own crumb, each linking to its folder: `Central Hub / Notebook / 01-notes / 01a-atomic / note.md`. `/notebook/search` keeps its single crumb.

**The notebook page.** `app/notebook/[...path]/page.tsx` drops its own trail. Its one h1 sits in the flex `.wb-page-head` with a lucide icon: `FolderOpen` for a folder and `FileText` for a note.

**The trail on a narrow top bar.** On the shell's top bar:
- `Central Hub` stays whole;
- the crumbs between shrink first, each to an ellipsis, down to 4ch;
- the current page's crumb shrinks next, down to 8ch;
- the trail is clipped before the search box.

**`/runs`.** The page is headed **Runs**. `/loops` still serves the same page.

**A run's page on a phone.** The overflow came from the shell, not the run:
- The one-column grid under 720px was `1fr`, so a long last crumb (a run id) set the column's minimum width and widened the top bar and the page.
- It is now `minmax(0, 1fr)`.
- The run's id and its receipt's sha256 wrap (`code.wrap`), so the summary table fits at 390px.

**The real-data gate.** `scripts/realdata_playwright.mjs` reads two more numbers on each page:
- `page_trails`: lines in `main` that start with a `Hub` or `Central Hub` link followed by ` / `;
- `overflow_x`: how far the page scrolls sideways.

`evaluate_layout` fails a page on either. That covers every route and the seeded run's page.

With `--notebook-dir`, `notebook_pages()` picks a real folder and note: the first folder by name that holds a Markdown note (hidden entries skipped), and that note. The driver visits both, and records them only as `/notebook#folder` and `/notebook#note` (`cfg.route_keys`). Their paths and titles are never written out.

### XR-MI6: brand marks and a legend in the C4 diagram

`C4_PARTS` gives each box its spec 0065 brand mark and its need:

| Boxes | Mark | Need |
|---|---|---|
| central-hub-app, Pages | `nextjs` | required |
| Data client, Readers | none | required |
| facts-db, Fact graph | `postgres` | required |
| schema loop | `postgres` | optional |
| hub-mcp and its tools | `mcp` | optional |
| loop-engine, serve and Runner | `python` | optional |
| Vault, OpenBao | `openbao` | optional |
| Keycloak | `keycloak` | optional |
| GitHub | `github` | optional |
| VPS lane | `omniroute` | optional |

The `nextjs`, `postgres`, `mcp`, `python` and `github` marks are CC0 Simple Icons; the `openbao`, `keycloak` and `omniroute` marks are the hub's own drawings. The hub system box is required and carries no mark. People and agents are neither required nor optional.

**Drawing it.**
- The mark is drawn 16px, top left inside its box, clear of the label line. In a cylinder it sits under the lid.
- A required box has a 2px solid outline. An optional box has a dashed one. A gated box keeps its own warn dash.

**The legend.** Under the drawing, `data-testid="harness-c4-legend"` lists four entries:
- Required, with its count at this level;
- Optional, with its count;
- Off or refused (the dashed line);
- CC0 or MIT brand mark.

### XR-M42: uncluttered labels and a hopping tag

**Spreading the centre.** In the force layout, two labelled nodes (agents and loops) repel each other 2.6 times as hard as other pairs. Each node's collision radius also keeps room for its label: 12 for an agent, 6 for a loop. The settled layout keeps every two agents or loops at least 20 units apart, edge to edge.

**Placing labels.** `placeLabels()` places the agents' and loops' labels, agents first and the busiest first. Each label takes the first of sixteen candidate places that covers no earlier label and no other node's dot and stays on the stage:
- above, below, right and left of its node;
- the four corners;
- the same eight, one line further out.

If no place is free, it takes the one that covers least. Once a drag moves nodes, the labels are placed again from where the nodes are.

**The hopping tag.** A tag hops across `hopOrder()`, the eight busiest agents and loops:
- It reads `<kind> · <label> · <n> links` and moves every `HOP_MS` (2.6 s), dropping in with a small bounce.
- It rests on a node that is hovered or focused.
- Under reduced motion it stays on that node, or on the busiest one, and never moves by itself or animates.
- The section carries `data-hop` and `data-hop-stops`.

### XR-AGENTS-AT-WORK: walking bots

On the Agents at work strip:
- **An awake bot** walks. It patrols 22px each way and turns at each end (`hub-walk`). Its name is turned back so it reads (`hub-walk-face`). Its head bobs a step at a time (`hub-step`).
- **Pace.** Each bot is out of step with the next, by `--walk-i`.
- **The page.** The strip clips sideways (`overflow-x: clip`), so a walker never widens the page.
- **Reduced motion.** It holds all three still, as for every `hub-` class.
- **Asleep.** An asleep bot stands still.
- **`data-working`** is `atWork()`'s count of awake agents that are not waiting on the owner. On the recorded runs it is above 0.

### DICT-RECONCILE: 11px in every card

`bespokePainter` hands each ported routine `minFontContext(g, 11 / s)`, where `s` is the routine's scale into the engine's 280 × 112 box:
- The context is a proxy of the real one, with methods bound to it.
- Any font it is given that is smaller than that floor is set at the floor (`clampFont`).

On a card the box is drawn at least 280 CSS px wide, so every word a picture draws is 11px or more. The cards' own text (chips, labels, definitions and meta) was already 12px or more and stays so.

### XR-MILESTONE-OVERNIGHT: a phone's Command Center

At 640px or narrower:
- **The head** is tighter, and its three quick actions keep one row.
- **The first screen's order** is the overnight strip, the milestone track, the Systems × Agents map, the night shift, then the asks.
- **The overnight strip** is one compact row, its counts scrolling sideways inside the card.
- **The milestone track** shows its labels without their detail lines.
- **The map** is at most 220px tall, without its hint line.

Below 1180px the strip's counts may shrink, so they no longer push the page sideways. The desktop layout at 1440 × 900 and 1280 × 720 is unchanged. The real-data gate now needs the strip and the track on a phone's first screen (`FIRST_SCREEN_PHONE`).

## Rules

- No new package. The marks are spec 0065's `BrandIcon`, the icons are lucide-react's, and the motion uses the existing keyframe vocabulary (three new `hub-` keyframes).
- Every new animation stops under `prefers-reduced-motion` and the `/profile` Reduce motion switch.
- The C4 diagram and the topology hold no hex colour and no randomness. The topology's only timer is the hop's one interval, cleared when it unmounts, when motion is reduced or when a node is pointed at.
- The real-data gate never writes a notebook path or note title. Its notebook pages are recorded under route keys.
- Every route still answers 200. No page scrolls sideways at 1440 × 900, 1280 × 720 or 390 × 844.

## Not in scope

- **The rest of `/runs`.** Its other labels, such as the home page's "Loops" quick action and the night shift's button, keep their words.
- **A collapsed trail.** A deep notebook trail shrinks its middle crumbs to ellipses; it does not fold them into a menu.
- **Redrawing the ported pictures.** They are not rearranged for their larger text: a label raised to 11px may run past the shape it names.

## Acceptance criteria

1. **UI-LAYOUT:** `services/web/tests/spec0068.test.ts` covers:
   - the notebook trail in `breadcrumb()`, and a notebook folder and note rendering no page trail and one flex h1 with its icon;
   - `/runs` headed Runs, and `/loops` still serving it;
   - the phone grid's `minmax(0, 1fr)`, the crumbs' ellipsis and the wrapped run id and receipt;
   - the harness's new checks.

   `tests/nav.test.ts` and `tests/command-center.test.ts` follow the new trail and heading. `scripts/test_realdata_visual_harness.py`'s `Spec0068` class covers `page_trails` and `overflow_x` failing the gate (the run's page included), `notebook_pages()`, and the keyed notebook pages passing and failing.
2. **XR-MI6:** `spec0068.test.ts` covers:
   - each box's mark and need, and each mark's CC0, MIT or in-house licence;
   - every mark inside its box and clear of its label at every level;
   - the server-rendered marks, need classes, legend and dashed-outline styles.
3. **XR-M42:** `spec0068.test.ts` covers:
   - no two labels overlapping, no label on another node's dot, every label on the stage, and a deterministic placement;
   - a gap of at least 20 units between every two agents or loops;
   - `hopOrder()`, and the server-rendered tag on the busiest node;
   - the interval's guards and the reduced-motion styles.

   `tests/spec0064-harness.test.ts` allows that one interval.
4. **XR-AGENTS-AT-WORK:** `spec0068.test.ts` covers:
   - `data-working` above 0 on the recorded working events and equal to `atWork()`'s count;
   - a walker per awake bot, and none and `data-working="0"` on a quiet hub;
   - the walk's non-zero sideways keyframe and its step;
   - the strip's sideways clip, and the reduced-motion freeze.

   `tests/spec0064.test.ts` and `tests/spec0054.test.ts` follow the new classes and keyframes.
5. **DICT-RECONCILE:** `spec0068.test.ts` covers:
   - `clampFont`, and `minFontContext` calling the real context with the clamped font;
   - all 1,501 ported routines painted through `bespokePainter` with no font under 11px once scaled (this test fails without the clamp, on routines such as `effect-words/catalogue#239`);
   - every font size in the dictionary's card styles at 11px or more.
6. **XR-MILESTONE-OVERNIGHT:** `spec0068.test.ts` covers the 640px block (its order, its one-row strip, its compact track and its shorter map), the unchanged desktop grid, the counts' shrink below 1180px, and the gate's `FIRST_SCREEN_PHONE`. `scripts/test_realdata_visual_harness.py` covers a phone's milestones off the first screen failing the gate.
7. **The checks:**
   - `python3 scripts/check_docs.py`;
   - `python3 -I scripts/test_realdata_visual_harness.py`;
   - `npm run lint`, `npm test` and `npm run build` in `services/web`.

## Decision log

- 2026-12-07: The run page's sideways scroll was fixed in the shell's grid (`minmax(0, 1fr)`), not on the run page, because any page with a long last crumb overflowed the same way.
- 2026-12-07: A notebook page's folders moved into the shell's breadcrumb rather than being dropped, so the folder links the old trail gave are kept in the one breadcrumb.
- 2026-12-07: The small text in the ported pictures is raised by the painter's context, not by editing the 13 imported packs. The packs stay byte-identical to their recorded sha256 (spec 0060), and one rule covers every routine.
- 2026-12-07: Labels are placed by a greedy pass over candidate places, and the centre is spread by a stronger repulsion between labelled nodes. A larger collision radius alone was tried first. The stage fit scaled the centre back down, the closest pair moved nearer, and five labels landed on other nodes' dots.
