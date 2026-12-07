---
id: SPEC-0060
kind: spec
title: The dictionary draws each word with the owner's own notebook picture (words 1 to 100 redrawn by hand), and every other entry with a concept picture labelled from its meaning
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner's review of /dictionary, 2026-12-06: only the 18 bookmark words had their own routines; the other 1,435 words and the 996 paper terms fell back on 16 repetitive templates, while the notebook already holds a hand-drawn Canvas 2D picture for almost every word"
done-evidence: "This spec's pull request, feat/spec0060-dictionary-bespoke-visuals"
supersedes: []
superseded-by:
---

# Spec 0060: The dictionary draws each word with the owner's own notebook picture

## Context

[Spec 0055](0055-complete-animated-visual-dictionary.md) put all 1,453 inbox words and all 996 terms of arXiv:2608.21156v2 on `/dictionary`, each with an animated canvas. Only words 1436 to 1453 had a routine of their own. Every other card came from sixteen seeded families, so the 241 `ui_layout` cards looked alike, as did the 200 `spatial_geometry` cards.

The owner's private notebook already draws almost every word. It has fourteen `*-ui.js` view scripts:

- **Thirteen drawing scripts**, about 0.9 MB in all. Each is Canvas 2D, with a small drawing kit (`col()`, `k()`, `rr()`, `arrow()`, `box()` and the like) and one hand-made draw routine per card.
- **A fourteenth,** `word-looks-ui.js`, only re-runs the others in several themes and draws nothing of its own.

Words 1 to 100 are the exception. `try-ui.js` and `lab-ui.js` draw them as live HTML and SVG from the notebook's own task and note data, so there is no Canvas 2D routine to port.

## Approach

```mermaid
flowchart LR
  subgraph Notebook["Private notebook (never linked)"]
    S["13 drawing scripts<br/>*-ui.js"]
  end
  I["scripts/import_dictionary_visuals.py<br/>(lexer · stubs · sanitizer · --check)"]
  subgraph Vis["services/web/src/lib/dictionary-visuals/"]
    P["packs/&lt;script&gt;.ts × 13<br/>(one lazy chunk each)"]
    X["packs/index.ts<br/>(dynamic imports)"]
    M["visuals-meta.json<br/>(pages, counts, paper matches, sha256)"]
    K["kit.ts<br/>(stub page · theme · painter)"]
    F["packs/foundations.ts<br/>(words 1–100, by hand)"]
  end
  E["dictionary-visual-engine.ts<br/>(concept pictures · scheduler)"]
  A["AnimatedTermVisual.tsx"]
  D["dictionary.ts<br/>(card.visual, card.visualFrom)"]
  S --> I --> P & X & M
  M --> D --> A
  F --> X
  X --> K --> A
  E --> A
```

### VIS-PIPELINE: thirteen packs, one per script

`scripts/import_dictionary_visuals.py` (Python standard library) takes the scripts' folder as `--source-dir`, an argument, because the notebook is private. It keeps only each script's sha256. Its small JavaScript lexer knows comments, strings, template literals and regular expressions. With it, the script writes `packs/<script>.ts` for each script: the script's own code, wrapped in `export default async function run(scope, input)`, with these changes and no others:

| Change | Why |
|---|---|
| Every comment is dropped | they name people, notes and paths |
| `canvas()` and `pix()` hand each card's routine to `scope.card()` instead of making a `<canvas>` | the web app owns the canvas, its size and its loop |
| `rgb()` answers from the web app's theme; `tick()` and `style()` do nothing; `REDUCE` is false | the scheduler handles animation, styles and reduced motion |
| The source tables and links (`SRC` when it is an object, `BM`, `defLink`, `linkTo`, `linkOut`, `seenIn`, `bmLabel`) are empty stubs | they only build the notebook page's links |
| In strings, `var(--font-monospace)` becomes a real monospace stack | a canvas cannot read a CSS variable |
| `--owner-name`'s name, in any case, becomes "the owner", or `theOwner` for an identifier; a URL holding it is dropped | the repository is public |
| A path into the notebook is dropped | nothing here links into it |
| The networking pictures' private example addresses become RFC 5737 documentation addresses (hosts to `192.0.2.x`; routes to `192.0/16`, `192.0.2/24`, `192.0.2/26` and `to 192.0.2.7`, so the longest-prefix lesson still holds; the subnetted block to `192.0.2.0/24` with `/26` subnets; an FTP `PORT` payload to `192,0,2,2`). The RFC 1918 block in the private-ranges card is written in its short form `10/8`. Two NAT host boxes are widened from 40 to 46 px to fit. | no tracked or built file holds an address `ci/image` refuses, and each picture keeps its lesson |

