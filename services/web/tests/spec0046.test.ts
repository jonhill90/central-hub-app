import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { GET as listRoute, POST as launchRoute } from '@/app/api/v1/workbench/boxes/route'
import { GET as statusRoute } from '@/app/api/v1/workbench/boxes/status/route'
import { GET as detailRoute } from '@/app/api/v1/workbench/boxes/[boxId]/route'
import { POST as execRoute } from '@/app/api/v1/workbench/boxes/[boxId]/exec/route'
import { POST as stopRoute } from '@/app/api/v1/workbench/boxes/[boxId]/stop/route'
import { POST as executeRoute } from '@/app/api/v1/workbench/connectors/[connectorId]/execute/route'
import { boxOut, checkExec, checkLaunch, checkQuery, maskLine } from '@/lib/box-live'
import { boxModeLabel, mergeEvents, terminalBody, type WbBox, type WbBoxEvent } from '@/lib/boxes'
import { agentOut, checkAgent, checkExecute, executeOut } from '@/lib/workbench-control'
import { buildCoordinationGraph, filterGraph, layoutCoordinationGraph } from '@/lib/coordination-graph'
import { draftBody, toDraft, type WbAgent, type WbConnector, type WorkbenchView } from '@/lib/workbench-catalog'
import { AgentBoxWatch } from '@/components/AgentBoxWatch'
import { ConnectorRunDrawer, canRun, runParams } from '@/components/ConnectorRunAction'
import { ConnectorsTab } from '@/components/ConnectCapabilities'
import { CoordinationGraphView } from '@/components/CoordinationGraphSvg'

// Spec 0046: an agent's live box and its watch feed, a connector bound to an agent and drawn as a real edge, and a
// connector's Run Action. /api/v1/workbench/boxes* and .../connectors/<id>/execute against a loopback mock of
// `loop-engine serve`: admins only (reads too, for boxes), same-origin, checked before any call, rebuilt to the
// contract's fields, never cached, and any key-shaped text masked or refused.
const SECRET = 'oidc-box-test-secret'
const TOKEN = 'loop-engine-box-token-0123456789'
const SITE = 'https://hub.example.com'
const GH_KEY = 'ghp_' + 'G'.repeat(30) + 'spec46'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-box-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
const T = '2026-12-06T12:00:00.000000+00:00'
const BOX_ID = 'bx-0123456789abcdef'

const BOX: WbBox = {
  box_id: BOX_ID, agent_id: 'builder', run_id: null, target: 'c1', k8s_namespace: 'hub-agents', k8s_job_name: 'hub-box-builder-01234567',
  pod_name: 'hub-box-builder-01234567-x7k2p', status: 'running', exit_code: null, command_summary: 'registry.invalid/central-hub/agent-box:unpinned (the image\'s own entrypoint)',
  created_by: 'web:person', dry_run: false, log_lines_read: 2, started_at: T, finished_at: null, created_at: T, updated_at: T,
}
const EVENTS: WbBoxEvent[] = [
  { seq: 1, kind: 'lifecycle', line: 'queued by web:person: agent builder, target c1, namespace hub-agents, Job hub-box-builder-01234567 (live)', created_at: T },
  { seq: 2, kind: 'stdout', line: 'box: starting', created_at: T },
]
const DETAIL = { box: BOX, events: EVENTS, last_seq: 2, more: false, live_enabled: true, refresh_error: null }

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
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: {} }); setEnv() })
afterEach(() => { for (const k of ENV_KEYS) delete process.env[k] })

function req(method: string, url: string, body?: unknown, cookie: string | null = ADMIN, headers: Record<string, string | null> = {}): Request {
  const h: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }
  for (const [k, v] of Object.entries(headers)) { if (v === null) delete h[k]; else h[k] = v }
  if (cookie !== null) h.cookie = `hub_session=${cookie}`
  return new Request(`${SITE}${url}`, { method, headers: h, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) })
}
const json = async (r: Response) => ({ status: r.status, cache: r.headers.get('cache-control'), body: await r.json() as Record<string, unknown> })
const id = (boxId: string) => ({ params: Promise.resolve({ boxId }) })
const conn = (connectorId: string) => ({ params: Promise.resolve({ connectorId }) })

