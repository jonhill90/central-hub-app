// The home page's numbers and the runs board, worked out on read from what the data client answers (spec 0029). Pure:
// no data is read here. Every number carries whether it is known: a source that is closed, not connected or failing is
// { known: false } and shows as such, never as 0. The run buckets are derived from the run statuses each time, never
// stored.
import type { FactStats, RunList, RunStatus, RunSummary } from './hub'

export interface Metric { known: boolean; value: number | null; detail?: string }
export const unknown = (detail: string): Metric => ({ known: false, value: null, detail })
export const known = (value: number, detail?: string): Metric => (detail ? { known: true, value, detail } : { known: true, value })

export const BOARD = [
  { id: 'running', label: 'Running', statuses: ['RUNNING'] },
  { id: 'needs', label: 'Needs Jon', statuses: ['PAUSED_ASK'] },
  { id: 'delivered', label: 'Delivered', statuses: ['DELIVERED'] },
  { id: 'blocked', label: 'Blocked / Failed', statuses: ['FAILED', 'ABORTED'] },
  { id: 'unknown', label: 'Unknown', statuses: ['UNKNOWN'] },
] as const satisfies readonly { id: string; label: string; statuses: readonly RunStatus[] }[]
export type BoardBucket = (typeof BOARD)[number]['id']

/** The verdict sorter's four buckets on /runs (a paused run is still in flight there). */
export const VERDICTS = [
  { id: 'delivered', label: 'Delivered', statuses: ['DELIVERED'] },
  { id: 'inflight', label: 'Running / Paused', statuses: ['RUNNING', 'PAUSED_ASK'] },
  { id: 'blocked', label: 'Blocked / Failed', statuses: ['FAILED', 'ABORTED'] },
  { id: 'unknown', label: 'Unknown', statuses: ['UNKNOWN'] },
] as const satisfies readonly { id: string; label: string; statuses: readonly RunStatus[] }[]
export type VerdictBucket = (typeof VERDICTS)[number]['id']

type Buckets = readonly { id: string; statuses: readonly RunStatus[] }[]
/** Each bucket's count and whole-percent share (shares of a non-empty board add up to 100). */
function sortInto<B extends Buckets>(buckets: B, runs: Pick<RunSummary, 'status'>[]) {
  const counts = Object.fromEntries(buckets.map((b) => [b.id, 0])) as Record<B[number]['id'], number>
  for (const r of runs) {
    const b = buckets.find((x) => (x.statuses as readonly string[]).includes(r.status)) ?? buckets.find((x) => x.id === 'unknown')!
    counts[b.id as B[number]['id']]++
  }
  const total = runs.length
  const share = Object.fromEntries(buckets.map((b) => [b.id, 0])) as Record<B[number]['id'], number>
  if (total) {
    // Largest remainder, so the bar's segments fill it exactly.
    const exact = buckets.map((b) => ({ id: b.id as B[number]['id'], v: (counts[b.id as B[number]['id']] * 100) / total }))
    for (const e of exact) share[e.id] = Math.floor(e.v)
    let left = 100 - exact.reduce((s, e) => s + Math.floor(e.v), 0)
    for (const e of [...exact].sort((a, b) => (b.v - Math.floor(b.v)) - (a.v - Math.floor(a.v)))) { if (left-- <= 0) break; share[e.id]++ }
  }
  return { total, counts, share }
}

export const deriveRunBoard = (runs: Pick<RunSummary, 'status'>[]) => sortInto(BOARD, runs)
export const deriveVerdicts = (runs: Pick<RunSummary, 'status'>[]) => sortInto(VERDICTS, runs)
export const verdictOf = (status: RunStatus): VerdictBucket => VERDICTS.find((v) => (v.statuses as readonly string[]).includes(status))?.id ?? 'unknown'

/** The runs list as the home page's numbers: all runs (with what is active and delivered), and how many ask. */
export function runMetrics(list: RunList | null): { runs: Metric; needs: Metric } {
  if (!list) return { runs: unknown('the runs cannot be read'), needs: unknown('the runs cannot be read') }
  if (!list.available) return { runs: unknown(list.detail), needs: unknown(list.detail) }
  const b = deriveRunBoard(list.runs)
  return {
    runs: known(list.count, `${b.counts.running} running, ${b.counts.delivered} delivered${list.truncated ? `, of the newest ${list.limit}` : ''}`),
    needs: known(b.counts.needs, b.counts.needs ? 'paused on a question' : 'nothing waiting'),
  }
}

export function factMetric(stats: FactStats | null): Metric {
  if (!stats) return unknown('the fact graph cannot be read')
  if (!stats.available) return unknown(stats.reason)
  return known(stats.facts, `${stats.entities} entities, ${stats.active_facts} active`)
}

/** The asks, the longest waiting first. */
export function waitingAsks<T extends Pick<RunSummary, 'status' | 'run_id' | 'updated_at'>>(runs: T[]): T[] {
  return runs.filter((r) => r.status === 'PAUSED_ASK').sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.run_id.localeCompare(b.run_id))
}

/** How long since a stored time, in the two largest whole units ("3d 4h", "2h 5m", "4m", "just now"); '' for a bad time. */
export function waited(since: string, now = Date.now()): string {
  const t = Date.parse(since)
  if (Number.isNaN(t)) return ''
  const m = Math.max(0, Math.floor((now - t) / 60000))
  if (m < 1) return 'just now'
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), min = m % 60
  if (d) return h ? `${d}d ${h}h` : `${d}d`
  if (h) return min ? `${h}h ${min}m` : `${h}h`
  return `${min}m`
}
