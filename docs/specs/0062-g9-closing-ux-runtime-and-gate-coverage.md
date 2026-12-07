---
id: SPEC-0062
kind: spec
title: G9 closing slice for the app, closing the open Wave 1 to 6 UX, runtime, doc and visual-gate items
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "The owner's G9 closing brief of 2026-12-06: close every central-hub-app item the post-deploy audit (G9) left open at 374f43ca, in waves 1 to 3 (UX and real-event proof), 5 (runtime), 7 (doc leftovers) and the real-data visual gate"
done-evidence: "This spec's pull request, feat/spec0062-g9-closing-ux-runtime-gate"
supersedes: []
superseded-by:
---

# Spec 0062: G9 closing slice: UX, runtime, doc leftovers and gate coverage

## Context

The post-deploy audit G9 checked every open backlog item against the merged code at `374f43ca`. For this repository it left these open:

- **Wave 1 (`/facts`).**
  - FACTS-06: Platform engineering and Graph engineering, two of the top 12 hubs, were unlabelled on a phone.
  - FACTS-08: the "no agent touched this graph" line was plain italic legend text, cut at the desktop fold and off the phone's first screen.
  - FACTS-10: the vitest used a hand-made fixture.
  - XR-LIVING-BRAIN: no Fibonacci ellipsoid, and no comets.
  - XR-H50: no compiled-wiki or tangle-to-tree view.
- **Waves 2 and 3.**
  - SEED-AGENT-SPECS: seeded agents had no primary model, so `check_live_graph` answered 422.
  - XR-STREAM: no replay of recorded real events, and no page read `box_events`.
  - XR-MILESTONE-OVERNIGHT, XR-T07 and XR-T09: the night shift and the milestone card sat below the fold on `/`.
  - XR-M03: no linked brushing and no count-up.
  - XR-HILL90-PATTERNS: no glass panel and no logo glow.
  - XR-H51 and XR-H52: no org chart or link pulse on `/runs`.
  - Medium-fit rows with neither a component nor a no-fit reason: XR-M09, M10, M22, M24, M29, M37, M38, M42, MI6 and MI8.
- **Wave 5 (runtime).**
  - RT-CAPABILITY-GRAPH: no reliability factor in agent selection.
  - RT-COMMUNICATION: messages were exchanged only by a test calling the API for runs that had already ended.
- **Wave 7 (doc leftovers).**
  - DOC-C06: `AGENTS.md` called hub-mcp read-only.
  - DOC-C10: two old graph counts in specs 0040 and 0044.
  - DOC-C14: spec 0049 was not corrected, only `web-app.md`.
- **The gate.**
  - GATE-ROUTE-COVERAGE: `/agents/<id>`, `/systems`, `/areas`, `/rooms`, `/connect/systems`, `/connect/guardrails`, `/notebook` and `/profile` were never photographed.
  - CONN-UNREACHABLE-BADGES: no PNG showed a c1 badge.
  - UI-LAYOUT: no DOM assertion of one breadcrumb and a flex h1.
  - VH-0C-FIRSTSCREEN, ROUTE-HOME and ROUTE-AGENTS: no `first_screen_delta`.
  - `/runs` counted 0 cards.
  - `spec0060.test.ts` failed on a developer's Mac.

## Approach

### Wave 1: `/facts`

- **FACTS-06.** `placeLabels` (`src/lib/living-graph.ts`) places the top 12 hubs by degree before every other label but the nearest. A top-12 label with no free spot moves out from its node on a thin leader line. Failing that, it is drawn 1 to 2 px smaller, then shortened, then at the nearest free spot. `window.__HUB_GRAPH_METRICS__` publishes `top_hub_labels` and `top_hubs_labelled`.
- **FACTS-08.** A status chip (`data-testid="facts-activity-chip"`, `role="status"`) opens the graph toolbar. Idle, it reads "No agent touched this graph in the last 24h". With events, it gives the live count and the newest agent and verb.
- **FACTS-10.** `tests/facts-sql.ts` parses the export's own format: its `INSERT INTO public.*` blocks and its `-- Rows:` header. With `HUB_REALDATA_FACTS_SQL` naming the dump, `tests/spec0062-facts.test.ts` checks:
  - that the header equals the parsed rows;
  - Wave 1's numbers;
  - that all top 12 hubs are labelled at 1440 and 390 px.

  Without the variable that test is skipped and its name says so. A checked-in test, marked as a made-up dump, proves the parser.
