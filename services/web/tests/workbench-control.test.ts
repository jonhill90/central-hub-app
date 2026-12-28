import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { GET as listAgents, POST as createAgent } from '@/app/api/v1/workbench/agents/route'
import { DELETE as deleteAgent, GET as getAgent, PUT as updateAgent } from '@/app/api/v1/workbench/agents/[agentId]/route'
import { GET as listProviders, POST as createProvider } from '@/app/api/v1/workbench/providers/route'
import { DELETE as deleteProvider, PUT as updateProvider } from '@/app/api/v1/workbench/providers/[providerId]/route'
import { POST as testProvider } from '@/app/api/v1/workbench/providers/[providerId]/test/route'
import { GET as listModels, POST as createModel } from '@/app/api/v1/workbench/models/route'
import { DELETE as deleteModel, PATCH as patchModel } from '@/app/api/v1/workbench/models/[modelId]/route'
import { GET as usage } from '@/app/api/v1/workbench/usage/route'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { proxy } from '@/proxy'
import { WB_REASONS, checkAgent, checkBaseUrl, checkKeyHint, checkProvider, checkSecretRef, isWorkbenchPath } from '@/lib/workbench-control'

// Spec 0035: every rule of the workbench's routes. A live loopback mock of `loop-engine serve` stands in for loop-engine.
const SECRET = 'oidc-test-secret'
const TOKEN = 'loop-engine-test-token-0123456789'
const SITE = 'https://hub.example.com'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const dir = mkdtempSync(path.join(tmpdir(), 'hub-workbench-'))
const TOKEN_FILE = path.join(dir, 'token')
const OIDC_SECRET_FILE = path.join(dir, 'client-secret')
writeFileSync(TOKEN_FILE, TOKEN + '\n')
writeFileSync(OIDC_SECRET_FILE, SECRET)

type Seen = { method: string; url: string; auth: string | undefined; body: unknown }
type Reply = { status: number; body?: unknown }
let seen: Seen[] = []
let reply: (s: Seen) => Reply = () => ({ status: 200, body: {} })
let server: Server
let BASE = ''

const readAll = (req: IncomingMessage) => new Promise<string>((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => ok(d)) })
beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await readAll(req)
    const s: Seen = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null }
    seen.push(s)
    const r = reply(s)
    res.writeHead(r.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(r.body ?? {}))
  })
  BASE = await new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
})
afterAll(() => { server.closeAllConnections(); server.close() })

function setEnv(on = true) {
  process.env.HUB_AUTH = 'oidc'
  process.env.HUB_OIDC_ISSUER = 'https://sso.example.com/realms/lab'
  process.env.HUB_OIDC_CLIENT_SECRET_FILE = OIDC_SECRET_FILE
  process.env.HUB_PUBLIC_URLS = SITE
  delete process.env.LOOP_ENGINE_ADMIN_GROUPS
  if (on) { process.env.LOOP_ENGINE_API_URL = BASE; process.env.LOOP_ENGINE_API_TOKEN_FILE = TOKEN_FILE } else { delete process.env.LOOP_ENGINE_API_URL; delete process.env.LOOP_ENGINE_API_TOKEN_FILE }
}
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: {} }); setEnv() })

const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', username: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])

function req(method: string, p: string, body?: unknown, opts: { cookie?: string | null; headers?: Record<string, string>; raw?: string } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(opts.headers ?? {}) }
  if (body !== undefined || opts.raw !== undefined) headers['content-type'] ??= 'application/json'
  const cookie = opts.cookie === undefined ? ADMIN : opts.cookie
  if (cookie !== null) headers.cookie = `hub_session=${cookie}`
  return new Request(SITE + p, { method, headers, body: opts.raw ?? (body === undefined ? undefined : JSON.stringify(body)) })
}
const params = <K extends string>(k: K, v: string) => ({ params: Promise.resolve({ [k]: v } as Record<K, string>) })
const json = async (r: Response) => ({ status: r.status, body: await r.json() })

const AT = '2026-12-04T12:00:00.000000+00:00'
const AGENT = { agent_id: 'builder', display_name: 'Builder', handle: '@builder', role: '', status: 'idle', owner: 'the owner', soul_md: '', rules: [], skills: [], tools: [], primary_model: null, fallback_model: null, rpm_limit: 30, daily_tokens_limit: 1000000, daily_cost_usd_limit: null, max_delegation_depth: 1, box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false, version: 1, created_at: AT, updated_at: AT }
const PROVIDER = { provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: 'env:ANTHROPIC_API_KEY', key_hint: '••••7Q2f', enabled: true, status: 'connected', latency_ms: 120, last_checked_at: AT, has_secret_ref: true, created_at: AT, updated_at: AT }
const MODEL = { model_id: 'anthropic/claude-opus-5-5', provider_id: 'anthropic', display_name: 'Opus 5.5', context_window: null, capabilities: [], enabled: true, updated_at: AT }

