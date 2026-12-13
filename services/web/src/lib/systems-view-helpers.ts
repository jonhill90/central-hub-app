// Pure view helpers for /systems' Infrastructure Command Center upgrade:
// two-pillar grouping (Home Lab vs VPS & Edge), deterministic fleet column sorting,
// status facet counting, and Health Tile / VPS service click-to-filter mapping.
import {
  FLEET_ALL,
  filterFleet,
  type FleetFilter,
  type FleetRow,
  type FleetStatus,
  type FleetType,
  type HealthState,
  type HealthTile,
} from './systems-command'

export type InfraPillar = 'all' | 'home_lab' | 'vps_edge'
export type ConcreteInfraPillar = Exclude<InfraPillar, 'all'>

export interface InfraPillarMeta {
  id: InfraPillar
  label: string
  description: string
}

export const INFRA_PILLARS: readonly InfraPillarMeta[] = [
  { id: 'all', label: 'All', description: 'Every home lab host, cluster workload, VPS container, and edge tier.' },
  { id: 'home_lab', label: 'Home Lab', description: 'c1 Kubernetes cluster, Proxmox hypervisor nodes, VMs, LXCs, and storage.' },
  { id: 'vps_edge', label: 'VPS & Edge', description: 'App VPS Docker Compose services behind Caddy TLS and split-horizon edge DNS.' },
] as const

export const PILLAR_LABEL: Record<ConcreteInfraPillar, string> = {
  home_lab: 'Home Lab',
  vps_edge: 'VPS & Edge',
}

export type FleetSortKey = 'name' | 'type' | 'pillar' | 'host' | 'status' | 'cpu' | 'mem' | 'disk' | 'source'
export type SortDirection = 'asc' | 'desc'
export interface FleetSort {
  key: FleetSortKey
  dir: SortDirection
}

export const DEFAULT_FLEET_SORT: FleetSort = { key: 'name', dir: 'asc' }

export interface FleetViewFilter extends FleetFilter {
  pillar: InfraPillar
  focusTile: HealthTile['id'] | null
}

export const EMPTY_FLEET_VIEW_FILTER: FleetViewFilter = {
  ...FLEET_ALL,
  pillar: 'all',
  focusTile: null,
}

export interface FleetSelectionAction {
  filter: FleetViewFilter
  openRowId: string | null
  label: string
}

const VPS_EDGE_HOST_RE = /^(?:vps|edge)(?:$|[-_:\s])/i
const VPS_EDGE_ID_RE = /^(?:vps|edge):/i
const VPS_EDGE_SOURCE_RE = /\b(?:vps|edge|cloudflare)\b/i
const EDGE_MATCH_RE = /\b(?:caddy|dns|tls|edge|cloudflare)\b/i

const NUMERIC_SORT_KEYS: ReadonlySet<FleetSortKey> = new Set(['cpu', 'mem', 'disk'])

const STATUS_SORT_RANK: Record<FleetStatus, number> = {
  down: 0,
  configured: 1,
  up: 2,
  unknown: 3,
}

const NATURAL_CMP = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

/** Maps a platform health tile id (including 'proxmox' alias for 'hypervisor') to its infrastructure pillar. */
export function pillarOfTile(tileId: string): ConcreteInfraPillar {
  const key = tileId.trim().toLowerCase()
  if (key === 'vps' || key === 'edge' || VPS_EDGE_HOST_RE.test(key)) return 'vps_edge'
  return 'home_lab'
}

/** Maps a fleet row to Home Lab (c1 + Proxmox + lab host roles) or VPS & Edge (vps + edge + VPS services). */
export function pillarOfRow(row: Pick<FleetRow, 'id' | 'host' | 'type' | 'source'>): ConcreteInfraPillar {
  if (
    VPS_EDGE_ID_RE.test(row.id) ||
    VPS_EDGE_HOST_RE.test(row.host) ||
    row.type === 'Container' ||
    VPS_EDGE_SOURCE_RE.test(row.source)
  ) {
    return 'vps_edge'
  }
  return 'home_lab'
}

