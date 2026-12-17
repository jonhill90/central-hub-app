# Drawings

The figures on the explanation pages ([the repository README](../../../README.md), [the architecture page](../../architecture.md)), drawn by one script, [`build.py`](build.py), from the specs in it. Python standard library only; nothing is installed.

| File | Shows |
|---|---|
| [`central-hub-app-overview.svg`](central-hub-app-overview.svg) | The three services and what they use: the web cockpit's pages and dictionary, hub-mcp's read and admin-gated tools, loop-engine's API, loop definitions and runner, the platform's Keycloak, facts-db and read sources, and the VPS (OmniRoute, Paperclip and OpenClaw), reached one way from c1 through vps-egress |
| [`loop-engine-lifecycle.svg`](loop-engine-lifecycle.svg) | One run: `POST /runs` and its fail-closed guards, the checkpointed walk and its blind judge panel, `PAUSED_ASK`, `DELIVERED` with its receipt, and `emit-facts` into facts-db |
| [`facts-bitemporal-model.svg`](facts-bitemporal-model.svg) | The fact graph: its three tables, one fact replaced on both clocks, and the four trust grades |

The counts in them are not typed: `build.py` reads them from the source each time it runs (the JSON files in `services/loop-engine/graphs/`, the tools `services/mcp/src/hub_mcp/server.py` registers and which of them are admin-gated, the pages under `services/web/src/app/`, and the visual dictionary's data). `--check` prints them.

## Change a drawing

Edit the figure's spec in `build.py` (its blocks, trays and connectors), then from the repository root:

```sh
python3 -I docs/reference/images/build.py                 # writes the three SVGs here
python3 -I docs/reference/images/build.py --check         # exit 0: every SVG and brand_marks.json is what build.py makes; CI's docs job runs this
python3 -I docs/reference/images/build.py --write-marks   # after a mark changes in services/web/src/lib/brand-icons.ts
python3 -I -m unittest discover -s scripts -p 'test_reference_images.py'   # the checker's own tests
```

Commit `build.py` and the SVGs together. Never edit an SVG by hand: `--check` fails when a checked-in SVG differs from what `build.py` draws, byte for byte, when an SVG here is not drawn by it, or when a count in the source has moved since the SVGs were drawn.

## The strict checker

Every run checks the layout and writes nothing when it fails (spec 0061, after the platform repository's spec 0017 checker):

- a figure wider than 1000 px, or any text under 13 px (block titles are 15 px);
- a title or line wider than its block, a tray's label wider than its tray, or a legend wider than the figure;
- two blocks that overlap, or a block half inside a tray;
- a connector that crosses a block, a tray's label or drawn text, a via elbow whose ends point different ways, or a connector that leaves or enters a block the wrong way;
- a directed connector with no arrowhead, or a last straight stretch too short to hold one;
- a connector's label that is longer than its straight stretch, covers its arrowhead, or touches a block or another label;
- text and its ground under 4.5:1 in either theme, the risk badge's included;
- a retired count ("14 tools", "six graphs", "16 loop" and the like);
- a brand mark that is missing from `brand_marks.json` or is not CC0-1.0 or MIT.

The widths are estimates for the system font, so look at a new drawing in a browser in both light and dark mode before committing.

## Brand marks

On 2026-12-07 the owner gave `GO-LOGOS`, so the figures may carry vendored brand marks (spec [0065](../../specs/0065-enable-brand-logos-in-reference-drawings.md)). This replaces the old rule that blocks carry no vendor logos and the `--logos` switch that kept them in a review folder.

- A block or tray that names a product carries its mark beside its title: `b="python"` or `b=["claude", "codex"]` in the figure's spec. The block keeps the symbol drawn here for its role.
- A mark is 16 px, in the ink colour, 8 px after the title and 6 px from the next mark. The checker counts the marks in the title's width, so a mark never meets text or a border.
- Only CC0-1.0 and MIT marks are drawn. They come from [`brand_marks.json`](brand_marks.json), exported from the web app's `brand-icons.ts`; [the provenance page](../brand-icons-provenance.md) names each one's source and licence. The checker fails on a slug that is missing or carries any other licence, so the in-house evocations (Keycloak, OmniRoute) stay out.
- A mark names the product it stands for and nothing more.

## Rules the drawings follow

- Every colour is a CSS variable with a light and a dark value (`prefers-color-scheme`), and each figure sits on its own opaque plate, so it reads on a light or a dark page.
- The style is the platform repository's (`docs/reference/images/build.py` in `jonhill90/central-hub`): dashed trays, blocks with a coloured top, cased connectors coloured by kind with an arrowhead, and a legend of the kinds a figure uses.
- Names are roles and products only: no hostnames, addresses or zone names.
- Output is deterministic: no time, no randomness and fixed number formats, so the same `build.py` and source give the same bytes.
