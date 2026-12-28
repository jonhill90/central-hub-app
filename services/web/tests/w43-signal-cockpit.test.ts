import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  DEV_MOCK_FIXTURES,
  DEV_MOCK_STORAGE_KEY,
  DevMockBadge,
  DevMockProvider,
  DevMockToggle,
  readStoredDevMock,
} from '@/components/control/DevMockContext'
import {
  NowStrip,
  extractWaveLabel,
  summarizeControlPipeline,
} from '@/components/control/NowStrip'
import { summarizeConnection } from '@/lib/connection-status'
import {
  MAX_TOP_SIGNALS,
  SignalFirstHome,
  partitionSignals,
  type CockpitSignal,
} from '@/components/control/SignalFirstHome'
import { groupPaletteItems, type IndexedPaletteItem } from '@/components/Shell'

const src = (f: string) => readFileSync(f, 'utf8')
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

describe('W43 Signal-First Cockpit & NowStrip', () => {
  it('removes hardcoded Wave 40 from NowStrip and HubPageView', () => {
    const nowStripSrc = src('src/components/control/NowStrip.tsx')
    const hubPageSrc = src('src/components/studio/HubPageView.tsx')
    expect(nowStripSrc).not.toContain('Wave 40')
    expect(hubPageSrc).not.toContain('Wave 40')

    const healthy = summarizeControlPipeline({
      connection: summarizeConnection(true, ['ok']),
      pendingDecisions: 0,
      decisionsAvailable: true,
    })
    expect(healthy.waveLabel).toBe('None reported')
    expect(healthy.liveLabel).toBe('Live')

    const standby = summarizeControlPipeline({
      connection: summarizeConnection(false, []),
      pendingDecisions: 0,
      decisionsAvailable: false,
    })
    expect(standby.waveLabel).toBe('None reported')
    expect(standby.liveLabel).toBe('Offline')
  })

  it('extractWaveLabel pulls live wave labels without inventing stale defaults', () => {
    expect(extractWaveLabel({ active_wave: 'Wave 43' })).toBe('Wave 43')
    expect(extractWaveLabel({ brief: { wave: 'Wave 44' } })).toBe('Wave 44')
    expect(extractWaveLabel({ active_splits: [{ wave: 'Wave 45' }] })).toBe('Wave 45')
    expect(extractWaveLabel({ status: 'ok' })).toBeNull()
    expect(extractWaveLabel(null)).toBeNull()
  })

  it('caps top Signals at <= 5 and routes overflow into Noise / Backlog', () => {
    expect(MAX_TOP_SIGNALS).toBe(5)
    const items: CockpitSignal[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `sig-${idx}`,
      title: `Item ${idx}`,
      summary: `Summary ${idx}`,
      category: idx === 7 ? 'decision' : 'live',
      status: idx === 7 ? 'needs_you' : 'active',
      priority: idx,
      href: '/studio',
      source: 'live',
    }))

    const { signals, noise } = partitionSignals(items)
    expect(signals).toHaveLength(5)
    expect(noise).toHaveLength(3)
    // needs_you item always bubbles to the front above the fold
    expect(signals[0].id).toBe('sig-7')
    // even if caller asks for more than 5, hard cap holds
    expect(partitionSignals(items, 99).signals).toHaveLength(5)
  })

  it('renders SignalFirstHome with top <= 5 cards and collapsible Noise drawer', () => {
    const rendered = html(createElement(SignalFirstHome, { initialSignals: DEV_MOCK_FIXTURES.signals }))
    expect(rendered).toContain('Where We Are')
    expect(rendered).toContain('data-testid="signal-count-badge">5 / 5 Signals</span>')
    expect(rendered).toContain('data-testid="noise-backlog-drawer"')
    expect(rendered).toContain('Noise / Backlog (2)')
    expect(rendered).toContain('aria-expanded="false"')
  })
})

describe('W43 DevMockContext defaults to Live', () => {
  it('defaults to Live (false) in SSR and without localStorage', () => {
    expect(DEV_MOCK_STORAGE_KEY).toBe('hub.devMock.v1')
    expect(readStoredDevMock()).toBe(false)

    const toggleHtml = html(createElement(DevMockProvider, null, createElement(DevMockToggle)))
    expect(toggleHtml).toContain('aria-pressed="false"')
    expect(toggleHtml).toContain('>Checking…</span>')
    expect(toggleHtml).not.toContain('DEV MOCK')

    const badgeHtml = html(createElement(DevMockBadge))
    expect(badgeHtml).toContain('DEV MOCK')

    const stripHtml = html(createElement(DevMockProvider, null, createElement(NowStrip)))
    expect(stripHtml).toContain('data-testid="now-strip"')
    expect(stripHtml).not.toContain('Wave 40')
    expect(stripHtml).not.toContain('data-testid="dev-mock-badge"')
  })
})

describe('W43 Command Palette grouping', () => {
  it('groups items cleanly across Signals, Decision Cards, Widgets, Packs, Agents, and Routes', () => {
    const items: IndexedPaletteItem[] = [
      { label: 'Home', href: '/', category: 'Routes' },
      { label: 'Agent Roster', href: '/agents', category: 'Agents' },
      { label: 'System Packs', href: '/connect', category: 'Packs' },
      { label: 'Ops Brief Widget', href: '/studio', category: 'Widgets' },
      { label: 'Decision Cards', href: '/#decision-cards', category: 'Decision Cards' },
      { label: 'Top Signals', href: '/#signal-first-home', category: 'Signals' },
    ]
    const grouped = groupPaletteItems(items)
    expect(grouped.map((g) => g.category)).toEqual([
      'Signals',
      'Decision Cards',
      'Widgets',
      'Packs',
      'Agents',
      'Routes',
    ])
  })
})

describe('W43 hygiene & zero hex literals', () => {
  const LEAK = new RegExp(
    ['/' + 'Users/', 'agent-' + 'notebook', '~/\\.hermes', 'hill90\\.com', 'ts\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJon\\b'].join('|'),
  )
  const FILES = [
    'src/components/control/DevMockContext.tsx',
    'src/components/control/NowStrip.tsx',
    'src/components/control/SignalFirstHome.tsx',
    'src/components/Shell.tsx',
    'src/components/studio/FloatingStudioDock.tsx',
    'src/components/studio/HubPageView.tsx',
    'src/components/studio/LiveFeatureWidgets.tsx',
    'src/styles/workspace-v2.css',
  ]

  it('contains zero hex color literals and zero private leaks', () => {
    for (const f of FILES) {
      const content = src(f)
      expect(content, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(LEAK.test(content), f).toBe(false)
    }
  })
})
