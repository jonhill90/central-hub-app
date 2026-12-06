// The Command Center's X-research visuals (spec 0051): the milestone track, the live track status grid, the Needs Your
// Call card and the Changed Overnight strip. Pure: the page passes in what it read and the time, nothing here reads
// anything, and nothing is invented: a stage, a deadline or a change is shown only when a row says so.
//
// - The milestone track is the /work board's most active epic (a task with sub-tasks, spec 0049), its sub-tasks in the
//   order they were created; when no epic can be read, it is the newest run's lifecycle, from its own columns.
// - A track is one loop graph (a run's graph_id): delivered of all its runs, hatched when it waits on a person
//   (PAUSED_ASK) or when its newest run ended FAILED or ABORTED.
// - Needs Your Call is the longest-waiting ask. Its deadline is the graph's ask node's deadline_days when the topology
//   could be read; else it has none. loop-engine never answers an ask itself, so the fallback is always fail-closed.
// - Changed Overnight is every run and /work task updated in the 24 hours before `now`, newest first.
import type { RunStatus, RunSummary } from './hub'
import type { GraphTopology } from './loop-control'
import type { WorkTask } from './work-board-catalog'

const ms = (t: string | null | undefined) => (t ? Date.parse(t) : NaN)
const DAY = 86_400_000

// --- the milestone track ------------------------------------------------------------------------------------------------

export type MilestoneState = 'done' | 'current' | 'upcoming'
export interface Milestone { id: string; label: string; state: MilestoneState; detail: string; href: string | null }
export interface MilestoneTrack {
  /** Where the stops come from: the /work board's epic, the newest run's lifecycle, or nothing readable. */
  source: 'epic' | 'run' | 'none'
  title: string; href: string | null; milestones: Milestone[]
  done: number; total: number
  /** Why the track is what it is (which source, or why there is none). */
  note: string
}

const OPEN = (t: WorkTask) => t.status !== 'done' && t.status !== 'cancelled'

/** The epic with the newest activity among itself and its sub-tasks, open epics first; null with none. */
export function activeEpic(tasks: readonly WorkTask[]): { epic: WorkTask; subs: WorkTask[] } | null {
  const subsOf = new Map<string, WorkTask[]>()
  for (const t of tasks) if (t.parent_task_id) subsOf.set(t.parent_task_id, [...(subsOf.get(t.parent_task_id) ?? []), t])
  const epics = tasks.filter((t) => (subsOf.get(t.id) ?? []).length > 0)
  if (!epics.length) return null
  const last = (e: WorkTask) => Math.max(ms(e.updated_at) || 0, ...(subsOf.get(e.id) ?? []).map((s) => ms(s.updated_at) || 0))
  const epic = [...epics].sort((a, b) => Number(OPEN(b)) - Number(OPEN(a)) || last(b) - last(a) || a.id.localeCompare(b.id))[0]
  const subs = (subsOf.get(epic.id) ?? []).filter((s) => s.status !== 'cancelled')
    .sort((a, b) => (ms(a.created_at) || 0) - (ms(b.created_at) || 0) || a.id.localeCompare(b.id))
  return { epic, subs }
}

/** The run's lifecycle stops, each from one of its own columns. */
export function runLifecycle(r: RunSummary): Milestone[] {
  const ended = r.status === 'DELIVERED' || r.status === 'FAILED' || r.status === 'ABORTED'
  const stops: { id: string; label: string; reached: boolean; detail: string }[] = [
    { id: 'started', label: 'Started', reached: true, detail: r.created_at },
    { id: 'running', label: r.status === 'PAUSED_ASK' ? 'Asked a person' : 'Working', reached: r.status !== 'UNKNOWN', detail: r.status },
    { id: 'final', label: 'Final node', reached: r.final_node !== null, detail: r.final_node ?? 'not reached yet' },
    { id: 'ended', label: r.status === 'DELIVERED' ? 'Delivered' : ended ? (r.status === 'FAILED' ? 'Failed' : 'Aborted') : 'Delivered', reached: ended, detail: r.finished_at ?? 'not finished' },
    { id: 'receipt', label: 'Receipt', reached: r.receipt_sha256 !== null, detail: r.receipt_sha256 ? `sha256 ${r.receipt_sha256.slice(0, 12)}` : 'none yet' },
  ]
  const first = stops.findIndex((s) => !s.reached)
  return stops.map((s, i) => ({ id: s.id, label: s.label, detail: s.detail, href: `/runs/${encodeURIComponent(r.run_id)}`, state: first === -1 || i < first ? 'done' : i === first ? 'current' : 'upcoming' }))
}

