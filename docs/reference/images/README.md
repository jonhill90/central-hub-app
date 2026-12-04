# Drawings

The figures on the explanation pages ([the repository README](../../../README.md), [the architecture page](../../architecture.md)), drawn by one script, [`build.py`](build.py), from the specs in it. Python standard library only; nothing is installed.

| File | Shows |
|---|---|
| [`central-hub-app-overview.svg`](central-hub-app-overview.svg) | The three services and what they use: the web cockpit's pages, hub-mcp's 14 tools, loop-engine's API, six graphs and runner, and the platform's Keycloak, facts-db, OmniRoute and read sources |
| [`loop-engine-lifecycle.svg`](loop-engine-lifecycle.svg) | One run: `POST /runs` and its fail-closed guards, the checkpointed walk and its blind judge panel, `PAUSED_ASK`, `DELIVERED` with its receipt, and `emit-facts` into facts-db |
| [`facts-bitemporal-model.svg`](facts-bitemporal-model.svg) | The fact graph: its three tables, one fact replaced on both clocks, and the four trust grades |

## Change a drawing

Edit the figure's spec in `build.py` (its blocks, trays and connectors), then from the repository root:

```sh
python3 -I docs/reference/images/build.py           # writes the three SVGs here
python3 -I docs/reference/images/build.py --check   # exit 0: every SVG is what build.py draws; CI's docs job runs this
```

Commit `build.py` and the SVGs together. Never edit an SVG by hand: `--check` fails when a checked-in SVG differs from what `build.py` draws, byte for byte, or when an SVG here is not drawn by it.

Both runs also check the layout and write nothing when it fails: a title or line wider than its block, two blocks that overlap, a connector's label that touches a block or another label, or a connector that crosses anything but its own two ends. The widths are estimates for the system font, so look at a new drawing in a browser in both light and dark mode before committing.

## Rules the drawings follow

- Every colour is a CSS variable with a light and a dark value (`prefers-color-scheme`), and each figure sits on its own opaque plate, so it reads on a light or a dark page.
- The style is the platform repository's (`docs/reference/images/build.py` in `jonhill90/central-hub`): dashed trays, blocks with a coloured top, cased connectors coloured by kind, and a legend of the kinds a figure uses.
- Symbols are drawn here, never vendor logos. Names are roles only: no hostnames, addresses or zone names.
- Output is deterministic: no time, no randomness and fixed number formats, so the same `build.py` gives the same bytes.
