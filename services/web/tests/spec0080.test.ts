// Spec 0080: the web app's half. (1) The cloudflare connector's endpoint pinned here as loop-engine pins it, so /connect
// refuses a wrong one in the form, before the key or the connector is sent. (2) /api/v1/studio/dashboards*, /studio's
// dashboards kept by loop-engine: off answers {available: false} with no call, reads for any signed-in caller, saves and
// deletes for an admin from this site with X-Central-Hub-Actor, a 256 KiB cap and nothing shaped like a key. (3) The
// studio's sync chip: "Saved to c1" or "Local browser only".
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { CONNECTOR_TEMPLATES, PINNED_CONNECTOR_ENDPOINTS, pinnedEndpoint, pinnedEndpointProblem } from '@/lib/workbench-catalog'
import { checkConnector, checkEndpointUrl } from '@/lib/workbench-control'
import { LOCAL_ONLY, STUDIO_DASHBOARD_ID, SYNC_LABELS, afterLoad, dashboardPath, initialSync } from '@/lib/studio-dashboards'
import { checkPut, dashboardOut, studioSync } from '@/lib/studio-dashboards-control'
import { defaultWorkspace } from '@/lib/studio'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { systemsMapModel } from '@/lib/systems-map'
import { DashboardStudio, type StudioData } from '@/components/DashboardStudio'
import { GET as listRoute } from '@/app/api/v1/studio/dashboards/route'
import { DELETE as deleteRoute, GET as getRoute, PUT as putRoute } from '@/app/api/v1/studio/dashboards/[dashboardId]/route'

const jar = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) }),
}))
const { default: StudioPage } = await import('@/app/studio/page')

const CF = 'https://api.cloudflare.com/client/v4'
const why = (f: () => unknown) => { try { f(); return '' } catch (e) { return String((e as { detail?: string }).detail) } }

// --- 1. the cloudflare endpoint, pinned in the browser's form and the route -------------------------------------------------

describe('the cloudflare connector\'s endpoint is pinned on the web too (spec 0080)', () => {
  it('restates loop-engine\'s pin, and the quick-connect template is on it', () => {
    expect(PINNED_CONNECTOR_ENDPOINTS).toEqual({ cloudflare: CF })
    expect(CONNECTOR_TEMPLATES.find((t) => t.kind === 'cloudflare')!.endpoint).toBe(CF)
  })

  it('takes the endpoint with or without a trailing slash, the default port or the bare host, and stores it as pinned', () => {
    for (const u of [CF, `${CF}/`, 'https://api.cloudflare.com:443/client/v4', 'https://API.cloudflare.com/client/v4', 'https://api.cloudflare.com', ` ${CF} `]) {
      expect(pinnedEndpoint('cloudflare', u), u).toBe(CF)
      expect(pinnedEndpointProblem('cloudflare', u), u).toBeNull()
    }
    expect(checkEndpointUrl(`${CF}/`, 'vault:connectors/cloudflare', {}, 'cloudflare')).toBe(CF)
  })

  it('refuses any other host, scheme, port, path, user, query or look-alike in the form, before anything is sent', () => {
    for (const u of [
      'https://api.cloudflare.com.evil.example/client/v4', 'https://evil.example/client/v4', 'http://api.cloudflare.com/client/v4',
      'https://api.cloudflare.com:8443/client/v4', 'https://api.cloudflare.com/client/v5', 'https://api.cloudflare.com/client/v4/zones',
      'https://user:pw@api.cloudflare.com/client/v4', `${CF}?x=1`, `${CF}#f`, 'https://dash.cloudflare.com/client/v4', 'not a url',
    ]) {
      expect(pinnedEndpoint('cloudflare', u), u).toBeNull()
      expect(pinnedEndpointProblem('cloudflare', u), u).toContain(`endpoint is ${CF}`)
    }
  })

  it('leaves every other kind to the general rules', () => {
    expect(pinnedEndpoint('grafana', 'https://grafana.example.com')).toBeUndefined()
    expect(pinnedEndpointProblem('grafana', 'https://grafana.example.com')).toBeNull()
    expect(checkEndpointUrl('https://grafana.example.com/', null, {}, 'grafana')).toBe('https://grafana.example.com/')
  })

  it('the route\'s check refuses a wrong cloudflare endpoint with loop-engine\'s sentence, never the URL', () => {
    const body = { id: 'cloudflare', name: 'Cloudflare', kind: 'cloudflare', endpoint_url: 'https://api.cloudflare.com.evil.example/client/v4', secret_ref: 'vault:connectors/cloudflare' }
    const said = why(() => checkConnector(body, null))
    expect(said).toBe(`a cloudflare connector's endpoint_url is ${CF}: its key goes nowhere else`)
    expect(said).not.toContain('evil')
    expect(checkConnector({ ...body, endpoint_url: `${CF}/` }, null).endpoint_url).toBe(CF)
  })

  it('/connect\'s form asks the pin before it saves a key to the vault or sends the connector', () => {
    const src = readFileSync('src/components/ConnectCapabilities.tsx', 'utf8')
    const save = src.slice(src.indexOf('async function save('))
    const check = save.indexOf('pinnedEndpointProblem(f.kind, f.endpoint_url)')
    expect(check).toBeGreaterThan(0)
    expect(check).toBeLessThan(save.indexOf('SECRETS_API'))
    expect(check).toBeLessThan(save.indexOf('setBusy(true)'))
  })
})