/** Filters platform health tiles by infrastructure pillar. */
export function filterTilesByPillar(tiles: readonly HealthTile[], pillar: InfraPillar): HealthTile[] {
  if (pillar === 'all') return [...tiles]
  return tiles.filter((t) => pillarOfTile(t.id) === pillar)
}

/** Filters fleet rows by infrastructure pillar. */
export function filterRowsByPillar(rows: readonly FleetRow[], pillar: InfraPillar): FleetRow[] {
  if (pillar === 'all') return [...rows]
  return rows.filter((r) => pillarOfRow(r) === pillar)
}

/** Counts fleet rows per infrastructure pillar. */
export function countPillars(rows: readonly FleetRow[]): Record<InfraPillar, number> {
  let home_lab = 0
  let vps_edge = 0
  for (const r of rows) {
    if (pillarOfRow(r) === 'vps_edge') vps_edge++
    else home_lab++
  }
  return { all: rows.length, home_lab, vps_edge }
}

/** Summarizes health tile states for the top command center rollup badge. */
export function rollupTileStates(tiles: readonly Pick<HealthTile, 'state'>[]): Record<HealthState, number> & { total: number } {
  const out: Record<HealthState, number> & { total: number } = {
    live: 0,
    configured: 0,
    degraded: 0,
    off: 0,
    design: 0,
    total: tiles.length,
  }
  for (const t of tiles) out[t.state]++
  return out
}

/** Counts fleet rows by status for quick-filter pills. */
export function countFleetStatuses(rows: readonly Pick<FleetRow, 'status'>[]): Record<'all' | FleetStatus, number> {
  const out: Record<'all' | FleetStatus, number> = {
    all: rows.length,
    up: 0,
    down: 0,
    configured: 0,
    unknown: 0,
  }
  for (const r of rows) out[r.status]++
  return out
}

/** Checks whether a fleet row belongs to a focused health tile. */
export function rowMatchesTile(row: Pick<FleetRow, 'id' | 'name' | 'host' | 'type' | 'source' | 'metrics' | 'detail'>, tileId: HealthTile['id'] | 'proxmox'): boolean {
  const norm = tileId === 'proxmox' ? 'hypervisor' : tileId
  if (norm === 'c1') return row.host.toLowerCase() === 'c1' || row.id.startsWith('c1:')
  if (norm === 'hypervisor') return row.id.startsWith('px:') || row.source === 'Proxmox feed'
  if (norm === 'vps') return row.host.toLowerCase() === 'vps' || row.id.startsWith('vps:') || row.type === 'Container'
  return (
    pillarOfRow(row) === 'vps_edge' &&
    (row.host.toLowerCase() === 'edge' ||
      row.id.startsWith('edge:') ||
      row.id === 'vps:caddy' ||
      EDGE_MATCH_RE.test(`${row.name} ${row.metrics} ${row.detail}`))
  )
}

/** Checks whether a single fleet row matches the full view filter (pillar, tile focus, host, status, type, search). */
export function matchesFleetQuickFilter(row: FleetRow, filter: FleetViewFilter): boolean {
  if (filter.pillar !== 'all' && pillarOfRow(row) !== filter.pillar) return false
  if (filter.focusTile && !rowMatchesTile(row, filter.focusTile)) return false
  return filterFleet([row], filter).length === 1
}

/** Filters fleet rows by two-pillar grouping, focused health tile, host, status, type, and search terms. */
export function filterFleetView(rows: readonly FleetRow[], filter: FleetViewFilter): FleetRow[] {
  const byBase = filterFleet(rows, filter)
  if (filter.pillar === 'all' && !filter.focusTile) return byBase
  return byBase.filter(
    (r) =>
      (filter.pillar === 'all' || pillarOfRow(r) === filter.pillar) &&
      (!filter.focusTile || rowMatchesTile(r, filter.focusTile)),
  )
}

/** Returns true when any pillar, tile focus, host, status, type, or search query filter is active. */
export function isFilterActive(filter: FleetViewFilter): boolean {
  return (
    filter.pillar !== 'all' ||
    filter.focusTile !== null ||
    filter.host !== 'all' ||
    filter.status !== 'all' ||
    filter.type !== 'all' ||
    filter.q.trim().length > 0
  )
}