describe('/api/v1/workbench/boxes* (spec 0046)', () => {
  it('reads and launches for an admin, passes the actor and keeps the answer to the contract\'s fields', async () => {
    reply = (s) => s.url === '/workbench/boxes/status' ? { status: 200, body: { live_enabled: true, target: 'c1', target_namespace: 'hub-agents', active_count: 1, max_active: 3, extra: 'x' } }
      : s.method === 'POST' ? { status: 201, body: { ...DETAIL, secret: 'never' } }
        : { status: 200, body: { boxes: [BOX], count: 1, limit: 20, live_enabled: true, active_count: 1, filters: {} } }
    const st = await json(await statusRoute(req('GET', '/api/v1/workbench/boxes/status')))
    expect(st.status).toBe(200)
    expect(st.cache).toContain('no-store')
    // Spec 0058: the three new fields, off or false when loop-engine does not say.
    expect(st.body.result).toEqual({ live_enabled: true, target: 'c1', target_namespace: 'hub-agents', active_count: 1, max_active: 3, tty_transport: 'off', box_tokens_enabled: false, watch_default_enabled: false })
    const list = await json(await listRoute(req('GET', '/api/v1/workbench/boxes?agent_id=builder&limit=20')))
    expect(list.status).toBe(200)
    expect(seen.at(-1)?.url).toBe('/workbench/boxes?agent_id=builder&limit=20')
    const made = await json(await launchRoute(req('POST', '/api/v1/workbench/boxes', { agent_id: 'builder', dry_run: false })))
    expect(made.status).toBe(201)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/workbench/boxes', auth: `Bearer ${TOKEN}`, actor: 'web:person', body: { agent_id: 'builder', dry_run: false } })
    expect(Object.keys(made.body.result as object).sort()).toEqual(['box', 'events', 'last_seq', 'live_enabled', 'more', 'refresh_error'])
  })
  it('is admins only, reads too, a change is from this site, and nothing is called before the checks pass', async () => {
    reply = () => ({ status: 200, body: DETAIL })
    expect((await statusRoute(req('GET', '/api/v1/workbench/boxes/status', undefined, VIEWER))).status).toBe(403)
    expect((await detailRoute(req('GET', `/api/v1/workbench/boxes/${BOX_ID}`, undefined, VIEWER), id(BOX_ID))).status).toBe(403)
    expect((await listRoute(req('GET', '/api/v1/workbench/boxes', undefined, null))).status).toBe(401)
    expect((await launchRoute(req('POST', '/api/v1/workbench/boxes', { agent_id: 'builder' }, ADMIN, { origin: 'https://evil.example' }))).status).toBe(403)
    expect((await execRoute(req('POST', `/api/v1/workbench/boxes/${BOX_ID}/exec`, { command: 'ls' }, ADMIN, { 'x-central-hub-action': null }), id(BOX_ID))).status).toBe(403)
    for (const [r, what] of [
      [await launchRoute(req('POST', '/api/v1/workbench/boxes', { agent_id: 'Builder' })), 'agent_id'],
      [await launchRoute(req('POST', '/api/v1/workbench/boxes', { agent_id: 'builder', image: 'evil' })), 'unknown field'],
      [await detailRoute(req('GET', '/api/v1/workbench/boxes/bx-NOPE'), id('bx-NOPE')), 'box id'],
      [await detailRoute(req('GET', `/api/v1/workbench/boxes/${BOX_ID}?after_seq=-1`), id(BOX_ID)), 'after_seq'],
      [await listRoute(req('GET', '/api/v1/workbench/boxes?colour=red')), 'query'],
      [await execRoute(req('POST', `/api/v1/workbench/boxes/${BOX_ID}/exec`, { command: 'ls; rm -rf /' }), id(BOX_ID)), 'no shell'],
      [await execRoute(req('POST', `/api/v1/workbench/boxes/${BOX_ID}/exec`, { command: 'ls', note: 'x' }), id(BOX_ID)), 'command'],
      [await stopRoute(req('POST', `/api/v1/workbench/boxes/${BOX_ID}/stop`, { force: true }), id(BOX_ID)), '{}'],
    ] as const) {
      const a = await json(r as Response)
      expect(a.status, what).toBe(400)
      expect(String(a.body.error)).toContain(what)
    }
    expect(seen).toEqual([])
    setEnv(false)
    const off = await json(await launchRoute(req('POST', '/api/v1/workbench/boxes', { agent_id: 'builder' })))
    expect([off.status, off.body.reason]).toEqual([503, 'loop_control_not_configured'])
  })
  it('passes on loop-engine\'s known code with the app\'s own sentence, never loop-engine\'s text', async () => {
    reply = () => ({ status: 503, body: { error: 'live boxes are off: serve was started without ... internal host', code: 'boxes_disabled' } })
    const off = await json(await launchRoute(req('POST', '/api/v1/workbench/boxes', { agent_id: 'builder' })))
    expect(off.status).toBe(503)
    expect(off.body.code).toBe('boxes_disabled')
    expect(String(off.body.error)).toContain('a dry run builds the manifests and applies nothing')
    expect(JSON.stringify(off.body)).not.toContain('internal host')
    reply = () => ({ status: 409, body: { error: 'x', code: 'made_up_code' } })
    const other = await json(await execRoute(req('POST', `/api/v1/workbench/boxes/${BOX_ID}/exec`, { command: 'ls' }), id(BOX_ID)))
    expect(other.status).toBe(409)
    expect(other.body.code).toBeUndefined()
  })
  it('follows a box with after_seq, runs a command and stops it; a key-shaped line is masked and a bad answer is 502', async () => {
    reply = (s) => s.url.endsWith('/exec') ? { status: 200, body: { box: BOX, events: [{ seq: 3, kind: 'terminal', line: '$ ls', created_at: T }, { seq: 4, kind: 'stdout', line: `token ${GH_KEY}`, created_at: T }], exit_code: 0, duration_ms: 12 } }
      : { status: 200, body: DETAIL }
    const follow = await json(await detailRoute(req('GET', `/api/v1/workbench/boxes/${BOX_ID}?after_seq=2`), id(BOX_ID)))
    expect(follow.status).toBe(200)
    expect(seen.at(-1)?.url).toBe(`/workbench/boxes/${BOX_ID}?after_seq=2`)
    const ran = await json(await execRoute(req('POST', `/api/v1/workbench/boxes/${BOX_ID}/exec`, { command: 'ls -la /workspace' }), id(BOX_ID)))
    expect(ran.status).toBe(200)
    expect(JSON.stringify(ran.body)).not.toContain(GH_KEY)
    expect(JSON.stringify(ran.body)).toContain('[redacted]')
    expect(seen.at(-1)).toMatchObject({ url: `/workbench/boxes/${BOX_ID}/exec`, body: { command: 'ls -la /workspace' } })
    const stopped = await json(await stopRoute(req('POST', `/api/v1/workbench/boxes/${BOX_ID}/stop`), id(BOX_ID)))
    expect(stopped.status).toBe(200)
    expect(seen.at(-1)).toMatchObject({ url: `/workbench/boxes/${BOX_ID}/stop`, body: {} })
    reply = () => ({ status: 200, body: { ...DETAIL, box: { ...BOX, target: 'mars' } } })
    expect((await detailRoute(req('GET', `/api/v1/workbench/boxes/${BOX_ID}`), id(BOX_ID))).status).toBe(502)
    reply = () => ({ status: 200, body: { ...DETAIL, events: [{ seq: 1, kind: 'debug', line: 'x', created_at: T }] } })
    expect((await detailRoute(req('GET', `/api/v1/workbench/boxes/${BOX_ID}`), id(BOX_ID))).status).toBe(502)
  })
  it('the checks and helpers say what they refuse', () => {
    expect(checkLaunch({ agent_id: 'builder', dry_run: true, run_id: 'run-1' })).toEqual({ agent_id: 'builder', dry_run: true, run_id: 'run-1' })
    expect(() => checkLaunch({ agent_id: 'builder', dry_run: 'yes' })).toThrow()
    expect(checkExec({ note: 'checking' })).toEqual({ note: 'checking' })
    for (const bad of [{ command: '' }, { command: 'a\nb' }, { command: 'echo $(id)' }, { command: 'x'.repeat(501) }, {}]) expect(() => checkExec(bad)).toThrow()
    expect(checkQuery('detail', new URLSearchParams('after_seq=5&limit=100'))).toBe('?after_seq=5&limit=100')
    expect(() => checkQuery('list', new URLSearchParams('status=done'))).toThrow()
    expect(boxOut({ ...BOX, extra: 1 })).toEqual(BOX)
    expect(boxOut({ ...BOX, exit_code: 300 })).toBeNull()
    expect(maskLine(`Bearer ${'a'.repeat(30)} and ${GH_KEY}`)).toBe('[redacted] and [redacted]')
    expect(terminalBody('  ls -la ')).toEqual({ command: 'ls -la' })
    expect(terminalBody('# looked at the log')).toEqual({ note: 'looked at the log' })
    expect(terminalBody('#')).toHaveProperty('error')
    expect(mergeEvents(EVENTS, [EVENTS[1], { seq: 3, kind: 'stderr', line: 'x', created_at: T }]).map((e) => e.seq)).toEqual([1, 2, 3])
    expect(boxModeLabel({ live_enabled: false, target: 'c1', target_namespace: 'hub-agents', active_count: 0, max_active: 3 })).toBe('Manifest preview mode · dry-run launch available')
    expect(boxModeLabel({ live_enabled: true, target: 'c1', target_namespace: 'hub-agents', active_count: 1, max_active: 3 })).toBe('Live K8s boxes enabled · c1 · hub-agents · 1/3 active')
  })
})