- **XR-LIVING-BRAIN.** With the hologram on, a "Fibonacci brain" toggle (`src/lib/facts-brain.ts`) puts the nodes on a golden-angle lattice over a tilted ellipsoid. It is banded by kind, shaded by depth and turned slowly. Comets run only along edges an event names. With none it draws none and says so, and under reduced motion everything holds still.
- **XR-H50.** A "Compiled wiki · Tangle → Tree" toggle (`src/lib/facts-wiki.ts`, `FactsWiki.tsx`) shows the filtered facts as an outline: kind, then hub, then entity. Current facts read as sentences with their valid and recorded times; superseded facts are struck and tagged "was".
- **XR-M03.** The pedestal's numbers count up (`useCountUp`, the final number on the server and under reduced motion). Hovering a number or its ring spotlights its nodes.

### Waves 2 and 3: first screens, X-research and the event stream

- **SEED-AGENT-SPECS.** `seed-starter` writes the keyless model `claude-subscription` on the starter `anthropic-acpx` harness, which stays off. It writes six draft agents with that model as primary: planner, reviewer, builder, and now researcher, synthesizer and operator, every agent a bundled graph names. On a seeded workbench every one of the 19 bundled graphs passes `check_live_graph` with no error. The web app's starter blueprints list the same six.
- **XR-MILESTONE-OVERNIGHT, XR-T07 and XR-T09.** `/` opens on one grid fed by one stream:
  - a compact hero;
  - the night shift (`home-night-shift`) beside Default-if-no-reply (`home-default-if-no-reply`);
  - the milestone track below them (`home-milestones`).

  All three are on a 1440x900 first screen.
