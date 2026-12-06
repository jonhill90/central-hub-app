// /runs' X-research views (spec 0051): the terminal agent tree with its blind judge panel, escalation bar and verified
// stamp; the night-shift grid; and the verdict sorter's fan. Pure: no data is read here and no clock is read unless a
// caller passes one, so the server, the browser and a test draw the same picture. Every state comes from a run's own
// status, final node and receipt; a judge's mark is the run's outcome at its panel, never a verdict made up per judge.
import type { RunStatus, RunSummary } from './hub'
import type { GraphTopology } from './loop-control'
import { runOfGraph } from './graph-layout'

export type Mark = 'pass' | 'fail' | 'pending'
export interface TreeWorker { id: string; label: string; detail: string; state: 'done' | 'active' | 'waiting' | 'failed'; progress: number }
export interface TreeJudge { id: string; label: string; panel: string; mark: Mark }
export interface Escalation { needs: number; blocked: number; unknown: number; running: number; delivered: number; total: number; attention: number }
export interface AgentTree {
  /** Where the tree comes from: the selected graph's topology, or the runs grouped by graph. */
  source: 'topology' | 'runs'
  coordinator: { label: string; detail: string }
  workers: TreeWorker[]; judges: TreeJudge[]
  /** The run the marks are read from (the newest of the graph), or null. */
  run: Pick<RunSummary, 'run_id' | 'status' | 'final_node' | 'receipt_sha256'> | null
  passed: number; allPass: boolean; escalation: Escalation
}

const FAILED: readonly RunStatus[] = ['FAILED', 'ABORTED']

export function escalation(runs: readonly Pick<RunSummary, 'status'>[]): Escalation {
  const n = (s: readonly RunStatus[]) => runs.filter((r) => s.includes(r.status)).length
  const e = { needs: n(['PAUSED_ASK']), blocked: n(FAILED), unknown: n(['UNKNOWN']), running: n(['RUNNING']), delivered: n(['DELIVERED']), total: runs.length }
  return { ...e, attention: e.needs + e.blocked + e.unknown }
}

/** A judge's mark from one run: a delivered run with a receipt passed its gate; a failed or aborted one did not; anything
 *  else (running, paused, unknown, delivered with no receipt) is still pending. */
export function runMark(r: Pick<RunSummary, 'status' | 'receipt_sha256'> | null): Mark {
  if (!r) return 'pending'
  if (r.status === 'DELIVERED' && r.receipt_sha256) return 'pass'
  if (FAILED.includes(r.status)) return 'fail'
  return 'pending'
}

/** The loop's agents as a tree: coordinator, workers, then the blind judge panel. With the topology of a graph that has
 *  runs, its workers and scripts are the workers and its panels' judges the judges, marked from the graph's newest run;
 *  without one, each graph with runs is a worker and its newest run's receipt check is its judge. */
export function agentTree(runs: readonly RunSummary[], topology: GraphTopology | null): AgentTree {
  const esc = escalation(runs)
  const mine = topology ? runs.filter((r) => runOfGraph(r.graph_id, topology)) : []
  if (topology && mine.length) {
    const latest = mine[0]
    const order = topology.nodes.map((n) => n.id)
    const at = latest.final_node ? order.indexOf(latest.final_node) : -1
    const delivered = latest.status === 'DELIVERED'
    const failed = FAILED.includes(latest.status)
    const workers = topology.nodes.filter((n) => n.kind === 'worker' || n.kind === 'script').map((n): TreeWorker => {
      const i = order.indexOf(n.id)
      const state = delivered || (at >= 0 && i < at) ? 'done' : n.id === latest.final_node ? (failed ? 'failed' : 'active') : 'waiting'
      return { id: n.id, label: n.id, detail: n.kind === 'worker' ? (n.agent ?? n.model ?? 'worker') : (n.check ?? 'script'), state, progress: state === 'done' ? 1 : state === 'active' ? 0.5 : state === 'failed' ? 1 : 0 }
    })
    const mark = runMark(latest)
    const judges = topology.panels.flatMap((p) => p.judges.map((j): TreeJudge => ({ id: `${p.id}/${j}`, label: j, panel: p.id, mark })))
    const passed = judges.filter((j) => j.mark === 'pass').length
    return {
      source: 'topology', coordinator: { label: topology.id, detail: `entry ${topology.entry} · ${mine.length} ${mine.length === 1 ? 'run' : 'runs'}` },
      workers, judges, run: latest, passed, allPass: judges.length > 0 && passed === judges.length, escalation: esc,
    }
  }
  const groups = new Map<string, RunSummary[]>()
  for (const r of runs) groups.set(r.graph_id, [...(groups.get(r.graph_id) ?? []), r])
  const sorted = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  const workers = sorted.map(([g, list]): TreeWorker => {
    const done = list.filter((r) => r.status === 'DELIVERED').length
    const latest = list[0]
    const state = FAILED.includes(latest.status) ? 'failed' : latest.status === 'RUNNING' || latest.status === 'PAUSED_ASK' ? 'active' : done === list.length ? 'done' : 'waiting'
    return { id: g, label: g, detail: `${done}/${list.length} delivered`, state, progress: list.length ? done / list.length : 0 }
  })
  const judges = sorted.map(([g, list]): TreeJudge => ({ id: `receipt/${g}`, label: `receipt · ${g}`, panel: 'receipt', mark: runMark(list[0]) }))
  const passed = judges.filter((j) => j.mark === 'pass').length
  return {
    source: 'runs', coordinator: { label: 'loop-engine', detail: `${runs.length} ${runs.length === 1 ? 'run' : 'runs'} · ${sorted.length} ${sorted.length === 1 ? 'graph' : 'graphs'}` },
    workers, judges, run: null, passed, allPass: judges.length > 0 && passed === judges.length, escalation: esc,
  }
}

