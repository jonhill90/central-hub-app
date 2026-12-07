---
id: SPEC-0063
kind: spec
title: A real WebGL 1 3D force graph on /facts and a 3D orbital brain on the Command Center
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "The owner's review of the live /facts and / on 2026-12-06: the flat 2D canvas graph and the dotted SVG rings look weak beside the dependency-free WebGL 3D graph view the owner already runs in the notebook; port that engine and make 3D the default"
done-evidence: "This spec's pull request, feat/spec0063-webgl-3d-graph-facts-and-home"
supersedes: []
superseded-by:
---

# Spec 0063: a real WebGL 3D graph on `/facts` and a 3D orbital brain on `/`

## Context

The owner looked at the live hub after spec 0062 and compared two pictures with the 3D graph view of the owner's own notebook. That view is a dependency-free Obsidian plugin: raw WebGL 1, additive-glow point sprites, a 3D force layout over a Barnes-Hut octree, an orbiting camera and a 2D label canvas.

- **`/facts`.** The flat 2D canvas drew the busiest hub's 57 members as a crushed ring (a "dandelion") and read as a diagram, not a graph you can move through.
- **`/`.** The Command Center's hero drew the live counts as a small, flat SVG of dotted ellipses.

## Approach

### The engine: `services/web/src/lib/webgl-graph-3d.ts`

The notebook plugin's engine, ported to typed TypeScript with no dependency:

- **Math.** Perspective, look-at, a spherical orbit camera (yaw, pitch, distance, target), projection to stage pixels, and a camera ray through a stage point. Picking is by ray: the nearest node sphere the ray passes through, never less than a few pixels wide.
- **Layout.** A 3D force simulation: d3-force-style links (degree-biased), many-body repulsion over a Barnes-Hut octree (theta² = 1), and a pull toward each group's anchor on a Fibonacci sphere. It is seeded from the node ids (FNV-1a into mulberry32), never from `Math.random`, so the same facts give the same picture.
- **Renderer.** One WebGL 1 context draws:
  - a background gradient;
  - lines: edges, rings and a grid floor;
  - point sprites: nodes, stars and comets.

  Depth fog fades what is far away. A dark theme gets additive glow sprites. A light theme gets alpha-blended lit spheres with a dark rim, drawn back to front.
