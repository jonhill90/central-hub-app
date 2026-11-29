// The work graph view (spec 0012). The notebook's agents build the graph and write one JSON file into the notebook;
// the app reads that file, named by HUB_WORK_FILE (a path inside the notebook checkout the pod already has, HUB_NOTEBOOK_DIR),
// and says how old it is. Nothing here calls a network, builds the graph or changes a task.
import { readFileSync } from 'node:fs'
import path from 'node:path'
type SnapshotState<T> = { connected: false; reason: string } | ({ connected: true } & T)

export interface WorkThread { id: string; title: string; state: string; resolved: boolean }
export interface WorkItem { id: string; kind: string; title: string; state: string; layer: string; workstream: string; owners: WorkThread[]; nextStep: string; gates: string[] }
export interface WorkFinding { kind: string; node: string; what: string; fix: string }
export interface WorkTask { id: string; title: string; project: string; state: string; owner: string; updated: string; landed: string }
export interface WorkGraph { generatedAt: string; snapshotReadAt: string; ageSeconds: number; stale: boolean; findings: WorkFinding[]; items: WorkItem[]; gates: { id: string; card: string }[]; tasks: WorkTask[] }

/** The graph says its own snapshot is stale after 35 minutes (the notebook's rule); the page does the same. */
export const WORK_STALE_AFTER_SECONDS = 35 * 60
const text = (v: unknown, max = 200): string => (typeof v === 'string' ? v.slice(0, max) : '')
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [])

/** Keep only the fields the page shows, with their types checked. Age counts from the snapshot the graph was built on. */
export function parseWork(raw: string, now: number = Date.now()): SnapshotState<{ graph: WorkGraph }> {
  let j: unknown
  try { j = JSON.parse(raw) } catch { return { connected: false, reason: 'the work graph file is not valid JSON' } }
  const o = j as Record<string, unknown>
  const t = Date.parse(text(o?.snapshotReadAt) || text(o?.generatedAt))
  if (!Array.isArray(o?.items) || Number.isNaN(t)) return { connected: false, reason: 'the work graph file has no items or snapshot time' }
  const items: WorkItem[] = list(o.items).map((r) => ({
    id: text(r.id, 40), kind: text(r.kind, 20), title: text(r.title, 160), state: text(r.state, 20), layer: text(r.layer, 4), workstream: text(r.workstream, 8),
    owners: list(r.owners).map((w) => ({ id: text(w.id, 80), title: text(w.title, 80), state: text(w.state, 20), resolved: w.resolved === true })),
    nextStep: text(r.nextStep, 160), gates: Array.isArray(r.gates) ? r.gates.map((g) => text(g, 80)) : [],
  }))
  const findings: WorkFinding[] = list(o.findings).map((r) => ({ kind: text(r.kind, 30), node: text(r.node, 80), what: text(r.what, 240), fix: text(r.fix, 200) }))
  const tasks: WorkTask[] = list(o.tasks).map((r) => ({ id: text(r.id, 20), title: text(r.title, 140), project: text(r.project, 40), state: text(r.state, 12), owner: text(r.owner, 40), updated: text(r.updated, 10), landed: text(r.landed, 120) }))
  const gates = list(o.gates).map((r) => ({ id: text(r.id, 80), card: text(r.card, 300) }))
  const ageSeconds = Math.max(0, Math.round((now - t) / 1000))
  return { connected: true, graph: { generatedAt: text(o.generatedAt, 30), snapshotReadAt: new Date(t).toISOString(), ageSeconds, stale: ageSeconds > WORK_STALE_AFTER_SECONDS, findings, items, gates, tasks } }
}

export function getWork(now: number = Date.now()): SnapshotState<{ graph: WorkGraph }> {
  if (!(process.env.HUB_AUTH === 'oidc' || process.env.HUB_ALLOW_OPEN_DATA === 'yes')) return { connected: false, reason: 'the work view is closed: sign-in is off' }
  const dir = process.env.HUB_NOTEBOOK_DIR
  if (!dir) return { connected: false, reason: 'no notebook is connected, so there is no work graph' }
  const rel = process.env.HUB_WORK_FILE
  if (!rel) return { connected: false, reason: 'no work graph file is configured (HUB_WORK_FILE)' }
  const file = path.resolve(dir, rel)
  if (!file.startsWith(path.resolve(dir) + path.sep) || !file.endsWith('.json')) return { connected: false, reason: 'the work graph file must be a .json file inside the notebook folder' }
  let raw = ''
  try { raw = readFileSync(file, 'utf8') } catch { return { connected: false, reason: 'the notebook has no work graph file yet' } }
  return parseWork(raw, now)
}
