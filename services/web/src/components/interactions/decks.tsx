'use client'
// Spec 0054: each route's live wiring. A deck takes the HubActivityEvents its page read on the server (`initial`, so the
// first paint is real with no script), keeps them live with useHubActivityStream when the page's runs read answered
// (`poll`), and lays out that route's X-research interactions. A deck never invents an event: with none, each part
// shows its own idle state. `now` is the server's clock at render, so the page and the browser say the same ages.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { RunSummary } from '@/lib/hub'
import { agentScenes, escalations, orgChart, radarBlips, stampRun, statSheet, type AskQuestions, type HubActivityEvent, type StatInput } from '@/lib/hub-activity-stream'
import { useHubActivityStream, useReducedMotion } from '../useHubActivityStream'
import { LiveBadge, IdleNote } from './parts'
import { ChangedOvernightDigest, ChangedOvernightStrip, DefaultIfNoReplyCard, MilestoneTrack, NightShiftGrid } from './HomeInteractions'
import { AgentOrgChart, BoxActivityCard, EdgeBundledRunGraph, EscalationBar, HandoffFlow, RadarAgentPicker, RunStampCard, SearchFanTrace, SwarmPlume, TaskPickupStrip, TerminalAgentTree, VerdictSorter, VerifiedStamp } from './RunInteractions'
import { AgentTurnCard, AgentsAtWorkStrip, FleetList, OneScenePerAgent, StatSheet20 } from './AgentInteractions'
import type { TurnView } from '@/lib/harness-visuals'
import { HoloAgentCard } from './HoloAgentCard'
import { AgentCursorMark, FleetCards, RosterGrid, SessionsList, StatSheetI1 } from './AgentRoster'
import { agentActivity, attributeToAgents, cursorTarget, i1Rows, liveSessions, runsOfAgent, type AgentSession, type GraphAgents, type RosterCard, type SheetStats } from '@/lib/agent-roster'
import { NotebookReadActivityCard, TaskCoordinationStrip } from './WorkInteractions'
import type { SystemsMapModel } from '@/lib/systems-map'
import { SystemsAgentsMap, type MapStat } from '../SystemsAgentsMap'

export interface DeckProps { initial: HubActivityEvent[]; poll: boolean; now: number }

function DeckHead({ title, status, count, children }: { title: string; status: Parameters<typeof LiveBadge>[0]['status']; count: number; children?: ReactNode }) {
  return <div className="xr-head xr-deck-head"><h2>{title}</h2><span className="xr-agents-bar" style={{ margin: 0 }}>{children}<LiveBadge status={status} count={count} /></span></div>
}

export const HOME_PARTS = ['milestones', 'overnight', 'asks'] as const
export type HomePart = (typeof HOME_PARTS)[number]

/** /: the milestone track, what changed overnight and the asks with their deadline (the night shift is the run board's,
 *  NightShiftDeck). Spec 0066: `map` (the Systems × Agents map, pulsed by this deck's events) is the hero in `lead`'s
 *  place. Spec 0062: `lead` (the hero) makes it the Command Center's first screen, on one stream: the hero, the
 *  night shift and the asks side by side, the milestone track under them, each with its data-testid (spec 0064: and the
 *  one-row overnight strip under the track, so both are above the fold at 1440x900); `parts` picks
 *  which of the deck's parts show (the overnight digest further down the page, on its own). */
