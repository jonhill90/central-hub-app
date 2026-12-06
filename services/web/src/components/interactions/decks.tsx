'use client'
// Spec 0054: each route's live wiring. A deck takes the HubActivityEvents its page read on the server (`initial`, so the
// first paint is real with no script), keeps them live with useHubActivityStream when the page's runs read answered
// (`poll`), and lays out that route's X-research interactions. A deck never invents an event: with none, each part
// shows its own idle state. `now` is the server's clock at render, so the page and the browser say the same ages.
import { useMemo, type ReactNode } from 'react'
import type { RunSummary } from '@/lib/hub'
import { agentScenes, escalations, statSheet, type HubActivityEvent, type StatInput } from '@/lib/hub-activity-stream'
import { useHubActivityStream, useReducedMotion } from '../useHubActivityStream'
import { LiveBadge, IdleNote } from './parts'
import { ChangedOvernightDigest, DefaultIfNoReplyCard, MilestoneTrack, NightShiftGrid } from './HomeInteractions'
import { EdgeBundledRunGraph, EscalationBar, HandoffFlow, SearchFanTrace, SwarmPlume, TaskPickupStrip, TerminalAgentTree, VerdictSorter, VerifiedStamp } from './RunInteractions'
import { AgentsAtWorkStrip, FleetList, OneScenePerAgent, StatSheet20 } from './AgentInteractions'
import { HoloAgentCard } from './HoloAgentCard'
import { NotebookReadActivityCard, TaskCoordinationStrip } from './WorkInteractions'

export interface DeckProps { initial: HubActivityEvent[]; poll: boolean; now: number }

function DeckHead({ title, status, count, children }: { title: string; status: Parameters<typeof LiveBadge>[0]['status']; count: number; children?: ReactNode }) {
  return <div className="xr-head xr-deck-head"><h2>{title}</h2><span className="xr-agents-bar" style={{ margin: 0 }}>{children}<LiveBadge status={status} count={count} /></span></div>
}

/** /: the milestone track, what changed overnight and the asks with their deadline (the night shift is the run board's,
 *  NightShiftDeck). */
export function HomeActivityDeck({ initial, poll, now, facts, graphs, asksKnown = true }: DeckProps & { facts: number | null; graphs: number | null
  /** Whether the asks could be read; when not, the ask card says so instead of "All clear". */
  asksKnown?: boolean }) {
  const { events, status } = useHubActivityStream({ initial, poll })
  const asks = useMemo(() => escalations(events), [events])
  const runs = new Set(events.filter((e) => e.runId).map((e) => e.runId)).size
  const counts = {
    facts, graphs, runs, claims: events.filter((e) => e.kind === 'task_claimed').length, handoffs: events.filter((e) => e.kind === 'task_handoff').length,
    verified: events.filter((e) => e.kind === 'run_completed' && e.source === 'loop.runs' && e.status === 'DELIVERED' && e.sha256).length,
  }
  return (
    <section className="xr-deck" aria-label="What the agents are doing" data-deck="home" data-events={events.length}>
      <DeckHead title="What the agents are doing" status={status} count={events.length} />
      <MilestoneTrack counts={counts} />
      <div className="xr-grid-2">
        <ChangedOvernightDigest events={events} now={now} />
        <DefaultIfNoReplyCard asks={asks} now={now} known={asksKnown} />
      </div>
    </section>
  )
}

/** The night shift on its own, live: the home page's run board (in place of spec 0053's static preview). */
export function NightShiftDeck({ initial, poll, now, size = 9 }: DeckProps & { size?: number }) {
  const { events } = useHubActivityStream({ initial, poll })
  return <NightShiftGrid events={events} now={now} size={size} action={{ href: '/runs', label: 'Loops' }} />
}

/** /runs and /loops: the owner's escalations, the night shift and the agent tree first; then the judges, the hand-offs,
 *  the search fan and its trace, the runs bundled by loop and the task pick-ups. */
export function RunsActivityDeck({ initial, poll, now, runs }: DeckProps & { runs: readonly RunSummary[] }) {
  const { events, status } = useHubActivityStream({ initial, poll })
  const still = useReducedMotion()
  const liveRuns = useMemo(() => {
    const listed = new Map(runs.map((r) => [r.run_id, r]))
    for (const e of events) if (e.source === 'loop.runs' && e.runId && listed.has(e.runId)) listed.set(e.runId, { ...listed.get(e.runId)!, status: (e.status as RunSummary['status']) ?? listed.get(e.runId)!.status })
    return [...listed.values()]
  }, [runs, events])
  return (
    <section className="xr-deck" aria-label="Live loop activity" data-deck="runs" data-events={events.length}>
      <DeckHead title="Live loop activity" status={status} count={events.length} />
      <EscalationBar events={events} now={now} />
      <div className="xr-grid-2">
        <NightShiftGrid events={events} now={now} title="Night-shift grid" />
        <TerminalAgentTree events={events} />
      </div>
      <div className="xr-grid-2">
        <VerdictSorter events={events} still={still} />
        <HandoffFlow events={events} />
      </div>
      <div className="xr-grid-2">
        <SearchFanTrace events={events} />
        <SwarmPlume events={events} still={still} />
      </div>
      <div className="xr-grid-2">
        <EdgeBundledRunGraph runs={liveRuns} />
        <TaskPickupStrip events={events} now={now} />
      </div>
    </section>
  )
}

