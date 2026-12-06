---
id: SPEC-0054
kind: spec
title: A reusable, event-driven X-research interaction system that shows what the agents are doing, on every default page
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner's Wave 3 brief, 2026-12-06: use many of the X bookmark animation ideas, not one, and not as demos: build the code that presents what the agents are doing to things in a visual way (reading a notebook, interacting with a task, coordinating with another agent), each piece driven by live Hub activity with an honest idle state, a shared motion vocabulary that freezes under reduced motion, no new dependency, and spec 0051's gate still passing with zero loop rows"
done-evidence: "This spec's pull request, feat/wave3-spec0054-x-research-live-ui"
supersedes: []
superseded-by:
---

# Spec 0054: X-research live visual interactions

## Context

The owner triaged 53 video and 8 image bookmarks of animated agent dashboards and knowledge graphs, and named the eighteen patterns no earlier word covered: words 1436 to 1453 of the owner's visual glossary. The triage also rated each bookmark's fit for this hub. Specs 0050 to 0053 used almost none of it:

- the app had four keyframes;
- `/facts` had one hologram toggle;
- the night-shift grid was a still preview;
- spec 0053 put "the animation catalogue's live patterns" out of scope.

The owner's ask for this wave: use many of the ideas, not one. They are not to be demos. They are to be the code that shows what the agents are doing: reading a notebook, working a task, coordinating with another agent, judging, searching, escalating.

The hub already keeps every one of those acts as a row:

- `loop.runs`, `loop.steps` and `loop.events`;
- `loop.work_tasks` and `loop.work_events`;
- `loop.runtime_facts` (an agent asserting or verifying a fact, its evidence citing a note or a receipt);
- `loop.box_executions` and `loop.box_events`.

What was missing was one contract that reads them as activity, and components that draw it.

## Approach

```mermaid
flowchart LR
  subgraph Rows["Real rows (read-only)"]
    R["loop.runs · steps · events"]
    W["loop.work_tasks · work_events"]
    F["runtime facts · contradictions"]
    B["loop.box_executions · box_events"]
  end
  subgraph Lib["src/lib/hub-activity-stream.ts (pure)"]
    N["normalizers → HubActivityEvent[]"]
    P["projections: verb tags, orbs, pulses, arcs,<br/>waffle, proof trail, night shift, tree,<br/>escalations, stamp, sorter, fan, trace,<br/>plume, scenes, stat sheet, digest, milestones"]
  end
  subgraph UI["services/web"]
    S["app/activity-view.ts<br/>(server read, initial events)"]
    H["useHubActivityStream<br/>(polls GET /api/v1/runs and /runs/{id})"]
    C["components/interactions/*<br/>+ decks per route"]
  end
  R --> N
  W --> N
  F --> N
  B --> N
  N --> P
  S --> H --> C
  P --> C
```

### XR-STREAM: the contract and the stream

**`src/lib/hub-activity-stream.ts`** is pure: no clock, no file, no network. It defines `HubActivityEvent`:

- `kind`;
- `verb`;
- `at`;
- `source`;
- `agent` and `peer`;
- `target`;
- `runId`, `taskId`, `nodeId`, `factId` and `stepIndex`;
- `verdict` and `status`;
- `value`;
- `sha256`;
- `label`;
- `href`.

It has 21 kinds:

| Rows | Kinds |
|---|---|
| `loop.runs`, `loop.steps`, `loop.events` | `step_started`, `step_completed`, `verdict_recorded`, `paused_ask`, `escalated`, `run_completed`, `search_fan`, `entropy_sample` |
| `loop.work_tasks`, `loop.work_events` | `task_claimed`, `task_handoff`, `task_moved`, `task_completed` |
| Runtime facts, contradictions | `fact_read`, `fact_asserted`, `fact_verified`, `fact_contradicted` |
| `loop.box_executions`, `loop.box_events` | `box_started`, `box_command`, `box_stopped` |
| A note an agent cited, agent-to-agent work | `notebook_read`, `agent_coordination` |

Each kind has one verb: reading, asserting, verifying, contradicting, claiming, handing off, coordinating, searching, escalating, running, judging or delivering. Normalizers read the rows as they are:

- **A run:** its status in `loop.runs` is the run's own event: running, paused on an ask, ended, or an unknown state.
- **A run's steps:**
  - every step settled is a `step_completed`, and a sample of the trace (its tokens out);
  - a verdict is a `verdict_recorded`, or `escalated` when it is `ESCALATE`;
  - a step at a search node (`search`, `explore`, `retrieve`, `research`) is a branch of the search fan.
- **A run's events:** `ask` is `paused_ask`. `answer` and `steer` are the owner coordinating with the run. `collision_override` is `escalated`. An event whose kind is itself an activity kind passes through as it is.
- **The board:**
  - a claim is `task_claimed`;
  - a `handoff` event is `task_handoff` from one agent to another;
  - a `status_changed` event is `task_moved`, or `task_completed` when it moved to done;
  - a comment to another agent, or a run linked to a task, is `agent_coordination`.
- **A runtime fact:**
  - it is `fact_asserted` by the agent its evidence notes name (`asserted by <agent>`);
  - it is `fact_verified` when its evidence is a receipt, test output or probe;
  - it is `notebook_read` when its evidence cites a notebook note.
  - The notebook's own loaded facts name no agent, so they are not activity.
- **Contradictions:** two facts that disagree on a single-valued predicate (the same `contradictions()` `/facts` shows) are one `fact_contradicted`.
- **Boxes:** a box launched, each terminal or lifecycle line, and how it ended.

`mergeActivity` keeps each id once, newest first, at most 300.

**`src/app/activity-view.ts`** reads, on the server, what a page needs for its first paint:

- the newest runs, or the ones the page already read;
- the steps and events of the few still going, or the newest;
- with loop control on and on the visitor's own cookie, the board's tasks and hand-offs.

A page that has already read a source passes it in, so nothing is read twice. A source that cannot be read adds no event and never fails the page.

**`src/components/useHubActivityStream.ts`** starts from those events. When the page's runs read answered (`poll`), it asks the app's own read-only routes again every 20 s:

- `GET /api/v1/runs` for the newest runs;
- `GET /api/v1/runs/{runId}` for the ones still going.

Those routes sit behind the same sign-in and open-data guards as `/runs`. A run's newest status replaces the old one. A run it did not open again keeps its steps. Tasks, facts and boxes stay as the server read them.

A failed read keeps the last good events and says so. The poll pauses while the tab is hidden. It stops on unmount: its timer cleared, its request aborted. `useReducedMotion` reads the system setting and `/profile`'s Reduce motion.

### XR-MOTION: the shared vocabulary

`src/styles/motion.css`, imported by `app/layout.tsx` after `app.css`, holds eleven keyframes, each with its utility class:

- `hub-count-up`;
- `hub-pulse-ring`;
- `hub-dash-flow`;
- `hub-stamp-in`;
- `hub-fill-bar`;
- `hub-sweep`;
- `hub-shimmer`;
- `hub-orbit-float`;
- `hub-orb-glide`;
- `hub-scan-line`;
- `hub-beacon`.

They are timed by `--hub-dur-fast`, `--hub-dur` and `--hub-dur-slow`, and coloured only by theme tokens. The `--xr-*` verb colours are tokens too. The file also holds the interaction components' styles (`xr-*`).

A component carries an animated class only while a real event is on screen. Its last block stops every `hub-*` and `xr-*` animation and transition under `prefers-reduced-motion: reduce` and under `html[data-motion="reduced"]`. It also stops the holo card's tilt. Nothing is hidden by that, only held still.

The canvas painters and SVG decks take `still` from `useReducedMotion` and draw the frame a person would see at rest. Particles use CSS motion paths, never SMIL, so the same switch stops them.

### The components and where they are wired

Every component is in `src/components/interactions/` (barrel `index.ts`) and takes `HubActivityEvent[]`, or a projection of it, or live counts. Each draws an idle state of its own when there is nothing. A route's deck (`interactions/decks.tsx`) calls the hook and lays its parts out:

| Route | Wired in | What it shows |
|---|---|---|
| `/` | `CommandCenter` | the run board's live `NightShiftDeck` in place of spec 0053's still preview; `HomeActivityDeck` (milestone track, changed overnight, default if no reply) |
| `/facts` | `FactsCockpit`, `LivingKnowledgeGraph` | the agents' cursors and stepper above the stage; verb tags, orbs, link pulses, contradiction arcs and the lens streak on the canvas (and on the static SVG); the hologram's pedestal rings, glossy spheres and hub orrery; the evidence waffle over every fact the graph read in Evidence cells; the proof trail in the cells view and in the inspector |
| `/runs`, `/loops` | `app/runs/page.tsx` | `RunsActivityDeck`: escalation bar, night-shift grid, terminal agent tree, verdict sorter, hand-off flow, search fan and entropy trace, swarm plume, runs bundled by loop, task pick-up |
| `/runs/<id>` | `app/runs/[runId]/page.tsx` | `RunDetailActivityDeck`: the run's escalation, checks and verified stamp, its steps as a tree, its judges and its search |
| `/agents` | `app/agents/page.tsx` | `AgentsActivityDeck`: agents at work and one scene per agent, every known agent shown, asleep until it acts |
| `/agents/<id>` | `AgentCharacterView` (`live`) | `AgentDetailDeck`: the holo card with the fleet, and the 20-segment stat sheet |
| `/work` | `app/work/page.tsx` | `WorkActivityDeck`: task coordination (claims, hand-off arrows, moves) and the task night shift |
| `/harness` | `HarnessCatalogClient` | the harness flow atlas: the hub core and its parts with live counts, spokes lit by activity, a click filtering the catalog |
| `/notebook` | `app/notebook/page.tsx` | `NotebookActivityDeck`: the notes agents read and what they asserted from them |

## Coverage matrix

The patterns are the owner's X bookmark triage: the top ten, the High-fit and Medium-fit bookmarks by number, and the glossary's words by number.