export function HomeActivityDeck({ initial, poll, now, facts, graphs, asksKnown = true, lead = null, map, parts = HOME_PARTS, questions = {} }: DeckProps & { facts: number | null; graphs: number | null
  /** Whether the asks could be read; when not, the ask card says so instead of "All clear". */
  asksKnown?: boolean
  /** Spec 0073 (XR-HI7): the ask nodes' questions, for the ask card. */
  questions?: AskQuestions
  /** Spec 0062: the first screen's hero; with it the deck is the top grid (night shift, asks, milestones). */
  lead?: ReactNode
  /** Spec 0066: the Systems × Agents map as the hero, pulsed by this deck's own live events. */
  map?: { model: SystemsMapModel; stats?: MapStat[] }
  parts?: readonly HomePart[] }) {
  const { events, status } = useHubActivityStream({ initial, poll })
  const asks = useMemo(() => escalations(events), [events])
  const runs = new Set(events.filter((e) => e.runId).map((e) => e.runId)).size
  const counts = {
    facts, graphs, runs, claims: events.filter((e) => e.kind === 'task_claimed').length, handoffs: events.filter((e) => e.kind === 'task_handoff').length,
    verified: events.filter((e) => e.kind === 'run_completed' && e.source === 'loop.runs' && e.status === 'DELIVERED' && e.sha256).length,
  }
  if (lead || map) {
    return (
      <section className="xr-deck cc-top" aria-label="The hub at a glance and its night shift" data-deck="home-top" data-events={events.length} data-stream={status}>
        <div className="cc-top-hero">{map ? <SystemsAgentsMap model={map.model} stats={map.stats} events={events} now={now} /> : lead}</div>
        <div className="cc-top-ns" data-testid="home-night-shift"><NightShiftGrid events={events} now={now} action={{ href: '/runs', label: 'Loops' }} /></div>
        <div className="cc-top-ask" data-testid="home-default-if-no-reply"><DefaultIfNoReplyCard asks={asks} now={now} known={asksKnown} questions={questions} /></div>
        <div className="cc-top-ms" data-testid="home-milestones"><MilestoneTrack counts={counts} /></div>
        <div className="cc-top-ov" data-testid="home-changed-overnight"><ChangedOvernightStrip events={events} now={now} /></div>
      </section>
    )
  }
  const has = (p: HomePart) => parts.includes(p)
  return (
    <section className="xr-deck" aria-label="What the agents are doing" data-deck="home" data-events={events.length}>
      <DeckHead title="What the agents are doing" status={status} count={events.length} />
      {has('milestones') && <MilestoneTrack counts={counts} />}
      {(has('overnight') || has('asks')) && (
        <div className="xr-grid-2">
          {has('overnight') && <ChangedOvernightDigest events={events} now={now} />}
          {has('asks') && <DefaultIfNoReplyCard asks={asks} now={now} known={asksKnown} questions={questions} />}
        </div>
      )}
    </section>
  )
}

/** The night shift on its own, live: the home page's run board (in place of spec 0053's static preview). */
export function NightShiftDeck({ initial, poll, now, size = 9 }: DeckProps & { size?: number }) {
  const { events } = useHubActivityStream({ initial, poll })
  return <NightShiftGrid events={events} now={now} size={size} action={{ href: '/runs', label: 'Loops' }} />
}

/** Spec 0062: the radar's pick, told to the runs list on the same page (RunsCockpit listens). */
export const RUNS_AGENT_EVENT = 'hub:runs-agent'
/** /runs' address with one agent picked (or none), the page's other parameters kept. */
export function runsAgentHref(agent: string | null, query: Readonly<Record<string, string>> = {}): string {
  const q = new URLSearchParams(Object.entries(query).filter(([k]) => k !== 'agent'))
  if (agent) q.set('agent', agent)
  const s = q.toString()
  return s ? `/runs?${s}` : '/runs'
}

/** /runs and /loops: the owner's escalations, the night shift and the agent tree first; then the hand-offs, the search
 *  fan and its trace, the runs bundled by loop and the task pick-ups. Spec 0062: first of all the agent radar (it filters
 *  the org chart here and the runs list below) and the agent org chart with its live link pulses. Spec 0069: the verdict
 *  sorter (compact) beside them, so the judges' verdicts are on the first screen. Spec 0072: the night shift with its
 *  brief-to-grid threads and hopping pick-up sprite beside the agent tree, then the newest delivered run's verified stamp
 *  beside the hand-off Sankey, then the search fan beside the swarm. Spec 0074: and, once a box is read, the agent boxes
 *  beside the task pick-ups. */
