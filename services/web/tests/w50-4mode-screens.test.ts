import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  defaultAgentBoxesAdapter,
  inferScreenMode,
  normalizeScreenTile,
  probeScreenWall,
  type ScreenWallResponse,
} from '@/lib/screen-wall'
import { DEV_MOCK_FIXTURES } from '@/components/control/DevMockContext'
import { ScreenWallClient } from '@/components/ScreenWallClient'
import { ScreensWallWidget } from '@/components/studio/LiveFeatureWidgets'

describe('W50 4-mode screen wall normalization & Agent-Box watch adapter', () => {
  it('infers all 4 canonical screen modes and normalizes tile fields', () => {
    expect(inferScreenMode({ sourceKind: 'terminal_pty' })).toBe('terminal')
    expect(inferScreenMode({ sourceKind: 'rex_pane' })).toBe('terminal')
    expect(inferScreenMode({ sourceKind: 'browser' })).toBe('browser')
    expect(inferScreenMode({ sourceKind: 'desktop_vnc' })).toBe('desktop')
    expect(inferScreenMode({ sourceKind: 'app_preview' })).toBe('app')

    const norm = normalizeScreenTile({
      id: 't1',
      agentId: 'a1',
      agentName: 'App',
      role: 'Preview',
      laneLabel: 'preview-1',
      sourceKind: 'app_preview',
      status: 'live',
      provenance: 'measured_live',
      controlMode: 'view_only',
      host: 'sandbox',
      target: 'app/1',
      contextFillPct: null,
      previewLines: ['ok'],
      lastUpdated: '2026-12-27T00:00:00Z',
      providerPack: 'app-preview',
      trustZone: 'zone-1-agent-box',
      embedUrl: 'javascript:alert(1)',
    })
    expect(norm.mode).toBe('app')
    expect(norm.session_active).toBe(true)
    expect(norm.provider).toBe('app-preview')
    expect(norm.trust_zone).toBe('zone-1-agent-box')
    expect(norm.embed_url).toBeNull()
    expect(norm.embedUrl).toBeNull()
  })

  it('wires running non-dry-run Agent-Box watch sessions into probeScreenWall and ignores offline/404 gracefully', async () => {
    const mockFetch: typeof fetch = async (url) => {
      const u = String(url)
      if (u.includes('/workbench/boxes')) {
        return new Response(
          JSON.stringify({
            boxes: [
              {
                box_id: 'bx-0123456789abcdef',
                agent_id: 'ui-verifier',
                status: 'running',
                dry_run: false,
                command_summary: 'playwright ui-gate',
                k8s_namespace: 'agent-boxes',
                target: 'k8s',
                updated_at: '2026-12-27T09:00:00Z',
              },
              {
                box_id: 'bx-dryrun0000000000',
                agent_id: 'builder',
                status: 'running',
                dry_run: true,
              },
              {
                box_id: 'bx-stopped000000000',
                agent_id: 'builder',
                status: 'stopped',
                dry_run: false,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 404 })
    }

    const boxes = await defaultAgentBoxesAdapter.probe('http://127.0.0.1:8080', mockFetch, {})
    expect(boxes).toHaveLength(1)
    expect(boxes[0].id).toBe('tile-box-bx-0123456789abcdef')
    expect(boxes[0].mode).toBe('browser')
    expect(boxes[0].session_active).toBe(true)
    expect(boxes[0].provider).toBe('agent-box')
    expect(boxes[0].trust_zone).toBe('zone-1-agent-box')
    expect(boxes[0].target).toBe('/workbench/boxes/bx-0123456789abcdef/watch')

    const filtered = await probeScreenWall({
      env: { LOOP_ENGINE_API_URL: 'http://127.0.0.1:8080' },
      fetcher: mockFetch,
      mode: 'browser',
    })
    expect(filtered.total).toBe(1)
    expect(filtered.tiles[0].mode).toBe('browser')

    const desktopFiltered = await probeScreenWall({
      env: { LOOP_ENGINE_API_URL: 'http://127.0.0.1:8080' },
      fetcher: mockFetch,
      mode: 'desktop',
    })
    expect(desktopFiltered.total).toBe(0)

    const notFoundTiles = await defaultAgentBoxesAdapter.probe(
      'http://127.0.0.1:8080',
      async () => new Response('not found', { status: 404 }),
      {},
    )
    expect(notFoundTiles).toEqual([])
  })

  it('DEV_MOCK_FIXTURES.screensWall covers all 4 canonical modes', () => {
    const modes = new Set(DEV_MOCK_FIXTURES.screensWall.tiles.map((t) => t.mode))
    expect(modes).toEqual(new Set(['terminal', 'browser', 'desktop', 'app']))
    expect(DEV_MOCK_FIXTURES.screensWall.tiles.every((t) => t.session_active === true)).toBe(true)
  })

  it('ScreenWallClient and ScreensWallWidget render accessible 4-mode tabs with counts', () => {
    const data: ScreenWallResponse = {
      status: 'ok',
      measured_at: '2026-12-27T09:00:00Z',
      provenance_summary: { measured_live: 1, offline: 0, unmeasured: 0 },
      total: 1,
      tiles: [
        normalizeScreenTile({
          id: 'tile-app-1',
          agentId: 'app-preview',
          agentName: 'Preview App',
          role: 'App Preview',
          laneLabel: 'app-1',
          sourceKind: 'app_preview',
          status: 'live',
          provenance: 'measured_live',
          controlMode: 'view_only',
          host: 'sandbox',
          target: 'app/3000',
          contextFillPct: null,
          previewLines: ['200 OK'],
          lastUpdated: '2026-12-27T09:00:00Z',
          providerPack: 'app-preview',
          trustZone: 'zone-1-agent-box',
        }),
      ],
    }

    const pageHtml = renderToStaticMarkup(createElement(ScreenWallClient, { initialData: data }))
    expect(pageHtml).toContain('role="tablist"')
    expect(pageHtml).toContain('data-testid="screen-mode-tab-all"')
    expect(pageHtml).toContain('data-testid="screen-mode-tab-terminal"')
    expect(pageHtml).toContain('data-testid="screen-mode-tab-browser"')
    expect(pageHtml).toContain('data-testid="screen-mode-tab-desktop"')
    expect(pageHtml).toContain('data-testid="screen-mode-tab-app"')
    expect(pageHtml).toContain('data-testid="screen-mode-count-app"')
    expect(pageHtml).toContain('data-testid="screen-mode-tile-app-1"')

    const widgetHtml = renderToStaticMarkup(createElement(ScreensWallWidget))
    expect(widgetHtml).toContain('data-testid="widget-screen-mode-tabs"')
    expect(widgetHtml).toContain('data-testid="widget-screen-mode-terminal"')
    expect(widgetHtml).toContain('data-testid="widget-screen-mode-browser"')
    expect(widgetHtml).toContain('data-testid="widget-screen-mode-desktop"')
    expect(widgetHtml).toContain('data-testid="widget-screen-mode-app"')
  })
})