- **XR-M03 on `/`.** Hovering a hero ring, count or key-number tile spotlights the items of its kind (`HomeBrush`), and the counts count up.
- **XR-HILL90-PATTERNS.**
  - Glass tokens (`--glass-bg`, `--glass-border`, `--glass-blur`, `--glass-shadow`) in `tokens.css` and a `.glass-panel` class, on `/runs/[runId]`'s new run inspector, the run graph's node inspector and `/facts`' inspector.
  - The logo glows (`--logo-glow`) while a run is RUNNING, on the pages that read the runs (`/`, `/runs`, a run's page). It is still under reduced motion.
- **XR-H51 and XR-H52.** `orgChart()` makes the agents the nodes, with two kinds of edge:
  - parent to child runs (`loop.runs.parent_run_id`, now read and in the contract);
  - messages between runs.

  `AgentOrgChart` draws it on `/runs` and on a run's page. An edge pulses only when its newest real event is under 30 minutes old: never without a clock, and never under reduced motion.
- **XR-M22.** A radar-sweep agent picker on `/runs`. Each agent of the runs read is a blip, nearer the centre the more recently it acted. A pick filters the org chart and the list (`?agent=`).
- **XR-STREAM.**
  - `src/lib/box-activity.ts` reads boxes and `box_events` through the box API's own checks (an admin's, with loop control on). `/runs/[runId]` shows its boxes; `/harness` feeds its newest boxes into the stream.
  - `scripts/record_loop_events.py` records what loop-engine really emits:
    - dry runs of six bundled graphs, one stopping PAUSED_ASK at its sign-off;
    - a live-mode parent and child that exchange a message while both run, through the `send_message` and `read_messages` checks;
    - their receipt facts.

    It writes the rows as the web app reads them to `services/web/tests/fixtures/recorded/loop-engine-runs.json`. Its `--check` records again and compares.
  - `tests/spec0062-replay.test.ts` replays that recording through the pages' normalizers and checks every XR-T01 to T10 and XR-H component draws activity, not its idle state. The replay found a real bug: `verifiedStamp` counted a router's `NO` (pr-review-loop's `risk`) as a failed check and stamped a delivered run FAIL. YES and NO are now decisions, and only FAIL fails.
- **`/harness` and `/agents/[agent]`** (`src/components/harness/*`, `src/lib/harness-visuals.ts`):
  - **XR-M10:** a dithered orrery of the loop graphs' nodes (Bayer-shaded by degree), turning only while a run of that graph runs.
  - **XR-M29:** an amber pipeline from entry to delivery, pulsing only along edges a real run took.
  - **XR-M37:** an explorable walk through a graph's nodes from its JSON.
  - **XR-M38:** a bipartite tool-to-loop graph and an arc diagram of shared tools, read from the graphs' checks, criteria, engines, actions and models.
  - **XR-M09:** the radial cooldown of each schedule.
  - **XR-M24:** on `/agents/<id>`, a turn card (`agent-turn-card`) with the agent's newest real step, and a diff preview that lists a run's changed files when the run carries them and otherwise says none was recorded.
- **No-fit reasons.**
  - **XR-M09's globe:** every host is in one home lab and one VPS, so a globe would show no real data. Its org chart is XR-H51 and its cooldown is above.
  - **XR-M42's large plugin force graph:** its ops-fit form is XR-M38's hopping label along a tool's loops. A free force layout of a few dozen tools adds motion, not information.
  - **XR-MI6 and XR-MI8:** two still image bookmarks with no interaction and no data of their own. Their diagrams are what `/harness`' atlas, orrery and tool graph already draw from real data, so a copy would be decoration in an ops cockpit.

### Wave 5: runtime

- **RT-CAPABILITY-GRAPH.** `_assignment` ranks the agents that cover a task's `cap:` labels with `rank_agents`, in this order:
  1. an agent with a poor record (reliability below 0.3 over at least 3 outcomes) goes last;
  2. then skills;
  3. then reliability;
  4. then id.

  Reliability is `(ok + 1) / (outcomes + 2)`, the topology loop's Laplace estimate, so it is 0.5 with no history. An outcome is one of these, over the newest 50 runs:
  - a step whose output names the agent, in `loop.steps`;
  - an ended run started for the agent (`inputs.assignee_agent_id`), in `loop.runs`.

  A child's inputs carry `agent_reliability`.
- **RT-COMMUNICATION.** The script checks `send_message` and `read_messages`:
  - A running run's step sends a typed message to `inputs.peer_run_id`. It FAILs unless that run is still going.
  - A running run's step waits up to `inputs.wait_seconds` for its unacknowledged messages on `inputs.message_channel`, then acknowledges each one. Each acknowledgement is a metadata-only `agent_message` ack event. The step answers each message's id, sender and type, never its payload.
  - A dry run sends and acknowledges nothing.

### Wave 7: doc leftovers

- **DOC-C06:** `AGENTS.md` names hub-mcp's 29 tools: 18 read-only and 11 admin-gated writes.
- **DOC-C10:** specs 0040 and 0044 mark nine graphs as the count of their time, and 19 bundled graphs as today's.
- **DOC-C14:** spec 0049 says, as `web-app.md` does, that on c1 only GitHub does useful work and the rest are probe-only cards behind c1's egress policy.

### The real-data gate

`scripts/realdata_visual_harness.py` and `scripts/realdata_playwright.mjs`:

- **Routes.** 17 routes in three viewports, adding `/agents/builder` (an empty workbench serves the catalog's sheets), `/systems`, `/areas/home-lab`, `/rooms/c1`, `/connect/systems`, `/connect/guardrails`, `/notebook` and `/profile`.
- **Card count.** A card is a `.card` or a loop definition's card, so `/runs` counts its 19 (`loop_definition_cards`).
- **`ui_layout_pass`.** Every page has exactly one breadcrumb and one visible `main h1` displayed flex. A rule in `app.css` makes every page's h1 a flex row.
- **`spec0062_checks`.** They join `gate_pass`:
  - `/facts`: every top 12 hub labelled, and the chip on the first screen, in all three viewports;
  - `/`: its three cards on a desktop's first screen;
  - `/runs`: its 19 cards;
  - `/connect/systems`: an Unreachable from c1 badge on Obsidian and on a lab host, and a badge on Paperclip.
- **`--baseline <earlier --out>`.** It reports `first_screen_delta`: per route and viewport, the share of pixels changed by more than 16 of 255 against the baseline's PNG, measured in the browser's canvas. It also gives the mean per route and the baseline's commit. It is a report, not an assertion.

`spec0060.test.ts`'s built-output check masks only this checkout's own folder, which `next build` writes into its server manifests, before matching. Any other home folder, notebook name or address still fails it, and CI's and the image's checks are unchanged.

## Rules

- **No made-up activity.** Every pulse, comet, glow and lit edge comes from a real event. With none, the component draws its idle state and says so.
- **Reduced motion.** Every new animation freezes under `prefers-reduced-motion` and the `/profile` switch.
- **No new dependency**, and no hex colour outside `tokens.css`.
- **The empty-workbench gate stays empty.** `seed-starter` is still run only by an admin.

## Not in scope

- **Logo glow on every page.** The layout does not read the runs, so the glow is on `/`, `/runs` and a run's page only.
- **Polling boxes.** The live poll still re-reads runs only; box events are the server's read.
- **Non-idle PNGs of `/runs/[runId]`.** The gate's workbench is empty by design, so no run page is photographed. The run components are proved on the recorded events instead.

## Acceptance criteria

1. **FACTS-06, FACTS-08, FACTS-10, XR-LIVING-BRAIN, XR-H50 and XR-M03 on `/facts`:**
   - `tests/spec0062-facts.test.ts`, including its real-dump block with `HUB_REALDATA_FACTS_SQL`;
   - the harness's `spec0062_checks` for `/facts` in all three viewports.
2. **SEED-AGENT-SPECS:** `tests/test_spec0062.py::test_every_bundled_graph_passes_check_live_graph_on_a_seeded_workbench` (SQLite and PostgreSQL 16), `test_spec0053_starter_seed.py` and `scripts/test_spec0053_copies.py`.
3. **RT-CAPABILITY-GRAPH:** `test_rank_agents_by_skills_then_reliability_and_a_poor_record_last`, `test_assignment_reads_the_history_and_the_more_reliable_agent_wins_the_tie` and `test_assignment_deprioritizes_an_agent_with_a_poor_record_even_with_more_skills`, the last two on SQLite and PostgreSQL 16.
4. **RT-COMMUNICATION:** `test_two_running_runs_exchange_a_message_while_both_run` and `test_a_message_never_goes_to_a_run_that_has_ended` (SQLite and PostgreSQL 16).
5. **XR-STREAM and XR-T01 to T10, XR-H51 and H52 on real recorded events:**
   - `scripts/test_record_loop_events.py`, whose `RecordedAgain` re-records with `REALDATA_LOOP_ENGINE_PYTHON`;
   - `tests/spec0062-replay.test.ts`.
6. **The home, runs and stream items (XR-MILESTONE-OVERNIGHT, XR-M03 on `/`, XR-HILL90-PATTERNS, XR-H51, XR-H52, XR-M22, box events):**
   - `tests/spec0062-home-runs.test.ts`;
   - the harness's `/` first-screen checks.
7. **XR-M09, M10, M24, M29, M37, M38 and M42:** `tests/spec0062-harness-agents.test.ts`. The no-fit reasons for M09's globe, MI6 and MI8 are above.
8. **The gate:**
   - `scripts/test_realdata_visual_harness.py` (`Spec0062`);
   - a gate run of the notebook's export with `gate_pass`, `ui_layout_pass` and `assert_spec0062_pass` true.
9. **DOC-C06, C10 and C14:** the text above, in `AGENTS.md` and specs 0040, 0044 and 0049, checked by `scripts/check_docs.py` and `scripts/check-links.py`.

## Decision log

- 2026-12-06: The seed gives agents a default model rather than resolving one at run time. It is a row an admin sees and can change on `/agents`. Its provider stays off, so a seeded live run reaches no model until an admin connects one.
- 2026-12-06: Reliability ranks after skills, except for a poor record. A tie on skills is common, and a record of 3 or more outcomes under 0.3 is a stronger signal than one extra matching label.
- 2026-12-06: The recorded replay uses loop-engine's stub executors. The runs, steps, verdicts, asks, messages and receipts are loop-engine's own, and no model is called, so the recording can be made again anywhere with `--check`.
