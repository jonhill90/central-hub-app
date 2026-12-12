// Systems v2: two-pillar grouping (Home Lab vs VPS & Edge), fleet column sorting,
// status facet counts, interactive Health Tile / VPS service click-to-filter mapping,
// sticky section jump bar, and strict read-only / zero-hex / zero-leak invariants.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { ProxmoxSnapshot } from '@/lib/hub'
import { buildSystemsOverview, type SystemsInput } from '@/lib/systems-overview'
import { fleetRows, healthTiles, type CommandInput, type FleetRow } from '@/lib/systems-command'
import {
  DEFAULT_FLEET_SORT,
  EMPTY_FLEET_VIEW_FILTER,
  INFRA_PILLARS,
  ariaSortFor,
  countFleetStatuses,
  countPillars,
  filterFleetView,
  filterRowsByPillar,
  filterTilesByPillar,
  isFilterActive,
  matchesFleetQuickFilter,
  pillarOfRow,
  pillarOfTile,
  rollupTileStates,
  rowMatchesTile,
  serviceFilterSelection,
  sortFleetNodes,
  tileFilterSelection,
  toggleFleetSort,
} from '@/lib/systems-view-helpers'
import { SystemsCommandView } from '@/components/SystemsCommandView'
import type { WbConnector } from '@/lib/workbench-catalog'

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
const { default: Systems } = await import('@/app/systems/page')

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(path.join(__dirname, '..', f), 'utf8')
const LEAK = new RegExp(['/' + 'Users/', 'agent-' + 'notebook', 'ts' + '\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJon\\b'].join('|'))
const T = '2026-12-09T09:00:00.000000+00:00'

afterEach(() => {
  delete process.env.HUB_FEED_DIR
  delete process.env.HUB_ALLOW_OPEN_DATA
})

const conn = (over: Partial<WbConnector>): WbConnector => ({
  id: 'c', name: 'c', kind: 'git_forge', endpoint_url: 'https://192.0.2.7:8443/api', access_mode: 'read_only',
  secret_ref: null, key_hint: null, enabled: true, notes: '', status: 'connected', last_latency_ms: 12,
  last_checked_at: T, has_secret_ref: false, version: 1, updated_at: T, secret_status: 'not_required', ...over,
})

const CONNECTORS: WbConnector[] = [
  conn({ id: 'github', name: 'GitHub', kind: 'git_forge' }),
  conn({ id: 'caddy', name: 'Caddy', kind: 'mcp_server', status: 'connected' }),
  conn({ id: 'omniroute', name: 'OmniRoute', kind: 'obsidian', status: 'not_tested' }),
  conn({ id: 'paperclip', name: 'Paperclip', kind: 'paperclip', status: 'unreachable' }),
]

const SNAP: ProxmoxSnapshot = {
  generatedAt: T, ageSeconds: 90, stale: false, partial: false,
  resources: [
    { type: 'node', id: 'node/pve10', name: 'pve10', node: 'pve10', status: 'online', cpu: 0.45, maxcpu: 8, mem: 16 * 2 ** 30, maxmem: 32 * 2 ** 30, disk: 0.3, maxdisk: 1, uptime: 3600 },
    { type: 'node', id: 'node/pve2', name: 'pve2', node: 'pve2', status: 'online', cpu: 0.2, maxcpu: 8, mem: 8 * 2 ** 30, maxmem: 32 * 2 ** 30, disk: 0.6, maxdisk: 1, uptime: 3600 },
    { type: 'qemu', id: 'qemu/101', name: 'cluster-cp', node: 'pve2', status: 'running', cpu: 0.9, maxcpu: 4, mem: 7 * 2 ** 30, maxmem: 8 * 2 ** 30, disk: 1, maxdisk: 10, uptime: 60 },
    { type: 'lxc', id: 'lxc/200', name: 'dns-cache', node: 'pve10', status: 'stopped', cpu: null, maxcpu: 1, mem: null, maxmem: null, disk: null, maxdisk: null, uptime: null },
    { type: 'storage', id: 'storage/pve2/local', name: 'local-zfs', node: 'pve2', status: 'available', cpu: null, maxcpu: null, mem: null, maxmem: null, disk: 50 * 2 ** 30, maxdisk: 100 * 2 ** 30, uptime: null },
  ],
}

