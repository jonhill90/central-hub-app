// SPEC-0129: the Packs (Mods) catalog. A pack is a third-party integration that ships placeable widgets (blocks)
// and a live probe; it is never an agent skill. Pure helpers only: grouping by domain category, search, merging the
// publisher's live probe rows (GET /api/v1/packs/probe-status) onto each pack, and dropping one of a pack's blocks
// into a Studio page of the workspace doc.
import { makePackWidgetBlock, type HubWorkspaceDoc } from './hub-workspace-doc'
import type { PackWidgetGroup, PackWidgetSpec } from './studio-presets'

export const PACK_CATEGORIES = [
  'Agent Harnesses',
  'Compute & Infra',
  'Identity & Secrets',
  'Memory & Knowledge',
  'Browser & Desktop',
  'Apps & Ops',
] as const

export type PackCategory = (typeof PACK_CATEGORIES)[number]
export type PackCategoryFilter = PackCategory | 'All'
export const UNCATEGORIZED = 'Uncategorized'

/** One publisher row from GET /api/v1/packs/probe-status. */
export interface PackProbeRow {
  pack_id: string
  status: string
  latency_ms?: number
  age_seconds?: number
  expires_at?: string
}

/** What a catalog card says about a pack's live state. `unmeasured` = no fresh publisher row (never claimed live). */
export type PackLiveState = 'live' | 'auth_needed' | 'degraded' | 'offline' | 'unmeasured'

export const LIVE_STATE_LABEL: Record<PackLiveState, string> = {
  live: 'live',
  auth_needed: 'auth needed',
  degraded: 'degraded',
  offline: 'offline',
  unmeasured: 'no fresh probe',
}

export interface CatalogPack extends PackWidgetGroup {
  category: PackCategory | typeof UNCATEGORIZED
  live: PackLiveState
  probeRow: PackProbeRow | null
}

export function categoryOf(pack: Pick<PackWidgetGroup, 'category'>): PackCategory | typeof UNCATEGORIZED {
  return (PACK_CATEGORIES as readonly string[]).includes(pack.category ?? '') ? (pack.category as PackCategory) : UNCATEGORIZED
}

/** Map a publisher status to a card state; an expired row is offline, a missing one unmeasured. */
export function liveStateOf(row: PackProbeRow | null | undefined, now: number = Date.now()): PackLiveState {
  if (!row) return 'unmeasured'
  if (row.expires_at) {
    const t = Date.parse(row.expires_at)
    if (Number.isFinite(t) && t < now) return 'offline'
  }
  const s = String(row.status || '').toLowerCase()
  if (s === 'ok' || s === 'live' || s === 'healthy') return 'live'
  if (s === 'auth_needed' || s === 'unauthorized') return 'auth_needed'
  if (s === 'degraded' || s === 'error' || s === 'unhealthy') return 'degraded'
  if (s === 'offline' || s === 'down' || s === 'unreachable') return 'offline'
  return 'degraded'
}

export function mergeProbeStatus(
  packs: readonly PackWidgetGroup[],
  probes: readonly PackProbeRow[],
  now: number = Date.now(),
): CatalogPack[] {
  const byId = new Map(probes.filter((p) => p && typeof p.pack_id === 'string').map((p) => [p.pack_id, p]))
  return packs
    .filter((p) => (p.kind ?? 'integration') === 'integration')
    .map((p) => {
      const row = byId.get(p.pack_id) ?? null
      return { ...p, category: categoryOf(p), live: liveStateOf(row, now), probeRow: row }
    })
}

export function filterPackCatalog(packs: readonly CatalogPack[], category: PackCategoryFilter, query: string): CatalogPack[] {
  const q = query.trim().toLowerCase()
  return packs
    .filter((p) => category === 'All' || p.category === category)
    .filter((p) => {
      if (!q) return true
      const hay = [p.pack_id, p.name, p.category, p.description ?? '', ...p.widgets.flatMap((w) => [w.id, w.title, w.primitive])]
      return hay.some((s) => s.toLowerCase().includes(q))
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function countByCategory(packs: readonly CatalogPack[]): Record<PackCategoryFilter, number> {
  const counts = Object.fromEntries([['All', packs.length], ...PACK_CATEGORIES.map((c) => [c, 0])]) as Record<PackCategoryFilter, number>
  for (const p of packs) if (p.category !== UNCATEGORIZED) counts[p.category] += 1
  return counts
}

/** Append one of a pack's widget blocks to a page (the Home room by default). Unknown page: the doc is unchanged. */
export function addPackBlockToPage(
  doc: HubWorkspaceDoc,
  pageId: string,
  pack: Pick<CatalogPack, 'pack_id' | 'name' | 'live' | 'measured'>,
  widget: Pick<PackWidgetSpec, 'id' | 'title' | 'primitive'> & { description?: unknown },
): HubWorkspaceDoc {
  if (!doc.pages.some((p) => p.id === pageId)) return doc
  const block = makePackWidgetBlock(
    { pack_id: pack.pack_id, name: pack.name, status: pack.live === 'live' ? 'live' : 'manifest_ready', measured: pack.live === 'live' },
    {
      id: widget.id,
      title: widget.title,
      primitive: widget.primitive,
      description: typeof widget.description === 'string' ? widget.description : `${pack.name} block`,
    },
  )
  return { ...doc, pages: doc.pages.map((p) => (p.id === pageId ? { ...p, blocks: [...p.blocks, block] } : p)) }
}
