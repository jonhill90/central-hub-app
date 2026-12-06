---
id: SPEC-0030
kind: spec
title: The /facts knowledge graph, evidence cells and disclosure strip, each agent's character spec and stat sheet, and the /harness capability catalog
status: done
created: 2026-12-04
updated: 2026-12-06
accepted-evidence: "PR #35, commit d227982"
done-evidence: "PR #35, commit d227982"
supersedes: []
superseded-by:
---

# Spec 0030: the facts knowledge graph, the agent character spec and the harness catalog

## Context

`/facts` is one table ([spec 0014](0014-facts-view.md)). It cannot show how the facts connect, how they are graded overall, how fresh they are, or one fact's chain from claim to evidence. `/profile` already keeps a default `/facts` view (`graph`, `cells` or `table`), but says that `/facts` shows the table whatever is chosen ([spec 0029](0029-command-center-runs-cockpit-and-profile.md)). An agent's page lists its sheet's ten sections ([spec 0002](0002-read-only-agent-sheet-page.md)), with no summary of who the agent is meant to be, which character sections its sheet leaves empty, which version of the sheet is shown, or what the facts and runs say about it. Nothing in the app lists what the harness can do: its loop graphs, its API, its agents and rooms.

### What and why

The owner's brief for this slice, on 2026-12-04, asked for three things in `services/web/`, with no new dependency and no change to any other service:

- three views of `/facts` to compare (a knowledge graph with each predicate as a tag on its edge and a node's neighbours lit on a pick, evidence-grade cells with one fact's proof trail, and the table), honouring `/profile`'s default, with a strip above them on grades, freshness, supersession and truncation;
- each agent's page as a character spec, a stat sheet, its activity and the raw sheet, grounded in the sheet, the catalog and the live runs and facts;
- a `/harness` page listing the loop graphs, the Hub API's operations and seams, and the agents, areas and rooms, searchable and filterable.

The brief's working names `1436` (verb tag), `1437` (neighbour spotlight), `1439` (proof trail), `1440` (evidence-grade cells) and `1451` (stat sheet) are kept in the test names, so each can be traced.

## Approach

### 1. `/facts`: three views and a disclosure strip

`src/app/facts/page.tsx` reads the stats and the query as before; `view` is the page's own parameter and is never sent to the query, so the API stays strict. `src/components/FactsCockpit.tsx` shows the view: `?view=` when the address has one, else the browser's `defaultFactsView` from `/profile`, else the table. A page with no script and no `?view=` shows the table, so spec 0014's page holds. The filter form keeps a `?view=` it was given, and the view picked in the browser after that (`keepView`). The strip shows for an empty answer too.

`src/lib/facts-graph-layout.ts` is pure and reads no data:

- **Disclosure** (`deriveFactsDisclosure`): the four trust grades' counts and whole-percent shares, from the whole graph's stats when they are read, else from the facts shown, saying which; the active and superseded counts the same way; the newest evidence `observed_at` and fact `recorded_at` among the facts shown, or `null`, shown as "No timestamp"; and whether the answer was cut at its limit.
- **Graph** (`layoutFactsGraph`, `1436`): a subject is an entity node; an object is an entity when it is some fact's subject or reads as a kind-prefixed id (`svc:db`, `agent:builder`), else a literal value drawn as a leaf of its own subject, so two subjects with the same value do not look linked. At most 60 nodes are drawn; facts that would add more are left out, and the page says how many. Each node and each predicate tag is a particle with a box; a fixed number of force steps from a circle in sorted order, then an overlap-only pass, place them, so the same facts give the same picture on the server and in the browser, with no random number. Each edge is a line, or a curve bent through its tag, coloured by its grade; a superseded fact's edge is dashed.
- **Neighbour spotlight** (`neighbourhood`, `nodeFacts`, `1437`): picking a node dims every node and edge outside its one-hop neighbourhood to 20 % opacity and opens an inspector listing its outgoing and incoming facts with grade and evidence, and a "Filter by subject" link to `/facts?subject=<id>&view=graph`.
- **Proof trail** (`proofTrail`, `1439`): subject, predicate and object, trust grade, evidence (kind, reference, the first 12 of its sha256, observed time and notes), valid window, and recorded time with its supersession.
- **Cells** (`1440`): one square per fact, grouped by grade and filterable to one, a corner dot on a superseded fact; a pick shows its proof trail, the first fact's by default.