/** The track: the active epic's sub-tasks when the board was read and holds one, else the newest run's lifecycle. */
export function milestoneTrack(tasks: readonly WorkTask[] | null, runs: readonly RunSummary[] | null, boardNote: string | null = null): MilestoneTrack {
  const found = tasks ? activeEpic(tasks) : null
  if (found) {
    const { epic, subs } = found
    const firstOpen = subs.findIndex(OPEN)
    const milestones: Milestone[] = subs.map((s, i) => ({
      id: s.id, label: s.title, href: `/work?task=${encodeURIComponent(s.id)}`,
      state: s.status === 'done' ? 'done' : i === firstOpen ? 'current' : 'upcoming',
      detail: `${s.status.replace('_', ' ')}${s.claimed_by ? ` · ${s.claimed_by}` : s.assignee_agent_id ? ` · ${s.assignee_agent_id}` : ''}`,
    }))
    const done = milestones.filter((m) => m.state === 'done').length
    return { source: 'epic', title: epic.title, href: `/work?task=${encodeURIComponent(epic.id)}`, milestones, done, total: milestones.length, note: `The /work epic ${epic.id} and its ${milestones.length} sub-tasks, oldest first.` }
  }
  const newest = [...(runs ?? [])].sort((a, b) => (ms(b.updated_at) || 0) - (ms(a.updated_at) || 0) || a.run_id.localeCompare(b.run_id))[0]
  const why = tasks === null ? `the /work board cannot be read${boardNote ? ` (${boardNote})` : ''}` : 'the /work board holds no epic'
  if (newest) {
    const milestones = runLifecycle(newest)
    return { source: 'run', title: `${newest.graph_id} · ${newest.run_id}`, href: `/runs/${encodeURIComponent(newest.run_id)}`, milestones, done: milestones.filter((m) => m.state === 'done').length, total: milestones.length, note: `The newest run's lifecycle: ${why}.` }
  }
  return { source: 'none', title: 'No milestone yet', href: null, milestones: [], done: 0, total: 0, note: `No epic and no run to track: ${why}, and no run can be read.` }
}

// --- the live track status grid -----------------------------------------------------------------------------------------

export type TrackState = 'ok' | 'running' | 'gated' | 'blocked'
export interface Track {
  graph: string; total: number; delivered: number; running: number; gated: number; failed: number
  /** Delivered of all, whole percent. */
  pct: number; state: TrackState; latest: RunSummary; note: string
}

const FAILED: readonly RunStatus[] = ['FAILED', 'ABORTED']

/** One track a loop graph, the newest first, at most `max`. Gated (an ask waits) wins over blocked (the newest run failed). */
export function trackStatusGrid(runs: readonly RunSummary[], max = 12): Track[] {
  const by = new Map<string, RunSummary[]>()
  for (const r of runs) by.set(r.graph_id, [...(by.get(r.graph_id) ?? []), r])
  const tracks = [...by.entries()].map(([graph, list]): Track => {
    const sorted = [...list].sort((a, b) => (ms(b.updated_at) || 0) - (ms(a.updated_at) || 0) || a.run_id.localeCompare(b.run_id))
    const latest = sorted[0]
    const n = (s: readonly RunStatus[]) => list.filter((r) => s.includes(r.status)).length
    const delivered = n(['DELIVERED']), running = n(['RUNNING']), gated = n(['PAUSED_ASK']), failed = n(FAILED)
    const state: TrackState = gated ? 'gated' : FAILED.includes(latest.status) ? 'blocked' : running ? 'running' : 'ok'
    const note = state === 'gated' ? `${gated} waiting on a person` : state === 'blocked' ? `newest run ${latest.status.toLowerCase()}` : state === 'running' ? `${running} running` : latest.status === 'DELIVERED' ? 'newest run delivered' : `newest run ${latest.status.toLowerCase()}`
    return { graph, total: list.length, delivered, running, gated, failed, pct: Math.round((delivered * 100) / list.length), state, latest, note }
  })
  return tracks.sort((a, b) => (ms(b.latest.updated_at) || 0) - (ms(a.latest.updated_at) || 0) || a.graph.localeCompare(b.graph)).slice(0, max)
}