// Every operation, as an admin would send it from the app, and what loop-engine would answer.
const EVERY: { name: string; send: (o?: Parameters<typeof req>[3]) => Promise<Response>; write: boolean }[] = [
  { name: 'agents.list', write: false, send: (o) => listAgents(req('GET', '/api/v1/workbench/agents', undefined, o)) },
  { name: 'agents.create', write: true, send: (o) => createAgent(req('POST', '/api/v1/workbench/agents', { agent_id: 'builder', display_name: 'Builder' }, o)) },
  { name: 'agents.get', write: false, send: (o) => getAgent(req('GET', '/api/v1/workbench/agents/builder', undefined, o), params('agentId', 'builder')) },
  { name: 'agents.update', write: true, send: (o) => updateAgent(req('PUT', '/api/v1/workbench/agents/builder', { status: 'paused', version: 1 }, o), params('agentId', 'builder')) },
  { name: 'agents.delete', write: true, send: (o) => deleteAgent(req('DELETE', '/api/v1/workbench/agents/builder', undefined, o), params('agentId', 'builder')) },
  { name: 'providers.list', write: false, send: (o) => listProviders(req('GET', '/api/v1/workbench/providers', undefined, o)) },
  { name: 'providers.create', write: true, send: (o) => createProvider(req('POST', '/api/v1/workbench/providers', { provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: 'openbao:c1/providers/anthropic', key_hint: '••••7Q2f' }, o)) },
  { name: 'providers.update', write: true, send: (o) => updateProvider(req('PUT', '/api/v1/workbench/providers/anthropic', { enabled: false }, o), params('providerId', 'anthropic')) },
  { name: 'providers.delete', write: true, send: (o) => deleteProvider(req('DELETE', '/api/v1/workbench/providers/anthropic', undefined, o), params('providerId', 'anthropic')) },
  { name: 'providers.test', write: true, send: (o) => testProvider(req('POST', '/api/v1/workbench/providers/anthropic/test', {}, o), params('providerId', 'anthropic')) },
  { name: 'models.list', write: false, send: (o) => listModels(req('GET', '/api/v1/workbench/models', undefined, o)) },
  { name: 'models.create', write: true, send: (o) => createModel(req('POST', '/api/v1/workbench/models', { model_id: 'anthropic/claude-opus-5-5', provider_id: 'anthropic', display_name: 'Opus 5.5' }, o)) },
  { name: 'models.patch', write: true, send: (o) => patchModel(req('PATCH', '/api/v1/workbench/models/anthropic%2Fclaude-opus-5-5', { enabled: false }, o), params('modelId', 'anthropic/claude-opus-5-5')) },
  { name: 'models.delete', write: true, send: (o) => deleteModel(req('DELETE', '/api/v1/workbench/models/m1', undefined, o), params('modelId', 'm1')) },
  { name: 'usage', write: false, send: (o) => usage(req('GET', '/api/v1/workbench/usage', undefined, o)) },
]
const ENGINE: Record<string, [string, string, unknown]> = {
  'agents.list': ['GET', '/workbench/agents', { agents: [AGENT], count: 1 }],
  'agents.create': ['POST', '/workbench/agents', { agent: AGENT }],
  'agents.get': ['GET', '/workbench/agents/builder', { agent: AGENT }],
  'agents.update': ['PUT', '/workbench/agents/builder', { agent: { ...AGENT, status: 'paused', version: 2 } }],
  'agents.delete': ['DELETE', '/workbench/agents/builder', { deleted: true, agent_id: 'builder' }],
  'providers.list': ['GET', '/workbench/providers', { providers: [PROVIDER], count: 1 }],
  'providers.create': ['POST', '/workbench/providers', { provider: PROVIDER }],
  'providers.update': ['PUT', '/workbench/providers/anthropic', { provider: { ...PROVIDER, enabled: false } }],
  'providers.delete': ['DELETE', '/workbench/providers/anthropic', { deleted: true, provider_id: 'anthropic' }],
  'providers.test': ['POST', '/workbench/providers/anthropic/test', { provider_id: 'anthropic', status: 'connected', latency_ms: 88, http_status: 401, reason: null, checked_at: AT }],
  'models.list': ['GET', '/workbench/models', { models: [MODEL], count: 1 }],
  'models.create': ['POST', '/workbench/models', { model: MODEL }],
  'models.patch': ['PATCH', '/workbench/models/anthropic%2Fclaude-opus-5-5', { model: { ...MODEL, enabled: false } }],
  'models.delete': ['DELETE', '/workbench/models/m1', { deleted: true, model_id: 'm1' }],
  'usage': ['GET', '/workbench/usage', { day_start: '2026-12-04T00:00:00.000000+00:00', as_of: AT, calls: 0, tokens_in: 0, tokens_out: 0, tokens_total: 0, cost_usd: null, priced_calls: 0, unpriced_calls: 0, principals: 0, by_principal: [] }],
}

