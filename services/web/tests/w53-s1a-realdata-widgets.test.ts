import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  PackWidgetBlock,
  computeTelemetryFreshness,
  normalizePackTelemetry,
} from '@/components/studio/PackWidgetBlock'
import { serializePreferenceBucket } from '@/components/control/TasteConstraintDeck'
import { fromApiStatus, toApiStatus } from '@/components/studio/HubWorkManager'
import {
  SignalFirstHome,
  formatSourceErrorSummary,
  mapLivePayloadsToSignals,
} from '@/components/control/SignalFirstHome'
import { SpeedrunWidget } from '@/components/studio/LiveFeatureWidgets'
import { DevMockProvider } from '@/components/control/DevMockContext'
import type { HubBlock, PackWidgetKind } from '@/lib/hub-workspace-doc'
import type { PackWidgetGroup } from '@/lib/studio-presets'

const ROOT = resolve(__dirname, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

const ALL_KINDS: PackWidgetKind[] = [
  'stat-strip',
  'status-list',
  'data-table',
  'log-stream',
  'timeline',
  'key-value',
  'action-bar',
  'live-feed',
]

function makeLivePack(overrides?: Partial<PackWidgetGroup>): PackWidgetGroup {
  return {
    pack_id: 'docker',
    name: 'Docker Engine',
    version: '1.0.0',
    mode: 'live_probe',
    read_only: true,
    status: 'live',
    measured: true,
    probe: {},
    telemetry: {
      status: 'live',
      source_mode: 'live_probe',
      updated_at: '2026-12-27T10:00:00.000Z',
      ttl_seconds: 60,
      expires_at: '2026-12-27T10:01:00.000Z',
      metrics: { containers_running: 7, cpu_pct: 12.5 },
      records: [{ id: 'c1', name: 'api', state: 'running' }],
      events: [{ timestamp: '2026-12-27T10:00:30Z', message: 'Container api healthy' }],
      items: [{ name: 'api', status: 'running' }],
    },
    widgets: [{ id: 'engine-stats', primitive: 'stat-strip', title: 'Engine Stats' }],
    widget_count: 1,
    ...overrides,
  }
}

describe('W53-S1a PackWidgetBlock real telemetry, buttons, and TTL staleness', () => {
  it('computes freshness honestly and flips expired live telemetry to Stale', () => {
    const pack = makeLivePack()
    const telemetry = normalizePackTelemetry(pack, 'loop-engine')

    const fresh = computeTelemetryFreshness(
      telemetry,
      true,
      'live',
      Date.parse('2026-12-27T10:00:30.000Z'),
    )
    expect(fresh.isLive).toBe(true)
    expect(fresh.isStale).toBe(false)
    expect(fresh.label).toBe('Live')

    const expired = computeTelemetryFreshness(
      telemetry,
      true,
      'live',
      Date.parse('2026-12-27T10:05:00.000Z'),
    )
    expect(expired.isLive).toBe(false)
    expect(expired.isStale).toBe(true)
    expect(expired.label).toBe('Stale')
  })

  it('renders all 8 primitives from live telemetry and interactive Inspect/Refresh buttons', () => {
    const pack = makeLivePack()
    const nowFresh = Date.parse('2026-12-27T10:00:30.000Z')
    for (const kind of ALL_KINDS) {
      const block: HubBlock = {
        id: `blk-${kind}`,
        type: 'pack-widget',
        props: { packId: 'docker', widgetId: 'engine-stats', kind, colSpan: 4 },
      }
      const markup = html(createElement(PackWidgetBlock, { block, initialPacks: [pack], nowMs: nowFresh }))
      expect(markup).toContain(`data-pw-kind="${kind}"`)
      expect(markup).toContain('data-testid="pw-head-inspect-docker-engine-stats"')
      expect(markup).toContain('data-testid="pw-head-refresh-docker-engine-stats"')
      expect(markup).toContain('>Live</span>')
      if (kind === 'stat-strip') {
        expect(markup).toContain('containers_running')
        expect(markup).toContain('7')
      }
      if (kind === 'data-table') {
        expect(markup).toContain('api')
        expect(markup).toContain('running')
      }
      if (kind === 'log-stream' || kind === 'timeline' || kind === 'live-feed') {
        expect(markup).toContain('Container api healthy')
      }
      if (kind === 'action-bar') {
        expect(markup).toContain('<button type="button"')
        expect(markup).toContain('Inspect docker')
        expect(markup).toContain('Refresh engine-stats')
      }
    }
  })

  it('flips rendered badge to Stale once TTL expires and renders honest empty state without telemetry', () => {
    const stalePack = makeLivePack()
    const block: HubBlock = {
      id: 'blk-stale',
      type: 'pack-widget',
      props: { packId: 'docker', widgetId: 'engine-stats', kind: 'stat-strip', colSpan: 4 },
    }
    const staleHtml = html(
      createElement(PackWidgetBlock, {
        block,
        initialPacks: [stalePack],
        nowMs: Date.parse('2026-12-27T10:10:00.000Z'),
      }),
    )
    expect(staleHtml).toContain('data-freshness="stale"')
    expect(staleHtml).toContain('>Stale</span>')

    const emptyPack = makeLivePack({ status: 'manifest_ready', measured: false, telemetry: null })
    const emptyHtml = html(createElement(PackWidgetBlock, { block, initialPacks: [emptyPack] }))
    expect(emptyHtml).toContain('No live data')
  })
})

describe('W53-S1a TasteConstraintDeck canonical plural bucket serializer', () => {
  it('serializes singular and plural buckets consistently across create and edit', () => {
    expect(serializePreferenceBucket('like')).toBe('likes')
    expect(serializePreferenceBucket('likes')).toBe('likes')
    expect(serializePreferenceBucket('dislike')).toBe('dislikes')
    expect(serializePreferenceBucket('dislikes')).toBe('dislikes')
    expect(serializePreferenceBucket('constraint')).toBe('active_constraints')
    expect(serializePreferenceBucket('active_constraints')).toBe('active_constraints')
    expect(serializePreferenceBucket('constraint', 'retired')).toBe('retired_constraints')

    const deckSrc = read('src/components/control/TasteConstraintDeck.tsx')
    expect(deckSrc.match(/serializePreferenceBucket\(/g)?.length ?? 0).toBeGreaterThanOrEqual(3)
  })
})

describe('W53-S1a HubWorkManager canonical lifecycle states', () => {
  it('preserves cancelled, review, and blocked without lossy remapping', () => {
    expect(fromApiStatus('cancelled')).toBe('cancelled')
    expect(fromApiStatus('review')).toBe('review')
    expect(fromApiStatus('blocked')).toBe('blocked')
    expect(fromApiStatus('done')).toBe('done')
    expect(fromApiStatus('in_progress')).toBe('in_progress')
    expect(fromApiStatus('backlog')).toBe('open')

    expect(toApiStatus('cancelled')).toBe('cancelled')
    expect(toApiStatus('review')).toBe('review')
    expect(toApiStatus('blocked')).toBe('blocked')
    expect(toApiStatus('merged')).toBe('review')
    expect(toApiStatus('blocked_owner')).toBe('blocked')
  })
})

describe('W53-S1a SignalFirstHome workbench signals, visible errors, and Refresh', () => {
  it('maps /api/v1/workbench/signals payloads and renders visible errors and Refresh button', () => {
    const mapped = mapLivePayloadsToSignals({
      workbenchSignalsPayload: {
        signals: [
          { id: 's1', title: 'Deploy ready', summary: 'All checks green', category: 'live', status: 'needs_you' },
        ],
      },
      cardsPayload: null,
      briefPayload: null,
      speedrunPayload: null,
    })
    expect(mapped).toHaveLength(1)
    expect(mapped[0].id).toBe('wb-s1')
    expect(mapped[0].status).toBe('needs_you')

    const errors = [{ source: 'workbench signals', url: '/api/v1/workbench/signals', reason: 'HTTP 503' }]
    expect(formatSourceErrorSummary(errors)).toContain('workbench signals: HTTP 503')

    const markup = html(
      createElement(SignalFirstHome, {
        initialSignals: mapped,
        initialErrors: errors,
      }),
    )
    expect(markup).toContain('data-testid="signal-source-errors"')
    expect(markup).toContain('workbench signals: HTTP 503')
    expect(markup).toContain('data-testid="signal-refresh-btn"')
  })
})

describe('W53-S1a Speedrun link, dynamic pack count, react-grab devOnly, and hygiene', () => {
  it('points SpeedrunWidget to /speedrun', () => {
    const markup = html(createElement(DevMockProvider, null, createElement(SpeedrunWidget)))
    expect(markup).toContain('href="/speedrun"')
    expect(markup).not.toContain('/studio?view=speedrun')
  })

  it('derives RightWidgetDrawer pack count dynamically without hardcoded 19 packs', () => {
    const drawerSrc = read('src/components/studio/RightWidgetDrawer.tsx')
    expect(drawerSrc).not.toContain('19 packs')
    expect(drawerSrc).toContain('packs.length')
  })

  it('keeps react-grab strictly in devDependencies and adds test:affected script', () => {
    const pkg = JSON.parse(read('package.json')) as {
      scripts: Record<string, string>
      dependencies: Record<string, string>
      devDependencies: Record<string, string>
    }
    expect(pkg.scripts['test:affected']).toBe('vitest run --changed')
    expect(pkg.dependencies['react-grab']).toBeUndefined()
    expect(pkg.devDependencies['react-grab']).toBeDefined()

    const layoutSrc = read('src/app/layout.tsx')
    expect(layoutSrc).toContain("process.env.NODE_ENV === 'development'")
    expect(layoutSrc).toContain('<DevReactGrab />')
  })

  it('contains zero hex color literals in all edited/created source files', () => {
    const hexRe = /#[0-9a-fA-F]{3,8}\b/g
    const files = [
      'src/components/studio/PackWidgetBlock.tsx',
      'src/components/control/TasteConstraintDeck.tsx',
      'src/components/studio/HubWorkManager.tsx',
      'src/components/control/SignalFirstHome.tsx',
      'src/components/studio/LiveFeatureWidgets.tsx',
      'src/components/studio/RightWidgetDrawer.tsx',
      'src/components/DevReactGrab.tsx',
      'src/app/layout.tsx',
    ]
    for (const rel of files) {
      expect(read(rel).match(hexRe) ?? [], `hex literal found in ${rel}`).toEqual([])
    }
  })
})
