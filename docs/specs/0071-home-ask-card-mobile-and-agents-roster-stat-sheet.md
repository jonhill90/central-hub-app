---
id: SPEC-0071
kind: spec
title: An ask card on every first screen and an agent roster that comes alive — /'s Default-if-no-reply card on a phone too and an elevated Command Center, /agents' roster of ghost-node cards with bot heads and the agent cursor, and /agents/[agent]'s I1 stat sheet and sessions list lit by recorded events
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The program backlog's open items after spec 0070: ROUTE-HOME (/'s first screen changed too little in dark against the old baseline), XR-T09 and XR-HI7 (the Default-if-no-reply card not on a phone's first screen, and not yet checked against I7), ROUTE-AGENTS (/agents' first screen barely changed), XR-T10 and XR-HI1 (no I1 layout, and no test that a recorded run lights a stat sheet row, for want of a map from a graph's runs to the agent whose nodes ran), XR-H26 (no agent cursor on /agents/[agent], no proof the fleet leaves idle) and XR-M24 (no sessions list of the agent's own runs)"
done-evidence: "This spec's pull request, feat/spec0071-home-ask-and-agents-roster-sheet"
supersedes: []
superseded-by:
---

# Spec 0071: an ask card on every first screen and an agent roster that comes alive

## Context

The program backlog kept eight items open after spec 0070:

- **ROUTE-HOME.** `/`'s first screen changed too little against the old baseline in dark mode.
- **XR-T09, XR-HI7.** The Default-if-no-reply card was not on a phone's first screen (390×844), and nobody had held it against I7's layout.
- **ROUTE-AGENTS.** `/agents`' default first screen had barely changed: the agents-at-work strip and the scenes.
- **XR-T10, XR-HI1.** `/agents/[agent]`'s stat sheet was not I1's layout (a heading, a one-line meaning, the rules, then rows filling one by one). No test replayed recorded events and saw a row leave idle. A loop run's events name its graph, never an agent, so the sheet had no way to count the agent's runs.
- **XR-H26.** No agent cursor on `/agents/[agent]`, and no proof that its fleet or bot heads leave idle on a recording.
- **XR-M24.** No list of the agent's own runs (sessions) on its page.

## Approach

### Graph runs, attributed to agents (`src/lib/agent-roster.ts`)

A loop graph's node names the agent it runs as (`pr-review-loop`'s `build` runs as `builder`). So:

- `graphAgents(graphs)` maps each graph's nodes to their agents.
- `attributeToAgents(events, map)` gives a loop event at such a node to that agent. Every other event, and a person's answer, stays as it was.
- `runsOfAgent()` finds the runs in which a step at one of the agent's nodes settled. `agentActivity()` finds the agent's events: its own, its nodes', and those runs' own rows.

The functions are pure and client-safe, so each deck replays the stream through the same code the page used.

### `/`: the ask card on every first screen, and an elevated Command Center

