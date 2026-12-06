---
id: SPEC-0052
kind: spec
title: /facts draws the notebook's real fact graph as constellations, with each entity's own label and kind, its values folded in, labels that never overlap, and the graph on the first screen
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner's Wave 1 brief, 2026-12-06: make the knowledge graph look good on the real data (the live page showed All 50, other 26 and a ring of 26 unlabelled stick figures in green fog below the fold); a graph read bounded apart from the API, entity kinds and labels from the entities table, values as attributes, constellation clusters, crisp labels at the fitted zoom, the canvas above the fold on 1440x900, and spec 0051's gate passing in all three viewports; no new dependency"
done-evidence: "This spec's pull request, feat/wave1-spec0052-facts-realdata-constellation"
supersedes: []
superseded-by:
---

# Spec 0052: the real fact graph on /facts, as constellations, above the fold

## Context

[Spec 0051](0051-real-data-visual-verification-harness.md)'s baseline measured the live `/facts` against the notebook's own export: 224 entities, 224 evidence rows, 858 facts. It drew:

- 50 of the 858 facts;
- 26 entity nodes, all of kind `other`;
- 49 value leaves and 1 edge between two entities;
- no label;
- a canvas starting at 930 px on a 1440×900 screen, below the first screen.

The causes were in the data path, not the paint:

- **The fetch:** the graph used the table's bound (`LIMIT_DEFAULT` 50) and its alphabetical order, so it read 25 `area:*` subjects' descriptions and statuses.
- **Values as nodes:** a fact with a plain value (`description`, `status`, `url`, …) was drawn as a leaf node.
- **Kinds:** the kind model knew only the runtime's prefixes (`agent`, `system`, `host`, `db`, `run`), never read the `entities` table, and drew one orbit a kind.
- **Labels:** drawn only at zoom 0.75 and over, and as machine ids; the fitted zoom was about 0.5.
- **The canvas:** a `--cat-3` radial wash and `shadowBlur` halos made the green fog.

This spec fixes each one and keeps spec 0050's interactions. It adds no dependency: Canvas 2D, CSS, TypeScript and React only.

## Approach

```mermaid
flowchart LR
  subgraph Server["Server: app/facts/page.tsx"]
    Q["query(): the table and the API<br/>LIMIT_DEFAULT 50, LIMIT_MAX 200"]
    G["queryGraph(): view=graph only<br/>GRAPH_LIMIT 1000, relationships first<br/>+ SELECT entity_id, kind, label FROM entities"]
  end
  G --> B["buildLivingGraph<br/>values folded into attrs<br/>kind from entities.kind, then prefix<br/>up to NODE_CAP 250 entities, busiest first"]
  B --> S["seedConstellation<br/>each entity hangs off its busiest neighbour<br/>hubs packed on a spiral, stretched to the stage"]
  S --> F["stepLayout<br/>parent springs, weak cross-links,<br/>repulsion, collision, gravity"]
  F --> C["Canvas: dot grid, glow discs,<br/>curved gradient edges"]
  F --> L["placeLabels<br/>greedy, never overlapping,<br/>busiest first, degree x zoom fade"]
  C --> M["window.__HUB_GRAPH_METRICS__<br/>spec 0051's gate"]
  L --> M
```

### The graph's own read (`src/lib/facts.ts`, `src/lib/facts-pg.ts`, `src/lib/hub.ts`)

- **`queryGraph`:** the same filters as `query`, its own bound `GRAPH_LIMIT` (1000), and the API's order behind one more key: facts whose object is a row of `entities` (relationships) come before values. A cut therefore keeps the graph's edges first.
- **Its limit:** `GRAPH_LIMIT`, unless the address names a `limit`; then that limit, which `parseFactQuery` already bounds at `LIMIT_MAX`.
- **Entity rows:** in the same read-only transaction it reads `SELECT entity_id, kind, label FROM entities` for every entity the facts name, with one bound array (`= ANY($1::text[])` in PostgreSQL, `json_each(?)` in SQLite). `facts_reader` already holds `SELECT` on `entities`: spec 0051's harness grants it, as facts-db does. It answers `entities: Record<id, {kind, label}>`.
- **Runtime facts:** `loop.runtime_facts` are merged and ordered the same way.
- **Only for the graph view:** the page calls `queryGraph` only when it renders `view === 'graph'`, so `/api/v1/facts`, the table and the cells keep `LIMIT_MAX` and their answer unchanged. A graph picked in the browser after another view loads the page again, so it gets the graph's read.
- **`http` mode:** the contract has no graph read. `httpHub.queryGraph` asks `/api/v1/facts` with at most `LIMIT_MAX` and answers no labels, and the graph falls back to prefixes.

### Kinds from the data (`src/lib/facts-graph-layout.ts`)