| Pattern | Component (file in `src/components/interactions/` unless named) | Live `HubActivityEvent` contract | Route(s) | Reduced motion | Idle (0 rows) |
|---|---|---|---|---|---|
| XR-MOTION | `src/styles/motion.css` | — | every page | every `hub-*` / `xr-*` animation and transition stops; the holo tilt stops | no animated class is set |
| XR-STREAM | `src/lib/hub-activity-stream.ts`, `src/app/activity-view.ts`, `src/components/useHubActivityStream.ts` | all 21 kinds | every deck | — | an empty list; `poll` false when the runs read failed |
| 1436 Verb tag | `VerbTagOverlay` (`GraphOverlays.tsx`), `paintVerbTags` (`canvas.ts`) | `fact_*`, `notebook_read`, and a run's events on its `loop-run:` node, via `verbTags()` | `/facts` | the ring pulse holds at rest; the pill stays | no tag; "No agent touched this graph in the last 24h" |
| 1437 Neighbour spotlight | `NeighbourSpotlight`, `paintLensStreak` with spec 0052's dimming | a pick or hover; an agent-touched node is ringed | `/facts` | the streak is static (no animation) | the plain spotlight on a pick |
| 1438 Agent orb | `AgentOrbLayer`, `paintAgentOrbs` | each agent's route through the nodes it touched, via `orbPaths()` | `/facts` | the orb rests on its newest node | no orb |
| 1439 Proof trail | `ProofTrailPanel` (`Evidence.tsx`) | `fact_verified` certifies, `fact_contradicted` or a supersession rejects, via `proofTrailSteps()` | `/facts` cells and inspector | the steps show lit at once | "Pick a fact …", or a trail that ends **unverified** |
| 1440 Evidence-grade cells | `EvidenceWaffle` | every fact's grade, ringed where an event touched it, via `evidenceWaffle()` | `/facts` Evidence cells | the cells show at once | "No fact to grade yet" |
| 1441 Ray hub (#1, #20) | `HarnessFlowAtlas` | spokes lit by run, fact, note, box and task kinds, via `litSpokes()` | `/harness` | the spoke dashes stop | the counts with no spoke lit, and "No spoke is lit" |
| 1442 Hologram pedestal (#3) | `paintPedestal` in `LivingKnowledgeGraph` | — (the graph's own read) | `/facts` | the rings stop turning | the rings, which draw the graph, not activity |
| 1443 Night-shift grid (#13, #27) | `NightShiftGrid`, `NightShiftDeck` | a tile per run, task or box, its state from `loop.runs`, via `nightShift()` | `/`, `/runs`, `/work` | no shimmer, bar or hop | nine free ghost tiles, 0/9, "idle · ready" |
| 1444 Terminal agent tree (#39, #51, #52) | `TerminalAgentTree` (`RunInteractions.tsx`) | `step_*`, `verdict_recorded`, `paused_ask` by run, via `agentTree()` | `/runs`, `/runs/<id>` | the dot on the active leaf is still | "No agent is working" |
| 1445 Verified stamp (#39) | `VerifiedStamp` | each judge's verdicts and the run's receipt, via `verifiedStamp()` | `/runs/<id>` | bars and stamp shown at once | **PENDING**, "no receipt yet" |
| 1446 Search fan (#49) | `SearchFanTrace` | `search_fan`, via `searchFan()` | `/runs`, `/runs/<id>` | the front's beacon stops | "No search or evaluation step has run" |
| 1447 Verdict sorter (#15) | `VerdictSorter` | every step verdict, lane by judge node, pass@k, via `verdictSorter()` | `/runs`, `/runs/<id>` | no particles | "No judge has ruled yet" |
| 1448 One scene per agent (#6) | `OneScenePerAgent`, `SceneArt` (`AgentInteractions.tsx`) | the agent's newest kind picks its scene, via `agentScenes()` | `/agents` | the scene is still | a sleeping head, "standing by", per known agent |
| 1449 Swarm plume (#48) | `SwarmPlume` | every event a dot, up by its stage, via `swarmPlume()` | `/runs` | the newest dots stop blinking | "No agent event yet" |
| 1450 Default if no reply (I7) | `DefaultIfNoReplyCard` (`HomeInteractions.tsx`) | `paused_ask`, via `escalations()` and `askCountdowns()`; loop-engine's fail-closed rule as the fallback | `/` | the deadline bar is drawn full | "All clear — no pending escalation.", or "cannot be read" |
| 1451 Stat sheet (I1) | `StatSheet20` | the sheet's counts and the agent's runs delivered with a receipt, via `statSheet()` | `/agents/<id>` | the squares show at once | "no runs yet", "not reported", no square lit |
| 1452 Escalation bar (#39, #51, #52) | `EscalationBar` | `paused_ask` and `ESCALATE` verdicts of runs still going, with their pass share | `/runs`, `/runs/<id>` | the bars are drawn full | "No run is paused on an ask or escalated by a judge" |
| 1453 Entropy trace (#49) | `SearchFanTrace` | `entropy_sample` (tokens out a step), spikes where a verdict flips, via `entropyTrace()` | `/runs`, `/runs/<id>` | static line | as 1446 |
| #2 Proof trail | `ProofTrailPanel` | as 1439 | `/facts` | as 1439 | as 1439 |
| #4 Agent brain and orrery | `paintOrrery` (hub rings) and spec 0052's clusters | — (the graph's own read) | `/facts` | the moons rest | the rings draw the graph, not activity |
| #12 Agent cursor (731), Link pulse (759), Contradiction (1046) | `AgentCursor` (`parts.tsx`), `LinkPulse` and `paintLinkPulses`, `ContradictionArc` and `paintContradictions` | `agentCursors()`, `linkPulses()`, `contradictionArcs()` | `/facts` | pulses stop flowing; arcs stay | no cursor, pulse or arc |
| #13 Edge bundling | `EdgeBundledRunGraph` | each run a thread from its loop into its status tile | `/runs` | static | "No run yet" |
| #15 Sankey hand-off flow | `HandoffFlow` | `task_handoff` and `agent_coordination`, via `handoffFlows()` | `/runs` | static | "No agent has handed work to another yet" |
| #19 Agent orb, TRIGGER → REPORT stepper | `AgentOrbLayer`, `ActivityStepper` | `stepperStage()` of the newest event | `/facts` | still | no bar above the stage |
| #26 Bot heads and fleet | `BotHead`, `FleetList`, `HoloAgentCard`, `AgentsAtWorkStrip` | `agentScenes()`, `atWork()` | `/agents`, `/agents/<id>` | heads don't float; no tilt | heads asleep; "Every agent is asleep" |
| #27 Task pick-up | `TaskPickupStrip`, `TaskCoordinationStrip` (`WorkInteractions.tsx`) | `taskPickups()`, `handoffFlows()` | `/runs`, `/work` | static | "No task has been claimed or handed off yet" |
| #38 Harness flow atlas | `HarnessFlowAtlas` | as 1441 | `/harness` | as 1441 | as 1441 |
| #39 Write, verify, then commit | `VerifiedStamp`, `TerminalAgentTree`, `EscalationBar` | as 1445, 1444, 1452 | `/runs/<id>` | as those | as those |
| #45, #47 Glossy spheres, neighbour lens, verb tags | `paintGloss`, `paintLensStreak`, `paintVerbTags` | as 1436, 1437 | `/facts` | still | glossy spheres only (they draw the graph) |
| #49 Search fan and entropy | `SearchFanTrace` | as 1446, 1453 | `/runs` | as 1446 | as 1446 |
| 747 Changed overnight | `ChangedOvernightDigest` | events since midnight UTC, via `overnightDigest()` | `/` | counts show at once | "Quiet overnight — no new runs or facts since midnight UTC" |
| I7 Milestone track | `MilestoneTrack` | live counts (facts, graphs) and events (runs, claims, hand-offs, verified receipts), via `milestones()` | `/` | the "you are here" beacon is still | the road with "you are here" at the first stop not reached |
| Notebook reads | `NotebookReadActivityCard` | `notebook_read` (a runtime fact citing a note, or a run event naming one) | `/notebook` | static | "No agent has read a note lately" |

## Rules

- **Driven by rows only.** No component holds a list of made-up events, a timer of its own, or a random number. The decks start from the server's read, and the hook only asks read-only routes. `tests/spec0054.test.ts` refuses `Math.random`, `setInterval` and SMIL in `src/components/interactions/`, and a clock or `fetch` in `src/lib/hub-activity-stream.ts`.
- **Honest idle.** With zero rows every component says what would show there and that nothing has yet. A source that cannot be read says so and is never shown as 0. With the asks unreadable, the ask card says so instead of "All clear". No stat square is lit for a count that does not exist.
- **No grade.** The stat sheet's squares are counts from the sheet or a live read, so spec 0030's rule of no level, rating or score holds.
- **One seam.** Pages import data from `hub.ts` (AGENTS.md rule 5). `activity-view.ts` reuses the reads a page already made: `loadCoordinationWork` takes the tasks and task histories a page has, so `/work` reads nothing twice.
- **The gate.** Spec 0051's gate runs with zero loop rows, so every deck is idle there. `/facts`'s canvas metrics are unchanged: the overlays draw after the labels are placed and never move a node. The pedestal and glossy spheres are thin strokes and crisp gradients, with no wash.

## Not in scope

- **A new API route.** The live stream polls `GET /api/v1/runs` and `GET /api/v1/runs/{runId}`, which exist. `openapi/hub-api.yaml` is unchanged.
- **Live reads of `loop.box_events` in the browser.** Box events are an admin's (spec 0046). The normalizer and the components take boxes, but no page passes any yet, so no deck draws a box this wave.
- **The `/dictionary` cards for words 1436 to 1453.** Wave 4.
- **A new dependency.** React, TypeScript, CSS, SVG and Canvas 2D only.

## Acceptance criteria

### Automated

In `services/web/tests/spec0054.test.ts`:

1. **The contract:**
   - `has every kind the spec names, each with its verb`;
   - `normalizes the recorded day from every source, each event once, newest first`;
   - `reads each source as its rows say, and nothing from an empty one`;
   - `merges a new read over an old one by id, and a poll keeps the steps of a run it did not open again`.
2. **The projections:**
   - `verb tags, orbs, link pulses and contradiction arcs land on the drawn nodes an agent touched`;
   - `agent cursors and the TRIGGER -> ACT -> VERIFY -> REPORT stage follow each agent's newest event`;
   - `the waffle counts every fact by grade and rings the touched ones; the proof trail ends certified, rejected or waiting`;
   - `the night shift fills a tile per job and pads with free tiles; idle is nine free tiles`;
   - `the agent tree has a branch per run with its steps, the running one's newest step active`;
   - `escalations are the asks and ESCALATE verdicts of runs still going, each with its pass share and deadline`;
   - `the stamp is VERIFIED only for a delivered run with a receipt and no failed check`;
   - `the verdict sorter bins every verdict, lanes by judge, and says pass@k`;
   - `hand-offs, the search fan, the entropy trace and the task pick-ups` (and the swarm plume);
   - `one scene per agent: what each is doing, every known agent shown, asleep until it acts`;
   - `the stat sheet fills 20 squares from counts and says "no runs yet" instead of a made-up number`;
   - `the overnight digest and the milestone track count only what happened`.
3. **The live hook:**
   - `lists the runs, opens the ones still going, and normalizes both`;
   - `answers null, never an error, when the runs are closed or refused`.
4. **Every component, live and idle:**
   - `verb tags, orbs, link pulses, contradiction arcs, the spotlight and the stepper draw real events; nothing for none`;
   - `the evidence waffle and the proof trail`;
   - `the home interactions: milestones, changed overnight, default if no reply, the night shift`;
   - `the loop interactions: tree, stamp, escalation bar, verdict sorter, hand-offs, search fan, bundle, pick-ups`;
   - `the agent interactions: at work, one scene per agent, the 20-segment stat sheet, the holo card and fleet`;
   - `work, notebook and harness: coordination, notebook reads, the flow atlas`.
5. **The decks and their wiring:**
   - `render the recorded day on the server, and an honest idle page with no event`;
   - `/facts: the living graph draws verb tags, orbs, pulses and contradiction arcs from events, and says so when there are none`;
   - `every route is wired: the decks are mounted by the pages and the atlas by /harness`;
   - `makes nothing up: no random numbers, timers or SMIL in the components, and no new dependency`.
6. **Motion:**
   - `defines the eleven keyframes, each with its utility class, and is imported by the root layout`;
   - `freezes every keyframe and transition under prefers-reduced-motion and the /profile switch`.
7. **Earlier specs still hold:**
   - `tests/command-center.test.ts`: the empty board's idle night-shift grid, and no "All clear" while an ask waits;
   - `tests/agent-character.test.ts`: no level, rating or score;
   - `tests/work-board.test.ts`: `/work`'s exact loop-engine reads, none twice;
   - `tests/slate.test.ts`: no hex colour outside `tokens.css`;
   - `tests/seam.test.ts`: the data seam.

### Manual

1. **The real-data gate:**
   - **How:** [run the real-data visual harness](../runbooks/run-the-real-data-visual-harness.md) with `--mode gate` against the notebook's `facts-graph.sql`, on a clean commit.
   - **Expect:**
     - exit 0, `gate_pass` true, `git_dirty` false and `loop_rows` 0;
     - every route signed in with status 200 and no console or page error;
     - spec 0052's `/facts` numbers unchanged.
2. **The idle first screens:** in the harness's PNGs, every deck shows its idle state, with no overlap and no layout shift on:
   - `/`: Night shift 0/9 and "Quiet overnight";
   - `/runs`: "No run is paused on an ask or escalated by a judge";
   - `/agents`: every agent asleep;
   - `/work`: no claim yet;
   - `/harness`: the atlas with live counts and no spoke lit;
   - `/facts`: the pedestal rings under the constellations.
3. **A live day:** on a hub with runs, tasks and runtime facts:
   - `/facts` shows verb tags and orbs on the nodes agents touched;
   - `/runs` lights its night shift, tree, sorter and fan;
   - `/agents` wakes the agents that acted.