describe('the workbench routes (spec 0035)', () => {
  it('while loop control is off, every one answers 503 loop_control_not_configured with no call, whoever asks', async () => {
    setEnv(false)
    for (const op of EVERY) {
      for (const o of [{}, { cookie: null }, { headers: { origin: 'https://evil.example' } }]) {
        const { status, body } = await json(await op.send(o))
        expect([status, body.reason], op.name).toEqual([503, 'loop_control_not_configured'])
      }
    }
    expect(seen).toEqual([])
  })
  it('an admin reaches loop-engine with the token, the method and the path, and gets its answer kept to the contract', async () => {
    for (const op of EVERY) {
      const [method, upstream, answer] = ENGINE[op.name]
      reply = () => ({ status: op.name.endsWith('create') ? 201 : 200, body: answer })
      seen = []
      const { status, body } = await json(await op.send())
      expect(status, op.name).toBe(op.name.endsWith('create') ? 201 : 200)
      expect(body.ok, op.name).toBe(true)
      expect(body.result, op.name).toEqual(answer)
      expect(seen.map((s) => [s.method, s.url, s.auth]), op.name).toEqual([[method, upstream, `Bearer ${TOKEN}`]])
    }
  })
  it('a viewer may read but not change; signed out is 401; a change from another site is 403; none of them calls', async () => {
    reply = (s) => ({ status: 200, body: ENGINE[EVERY.find((e) => ENGINE[e.name][0] === s.method && ENGINE[e.name][1] === s.url)!.name][2] })
    for (const op of EVERY) {
      seen = []
      const viewer = await json(await op.send({ cookie: VIEWER }))
      if (op.write) {
        expect([viewer.status, viewer.body.reason], op.name).toEqual([403, 'forbidden_admin_required'])
        expect(viewer.body.error).toBe(WB_REASONS.forbidden_admin_required)
        expect(seen, op.name).toEqual([])
      } else {
        expect(viewer.status, op.name).toBe(200)
      }
      seen = []
      expect((await json(await op.send({ cookie: null }))).body.reason, op.name).toBe('sign_in_required')
      expect((await json(await op.send({ cookie: 'junk' }))).status, op.name).toBe(401)
      const cross = await json(await op.send({ headers: { origin: 'https://evil.example' } }))
      const noHeader = await json(await op.send({ headers: { 'x-central-hub-action': '0' } }))
      if (op.write) {
        expect([cross.status, cross.body.reason, noHeader.status], op.name).toEqual([403, 'forbidden_cross_origin', 403])
        expect(seen, op.name).toEqual([])
      }
    }
  })
  it('refuses a bad id, a query or a bad body with 400, naming the field and never the value, before any call', async () => {
    const cases: [string, () => Promise<Response>][] = [
      ['agent id', () => getAgent(req('GET', '/api/v1/workbench/agents/Not%20Ok'), params('agentId', 'Not Ok'))],
      ['query', () => listAgents(req('GET', '/api/v1/workbench/agents?limit=5'))],
      ['unknown field', () => createAgent(req('POST', '/api/v1/workbench/agents', { agent_id: 'b', display_name: 'B', api_key: RAW_KEY }))],
      ['negative limit', () => createAgent(req('POST', '/api/v1/workbench/agents', { agent_id: 'b', display_name: 'B', rpm_limit: -1 }))],
      ['NUL', () => createAgent(req('POST', '/api/v1/workbench/agents', { agent_id: 'b', display_name: 'a\u0000b' }))],
      ['other id', () => updateAgent(req('PUT', '/api/v1/workbench/agents/b', { agent_id: 'c' }), params('agentId', 'b'))],
      ['raw key as secret_ref', () => createProvider(req('POST', '/api/v1/workbench/providers', { provider_id: 'p', display_name: 'P', kind: 'openai', base_url: 'https://api.openai.com', secret_ref: RAW_KEY }))],
      ['raw key as key_hint', () => updateProvider(req('PUT', '/api/v1/workbench/providers/p', { key_hint: RAW_KEY.slice(0, 16) }), params('providerId', 'p'))],
      ['http to a public host', () => createProvider(req('POST', '/api/v1/workbench/providers', { provider_id: 'p', display_name: 'P', kind: 'openai', base_url: 'http://api.openai.com' }))],
      ['metadata address', () => createProvider(req('POST', '/api/v1/workbench/providers', { provider_id: 'p', display_name: 'P', kind: 'openai', base_url: 'https://169.254.169.254' }))],
      ['probe body', () => testProvider(req('POST', '/api/v1/workbench/providers/p/test', { url: 'http://169.254.169.254' }), params('providerId', 'p'))],
      ['patch body', () => patchModel(req('PATCH', '/api/v1/workbench/models/m', { enabled: true, display_name: 'x' }), params('modelId', 'm'))],
      ['model id', () => deleteModel(req('DELETE', '/api/v1/workbench/models/x'), params('modelId', 'has space'))],
      ['not JSON', () => createModel(req('POST', '/api/v1/workbench/models', undefined, { raw: '{' }))],
      ['too big', () => createAgent(req('POST', '/api/v1/workbench/agents', undefined, { raw: JSON.stringify({ agent_id: 'b', display_name: 'B', soul_md: 'x'.repeat(70_000) }) }))],
    ]
    for (const [name, send] of cases) {
      const { status, body } = await json(await send())
      expect([status, body.reason], name).toEqual([400, 'bad_request'])
      expect(JSON.stringify(body), name).not.toContain(RAW_KEY.slice(0, 16))
      expect(JSON.stringify(body), name).not.toContain('169.254')
    }
    expect(seen).toEqual([])
  })
  it('loop-engine\'s refusals are fixed sentences; a field the contract does not name is dropped, and a bad value is a 502', async () => {
    for (const [code, reason] of [[400, 'bad_request'], [404, 'not_found'], [409, 'conflict'], [503, 'loop_api_unavailable'], [500, 'loop_api_error']] as const) {
      reply = () => ({ status: code, body: { error: `refused at ${BASE} with ${TOKEN} and ${RAW_KEY}` } })
      const { status, body } = await json(await getAgent(req('GET', '/api/v1/workbench/agents/builder'), params('agentId', 'builder')))
      expect([status, body.reason, body.error], String(code)).toEqual([code === 500 ? 502 : code, reason, WB_REASONS[reason]])
      expect(JSON.stringify(body)).not.toMatch(new RegExp(`${TOKEN}|127\\.0\\.0\\.1|sk-ant`))
    }
    reply = () => ({ status: 200, body: { agent: { ...AGENT, api_key: RAW_KEY }, debug: { url: BASE } } })
    const dropped = await json(await getAgent(req('GET', '/api/v1/workbench/agents/builder'), params('agentId', 'builder')))
    expect([dropped.status, dropped.body.result]).toEqual([200, { agent: AGENT }])
    for (const answer of [
      { agent: { ...AGENT, rpm_limit: -1 } }, { agent: { ...AGENT, created_at: 'yesterday' } }, { agents: 'x' }, ['x'], { provider: { ...PROVIDER, secret_ref: RAW_KEY } },
      { provider: { ...PROVIDER, secret_ref: 'plain-secret' } }, { provider: { ...PROVIDER, secret_ref: 'env:lower_case' } }, { provider: { ...PROVIDER, key_hint: 'abcdefg' } },
    ]) {
      reply = () => ({ status: 200, body: answer })
      const send = 'provider' in (answer as object) ? () => updateProvider(req('PUT', '/api/v1/workbench/providers/anthropic', { enabled: true }), params('providerId', 'anthropic')) : () => getAgent(req('GET', '/api/v1/workbench/agents/builder'), params('agentId', 'builder'))
      const { status, body } = await json(await send())
      expect([status, body.reason]).toEqual([502, 'loop_api_bad_response'])
      expect(JSON.stringify(body)).not.toContain(RAW_KEY)
    }
    reply = () => ({ status: 200, body: { ...ENGINE['providers.test'][2] as object, pinned_ip: '93.184.216.34', url: 'https://api.anthropic.com/v1/models' } })
    const probe = await json(await testProvider(req('POST', '/api/v1/workbench/providers/anthropic/test', {}), params('providerId', 'anthropic')))
    expect(Object.keys(probe.body.result).sort()).toEqual(['checked_at', 'http_status', 'latency_ms', 'provider_id', 'reason', 'status'])
  })
  it('the sign-in proxy lets every workbench path through while off, and needs a session once on', async () => {
    const at = (p: string, method = 'GET') => proxy(new NextRequest(SITE + p, { method }))
    expect(isWorkbenchPath('/api/v1/workbench/agents')).toBe(true)
    expect(isWorkbenchPath('/api/v1/workbenchx')).toBe(false)
    setEnv(false)
    for (const [p, m] of [['/api/v1/workbench/agents', 'GET'], ['/api/v1/workbench/models/m1', 'DELETE'], ['/api/v1/workbench/usage', 'GET']]) {
      expect(at(p, m).headers.get('x-middleware-next'), p).toBe('1')
    }
    expect(at('/api/v1/catalog').status).toBe(401)
    setEnv(true)
    expect(at('/api/v1/workbench/agents').status).toBe(401)
    expect(at('/api/v1/workbench/models/m1', 'DELETE').status).toBe(401)
  })
})

