// /work's live reads: the run list and the worker harnesses, and how a fresh task list merges into the board. A read that
// fails says so; it never reads as "nothing is running".
import type { ManagedTask } from './work-board-helpers'

export const LIVE_SYNC_MS = 10_000
/** One read's limit, under the poll interval, so a stalled request is over before the next tick. */
export const SYNC_TIMEOUT_MS = 8_000
export const RUNS_URL = '/api/v1/runs?limit=20'
export const HARNESS_URL = '/api/v1/harnesses/status'
const ACTIVE = ['RUNNING', 'PAUSED_ASK', 'WAITING_CHILDREN']
/** Each active status is asked for by name: an older run still going is not among the latest 20 of every status. */
export const ACTIVE_RUNS_URLS = ACTIVE.map((s) => `/api/v1/runs?status=${s}&limit=200`)
const RECENT_MAX = 5

export interface StripRun { runId: string; graphId: string; status: string }
export interface StripHarness { id: string; label: string; workers: number }
export type RunsRead =
  | { state: 'pending' }
  | { state: 'unavailable'; reason: string }
  | { state: 'ready'; active: StripRun[]; recent: StripRun[]; truncated?: boolean }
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
    truncated: body.truncated === true,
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

/** Runs one request under a signal that aborts after SYNC_TIMEOUT_MS or when the caller's does. */
export async function withTimeout<T>(outer: AbortSignal | undefined, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController()
  const abort = () => ctrl.abort()
  if (outer?.aborted) abort()
  else outer?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, SYNC_TIMEOUT_MS)
  try {
    return await request(ctrl.signal)
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', abort)
  }
}

async function readJson(url: string, outer?: AbortSignal): Promise<{ body: unknown } | { failed: string }> {
  return withTimeout(outer, async (signal) => {
    const stopped = { failed: 'the read timed out or was stopped' }
    try {
      const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal })
      const body: unknown = await res.json().catch(() => null)
      if (signal.aborted) return stopped
      if (res.ok) return { body }
      return { failed: isObj(body) ? text(body.error, `HTTP ${res.status}`) : `HTTP ${res.status}` }
    } catch {
      return signal.aborted ? stopped : { failed: 'the app could not be reached' }
    }
  })
}

async function readRunList(url: string, signal?: AbortSignal): Promise<RunsRead> {
  const r = await readJson(url, signal)
  return 'failed' in r ? { state: 'unavailable', reason: r.failed } : parseRuns(r.body)
}

/** Recent runs from the latest 20, active ones from a read per active status; any failed read makes runs unavailable. */
export async function readRuns(signal?: AbortSignal): Promise<RunsRead> {
  const reads = await Promise.all([RUNS_URL, ...ACTIVE_RUNS_URLS].map((url) => readRunList(url, signal)))
  const active = new Map<string, StripRun>()
  let truncated = false
  for (const [i, read] of reads.entries()) {
    if (read.state !== 'ready') return read
    for (const r of read.active) active.set(r.runId, r)
    // The first read is the latest 20 of every status, so it is always cut short on a busy hub.
    if (i > 0 && read.truncated) truncated = true
  }
  const latest = reads[0] as Extract<RunsRead, { state: 'ready' }>
  return { state: 'ready', active: [...active.values()], recent: latest.recent.filter((r) => !active.has(r.runId)), truncated }
}

export async function readHarnesses(signal?: AbortSignal): Promise<HarnessRead> {
  const r = await readJson(HARNESS_URL, signal)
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