export function RunsActivityDeck({ initial, poll, now, runs, agent = null, query = {} }: DeckProps & { runs: readonly RunSummary[]
  /** Spec 0062: the agent the address picked (?agent=), and the page's other parameters for the radar's links. */
  agent?: string | null; query?: Readonly<Record<string, string>> }) {
  const { events, status } = useHubActivityStream({ initial, poll })
  const still = useReducedMotion()
  const [picked, setPicked] = useState<string | null>(agent)
  useEffect(() => {
    const on = (e: Event) => setPicked(typeof (e as CustomEvent).detail === 'string' ? (e as CustomEvent<string>).detail : null)
    window.addEventListener(RUNS_AGENT_EVENT, on)
    return () => window.removeEventListener(RUNS_AGENT_EVENT, on)
  }, [])
  const liveRuns = useMemo(() => {
    const listed = new Map(runs.map((r) => [r.run_id, r]))
    for (const e of events) if (e.source === 'loop.runs' && e.runId && listed.has(e.runId)) listed.set(e.runId, { ...listed.get(e.runId)!, status: (e.status as RunSummary['status']) ?? listed.get(e.runId)!.status })
    return [...listed.values()]
  }, [runs, events])
  const chart = useMemo(() => orgChart(liveRuns, events, now), [liveRuns, events, now])
  const blips = useMemo(() => radarBlips(liveRuns, events, now), [liveRuns, events, now])
  const pick = (a: string | null) => {
    setPicked(a)
    window.history.replaceState(null, '', runsAgentHref(a, Object.fromEntries(new URLSearchParams(window.location.search))))
    window.dispatchEvent(new CustomEvent(RUNS_AGENT_EVENT, { detail: a }))
  }
  const live = liveRuns.some((r) => r.status === 'RUNNING')
  // Spec 0072 (XR-H39): the run /runs stamps, the newest delivered with a receipt (its receipt as the stream says).
  const stamped = useMemo(() => {
    const r = stampRun(liveRuns)
    const end = r ? events.find((e) => e.source === 'loop.runs' && e.runId === r.run_id) : undefined
    return r ? { ...r, receipt_sha256: end?.sha256 ?? r.receipt_sha256 } : null
  }, [liveRuns, events])
  // Spec 0070: with no event read, every view below the top row is idle, so they fold into one closed row (each still
  // drawn, with its own idle note) and the runs list, Start Run and the loop definitions come up the first screen.
  const idle = events.length === 0
  const boxed = events.some((e) => e.kind.startsWith('box_'))
  const rest = (
    <>
      <EscalationBar events={events} now={now} />
      <div className="xr-grid-2">
        <NightShiftGrid events={events} now={now} title="Night-shift grid" beats={{ still }} />
        <TerminalAgentTree events={events} />
      </div>
      <div className="xr-grid-2">
        <RunStampCard run={stamped} events={events} still={still} />
        <HandoffFlow events={events} still={still} />
      </div>
      <div className="xr-grid-2">
        <SearchFanTrace events={events} />
        <SwarmPlume events={events} still={still} />
      </div>
      <EdgeBundledRunGraph runs={liveRuns} />
      {/* Spec 0074 (XR-H45, XR-H47): once an agent box is read, its launches, terminal lines and ends beside the task
          pick-ups (with none, the pick-ups alone, as before). */}
      {boxed ? (
        <div className="xr-grid-2">
          <TaskPickupStrip events={events} now={now} />
          <BoxActivityCard events={events} now={now} />
        </div>
      ) : <TaskPickupStrip events={events} now={now} />}
    </>
  )
  return (
    <section className={`xr-deck${idle ? ' runs-deck-idle' : ''}`} aria-label="Live loop activity" data-deck="runs" data-events={events.length} data-hub-live={live ? 'true' : undefined} data-idle={idle || undefined}>
      <DeckHead title="Live loop activity" status={status} count={events.length} />
      <div className="xr-org-row runs-top-row">
        <RadarAgentPicker blips={blips} selected={picked} onPick={pick} hrefFor={(a) => runsAgentHref(a, query)} still={still} />
        <AgentOrgChart chart={chart} focus={picked} still={still} />
        <div className="runs-verdict-sorter" data-testid="runs-verdict-sorter"><VerdictSorter events={events} still={still} compact /></div>
      </div>
      {idle ? (
        <details className="runs-deck-more" data-testid="runs-deck-more">
          <summary>More live views <span className="muted small">escalations, night shift, agent tree, hand-offs, search fan, swarm, bundled runs and task pick-ups · all idle: no event read yet</span></summary>
          {rest}
        </details>
      ) : rest}
    </section>
  )
}

