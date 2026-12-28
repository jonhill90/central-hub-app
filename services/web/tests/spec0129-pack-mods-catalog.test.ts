// SPEC-0129: the categorized Integrations -> placeable Widgets catalog on /connect/systems.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { PackModsCatalog } from '@/components/PackModsCatalog'
import { DEFAULT_WORKSPACE_DOC } from '@/lib/hub-workspace-doc'
import {
  PACK_CATEGORIES,
  addPackBlockToPage,
  countByCategory,
  filterPackCatalog,
  liveStateOf,
  mergeProbeStatus,
} from '@/lib/pack-catalog'
import type { PackWidgetGroup } from '@/lib/studio-presets'

const repo = path.resolve(__dirname, '..', '..', '..')

function manifests(): PackWidgetGroup[] {
  const dir = path.join(repo, 'packs')
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(dir, e.name, 'pack.json')))
    .map((e) => {
      const m = JSON.parse(readFileSync(path.join(dir, e.name, 'pack.json'), 'utf8'))
      return {
        pack_id: m.id, name: m.name, version: m.version, mode: m.connector?.mode ?? null,
        read_only: m.connector?.read_only !== false, status: 'manifest_ready', measured: false,
        probe: m.connector?.probe ?? {}, widgets: m.widgets, widget_count: m.widgets.length,
        category: m.category, kind: m.kind, description: m.description,
      } as PackWidgetGroup
    })
}

const NOW = Date.parse('2026-12-27T12:00:00Z')
const PROBES = [
  { pack_id: 'rex', status: 'ok', latency_ms: 12, age_seconds: 3, expires_at: '2999-01-01T00:00:00Z' },
  { pack_id: 'antigravity', status: 'auth_needed', latency_ms: 40, age_seconds: 3, expires_at: '2999-01-01T00:00:00Z' },
  { pack_id: 'docker', status: 'degraded', latency_ms: 80, age_seconds: 3, expires_at: '2999-01-01T00:00:00Z' },
  { pack_id: 'keycloak', status: 'ok', latency_ms: 9, age_seconds: 900, expires_at: '2026-12-27T11:00:00Z' },
]

describe('SPEC-0129 pack manifests are categorized integrations, never skills', () => {
  const packs = manifests()
  it('every shipped pack has a valid category, kind integration and at least one block', () => {
    expect(packs.length).toBeGreaterThanOrEqual(22)
    for (const p of packs) {
      expect(PACK_CATEGORIES as readonly string[], p.pack_id).toContain(p.category)
      expect(p.kind, p.pack_id).toBe('integration')
      expect(p.widgets.length, p.pack_id).toBeGreaterThan(0)
    }
    expect(new Set(packs.map((p) => p.category))).toEqual(new Set(PACK_CATEGORIES))
  })
})