// --- needs your call ----------------------------------------------------------------------------------------------------

export interface YourCall {
  run: RunSummary
  /** The ask node, when the graph's topology was read and names it. */
  node: string | null; question: string | null
  /** The graph's deadline in days, and how much of it has passed (0..1, above 1 when overdue); null with none set. */
  deadlineDays: number | null; elapsed: number | null; dueAt: string | null; overdue: boolean
  waitedMs: number
  fallback: string
}

export const FALLBACK_RULE = 'Fallback if no reply: the run stays paused (fail-closed). loop-engine never answers an ask for you, so nothing runs until a person answers.'

/** The ask node a paused run waits at: its final node when that is an ask, else the graph's only ask node. */
export function askNodeOf(run: Pick<RunSummary, 'final_node'>, t: GraphTopology | null): GraphTopology['nodes'][number] | null {
  if (!t) return null
  const asks = t.nodes.filter((n) => n.kind === 'ask')
  return asks.find((n) => n.id === run.final_node) ?? (asks.length === 1 ? asks[0] : null)
}

/** The longest-waiting ask with its deadline (from the graph's ask node only) and the fallback rule; null with none. */
export function needsYourCall(asks: readonly RunSummary[], topology: GraphTopology | null, now: number): YourCall | null {
  const run = asks.filter((r) => r.status === 'PAUSED_ASK').sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.run_id.localeCompare(b.run_id))[0]
  if (!run) return null
  const node = askNodeOf(run, topology)
  const since = ms(run.updated_at)
  const waitedMs = Number.isNaN(since) ? 0 : Math.max(0, now - since)
  const days = node?.deadline_days ?? null
  const elapsed = days && !Number.isNaN(since) ? waitedMs / (days * DAY) : null
  return {
    run, node: node?.id ?? null, question: node?.question ?? null, deadlineDays: days, elapsed,
    dueAt: days && !Number.isNaN(since) ? new Date(since + days * DAY).toISOString().replace(/\.\d{3}Z$/, 'Z') : null,
    overdue: elapsed !== null && elapsed >= 1, waitedMs, fallback: FALLBACK_RULE,
  }
}

// --- changed overnight --------------------------------------------------------------------------------------------------

export interface Change { at: string; kind: 'run' | 'task'; title: string; detail: string; href: string; tone: 'ok' | 'info' | 'warn' | 'danger' }

const RUN_TONE: Record<RunStatus, Change['tone']> = { DELIVERED: 'ok', RUNNING: 'info', PAUSED_ASK: 'warn', FAILED: 'danger', ABORTED: 'danger', UNKNOWN: 'warn' }

/** Every run and task updated within `hours` before `now`, newest first, at most `max`. */
export function changedOvernight(runs: readonly RunSummary[] | null, tasks: readonly WorkTask[] | null, now: number, hours = 24, max = 12): Change[] {
  const from = now - hours * 3_600_000
  const fresh = (t: string) => { const x = ms(t); return !Number.isNaN(x) && x >= from && x <= now + 60_000 }
  const out: Change[] = [
    ...(runs ?? []).filter((r) => fresh(r.updated_at)).map((r): Change => ({
      at: r.updated_at, kind: 'run', title: r.graph_id, detail: `${r.status}${r.final_node ? ` at ${r.final_node}` : ''} · ${r.run_id}`, href: `/runs/${encodeURIComponent(r.run_id)}`, tone: RUN_TONE[r.status] ?? 'info',
    })),
    ...(tasks ?? []).filter((t) => fresh(t.updated_at)).map((t): Change => ({
      at: t.updated_at, kind: 'task', title: t.title, detail: `${t.status.replace('_', ' ')}${t.claimed_by ? ` · ${t.claimed_by}` : ''} · ${t.id}`, href: `/work?task=${encodeURIComponent(t.id)}`,
      tone: t.status === 'done' ? 'ok' : t.status === 'blocked' ? 'danger' : t.status === 'review' ? 'warn' : 'info',
    })),
  ]
  return out.sort((a, b) => (ms(b.at) || 0) - (ms(a.at) || 0) || a.href.localeCompare(b.href)).slice(0, max)
}