describe('the workbench\'s checks, restated from loop-engine (spec 0035)', () => {
  it('a secret_ref names where a key is, and a key_hint is masked', () => {
    for (const ok of ['openbao:c1/providers/anthropic', 'env:ANTHROPIC_API_KEY', 'openbao:kv/risk-models', null]) expect(checkSecretRef(ok)).toBe(ok)
    for (const bad of [RAW_KEY, 'env:' + RAW_KEY, 'openbao:c1/sk-abc', 'ghp_' + 'a'.repeat(36), 'Bearer abc', 'openbao:' + 'ab12'.repeat(10), 'env:lower', 'openbao:c1/../x', 'vault:x', '']) {
      expect(() => checkSecretRef(bad), bad.slice(0, 20)).toThrow()
    }
    for (const ok of ['••••7Q2f', '…7Q2f', '****abcd', null]) expect(checkKeyHint(ok)).toBe(ok)
    for (const bad of ['sk-ab12', 'ghp_1', 'Bearer x', '0123456789abcdef', 'abcdefg', '', '•'.repeat(17), 'ab\ncd']) expect(() => checkKeyHint(bad), bad).toThrow()
  })
  it('a base_url is https to a named host, or a local ollama', () => {
    for (const [kind, url] of [['anthropic', 'https://api.anthropic.com'], ['ollama', 'http://127.0.0.1:11434'], ['ollama', 'http://ollama.ai.svc.cluster.local:11434'], [null, 'http://localhost:11434']] as const) {
      expect(checkBaseUrl(kind, url)).toBe(url)
    }
    for (const [kind, url] of [['openai', 'http://api.openai.com'], ['anthropic', 'http://127.0.0.1:1'], ['openai', 'https://localhost'], ['openai', 'https://169.254.169.254'], ['openai', 'https://0x7f.1'], ['openai', 'https://[::1]'], ['openai', 'https://u:p@x.com'], ['openai', 'https://x.com/?k=1'], ['openai', 'https://x.com/#f'], ['openai', 'ftp://x.com'], ['openai', 'https://x.com\\@y'], ['ollama', 'http://ollama.example.com']] as const) {
      expect(() => checkBaseUrl(kind, url), url).toThrow()
    }
  })
  it('an agent\'s and a provider\'s fields are checked one by one, and a change keeps to its own id', () => {
    expect(checkAgent({ agent_id: 'b', display_name: 'B', soul_md: '# S\n\n\tx\r\n', daily_cost_usd_limit: '2.5' }, null)).toEqual({ agent_id: 'b', display_name: 'B', soul_md: '# S\n\n\tx\r\n', daily_cost_usd_limit: '2.5' })
    expect(checkAgent({ agent_id: 'b', status: 'paused', version: 3 }, 'b')).toEqual({ status: 'paused', version: 3 })
    for (const change of [{ rpm_limit: 1.5 }, { rpm_limit: true }, { daily_cost_usd_limit: '1.0000001' }, { daily_cost_usd_limit: -1 }, { max_delegation_depth: 6 }, { rules: ['x\u0007'] }, { handle: 'b' }, { box_gui_vnc: 'yes' }, { version: 0 }]) {
      expect(() => checkAgent({ ...change }, 'b'), JSON.stringify(change)).toThrow()
    }
    expect(() => checkAgent({ agent_id: 'b' }, null)).toThrow()
    expect(checkProvider({ base_url: 'https://api.openai.com/v1' }, 'p')).toEqual({ base_url: 'https://api.openai.com/v1' })
    expect(() => checkProvider({ provider_id: 'q' }, 'p')).toThrow()
  })
})
