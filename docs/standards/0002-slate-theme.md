---
id: STD-0002
kind: standard
title: "Standard: the slate theme"
status: accepted
created: 2026-11-20
updated: 2026-12-04
---
# Standard: the slate theme

## Rule

The look of this app. A theme changes only tokens (colour, corner radius, font); layout, spacing and the meaning of status colours never change with it. Dark slate is the default; light slate follows the browser's light setting, and the sun/moon button in the top bar overrides both (saved in the browser, `data-theme` on the page).

### Rules

1. Cool greys on a blue-grey base. The four slate greys `#7a8e96`, `#60757d`, `#4c5a63`, `#3c4a52` anchor the palette (dark `--border` is the last one; light `--muted` is the third). The surfaces `--bg`, `--surface` and `--raised` are darker or lighter steps in the same hue, an agent pick, not values taken from those greys.
2. Rounded corners through one token: `--radius` is `8px`. Nothing in `services/web/src/styles/` sets a border radius other than through `--radius` (or half of it, for a key cap), except status dots (`50%`) and status chips and the avatar (a pill, `999px`, and a circle).
3. Green means "you can act here or you are here": links, the current menu item (its icon and its 3px bar, on the `--accent-soft` tint), icon boxes, the border of the focused search box, the filled primary button, and the front hill of the mark. Fill and text of the button come from `--accent-fill` and `--on-accent`, not from `--accent`. Green is not used for badges, borders of cards or page backgrounds.
4. Status colours are tinted chips (the colour as text on a 16% fill of itself over the surface), never a solid bar. One colour per state, everywhere: waiting amber, doing blue, ready green, blocked red, idea violet, parked grey. A chip always carries its word, never colour alone.
5. The mark sits at the top left: since [spec 0034](../specs/0034-rolling-hill-logo-grouped-hybrid-nav-and-augmented-slate.md) the H1 Twin Rolling Hills, a `--logo-light` hill behind an `--accent` hill on a `--logo-badge` rounded badge, smooth curves with no peak. No gradient across text, no glow, no neon.
6. Every pair in the table below reaches 4.5:1 (WCAG 2.2 AA); a test checks it. Graphics that carry no text (the current item's bar, the mark's front hill on its badge) reach 3:1.
7. Refinements, added by spec 0034 without changing any value above: `--surface-subtle` under the top bar and side menu, `--border-subtle` hairlines on cards, tiles and panels (`--border` on hover), `--shadow-sm` for their small elevation, `--canvas-dot` for the dotted canvas behind drawn graphs, and tabular figures wherever numbers are shown.

### Tokens