/** /runs/[runId]: this run's escalation, its checks and stamp, its tree, its judges and its search. Spec 0062: and its
 *  family as an org chart (its parent, its children and the runs it messaged, `family`, with their link pulses) and the
 *  agent boxes it ran. */
export function RunDetailActivityDeck({ initial, poll, now, run, family = [] }: DeckProps & { run: RunSummary
  /** Spec 0062: the runs read beside this one (its parent and children among them); left out, this run alone. */
  family?: readonly RunSummary[] }) {
  const { events: all, status } = useHubActivityStream({ initial, poll, details: 6 })
  const still = useReducedMotion()
  const events = useMemo(() => all.filter((e) => e.runId === run.run_id), [all, run.run_id])
  const current = events.find((e) => e.source === 'loop.runs')
  const live = current ? { ...run, status: (current.status as RunSummary['status']) ?? run.status, receipt_sha256: current.sha256 ?? run.receipt_sha256 } : run
  const chart = useMemo(() => {
    const kin = family.filter((r) => r.run_id !== run.run_id && (r.run_id === run.parent_run_id || r.parent_run_id === run.run_id))
    return orgChart([live, ...kin], events, now)
  }, [family, run.run_id, run.parent_run_id, live, events, now])
  return (
    <section className="xr-deck" aria-label="This run, live" data-deck="run" data-events={events.length} data-hub-live={live.status === 'RUNNING' ? 'true' : undefined}>
      <DeckHead title="This run, live" status={status} count={events.length} />
      <EscalationBar events={events} now={now} />
      <div className="xr-grid-2">
        <AgentOrgChart chart={chart} still={still} title="Its agents: parent, children and messages" />
        <BoxActivityCard events={events} now={now} title="Its agent boxes" />
      </div>
      <div className="xr-grid-2">
        <VerifiedStamp run={live} events={events} still={still} />
        <TerminalAgentTree events={events} title="Its steps as a tree" />
      </div>
      <div className="xr-grid-2">
        <VerdictSorter events={events} still={still} />
        <SearchFanTrace events={events} />
      </div>
    </section>
  )
}

/** /agents: the agents-at-work strip and one scene per agent, every known agent shown, asleep until it acts. Spec 0071
 *  (ROUTE-AGENTS, XR-H26): with `roster`, the deck opens on the roster's ghost-node cards, the same stream's events
 *  attributed to the agent each loop node runs as, so a card wakes, counts its sessions and takes the cursor when its
 *  agent acts. */
