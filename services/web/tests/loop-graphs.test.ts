import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { NextRequest } from 'next/server'
import { GET as graphsRoute } from '@/app/api/v1/runs/graphs/route'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { proxy } from '@/proxy'
import { GRAPHS_MAX, graphChoices, graphList, isGraphsGet, listGraphs } from '@/lib/loop-control'
import { StartRun } from '@/components/RunControls'

// Spec 0026: GET /api/v1/runs/graphs and the start form's graph picker. A live loopback mock of loop-engine's
// GET /graphs stands in for loop-engine.
const SECRET = 'oidc-graphs-secret'
const TOKEN = 'loop-engine-graphs-token-0123456789'
const SITE = 'https://hub.example.com'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-loop-graphs-'))
const TOKEN_FILE = path.join(dir, 'token')
writeFileSync(TOKEN_FILE, TOKEN + '\n')
writeFileSync(path.join(dir, 'client-secret'), SECRET)

const NAMES = ['bugfix-reproduce-loop.json', 'deep-research-verify-loop.json', 'high-risk-security-audit-loop.json', 'pr-review-loop.json', 'scheduled-eval-loop.json']
const CATALOG = {
  graphs_dir_configured: true,
  graphs: NAMES.map((name) => ({ name, valid: true, id: name.replace(/\.json$/, '/v1'), description: `What ${name} does.`, node_count: 8, max_rounds: 2 })),
}

type Seen = { method: string; url: string; auth: string | undefined; type: string | undefined; body: string }
let seen: Seen[] = []
let reply: () => { status: number; body?: unknown; raw?: string; headers?: Record<string, string> } = () => ({ status: 200, body: CATALOG })
let server: Server
let BASE = ''

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, type: req.headers['content-type'], body })
      const r = reply()
      res.writeHead(r.status, { 'content-type': 'application/json', ...(r.headers ?? {}) })
      res.end(r.raw ?? JSON.stringify(r.body ?? {}))
    })
  })
  BASE = await new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
})
afterAll(() => { server.closeAllConnections(); server.close() })

const ENV_KEYS = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'LOOP_ENGINE_API_URL', 'LOOP_ENGINE_API_TOKEN_FILE']
function setEnv(on = true) {
  Object.assign(process.env, { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: SITE })
  if (on) Object.assign(process.env, { LOOP_ENGINE_API_URL: BASE, LOOP_ENGINE_API_TOKEN_FILE: TOKEN_FILE })
}
const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey(SECRET, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['/lab-viewers'])
const get = (cookie?: string) => graphsRoute(new Request(SITE + '/api/v1/runs/graphs', { headers: cookie ? { cookie: `hub_session=${cookie}` } : {} }))

beforeEach(() => { seen = []; reply = () => ({ status: 200, body: CATALOG }) })
afterEach(() => { for (const k of ENV_KEYS) delete process.env[k] })