const OVERVIEW: SystemsInput = {
  inCluster: true, loopConfigured: true, workbench: { state: 'on', agents: [], connectors: CONNECTORS, notes: {} },
  runs: null, proxmox: { connected: true, snapshot: SNAP },
  facts: { available: false, reason: 'fact graph not connected' } as never,
  vault: { state: 'off', status: null, note: null },
  paperclip: { state: 'on', status: { enabled: true, proxy: { configured: true, hosts: 2 }, c1_egress: { reachable: true } as never, actions: [], connectors: [] }, note: null },
}

const makeInput = (over: Partial<CommandInput> = {}): CommandInput => ({
  cards: buildSystemsOverview(OVERVIEW),
  proxmox: OVERVIEW.proxmox,
  connectors: CONNECTORS,
  gap: null,
  paperclip: OVERVIEW.paperclip,
  inCluster: true,
  ...over,
})

describe('systems-view-helpers: two-pillar infra grouping', () => {
  it('defines All, Home Lab, and VPS & Edge pillars and classifies tiles accurately', () => {
    expect(INFRA_PILLARS.map((p) => p.id)).toEqual(['all', 'home_lab', 'vps_edge'])
    expect(pillarOfTile('c1')).toBe('home_lab')
    expect(pillarOfTile('hypervisor')).toBe('home_lab')
    expect(pillarOfTile('proxmox')).toBe('home_lab')
    expect(pillarOfTile('vps')).toBe('vps_edge')
    expect(pillarOfTile('edge')).toBe('vps_edge')
    expect(pillarOfTile('unknown-lab')).toBe('home_lab')

    const tiles = healthTiles(makeInput())
    expect(filterTilesByPillar(tiles, 'all').map((t) => t.id)).toEqual(['c1', 'vps', 'hypervisor', 'edge'])
    expect(filterTilesByPillar(tiles, 'home_lab').map((t) => t.id)).toEqual(['c1', 'hypervisor'])
    expect(filterTilesByPillar(tiles, 'vps_edge').map((t) => t.id)).toEqual(['vps', 'edge'])
  })

  it('classifies fleet rows into Home Lab vs VPS & Edge and counts each pillar', () => {
    const rows = fleetRows(makeInput())
    expect(pillarOfRow(rows.find((r) => r.name === 'cluster-cp')!)).toBe('home_lab')
    expect(pillarOfRow(rows.find((r) => r.name === 'central-hub-app')!)).toBe('home_lab')
    expect(pillarOfRow(rows.find((r) => r.name === 'OmniRoute')!)).toBe('vps_edge')
    expect(pillarOfRow(rows.find((r) => r.name === 'Caddy')!)).toBe('vps_edge')

    const customEdge: FleetRow = {
      id: 'edge:cf-dns', name: 'Edge DNS', type: 'Node', host: 'edge', status: 'up', statusLabel: 'active',
      cpu: null, mem: null, disk: null, metrics: 'DNS-01', source: 'Cloudflare', detail: 'Edge zone', href: '/connect',
    }
    expect(pillarOfRow(customEdge)).toBe('vps_edge')

    const counts = countPillars(rows)
    expect(counts.all).toBe(rows.length)
    expect(counts.home_lab).toBe(9) // 5 proxmox + 4 c1 pods
    expect(counts.vps_edge).toBe(6) // 6 VPS services
    expect(filterRowsByPillar(rows, 'home_lab')).toHaveLength(9)
    expect(filterRowsByPillar(rows, 'vps_edge')).toHaveLength(6)
    expect(countPillars([])).toEqual({ all: 0, home_lab: 0, vps_edge: 0 })
  })

  it('rolls up tile states accurately including empty inputs', () => {
    const tiles = healthTiles(makeInput())
    const r = rollupTileStates(tiles)
    expect(r.total).toBe(4)
    expect(r.live + r.configured + r.degraded + r.off + r.design).toBe(4)
    expect(r.design).toBe(1)
    expect(r.degraded).toBeGreaterThanOrEqual(1)
    expect(rollupTileStates([])).toEqual({ live: 0, configured: 0, degraded: 0, off: 0, design: 0, total: 0 })
  })
})