describe('SPEC-0129 catalog helpers', () => {
  const catalog = mergeProbeStatus(manifests(), PROBES, NOW)

  it('maps publisher rows to live / auth_needed / degraded / offline and never invents live', () => {
    const state = (id: string) => catalog.find((p) => p.pack_id === id)!.live
    expect([state('rex'), state('antigravity'), state('docker'), state('keycloak'), state('github')])
      .toEqual(['live', 'auth_needed', 'degraded', 'offline', 'unmeasured'])
    expect(liveStateOf(null)).toBe('unmeasured')
    expect(liveStateOf({ pack_id: 'x', status: 'weird' }, NOW)).toBe('degraded')
  })

  it('filters by category and searches names, widgets and categories', () => {
    const harnesses = filterPackCatalog(catalog, 'Agent Harnesses', '')
    expect(harnesses.length).toBeGreaterThan(0)
    expect(harnesses.every((p) => p.category === 'Agent Harnesses')).toBe(true)
    expect(filterPackCatalog(catalog, 'All', 'rex status').map((p) => p.pack_id)).toEqual(['rex'])
    expect(filterPackCatalog(catalog, 'All', 'identity').every((p) => p.category === 'Identity & Secrets')).toBe(true)
    expect(filterPackCatalog(catalog, 'Browser & Desktop', 'keycloak')).toEqual([])
    const counts = countByCategory(catalog)
    expect(PACK_CATEGORIES.reduce((n, c) => n + counts[c], 0)).toBe(counts.All)
  })

  it('drops skills out of the catalog even if one is served', () => {
    const skill = { ...manifests()[0], pack_id: 'not-a-pack', kind: 'skill' }
    expect(mergeProbeStatus([skill], [], NOW)).toEqual([])
  })

  it('Add Widget to Workspace appends one pack-widget block to the Home page only', () => {
    const rex = catalog.find((p) => p.pack_id === 'rex')!
    const before = DEFAULT_WORKSPACE_DOC.pages.find((p) => p.id === 'home')!.blocks.length
    const next = addPackBlockToPage(DEFAULT_WORKSPACE_DOC, 'home', rex, rex.widgets[0])
    const home = next.pages.find((p) => p.id === 'home')!
    expect(home.blocks.length).toBe(before + 1)
    const block = home.blocks[home.blocks.length - 1]
    expect(block.type).toBe('pack-widget')
    expect(block.props).toMatchObject({ packId: 'rex', widgetId: rex.widgets[0].id, status: 'live' })
    for (const p of next.pages.filter((p) => p.id !== 'home')) {
      expect(p).toBe(DEFAULT_WORKSPACE_DOC.pages.find((q) => q.id === p.id))
    }
    expect(addPackBlockToPage(DEFAULT_WORKSPACE_DOC, 'no-such-page', rex, rex.widgets[0])).toBe(DEFAULT_WORKSPACE_DOC)
    const unmeasured = catalog.find((p) => p.pack_id === 'github')!
    const g = addPackBlockToPage(DEFAULT_WORKSPACE_DOC, 'home', unmeasured, unmeasured.widgets[0]).pages.find((p) => p.id === 'home')!
    expect(g.blocks[g.blocks.length - 1].props).toMatchObject({ status: 'manifest_ready' })
  })
})

describe('SPEC-0129 PackModsCatalog renders every category and Add Widget action', () => {
  const packs = manifests()
  const html = renderToStaticMarkup(createElement(PackModsCatalog, { initialPacks: packs, initialProbes: PROBES }))

  it('renders All plus all six category tabs with counts', () => {
    for (const c of ['All', ...PACK_CATEGORIES]) {
      expect(html).toContain(`data-testid="pack-category-${c.replace('&', '&amp;')}"`)
    }
    expect(html).toContain('aria-label="Integrations catalog"')
    expect(html).toContain('aria-label="Integration categories"')
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('data-testid="pack-search"')
  })

  it('renders a card per integration with its widgets heading, Add Widget to Workspace and Inspect Live', () => {
    for (const p of packs) {
      expect(html).toContain(`data-testid="pack-card-${p.pack_id}"`)
      expect(html).toContain(`data-testid="pack-inspect-${p.pack_id}"`)
      for (const w of p.widgets) expect(html).toContain(`data-testid="pack-add-${p.pack_id}-${w.id}"`)
    }
    expect(html.match(/Widgets provided by this Integration/g)?.length).toBe(packs.length)
    expect(html).toContain('Add Widget to Workspace')
  })

  it('contains no game-lingo strings in rendered catalog HTML', () => {
    expect(html).not.toContain('(Mods)')
    expect(html).not.toContain('(Blocks)')
    expect(html).not.toContain('Add Block to Room')
  })

  it('shows the honest live states from the probe rows', () => {
    expect(html).toMatch(/data-testid="pack-live-rex" data-state="live"/)
    expect(html).toMatch(/data-testid="pack-live-antigravity" data-state="auth_needed"/)
    expect(html).toMatch(/data-testid="pack-live-docker" data-state="degraded"/)
    expect(html).toMatch(/data-testid="pack-live-github" data-state="unmeasured"/)
  })

  it('an initial category narrows the cards', () => {
    const only = renderToStaticMarkup(createElement(PackModsCatalog, { initialPacks: packs, initialProbes: [], initialCategory: 'Identity & Secrets' }))
    expect(only).toContain('data-testid="pack-card-keycloak"')
    expect(only).not.toContain('data-testid="pack-card-rex"')
  })

  it('the systems page mounts the catalog in place of the old probe list', () => {
    const page = readFileSync(path.join(repo, 'services/web/src/app/connect/systems/page.tsx'), 'utf8')
    expect(page).toMatch(/<PackModsCatalog( connectLinks=\{connectLinksFrom\(process\.env\)\})? \/>/)
    expect(page).not.toContain('ProbeStatus')
  })
})
