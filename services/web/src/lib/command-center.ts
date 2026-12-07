// The home page's numbers and the runs board, worked out on read from what the data client answers (spec 0029). Pure:
// no data is read here. Every number carries whether it is known: a source that is closed, not connected or failing is
// { known: false } and shows as such, never as 0. The run buckets are derived from the run statuses each time, never
// stored.
import type { FactStats, RunList, RunStatus, RunSummary } from './hub'
import { money, num, type WorkbenchView } from './workbench-catalog'

export interface Metric { known: boolean; value: number | null; detail?: string }
export const unknown = (detail: string): Metric => ({ known: false, value: null, detail })
export const known = (value: number, detail?: string): Metric => (detail ? { known: true, value, detail } : { known: true, value })

export const BOARD = [
  { id: 'running', label: 'Running', statuses: ['RUNNING', 'WAITING_CHILDREN'] },
  { id: 'needs', label: 'Needs input', statuses: ['PAUSED_ASK'] },
  { id: 'delivered', label: 'Delivered', statuses: ['DELIVERED'] },
  { id: 'blocked', label: 'Blocked / Failed', statuses: ['FAILED', 'ABORTED'] },
  { id: 'unknown', label: 'Unknown', statuses: ['UNKNOWN'] },
] as const satisfies readonly { id: string; label: string; statuses: readonly RunStatus[] }[]
export type BoardBucket = (typeof BOARD)[number]['id']

/** The verdict sorter's four buckets on /runs (a paused run is still in flight there). */
export const VERDICTS = [
  { id: 'delivered', label: 'Delivered', statuses: ['DELIVERED'] },
  { id: 'inflight', label: 'Running / Paused', statuses: ['RUNNING', 'PAUSED_ASK', 'WAITING_CHILDREN'] },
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

/** The asks from their own `status=PAUSED_ASK` read (spec 0037), so an ask older than the newest runs is still counted;
 *  a cut answer says the number is a floor. */
export function askMetric(asks: RunList | null): Metric {
  if (!asks) return unknown('the runs cannot be read')
  if (!asks.available) return unknown(asks.detail)
  const n = asks.runs.filter((r) => r.status === 'PAUSED_ASK').length
  if (asks.truncated) return known(n, `paused on a question; more than ${asks.limit} wait`)
  return known(n, n ? 'paused on a question' : 'nothing waiting')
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

// --- the workbench pulse (spec 0037) ----------------------------------------------------------------------------------
// The home page's three workbench tiles, from what /agents and /connect read on the server (spec 0036's WorkbenchView).
// Loop control off, signed out or a list that failed is { known: false } with its reason; a number shown is one read.

/** A tile's value: a count, or a phrase the source itself answered ("No calls today", "Not reported"). */
export interface Pulse extends Metric { shown?: string }

export type WorkbenchPulseView = Pick<WorkbenchView, 'state' | 'agents' | 'providers' | 'models' | 'usage' | 'notes'>
const offReason = (v: WorkbenchPulseView, what: keyof WorkbenchView['notes']) =>
  v.state === 'off' ? 'loop control is off' : v.state === 'signed_out' ? 'sign in to read the workbench' : v.notes[what] ?? 'the workbench cannot be read'

/** The workbench's agents (with how many run and how many have a box), else the catalog's agent sheets. */
export function agentPulse(v: WorkbenchPulseView, sheets: number | null): Pulse {
  if (v.state === 'on' && v.agents) {
    const running = v.agents.filter((a) => a.status === 'running').length
    const boxes = v.agents.filter((a) => a.box_runtime !== 'none').length
    return known(v.agents.length, `${running} running · ${boxes} ${boxes === 1 ? 'box' : 'boxes'} configured`)
  }
  if (sheets !== null) return known(sheets, `agent sheets in the catalog (${offReason(v, 'agents')})`)
  return unknown('the agent sheets cannot be read')
}

/** Connected providers, with how many are saved and how many models are switched on. */
export function providerPulse(v: WorkbenchPulseView): Pulse {
  if (v.state !== 'on' || !v.providers) return unknown(offReason(v, 'providers'))
  const connected = v.providers.filter((p) => p.status === 'connected').length
  const models = v.models ? `${v.models.filter((m) => m.enabled).length} of ${v.models.length} models enabled` : 'models unavailable'
  return known(connected, `of ${v.providers.length} saved connected · ${models}`)
}

/** Today's spend from the policy ledger: an amount, "Not reported" when no call carried a cost, "No calls today". */
export function spendPulse(v: WorkbenchPulseView): Pulse {
  if (v.state !== 'on' || !v.usage) return unknown(offReason(v, 'usage'))
  const u = v.usage
  if (u.calls === 0) return { ...known(0, 'the ledger has no call since midnight UTC'), shown: 'No calls today' }
  const calls = `${num(u.calls)} ${u.calls === 1 ? 'call' : 'calls'} · ${num(u.tokens_total)} tokens`
  return { ...known(u.calls, u.unpriced_calls ? `${calls} · ${u.unpriced_calls} unpriced` : calls), shown: money(u.cost_usd) }
}

/** The line under the heading: what is live right now, each part only when its source answered. */
export function pulseLine(runs: RunList | null, v: WorkbenchPulseView, asks: RunList | null = runs): string {
  const parts: string[] = []
  if (runs && runs.available) {
    const b = deriveRunBoard(runs.runs)
    const a = askMetric(asks)
    const newest = runs.truncated ? ` of the newest ${runs.limit}` : ''
    parts.push(`${b.counts.running} running${newest}`, a.known ? `${a.value}${asks && asks.available && asks.truncated ? '+' : ''} waiting on you` : 'asks not connected', `${b.counts.delivered} delivered${newest}`)
  } else parts.push('runs not connected')
  parts.push(v.state === 'on' ? 'workbench live' : v.state === 'signed_out' ? 'workbench: sign in' : 'workbench off')
  return parts.join(' · ')
}