- **`ENTITY_KINDS`:** the runtime's kinds plus the notebook's, each with its own glyph and colour token:
  - `project` (P, `--cat-1`), `area` (◎, `--cat-3`), `note` (N, `--muted`);
  - `research_batch` (RB, `--info`), `handbook_page` (HB, `--warn`), `repository` (G, `--text`, drawn with `brandMark('github')`);
  - `decision` (Δ, `--cat-2`), `requirement` (§, `--danger`).
- **`entityKind(id, kind)`:** the `entities` table's `kind` first, then the id's prefix, else `other`.
- **`isEntity`:** a URL is never an entity. With the entities table read, an object is an entity only when it is a row or some fact's subject.

### Values are attributes (`src/lib/living-graph.ts`)

- **`buildLivingGraph(facts, NODE_CAP, { meta, showValues })`:**
  - **Values:** each value is folded into its subject's `attrs` (predicate, value, fact id). They show in the inspector (with their evidence) and the hover card.
  - **Show values** (off by default) draws them as leaves again.
- **The cap:** entities are taken by degree, most connected first, up to `NODE_CAP` (250). Each node's `label` is the table's label cut to `LABEL_MAX` (24) with an ellipsis; `name` keeps the whole label.

### Constellations, not orbits

- **`seedConstellation(g, aspect)`:**
  - **Parents:** every entity hangs off its busiest neighbour (more links, then an anchoring kind, project before area, then id). That gives a forest whose roots are the hubs.
  - **Discs:** bottom up, each node gets a disc that holds its members on a ring.
  - **Hubs:** packed largest first at the first golden-angle spiral point where they overlap nothing, the spiral stretched to the stage's width over height.
  - **Members:** top down, each member sits on its parent's ring, in a fan facing away from the parent's own parent.
- **`stepLayout`:**
  - **Parent edges:** a firm spring at the seeded length.
  - **Other edges:** a weak tie (0.0006).
  - **Every pair:** a little repulsion, and no two discs overlap.
  - **Gravity:** weak, and stronger across the stage's short side.
- **The browser:** it seeds and settles 200 steps at once, then lets the last part animate. The view follows the settling graph until a person pans, zooms or focuses.

### The picture (`src/components/LivingKnowledgeGraph.tsx`, `src/styles/app.css`)

