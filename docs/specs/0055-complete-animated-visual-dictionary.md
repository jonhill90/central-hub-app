---
id: SPEC-0055
kind: spec
title: The complete animated visual dictionary, every inbox word and every term of arXiv:2608.21156v2, with the paper's word index
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner's Wave 4 brief, 2026-12-06: itemize every word or term in the PDF and make sure it is in the dictionary along with all the words in the inbox, using the animated visuals; no new dependency, no static placeholder, and spec 0051's gate still passing with zero loop rows"
done-evidence: "This spec's pull request, feat/wave4-spec0055-complete-animated-dictionary"
supersedes: []
superseded-by:
---

# Spec 0055: The complete animated visual dictionary

## Context

Spec 0050's `/dictionary` held 18 of the hub's own terms, each a still SVG. The owner keeps two far larger lists in the private notebook:

- **The words inbox:** 1,453 numbered words (1 to 1,453, no gap), each with other names, a category, a definition, when to use it and a drawing. Words 1436 to 1453 are the X-research bookmark words spec 0054 built components for; spec 0054 left their dictionary cards to this wave.
- **The paper:** *Graph Engineering in the Era of LLM Agents: From Individual Intelligence to System Intelligence* (arXiv:2608.21156v2, 64 pages). Its manifest lists 996 terms, each with its pages, frequency, definition and context, and an index of the paper's 5,190 normalized non-stopwords, each with the pages it is on.

The owner's ask: every word and term of both in the dictionary, each with an animated picture.

## Approach

```mermaid
flowchart LR
  subgraph Notebook["Private notebook (never linked)"]
    W["words manifest<br/>1,453 words"]
    P["PDF manifest<br/>996 terms · 5,190-word index"]
  end
  I["scripts/import_dictionary_data.py<br/>(--check parity)"]
  subgraph Data["services/web/src/lib/dictionary-data/"]
    D1["words-entries.json"]
    D2["pdf-terms.json"]
    D3["pdf-vocab-index.json"]
    D4["manifest-meta.json"]
  end
  L["src/lib/dictionary.ts<br/>(server: filter, search, page)"]
  A["GET /api/v1/dictionary"]
  G["app/dictionary/page.tsx<br/>(first page on the server)"]
  E["src/lib/dictionary-visual-engine.ts<br/>16 families · 18 routines · scheduler"]
  C["components/dictionary/*<br/>explorer · AnimatedTermVisual"]
  W --> I
  P --> I
  I --> Data --> L
  L --> A --> C
  L --> G --> C
  E --> C
```

### DICT-IMPORT: the data

`scripts/import_dictionary_data.py` (Python standard library) reads the two manifests, whose paths are arguments, and writes four files with one entry per line:

| File | Holds |
|---|---|
| `words-entries.json` | the 1,453 words: `word_id`, `term`, `aka`, `category`, `definition`, `when`, `visual_family`, `draw_key`, `source_group` |
| `pdf-terms.json` | the 996 terms: `id`, `term`, `normalized`, `category`, `pages`, `frequency`, `definition`, `context_snippet`, `visual_family` |
| `pdf-vocab-index.json` | the 5,190 words, each with its sorted 1-based pages |
| `manifest-meta.json` | the counts, the paper's arXiv id, title, pages and sha256, both manifests' sha256, the family list and each data file's sha256 |

What the import leaves out or changes:

- **Left behind:** the bookmark links and handles.
- **Renamed:** a name given with `--owner-name` is written "the owner".
- **Never kept:** a path into the notebook or a home folder; the check refuses one in the data.

How an entry gets its `visual_family`:

- **Words 1436 to 1453:** `x_research_motion`.
- **Every other entry:** one of sixteen families, by keyword stems. The term counts three times, the category twice and the definition once.
- **A tie, or no hit:** a stable hash of the entry decides. A paper term with no hit first falls back on its category (a benchmark is a benchmark radar).

The `--check` mode works with or without the manifests:

- **Without them,** as in CI, it rereads the files and fails on:
  - a broken count;
  - a gap in 1 to 1,453;
  - an unknown family;
  - a sha256 that is not the file's.