// --- 2. /api/v1/studio/dashboards* -------------------------------------------------------------------------------------------

const SECRET = 'oidc-spec0080-secret'
const TOKEN = 'loop-engine-spec0080-token-0123456789'
const SITE = 'https://hub.example.com'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-0080-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[], name = 'person') => seal({ sub: 'u1', name, groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
const T = '2026-12-08T09:00:00.000000+00:00'
const WS = { ...defaultWorkspace() } as unknown as Record<string, unknown>
const ROW = { id: 'main', name: 'Studio workspace', payload: WS, updated_by: 'web:person', created_at: T, updated_at: T }

type Seen = { method: string; url: string; auth: string | undefined; actor: string | undefined; body: unknown }
let seen: Seen[] = []
let reply: (s: Seen) => { status: number; body: unknown } = () => ({ status: 200, body: {} })
let server: Server
let BASE = ''
const readAll = (req: IncomingMessage) => new Promise<string>((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => ok(d)) })
beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await readAll(req)
    const s = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, actor: req.headers['x-central-hub-actor'] as string | undefined, body: raw ? JSON.parse(raw) : null }
    seen.push(s)
    const r = reply(s)
    res.writeHead(r.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(r.body))
  })
  BASE = await new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
})
afterAll(() => { server.closeAllConnections(); server.close() })
const ENV_KEYS = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'LOOP_ENGINE_API_URL', 'LOOP_ENGINE_API_TOKEN_FILE', 'LOOP_ENGINE_ADMIN_GROUPS']
function setEnv(on = true) {
  Object.assign(process.env, { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: SITE })
  if (on) Object.assign(process.env, { LOOP_ENGINE_API_URL: BASE, LOOP_ENGINE_API_TOKEN_FILE: path.join(dir, 'token') })
  else { delete process.env.LOOP_ENGINE_API_URL; delete process.env.LOOP_ENGINE_API_TOKEN_FILE }
}
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: {} }); jar.value = undefined })
afterEach(() => { for (const k of ENV_KEYS) delete process.env[k] })

function req(method: string, url: string, body?: unknown, cookie: string | null = ADMIN, headers: Record<string, string | null> = {}): Request {
  const h: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }
  for (const [k, v] of Object.entries(headers)) { if (v === null) delete h[k]; else h[k] = v }
  if (cookie !== null) h.cookie = `hub_session=${cookie}`
  return new Request(`${SITE}${url}`, { method, headers: h, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) })
}
const json = async (r: Response) => ({ status: r.status, cache: r.headers.get('cache-control'), body: await r.json() as Record<string, unknown> })
const id = (dashboardId: string) => ({ params: Promise.resolve({ dashboardId }) })
const API = '/api/v1/studio/dashboards'

