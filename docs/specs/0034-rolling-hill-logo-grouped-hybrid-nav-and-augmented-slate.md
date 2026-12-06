---
id: SPEC-0034
kind: spec
title: The H1 rolling-hill mark, a grouped side menu that folds to an icon rail with the catalog in a Lab Map, a breadcrumb top bar, and refinement tokens on the slate theme
status: done
created: 2026-12-04
updated: 2026-12-06
accepted-evidence: "PR #40, commit ccd072f"
done-evidence: "PR #40, commit ccd072f"
supersedes: []
superseded-by:
---

# Spec 0034: the rolling-hill mark, the grouped workbench menu and the augmented slate

## Context

The web app's side menu was one flat list of nine pages followed by every catalog area, each a folding group of its rooms. The working pages (loops, facts, agents) sat among static catalog entries, and the menu grew with the catalog. The mark was a trace of the earlier app's sharp mountain peaks. The top bar named no page, and cards, tables and the drawn graphs used one border weight and a flat background.

### What and why

On 2026-12-04 the owner picked three things from a design round of six marks and four menu layouts, and asked for them in one slice:

- **H1, Twin Rolling Hills:** two overlapping smooth hills, slate behind emerald, on a rounded badge, also as the browser tab's icon.
- **N2 with N4:** a side menu that folds from 232px to a 64px icon rail and remembers it, with the pages grouped as Operate, Build and Account and the catalog moved into a shut Lab Map at the bottom; a top bar with the mark, a breadcrumb, the `⌘K` search in the middle and the bell, theme toggle and account menu on the right.
- **The slate theme, augmented:** every existing token and value kept, plus refinement tokens for hairline borders, a soft tint for the current item, a dotted canvas behind the drawn graphs and a small shadow; tabular figures for numbers.

No new dependency, and only the web app changes (AGENTS.md rule 9).

## Approach

### 1. The H1 mark

`src/components/hill-paths.ts` holds the drawing on a 64 by 64 grid: a badge (`x=2 y=2`, 60 square, corner radius 15), the back hill `M-2 44 C6 30 16 20 26 20 C36 20 44 34 66 34 V66 H-2 Z` and the front hill `M-2 54 C14 54 26 36 42 36 C54 36 60 44 66 46 V66 H-2 Z`. Each hill's top is two cubic Bezier curves whose tangents are in line where they meet, so there is no peak; its straight edges and corners lie outside the badge, which clips them.

`HillLogo` draws the badge (`.hill-badge`, `--logo-badge`), the back hill (`.hill-back`, `--logo-light`), the front hill (`.logo .hill-front`, `--accent`) and a hairline edge (`.hill-edge`, `--border-subtle`), with a clip id from React's `useId`. It names no colour. `src/app/icon.svg` is the same drawing with the dark theme's values written in, since a tab icon cannot read CSS variables; Next links it from every page, and the layout's empty `data:,` icon is gone. While sign-in is on, a signed-out browser is sent to sign in for the icon too, as for every path but Next's static files; the proxy's matcher is unchanged.

### 2. The menu: sections, the Lab Map and the breadcrumb

`src/lib/nav.ts` gains:

- `Nav.sections`: Operate (Home `/`, Loops `/runs`, Work `/work`, Systems `/systems`), Build (Agents `/agents`, Facts `/facts`, Notebook `/notebook`, Harness `/harness`) and Account (Profile `/profile`). `Nav.top` is the same links in that order, flat, so the command palette and the earlier tests read it as before. The links "Hub" and "Runs" are now "Home" and "Loops"; the pages and their titles are unchanged.
- `currentLink(nav, pathname)`: the link a page is or is under (`/runs/<id>` is under Loops); Home only on `/`.
- `labMapOpen(pathname)`: true only under `/areas/` or `/rooms/`.
- `breadcrumb(nav, pathname)`: `Central Hub`, then the page's link and, below it, the last path segment, decoded (`Central Hub / Loops / <run>`); on an area or room `Central Hub / Lab Map / <area> / <room>`; on any other path `Central Hub` alone. Every crumb but the last is a link, except `Lab Map`, which has no page of its own and is plain text.

`Nav.areas` is unchanged; `flattenNav` and `groupOpen` are unchanged, so the palette still reaches every page, area and room.

### 3. The shell

`src/components/Shell.tsx`:

- **The top bar:** on the left, the phone menu button, the mark (30px) linking home, and the breadcrumb (`<nav aria-label="Breadcrumb">`, the last crumb `aria-current="page"`). In the middle, the search box, unchanged in behaviour, whose key cap reads `⌘K` on Apple devices and `Ctrl K` elsewhere (the server renders `Ctrl K`). On the right, the bell, theme toggle and account menu of spec 0029. On a phone only the last crumb shows.
- **The side menu:** each section is a small capitals heading (`<p class="nav-head">`) over its list (`aria-labelledby`). The current link has `aria-current="page"`. Below them, at the bottom, the Lab Map is a `<details>` holding each area's group; it is shut unless an area or room page is showing, and every area and room is a link in the page either way (CI's step "Menu is plain links without scripts" counts them). A count of areas sits on its summary.
- **Folding:** the button at the bottom folds the menu to a 64px rail of icons, each link and the Lab Map with a `title` tooltip, and unfolds it to 232px. The choice is kept in `localStorage` under `hub_sidebar_collapsed`; the earlier key `sidebar-collapsed` is read once when the new one is not set. Clicking the folded Lab Map unfolds the menu and opens it. On a phone the menu is the drawer of spec 0006, unfolded.

### 4. The augmented slate

`src/styles/tokens.css` keeps every token and value and adds, in all three blocks:

| Token | Dark | Light | Used for |
|---|---|---|---|
| `--logo-badge` | `#1a2a39` | `#e3ebf2` | the mark's badge |
| `--surface-subtle` | `#151c20` | `#f7f9fa` | the top bar and side menu |
| `--border-subtle` | `#29343a` | `#dce3e7` | hairline borders of cards, tiles, panels, tables and the two bars |
| `--accent-soft` | `#213124` | `#e4ece3` | the current menu item's tint |
| `--canvas-dot` | `#2f3c43` | `#cfd8dd` | the dots of the graph canvas |
| `--shadow-sm` | two dark shadows | two light shadows | the small elevation of cards, tiles, the search box and the graph canvas |

`src/styles/app.css` uses them: the current menu item, a workspace or an area or room in the open Lab Map, is `--text` on `--accent-soft`, its icon `--accent`, with a 3px `--accent` bar at the menu's left edge; section headings are 11px capitals spaced `.1em`; cards and tiles have `--border-subtle` borders, the small shadow and a `--border` hover; `.graph-scroll`, the frame of the loop graph on `/runs` and `/runs/<id>` and of the fact graph on `/facts`, is a dotted canvas (a `radial-gradient` dot every 18px); stat numbers, chips, pills, badges, table cells and graph labels use `font-variant-numeric: tabular-nums`; headings are a little tighter. On a phone the start form's graph picker stays inside its card.

The slate standard ([STD-0002](../standards/0002-slate-theme.md)) lists the new tokens, and its rules 3 and 5 now name the mark's front hill and the current item's bar and icon as places green is used.

## Components (STD-0006)

None added, so [the component register](../standards/0001-components.md) is unchanged. `services/web/package.json` and `package-lock.json` are byte for byte the same; the icons are `lucide-react`'s (`Map` is new to the shell).

## Out of scope

- Renaming pages or their titles: `/runs` is still headed "Runs"; only its menu label is "Loops".
- The in-page "Hub /" links some pages print above their title.
- A tooltip drawn in CSS for the folded rail: the browser's own `title` tooltip is used.
- Counts or live badges on menu items, a "new" button, and a workspace switcher, which the design round showed.
- Letting the tab icon follow the light theme.

## Acceptance criteria

### Automated

Each test is in `services/web/tests/` unless named otherwise.