// --- the night-shift grid ---------------------------------------------------------------------------------------------

export const TILE_MAX = 24
export type TileState = 'done' | 'running' | 'asking' | 'failed' | 'unknown'
export interface NightTile { run_id: string; graph_id: string; state: TileState; fill: number; tick: boolean; status: RunStatus }
export interface NightShift { tiles: NightTile[]; delivered: number; total: number; shown: number; clock: string | null }

const TILE: Record<RunStatus, [TileState, number]> = {
  DELIVERED: ['done', 1], RUNNING: ['running', 0.5], PAUSED_ASK: ['asking', 0.75], FAILED: ['failed', 1], ABORTED: ['failed', 1], UNKNOWN: ['unknown', 0.25],
}
const pad = (n: number) => String(n).padStart(2, '0')
/** HH:MM:SS UTC of a time, or null for none. */
export const clockOf = (now: number | null): string | null => {
  if (now === null || !Number.isFinite(now)) return null
  const d = new Date(now)
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`
}

/** One tile a run (the newest TILE_MAX), filled by how far it got and ticked when delivered, with the n of m counter. */
export function nightShift(runs: readonly RunSummary[], now: number | null = null): NightShift {
  const tiles = runs.slice(0, TILE_MAX).map((r): NightTile => {
    const [state, fill] = TILE[r.status] ?? TILE.UNKNOWN
    return { run_id: r.run_id, graph_id: r.graph_id, state, fill, tick: r.status === 'DELIVERED', status: r.status }
  })
  return { tiles, delivered: runs.filter((r) => r.status === 'DELIVERED').length, total: runs.length, shown: tiles.length, clock: clockOf(now) }
}

// --- the verdict sorter's fan -------------------------------------------------------------------------------------------

export const FAN_BUCKETS = [
  { id: 'clean', label: 'Clean / Delivered', statuses: ['DELIVERED'] },
  { id: 'approval', label: 'Needs Approval', statuses: ['PAUSED_ASK'] },
  { id: 'retrying', label: 'Retrying', statuses: ['RUNNING'] },
  { id: 'failed', label: 'Failed / Contradicted', statuses: ['FAILED', 'ABORTED', 'UNKNOWN'] },
] as const satisfies readonly { id: string; label: string; statuses: readonly RunStatus[] }[]
export type FanBucket = (typeof FAN_BUCKETS)[number]['id']
export interface VerdictFan { total: number; buckets: { id: FanBucket; label: string; count: number; share: number }[] }

/** The four buckets' counts and whole-percent shares (largest remainder, so a non-empty fan adds up to 100). */
export function verdictFan(runs: readonly Pick<RunSummary, 'status'>[]): VerdictFan {
  const counts = FAN_BUCKETS.map((b) => runs.filter((r) => (b.statuses as readonly string[]).includes(r.status)).length)
  const total = runs.length
  const share = counts.map(() => 0)
  if (total) {
    const exact = counts.map((c) => (c * 100) / total)
    exact.forEach((v, i) => { share[i] = Math.floor(v) })
    let left = 100 - share.reduce((a, b) => a + b, 0)
    for (const i of exact.map((_, i) => i).sort((a, b) => (exact[b] - share[b]) - (exact[a] - share[a]) || a - b)) { if (left-- <= 0) break; share[i]++ }
  }
  return { total, buckets: FAN_BUCKETS.map((b, i) => ({ id: b.id, label: b.label, count: counts[i], share: share[i] })) }
}
