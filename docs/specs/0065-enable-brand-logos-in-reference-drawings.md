---
id: SPEC-0065
kind: spec
title: Brand marks in the reference drawings, CC0 and MIT only, beside the names of the products they stand for
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The owner's GO-LOGOS (OWN-G5) of 2026-12-07: allow CC0 and MIT brand logos in the reference drawings and update the images README's rules"
done-evidence: "This spec's pull request, feat/spec0065-brand-logos"
supersedes: []
superseded-by:
---

# Spec 0065: brand marks in the reference drawings

## Context

Spec [0061](0061-wave7b-svgs-docs-mermaid-and-adr-guard.md) redrew the three figures in `docs/reference/images/` under a strict checker. It also vendored the marks a diagram builder needs into `brand_marks.json`. The README's rule kept vendor logos out of the committed figures: only the owner's `--logos --out <dir>` switch drew them, and only into a review folder.

On 2026-12-07 the owner gave `GO-LOGOS` (`OWN-G5`): the reference drawings may carry vendored CC0 and MIT brand logos.

## Approach

```mermaid
flowchart LR
  TS["brand-icons.ts"] -->|"--write-marks"| MARKS["brand_marks.json"]
  MARKS -->|"CC0-1.0 or MIT only"| BUILD["build.py: a block's or tray's b"]
  BUILD -->|"strict checker, marks in the title's width"| SVG["3 committed SVGs"]
```

*In words:* the web app's marks are exported to `brand_marks.json` as before. `build.py` now always draws them into the committed SVGs. A block or tray names its marks with `b`, and the checker refuses a mark that is missing or not CC0-1.0 or MIT.

- **Where a mark goes.** Each mark sits beside its block's or tray's title: 16 px, in the ink colour, 8 px after the text and 6 px from the next mark. Each carries a `<title>` with the product's name. The block's tile keeps the symbol drawn for its role, so a block reads by role first and product second.
- **The fit.** The checker counts the marks in the title's width (`marks_width`), so a mark never meets text, a border or a connector. Tray marks start at 6.9 px per character of the label (`W_TRAY_AT`), which is nearer the label's rendered width; the tray's width check keeps the wider 7.6 px estimate.
- **The licence gate.** `MARK_LICENCES` is `CC0-1.0` and `MIT`. The in-house evocations, such as Keycloak and OmniRoute, are left out, and those blocks keep only their symbol.
- **Two new marks.** `nextjs` and `python`, each copied unchanged from Simple Icons 16.37.0 (CC0-1.0, released 2026-11-08). They go into `services/web/src/lib/brand-icons.ts` with `accent: false`, so they need no theme token, and to the provenance page.
- **The switch is gone.** The `--logos --out` switch and the `logos` argument of `draw` are removed. The SVGs here are the logo figures.

| Figure | Marks |
|---|---|
| `central-hub-app-overview.svg` | Next.js (services/web), Python (services/loop-engine), Python and MCP (services/mcp), Claude and Codex (an agent), PostgreSQL (facts-db), GitHub (read sources) |
| `loop-engine-lifecycle.svg` | Claude and Codex (worker), PostgreSQL (facts-db) |
| `facts-bitemporal-model.svg` | PostgreSQL (the three tables' tray) |

## Rules

- Only CC0-1.0 and MIT marks, from `brand_marks.json`, and never a hand-edited SVG.
- A mark only names the product it stands for: nominative use, as on the provenance page.
- Text stays at 13 px or more, and the strict checker passes with nothing waived.

## Not in scope

- **Tailscale and Antigravity.** No block in these three figures names them. Antigravity's mark is also in-house, not CC0 or MIT.
- **The web app's own marks.** `BrandIcon.tsx` and its resolvers are unchanged. The two new entries are data only.
- **A SQLite mark.** Its entry would put the string `"sqlite"` in `brand-icons.ts`, and `services/web/tests/seam.test.ts` (rule 5) rightly flags any file but `facts.ts` that names the driver. The tables' tray shows PostgreSQL only.

## Acceptance criteria

1. **Marks drawn, and only CC0 or MIT:** `scripts/test_reference_images.py` `test_spec0065_the_drawings_carry_cc0_or_mit_brand_marks_beside_the_names`:
   - each figure uses exactly its table's marks, each defined as a symbol and each 14 to 18 px;
   - the checker refuses an in-house mark (`keycloak`) and a missing slug;
   - it refuses marks that push a title past its block.
2. **The marks file:** `test_brand_marks_json_matches_brand_icons_ts` shows `brand_marks.json` is the export of `brand-icons.ts`, and that `nextjs` and `python` are Simple Icons CC0-1.0. `services/web/tests/spec0049.test.ts`, `spec0061.test.ts` and `seam.test.ts` still pass with the two added.
3. **The drawings:** `python3 -I docs/reference/images/build.py --check` passes (`test_check_passes_on_the_committed_svgs_and_marks`), and the layout checker reports no problem.
4. **The rules:** `docs/reference/images/README.md` states the `GO-LOGOS` rule and drops the switch. `python3 -I scripts/check_docs.py` and `python3 -I scripts/check-links.py` pass.

## Decision log

- 2026-12-07: The marks go beside the title, not in the corner or in place of the role symbol. In the corner they met the first line under the title in narrow blocks such as `worker`. In the tile they hid what the block does.
- 2026-12-07: The ink colour, not each vendor's colour. The ink colour already passes 4.5:1 on a block in both themes, and the vendor colours are tuned for the web app's surfaces, not these plates.