/** Maps a click on a Health Tile ('c1', 'hypervisor'/'proxmox', 'vps', 'edge') to a Fleet filter selection. */
export function tileFilterSelection(tileId: HealthTile['id'] | 'proxmox', rows: readonly FleetRow[]): FleetSelectionAction {
  const norm: HealthTile['id'] = tileId === 'proxmox' ? 'hypervisor' : tileId
  const pillar = pillarOfTile(norm)
  if (norm === 'c1') {
    const hasC1Host = rows.some((r) => r.host === 'c1')
    return {
      filter: { ...EMPTY_FLEET_VIEW_FILTER, pillar, host: hasC1Host ? 'c1' : 'all', focusTile: 'c1' },
      openRowId: null,
      label: 'c1 Kubernetes cluster',
    }
  }
  if (norm === 'hypervisor') {
    return {
      filter: { ...EMPTY_FLEET_VIEW_FILTER, pillar, focusTile: 'hypervisor' },
      openRowId: null,
      label: 'Hypervisor · Proxmox',
    }
  }
  if (norm === 'vps') {
    const hasVpsHost = rows.some((r) => r.host === 'vps')
    return {
      filter: { ...EMPTY_FLEET_VIEW_FILTER, pillar, host: hasVpsHost ? 'vps' : 'all', focusTile: 'vps' },
      openRowId: null,
      label: 'VPS app host',
    }
  }
  const edgeRow = rows.find((r) => rowMatchesTile(r, 'edge')) ?? null
  return {
    filter: { ...EMPTY_FLEET_VIEW_FILTER, pillar, focusTile: 'edge' },
    openRowId: edgeRow?.id ?? null,
    label: 'Edge DNS & TLS',
  }
}

/** Maps a click on a VPS service row (Caddy, Valkey, OmniRoute, OpenClaw, Hermes, Paperclip) to a Fleet filter + detail selection. */
export function serviceFilterSelection(serviceId: string, rows: readonly FleetRow[], serviceName?: string): FleetSelectionAction {
  const normId = serviceId.trim().toLowerCase()
  const normName = (serviceName ?? serviceId).trim()
  const matched =
    rows.find((r) => r.id.toLowerCase() === `vps:${normId}`) ??
    rows.find((r) => r.name.toLowerCase() === normName.toLowerCase() || r.name.toLowerCase() === normId) ??
    null
  const hasVpsHost = rows.some((r) => r.host === 'vps')
  return {
    filter: {
      ...EMPTY_FLEET_VIEW_FILTER,
      pillar: 'vps_edge',
      host: hasVpsHost ? 'vps' : 'all',
      focusTile: 'vps',
      q: matched ? matched.name : normName,
    },
    openRowId: matched?.id ?? null,
    label: matched?.name ?? (normName || 'VPS service'),
  }
}

/** Next sort state when a column header button is clicked: numeric metrics default to descending, text/status to ascending. */
export function toggleFleetSort(current: FleetSort, key: FleetSortKey): FleetSort {
  if (current.key === key) {
    return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
  }
  return { key, dir: NUMERIC_SORT_KEYS.has(key) ? 'desc' : 'asc' }
}

/** Computes the WAI-ARIA aria-sort attribute value for a column header. */
export function ariaSortFor(sort: FleetSort | null, key: FleetSortKey): 'ascending' | 'descending' | 'none' {
  if (!sort || sort.key !== key) return 'none'
  return sort.dir === 'asc' ? 'ascending' : 'descending'
}

/** Sorts fleet rows without mutating input. Null numeric metrics always sort last; ties break deterministically by name then id. */
export function sortFleetNodes(rows: readonly FleetRow[], sort: FleetSort): FleetRow[] {
  const mult = sort.dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    let cmp = 0
    if (sort.key === 'cpu' || sort.key === 'mem' || sort.key === 'disk') {
      const av = a[sort.key]
      const bv = b[sort.key]
      if (av == null && bv == null) cmp = 0
      else if (av == null) return 1
      else if (bv == null) return -1
      else cmp = (av - bv) * mult
    } else if (sort.key === 'status') {
      cmp = (STATUS_SORT_RANK[a.status] - STATUS_SORT_RANK[b.status]) * mult
    } else if (sort.key === 'pillar') {
      cmp = NATURAL_CMP(PILLAR_LABEL[pillarOfRow(a)], PILLAR_LABEL[pillarOfRow(b)]) * mult
    } else {
      cmp = NATURAL_CMP(a[sort.key], b[sort.key]) * mult
    }
    if (cmp !== 0) return cmp
    const byName = NATURAL_CMP(a.name, b.name)
    if (byName !== 0) return byName
    return NATURAL_CMP(a.id, b.id)
  })
}