1. The mark is drawn with cubic Bezier curves only, smooth where they meet, with every corner outside the badge, and is coloured only by classes from the tokens; the tab icon is the same drawing in the dark tokens' values, and the layout no longer sets an empty icon. `shell.test.ts` "the H1 Twin Rolling Hills mark (spec 0034)": `draws each hill with cubic Bezier curves only, smooth at every join, and every corner outside the badge`, `the logo is the badge, the back hill, the front hill and the edge, coloured only by classes`, `the tab icon is the same drawing in the dark theme's token values`.
2. The menu's sections, in `nav.test.ts` "grouped workbench menu (spec 0034)": `groups the workspaces as Operate, Build, Connect and Account, in order, each page once` (named so since spec 0036 added Connect), `keeps every area and room out of the sections, in the Lab Map only`, `opens the Lab Map only on an area or room page`, `marks the workspace a page is under, home only on /`, `builds the breadcrumb from the nav and the path, the last crumb unlinked`. The earlier `nav builder` tests still pass.
3. The palette still reaches every page, area and room once, and "loops" finds `/runs`: `palette.test.ts` `still reaches every workspace, area and room, each once`. The earlier palette, profile and harness tests that read `Nav.top` and `flattenNav` still pass.
4. The rendered shell, in `shell.test.ts` "the grouped side menu and the Lab Map (spec 0034)": `shows Operate, Build, Connect and Account with their links, and the Lab Map shut on home` (likewise), `marks exactly the current workspace, also under it`, `opens the Lab Map and the area on an area or room page`, `the top bar has the logo link, the breadcrumb and the search trigger`, `folds to an icon rail with a tooltip on each item, remembered under hub_sidebar_collapsed`.
5. The polish, in `shell.test.ts` "the augmented slate polish (spec 0034)": `the current item has a 3px emerald bar on a soft tint, and section heads are small tracked capitals`, `the loop graph and the fact graph sit on a dotted canvas`, `numbers use tabular figures, and cards and tiles have hairline borders and the small shadow`.
6. The theme's rules: `slate.test.ts` `token values equal the standard table (req 5)` now includes the five new colour tokens, `--accent is used only on links, the current menu item, icon boxes, the focused search box and the mark's front hill (req 3)`, `spec 0034: --shadow-sm is defined in both themes and names no hex colour`, and `no hex colour outside tokens.css (req 4)`. `topbar.test.ts` `the chosen light theme has the same values as the system light theme (req 1)` covers the new tokens.
7. Contrast, in `contrast.test.ts` "theme contrast (WCAG 2.2 AA, 4.5:1)", both themes: text, muted and accent on `--surface-subtle`; the current item's text, link hover and icon on `--accent-soft`; and the muted Lab Map count on `--raised` reach 4.5:1; the current item's bar on `--surface-subtle` and the front hill on the badge reach 3:1 (graphics).
8. The built app, in `.github/workflows/ci.yml`: the `app` job's steps `npm run lint`, `npm test`, `npm run build` and "Contract tests against the running app" pass, and its step "Menu is plain links without scripts" still finds at least 15 links in `<nav id="side">`, the Lab Map's areas and rooms among them, without scripts. The `docs` job's steps "Docs follow doc-standards (front matter, sections, decisions index; docs/README.md)" and "Relative links in markdown resolve" pass.

### Manual (what the owner checks)

- [ ] At 1440 by 900, dark: the mark, the grouped menu with the Lab Map shut, the breadcrumb, the centred search and the tools; folded to the 64px rail, each icon shows its name on hover, and the choice survives a reload.
- [ ] The same in light; `/runs?view=graph` and `/facts?view=graph` on the dotted canvas; `/rooms/<room>` opens the Lab Map at that room.
- [ ] At 390 by 844: the top bar shows the mark and the page's name, and the drawer shows the menu unfolded.

## Not tested

- `[not tested]` The folded choice surviving a real reload in CI: the tests read the key and the code that writes it; the owner's manual check covers the reload.
- `[not tested]` The `⌘K` key cap on an Apple device in CI: the server renders `Ctrl K`, and the test reads the code that switches it.
- `[not tested]` How the tab icon looks in each browser's tab strip.

## Exit path

- **The mark:** replace the paths in `hill-paths.ts` and `src/app/icon.svg` (the test keeps them equal), or delete `HillLogo.tsx` and its line in `Shell.tsx`, and `icon.svg`.
- **The sections:** `SECTIONS` in `src/lib/nav.ts` is the one list; a flat menu is one section. `Nav.top` stays the flat list the palette reads.
- **The Lab Map:** delete the `<details class="lab-map">` block in `Shell.tsx` to drop the catalog from the menu; the palette and the area and room pages keep working.
- **The tokens:** the six new tokens are only read by `app.css`; another theme is another set of values in `tokens.css`.

## Points to (read when)

- [Spec 0006](0006-menu-groups-phone-drawer-and-command-palette.md): read for the area groups, the phone drawer and the palette, which the Lab Map and the folded rail keep.
- [Spec 0009](0009-top-bar-search-bell-theme-avatar.md) and [spec 0029](0029-command-center-runs-cockpit-and-profile.md): read for the top bar's search, bell, theme toggle and account menu.
- [STD-0002, the slate theme](../standards/0002-slate-theme.md): read for the token table and where green may be used.
- [The web app reference](../reference/web-app.md#the-shell): read for where to add a page to the menu.

## Decision log

- 2026-12-04: the tab icon is a static SVG in the dark theme's values rather than following the page's theme, since a favicon cannot read the page's CSS variables; the test ties its colours to `tokens.css`.
- 2026-12-04: the proxy's matcher is left unchanged, so the icon, like every page, needs a session while sign-in is on.