/** /runs/[runId]: this run's escalation, its checks and stamp, its tree, its judges and its search. */
export function RunDetailActivityDeck({ initial, poll, now, run }: DeckProps & { run: RunSummary }) {
  const { events: all, status } = useHubActivityStream({ initial, poll, details: 6 })
  const still = useReducedMotion()
  const events = useMemo(() => all.filter((e) => e.runId === run.run_id), [all, run.run_id])
  const current = events.find((e) => e.source === 'loop.runs')
  const live = current ? { ...run, status: (current.status as RunSummary['status']) ?? run.status, receipt_sha256: current.sha256 ?? run.receipt_sha256 } : run
  return (
    <section className="xr-deck" aria-label="This run, live" data-deck="run" data-events={events.length}>
      <DeckHead title="This run, live" status={status} count={events.length} />
      <EscalationBar events={events} now={now} />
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

/** /agents: the agents-at-work strip and one scene per agent, every known agent shown, asleep until it acts. */
export function AgentsActivityDeck({ initial, poll, now, agents }: DeckProps & { agents: readonly string[] }) {
  const { events, status } = useHubActivityStream({ initial, poll })
  const scenes = useMemo(() => agentScenes(events, agents, now), [events, agents, now])
  return (
    <section className="xr-deck" aria-label="Agents at work" data-deck="agents" data-events={events.length}>
      <DeckHead title="Agents at work" status={status} count={events.length} />
      <AgentsAtWorkStrip scenes={scenes} />
      <OneScenePerAgent scenes={scenes} now={now} />
    </section>
  )
}

/** The events that name an agent: its own, a hand-off to it, or a run of a graph named for it. */
export const eventsOfAgent = (events: readonly HubActivityEvent[], id: string) => {
  const low = id.toLowerCase()
  return events.filter((e) => e.agent.toLowerCase() === low || e.peer?.toLowerCase() === low || (e.source.startsWith('loop.run') && e.agent.toLowerCase().includes(low)))
}

/** /agents/[agent]: its holo card (what it is doing now, and the fleet) and its 20-segment stat sheet. */
export function AgentDetailDeck({ initial, poll, now, agent, stats, fleet }: DeckProps & { agent: string; stats: Omit<StatInput, 'runs' | 'verified'>; fleet: readonly string[] }) {
  const { events, status } = useHubActivityStream({ initial, poll })
  const still = useReducedMotion()
  const mine = useMemo(() => eventsOfAgent(events, agent), [events, agent])
  const scene = agentScenes(mine, [agent], now).find((s) => s.agent.toLowerCase() === agent.toLowerCase()) ?? agentScenes(mine, [], now)[0] ?? agentScenes([], [agent], now)[0]
  const runIds = new Set(mine.filter((e) => e.runId).map((e) => e.runId))
  const verified = new Set(mine.filter((e) => e.kind === 'run_completed' && e.source === 'loop.runs' && e.status === 'DELIVERED' && e.sha256).map((e) => e.runId)).size
  const rows = statSheet({ ...stats, runs: poll || events.length ? runIds.size : null, verified })
  const scenes = useMemo(() => agentScenes(events, fleet, now), [events, fleet, now])
  return (
    <section className="xr-deck" aria-label={`${agent} at work`} data-deck="agent" data-events={mine.length}>
      <DeckHead title="At work" status={status} count={mine.length} />
      <div className="xr-grid-2">
        <HoloAgentCard scene={scene}><h4 className="small muted" style={{ margin: '10px 0 6px' }}>The fleet</h4><FleetList scenes={scenes} now={now} /></HoloAgentCard>
        <StatSheet20 rows={rows} still={still} />
      </div>
    </section>
  )
}

/** /work: the task coordination strip and the night shift of tasks. */
export function WorkActivityDeck({ initial, poll, now }: DeckProps) {
  const { events, status } = useHubActivityStream({ initial, poll })
  const taskEvents = useMemo(() => events.filter((e) => e.taskId), [events])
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