describe('/api/v1/studio/dashboards* (spec 0080)', () => {
  it('answers available false with an empty list, and no call, while loop control is off; a change is 503', async () => {
    setEnv(false)
    const list = await json(await listRoute(req('GET', API)))
    expect(list).toMatchObject({ status: 200, cache: 'no-store', body: { available: false, reason: 'loop_control_not_configured', dashboards: [] } })
    expect((await json(await getRoute(req('GET', `${API}/main`), id('main')))).body).toEqual({ available: false, reason: 'loop_control_not_configured', dashboard: null })
    const put = await json(await putRoute(req('PUT', `${API}/main`, { name: 'x', payload: WS }), id('main')))
    expect([put.status, put.body.reason]).toEqual([503, 'loop_control_not_configured'])
    expect(seen).toHaveLength(0)
  })

  it('lists and reads for any signed-in caller, and saves and deletes for an admin with the actor', async () => {
    setEnv()
    reply = (s) => s.method === 'GET' && s.url === '/workbench/studio/dashboards'
      ? { status: 200, body: { dashboards: [{ id: 'main', name: 'Studio workspace', updated_by: 'web:person', created_at: T, updated_at: T, payload_chars: 1234, extra: 'never' }], count: 1 } }
      : s.method === 'DELETE' ? { status: 200, body: { deleted: true, id: 'main' } }
        : { status: s.method === 'PUT' ? 201 : 200, body: { dashboard: { ...ROW, extra: 'never' } } }
    const list = await json(await listRoute(req('GET', API, undefined, VIEWER)))
    expect(list.status).toBe(200)
    expect(list.body.result).toEqual({ dashboards: [{ id: 'main', name: 'Studio workspace', updated_by: 'web:person', created_at: T, updated_at: T, payload_chars: 1234 }], count: 1 })
    expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/workbench/studio/dashboards', auth: `Bearer ${TOKEN}`, actor: undefined })
    const one = await json(await getRoute(req('GET', `${API}/main`, undefined, VIEWER), id('main')))
    expect(one.body.result).toEqual({ dashboard: ROW })
    const put = await json(await putRoute(req('PUT', `${API}/main`, { name: 'Studio workspace', payload: WS }), id('main')))
    expect([put.status, put.body.available, put.body.ok]).toEqual([201, true, true])
    expect(seen.at(-1)).toMatchObject({ method: 'PUT', url: '/workbench/studio/dashboards/main', actor: 'web:person', body: { name: 'Studio workspace', payload: WS } })
    const gone = await json(await deleteRoute(req('DELETE', `${API}/main`), id('main')))
    expect(gone.body.result).toEqual({ deleted: true, id: 'main' })
    expect(seen.at(-1)).toMatchObject({ method: 'DELETE', actor: 'web:person' })
  })

  it('refuses a viewer\'s save, a stranger, another site, a bad id and a query, with no call', async () => {
    setEnv()
    const body = { name: 'x', payload: WS }
    expect((await putRoute(req('PUT', `${API}/main`, body, VIEWER), id('main'))).status).toBe(403)
    expect((await deleteRoute(req('DELETE', `${API}/main`, undefined, VIEWER), id('main'))).status).toBe(403)
    expect((await listRoute(req('GET', API, undefined, null))).status).toBe(401)
    expect((await putRoute(req('PUT', `${API}/main`, body, ADMIN, { origin: 'https://evil.example' }), id('main'))).status).toBe(403)
    expect((await putRoute(req('PUT', `${API}/main`, body, ADMIN, { 'x-central-hub-action': null }), id('main'))).status).toBe(403)
    expect((await getRoute(req('GET', `${API}/Bad%20Id`), id('Bad Id'))).status).toBe(400)
    expect((await listRoute(req('GET', `${API}?limit=1`))).status).toBe(400)
    expect(seen).toHaveLength(0)
  })

  it('refuses a payload over 256 KiB, the wrong shape or anything shaped like a key, never echoing it, with no call', async () => {
    setEnv()
    const key = 'ghp_' + 'Q'.repeat(36)
    const withPrompt = (prompt: string) => ({ version: 2, active: 'page-1', pages: [{ id: 'page-1', name: 'p', cards: [{ id: 'c', widget: 'prompt', prompt }] }] })
    for (const [b, words] of [
      [{ name: 'x', payload: withPrompt(`deploy with ${key}`) }, 'no key'],
      [{ name: 'x', payload: { ...withPrompt('ok'), [key]: 1 } }, 'no key'],
      [{ name: key, payload: WS }, 'looks like a key'],
      [{ name: 'x', payload: withPrompt('é '.repeat(140_000)) }, 'at most'],
      [{ name: 'x', payload: { pages: [] } }, '1 to 12 pages'],
      [{ name: 'x', payload: { pages: [{ cards: Array(41).fill({}) }] } }, 'at most 40 cards'],
      [{ name: 'x', payload: WS, extra: 1 }, 'only name and payload'],
      [{ name: '  ', payload: WS }, 'not only spaces'],
    ] as const) {
      const r = await json(await putRoute(req('PUT', `${API}/main`, b), id('main')))
      expect(r.status, words).toBe(400)
      expect(String(r.body.error), words).toContain(words)
      expect(JSON.stringify(r.body)).not.toContain(key)
    }
    expect(seen).toHaveLength(0)
  })

  it('passes loop-engine\'s 404 on as its own sentence, and never a row with a key or the wrong shape', async () => {
    setEnv()
    reply = () => ({ status: 404, body: { error: 'no such dashboard at /srv/x' } })
    const r = await json(await getRoute(req('GET', `${API}/main`), id('main')))
    expect([r.status, r.body.reason, r.body.error]).toEqual([404, 'not_found', 'no such dashboard'])
    expect(dashboardOut({ ...ROW, payload: { pages: [{ cards: [{ prompt: 'sk-ant-' + 'k'.repeat(40) }] }] } })).toBeNull()
    expect(dashboardOut({ ...ROW, updated_by: 'bad actor' })).toBeNull()
    reply = () => ({ status: 200, body: { dashboard: { ...ROW, payload: 'not an object' } } })
    expect((await getRoute(req('GET', `${API}/main`), id('main'))).status).toBe(502)
    expect(checkPut({ name: 'Studio workspace', payload: WS })).toEqual({ name: 'Studio workspace', payload: WS })
  })
})