describe('GET /api/v1/runs/graphs (spec 0026)', () => {
  it('answers 503 loop_control_not_configured with no call while loop control is off, whoever asks', async () => {
    setEnv(false)
    for (const cookie of [ADMIN, VIEWER, undefined]) {
      const res = await get(cookie)
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ error: 'loop control is off: LOOP_ENGINE_API_URL is not set', reason: 'loop_control_not_configured' })
    }
    expect(seen).toEqual([])
  })

  it('answers 401 sign_in_required with no call without a valid session', async () => {
    setEnv()
    for (const cookie of [undefined, 'junk']) {
      const res = await get(cookie)
      expect([res.status, (await res.json()).reason]).toEqual([401, 'sign_in_required'])
    }
    expect(seen).toEqual([])
  })

  it('lists all five graphs to a lab-viewers and a lab-admins session, with one bodiless GET carrying the token', async () => {
    setEnv()
    for (const cookie of [VIEWER, ADMIN]) {
      const res = await get(cookie)
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(await res.json()).toEqual({ ok: true, status: 200, result: CATALOG })
    }
    expect(seen).toHaveLength(2)
    for (const s of seen) expect(s).toEqual({ method: 'GET', url: '/graphs', auth: `Bearer ${TOKEN}`, type: undefined, body: '' })
  })

  it('passes on only the named fields, checked, and never the token, URL or a path', async () => {
    setEnv()
    reply = () => ({ status: 200, body: { graphs_dir_configured: true, extra: 'x', graphs: [
      { name: 'ok.json', valid: true, id: 'ok-loop/v1', description: `see ${BASE} with Bearer ${TOKEN}\n`, node_count: 3, max_rounds: 2, path: '/srv/graphs/ok.json' },
      { name: 'bad.json', valid: false, error_codes: ['V01', 'V08', 'not a code'], description: 'hidden' },
      { name: '../escape.json', valid: true }, { name: '/abs/x.json', valid: true }, { name: 'nobool.json' }, 'junk',
      { name: 'odd.json', valid: true, id: 'Not An Id', node_count: -1, max_rounds: 1.5 },
    ] } })
    const body = await (await get(ADMIN)).json()
    expect(body.result).toEqual({ graphs_dir_configured: true, graphs: [
      { name: 'ok.json', valid: true, id: 'ok-loop/v1', description: 'see [redacted] with Bearer [redacted] ', node_count: 3, max_rounds: 2 },
      { name: 'bad.json', valid: false, error_codes: ['V01', 'V08'] },
      { name: 'odd.json', valid: true },
    ] })
    const text = JSON.stringify(body)
    for (const secret of [TOKEN, BASE, TOKEN_FILE, '/srv/graphs']) expect(text).not.toContain(secret)
  })

  it('caps the list and maps a bad shape, a refused token and a redirect to 502 with fixed reasons', async () => {
    expect(graphList({ graphs_dir_configured: true, graphs: Array.from({ length: GRAPHS_MAX + 5 }, (_, i) => ({ name: `g${i}.json`, valid: true })) })!.graphs).toHaveLength(GRAPHS_MAX)
    setEnv()
    const cases: [ReturnType<typeof reply>, string][] = [
      [{ status: 200, body: { graphs: 'all' } }, 'loop_api_bad_response'],
      [{ status: 200, body: { graphs: [] } }, 'loop_api_bad_response'],
      [{ status: 200, raw: 'not json' }, 'loop_api_bad_response'],
      [{ status: 401, body: { error: 'unauthorized' } }, 'loop_api_unauthorized'],
      [{ status: 307, headers: { location: 'http://127.0.0.1:9/graphs' } }, 'loop_api_redirect_refused'],
    ]
    for (const [r, reason] of cases) {
      reply = () => r
      const res = await get(ADMIN)
      expect([res.status, (await res.json()).reason], reason).toEqual([502, reason])
    }
  })

  it('an unconfigured graphs folder is an empty list', async () => {
    setEnv()
    reply = () => ({ status: 200, body: { graphs: [], graphs_dir_configured: false } })
    expect((await (await get(VIEWER)).json()).result).toEqual({ graphs: [], graphs_dir_configured: false })
    expect(await graphChoices(VIEWER)).toEqual([])
  })

  it('graphChoices gives the valid graphs, or null when the list cannot be had', async () => {
    setEnv()
    reply = () => ({ status: 200, body: { graphs_dir_configured: true, graphs: [...CATALOG.graphs, { name: 'broken.json', valid: false, error_codes: ['V05'] }] } })
    expect((await graphChoices(ADMIN))!.map((g) => g.name)).toEqual(NAMES)
    expect(await graphChoices(undefined)).toBeNull()
    reply = () => ({ status: 503, body: { error: 'down' } })
    expect(await graphChoices(ADMIN)).toBeNull()
    expect((await listGraphs(ADMIN, { env: {} })).status).toBe(503)
  })
})

describe('the sign-in proxy and the graph list', () => {
  const at = (method = 'GET') => proxy(new NextRequest(SITE + '/api/v1/runs/graphs', { method }))
  it('lets the GET through to its 503 while loop control is off, and needs a session once it is on', () => {
    setEnv(false)
    expect(at().headers.get('x-middleware-next')).toBe('1')
    expect(isGraphsGet('GET', '/api/v1/runs/graphs')).toBe(true)
    expect(isGraphsGet('POST', '/api/v1/runs/graphs')).toBe(false)
    expect(isGraphsGet('GET', '/api/v1/runs/graphs/x')).toBe(false)
    expect(at('POST').status).toBe(401)
    process.env.LOOP_ENGINE_API_URL = BASE
    expect(at().status).toBe(401)
    expect(seen).toEqual([])
  })
})

describe('the start form picker (spec 0026)', () => {
  const render = (graphs?: Parameters<typeof StartRun>[0]['graphs']) => renderToStaticMarkup(createElement(StartRun, { graphs }))
  it('offers a select of the graphs, the first chosen, with its description shown', () => {
    const html = render(CATALOG.graphs)
    expect(html).toContain('<select name="graph" required="">')
    for (const name of NAMES) expect(html).toContain(`<option value="${name}" title="What ${name} does."`)
    expect(html).toContain('bugfix-reproduce-loop.json (bugfix-reproduce-loop/v1)')
    expect(html).toContain('<p class="muted run-graph-description" aria-live="polite">What bugfix-reproduce-loop.json does.</p>')
    expect(html).not.toContain('placeholder="example.json"')
  })
  it('falls back to typing a file name when the list is empty or unavailable', () => {
    for (const graphs of [[], null, undefined]) {
      const html = render(graphs)
      expect(html).toContain('placeholder="example.json"')
      expect(html).not.toContain('<select')
    }
  })
})