The grade colours are theme tokens the contrast test checks: `measured_live` the text colour, `sourced` info blue, `inferred` muted, `not_tested` warn amber. `/profile`'s note now says that a `?view=` in the address wins, as on `/runs`.

### 2. `/agents/<agent>`: character spec, stat sheet, activity, raw sheet

`src/lib/agent-character.ts`'s `buildAgentCharacter(agent, catalog, runs, facts)` works from the sheet as the data client serves it, the catalog, the newest 200 runs and the first 200 facts the graph answers:

- **Five character sections**, each from named fields of the sheet's sections or a note heading of the same name: soul (identity's purpose and owner, the interface's accepts and returns; `## Soul`, `## Identity`, `## Purpose`), rules (authority's sandbox, read, write and needs approval; `## Rules`, `## Guardrails`), skills (capabilities; `## Skills`), tools (equipment; `## Tools`) and autonomy (authority's network, coordination and lifecycle, budgets' on exhaustion; `## Autonomy`, `## Scope`). A section whose fields are all `unknown` or `none listed` and has no note is `present: false`, shown as "Not yet defined in sheet".
- **Fingerprint**: the sha256 of the sheet as served (its fields and notes as JSON with sorted keys), so a changed sheet shows a changed chip. The API serves no raw Markdown, so this is the version of what the page shows.
- **Stat sheet** (`1451`): character sections defined of five, sheet fields known of all, tools, methods and skills, approval gates (the needs-approval list), the areas and rooms whose owner is the agent (not known when the catalog cannot be read), and three live counts, each `{ known, value, detail }` and "Unavailable" with its reason when its source cannot be read: facts about the agent (subject `agent:<id>`, or object the id, `agent:<id>` or the name), runs linked by those facts (a fact about the agent whose subject is `run:<id>` or `loop-run:<id>`), and loop-engine's runs read. No number is a level, a rating or a score (spec 0002).
- **Activity**: those facts and linked runs, newest first, as a timeline, or a calm sentence saying why there is none.

`src/components/AgentCharacterView.tsx` shows four tabs by `?tab=` (`spec`, `stats`, `activity`, `raw`), as links that work with no script. The character spec tab has a hero card (monogram, purpose, revision, owner, sections defined, the sha256 chip), the five cards and the whole sheet below; the raw tab is the page as spec 0002 showed it.

### 3. `/harness`: the capability catalog

`src/app/harness/page.tsx` reads, on each request:

- **Loop graphs**: `viewGraphs()`, the source of `GET /api/v1/runs/graphs` (spec 0026), and each valid graph's entry from its topology (at most 24, all at once). Each graph shows validity, entry, size, rounds and file name, with "Inspect topology" linking to `/runs?view=graph&graph=<name>`. With `LOOP_ENGINE_API_URL` unset it calls nothing and says "Loop control off / not connected" with the reason.
- **API and seams**: `src/lib/api-surface.ts`, this app's checked copy of the OpenAPI file's operations (method, path, summary, and whether it is admins only), and four documented runtime seams (the web data client, hub-mcp, loop-engine and the fact graph). `tests/harness.test.ts` fails on any difference between the copy and the file, and prints the list to paste. No module under `src/` reads the OpenAPI file, loop-engine's files or hub-mcp's files (AGENTS.md rule 9, `tests/seam.test.ts`).
- **Agents, areas and rooms**: `getAgents()` and `getCatalog()`, each with its status and exit path.

