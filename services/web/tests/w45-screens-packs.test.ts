import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  defaultScreenPacksAdapter,
  inferProviderLabel,
  isSafeEmbedUrl,
  probeScreenWall,
  type ScreenWallResponse,
} from '@/lib/screen-wall'
import { DEV_MOCK_FIXTURES } from '@/components/control/DevMockContext'
import { ScreenWallClient } from '@/components/ScreenWallClient'
import { ScreensWallWidget } from '@/components/studio/LiveFeatureWidgets'
import { Modal } from '@/components/ui/Modal'

describe('W45 screen-provider pack discovery', () => {
  it('returns [] when /api/v1/packs has zero active sessions (never emits fake tiles)', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          packs: [
            { id: 'ttyd-terminal', core_slot: 'screen-provider', status: 'installed', sessions: [] },
            { id: 'neko-browser', core_slot: 'screen-provider', status: 'idle' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    const tiles = await defaultScreenPacksAdapter.probe('http://127.0.0.1:8080', mockFetch, {})
    expect(tiles).toEqual([])
  })

  it('returns [] cleanly on HTTP 404 from older loop-engine', async () => {
    const mockFetch: typeof fetch = async () => new Response('not found', { status: 404 })
    const tiles = await defaultScreenPacksAdapter.probe('http://127.0.0.1:8080', mockFetch, {})
    expect(tiles).toEqual([])
  })

  it('maps active screen-provider packs to honest ScreenTile entries with scrubbed preview and safe embedUrl', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          packs: [
            {
              id: 'ttyd-terminal',
              core_slot: 'screen-provider',
              trust_zone: 'zone-1-agent-box',
              sessions: [
                {
                  session_id: 's1',
                  status: 'live',
                  measured: true,
                  control_mode: 'takeover_ready',
                  embed_url: 'http://127.0.0.1:7681/terminal',
                  preview_lines: ['ok', 'API_KEY=super-secret-value'],
                },
              ],
            },
            {
              id: 'neko-browser',
              core_slot: 'screen-provider',
              status: 'live',
              measured: true,
              embed_url: 'javascript:alert(1)',
            },
            {
              id: 'non-screen-pack',
              core_slot: 'memory-provider',
              status: 'live',
              measured: true,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )

    const tiles = await defaultScreenPacksAdapter.probe('http://127.0.0.1:8080', mockFetch, {})
    expect(tiles).toHaveLength(2)

    expect(tiles[0].providerPack).toBe('ttyd-terminal')
    expect(tiles[0].trustZone).toBe('zone-1-agent-box')
    expect(tiles[0].sourceKind).toBe('terminal_pty')
    expect(tiles[0].controlMode).toBe('takeover_ready')
    expect(tiles[0].provenance).toBe('measured_live')
    expect(tiles[0].embedUrl).toBe('http://127.0.0.1:7681/terminal')
    expect(tiles[0].previewLines.join(' ')).not.toContain('super-secret-value')
    expect(tiles[0].previewLines.join(' ')).toContain('[REDACTED]')

    expect(tiles[1].providerPack).toBe('neko-browser')
    expect(tiles[1].sourceKind).toBe('browser')
    expect(tiles[1].embedUrl).toBeNull()
  })

  it('probeScreenWall combines agy and screen-packs adapters and stays empty offline', async () => {
    const wall = await probeScreenWall({ env: {} })
    expect(wall.tiles).toEqual([])
    expect(JSON.stringify(wall)).not.toContain('example.test')
  })
})

describe('isSafeEmbedUrl and inferProviderLabel', () => {
  it('allows https and loopback http only', () => {
    expect(isSafeEmbedUrl('https://screens.local/ttyd')).toBe('https://screens.local/ttyd')
    expect(isSafeEmbedUrl('http://127.0.0.1:7681/')).toBe('http://127.0.0.1:7681/')
    expect(isSafeEmbedUrl('http://localhost:8080/vnc')).toBe('http://localhost:8080/vnc')
    expect(isSafeEmbedUrl('http://remote-host:8080/vnc')).toBeNull()
    expect(isSafeEmbedUrl('javascript:alert(1)')).toBeNull()
    expect(isSafeEmbedUrl('https://user:pass@screens.local/')).toBeNull()
    expect(isSafeEmbedUrl(null)).toBeNull()
  })

  it('infers consistent provider badges', () => {
    expect(inferProviderLabel({ providerPack: 'ttyd-terminal' })).toBe('ttyd')
    expect(inferProviderLabel({ providerPack: 'neko-browser' })).toBe('neko')
    expect(inferProviderLabel({ providerPack: 'novnc-desktop' })).toBe('noVNC')
    expect(inferProviderLabel({ providerPack: 'rex' })).toBe('rex')
    expect(inferProviderLabel({ id: 'tile-agy-terminal' })).toBe('agy')
  })
})

describe('W45 ScreenWallClient Live empty state and Dev Mock fixtures', () => {
  it('renders honest Live empty state with zero example.test and quick-install link', () => {
    const emptyData: ScreenWallResponse = {
      status: 'idle',
      measured_at: '2026-12-27T00:00:00Z',
      provenance_summary: { measured_live: 0, offline: 0, unmeasured: 0 },
      total: 0,
      tiles: [],
    }
    const html = renderToStaticMarkup(createElement(ScreenWallClient, { initialData: emptyData }))
    expect(html).toContain('data-testid="screen-wall-empty"')
    expect(html).toContain('No active streaming screens')
    expect(html).toContain('href="/connect"')
    expect(html).toContain('Install a screen pack')
    expect(html).not.toContain('example.test')
    expect(html).not.toContain('data-testid="screen-wall-modal"')
  })

  it('renders provider badge, trust-zone badge, Expand button, and no initial modal overlay', () => {
    const data: ScreenWallResponse = {
      status: 'ok',
      measured_at: '2026-12-27T00:00:00Z',
      provenance_summary: { measured_live: 1, offline: 0, unmeasured: 0 },
      total: 1,
      tiles: [
        {
          id: 'tile-ttyd-1',
          agentId: 'box-shell',
          agentName: 'Agent Box Shell',
          role: 'Sandbox PTY',
          laneLabel: 'ttyd-1',
          sourceKind: 'terminal_pty',
          status: 'live',
          provenance: 'measured_live',
          controlMode: 'takeover_ready',
          host: 'agent-box-sandbox',
          target: 'pty/1',
          contextFillPct: null,
          previewLines: ['ready'],
          lastUpdated: '2026-12-27T00:00:00Z',
          providerPack: 'ttyd-terminal',
          trustZone: 'zone-1-agent-box',
          embedUrl: null,
        },
      ],
    }
    const html = renderToStaticMarkup(createElement(ScreenWallClient, { initialData: data }))
    expect(html).toContain('data-testid="screen-provider-tile-ttyd-1"')
    expect(html).toContain('>ttyd<')
    expect(html).toContain('data-testid="screen-zone-tile-ttyd-1"')
    expect(html).toContain('zone-1-agent-box')
    expect(html).toContain('data-testid="screen-expand-tile-ttyd-1"')
    expect(html).not.toContain('data-testid="screen-wall-modal"')
  })

  it('DEV_MOCK_FIXTURES.screensWall includes ttyd, neko, noVNC, and rex with trust zones and zero example.test', () => {
    const tiles = DEV_MOCK_FIXTURES.screensWall.tiles
    expect(tiles.length).toBeGreaterThanOrEqual(4)
    expect(tiles.map((t) => t.providerPack)).toEqual(
      expect.arrayContaining(['ttyd-terminal', 'neko-browser', 'novnc-desktop', 'rex']),
    )
    expect(tiles.every((t) => t.provenance === 'measured_live')).toBe(true)
    expect(tiles.every((t) => Boolean(t.trustZone))).toBe(true)
    expect(JSON.stringify(tiles)).not.toContain('example.test')
  })

  it('Modal renders centered dialog attributes with close button when open', () => {
    const html = renderToStaticMarkup(
      createElement(Modal, {
        open: true,
        title: 'Screen Detail',
        testId: 'screen-wall-modal',
        onClose: () => {},
        children: createElement('p', null, 'body'),
      }),
    )
    expect(html).toContain('data-modal-centered="true"')
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('aria-label="Close"')
  })

  it('ScreensWallWidget renders cleanly without initial modal overlay', () => {
    const html = renderToStaticMarkup(createElement(ScreensWallWidget))
    expect(html).toContain('data-testid="widget-screens-wall"')
    expect(html).not.toContain('data-testid="screens-widget-modal"')
  })

  it('discovers measured_live screen tiles only when telemetry reports active session evidence (ignores probe-only status)', async () => {
    const fetcher = (async (url: string) => {
      if (url.endsWith('/api/v1/packs/widgets')) {
        return new Response(
          JSON.stringify({
            packs: [
              {
                pack_id: 'ttyd-terminal',
                name: 'ttyd Terminal',
                telemetry: {
                  status: 'live',
                  active: true,
                  checked_at: '2026-12-27T03:00:00Z',
                  embed_url: 'http://127.0.0.1:7681',
                  summary: 'ttyd live session attached',
                },
              },
              {
                pack_id: 'neko-browser',
                name: 'Neko Browser',
                telemetry: {
                  status: 'live',
                  checked_at: '2026-12-27T03:00:00Z',
                  summary: 'neko binary installed (probe-only, no active session)',
                },
              },
            ],
            count: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch

    const tiles = await defaultScreenPacksAdapter.probe('http://127.0.0.1:8090', fetcher, {})
    expect(tiles).toHaveLength(1)
    expect(tiles[0].providerPack).toBe('ttyd-terminal')
    expect(tiles[0].status).toBe('live')
    expect(tiles[0].provenance).toBe('measured_live')
    expect(tiles[0].trustZone).toBe('zone-1-agent-box')
  })
})
