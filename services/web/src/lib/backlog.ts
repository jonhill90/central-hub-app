// Spec 0067: the program backlog on /work, its pure half. The notebook keeps the program's machine-readable backlog as one
// JSON file (BACKLOG_PATH); notebook.ts reads it (bounded, inside the root) and this module keeps only what the panel
// shows, each field checked: an item's id, title, wave, status, repo, owner gate, gate type, dependencies, pull request,
// done-when and note. Its sources, ask and finding references and proof paths are dropped, never shown. Any missing
// optional field degrades to empty; an item without an id or title is skipped. The filters and the summary run in the
// browser on what was parsed here.

/** Where the backlog lives, relative to the notebook root. */
export const BACKLOG_PATH = '04-resources/04a-assets/04ad-data/central-hub-backlog.json'
/** The most bytes read of it; a larger file is refused, not cut (cut JSON does not parse). */
export const BACKLOG_MAX_BYTES = 512 * 1024
/** The most items kept, and the most rows the panel draws before "Show more". */
export const BACKLOG_MAX_ITEMS = 2000
export const BACKLOG_PAGE = 50

/** The panel's three buckets: closed (done, merged, verified), waiting on the owner, and everything else open. */
export type BacklogBucket = 'done' | 'owner' | 'open'
export const BACKLOG_BUCKETS: readonly { id: BacklogBucket; label: string }[] = [
  { id: 'open', label: 'Open' }, { id: 'owner', label: 'Waiting on owner' }, { id: 'done', label: 'Done' },
]
const DONE = new Set(['done', 'merged', 'verified', 'closed', 'complete', 'completed'])
const OWNER = new Set(['blocked_owner', 'waiting_owner', 'owner_gate', 'needs_owner'])

export interface BacklogItem {
  id: string; title: string; wave: string; status: string; bucket: BacklogBucket; repo: string; owner: string
  ownerGated: boolean; gate: string; group: string; dependsOn: string[]; pr: string; doneWhen: string; note: string
}
export interface BacklogWave { id: string; title: string; total: number; done: number }
export interface Backlog { updatedAt: string; objective: string; items: BacklogItem[]; waves: BacklogWave[]; truncated: boolean }
export type BacklogRead = { connected: false; reason: string } | ({ connected: true } & Backlog)

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : typeof v === 'number' && Number.isFinite(v) ? String(v) : '')
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)) : [])

/** The bucket of a status, with the item's owner gate: a gated item that is not closed waits on the owner. */
export function bucketOf(status: string, ownerGated = false): BacklogBucket {
  const s = status.toLowerCase()
  if (DONE.has(s)) return 'done'
  if (OWNER.has(s) || ownerGated) return 'owner'
  return 'open'
}

/** Waves in their natural order: numbers by value, a letter suffix after its number (0A, 0B, 1, 2, ... 10). */
export const waveOrder = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

/** The backlog file's text as the panel's model, or why it cannot be. */
export function parseBacklog(raw: string): BacklogRead {
  let j: unknown
  try { j = JSON.parse(raw) } catch { return { connected: false, reason: 'the program backlog file is not valid JSON' } }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { connected: false, reason: 'the program backlog file is not an object' }
  const o = j as Record<string, unknown>
  if (!Array.isArray(o.items)) return { connected: false, reason: 'the program backlog file has no items list' }
  const meta = o.meta && typeof o.meta === 'object' ? (o.meta as Record<string, unknown>) : {}
  const all = list(o.items)
  const items: BacklogItem[] = []
  const seen = new Set<string>()
  for (const r of all.slice(0, BACKLOG_MAX_ITEMS)) {
    const id = text(r.id, 80), title = text(r.title, 240)
    if (!id || !title || seen.has(id)) continue
    seen.add(id)
    const status = text(r.status, 40) || 'unknown'
    const ownerGated = r.owner_gated === true
    items.push({
      id, title, wave: text(r.wave, 12), status, bucket: bucketOf(status, ownerGated), repo: text(r.repo, 80), owner: text(r.owner, 80),
      ownerGated, gate: text(r.gate_type, 40), group: text(r.group, 80),
      dependsOn: Array.isArray(r.depends_on) ? r.depends_on.map((d) => text(d, 80)).filter(Boolean).slice(0, 40) : [],
      pr: text(r.pr, 120), doneWhen: text(r.done_when, 400), note: text(r.status_note, 400),
    })
  }
  const titles = new Map(list(o.waves).map((w) => [text(w.id, 12), text(w.title, 120)]))
  const waveIds = [...new Set([...titles.keys(), ...items.map((i) => i.wave)])].filter(Boolean).sort(waveOrder)
  const waves = waveIds.map((id) => {
    const of = items.filter((i) => i.wave === id)
    return { id, title: titles.get(id) ?? '', total: of.length, done: of.filter((i) => i.bucket === 'done').length }
  }).filter((w) => w.total > 0)
  return {
    connected: true, items, waves, truncated: all.length > BACKLOG_MAX_ITEMS,
    updatedAt: text(o.updated_at, 40) || text(meta.updated_at, 40) || text(meta.generated_at, 40),
    objective: text(o.objective, 400) || text(meta.objective, 400),
  }
}

export interface BacklogSummary { total: number; done: number; open: number; owner: number; percent: number }
export function backlogSummary(items: readonly Pick<BacklogItem, 'bucket'>[]): BacklogSummary {
  const done = items.filter((i) => i.bucket === 'done').length
  const owner = items.filter((i) => i.bucket === 'owner').length
  return { total: items.length, done, owner, open: items.length - done - owner, percent: items.length ? Math.floor((done * 100) / items.length) : 0 }
}

export interface BacklogFilter { bucket: BacklogBucket | 'all'; wave: string; repo: string; q: string }
export const NO_FILTER: BacklogFilter = { bucket: 'all', wave: '', repo: '', q: '' }

/** The items a filter keeps: its bucket, wave and repo exactly, and every word of the search in the id, title, status,
 *  gate or note. */
export function filterBacklog(items: readonly BacklogItem[], f: BacklogFilter): BacklogItem[] {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)
  return items.filter((i) => (f.bucket === 'all' || i.bucket === f.bucket) && (!f.wave || i.wave === f.wave) && (!f.repo || i.repo === f.repo)
    && words.every((w) => `${i.id} ${i.title} ${i.status} ${i.gate} ${i.group} ${i.note}`.toLowerCase().includes(w)))
}