`src/components/HarnessCatalogClient.tsx` adds a search box (every word must match) and five filters: All, Graphs, API Endpoints, Agents, Rooms. `/harness` is in the side menu (the `Layers` icon), so in the palette, and in the Command Center's workspaces.

## Components (STD-0006)

None added. React 19, TypeScript, CSS, SVG and `lucide-react` 1.68.0, already listed in [the component register](../standards/0001-components.md); `package.json` and `package-lock.json` are unchanged.

## Out of scope

- Writing a fact, a sheet or a graph; every view here reads.
- Drawing more than 60 nodes; the table and cells show every fact the query answers.
- A raw-Markdown sheet route in the API: the fingerprint is of the sheet as served.
- Linking a run to an agent by anything but a fact: loop-engine's runs name no agent.

## Acceptance criteria

1. The graph layout, in `services/web/tests/facts-graph.test.ts` "the facts knowledge graph layout (spec 0030)":
   - entities and literal leaves (`1436`): `makes subjects and kind-prefixed or subject objects entities, and other objects literal leaves of their own subject`;
   - deterministic and clear: `is deterministic with no Math.random, keeps every node inside the picture, and no node, value or tag overlaps another`;
   - the cap is told: `caps the nodes and says how many facts and nodes are not drawn`;
   - the spotlight (`1437`): `lights a node's one-hop neighbourhood and lists its incoming and outgoing facts (1437)`;
   - the proof trail (`1439`): `gives a fact's proof trail from subject to recorded and superseded (1439)`.
2. The disclosure strip, in `tests/facts-graph.test.ts` "the coverage and freshness disclosure (spec 0030)": `takes grades and active counts from the whole graph when its stats are read, with shares adding up to 100` and `falls back to the facts shown, and an empty answer has no timestamp (typed absence)`.
3. `/facts`, in `tests/facts-graph.test.ts` "/facts views (spec 0030)": `shows the table with no ?view=, and the disclosure strip above every view`, `?view=graph draws the knowledge graph with each predicate as a tag coloured by its grade (1436)`, `?view=cells shows one cell per fact by grade, with a superseded mark and the first fact's proof trail (1440, 1439)` `an empty answer still shows the strip, with no view`, `a view picked in the browser is kept in the filter form, so a filter does not change the view` and `an unknown view is the table, and view is never sent to the facts query`. Spec 0014's `tests/facts-page.test.ts` passes unchanged.
4. The character spec, in `tests/agent-character.test.ts` "an agent's character spec (spec 0030)": `fills the five sections from the sheet, and a section the sheet leaves empty is not present (typed absence)`, `takes a section from a matching note heading too` and `pins the sheet as served with a sha256 that changes with any field`.
5. The stat sheet and activity, in `tests/agent-character.test.ts` "an agent's stat sheet and activity (spec 0030, 1451)": `counts from the sheet: sections, known fields, tools, methods and approval gates`, `says a live count is not known when its source cannot be read, never 0` and `links facts that name the agent and the runs those facts are about, newest first`.
6. The agent page, in `tests/agent-character.test.ts` "/agents/<agent> tabs (spec 0030)": `opens on the character spec, with the sha256 chip, the five sections and the whole sheet below`, `the stat sheet has no level, rating or score, and says the live sources are not connected` and `activity is calm and honest when nothing can be read; raw is the sheet as before`. Spec 0002's `tests/agents.test.ts` passes unchanged.
7. `/harness`, in `tests/harness.test.ts` "the harness catalog (spec 0030)": `its copy of the API operations is what the OpenAPI file says`, `lists every graph with its validity and a topology link, the API, the seams, the agents, areas and rooms`, `filters by kind and by every word of the search`, `the page says loop control is off with no call, and still lists the API, agents and rooms` and `is in the menu, the palette and the Command Center's workspaces`; and "rule 9 for /harness (spec 0030)": `no file under src/ reads loop-engine's or hub-mcp's files`. `tests/nav.test.ts` `has the Harness link (spec 0030)`; `tests/command-center.test.ts` checks the `/harness` workspace card; `tests/seam.test.ts` passes unchanged.
8. The theme: `tests/slate.test.ts` and `tests/contrast.test.ts` pass unchanged (every new colour is a token, every corner `--radius`, `--accent` only on links).