export function AgentsActivityDeck({ initial, poll, now, agents, roster = null, scenes: withScenes = true }: DeckProps & { agents: readonly string[]; roster?: { cards: readonly RosterCard[]; map: readonly GraphAgents[] } | null
  /** `false`: the roster alone (no "Agents at work" scenes below it); /agents' Roster tab uses it. Default `true`. */
  scenes?: boolean }) {
  const { events, status } = useHubActivityStream({ initial, poll })
  const scenes = useMemo(() => agentScenes(events, agents, now), [events, agents, now])
  const team = useMemo(() => {
    if (!roster) return null
    const ids = roster.cards.map((c) => c.id)
    const rs = agentScenes(attributeToAgents(events, roster.map), ids, now)
    const sessions = Object.fromEntries(ids.map((id) => [id.toLowerCase(), runsOfAgent(events, id, roster.map).size]))
    return { scenes: rs, sessions, cursor: cursorTarget(rs, ids)?.agent ?? null, working: rs.filter((s) => s.active && ids.some((i) => i.toLowerCase() === s.agent.toLowerCase())).length }
  }, [events, roster, now])
  const idle = events.length === 0 && scenes.every((s) => !s.active)
  const sleeping = scenes.length
  const sleepingLabel = sleeping === 1 ? '1 agent sleeping' : `${sleeping} agents sleeping`
  const sceneViews = (
    <>
      <DeckHead title="Agents at work" status={status} count={events.length} />
      <AgentsAtWorkStrip scenes={scenes} />
      <OneScenePerAgent scenes={scenes} now={now} />
    </>
  )
  return (
    <section className="xr-deck" aria-label="Agents at work" data-deck="agents" data-events={events.length} data-idle={idle || undefined}>
      {roster && team && (
        <section className="ar-roster" data-testid="agents-roster" aria-labelledby="ar-title" data-cards={roster.cards.length} data-working={team.working} data-cursor={team.cursor ?? 'parked'}>
          <div className="xr-head xr-deck-head"><h2 id="ar-title">Agent roster</h2><span className="xr-agents-bar" style={{ margin: 0 }}>
            <span className="ar-count"><b>{roster.cards.filter((c) => c.kind !== 'blueprint').length}</b> agents · <b>{roster.cards.filter((c) => c.kind === 'blueprint').length}</b> ghost nodes · <b>{team.working}</b> working</span>
            <LiveBadge status={status} count={events.length} /></span></div>
          <RosterGrid cards={roster.cards} scenes={team.scenes} sessions={team.sessions} cursor={team.cursor} now={now} />
          {team.cursor === null && <p className="ar-parked"><AgentCursorMark agent={null} parked /></p>}
        </section>
      )}
      {!withScenes ? null : idle ? (
        <details className="runs-deck-more" data-testid="agents-deck-idle">
          <summary>Live agent scenes <span className="muted small">· all idle ({sleepingLabel})</span></summary>
          {sceneViews}
        </details>
      ) : sceneViews}
    </section>
  )
}

/** The events that name an agent: its own, a hand-off to it, or a run of a graph named for it. */
export const eventsOfAgent = (events: readonly HubActivityEvent[], id: string) => {
  const low = id.toLowerCase()
  return events.filter((e) => e.agent.toLowerCase() === low || e.peer?.toLowerCase() === low || (e.source.startsWith('loop.run') && e.agent.toLowerCase().includes(low)))
}

/** /agents/[agent]: its holo card (what it is doing now, and the fleet) and its 20-segment stat sheet; spec 0062: its
 *  newest turn and that turn's diff preview (XR-M24), when the page read one. Spec 0071 (XR-T10, XR-HI1, XR-M24, XR-H26):
 *  with `sheet`, I1's stat sheet in its place (a row lights as the replayed events touch it), the agent's sessions beside
 *  it, and the fleet as cards with bot heads and the agent cursor, the stream's loop events attributed to the agent each
 *  node runs as. */