- **With them,** it also rebuilds every file and fails on any byte of drift.

### DICT-ENGINE and DICT-BOOKMARK-WORDS: the pictures

`src/lib/dictionary-visual-engine.ts` is Canvas 2D only, with no dependency. Every routine draws in a 280 × 112 box and is a pure function of the time.

- **Sixteen families:**
  - `graph_topology`, `agent_orchestration`, `pipeline_flow`, `memory_retrieval`;
  - `evaluation_metric`, `security_boundary`, `network_packet`, `ui_layout`;
  - `spatial_geometry`, `data_structure`, `state_machine`, `protocol_handshake`;
  - `benchmark_radar`, `ontology_hierarchy`, `consensus_vote`, `probability_wave`.

  Each is seeded by FNV-1a over the entry's key, term and category. The seed fixes the layout, hues, counts, variant and speed. A chip on the picture carries the term's first word.
- **Eighteen routines,** one per word 1436 to 1453, redrawn from the owner's words page for them on its 220 × 80 box scaled to fit:
  - verb tag, neighbour spotlight, agent orb, proof trail, evidence-grade cells, ray hub;
  - hologram pedestal, night-shift grid, terminal agent tree, verified stamp, search fan, verdict sorter;
  - one scene per agent, swarm plume, default if no reply, stat sheet, escalation bar, entropy trace.

  Each routine's still frame lands on its telling moment.
- **Text:** `text()` never sets a font under 11px. Under the bookmark routines' scale it undoes that scale first, so 11px is real pixels. Cards are at least 280px wide, so a card never shrinks it.
- **Colours:** the theme's tokens, reread when the theme changes. The engine names no hex colour.

The scheduler, `createVisualScheduler()`, runs every canvas on the page:

- **One observer:** a single `IntersectionObserver` for every canvas.
- **One loop:** a single `requestAnimationFrame` loop that paints only the canvases on screen and stops when none is.
- **Pixel ratio:** at most 2.
- **Reduced motion:** under `prefers-reduced-motion: reduce`, or `html[data-motion="reduced"]` from `/profile`, one still frame at t = 0.5 and no loop.
- **No leaks:** removing the last canvas disconnects the observer and the theme watcher.
- **Metrics:** its numbers are published as `window.__HUB_DICTIONARY_METRICS__`.

### The page

The server renders the first 24 cards for the address (`?source=`, `?category=`, `?q=`, `?page=`). The browser asks `GET /api/v1/dictionary` for every page after that. The 1.3 MB of data stays on the server; the page's HTML is about 85 kB.

