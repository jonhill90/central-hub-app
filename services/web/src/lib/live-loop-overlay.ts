// Pure helpers for <LiveLoopOverlay> (IA v3): turns one run's read (GET /api/v1/runs/<id>) and a graph topology into
// the marks, the highlighted step and the words the overlay shows. Nothing is fetched or invented here: with no run, or a
// run that cannot be read, the answer says so (`empty` / `unavailable`) and carries no step, mark or verdict.
import type { GraphEntry, GraphTopology } from './loop-control'
import { graphFileFor, nodeMarks, type NodeMark } from './graph-layout'
import type { RunEvent, RunStatus, RunStep, RunSummary } from './hub'
import { runStatusTone, type RunOutcomeTone } from './loop-explorer-helpers'
import { RUN_ID_RE } from './work-board-catalog'

export const OVERLAY_EMPTY_TEXT = 'No run is attached yet.'
export const OVERLAY_LOOPS_HREF = '/loops'
export const OVERLAY_RUNS_HREF = '/runs'

/** A run id as the board and chat threads store it: a valid id, else null (never a path-shaped or empty string). */
export function cleanRunId(v: unknown): string | null {
  return typeof v === 'string' && RUN_ID_RE.test(v) ? v : null
}

export type RunRead =
  | { kind: 'ready'; run: RunSummary; steps: RunStep[]; events: RunEvent[] }
  | { kind: 'unavailable'; note: string }

const NOT_FOUND = 'This run was not found.'
const NO_STORE = 'The run store is not connected, so the live graph cannot be drawn.'
const UNREADABLE = 'The run could not be read.'

/** Maps the raw answer of GET /api/v1/runs/<id> to a RunRead. Never throws; an odd body is "unavailable". */
export function readRunAnswer(httpOk: boolean, status: number, body: unknown): RunRead {
  if (!httpOk) return { kind: 'unavailable', note: status === 404 ? NOT_FOUND : UNREADABLE }
  const b = body as { available?: unknown; run?: unknown; steps?: unknown; events?: unknown } | null
  if (!b || typeof b !== 'object') return { kind: 'unavailable', note: UNREADABLE }
  if (b.available === false) return { kind: 'unavailable', note: NO_STORE }
  const run = b.run as RunSummary | undefined
  if (b.available !== true || !run || typeof run.run_id !== 'string' || typeof run.graph_id !== 'string' || typeof run.status !== 'string') {
    return { kind: 'unavailable', note: UNREADABLE }
  }
  return { kind: 'ready', run, steps: Array.isArray(b.steps) ? (b.steps as RunStep[]) : [], events: Array.isArray(b.events) ? (b.events as RunEvent[]) : [] }
}

export const isLiveStatus = (s: RunStatus): boolean => s === 'RUNNING' || s === 'PAUSED_ASK' || s === 'WAITING_CHILDREN'

/** The graph file for a run's graph_id among the listed entries (valid ones only), else null. */
export function graphFileForRun(graphId: string, entries: readonly GraphEntry[]): string | null {
  return graphFileFor(graphId, entries.filter((e) => e.valid).map((e) => ({ name: e.name, id: e.id })))
}

export interface OverlayVerdict { node: string; text: string; tone: NodeMark['tone']; round: number }
export interface OverlayView {
  status: RunStatus
  tone: RunOutcomeTone
  live: boolean
  /** The step the run is at (RUNNING / PAUSED), else the step it ended on; null when the run reports none. */
  highlight: string | null
  marks: Record<string, NodeMark>
  verdicts: OverlayVerdict[]
  /** Steps of the graph that have a settled step, and the graph's step count. */
  settled: number
  total: number
  headline: string
}

/** Marks, highlight and a one-line headline for a read run on its topology (the topology may be null: headline only). */
export function overlayView(read: Extract<RunRead, { kind: 'ready' }>, topology: Pick<GraphTopology, 'nodes' | 'panels'> | null): OverlayView {
  const { run, steps, events } = read
  const marks = nodeMarks(steps, events, run.status)
  const known = new Set(topology ? [...topology.nodes.map((n) => n.id), ...topology.panels.map((p) => p.id)] : Object.keys(marks))
  const lastStep = [...steps].sort((a, b) => a.step_index - b.step_index).at(-1)?.node_id ?? null
  const highlight = run.current_node ?? run.final_node ?? lastStep
  const verdicts: OverlayVerdict[] = Object.entries(marks)
    .filter(([node]) => known.has(node))
    .map(([node, m]) => ({ node, text: m.text, tone: m.tone, round: m.round }))
  const total = topology ? topology.nodes.length : 0
  const live = isLiveStatus(run.status)
  const at = highlight ? ` at ${highlight}` : ''
  const headline = live ? `${run.status.replace('_', ' ').toLowerCase()}${at}` : `${run.status.toLowerCase()}${at}`
  return { status: run.status, tone: runStatusTone(run.status), live, highlight, marks, verdicts, settled: verdicts.length, total, headline }
}

/** The compact pill text for a task card: the run's status and, when it reports one, its step. */
export function loopPillText(run: Pick<RunSummary, 'status'> & Partial<Pick<RunSummary, 'current_node' | 'final_node'>>): string {
  const node = run.current_node ?? run.final_node
  return node ? `${run.status} · ${node}` : run.status
}