export function AgentDetailDeck({ initial, poll, now, agent, stats, fleet, turn = null, sheet = null, sessions = null, map = [] }: DeckProps & { agent: string; stats: Omit<StatInput, 'runs' | 'verified'>; fleet: readonly string[]; turn?: TurnView | null
  sheet?: { name: string; meaning: string; rules: readonly string[]; stats: SheetStats; runsKnown: boolean } | null
  sessions?: { rows: readonly AgentSession[]; note: string } | null
  map?: readonly GraphAgents[] }) {
  const { events, status } = useHubActivityStream({ initial, poll })
  const still = useReducedMotion()
  const mine = useMemo(() => (sheet ? agentActivity(events, agent, map) : eventsOfAgent(events, agent)), [events, agent, map, sheet])
  const scene = agentScenes(mine, [agent], now).find((s) => s.agent.toLowerCase() === agent.toLowerCase()) ?? agentScenes(mine, [], now)[0] ?? agentScenes([], [agent], now)[0]
  const runIds = new Set(mine.filter((e) => e.runId).map((e) => e.runId))
  const verified = new Set(mine.filter((e) => e.kind === 'run_completed' && e.source === 'loop.runs' && e.status === 'DELIVERED' && e.sha256).map((e) => e.runId)).size
  const rows = statSheet({ ...stats, runs: poll || events.length ? runIds.size : null, verified })
  const scenes = useMemo(() => agentScenes(sheet ? attributeToAgents(events, map) : events, fleet, now), [events, fleet, now, sheet, map])
  // Spec 0071: the agent itself first, then the rest of the fleet, then any other actor the events name (each group as
  // agentScenes ordered it), so the agent and its fleet mates are among the cards shown.
  const rank = (a: string) => (a.toLowerCase() === agent.toLowerCase() ? 0 : fleet.some((f) => f.toLowerCase() === a.toLowerCase()) ? 1 : 2)
  const fleetScenes = useMemo(() => [...scenes].sort((x, y) => rank(x.agent) - rank(y.agent)), [scenes, agent, fleet])
  if (sheet) {
    const i1 = i1Rows(sheet.stats, events, agent, map, sheet.runsKnown)
    const list = liveSessions(sessions?.rows ?? [], events, agent, map)
    const counts = Object.fromEntries(fleet.map((a) => [a.toLowerCase(), runsOfAgent(events, a, map).size]))
    counts[agent.toLowerCase()] = Math.max(counts[agent.toLowerCase()] ?? 0, list.length)
    const cursor = cursorTarget(scenes, fleet)?.agent ?? null
    return (
      <section className="xr-deck ad-deck" aria-label={`${agent} at work`} data-deck="agent" data-events={mine.length}>
        <DeckHead title="At work" status={status} count={mine.length} />
        <div className="ad-grid">
          <StatSheetI1 name={sheet.name} meaning={sheet.meaning} rules={sheet.rules} rows={i1} still={still} />
          <div className="ad-side">
            <SessionsList sessions={list} note={sessions?.note ?? 'No session yet.'} now={now} />
            <HoloAgentCard scene={scene} className="ad-holo"><h4 className="small muted" style={{ margin: '10px 0 6px' }}>The fleet</h4><FleetCards scenes={fleetScenes} sessions={counts} cursor={cursor} self={agent} now={now} /></HoloAgentCard>
          </div>
        </div>
        {turn && <AgentTurnCard view={turn} now={now} />}
      </section>
    )
  }
  return (
    <section className="xr-deck" aria-label={`${agent} at work`} data-deck="agent" data-events={mine.length}>
      <DeckHead title="At work" status={status} count={mine.length} />
      <div className="xr-grid-2">
        <HoloAgentCard scene={scene}><h4 className="small muted" style={{ margin: '10px 0 6px' }}>The fleet</h4><FleetList scenes={scenes} now={now} /></HoloAgentCard>
        <StatSheet20 rows={rows} still={still} />
      </div>
      {turn && <AgentTurnCard view={turn} now={now} />}
    </section>
  )
}

/** /work: the task coordination strip and the night shift of tasks. Spec 0070: with no task event read it is one row
 *  (data-compact), the live badge and an honest line, in place of two empty cards; the first event opens it out. */
export function WorkActivityDeck({ initial, poll, now }: DeckProps) {
  const { events, status } = useHubActivityStream({ initial, poll })
  const taskEvents = useMemo(() => events.filter((e) => e.taskId), [events])
  if (!taskEvents.length) {
    return (
      <section className="xr-deck xr-deck-compact" aria-label="Live coordination" data-deck="work" data-events={0} data-compact="true">
        <h2>Live coordination</h2>
        <p className="muted small">No claim, hand-off or move read yet: the task night shift is free. Each one shows here as the board changes.</p>
        <LiveBadge status={status} count={0} />
      </section>
    )
  }
  return (
    <section className="xr-deck" aria-label="Live coordination" data-deck="work" data-events={taskEvents.length}>
      <DeckHead title="Live coordination" status={status} count={taskEvents.length} />
      <div className="xr-grid-2">
        <TaskCoordinationStrip events={taskEvents} now={now} />
        <NightShiftGrid events={taskEvents} now={now} title="Task night shift" />
      </div>
    </section>
  )
}

/** /notebook: the notes agents read lately and what they asserted from them. */
export function NotebookActivityDeck({ initial, poll, now }: DeckProps) {
  const { events, status } = useHubActivityStream({ initial, poll })
  return (
    <section className="xr-deck" aria-label="Notebook activity" data-deck="notebook" data-events={events.length}>
      <NotebookReadActivityCard events={events} now={now} />
      {status === 'error' && <IdleNote>The last read of the runs failed; the reads shown are the last good ones.</IdleNote>}
    </section>
  )
}