describe('systems-view-helpers: fleet sorting, tie-break & ARIA state', () => {
  const rows = fleetRows(makeInput())

  it('sorts by name naturally (pve2 before pve10) asc/desc without mutating input', () => {
    const before = rows.map((r) => r.id)
    const asc = sortFleetNodes(rows, { key: 'name', dir: 'asc' })
    expect(rows.map((r) => r.id)).toEqual(before)
    const pveOrder = asc.filter((r) => r.name.startsWith('pve')).map((r) => r.name)
    expect(pveOrder).toEqual(['pve2', 'pve10'])

    const desc = sortFleetNodes(rows, { key: 'name', dir: 'desc' })
    expect(desc.filter((r) => r.name.startsWith('pve')).map((r) => r.name)).toEqual(['pve10', 'pve2'])
  })

  it('sorts numeric metrics (cpu, mem, disk) with nulls always placed last in both asc and desc', () => {
    const cpuDesc = sortFleetNodes(rows, { key: 'cpu', dir: 'desc' })
    expect(cpuDesc.slice(0, 3).map((r) => [r.name, r.cpu])).toEqual([
      ['cluster-cp', 0.9],
      ['pve10', 0.45],
      ['pve2', 0.2],
    ])
    expect(cpuDesc.slice(3).every((r) => r.cpu === null)).toBe(true)

    const cpuAsc = sortFleetNodes(rows, { key: 'cpu', dir: 'asc' })
    expect(cpuAsc.slice(0, 3).map((r) => [r.name, r.cpu])).toEqual([
      ['pve2', 0.2],
      ['pve10', 0.45],
      ['cluster-cp', 0.9],
    ])
    expect(cpuAsc.slice(3).every((r) => r.cpu === null)).toBe(true)

    const diskDesc = sortFleetNodes(rows, { key: 'disk', dir: 'desc' })
    expect(diskDesc.slice(0, 4).map((r) => r.name)).toEqual(['pve2', 'local-zfs', 'pve10', 'cluster-cp'])
    expect(diskDesc.slice(4).every((r) => r.disk === null)).toBe(true)
  })

  it('sorts by status severity, pillar, host, type, and breaks ties deterministically by name then id', () => {
    const byStatusAsc = sortFleetNodes(rows, { key: 'status', dir: 'asc' })
    const statuses = byStatusAsc.map((r) => r.status)
    const firstConfigured = statuses.indexOf('configured')
    const firstUp = statuses.indexOf('up')
    const firstUnknown = statuses.indexOf('unknown')
    expect(statuses[0]).toBe('down')
    expect(firstConfigured).toBeGreaterThan(0)
    expect(firstUp).toBeGreaterThan(firstConfigured)
    expect(firstUnknown).toBeGreaterThan(firstUp)

    const byPillarDesc = sortFleetNodes(rows, { key: 'pillar', dir: 'desc' })
    expect(pillarOfRow(byPillarDesc[0])).toBe('vps_edge')
    expect(pillarOfRow(byPillarDesc[byPillarDesc.length - 1])).toBe('home_lab')

    const tied: FleetRow[] = [
      { id: 'z-2', name: 'same', type: 'Pod', host: 'c1', status: 'up', statusLabel: 'ok', cpu: 0.5, mem: null, disk: null, metrics: '', source: 'a', detail: '', href: '/' },
      { id: 'a-1', name: 'same', type: 'Pod', host: 'c1', status: 'up', statusLabel: 'ok', cpu: 0.5, mem: null, disk: null, metrics: '', source: 'a', detail: '', href: '/' },
      { id: 'm-1', name: 'alpha', type: 'Pod', host: 'c1', status: 'up', statusLabel: 'ok', cpu: 0.5, mem: null, disk: null, metrics: '', source: 'a', detail: '', href: '/' },
    ]
    expect(sortFleetNodes(tied, { key: 'cpu', dir: 'desc' }).map((r) => r.id)).toEqual(['m-1', 'a-1', 'z-2'])
  })

  it('toggles sort direction and computes aria-sort values properly', () => {
    expect(toggleFleetSort(DEFAULT_FLEET_SORT, 'name')).toEqual({ key: 'name', dir: 'desc' })
    expect(toggleFleetSort({ key: 'name', dir: 'desc' }, 'name')).toEqual({ key: 'name', dir: 'asc' })
    expect(toggleFleetSort(DEFAULT_FLEET_SORT, 'cpu')).toEqual({ key: 'cpu', dir: 'desc' })
    expect(toggleFleetSort(DEFAULT_FLEET_SORT, 'mem')).toEqual({ key: 'mem', dir: 'desc' })
    expect(toggleFleetSort(DEFAULT_FLEET_SORT, 'status')).toEqual({ key: 'status', dir: 'asc' })

    expect(ariaSortFor({ key: 'name', dir: 'asc' }, 'name')).toBe('ascending')
    expect(ariaSortFor({ key: 'cpu', dir: 'desc' }, 'cpu')).toBe('descending')
    expect(ariaSortFor({ key: 'name', dir: 'asc' }, 'host')).toBe('none')
    expect(ariaSortFor(null, 'name')).toBe('none')
  })
})