// --- 3. the studio's sync chip ------------------------------------------------------------------------------------------------

const DATA: StudioData = {
  now: Date.parse(T), poll: false, events: [], asksKnown: false,
  map: systemsMapModel(BUNDLED_GRAPHS, { graphs: 19, source: 'bundled', tools: 37, facts: null, notes: null }),
  kpis: [], graphs: 19, facts: null, notebook: { connected: false, reason: 'the notebook is not connected' },
  c4: { mcpTools: 37, mcpAdminTools: 14, loopGraphs: 19 }, topologies: [...BUNDLED_GRAPHS], spend: { spent: null, cap: null, known: false },
}
const chip = (h: string) => h.match(/data-testid="studio-sync"[^>]*>([^<]*)</)?.[1]

describe('/studio says where its pages are kept (spec 0080)', () => {
  it('names the indicator\'s words, and the one dashboard the studio keeps', () => {
    expect(SYNC_LABELS.saved).toBe('Saved to c1')
    expect(SYNC_LABELS.local).toBe('Local browser only')
    expect(dashboardPath(STUDIO_DASHBOARD_ID)).toBe('/api/v1/studio/dashboards/main')
    expect([initialSync(LOCAL_ONLY), initialSync({ server: true, canWrite: true })]).toEqual(['local', 'loading'])
  })

  it('opens local-only with loop control off, and loading from c1 with it on and a sign-in', () => {
    const local = renderToStaticMarkup(createElement(DashboardStudio, { data: DATA }))
    expect(chip(local)).toBe('Local browser only')
    expect(local).toContain('data-sync="local"')
    const server = renderToStaticMarkup(createElement(DashboardStudio, { data: DATA, sync: { server: true, canWrite: true } }))
    expect(chip(server)).toBe('Loading from c1…')
    // A test's own workspace is never read from or saved to the server.
    const pinned = renderToStaticMarkup(createElement(DashboardStudio, { data: DATA, sync: { server: true, canWrite: true }, initialWorkspace: defaultWorkspace() }))
    expect(chip(pinned)).toBe('Local browser only')
  })

  it('settles on saved, read-only, local or error by what the first read answered', () => {
    expect(afterLoad({ ok: true }, true)).toBe('saved')
    expect(afterLoad({ ok: true }, false)).toBe('read_only')
    expect(afterLoad({ ok: false, status: 404, reason: 'not_found' }, true)).toBe('saved') // the next change creates it
    expect(afterLoad({ ok: false, status: 404, reason: 'not_found' }, false)).toBe('local')
    expect(afterLoad({ ok: false, status: 200, reason: 'loop_control_not_configured' }, true)).toBe('local')
    expect(afterLoad({ ok: false, status: 502, reason: 'loop_api_unreachable' }, true)).toBe('error')
    expect(SYNC_LABELS.error).toContain('kept in this browser')
  })

  it('the page offers the server only with loop control on and a sign-in, and saving only to an admin, with no call', async () => {
    expect(studioSync(ADMIN, { env: {} })).toEqual({ server: false, canWrite: false })
    setEnv()
    expect(studioSync(undefined)).toEqual({ server: false, canWrite: false })
    expect(studioSync(VIEWER)).toEqual({ server: true, canWrite: false })
    expect(studioSync(ADMIN)).toEqual({ server: true, canWrite: true })
    jar.value = ADMIN
    const h = renderToStaticMarkup(await StudioPage())
    expect(chip(h)).toBe('Loading from c1…')
    expect(seen.filter((s) => s.url.startsWith('/workbench/studio'))).toHaveLength(0)
    setEnv(false)
    expect(chip(renderToStaticMarkup(await StudioPage()))).toBe('Local browser only')
  })
})