// --- design spec fnv1a-7e19f85e 8A: the 4-KPI host ribbon ---------------------------------------------------------------

export type HostKpiId = 'hosts' | 'services' | 'gpu' | 'egress'
export type HostKpiState = 'live' | 'configured' | 'degraded' | 'off'
export interface HostKpi { id: HostKpiId; label: string; value: string; detail: string; state: HostKpiState }

/** A fleet row that names a GPU or a local LLM server; matched by name only, nothing is probed. */
export const LOCAL_LLM_ROW = /\b(gpu|llama[\w.-]*|ollama|vllm|lm[\s_-]?studio|local[\s_-]?llm)\b/i

/** The ribbon over /systems' fleet table, every number counted from the tiles and rows the page already read (the same
 *  props SystemsCommandView draws): hosts whose tile was read live, the fleet's services that are up, the GPU and
 *  local-LLM rows if any is named, and the VPS egress proxy as Paperclip's status says. What was not read says so. */
export function hostKpis(tiles: readonly HealthTile[], rows: readonly FleetRow[]): HostKpi[] {
  const hostTiles = tiles.filter((t) => t.id !== 'edge')
  const hostsLive = hostTiles.filter((t) => t.state === 'live').length
  const nodes = rows.filter((r) => r.type === 'Node')
  const nodesUp = nodes.filter((r) => r.status === 'up').length
  const hostsState: HostKpiState = hostTiles.some((t) => t.state === 'degraded') ? 'degraded'
    : hostTiles.length && hostsLive === hostTiles.length ? 'live' : hostsLive > 0 ? 'configured' : 'off'

  const svc = rows.filter((r) => r.type === 'Pod' || r.type === 'Container')
  const svcUp = svc.filter((r) => r.status === 'up').length
  const svcDown = svc.filter((r) => r.status === 'down').length
  const svcConf = svc.filter((r) => r.status === 'configured').length
  const svcState: HostKpiState = svcDown > 0 ? 'degraded' : svc.length && svcUp === svc.length ? 'live' : svcUp > 0 || svcConf > 0 ? 'configured' : 'off'

  const llm = rows.filter((r) => LOCAL_LLM_ROW.test(r.name))
  const llmUp = llm.filter((r) => r.status === 'up').length

  const vps = tiles.find((t) => t.id === 'vps') ?? null
  const egress = vps?.facts.find((f) => f.label === 'vps-egress proxy')?.value ?? 'not read'
  const egressState: HostKpiState = egress === 'configured' ? 'configured' : 'off'

  return [
    { id: 'hosts', label: 'Hosts Online', value: hostTiles.length ? `${hostsLive}/${hostTiles.length}` : '—', state: hostsState,
      detail: `${hostTiles.length ? 'host tiles read live' : 'no host tile read'} · ${nodes.length ? `${nodesUp}/${nodes.length} Proxmox nodes up` : 'no Proxmox feed'}` },
    { id: 'services', label: 'Active Services', value: svc.length ? `${svcUp}/${svc.length}` : '—', state: svcState,
      detail: svc.length ? `${svcConf} configured · ${svcDown} down` : 'no service read' },
    { id: 'gpu', label: 'GPU / Local LLM', value: llm.length ? `${llmUp}/${llm.length}` : 'Not read', state: llm.length ? (llmUp ? 'live' : 'degraded') : 'off',
      detail: llm.length ? llm.map((r) => r.name).join(', ') : 'no GPU or local-LLM host in this read' },
    { id: 'egress', label: 'Tailnet / Egress', value: egress === 'not read' ? 'Not read' : `Egress ${egress}`, state: egressState,
      detail: 'vps-egress proxy, as Paperclip reports it · tailnet not probed from this app' },
  ]
}
