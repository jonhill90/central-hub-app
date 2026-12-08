// Spec 0079: when an agent is really at work, and where. The live agent sprite (LiveAgentSprite.tsx) moves only on what
// this module finds in a read: a run loop-engine says is RUNNING (working), PAUSED_ASK (waiting on a person's answer) or
// WAITING_CHILDREN (handed off to the runs it started); an acpx worker busy on a job; an agent box running on c1. Anything
// else, and every read that failed or was not made, is no live agent: the sprite parks or is not drawn. No demo motion.
// Pure: the pages read, this decides.
import type { RunStatus, RunSummary } from './hub'
import type { GraphTopology } from './loop-control'
import type { WbHarnessWorkers } from './acpx'
import type { WbBoxStatus } from './boxes'
import { runOfGraph } from './graph-layout'

export type SpriteState = 'working' | 'waiting_ask' | 'handed_off'
export const SPRITE_STATES: readonly SpriteState[] = ['working', 'waiting_ask', 'handed_off']
export const SPRITE_LABEL: Readonly<Record<SpriteState, string>> = { working: 'working', waiting_ask: 'waiting on an answer', handed_off: 'handed off' }

/** The sprite a run's status earns: only a live run has one. */
export function runSprite(status: RunStatus): SpriteState | null {
  return status === 'RUNNING' ? 'working' : status === 'PAUSED_ASK' ? 'waiting_ask' : status === 'WAITING_CHILDREN' ? 'handed_off' : null
}

/** Seconds from `from` to `to` (ISO times), never negative; null when either does not parse. */
export function secondsBetween(from: string, to: string | number): number | null {
  const a = Date.parse(from), b = typeof to === 'number' ? to : Date.parse(to)
  return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, Math.round((b - a) / 1000)) : null
}
/** 42 s, 7 min 05 s, 3 h 12 min. */
export function elapsedLabel(s: number | null): string {
  if (s == null) return 'unknown'
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} min`
}

export interface LiveRun {
  run_id: string; graph_id: string; status: RunStatus; state: SpriteState
  /** The step it is at: its newest step's node, else the node it stopped on; null when neither was read. */
  node: string | null
  steps: number | null
  created_at: string; updated_at: string
}
/** The live runs in a list, newest change first (as the list came). */
export function liveRuns(runs: readonly RunSummary[] | null | undefined): LiveRun[] {
  return (runs ?? []).flatMap((r) => {
    const state = runSprite(r.status)
    return state ? [{ run_id: r.run_id, graph_id: r.graph_id, status: r.status, state, node: r.current_node ?? r.final_node ?? null, steps: r.step_count ?? null, created_at: r.created_at, updated_at: r.updated_at }] : []
  })
}

export interface GraphLive extends LiveRun {
  /** The card the sprite perches on: the run's step when the graph has it, else the entry. */
  perch: string
  /** How many live runs this graph has. */
  count: number
}
/** A graph's newest live run and the step it perches on, or null when no run of it is live. */
export function graphLive(runs: readonly RunSummary[] | null | undefined, t: Pick<GraphTopology, 'id' | 'name' | 'entry' | 'nodes' | 'panels'>): GraphLive | null {
  const mine = liveRuns(runs).filter((r) => runOfGraph(r.graph_id, t))
  if (!mine.length) return null
  const r = mine[0]
  const known = (id: string | null) => id !== null && (t.nodes.some((n) => n.id === id) || t.panels.some((p) => p.id === id))
  // A panel's judge is drawn inside its panel's card: perch on the panel.
  const panel = r.node ? t.panels.find((p) => p.judges.includes(r.node!))?.id ?? null : null
  return { ...r, perch: panel ?? (known(r.node) ? r.node! : t.entry), count: mine.length }
}

export interface FleetLive {
  state: SpriteState | null
  /** acpx workers busy on a job, and those online and idle. */
  busy: number; idle: number
  /** Agent boxes running on c1 (null: the box status was not read). */
  boxes: number | null
  label: string
}
/** Whether c1's agents are at work: a busy acpx worker or a running agent box. Idle workers alone park the sprite. */
export function fleetLive(i: { workers: WbHarnessWorkers | null; boxes: WbBoxStatus | null }): FleetLive {
  const ws = i.workers?.workers ?? []
  const busy = ws.filter((w) => w.state === 'busy' || (w.state === 'online' && w.active_job_id)).length
  const idle = ws.filter((w) => w.state === 'online' && !w.active_job_id).length
  const boxes = i.boxes ? (i.boxes.live_enabled ? i.boxes.active_count : 0) : null
  const state: SpriteState | null = busy > 0 || (boxes ?? 0) > 0 ? 'working' : null
  const parts = [busy && `${busy} acpx ${busy === 1 ? 'worker' : 'workers'} on a job`, boxes && `${boxes} agent ${boxes === 1 ? 'box' : 'boxes'} running`].filter(Boolean)
  const label = state ? parts.join(' · ') : idle ? `${idle} acpx ${idle === 1 ? 'worker' : 'workers'} online, idle` : i.workers || i.boxes ? 'no agent at work' : 'not read'
  return { state, busy, idle, boxes, label }
}