describe('systems-view-helpers: status counts, tile/service filter mapping & quick filters', () => {
  const rows = fleetRows(makeInput())

  it('counts fleet statuses accurately and handles empty input', () => {
    const counts = countFleetStatuses(rows)
    expect(counts.all).toBe(rows.length)
    expect(counts.up + counts.down + counts.configured + counts.unknown).toBe(rows.length)
    expect(counts.down).toBeGreaterThanOrEqual(2) // dns-cache + paperclip
    expect(countFleetStatuses([])).toEqual({ all: 0, up: 0, down: 0, configured: 0, unknown: 0 })
  })

  it('maps Health Tile clicks (c1, hypervisor/proxmox, vps, edge) to accurate fleet filters', () => {
    const c1Sel = tileFilterSelection('c1', rows)
    expect(c1Sel.filter).toMatchObject({ pillar: 'home_lab', host: 'c1', focusTile: 'c1' })
    expect(filterFleetView(rows, c1Sel.filter).every((r) => r.host === 'c1')).toBe(true)

    const pxSel = tileFilterSelection('proxmox', rows)
    expect(pxSel.filter).toMatchObject({ pillar: 'home_lab', focusTile: 'hypervisor' })
    const pxMatched = filterFleetView(rows, pxSel.filter)
    expect(pxMatched).toHaveLength(5) // spans both pve2 and pve10
    expect(pxMatched.every((r) => r.source === 'Proxmox feed')).toBe(true)

    const vpsSel = tileFilterSelection('vps', rows)
    expect(vpsSel.filter).toMatchObject({ pillar: 'vps_edge', host: 'vps', focusTile: 'vps' })
    expect(filterFleetView(rows, vpsSel.filter)).toHaveLength(6)

    const edgeSel = tileFilterSelection('edge', rows)
    expect(edgeSel.filter).toMatchObject({ pillar: 'vps_edge', focusTile: 'edge' })
    expect(edgeSel.openRowId).toBe('vps:caddy')
    expect(filterFleetView(rows, edgeSel.filter).map((r) => r.id)).toEqual(['vps:caddy'])
  })

  it('maps VPS service clicks (Caddy, OmniRoute, OpenClaw, Hermes, Paperclip, unknown) cleanly', () => {
    for (const [id, name] of [['caddy', 'Caddy'], ['omniroute', 'OmniRoute'], ['openclaw', 'OpenClaw'], ['hermes', 'Hermes'], ['paperclip', 'Paperclip']]) {
      const sel = serviceFilterSelection(id, rows, name)
      expect(sel.filter.pillar).toBe('vps_edge')
      expect(sel.filter.focusTile).toBe('vps')
      expect(sel.openRowId).toBe(`vps:${id}`)
      expect(sel.filter.q).toBe(name)
      expect(filterFleetView(rows, sel.filter).map((r) => r.id)).toEqual([`vps:${id}`])
    }

    const unknownSel = serviceFilterSelection('mystery-app', rows, 'Mystery App')
    expect(unknownSel.openRowId).toBeNull()
    expect(unknownSel.filter.q).toBe('Mystery App')
    expect(filterFleetView(rows, unknownSel.filter)).toEqual([])
  })

  it('matches quick filters and detects active filter state', () => {
    expect(isFilterActive(EMPTY_FLEET_VIEW_FILTER)).toBe(false)
    expect(isFilterActive({ ...EMPTY_FLEET_VIEW_FILTER, pillar: 'home_lab' })).toBe(true)
    expect(isFilterActive({ ...EMPTY_FLEET_VIEW_FILTER, focusTile: 'c1' })).toBe(true)
    expect(isFilterActive({ ...EMPTY_FLEET_VIEW_FILTER, q: '  omni  ' })).toBe(true)
    expect(isFilterActive({ ...EMPTY_FLEET_VIEW_FILTER, q: '   ' })).toBe(false)

    const omni = rows.find((r) => r.id === 'vps:omniroute')!
    expect(matchesFleetQuickFilter(omni, { ...EMPTY_FLEET_VIEW_FILTER, pillar: 'vps_edge', status: 'configured' })).toBe(true)
    expect(matchesFleetQuickFilter(omni, { ...EMPTY_FLEET_VIEW_FILTER, pillar: 'home_lab' })).toBe(false)
    expect(rowMatchesTile(omni, 'vps')).toBe(true)
    expect(rowMatchesTile(omni, 'c1')).toBe(false)
  })
})