| Token | Dark slate | Light slate | Used for |
|---|---|---|---|
| `--bg` | `#11171a` | `#eef1f3` | page background |
| `--surface` | `#1a2227` | `#ffffff` | cards, side menu |
| `--raised` | `#232d33` | `#e4e9ec` | chips, hovered rows |
| `--border` | `#3c4a52` | `#c3cdd2` | lines |
| `--text` | `#e2e8ec` | `#1c2428` | body text |
| `--muted` | `#9aabb2` | `#4c5a63` | labels, captions |
| `--accent` | `#6db33a` | `#3b7316` | links, the current menu item, icon boxes, the focused search border |
| `--accent-hover` | `#86c653` | `#2c5a0f` | link hover |
| `--accent-fill` | `#4a8024` | `#3b7316` | primary button fill |
| `--on-accent` | `#ffffff` | `#ffffff` | text on the primary button |
| `--logo-light`, `--logo-dark` | `#7a8e96`, `#4c5a63` | same | the mark's back hill (`--logo-light`); avatar presets |
| `--logo-badge` | `#1a2a39` | `#e3ebf2` | the mark's badge, spec 0034 |
| `--warn`, `--warn-bg` | `#fbbf24`, `#2d2a1d` | `#7a4b00`, `#fff1c9` | waiting amber: a chip's text and its fill |
| `--info`, `--info-bg` | `#8fbcf0`, `#1a2a3b` | `#1d5a9e`, `#e2edfa` | doing blue (a running run), added by [spec 0029](../specs/0029-command-center-runs-cockpit-and-profile.md) |
| `--danger`, `--danger-bg` | `#f4978e`, `#3a1e20` | `#a4261c`, `#fde4e1` | blocked red (a failed run, a failing verdict), spec 0029 |
| `--radius` | `8px` | `8px` | corners |
| `--surface-subtle` | `#151c20` | `#f7f9fa` | the top bar and side menu, spec 0034 |
| `--border-subtle` | `#29343a` | `#dce3e7` | hairline borders of cards, tiles, panels and tables, spec 0034 |
| `--accent-soft` | `#213124` | `#e4ece3` | the current menu item's tint, spec 0034 |
| `--canvas-dot` | `#2f3c43` | `#cfd8dd` | the dots behind the loop and fact graphs, spec 0034 |
| `--shadow-sm` | two black shadows | two navy shadows at 6% and 12% | the small elevation of cards, tiles, the search box and the graph canvas, spec 0034 |
| `--cat-1`, `--cat-2`, `--cat-3` | `#3987e5`, `#d95926`, `#199e70` | `#2a78d6`, `#d95926`, `#168a62` | categorical blue, orange and aqua: the fact graph's agent, system and host rings and the loop graph's script bar, never text; at least 3:1 on every surface, [spec 0037](../specs/0037-command-center-workbench-pulse-and-interactive-graph-visuals.md) |
| `--face-top`, `--face-bottom`, `--depth` | `--raised` to `--surface`, `0.45` | `--surface` to `--surface-subtle`, `0.14` | a loop graph card's gradient face and the opacity of its drop shadow, spec 0037 |
| `--gl-violet`, `--gl-cyan`, `--gl-space` | `#a78bfa`, `#22d3ee`, `#080d10` | `#6d28d9`, `#0e7490`, `#f7f9fa` | the 3D graphs' violet and cyan glow (repository and research batch nodes, stars) and the deep backdrop they glow on, read by WebGL through the computed colour, never text, [spec 0063](../specs/0063-webgl-3d-graph-facts-and-home.md) |

Measured contrast on `--surface` (dark): text 13.05, muted 6.79, link 6.27, link hover 7.85. Light: 15.76, 7.12, 5.75, 8.15. On `--raised`: muted 5.92 (dark) and 5.82 (light); link 5.46 and 4.7. On `--surface-subtle` (dark, light): text 13.94 and 14.92, muted 7.25 and 6.74, link 6.69 and 5.45. The current item on `--accent-soft`: text 11.11 and 13.06, its icon 5.33 and 4.77.

## Rationale

### Where it comes from

The navy surfaces and the green `#6db33a` are the palette of the owner's own earlier app (`services/ui/src/app/globals.css` in `jonhill90/hill90-app`, public), and its mountain mark is already drawn in these four slate greys. This app keeps that app's look (mark, top bar, icon menu, rounded cards, tiles, green primary button) on the slate surfaces. Until 2026-11-21 this standard asked for square corners, no logo and green on links only; the owner said the app did not look like his earlier one, and decision 0006 replaced those rules.

## How it is checked

`services/web/tests/slate.test.ts` checks that the token values equal the table above (the six refinement tokens included), that corners are rounded only through `--radius`, where `--accent` and `--accent-fill` may be used, and that no hex colour sits outside `tokens.css`. `services/web/tests/contrast.test.ts` checks the 4.5:1 contrast of rule 6, and that `--warn`, `--info` and `--danger` reach it on their own fill and on every surface, with the body text on each fill, and the spec 0034 pairs on `--surface-subtle` and `--accent-soft`. `services/web/tests/shell.test.ts` checks that the mark is smooth curves coloured from these tokens and that the tab icon uses the dark values. All three run in CI's `app` job.

## Exit path

All colours are CSS variables in `services/web/src/styles/tokens.css`. A new theme is a new set of values; no component names a colour.