Each pack keeps the script's own page logic, `render()` included. The kit runs it against a stub page (plain objects, no DOM), so a card's number comes from the same `*-n` label the notebook shows. A routine is kept under that number.

`packs/index.ts` has one `() => import('./<script>')` per pack, and two for the hand-drawn pack (see VIS-FOUNDATIONS). A page fetches only the packs its cards use. Next.js puts each pack in its own chunk; none is in `/dictionary`'s first load, which is about 149 kB of client JavaScript.

`visuals-meta.json` holds:

- the packs;
- each pack's pages and word numbers;
- the counts;
- the paper-term matches;
- each source's and each generated file's sha256.

The `--check` mode works with or without the scripts:

- **Without them,** as in CI, it rereads the files and fails on:
  - a sha256 that is not the meta's;
  - a pack not in the meta;
  - pages that disagree with `words-entries.json`'s draw keys;
  - any forbidden text: a private 10.x or 100.x address, a tailnet name, a private key, a home folder path, the notebook repository's name, or a tool's private folder.
- **With them,** it also rebuilds every file and fails on any byte of drift.

### VIS-FOUNDATIONS: words 1 to 100, drawn by hand

`packs/foundations.ts` draws words 1 to 100. It is written by hand, not generated, and it is typed TypeScript with no `@ts-nocheck`. Each word's routine redraws the example the notebook shows for it, in Canvas 2D on the same 220 × 80 box, with fixed sample data (`Hub`, `Tasks`, `Notes`, `Web`, `API`) where the notebook reads its live counts. Some examples:

- **Page layouts:** the bento grid's unequal tiles with the hero tile lit, the stratified layout's four KPI tiles over two bands, the screenfit's one locked frame of three panes, tabs whose active tab cycles, a breadcrumb `Projects › Hub › Task` stepping deeper, and a fold that opens and shuts.
- **Numbers and charts:** a counting KPI tile, a `▲ +12%` delta, a 14-point sparkline with a moving dot, a filling bar, a sweeping ring, a stacked bar, a 7 × 8 heatmap, four small multiples on one scale, and a treemap.
- **Time, boards and plans:** a timeline, a Gantt chart with a playhead, a Kanban card gliding across `Todo / Doing / Done`, a tech tree unlocking, a metro map, and PERT, critical-path, goal and AND/OR trees.
- **Look and feel:** a type scale, a live contrast ratio measured on the current theme's own colours, colour roles, component variants and a breakpoint folding three columns into one.
- **Charts and metaphors (65 to 100):** each chart type, and a code city, a factory, a neural map, an orrery, a garden, an archipelago, a growth replay and a weather report.

It runs in the kit like a ported pack:

- **Registration:** for the page it is asked for (`words`, `more-words` or `words-3`), it builds a stub card for each word (a `*-n` number and a bold name) and hands its routine to `card()`.
- **Loading:** `packs/index.ts` loads it for the words' own draw-key pack names, `try` and `lab`. Both names load one chunk.
- **The theme:** it reads only the notebook's colour variables (the table below), so it holds no hex colour, and `slate.test.ts` checks it like any other source file. Each run keeps its own palette, so two of its pages never share a stale theme.

`scripts/import_dictionary_visuals.py` keeps the file as it is. It lists `try` and `lab` in the meta's `packs` and `hand_drawn`, counts their pages, matches paper terms to their words and records the file's sha256, so `--check` fails on an unrecorded edit.

### VIS-BESPOKE: the kit and the painter

`src/lib/dictionary-visuals/kit.ts` runs a pack's page once and keeps its cards. It does three things:

- **The theme.** The notebook's variables map onto the slate tokens (`tokens.css`), in dark and in light:

  | Notebook variable | Slate token |
  |---|---|
  | `--background-primary` | `--bg` |
  | `--background-secondary` | `--surface` |
  | `--text-normal` | `--text` |
  | `--text-muted` | `--muted` |
  | `--interactive-accent` | `--accent` |
  | `--color-red` | `--danger` |
  | `--color-orange` | `--cat-2` |
  | `--color-yellow` | `--warn` |
  | `--color-green` | `--cat-3` |
  | `--color-cyan` | `--info` |
  | `--color-blue` | `--cat-1` |
  | `--color-purple` | `--brand-gemini` |

  A theme change reruns the script's own colour reader, as the notebook's `css-change` event did. The script's `C.dark` follows the theme.