### Manual (what the owner checks)

- [ ] Open `/facts?view=graph`, pick a node, and follow "Filter by subject"; open `?view=cells` and pick a superseded cell.
- [ ] Set the default `/facts` view on `/profile`, and open `/facts` with no `?view=`.
- [ ] Open an agent's four tabs, and `/harness` with loop control on.

## Not tested

- `[not tested]` The look, and the browser's use of `/profile`'s default view. Both were checked in headless Chromium against a throwaway PostgreSQL 16.16 cluster holding 24 facts over 10 entities (all four grades, two superseded) and four runs, with a loopback stand-in for loop-engine serving this app's copy of the six graphs: each view at 1440 by 900 in both themes and at 390 by 844, with no console error and no horizontal overflow, and `/facts` showing the graph with `defaultFactsView: 'graph'` saved and no `?view=`. Screenshots are not kept in the repository.

## Exit path

Each piece goes on its own:

- **The facts views:** delete `FactsCockpit`, `src/lib/facts-graph-layout.ts` and `tests/facts-graph.test.ts`; put the table back in `src/app/facts/page.tsx`. The browser's `defaultFactsView` is then unused again.
- **The character view:** delete `AgentCharacterView`, `src/lib/agent-character.ts` and `tests/agent-character.test.ts`; put the ten sections back in the agent page.
- **The harness:** delete `src/app/harness/`, `HarnessCatalogClient`, `src/lib/harness-catalog.ts`, `src/lib/api-surface.ts`, `tests/harness.test.ts`, and its menu and workspace links.

Replacing them: any other drawing of the same `Fact[]`, any other reading of the same sheet view, or any other list built from the same sources.

## Points to (read when)

- [Spec 0014](0014-facts-view.md) and [spec 0015](0015-facts-postgres-reader.md): read for the facts query, its filters and the trust grades.
- [Spec 0002](0002-read-only-agent-sheet-page.md): read for the sheet view and why it has no level or score.
- [Spec 0026](0026-loop-graph-catalog-and-discovery.md) and [spec 0029](0029-command-center-runs-cockpit-and-profile.md): read for the graph list, the topology route and `/profile`'s defaults.
- [The web app reference](../reference/web-app.md): read for the routes and settings.

## Decision log

- 2026-12-04: the brief named the grades `verified`, `observed`, `derived` and `unverified`; the fact graph's four grades are `measured_live`, `sourced`, `inferred` and `not_tested` (spec 0014), and the views use those, never a renamed copy.
- 2026-12-04: the stat sheet shows counts and coverage, never a level, a rating or a score, which spec 0002 rules out for a sheet; its own test checks the rendered tab.
- 2026-12-04: the fingerprint is of the sheet view the data client serves, not of the Markdown file: the API has no raw sheet, and adding one would change the contract for a chip.
- 2026-12-04: a run is linked to an agent only by a fact, since loop-engine's runs record no agent; the stat sheet says so next to the count.
- 2026-12-04: `/harness` lists the API from a checked copy rather than reading the OpenAPI file at run time, as `tests/seam.test.ts` allows only the readers to touch files, and a copy keeps the page free of file reads; the test that compares them prints the list to paste.
- 2026-12-04: a literal value is a leaf of its own subject, not one shared node, so `status = ok` under two hosts does not draw them as linked.
- 2026-12-04: predicate tags are particles in the layout, so they are kept apart from nodes and from each other and each edge bends through its tag, after the first draft's tags overlapped in the screenshots.
- 2026-12-04: the read-only review of the first push found three gaps, now fixed and tested: an empty answer dropped the strip; a view picked in the browser was lost on the next filter; and an unreadable catalog read as "owns no area or room" rather than not known.