describe('/systems UI rendering & source invariants (Systems v2)', () => {
  it('renders two-pillar tabs, rollup badge, /connect link, interactive tiles/services, status pills, and aria-sort headers', () => {
    const c = makeInput()
    const h = html(createElement(SystemsCommandView, { tiles: healthTiles(c), rows: fleetRows(c) }))
    for (const token of [
      'data-pillar-filter="all"',
      'data-pillar-filter="home_lab"',
      'data-pillar-filter="vps_edge"',
      'data-testid="systems-rollup"',
      'data-testid="systems-connect-link"',
      'href="/connect"',
      'data-tile-filter="c1"',
      'data-tile-filter="hypervisor"',
      'data-tile-filter="vps"',
      'data-tile-filter="edge"',
      'data-service-btn="caddy"',
      'data-service-btn="omniroute"',
      'data-service-btn="paperclip"',
      'data-status-pill="all"',
      'data-status-pill="up"',
      'data-status-pill="down"',
      'aria-sort="ascending"',
      'aria-sort="none"',
      'scc-col-sticky',
    ]) {
      expect(h, token).toContain(token)
    }
  })

  it('/systems page renders single-screen Fleet & Hosts (?view=fleet | proxmox) with clean cross-links and retires stacked duplicates', async () => {
    process.env.HUB_FEED_DIR = '/nonexistent-feed-dir'
    process.env.HUB_ALLOW_OPEN_DATA = 'yes'
    const h = html(await Systems({}))
    expect(h).toContain('Fleet &amp; Hosts</h1>')
    expect(h).toContain('data-testid="systems-page-view-switcher"')
    expect(h).toContain('data-active-view="fleet"')
    expect(h).toContain('href="/systems/sandboxes"')
    expect(h).toContain('href="/connect/systems"')
    expect(h).toContain('data-testid="systems-command"')
    expect(h).not.toContain('data-testid="systems-overview"')
    expect(h).not.toContain('id="proxmox"')
    expect(h).not.toContain('data-testid="systems-box-builder"')
    expect(h).not.toMatch(LEAK)

    const pxHtml = html(await Systems({ searchParams: Promise.resolve({ view: 'proxmox' }) }))
    expect(pxHtml).toContain('data-active-view="proxmox"')
    expect(pxHtml).toContain('id="proxmox"')
    expect(pxHtml).not.toContain('data-testid="systems-command"')
    expect(pxHtml).not.toMatch(LEAK)
  })

  it('enforces strict invariants: zero hex colors, 100% read-only SystemsCommandView, aria-sort, URL-synced view switcher, zero leaks', () => {
    const srcFiles = [
      'src/lib/systems-view-helpers.ts',
      'src/components/SystemsCommandView.tsx',
      'src/components/SystemsPageClient.tsx',
      'src/app/systems/page.tsx',
      'src/styles/workspace-v2.css',
    ]
    for (const f of srcFiles) {
      const content = src(f)
      expect(content, `${f} must contain zero hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${f} must not leak private data`).not.toMatch(LEAK)
    }
    expect(src('tests/systems-v2.test.ts')).not.toMatch(LEAK)

    const viewSrc = src('src/components/SystemsCommandView.tsx')
    expect(viewSrc).not.toMatch(/fetch\(|send\(|dangerouslySetInnerHTML/)
    expect(viewSrc).toContain('aria-sort=')

    const pageClientSrc = src('src/components/SystemsPageClient.tsx')
    expect(pageClientSrc).toContain('testId="systems-page-view-switcher"')
    expect(pageClientSrc).toContain("window.location.replace('/systems/sandboxes')")
  })
})