const AGENT: WbAgent = {
  agent_id: 'builder', display_name: 'Builder', handle: '@builder', role: 'Builds specs', status: 'idle', owner: 'the owner', soul_md: '', rules: [],
  skills: ['tdd'], tools: ['hub_orient'], primary_model: null, fallback_model: null, rpm_limit: 30, daily_tokens_limit: 1000, daily_cost_usd_limit: null,
  max_delegation_depth: 1, box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false, version: 2, created_at: T, updated_at: T, connector_ids: ['github', 'notes'],
}
const CONNECTOR = (id: string, kind: WbConnector['kind'], name: string): WbConnector => ({
  id, name, kind, endpoint_url: 'https://api.github.com', access_mode: 'read_only', secret_ref: `vault:connectors/${id}`, key_hint: '••••c46',
  enabled: true, notes: '', status: 'connected', last_latency_ms: 80, last_checked_at: T, has_secret_ref: true, version: 1, updated_at: T, secret_status: 'ready',
})
const CONNECTORS = [CONNECTOR('github', 'git_forge', 'GitHub'), CONNECTOR('notes', 'obsidian', 'Obsidian vault'), CONNECTOR('grafana', 'grafana', 'Grafana')]

describe('connectors bound to agents and drawn as edges (spec 0046)', () => {
  it('an agent carries its connector_ids through the rules, the draft and the answer', () => {
    expect(checkAgent({ connector_ids: ['github', 'notes'] }, 'builder')).toEqual({ connector_ids: ['github', 'notes'] })
    for (const bad of [['github', 'github'], ['Bad'], 'github', Array.from({ length: 33 }, (_, i) => `c${i}`)]) expect(() => checkAgent({ connector_ids: bad }, 'builder')).toThrow()
    expect(agentOut(AGENT)?.connector_ids).toEqual(['github', 'notes'])
    const { connector_ids: _, ...before } = AGENT
    expect(agentOut(before)).not.toHaveProperty('connector_ids') // a loop-engine before 0046
    expect(agentOut({ ...AGENT, connector_ids: ['Nope'] })).toBeNull()
    const body = draftBody(toDraft(AGENT), 2)
    expect('body' in body && body.body.connector_ids).toEqual(['github', 'notes'])
  })
  it('the coordination graph draws a real Agent -> Connector edge for each binding, and an unsaved one as a warning', () => {
    const g = buildCoordinationGraph({ agents: [AGENT, { ...AGENT, agent_id: 'reviewer', display_name: 'Reviewer', connector_ids: ['github', 'jira'] }], connectors: CONNECTORS })
    const bound = g.edges.filter((e) => e.kinds.includes('bound')).map((e) => `${e.from} ${e.to}`)
    expect(bound).toEqual(['agent:builder connector:github', 'agent:builder connector:notes', 'agent:reviewer connector:github', 'agent:reviewer connector:jira'])
    expect(g.counts.bindings).toBe(4)
    expect(g.edges.find((e) => e.to === 'connector:github')?.label).toBe('bound connector')
    expect(g.nodes.find((n) => n.id === 'connector:github')?.agents).toEqual(['builder', 'reviewer'])
    expect(g.nodes.find((n) => n.id === 'connector:grafana')?.agents).toEqual([])
    expect(g.nodes.find((n) => n.id === 'connector:jira')).toMatchObject({ warn: true, sub: 'connector · not saved' })
    const caps = filterGraph(g, 'capabilities')
    expect(caps.edges.filter((e) => e.kinds.includes('bound'))).toHaveLength(4)
    const l = layoutCoordinationGraph(caps)
    const edge = l.edges.find((e) => e.id === 'agent:builder>connector:github')
    expect(edge?.path).toMatch(/^M\d+(\.\d)?,[\d.]+ C/)
    expect(l.nodes.find((n) => n.id === 'connector:github')?.col).toBe(1)
  })
  it('the graph view draws the bound edges and the inspector lists the agent\'s connectors', () => {
    const view: WorkbenchView = { state: 'on', canWrite: true, agents: [AGENT], providers: [], models: [], usage: null, connectors: CONNECTORS, notes: {} }
    const html = renderToStaticMarkup(createElement(CoordinationGraphView, { view, agents: [AGENT], work: { tasks: [], events: [], eventsFrom: 0, note: null }, initialSelected: 'agent:builder', onEdit: () => undefined }))
    expect(html.match(/class="cg-edge k-bound/g)).toHaveLength(2)
    expect(html).toContain('(<b>2</b> bound)')
    expect(html).toContain('bound connector (the agent&#x27;s connector_ids)')
    expect(html).toContain('>GitHub</button> <span class="muted">Git forge · Read-only</span>')
    expect(html).not.toContain('binds no connector to one agent')
  })
})

describe('a connector\'s Run Action (spec 0046)', () => {
  const RESULT = { connector_id: 'github', kind: 'git_forge', action: 'list_prs', status: 'ok', http_status: 200, latency_ms: 42, reason: null, truncated: false,
    data: { items: [{ number: 51, title: 'feat: spec 0045', state: 'open', draft: false, user: 'jon', head_ref: 'feat/x', base_ref: 'main' }], count: 1 } }
  it('runs for an admin from this site, and refuses a viewer, a stranger, a bad action and a climbing path before any call', async () => {
    reply = () => ({ status: 200, body: RESULT })
    const ran = await json(await executeRoute(req('POST', '/api/v1/workbench/connectors/github/execute', { action: 'list_prs', params: { owner: 'octo', repo: 'hello', limit: 5 } }), conn('github')))
    expect(ran.status).toBe(200)
    expect(ran.cache).toContain('no-store')
    expect(ran.body.result).toEqual(RESULT)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/workbench/connectors/github/execute', actor: 'web:person', body: { action: 'list_prs', params: { owner: 'octo', repo: 'hello', limit: 5 } } })
    seen = []
    expect((await executeRoute(req('POST', '/api/v1/workbench/connectors/github/execute', { action: 'list_prs' }, VIEWER), conn('github'))).status).toBe(403)
    expect((await executeRoute(req('POST', '/api/v1/workbench/connectors/github/execute', { action: 'list_prs' }, ADMIN, { origin: 'https://evil.example' }), conn('github'))).status).toBe(403)
    for (const body of [{ action: 'drop_repo' }, { action: 'read_note', params: { path: '../secrets.md' } }, { action: 'read_note', params: { path: '/etc/passwd' } },
      { action: 'list_prs', params: { url: 'https://example.com' } }, { action: 'list_prs', extra: 1 }]) {
      expect((await executeRoute(req('POST', '/api/v1/workbench/connectors/github/execute', body), conn('github'))).status, JSON.stringify(body)).toBe(400)
    }
    expect(seen).toEqual([])
  })
  it('an answer still holding a key, or outside the contract, is 502; loop-engine\'s refusal code keeps the app\'s sentence', async () => {
    reply = () => ({ status: 200, body: { ...RESULT, data: { items: [{ title: `leaked ${GH_KEY}` }] } } })
    const leaked = await json(await executeRoute(req('POST', '/api/v1/workbench/connectors/github/execute', { action: 'list_prs', params: {} }), conn('github')))
    expect(leaked.status).toBe(502)
    expect(JSON.stringify(leaked.body)).not.toContain(GH_KEY)
    reply = () => ({ status: 200, body: { ...RESULT, status: 'great' } })
    expect((await executeRoute(req('POST', '/api/v1/workbench/connectors/github/execute', { action: 'list_prs' }), conn('github'))).status).toBe(502)
    reply = () => ({ status: 403, body: { error: 'the connector host 192.168.1.20 is private', code: 'ssrf_blocked' } })
    const ssrf = await json(await executeRoute(req('POST', '/api/v1/workbench/connectors/github/execute', { action: 'repo_info' }), conn('github')))
    expect([ssrf.status, ssrf.body.code]).toEqual([403, 'ssrf_blocked'])
    expect(JSON.stringify(ssrf.body)).not.toContain('192.168')
    expect(checkExecute({ action: 'search_notes', params: { query: 'hub', limit: 3 } })).toEqual({ action: 'search_notes', params: { query: 'hub', limit: 3 } })
    expect(executeOut({ ...RESULT, extra: 1 })).toEqual(RESULT)
  })
  it('the GitHub and Obsidian cards offer Run Action to an admin, and the drawer renders its form', () => {
    // Spec 0059: Grafana has read actions too now (health, list_dashboards, list_alerts).
    expect(CONNECTORS.map(canRun)).toEqual([true, true, true])
    const view: WorkbenchView = { state: 'on', canWrite: true, agents: [], providers: [], models: [], usage: null, connectors: CONNECTORS, notes: {} }
    const html = renderToStaticMarkup(createElement(ConnectorsTab, { view }))
    expect(html.match(/Run Action<\/button>/g)).toHaveLength(3)
    const drawer = renderToStaticMarkup(createElement(ConnectorRunDrawer, { connector: CONNECTORS[1], onClose: () => undefined }))
    expect(drawer).toContain('Run Action · Obsidian vault')
    expect(drawer).toContain('<option value="search_notes" selected="">Search notes (search_notes)</option>')
    expect(drawer).not.toContain('append_note')
    expect(runParams(['owner', 'repo', 'state', 'limit', 'ref'], { owner: 'octo', repo: 'hello', state: 'open', limit: '5', ref: '' })).toEqual({ owner: 'octo', repo: 'hello', state: 'open', limit: 5 })
    expect(runParams(['path'], { path: '' })).toEqual({ path: '' })
  })
})

describe('the Box tab\'s Live Box & Watch (spec 0046)', () => {
  it('an admin gets the status bar, Launch Box and the feed; a viewer is told it is an admin\'s', () => {
    const admin = renderToStaticMarkup(createElement(AgentBoxWatch, { agent: AGENT, canWrite: true }))
    expect(admin).toContain('Live Box &amp; Watch')
    expect(admin).toContain('Launch Box')
    expect(admin).toContain('Select a box, or launch one')
    const viewer = renderToStaticMarkup(createElement(AgentBoxWatch, { agent: AGENT, canWrite: false }))
    expect(viewer).toContain('an admin&#x27;s')
    expect(viewer).not.toContain('Launch Box')
  })
})