- **Fallback.** `Graph3DRenderer.create` returns null when `getContext('webgl')` gives no context, throws, or a shader fails, and the caller draws its 2D picture.
- **Colours.** No colour is written in the engine. Each is a theme token read through the browser (a hidden probe element's computed `color`), turned into `[r, g, b]` floats by `cssRgb`. Three tokens are new in `tokens.css`: `--gl-violet`, `--gl-cyan` and `--gl-space`, the deep backdrop.

### `/facts`: 3D WebGL is the default view

`facts-graph-3d.ts` lays out the living graph (spec 0052's entities, relationships and folded values) in 3D.

- **Clusters.** Each node's group is the root hub of its constellation, so a hub's members gather round it as a sphere instead of a ring. The isolated entities share one loose group.
- **Labels.** Each node is projected to the stage and placed by `living-graph.ts`'s `placeLabels`, so they never overlap. The top 12 hubs are always labelled (FACTS-06, standing off with a leader when they must), and so are the spotlit node and its neighbours. Each label's opacity follows its depth.

`Graph3DStage.tsx` draws it.

- **Moving.** Drag orbits with inertia, shift- or right-drag pans, and the wheel or a pinch zooms. Double-click a node to fly to it, or use + / − / 0 and the arrow keys. Idle, the camera orbits slowly.
- **Every `/facts` feature.**
  - Search and focus fly the camera to the node.
  - The grade and kind filters rebuild the graph, starting from where its nodes were drawn.
  - A pick opens the inspector and spotlights the node's 1-hop neighbourhood, dimming the rest.
  - A brushed pedestal stat lights its nodes.
  - The agents' activity draws glowing comets along the edges their events name. Turning touch rings, verb tags, orbs, link pulses and contradiction arcs are drawn with spec 0054's own painters at the projected points.
  - The `FACTS-08` chip stays first in the toolbar.
- **Views.** The toolbar's switch offers **3D WebGL** (the default), **Fibonacci Brain**, **2D Flat** and **Compiled Wiki**. The last three are spec 0062's views, unchanged.
- **For the harness.** The stage publishes `window.__HUB_GRAPH_METRICS__`, the same numbers as the 2D canvas. It also publishes `window.__FACTS_GRAPH_STATE__`: the renderer, settled, NaN positions, the camera, and `lit_pixel_ratio`, the share of the stage the graph's own lines and points light, drawn alone on black and read back once it has settled. Its wrapper carries `data-renderer="webgl-3d"`, and the 2D canvas `data-renderer="canvas-2d"`.

### `/`: the orbital brain

`HomeBrain3D.tsx` replaces the hero's dotted SVG once the page runs with WebGL.

- **What it draws.**
  - The core is a breathing Fibonacci lattice of points for the facts, its points linked to their nearest neighbours.
  - Three tilted orbital shells carry one glowing dot per count, at most 64: the loop graphs, hub-mcp's tools and the entities. Each shell turns at its own speed, with faint spokes to the core.
  - A count that could not be read is a dashed, empty shell.
- **Moving.** Drag to turn it.
- **Linked brushing, both ways (XR-M03).** A brushed stat lights its shell and dims the rest. Pointing at a shell or the core brushes its key on the page.
- **Fallback.** The SVG stays the server's, the no-script page's and a no-WebGL browser's picture. It keeps its box (`visibility: hidden`) under the canvas, so the first screen's layout does not move: the night shift, Default if no reply and the milestone track stay above the fold at 1440 by 900.

### Reduced motion

Under `prefers-reduced-motion` or `/profile`'s switch:

- the 3D layout settles before its first frame;
- nothing orbits, breathes or travels, and comets stand still;
- a frame is drawn only on a drag, a pick or a brush, so the camera is still the person's to turn.

### The real-data gate

`scripts/realdata_playwright.mjs` reads each page's visible `[data-renderer]` stages and both 3D states. `realdata_visual_harness.py` adds `spec0063_checks`:

- on `/facts` and `/`, in every viewport, a stage drawn by `webgl-3d`;
- the 3D state saying `webgl-3d`;
- a `lit_pixel_ratio` of at least 0.005 on `/facts` and 0.003 on `/`, so a blank canvas fails;
- no NaN position on `/facts`.

`gate_pass` needs `assert_spec0063_pass`. Headless Chromium draws WebGL through ANGLE and SwiftShader with no extra flag.

## Rules

- **No new dependency.** Only WebGL 1, Canvas 2D and TypeScript (STD-0006), and no hex colour outside `tokens.css`.
- **The page never breaks.** With no WebGL, or a lost context, `/facts` draws 2D Flat and `/` keeps its SVG.
- **No made-up activity.** Comets, touch rings and tags come from real events, as in spec 0062.
- **Deterministic.** The layout is seeded from the node ids, and the server, a test and the browser agree.

## Not in scope

- **WebGL 2 and instanced drawing.** 224 nodes and 317 edges draw well within a frame with WebGL 1's point sprites and lines.
- **Dragging a node to pin it in 3D.** A drag orbits; pinning stays in 2D Flat.
- **Brand marks on the 3D sprites.** The kind colour, the hover card and the inspector name a node; the marks stay in 2D Flat.

## Acceptance criteria

1. **The engine** is proved by `services/web/tests/spec0063.test.ts`:
   - the Barnes-Hut octree's mass and bodies, and its push within 8% of brute force;
   - the layout converging in 300 ticks with no NaN, the same every time, and a hub's members a volumetric cluster (no axis under 0.3 of the widest);
   - perspective projection, the orbit and ray picking;
   - its real-dump block with `HUB_REALDATA_FACTS_SQL`: 224 entities and 317 relationships settled with no NaN, deterministically.
2. **Labels in 3D:** `spec0063.test.ts` shows all top 12 hubs (Platform engineering and Graph engineering among them) labelled, with no two labels overlapping and all on the stage, on the 1142 by 556 and 356 by 438 stages at four orbit angles, and on the real dump at three.
3. **The fallback:** `spec0063.test.ts` checks that `Graph3DRenderer.create` gives none when `getContext('webgl')` returns null or throws, and that the stage then calls `onFallback` for 2D Flat. The server markup of `/facts` (with 3D WebGL the default view) and of the hero's SVG stage are checked too.
4. **Colours:** `spec0063.test.ts` checks the new tokens in all three theme blocks, `cssRgb`, the dark and light themes read from `tokens.css`, no hex colour in the four new files and no new package. `tests/slate.test.ts` still passes.
5. **The gate:**
   - `scripts/test_realdata_visual_harness.py` (`Spec0063`);
   - a gate run of the notebook's export with `gate_pass`, `assert_facts_pass`, `ui_layout_pass`, `assert_spec0062_pass` and `assert_spec0063_pass` true, `/facts` and `/` drawn by `webgl-3d` in every viewport.

## Decision log

- 2026-12-06: The 2D canvas stays as a view and the fallback rather than being removed: a browser with WebGL off, and the brain projection and the wiki, still need it.
- 2026-12-06: Labels reuse the 2D placement over projected points instead of a 3D-specific placer. The same rule (top 12 hubs always, never overlapping) holds in every view, and the harness's numbers mean the same.
- 2026-12-06: The blank-canvas check reads the graph's own pixels drawn alone on black, not the screenshot. A screenshot always has a background, so it cannot tell a blank WebGL canvas from a drawn one.
