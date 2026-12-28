// Wave D: the status badge is computed from data responses, and installing an integration unlocks its widgets.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { summarizeControlPipeline } from '@/components/control/NowStrip'
import { PackModsCatalog } from '@/components/PackModsCatalog'
import { HubWorkspaceProvider } from '@/components/studio/HubWorkspaceProvider'
import { RightWidgetDrawer } from '@/components/studio/RightWidgetDrawer'
import { DATA_SOURCE_URLS, HEALTH_URL, readConnectionStatus } from '@/lib/connection-status'
import {
  DEFAULT_WORKSPACE_DOC,
  decodeWorkspaceFromC1,
  encodeWorkspaceForC1,
  migrateWorkspaceDoc,
  type HubWorkspaceDoc,
} from '@/lib/hub-workspace-doc'
import { isIntegrationInstalled, setIntegrationInstalled } from '@/lib/integrations'
import type { PackWidgetGroup } from '@/lib/studio-presets'

/** A fake server: the health route is up unless told otherwise; `answers` overrides a data route's status. */
function server(answers: Record<string, number | 'throw'> = {}, fallback: number | 'throw' = 200) {
  return (async (input: unknown) => {
    const url = String(input)
    const code = answers[url] ?? (url === HEALTH_URL ? 200 : fallback)
    if (code === 'throw') throw new TypeError('network down')
    return new Response(JSON.stringify(url === HEALTH_URL ? { status: 'ok' } : {}), { status: code })
  }) as typeof fetch
}

const strip = async (fetcher: typeof fetch) =>
  summarizeControlPipeline({ connection: await readConnectionStatus(fetcher), pendingDecisions: 0, decisionsAvailable: false })

describe('Home and top bar status is computed from live responses', () => {
  it('is Live only when every data source answers', async () => {
    const s = await strip(server())
    expect([s.liveLabel, s.liveHealthy]).toEqual(['Live', true])
  })

  it.each([
    ['one 503', server({ [DATA_SOURCE_URLS[0]]: 503 }), 'Degraded'],
    ['every data source 503 while health is 200', server({}, 503), 'Offline'],
    ['every request failing', server({ [HEALTH_URL]: 'throw' }, 'throw'), 'Offline'],
    ['health down', server({ [HEALTH_URL]: 503 }), 'Offline'],
    ['every data source refusing the session', server({}, 401), 'Signed out'],
  ])('%s reads %s and never Live or Synced', async (_name, fetcher, label) => {
    const s = await strip(fetcher)
    expect(s.liveLabel).toBe(label)
    expect(s.liveHealthy).toBe(false)
    expect(JSON.stringify(s)).not.toMatch(/\bLive\b|Synced/)
  })

  it('counts a 200 whose body reports trouble as degraded', async () => {
    const fetcher = (async (input: unknown) =>
      new Response(JSON.stringify(String(input) === HEALTH_URL ? { status: 'ok' } : { status: 'offline' }))) as typeof fetch
    expect((await readConnectionStatus(fetcher)).state).toBe('degraded')
  })
})

const PACKS: PackWidgetGroup[] = ['alpha', 'beta'].map((id) => ({
  pack_id: id, name: `${id} service`, version: '1.0.0', mode: null, read_only: true, status: 'manifest_ready',
  measured: false, probe: {}, category: 'Apps & Ops', kind: 'integration', widget_count: 1,
  widgets: [{ id: 'overview', title: `${id} overview`, primitive: 'stat-strip' }],
}))
const BETA_LIVE = [{ pack_id: 'beta', status: 'ok', expires_at: '2999-01-01T00:00:00Z' }]

/** Save and reload the doc both ways it persists: this browser's storage and the server dashboard payload. */
function reload(doc: HubWorkspaceDoc) {
  const local = migrateWorkspaceDoc(JSON.parse(JSON.stringify(doc)))!
  const server = decodeWorkspaceFromC1(JSON.parse(JSON.stringify(encodeWorkspaceForC1(doc))))!
  expect(server.integrations).toEqual(local.integrations)
  return server
}

function section(doc: HubWorkspaceDoc, id: 'installed' | 'available') {
  const html = renderToStaticMarkup(
    createElement(HubWorkspaceProvider, {
      initialDoc: doc,
      children: createElement(RightWidgetDrawer, { pageId: 'home', onClose: () => {}, initialPacks: PACKS, initialProbes: BETA_LIVE }),
    }),
  )
  const from = html.indexOf(`data-testid="drawer-integrations-${id}"`)
  const next = id === 'installed' ? html.indexOf('data-testid="drawer-integrations-available"') : html.length
  return html.slice(from, next)
}

describe('installing an integration persists and unlocks its widgets', () => {
  it('starts with only the live-detected integration installed', () => {
    expect(section(DEFAULT_WORKSPACE_DOC, 'installed')).toContain('drawer-add-pack-beta-overview')
    expect(section(DEFAULT_WORKSPACE_DOC, 'installed')).not.toContain('drawer-add-pack-alpha-overview')
    expect(section(DEFAULT_WORKSPACE_DOC, 'available')).toContain('drawer-add-pack-alpha-overview')
    expect(section(DEFAULT_WORKSPACE_DOC, 'available')).toContain('Install &amp; Add Widget')
  })

  it('install then uninstall moves the widgets between sections after a reload', () => {
    const installed = reload(setIntegrationInstalled(DEFAULT_WORKSPACE_DOC, 'alpha', true))
    expect(section(installed, 'installed')).toContain('drawer-add-pack-alpha-overview')
    expect(section(installed, 'available')).not.toContain('drawer-add-pack-alpha-overview')

    const removed = reload(setIntegrationInstalled(installed, 'alpha', false))
    expect(section(removed, 'available')).toContain('drawer-add-pack-alpha-overview')
    expect(section(removed, 'installed')).not.toContain('drawer-add-pack-alpha-overview')
  })

  it('an uninstall wins over live detection', () => {
    const doc = reload(setIntegrationInstalled(DEFAULT_WORKSPACE_DOC, 'beta', false))
    expect(isIntegrationInstalled(doc, { pack_id: 'beta', live: 'live' })).toBe(false)
  })

  it('badges each catalog card and offers the matching toggle', () => {
    const html = renderToStaticMarkup(createElement(PackModsCatalog, { initialPacks: PACKS, initialProbes: BETA_LIVE }))
    expect(html).toMatch(/pack-install-state-beta"[^>]*>Live · Installed</)
    expect(html).toMatch(/pack-install-state-alpha"[^>]*>Available to install</)
    expect(html).toContain('Installed (Uninstall)')
    expect(html).toContain('Install Integration')
  })
})