| Part | What it shows |
|---|---|
| Coverage strip | **2,449** animated cards: **1,453** inbox words and **996** paper terms; **5,190** searchable paper words with page locators |
| Source pills | All (2,449), Inbox Words (1,453), PDF Terms (996), X-Research Motion (18 · #1436–1453) |
| Search and category | a debounced (180 ms) search over term, other names, category, definition, when to use, context and `#n`; a category menu for the source |
| PDF full-text word index | for a search, each word of it found in the 5,190-word index with every page, words that start with it, and the pages all its words share |
| Cards | 24 a page, each with its picture, number or PDF badge, family, term, other names, definition, category and pages |
| Pager | Previous, Next, Page n of m, and jump to a page |
| Drawer | the whole entry (definition, when to use, the paper's context, every page), the family and draw key, and a larger picture with Pause and a scrub slider |

Search matches every word of the query. A query that matches nothing is retried on its letter-and-digit parts, so `pass@k`, which is not in the paper, still finds `pass` on page 18. The best matches come first: an exact term, then a term prefix, a term, another name, then the rest.

It replaces spec 0050's 18-term `/dictionary`: `visual-dictionary.ts`, `VisualDictionaryClient.tsx`, `VisualDiagramSvg.tsx` and their `vd-*` styles are gone. The page keeps its place in the menu and the palette.

## Rules

1. Every one of the 2,449 entries draws an animated canvas. No entry has a still image, an emoji or a placeholder.
2. Only a canvas on screen is animated. Under reduced motion none is.
3. No new dependency: React, TypeScript, CSS and Canvas 2D.
4. Only the server reads the dictionary data. No file under `src/components/dictionary/` imports it.
5. No tracked file links into the notebook or names the owner.

## Not in scope

- **The words pages' 48 versions and 39 unnumbered entries:** they have no word number.
- **Copying the words pages' drawings for words 1 to 1435:** their pictures come from the sixteen families.
- **Editing an entry:** the dictionary is read-only, and changes come in by rerunning the import.

## Acceptance criteria

### Automated

In `services/web/tests/spec0055.test.ts`:

1. **DICT-IMPORT:**
   - `holds all 1,453 numbered words, ids 1..1453 with none missing, and every field the spec names`;
   - `holds all 996 paper terms, each with its pages, and the 5,190-word index of sorted pages`;
   - `states the exact counts and sources in manifest-meta.json, each data file at its recorded sha256, and no private path`.
2. **DICT-ENGINE and DICT-BOOKMARK-WORDS:**
   - `maps every one of the 2,449 entries to a known family, with 0 unmapped`;
   - `binds all 18 X-research words, 1436 to 1453, to routines of their own, named as the manifest names them`;
   - `animates every one of the 2,449 cards (0 static): two moments of each draw differently, and each is deterministic`;
   - `seeds each picture from the entry: cards of one family differ from each other`;
   - `draws no text under 11px in any card, in real pixels, and draws text on every card`;
   - `clamps the device pixel ratio to 2`.
3. **The scheduler:**
   - `paints a still frame at once and animates only the canvases on screen`;
   - `under reduced motion draws one still frame at t = 0.5 and never starts the loop`;
   - `sizes each canvas at a device pixel ratio of at most 2`.
4. **Search and pages:**
   - `finds inbox words, paper terms and the X-research words by name or number` (`Verb tag`, `#1453`, `graph engineering`, `ontology`);
   - `shows every page of the paper a searched word is on, for any of its 5,190 words` (`graph engineering`, `ontology`, `pass@k`);
   - `pages in 24s with the page clamped, and filters by source and category`;
   - `answers GET /api/v1/dictionary with one page, the word index and, asked, the categories` (validated against `openapi/hub-api.yaml`'s `DictionaryPage`).
5. **The page:**
   - `renders the coverage strip, the four source pills and the first 24 animated cards on the server`;
   - `opens on the address: the X-research words with their own routines, a search with its page index`;
   - `keeps the data on the server: no browser-side file imports the dictionary data, and cards are never under 280px`.
6. **The import:** `scripts/test_import_dictionary_data.py` checks the family rules, the owner-name rewrite and `--check` on the data in the repository. CI's docs job runs `python3 -I scripts/import_dictionary_data.py --check`.
7. **Earlier specs still hold:**
   - `contract/openapi.test.ts`: the path list, with `/api/v1/dictionary`;
   - `tests/slate.test.ts`: no hex colour outside `tokens.css`, and the accent only where it may be;
   - `tests/seam.test.ts`: the data seam;
   - `tests/spec0050.test.ts`: `/dictionary` stays in the menu;
   - `tests/harness.test.ts`: `/harness` lists the new operation (87 in all).

### Manual

1. **The real-data gate:**
   - **How:** [run the real-data visual harness](../runbooks/run-the-real-data-visual-harness.md) with `--mode gate` against the notebook's `facts-graph.sql`, on a clean commit.
   - **Expect:** exit 0, `gate_pass` true, `git_dirty` false and `loop_rows` 0, with `/dictionary` at status 200 and no console or page error in every viewport.
2. **In a browser:**
   - **Where:** `/dictionary`.
   - **Expect:**
     - the first screen in well under 500 ms;
     - the X-Research Motion pill showing 18 distinct moving pictures;
     - only on-screen canvases counted as visible in `__HUB_DICTIONARY_METRICS__`;
     - a search for `graph engineering` listing the paper's pages for both words;
     - with reduced motion, still pictures and `running` false.