- **The painter.** `bespokePainter()` scales the routine's box into the engine's 280 × 112 box and clips to it:
  - the box is 220 × 80, or 198 × 69 for words 101 to 138's pixel grid;
  - the state is reset each frame;
  - the engine's cycles become milliseconds, one cycle a second, with the still frame at 1.5 s, the moment the notebook held under reduced motion.
- **Failure.** If a routine throws, the card draws its concept picture from then on and the error is counted in `window.__HUB_DICTIONARY_BESPOKE__` (`packs`, `pages`, `cards`, `errors`, `failedPages`).

`AnimatedTermVisual.tsx` loads the pack for a card's `visual` draw key and paints it with spec 0055's one scheduler: one `IntersectionObserver`, one loop, a pixel ratio of at most 2 and a still frame under reduced motion. Until the pack arrives, the canvas holds its background. An X-research word shows its spec 0055 redraw in the meantime. A pack that fails to load leaves the concept picture.

The canvas carries:

- `data-visual`: `bespoke` or `concept`;
- `data-painter`: `bespoke`, `concept` or `pending`;
- `data-routine`: `notebook:<draw key>` for a ported routine.

Each card's tags carry a **notebook** chip, or **notebook · as #n** for a paper term that borrows word n's picture, or a **concept** chip.

### VIS-COVERAGE: which entries the notebook draws

| Entries | Picture | Count |
|---|---|---|
| Words 101 to 1453 | their own notebook routine | 1,353 |
| Words 1 to 100 | their own hand-drawn routine (`packs/foundations.ts`) | 100 |
| **All words** | **their own routine** | **1,453 of 1,453** |
| Paper terms that name a ported word | that word's routine | **99 of 996** |
| Other paper terms | concept picture | 897 |
| The 48 word versions (`word-versions-ui.js`: four looks each for 12 words, 9a to 323d) | ported and tested; no card shows them | 48 |

In all, 1,501 routines draw: 1,353 ported words, 100 hand-drawn words and 48 versions.

The 1,353 words by script:

| Script | Words |
|---|---|
| `vocabulary-words` | 263 |
| `effect-words` | 230 |
| `gap-words` | 169 |
| `method-words` | 149 |
| `new-category-words` | 146 |
| `networking-words` | 108 |
| `round-two-words` | 96 |
| `crypto-words` | 57 |
| `wall-words` | 46 |
| `words` | 38 |
| `agent-design-words` | 33 |
| `bookmark-animation-words` | 18 |

