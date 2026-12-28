// /work's live reads: the run list and the worker harnesses, and how a fresh task list merges into the board. A read that
// fails says so; it never reads as "nothing is running".
import type { ManagedTask } from './work-board-helpers'

export const LIVE_SYNC_MS = 10_000
export const RUNS_URL = '/api/v1/runs?limit=20'
export const HARNESS_URL = '/api/v1/harnesses/status'
const ACTIVE = ['RUNNING', 'PAUSED_ASK', 'WAITING_CHILDREN']
const RECENT_MAX = 5

export interface StripRun { runId: string; graphId: string; status: string }
export interface StripHarness { id: string; label: string; workers: number }
export type RunsRead =
  | { state: 'pending' }
  | { state: 'unavailable'; reason: string }
  | { state: 'ready'; active: StripRun[]; recent: StripRun[] }
export type HarnessRead =
  | { state: 'pending' }
  | { state: 'unavailable'; reason: string }
  | { state: 'ready'; online: StripHarness[] }

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown, fallback: string) => (typeof v === 'string' && v ? v : fallback)

export function parseRuns(body: unknown): RunsRead {
  if (!isObj(body) || body.available === false || !Array.isArray(body.runs)) {
    const why = isObj(body) ? text(body.detail, text(body.reason, text(body.error, 'unexpected answer'))) : 'unexpected answer'
    return { state: 'unavailable', reason: why }
  }
  const runs = body.runs.filter(isObj).flatMap((r) =>
    typeof r.run_id === 'string' ? [{ runId: r.run_id, graphId: text(r.graph_id, 'unknown graph'), status: text(r.status, 'UNKNOWN') }] : [],
  )
  return {
    state: 'ready',
    active: runs.filter((r) => ACTIVE.includes(r.status)),
    recent: runs.filter((r) => !ACTIVE.includes(r.status)).slice(0, RECENT_MAX),
  }
}

export function parseHarnesses(body: unknown): HarnessRead {
  if (!isObj(body) || body.measured !== true || !Array.isArray(body.harnesses)) {
    return { state: 'unavailable', reason: isObj(body) ? text(body.reason, 'not measured') : 'unexpected answer' }
  }
  const online = body.harnesses.filter(isObj).flatMap((h) =>
    typeof h.id === 'string' && typeof h.workers_online === 'number' && h.workers_online > 0
      ? [{ id: h.id, label: text(h.label, h.id), workers: h.workers_online }]
      : [],
  )
  return { state: 'ready', online }
}

async function readJson(url: string): Promise<{ body: unknown } | { failed: string }> {
  try {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' })
    const body: unknown = await res.json().catch(() => null)
    if (res.ok) return { body }
    return { failed: isObj(body) ? text(body.error, `HTTP ${res.status}`) : `HTTP ${res.status}` }
  } catch {
    return { failed: 'the app could not be reached' }
  }
}

export async function readRuns(): Promise<RunsRead> {
  const r = await readJson(RUNS_URL)
  return 'failed' in r ? { state: 'unavailable', reason: r.failed } : parseRuns(r.body)
}

export async function readHarnesses(): Promise<HarnessRead> {
  const r = await readJson(HARNESS_URL)
  return 'failed' in r ? { state: 'unavailable', reason: r.failed } : parseHarnesses(r.body)
}

/** The server's API tasks replace the board's; an older version never wins, and an unchanged task keeps its object so an
 *  open inspector's draft is not reset. Backlog and browser-only tasks stay. */
export function mergeFreshTasks(prev: ManagedTask[], fresh: ManagedTask[]): ManagedTask[] {
  const before = new Map(prev.map((t) => [t.id, t]))
  const freshIds = new Set(fresh.map((t) => t.id))
  const next = fresh.map((t) => {
    const old = before.get(t.id)
    if (!old || old.source !== 'api') return t
    if ((old.version ?? 0) > (t.version ?? 0)) return old
    return old.version === t.version && old.updatedAt === t.updatedAt ? old : t
  })
  return [...next, ...prev.filter((t) => t.source !== 'api' && !freshIds.has(t.id))]
}
