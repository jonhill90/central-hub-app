// /agents' Live Coordination Timeline (spec 0050), beside the Coordination Graph: what the agents did lately, newest
// first, from real rows only: a task an agent claimed (loop.work_tasks), a handoff between agents (loop.work_events), a
// loop run started or still going (loop.runs) and a box launched (loop.box_executions). Pure and deterministic: no clock
// is read and nothing is called; the component polls the same routes again when Auto-refresh is on.
import type { RunSummary } from './hub'
import type { WbBox } from './boxes'
import type { WorkEvent, WorkTask } from './work-board-catalog'

export type TimelineKind = 'handoff' | 'claim' | 'run' | 'box'
export interface TimelineItem {
  id: string; at: string; kind: TimelineKind
  /** Who did it: an agent id, a person, or the loop's graph. */
  actor: string; target: string | null
  title: string; detail: string; href: string
  /** Running now (a run or box not ended, a claim still open). */
  active: boolean
}
export interface TimelineInput {
  tasks?: readonly WorkTask[] | null; events?: readonly WorkEvent[] | null; runs?: readonly RunSummary[] | null; boxes?: readonly WbBox[] | null
}

export const TIMELINE_MAX = 40
/** A box's command from its summary (`<image> (<argv>)`, spec 0050), without the long image reference. */
export const argvOf = (summary: string) => /\(([^()]*)\)$/.exec(summary)?.[1] ?? summary
const ACTIVE_RUN = new Set(['RUNNING', 'PAUSED_ASK', 'WAITING_CHILDREN'])
const ACTIVE_BOX = new Set(['queued', 'creating', 'running'])
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export function buildTimeline(input: TimelineInput, max = TIMELINE_MAX): TimelineItem[] {
  const out: TimelineItem[] = []
  for (const e of input.events ?? []) {
    if (e.kind !== 'handoff') continue
    out.push({ id: `ev:${e.task_id}:${e.seq}`, at: e.created_at, kind: 'handoff', actor: e.from_agent ?? e.actor, target: e.to_agent,
      title: `handed ${e.task_id} to ${e.to_agent ?? 'someone'}`, detail: e.body.slice(0, 140), href: `/work?task=${encodeURIComponent(e.task_id)}`, active: false })
  }
  for (const t of input.tasks ?? []) {
    if (!t.claimed_by || !t.claimed_at) continue
    out.push({ id: `claim:${t.id}:${t.claimed_at}`, at: t.claimed_at, kind: 'claim', actor: t.claimed_by, target: t.assignee_agent_id,
      title: `claimed ${t.title.slice(0, 80)}`, detail: `${t.id} · ${t.status}${t.run_id ? ` · run ${t.run_id}` : ''}`, href: `/work?task=${encodeURIComponent(t.id)}`,
      active: t.status === 'in_progress' })
  }
  for (const r of input.runs ?? []) {
    const active = ACTIVE_RUN.has(r.status)
    out.push({ id: `run:${r.run_id}`, at: active ? r.updated_at : r.finished_at ?? r.updated_at, kind: 'run', actor: r.graph_id, target: null,
      title: active ? `${r.graph_id} is ${r.status === 'RUNNING' ? 'running' : 'waiting for an answer'}` : `${r.graph_id} ended ${r.status}`,
      detail: `${r.run_id}${r.final_node ? ` · at ${r.final_node}` : ''}`, href: `/runs/${encodeURIComponent(r.run_id)}`, active })
  }
  for (const b of input.boxes ?? []) {
    out.push({ id: `box:${b.box_id}`, at: b.created_at, kind: 'box', actor: b.agent_id, target: b.target,
      title: `${b.dry_run ? 'dry-ran' : 'launched'} a box on ${b.target} · ${b.status}`, detail: `${b.k8s_job_name} · ${argvOf(b.command_summary)}`.slice(0, 160),
      href: `/agents?agent=${encodeURIComponent(b.agent_id)}&tab=box`, active: !b.dry_run && ACTIVE_BOX.has(b.status) })
  }
  return out.sort((a, b) => cmp(b.at, a.at) || cmp(a.id, b.id)).slice(0, max)
}

/** How many of each kind, and how many are active now. */
export function timelineCounts(items: readonly TimelineItem[]): Record<TimelineKind | 'active', number> {
  const c = { handoff: 0, claim: 0, run: 0, box: 0, active: 0 }
  for (const i of items) { c[i.kind]++; if (i.active) c.active++ }
  return c
}
