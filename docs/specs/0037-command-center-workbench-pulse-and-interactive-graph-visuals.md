---
id: SPEC-0037
kind: spec
title: The Command Center's live workbench pulse, a node inspector on the drawn loop graphs, and entity-kind rings, grade pills and an as-of timeline on the fact graph
status: done
created: 2026-12-05
updated: 2026-12-06
accepted-evidence: "PR #43, commit ef7239b"
done-evidence: "PR #43, commit ef7239b"
supersedes: []
superseded-by:
---

# Spec 0037: the Command Center's workbench pulse and the interactive graphs

## Context

Spec 0036 made `/agents` and `/connect` live workbench pages, but the home page still opened on spec 0029's tiles (runs, asks, facts, agent sheets, areas) and a full grid of the catalog's areas, so what the workbench holds (its agents, connected providers, enabled models and today's spend) was two clicks away. The loop graph on `/runs` and each run's page is a picture only: it shows a step's kind and latest verdict but not what the graph file says about it, where it goes next or what a run recorded there. The fact graph on `/facts` draws every entity alike and shows every grade and every instant at once.

### What and why

On 2026-12-05 the owner asked for three upgrades in one slice of the web app, with no new dependency and no other service changed (AGENTS.md rule 9):

- **The Command Center** opens on the live workbench: five tiles (agents, asks, providers and models, verified facts, today's spend), three quick actions, the asks and the run board side by side, the workspaces, and the catalog's areas folded shut at the bottom as the Lab Map.
- **The loop graph** draws each step as a card with its kind's badge and colour, and any step can be picked, by mouse or keyboard, to light its edges and open an inspector with its description, its transitions and, on a run's page, the run's recorded steps there.
- **The fact graph** rings each entity by its kind, filters by trust grade from its toolbar, and steps back through the instants its facts were recorded or superseded at.

Each must say something true when its source is closed: no tile with a number it did not read, no instant the facts do not hold.

## Approach

### 1. The Command Center (`src/app/page.tsx`, `src/components/CommandCenter.tsx`, `src/lib/command-center.ts`)

The page reads, at once, the catalog, the agent sheets, the newest 50 runs, the runs paused on a question, and the fact stats through the data client (as spec 0029 did) and the workbench through `workbenchView()` (as `/agents` and `/connect` do: no cookie read and no call while `LOOP_ENGINE_API_URL` is unset). `CommandCenter` draws only what it is passed.

- **Head:** `Command Center`, a pulse line (`1 running · 1 waiting on you · 1 delivered · workbench live`; `runs not connected` and `workbench off` or `workbench: sign in` when so), and three actions: **New Agent** (`/agents?new=1`, which opens the drawer for an admin only), **Connect Provider** (`/connect?connect=1`, likewise) and **Loops** (`/runs`).
- **Five tiles**, each with `data-known` set to whether its number was read; an unknown tile says `Unavailable` and `Not connected: <why>`:
  1. **Agents:** the workbench's agents, with how many run and how many have a box (runtime not `none`); with the workbench off or unread, the catalog's agent sheets, saying so; with neither, unknown.
  2. **Needs Jon:** runs paused on a question, the tile amber when more than 0 (spec 0029), read by their own `status=PAUSED_ASK` query rather than counted in the newest 50, so an older ask is never missed; when that answer is cut too, the tile says more wait, the pulse line shows `50+`, and the list links up to 200 of them on Loops (the runs view's limit).
  3. **Providers & Models:** providers whose last probe is `connected`, of those saved, and models switched on, of those saved; unknown with loop control off, signed out, or the providers unread.
  4. **Verified Facts:** the fact graph's facts, entities and active facts (spec 0029).
  5. **Spend Today:** the ledger's cost since midnight UTC as money; `No calls today` when it has no call; `Not reported` when no call carried a cost, with the unpriced count. Never `$0.00` for unknown.
- **Asks waiting on you** (each with its fail-closed default, spec 0029) and the **Run board** sit side by side in cards, one column under 860px.
- **Workspaces:** as before, the runs card now called **Loops**, as in the menu.
- **Lab Map:** the areas, each with its rooms count and status, inside a shut `<details class="card lab-map-disclosure" id="areas">` titled `Lab Map · N areas, M rooms`, the last thing on the page. Every area link is kept.

`agentPulse`, `providerPulse`, `spendPulse` and `pulseLine` are pure and take the `WorkbenchView` fields only. `/runs`, `/facts`, `/profile` and `/harness` drop the plain `Hub` link above their title, which the top bar's breadcrumb (`Central Hub / <page>`, spec 0034) already gives, and `/runs` is headed **Loops**, as in the menu; its routes and query parameters are unchanged.

### 2. The loop graph and its node inspector (`src/components/GraphTopologySvg.tsx`, `src/lib/graph-layout.ts`)

- **Cards:** each step is a card with a vertical gradient face (`--face-top` to `--face-bottom`) and a soft drop shadow (`--depth`), a 4px accent bar and an upper-case kind badge (`SCRIPT`, `WORKER`, `JUDGE PANEL`, `BRANCH`, `ASK`, `DELIVER`, `ABORT`; the entry with `▶`). Worker is info blue on its tint, ask warn amber, abort danger red, a panel or judge the logo grey, branch and deliver the text colour, script the third categorical hue. A mark carries its glyph: `✓` PASS or done, `✗` FAIL or a crash, `⊘` BLOCKED or ESCALATE, `‖` PAUSED.
- **Glow:** the step a run is at glows (an animated ring, none with reduced motion) while the run is `RUNNING` or `PAUSED_ASK`; a step paused on an ask glows amber. A delivered run's last step does not glow.
- **Picking:** the drawing is a group of buttons, not one image: each step and each judge in a panel is focusable (`tabindex="0"`), picked by a click or by Enter or Space, and Escape or a click on the canvas clears it. A picked step's edges (and its panel's, for a judge) are drawn thicker; every other edge and label fades to 22%, and steps not on a lit edge to 50%.
- **The inspector,** under the drawing: before a pick, how to pick. After one, the kind badge, the id, `entry`, its mark, and for a judge its panel; then three columns:
  - **About:** what the graph file says (`inspectNode`): its description, model, criteria, check, question, action, reason, deadline and branch condition, whichever it has; a panel's judges with their marks and its rule (`All 3 judges must PASS`, or `Quorum: 2 of 3 judges must PASS`).
  - **Transitions:** each outgoing edge (`on PASS → diff_judges`, `on FAIL (≤3) → lane_worker`, `on FAIL, retries exhausted → escalate`, `then → …` for an edge with no verdict), and what comes in. Each step named is a button that picks it.
  - **Recorded in this run** (on `/runs/<runId>` only, from the steps the page already read, `stepsAt`): each step at that node, or at any judge of a picked panel, with its index, node, round, result with glyph, tokens in and out, and the first 12 of its receipt's sha256 (whole in the title); or "No step recorded here in this run."
- `/runs?view=graph`'s kind legend uses the same kinds and colours.

### 3. The fact graph (`src/components/FactsCockpit.tsx`, `src/lib/facts-graph-layout.ts`)

- **Entity kinds:** `entityKind(id)` reads the prefix before the first colon: `agent` agent; `system`, `svc`, `service` system; `host`, `node`, `vm` host; `db`, `database` db; `loop-run`, `run` loop-run; anything else other. Each entity's ring says its kind: agent, system and host the three categorical hues (`--cat-1` to `--cat-3`); db a doubled text-colour ring; a loop run a dashed muted ring; other a muted ring. A glyph inside the ring (`A`, `S`, `H`, `D`, `R`, `·`) and the label under it mean a kind is never told by colour alone. A legend pill per kind drawn shows its ring, glyph and count. Radii still grow with degree (spec 0030).
- **Grade pills** in the graph's toolbar: All and each grade with its count among the facts known at the chosen instant; one pressed keeps that grade, in the browser, with no reload.
- **As-of timeline:** the instants are the loaded facts' own `recorded_at` and `superseded_at` values (`asOfTicks`, deduplicated by time, bad times dropped). With two or more, a slider under the toolbar steps through them: at an instant the graph holds the facts recorded by then, and a fact superseded by then is drawn dashed while one superseded later is drawn current (`factsAsOf`, transaction time). It shows the instant, how many facts were recorded and superseded by then, and a **Latest** button. The page's answer holds only facts not yet superseded when it was read (spec 0014's `recorded_at`), so the slider says it steps through the facts loaded, and once moved offers **Load as recorded then**: the same query with `recorded_at` set to the instant, the fact graph's own answer for it. With fewer than two instants it is not shown. The valid-time question stays the filter form's `Valid at`.
- The predicate tags, the neighbour spotlight and inspector (spec 0030's 1436 and 1437), the cells with their proof trail (1440, 1439) and the table are unchanged.

### 4. The look

Every colour is a token. `tokens.css` gains one line per theme: `--cat-1`, `--cat-2`, `--cat-3` (blue, orange, aqua, from the dataviz reference palette's first three slots, the light aqua darkened to `#168a62`), checked with the palette validator for all-pairs separation on each theme's surface and raised fill (dark: all pass; light: the aqua and orange pair sits at a colour-vision ΔE of 7.7, inside the band that needs a second encoding, which the glyphs and labels give) and 3:1 against every surface; and `--face-top`, `--face-bottom` and `--depth` for the cards. The accent stays on links and the menu (STD-0002); a picked step is outlined in the text colour.

## Components (STD-0006)

None added. `services/web/package.json` and `package-lock.json` are byte for byte the same; the icons are `lucide-react`'s.

## Out of scope

- A run's graph replayed step by step over time; the as-of timeline is the fact graph's only.
- Changing a fact, a step or a graph from either inspector.
- Reading valid time on the slider: it steps through transaction time only.
- Any change to loop-engine, hub-mcp or the API.

## Acceptance criteria

### Automated

Each test is in `services/web/tests/` unless named otherwise.

1. The workbench pulse, in `command-center.test.ts` "the workbench pulse (spec 0037)": `counts live agents, connected providers, enabled models and today's spend when the workbench is on`, `never fakes a zero: no calls, no reported cost, loop control off, signed out or a failed read each say so`, `renders five tiles, each with its known bit, the quick actions and the Lab Map folded shut`, `with the workbench off, three tiles say Not connected and why, and none shows a number it did not read`, `reads the asks on their own, so a paused run older than the newest runs still counts, and a cut answer says so`, `the old pages lost their plain "Hub" link, which the top bar's breadcrumb already gives, and /runs is headed Loops`.
2. The page as served, in `command-center.test.ts` "the Command Center page (spec 0029)": `shows the live numbers, the ask waiting with its fail-closed default, the board and the workspaces` (now with the pulse line and the Loops card) and `says all clear with no ask waiting, and not connected when the runs cannot be read` (now with `data-known="false"`); `harness.test.ts` `is in the menu, the palette and the Command Center's workspaces` reads `CommandCenter.tsx`.
3. The loop graph, in `runs-cockpit.test.ts` "the loop graph's cards and node inspector (spec 0037)": `draws each step as a card with its kind badge, accent bar, face gradient and depth, and status glyphs on its mark`, `rings the step a live run is at, or paused on, and only then`, `with nothing picked, says how to pick a step, and no edge is dimmed`, `a picked step lights its edges, dims the rest, and opens the inspector with its transitions`, `a judge panel shows its members and rule; a judge names its panel; the graph file's fields are listed`, `on a run's page, the picked step lists what the run recorded there: round, verdict, tokens and receipt`, `picks by click and by Enter or Space, and Escape clears: every step and judge has both handlers`; and "the /runs views (spec 0029)" `graph: read-only mode explained when the graphs cannot be listed, and the drawing when they can` (now with the kind legend).
4. The fact graph, in `facts-graph.test.ts` "the knowledge graph's kinds, grade pills and as-of timeline (spec 0037)": `classifies an entity by its id's prefix, and draws its kind as a ring, a glyph and a legend pill`, `the toolbar's grade pills count each grade and keep one, in the browser`, `the as-of timeline steps through the facts' own recorded and superseded instants, honestly`, `hides the timeline when the facts have fewer than two instants`; spec 0030's tests in the same file still pass unchanged.
5. The theme: `contrast.test.ts` `spec 0037: the entity-kind rings and script bars reach 3:1 as graphics; the badges' and glyphs' text 4.5:1`, both themes; `slate.test.ts` (accent only where allowed, corners through `--radius`, no hex colour outside `tokens.css`).
6. The boundaries: `seam.test.ts` (no component reads data or imports a driver; `CommandCenter.tsx` is drawn from what the page passes).
7. The built app, in `.github/workflows/ci.yml`: the `app` job's `npm run lint`, `npm test`, `npm run build`, "Contract tests against the running app", and "Menu is plain links without scripts"; the `docs` job's doc-standards and link checks.

### Manual (what the owner checks)

- [ ] At 1440 by 900, dark and light, against a live `loop-engine serve` on PostgreSQL 16: `/` with live workbench tiles and the Lab Map shut; `/runs?view=graph` with a step picked; `/runs/<runId>` with an executed step picked showing its verdict and receipt; `/facts?view=graph` with kind rings, grade pills and the as-of slider, then a node spotlighted in light; `/facts?view=cells`.
- [ ] At 390 by 844: `/` and both graphs, none wider than the screen but for the graphs' own scrollers.
- [ ] Tab to a step on a drawn graph, press Enter, then Escape.

## Not tested

- `[not tested]` Clicking and pressing keys in a browser in CI: the components are rendered on the server in the tests with a first selection passed in, and the handlers are checked in the source; the owner's manual check and the screenshot run cover the clicks.
- `[not tested]` How the glow animates: CSS only, and off with reduced motion.

## Exit path

- **The Command Center:** `CommandCenter.tsx` draws what `src/app/page.tsx` passes; putting back spec 0036's page is one file, and the pulse helpers in `command-center.ts` are unused then.
- **The inspector:** `GraphTopologySvg` without `steps` or a pick is the drawing alone; removing the inspector section and the handlers leaves spec 0029's picture.
- **The fact graph:** `entityKind`, `asOfTicks`, `factsAsOf` and `factsOfGrade` are pure; removing the toolbar and slider leaves spec 0030's graph.
- **The tokens:** the `--cat-*`, `--face-*` and `--depth` line in each theme block can be dropped with the rules that use them.

## Points to (read when)

- [Spec 0036](0036-a1-agents-studio-and-c1-connect-ui.md): read for the workbench read the home page shares.
- [Spec 0030](0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md): read for the fact graph's layout, spotlight and cells.
- [Spec 0029](0029-command-center-runs-cockpit-and-profile.md): read for the Command Center's first numbers, the drawn loop graphs and the marks.
- [Spec 0034](0034-rolling-hill-logo-grouped-hybrid-nav-and-augmented-slate.md): read for the breadcrumb that replaces the "Hub" links, and the slate refinement tokens.
- [The web app reference](../reference/web-app.md): read for what each page shows.

## Decision log

- 2026-12-05: the Agents tile falls back to the catalog's agent sheets with loop control off, saying so, rather than showing Unavailable, because the sheets are a count the page did read.
- 2026-12-05: the slider does not claim to be the whole graph at an instant: the loaded answer lacks facts superseded before it was read, so it says so and links the server's answer for the instant.
- 2026-12-05: the as-of slider steps through transaction time (`recorded_at`, `superseded_at`) only; mixing in valid time would put two time axes on one slider.
- 2026-12-05: five entity kinds cannot all have their own hue and still pass the validator's all-pairs floors, so three hues carry agent, system and host, and db and loop-run are told by a doubled and a dashed neutral ring; every kind also carries a glyph.
- 2026-12-05: the asks are read by their own `PAUSED_ASK` query: counting them in the newest 50 runs (spec 0029) could say "All clear" with an older run still waiting (found in review).
- 2026-12-05: "New Agent" and "Connect Provider" go to `/agents?new=1` and `/connect?connect=1`, which open their drawer or modal for an admin only; anyone else lands on the page.