Every card on `/dictionary`'s first page (words 1 to 24) now draws its own picture.
A paper term matches when its term, or a part of it in brackets, equals a ported word's term (case, punctuation and a plural `s` aside). For a term of two or more words, one of the word's other names also counts. Among equal matches, the agent-design words (1403 to 1435, the paper's own terms) come first, then the lowest number. The hand-drawn words count as ported. Five homonyms, checked by hand, are left to their concept picture: the paper's ACE, HARBOR, base, validators and state (an agent's or a system's state, not word 62's look of a button). With the hand-drawn words the count stays at 99: their only new name matches were `state` and `states`.

### VIS-CONCEPT: the concept picture

The sixteen families keep their layouts, one per kind of entry, and their animation. What they write changes:

- **The term:** each now writes the entry's own term, cut to fit, where it used to write a chip of its first word.
- **The parts:** each now labels its parts with words of the entry's meaning: the pipeline's stages, the state machine's states, the handshake's messages, the ontology's classes, the radar's entries, the graph's nodes, the orchestrator's tasks, the layout's tiles, and so on. These replace the fixed `in → parse → score → out`, `class 1` and `model A`.
- **Where the words come from:** `conceptLabels()` picks them deterministically:
  - the entry's short other names first;
  - then the words of its definition nearest the term.

  It leaves out stop words, citation brackets, numbers, the term's own words and the paper manifest's stock phrases ("A method or system the paper names only in a figure or table…").
- **Text:** never under 11px.

## Rules

1. The packs are self-contained: nothing reads the notebook at build or run time, and only `packs/index.ts` imports a pack, dynamically.
2. No tracked or built file holds a private address, a tailnet name, a home folder path, the notebook repository's name, or the owner's name.
3. A ported routine that throws never stops a frame or another card: its card falls back to its concept picture.
4. No new dependency: TypeScript, Canvas 2D and the Python standard library. No decision record is needed. The exit path is to delete `dictionary-visuals/` (the generated packs and the one hand-drawn pack) and clear `visual` on the cards, which returns every card to its concept picture.

## Not in scope

- **Live data in words 1 to 100:** the hand-drawn routines use fixed sample data. They do not read the notebook's tasks or notes, as its HTML examples do.
- **Showing the 48 word versions as cards:** they have no word number.
- **Raising the ported routines' own text to 11px:** they keep the notebook's sizes (7 to 12px on the 220 × 80 box, drawn about 1.27 times larger), because their layouts are measured for them.

## Acceptance criteria

### Automated

In `services/web/tests/spec0060.test.ts`:

1. **VIS-PIPELINE:** `lists the thirteen drawing scripts and the hand-drawn pack, each at its recorded sha256, one dynamic import each` (fifteen imports; no other file imports a pack statically).
2. **VIS-BESPOKE:**
   - `runs each pack page and keeps exactly the words its draw keys name, each under its own term` (1,453 words, 48 versions);
   - `draws every one of the 1,501 routines (1,453 words and 48 versions) at t = 0 and t = 1.2, dark and light, without a throw` (a strict 2D context with only the real API's methods; 6,004 draws, 0 errors);
   - **VIS-FOUNDATIONS:** `draws words 1 to 100 by hand, each its own picture, in the theme's colours and with no hex literal` (100 distinct pictures, each different in dark and light and changing over time; no `@ts-nocheck`);
   - `reads the theme: the same routine paints with the dark tokens in dark and the light ones in light`;
   - `paints a ported routine through the engine scaled into its 280 x 112 box, and falls back to the concept picture if it throws`.
3. **VIS-COVERAGE:**
   - `draws all 1,453 words with their own routine: 1,353 ported, words 1 to 100 drawn by hand`;
   - `draws the paper terms that name a ported word with that word's routine, the agent-design words first` (99; the five homonyms excepted);
   - `labels every concept picture with the entry's own term and words from its meaning, at 11px or more`.
4. **VIS-UI:** `renders a ported word's canvas as the notebook's, a matched paper term's too, and a concept one otherwise` (the default first page: 24 of 24 cards bespoke).
5. **VIS-HYGIENE:**
   - `has no private address, tailnet name, home folder, notebook name or owner's name in src/lib/dictionary-visuals`;
   - `has none of them in the built .next output either` (runs when `.next` exists). The address and path patterns cover the whole build. The owner's name is checked in the dictionary's own chunks, because pages outside this spec already name the owner.

In `scripts/test_import_dictionary_visuals.py`: the lexer, the stubs, the sanitizer, the paper-term matches, and `--check` on the repository's packs and on a tampered copy.

CI runs `python3 -I scripts/import_dictionary_visuals.py --check`.

### Verification

Run on 2026-12-06:

- **Docs and scripts:** `python3 -I scripts/check_docs.py` and `python3 -m unittest discover -s scripts -p 'test_*.py'` pass.
- **Web app:** in `services/web`, `npm run lint`, `npm test`, `npm run contract` (against a local `next start`) and `npm run build` pass.
- **Hygiene:** `ci/image`'s pattern over `services/web/.next` finds 0 matches.
- **Screenshots:** Playwright Chromium against the built app took ten 1440px screenshots of `/dictionary`:
  - the default page, dark and light;
  - a words page, dark and light;
  - agent design (words 1393 to 1416);
  - effects (words 145 to 168);
  - networking (words 1249 to 1272);
  - crypto;
  - the paper terms;
  - a search of the paper terms.

  Every page showed 24 cards with 24 distinct pictures (23 on the two paper pages, where two spellings of "agent coordination" share word 1426's picture). There were no console or page errors and no routine error, and every bespoke canvas left its pending state.
- **Words 1 to 100, drawn by hand:** after VIS-FOUNDATIONS, the same harness took eight more 1440px screenshots: the default page (words 1 to 24) dark and light, and words pages 2 to 5 (words 25 to 120), pages 3 and 4 in both themes. Every one showed 24 cards, all 24 bespoke and all 24 distinct, with no console, page or routine error. `npm test` passes 729 tests, `npm run contract` 63, and `ci/image`'s pattern finds 0 matches over the rebuilt `.next`.
