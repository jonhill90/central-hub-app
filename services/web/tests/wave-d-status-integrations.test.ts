// @vitest-environment jsdom
// Wave D: the status badge is computed from data responses, and installing an integration unlocks its widgets.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { summarizeControlPipeline } from '@/components/control/NowStrip'
import { PackModsCatalog } from '@/components/PackModsCatalog'
import { HubWorkspaceProvider, useHubWorkspace } from '@/components/studio/HubWorkspaceProvider'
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

const STORE = 'central_hub_workspace_doc_v1'
const UNSAVED = `${STORE}_unsaved`

/** The dashboard route: keeps what a PUT sends, unless told to refuse it. `holdGet` delays the read. */
function dashboardServer() {
  const state = {
    payload: null as Record<string, unknown> | null,
    updatedAt: '2000-01-01T00:00:00Z',
    putStatus: 200 as number | 'throw',
    puts: 0,
    holdGet: null as Promise<void> | null,
  }
  vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      state.puts++
      if (state.putStatus === 'throw') throw new TypeError('network down')
      if (state.putStatus !== 200) return Response.json({ error: 'no workbench store' }, { status: state.putStatus })
      state.payload = JSON.parse(String(init.body)).payload
      state.updatedAt = new Date().toISOString()
      return Response.json({ available: true, ok: true })
    }
    // The answer is what the server held when asked, however late it arrives.
    const dashboard = state.payload ? { payload: state.payload, updated_at: state.updatedAt } : null
    await state.holdGet
    return Response.json({ available: true, result: { dashboard } })
  })
  return state
}

function HomePackWidgets() {
  const { doc } = useHubWorkspace()
  const blocks = doc.pages.find((pg) => pg.id === 'home')!.blocks
  const ids = blocks.filter((b) => b.props.packId).map((b) => `${b.props.packId}:${b.props.widgetId}`)
  return createElement('output', { 'data-testid': 'home-pack-widgets' }, ids.join(','))
}

describe('clicking Install, Uninstall and Install & Add Widget', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    // Node 22+ has its own `localStorage` global that hides the DOM one; use jsdom's.
    vi.stubGlobal('localStorage', (globalThis as unknown as { jsdom: { window: Window } }).jsdom.window.localStorage)
    localStorage.clear()
  })
  afterEach(async () => {
    await unmount()
    vi.unstubAllGlobals()
  })

  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  async function unmount() {
    if (!root) return
    await act(async () => root!.unmount())
    host.remove()
    root = null
  }
  /** A fresh mount is a page reload: only localStorage and the fake server carry over. */
  async function load() {
    await unmount()
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => {
      root!.render(
        createElement(HubWorkspaceProvider, {
          children: [
            createElement(PackModsCatalog, { key: 'catalog', initialPacks: PACKS, initialProbes: BETA_LIVE }),
            createElement(RightWidgetDrawer, { key: 'drawer', pageId: 'home', onClose: () => {}, initialPacks: PACKS, initialProbes: BETA_LIVE }),
            createElement(HomePackWidgets, { key: 'home' }),
          ],
        }),
      )
    })
    await settle()
  }
  const find = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const click = async (id: string) => {
    await act(async () => find(id)!.click())
    await settle()
  }
  const widgets = () => find('home-pack-widgets')!.textContent
  const state = () => find('pack-install-state-alpha')!.textContent
  const inSection = (id: string) => find(`drawer-integrations-${id}`)!.querySelector('[data-testid="drawer-add-pack-alpha-overview"]') !== null
  const warning = () => find('workspace-save-warning')?.textContent ?? null

  it('Install then Uninstall each survive a reload', async () => {
    const server = dashboardServer()
    await load()
    await click('pack-install-alpha')
    await load()
    expect([state(), inSection('installed'), warning()]).toEqual(['Installed', true, null])
    expect(server.payload!.integrations).toEqual({ alpha: true })

    await click('pack-install-alpha')
    await load()
    expect([state(), inSection('available')]).toEqual(['Available to install', true])
    expect(server.payload!.integrations).toEqual({ alpha: false })
    expect(localStorage.getItem(UNSAVED)).toBeNull()
  })

  it.each([
    ['catalog card', 'pack-add-alpha-overview'],
    ['widget drawer', 'drawer-add-pack-alpha-overview'],
  ])('Install & Add Widget on the %s installs, appends the widget, and both survive a reload', async (_where, button) => {
    dashboardServer()
    await load()
    expect(find(button)!.textContent).toContain('Install & Add Widget')
    expect(widgets()).toBe('')
    await click(button)
    expect([state(), widgets()]).toEqual(['Installed', 'alpha:overview'])

    await load()
    expect([state(), widgets()]).toEqual(['Installed', 'alpha:overview'])
    localStorage.clear() // another browser: only the server copy
    await load()
    expect([state(), widgets()]).toEqual(['Installed', 'alpha:overview'])
  })

  it.each([
    ['refused', 503 as const, 'no workbench store'],
    ['unreachable', 'throw' as const, 'could not be reached'],
  ])('a %s save is reported, and the older server copy does not undo the toggle on reload', async (_name, status, why) => {
    const server = dashboardServer()
    await load()
    await click('pack-install-alpha')
    await click('pack-install-alpha') // the server now holds alpha: false
    server.putStatus = status
    await click('pack-install-alpha')
    expect(warning()).toContain(why)
    expect(state()).toBe('Installed')

    await load()
    expect(state()).toBe('Installed')
    expect(warning()).toContain(why)

    server.putStatus = 200
    await load()
    expect([state(), warning()]).toEqual(['Installed', null])
    expect(server.payload!.integrations).toEqual({ alpha: true })
    expect(localStorage.getItem(UNSAVED)).toBeNull()
  })

  it('a server read that arrives after a click does not overwrite it, even once the click is saved', async () => {
    const server = dashboardServer()
    await load()
    await click('pack-install-alpha')
    await click('pack-install-alpha') // the server holds alpha: false
    let release!: () => void
    server.holdGet = new Promise<void>((r) => { release = r })
    await load()
    await click('pack-install-alpha')
    await act(async () => release())
    await settle()
    expect([state(), localStorage.getItem(UNSAVED)]).toEqual(['Installed', null])
    expect(JSON.parse(localStorage.getItem(STORE)!).integrations).toEqual({ alpha: true })
  })

  it('a server copy saved after the unsaved change wins, and says so', async () => {
    const server = dashboardServer()
    await load()
    await click('pack-install-alpha') // the server holds alpha: true
    server.putStatus = 503
    await click('pack-install-alpha') // uninstall, not saved
    server.updatedAt = '2999-01-01T00:00:00Z'
    const puts = server.puts
    await load()
    expect(state()).toBe('Installed')
    expect(warning()).toContain('A newer copy saved on the server replaced')
    expect(server.puts).toBe(puts)
  })
})