- **Backdrop:** the theme's canvas (`--bg` in the dark theme, `--surface` in the light one) with a 24 px `--canvas-dot` grid. The radial wash and every `shadowBlur` are gone.
- **Nodes:** solid discs in their kind's colour with a rim in the canvas colour, and the glyph or brand mark once the disc is 7 px or more. With Hologram on, hill90's layered alpha glow discs (`[2.4r, .035]`, `[1.8r, .07]`, `[1.35r, .12]`) go under them.
- **Edges:** a gentle quadratic curve with a linear gradient between the two ends' kind colours, fainter the longer it is (`max(.1, min(.5, 140 / (len + 60)))`).
- **Guide rings:** each hub has a dashed ring round its members.
- **Neighbour Spotlight:** hovering or picking a node dims every other node to 0.12 and lights its edges, each with a wide faint lens streak under it and energy pulses. Its predicate tags show when it has at most 24 edges. A hover card shows its name, kind, link count and first four values.
- **The inspector:** the label, the kind and the id; the values with their evidence; the blast radius, the path finder and each fact's provenance.
- **Idle:** with no touch in 24 hours the legend says "No agent touched this graph in the last 24h", not "0 recent touches".
- **Kind pills:** they count the real kinds (`project 38`, `area 42`, `note 24`, `research batch 63`, `handbook 41`, `repository 16` on the notebook's export). The kind filter keeps an edge only when both its ends' kinds are kept.

### Labels (`placeLabels`, `labelAlpha`)

- **Where they are drawn:** in stage pixels after the world transform, so they stay crisp at any zoom. Each has a 3.5 px halo in the canvas colour: 12 px semibold for the 12 busiest and anything spotlit, 11 px for the rest.
- **The fade:** `labelAlpha` ports hill90's `labelAlphaFor`. The 28 busiest and anything spotlit are always full. Any other fades in from its degree (`min(deg / 6, 1) × .55`) plus the zoom (`clamp((k − .8) / .7) × .7`); one under 0.45 is not drawn.
- **Placement:** greedy, nodes in order (spotlit first, then by degree). Each label is tried below, above, right and left of its disc and kept at the first spot wholly on the stage that overlaps no kept label. So the overlap is 0 by construction, and every label's centre is on the stage.

### The first screen (`src/app/facts/page.tsx`)

- **The head:** one line: the title, the graph's size and **Assert Fact**.
- **Folded away:** **About this view** (the description) and **Filter query** (the GET form, open when the address has a filter). They sit beside the answer's count.
- **The strip:** spec 0030's grade, freshness and supersession strip is one line beside the view switch and opens to the whole strip.
- **The graph's toolbar:** two rows (tools; grade and kind pills). The time scrubbers are in a **Time travel** disclosure under the stage, with the legends.
- **Width:** `main` may be 1440 px wide on `/facts`, and the stage is `clamp(420px, 62vh, 680px)` tall.

### Measured on the notebook's real export

The harness ran in `--mode gate` on this branch against `facts-graph.sql`, sha256 `e8c66c56c1b9f38111021f7cca0aa079a6434322b1ab097d1242af907bedca05`. The database held 224 entities, 224 evidence rows and 858 facts, `counts_match_header` true and 0 `loop` rows. These are the numbers in its `metrics.json`:

| | desktop-dark | desktop-light | mobile-dark |
|---|---|---|---|
| `facts_loaded` / `drawn_facts` | 858 / 858 | 858 / 858 | 858 / 858 |
| `rendered_entity_nodes` | 224 | 224 | 224 |
| `entity_edges` | 317 | 317 | 317 |
| `literal_leaf_nodes` | 0 | 0 | 0 |
| `share_kind_other` | 0 | 0 | 0 |
| `visible_labels` | 25 | 25 | 17 |
| `label_overlap_ratio` | 0 | 0 | 0 |
| fitted `zoom` | 0.5647 | 0.5647 | 0.2431 |
| stage | 1142×556 | 1142×556 | 356×438 |
| canvas top (`first_canvas_top`) | 298 px | 298 px | 611 px |

`gate_pass` is true and the run exited 0. Every page answered 200 signed in, with no console error, page error or 5xx answer. The six kinds are `research_batch` 63, `area` 42, `handbook_page` 41, `project` 38, `note` 24 and `repository` 16. The 7 entities with values only (6 areas and 1 project) are drawn on their own.

## Non-goals

- **A graph endpoint in the API.** `/api/v1/facts` and the OpenAPI contract are unchanged; the graph read is the page's own.
- **Server-side layout.** The layout runs in the browser, as spec 0050's did; the server keeps drawing spec 0030's static SVG (now with the entities' labels and kinds).
- **Verb tags, the night-shift grid and the other animation catalogue patterns.** They are later waves.
- **More than 250 nodes.** The notebook's export has 224 entities. A bigger graph is cut to its 250 busiest entities and says so.

## Acceptance criteria

### Automated

All of these are in `services/web/tests/spec0052.test.ts`. Its fixture is generated in the test, shaped like the notebook's export with made-up names.

1. **The graph's own read, with kinds and labels:**
   - `reads up to GRAPH_LIMIT facts, relationships first, and joins the entities table's kind and label`;
   - `orders relationships first only for the graph, and reads entities by a bound array`.
2. **The API and the table stay bounded:**
   - `keeps the API and the table at LIMIT_MAX`;
   - `a remote backend gives the API's bounded answer and no labels`.
3. **The page:** `the page draws the graph from the graph read, folds its filter into Filter query and starts the graph high`.
4. **Kinds:**
   - `knows the notebook's kinds, each with its own glyph, the table's kind first and the id's prefix after`;
   - `never takes a URL for an entity, and with the entities table only its rows and subjects are entities`.
5. **Values folded in:**
   - `draws no value as a node by default, and puts each one on its subject`;
   - `draws them as leaves when Show values is on`.
6. **Constellations:**
   - `draws every entity and relationship, and makes the projects and areas the hubs`;
   - `is deterministic`.
7. **Labels:**
   - `labels at least 14 entities on desktop, none overlapping, all on the stage, the busiest first`;
   - the same at least 12 on the audit's 900 by 512 stage, and at least 7 on mobile;
   - `labels a spotlit node and its neighbours first, and hides the dimmed`;
   - `fades a label in with its degree and with the zoom, hill90's labelAlphaFor`.
8. **The toolbar and status:** `counts each real kind, offers Show values (off) and says honestly when no agent touched the graph`.
9. **Spec 0050's tests,** updated where this spec changed the model, in `tests/spec0050.test.ts`:
   - `seeds deterministically, each entity round the busiest neighbour it hangs off (spec 0052 replaced the orbits)`;
   - the kind filter keeping an edge only when both ends' kinds are kept.

### Manual

1. **The real-data gate:**
   - **How:** [run the real-data visual harness](../runbooks/run-the-real-data-visual-harness.md) with `--mode gate` against the notebook's `facts-graph.sql`.
   - **Expect:** exit 0 and `gate_pass` true in `desktop-dark`, `desktop-light` and `mobile-dark`.
2. **The first screen:** in `desktop-dark-facts.png` and `desktop-light-facts.png`, the canvas starts at or above 340 px and fills the rest of the first screen.