**The card** (`DefaultIfNoReplyCard`, a port of I7's NEEDS YOUR CALL card). Each run paused on a question shows:

- a red `Needs your call` label and the time left (`askLeft`);
- who is waiting, and at which node;
- the 24h deadline bar;
- `No reply by HH:MM UTC → <default>` (`askDeadline`, `ASK_FALLBACK`), and the link to answer it.

The card is compact and shows at most `max` asks, then how many more wait. Its edge pulses (`hub-ask-pulse`). `data-ask-state` is `idle`, `waiting`, `overdue` or `unknown`.

With no ask, the card says `All clear — no pending escalation; asks show their 24h default here.` (`ASK_ALL_CLEAR`). Under it, the default an ask would take: an empty dashed 24h track and `No reply in 24h → stays paused (fail-closed)`. It never shows a made-up ask. The home deck's stream keeps the card live.

**A phone** (640px or narrower) orders the first screen: the asks, then the overnight strip and the milestone track (spec 0068's), then the map and the night shift. All three cards are on a 390×844 first screen.

**Elevation, in both themes.** The head is a hero band on I7's dotted page. Each first-screen card is raised in its own tone, with a tinted face, a 3px top edge and a tone shadow:

- the map: blue;
- the night shift: green;
- the asks: amber, or red with an ask open;
- the milestones and overnight: info.

The milestone "you are here" ring glows. The Program Backlog card's bar is a glowing gradient.

### `/agents`: the roster of ghost-node cards (ROUTE-AGENTS, XR-H26)

**The cards.** The page builds the roster (`rosterCards()`):

1. every workbench agent, with its sheet's page when one has its id;
2. every sheet with no workbench entry;
3. each starter blueprint no agent has taken, as a dashed ghost node.

`AgentsActivityDeck` opens on the roster (`RosterGrid`), then the agents-at-work strip and the scenes. Each card shows:

- its role picture in a status aura, with its bot head on the ring;
- its name, handle and kind;
- its purpose;
- chips for its model, box, skills, tools and loops;
- its live activity pulse;
- its session count;
- the jump to its page (`Open sheet`, or `Activate` for a blueprint).

**States.** The same stream's events, attributed to agents, set each card's state (`rosterState()`):

- working: green, pulsing;
- waiting on you: amber;
- asleep;
- ghost: a blueprint not yet activated.

**The agent cursor (731).** It lands on the card of the agent that acted most recently (`cursorTarget()`). With none acting, it is parked and says so.

**Labels.** Every label wraps (`overflow-wrap: anywhere`, chips `flex-wrap`); none is cut.

### `/agents/[agent]`: I1's stat sheet, the sessions list and the fleet (XR-T10, XR-HI1, XR-M24, XR-H26)

With `sheet`, `AgentDetailDeck` draws I1's stat sheet (`StatSheetI1`) beside the sessions and the fleet, and the newest turn card (spec 0062) under them. Without it, the deck is spec 0054's.

**The stat sheet.** It has:

- a heading (`Stat sheet · <name>`) and the one-line meaning (the sheet's purpose);
- the rules: the sandbox, what it writes, the actions that need a person, and that authority is a ceiling;
- six rows (`i1Rows()`) between two rules, each a bold heading over its meaning and 20 squares.

The rows:

| Row | What fills it |
|---|---|
| Skills | the methods and skills its sheet lists, of 10 |
| Tools | the tools its sheet equips, of 10 |
| Loops | the loop graphs with a node that runs as it, of all of them |
| Ceiling | the authority fields its sheet states |
| Box | its workbench box, or `no box` |
| Runs | its runs delivered with a receipt, of the runs it took part in; `no runs yet` with none |

The rows fill square by square, one after the other. A row the replayed events touched is lit (`data-lit`): it pulses and says `live`. The Loops row lights when one of its nodes' steps settles, the Runs row when it took part in a run, and the Box row when its box acts.

**The sessions list (572, XR-M24).** The page reads the steps of the newest `SESSIONS_MAX` (8) runs of its graphs. `agentSessions()` lists each run in which a step at one of its nodes settled, with:

- its status pill;
- the node;
- the verdict badge (`no verdict` for a worker), and a `receipt` badge when delivered with one;
- the link to `/runs/[runId]`.

`liveSessions()` keeps the list up to date with the stream. With no session, it says why: the runs cannot be read, no node runs as it, no run of its loops is recorded, or its loops' runs never reached it.

**The fleet (#26).** The fleet is cards (`FleetCards`), the agent itself first. Each card has its bot head, what it is doing, an idle or verb tag and its sessions. The agent cursor lands on the one acting most recently. With none acting, it is parked and says so.

### The real-data gate (`scripts/realdata_visual_harness.py`, `scripts/realdata_playwright.mjs`)

The driver's `read0071()` reads, with no click, only counts, flags and pixels:

- `/`'s ask card (`home_ask`);
- `/agents`' roster (`agents_roster`: cards, ghosts, bot heads, role pictures, links, cards on the first screen, clipped labels, the cursor);
- `/agents/[agent]`'s sheet (`agent_sheet`), sessions (`agent_sessions`) and fleet (`agent_fleet`).

A label counts as clipped when its box cuts its text or it runs past its card's edge. A page with a stat sheet waits for the last row to fill before it is read and photographed.

`evaluate_spec0071()` holds `/`, `/agents` and `/agents/builder` to these checks (`spec0071_checks`):

- **`/`.** The ask card is whole on every viewport's first screen, a phone's included, with its deadline bar, and its default preview when idle.
- **`/agents`.** The roster has at least `ROSTER_MIN_CARDS` cards, each with a role picture, a bot head and its link. It starts on the first screen with a card whole on it, and no label is clipped.
- **`/agents/builder`.** The I1 sheet starts on the first screen with its heading, meaning, rules and `I1_ROWS` rows. Each row has its meaning and 20 squares, and some are filled. No label is clipped.

**The recorded-run phase** also photographs `/agents/builder`. Its route key is `/agents/builder#recorded-run` and its PNG `<viewport>-agents-builder-recorded-run.png`. `evaluate_agent_sheet_run()` needs:

- a row lit and the runs row known;
- the seeded run in the sessions list, with its status pill, verdict badge and link;
- an awake bot head and the agent cursor in the fleet;
- the turn card.

The driver gets the seeded run's id only to report whether the list holds it (`has_seed`). `/agents#recorded-run` is held to the roster checks too.

`assert_spec0071_pass` is part of `gate_pass`.

## Rules

- No new dependency.
- **The seam (spec 0001) is unchanged.** The pages read the sheets, the runs and their steps through `hub()`, and the workbench through its view. The components draw only what they are passed.
- **Nothing is invented.**
  - An idle card, row, list or cursor says so.
  - The ask card shows loop-engine's own fail-closed default, never a fallback the engine does not take.
  - A run is an agent's session only when a step at its node settled.
- Reduced motion holds still the ask pulse, the auras, the cursor's glide and the rows' fill and pulse.
- `proof-manifest.json` names no agent, run, node or label from the page.

## Not in scope

- The Stat sheet tab (spec 0030) and spec 0054's `StatSheet20` stay as they were. The deck draws `StatSheet20` only where no sheet is passed.
- Spec 0054's and spec 0062's tests now expect the all-clear's new wording.
- The roster's cards are not draggable or editable. The studio below the deck keeps the editor.

## Acceptance criteria

1. **`/`:** `tests/spec0071.test.ts` covers:
   - the idle card (its words, the default preview and the empty track), and the card with the runs unreadable;
   - the recorded paused ask firing the card: the label, the deadline time, the default and the link; and overdue a day later;
   - `askDeadline` and `askLeft`, and `max` with how many more;
   - the home deck's card going from all clear to the ask as the recording replays in slices;
   - the phone's order after spec 0068's, and each card's tone.
2. **`/agents`:** `tests/spec0071.test.ts` covers:
   - the graph-to-agent map and its attribution, and `runsOfAgent()` and `agentActivity()` on the recording;
   - `rosterCards()` with sheets, workbench agents and blueprints, and `chipName()`;
   - the idle roster: asleep and ghosts, the cursor parked, each card's picture, bot head, chips and link, before the strip;
   - the recording waking builder, reviewer and a blueprint's agent, counting builder's sessions and landing the cursor, with the working count never falling slice by slice;
   - `rosterState()` and `cursorTarget()`, and the labels' wrap rules.
3. **`/agents/[agent]`:** `tests/spec0071.test.ts` covers:
   - `i1Rows()` idle (`no runs yet`, nothing lit) and on the recording (builder's runs `2/2`, lit, and leaving idle at builder's first step while replaying in slices);
   - `StatSheetI1`'s heading, meaning, rules, six rows, 120 squares and its row-by-row fill rule;
   - `agentSessions()` and `liveSessions()` on the recorded `loop_runs` and steps, and `SessionsList` with its badges, link and idle reason;
   - the deck idle and then on the recording: rows lit, the session listed, builder's bot head awake, the cursor landed and the turn card.
4. **The gate:** `scripts/test_realdata_visual_harness.py` (`Spec0071`) covers:
   - each check of `evaluate_spec0071()` passing and failing in every viewport;
   - the recorded-run `/agents/builder` capture needing a lit row, the seeded run, an awake fleet, the cursor and the turn;
   - `gate_pass` needing all of it, and a manifest naming no agent, run or node.

   A real-data run in gate mode passes with `--notebook-dir`.
5. **The checks:**
   - `python3 scripts/check_docs.py`;
   - `npm run lint` and `npm test` in `services/web`;
   - `python3 -I scripts/test_realdata_visual_harness.py`.

## Decision log

- 2026-12-07: A loop event is attributed to the agent its node runs as on the client, not by loop-engine. The graphs already say who runs each node, and the engine's events stay as they are recorded.
- 2026-12-07: A starter blueprint is drawn as a ghost node on the roster rather than left to the studio's list. The roster then shows every agent the bundled graphs name, and a ghost wakes when a run reaches its node.
- 2026-12-07: The ask card's idle state shows the default an ask would take. An empty card said nothing about what the card is for, and the default is loop-engine's own rule, not an example.
