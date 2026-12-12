import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { POST as chat } from '@/app/api/v1/workbench/chat/route'
import { CHAT_CODES, CHAT_TIMEOUT_MS, checkChat, chatOut, workbenchChat } from '@/lib/workbench-chat'
import { LOCAL_KINDS, PROVIDER_SECRET_STATUSES, SECRET_STATUSES, WB_REASONS, checkBaseUrl, checkModel, isWorkbenchPath, loadWorkbench, modelOut, providerOut } from '@/lib/workbench-control'
import {
  CHAT_STARTERS, PROVIDER_SLOTS, SECRET_STATUS_LABELS, ceiling, chatHistory, chatModels, priceText, readiness, receipt,
  type ChatMessage, type WbAgent, type WbModel, type WbProvider, type WorkbenchView,
} from '@/lib/workbench-catalog'
import { ChatWorkspaceClient } from '@/components/ChatWorkspaceClient'
import { AgentsStudioClient } from '@/components/AgentsStudioClient'
import { ConnectClient } from '@/components/ConnectClient'
import { WORKSPACES } from '@/components/CommandCenter'

// Spec 0038: /api/v1/workbench/chat and the /chat workspace. A live loopback mock of `loop-engine serve` stands in for
// loop-engine; the pages render on the server.
const jar = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) }) }))
const { default: ChatPage } = await import('@/app/chat/page')

const SECRET = 'oidc-chat-test-secret'
const TOKEN = 'loop-engine-chat-token-0123456789'
const SITE = 'https://hub.example.com'
const KEY = 'demo-provider-key-7Q2f'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const dir = mkdtempSync(path.join(tmpdir(), 'hub-chat-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
const T = '2026-12-05T09:00:00.000000Z'

type Seen = { method: string; url: string; auth: string | undefined; body: unknown }
let seen: Seen[] = []
let reply: (s: Seen) => { status: number; body: unknown } = () => ({ status: 200, body: {} })
let server: Server
let BASE = ''
const readAll = (req: IncomingMessage) => new Promise<string>((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => ok(d)) })
beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await readAll(req)
    const s = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null }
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
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: TURN }); jar.value = undefined; setEnv() })
afterEach(() => { for (const k of ENV_KEYS) delete process.env[k] })

function req(body: unknown, opts: { cookie?: string | null; headers?: Record<string, string>; raw?: string; query?: string } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', 'content-type': 'application/json', ...(opts.headers ?? {}) }
  const cookie = opts.cookie === undefined ? ADMIN : opts.cookie
  if (cookie !== null) headers.cookie = `hub_session=${cookie}`
  return new Request(`${SITE}/api/v1/workbench/chat${opts.query ?? ''}`, { method: 'POST', headers, body: opts.raw ?? JSON.stringify(body) })
}
const json = async (r: Response) => ({ status: r.status, body: await r.json() })
const HELLO = { agent_id: 'builder-core', messages: [{ role: 'user', content: 'Summarize your role' }] }
const TURN = {
  agent_id: 'builder-core', agent_name: 'Builder Core', provider_id: 'local-gateway', provider_name: 'Local gateway', provider_kind: 'openai_compatible',
  model_id: 'stub-model', reply: 'hello', reply_truncated: false, finish_reason: 'stop', tokens_in: 120, tokens_out: 30, cost_usd: '0.000600',
  latency_ms: 12, usage_recorded: true, truncated: false,
}

describe('/api/v1/workbench/chat (spec 0038)', () => {
  it('is off with no call while loop control is off, and the sign-in proxy lets it through to say so', async () => {
    setEnv(false)
    for (const cookie of [ADMIN, null]) expect((await json(await chat(req(HELLO, { cookie })))).body.reason).toBe('loop_control_not_configured')
    expect(isWorkbenchPath('/api/v1/workbench/chat')).toBe(true)
    expect(seen).toEqual([])
  })
  it('needs this site, a session and an admin, before any call', async () => {
    expect((await json(await chat(req(HELLO, { headers: { origin: 'https://evil.example' } })))).body.reason).toBe('forbidden_cross_origin')
    expect((await json(await chat(req(HELLO, { headers: { 'x-central-hub-action': '0' } })))).status).toBe(403)
    expect((await json(await chat(req(HELLO, { cookie: null })))).status).toBe(401)
    const viewer = await json(await chat(req(HELLO, { cookie: VIEWER })))
    expect([viewer.status, viewer.body.reason, viewer.body.error]).toEqual([403, 'forbidden_admin_required', 'only an admin may chat with a workbench agent'])
    expect(seen).toEqual([])
  })
  it('refuses a body outside the rules with 400 naming the field, never the value, before any call', async () => {
    const bad: unknown[] = [
      { ...HELLO, api_key: RAW_KEY }, { ...HELLO, agent_id: 'Bad Id' }, { ...HELLO, messages: [] }, { ...HELLO, messages: Array(41).fill(HELLO.messages[0]) },
      { ...HELLO, messages: [{ role: 'system', content: 'x' }] }, { ...HELLO, messages: [{ role: 'user', content: '  ' }] },
      { ...HELLO, messages: [{ role: 'user', content: 'x'.repeat(32_001) }] }, { ...HELLO, messages: [{ role: 'user', content: 'a\u0000b' }] },
      { ...HELLO, messages: [{ role: 'user', content: 'hi', name: RAW_KEY }] }, { ...HELLO, messages: [...HELLO.messages, { role: 'assistant', content: 'ok' }] },
      { ...HELLO, messages: Array(7).fill({ role: 'user', content: 'x'.repeat(30_000) }) }, { ...HELLO, model_id: 'has space' }, ['x'],
    ]
    for (const b of bad) {
      const { status, body } = await json(await chat(req(b)))
      expect([status, body.reason], JSON.stringify(b).slice(0, 50)).toEqual([400, 'bad_request'])
      expect(JSON.stringify(body)).not.toContain(RAW_KEY)
    }
    // A field's name is never echoed: it could carry anything.
    const named = await json(await chat(req({ ...HELLO, [RAW_KEY]: 1 })))
    expect([named.status, named.body.error]).toEqual([400, 'the body takes only agent_id, messages, model_id, thread_id, project_id, mode, parent_thread_id, participants, sender_agent_id and idempotency_key'])
    expect((await json(await chat(req(null, { raw: '{' })))).status).toBe(400)
    expect((await json(await chat(req(HELLO, { query: '?debug=1' })))).status).toBe(400)
    expect((await json(await chat(req(HELLO, { headers: { 'content-type': 'text/plain' } })))).status).toBe(400)
    expect(seen).toEqual([])
  })
  it('an admin\'s turn reaches loop-engine once with the token, and its answer is kept to the contract', async () => {
    reply = () => ({ status: 200, body: { ...TURN, base_url: BASE, api_key: RAW_KEY } })
    const { status, body } = await json(await chat(req({ ...HELLO, model_id: 'stub-model' })))
    // Spec 0043: an answer that names no thread says it was not kept, never invents one.
    expect([status, body.ok, body.result]).toEqual([200, true, { ...TURN, thread_id: null, user_message_id: null, assistant_message_id: null, thread_created: false, usage_id: null, history_recorded: false }])
    expect(seen.map((s) => [s.method, s.url, s.auth, s.body])).toEqual([['POST', '/workbench/chat', `Bearer ${TOKEN}`, { ...HELLO, model_id: 'stub-model' }]])
    expect(chatOut({ ...TURN, reply_truncated: undefined })).toMatchObject({ reply_truncated: false })
    for (const bad of [{ ...TURN, cost_usd: 0 }, { ...TURN, reply: 'x'.repeat(32_001) }, { ...TURN, tokens_in: -1 }, { ...TURN, provider_kind: 'azure' }, { ...TURN, usage_recorded: 'yes' }]) {
      reply = () => ({ status: 200, body: bad })
      expect((await json(await chat(req(HELLO)))).body.reason).toBe('loop_api_bad_response')
    }
  })
  it('a chat refusal answers the app\'s status and sentence for loop-engine\'s code, with what to fix, each field checked', async () => {
    const statuses: Record<string, number> = {}
    for (const [code, { status, reason }] of Object.entries(CHAT_CODES)) {
      reply = () => ({ status: 418, body: { error: 'x', refusal: { code, detail: `said for ${code}` } } })
      const r = await json(await chat(req(HELLO)))
      expect([r.status, r.body.reason, r.body.error, r.body.code, r.body.detail], code).toEqual([status, reason, WB_REASONS[reason], code, `said for ${code}`])
      statuses[code] = r.status
    }
    expect(statuses).toMatchObject({ rpm_exceeded: 429, budget_probe_error: 503, model_not_allowed: 403, secret_not_mounted: 503, provider_error: 502, model_not_available: 422, agent_not_found: 404 })
    reply = () => ({ status: 503, body: { error: 'x', refusal: {
      code: 'secret_not_mounted', detail: `provider secrets directory is not mounted ${KEY} ${RAW_KEY}\nat ${BASE}`, provider_id: 'anthropic', provider_name: 'Anthropic',
      secret_ref: 'openbao:c1/providers/anthropic', model_id: 'claude-opus-5-5', agent_id: 'architect-opus', path: '/run/secrets/x',
    } } })
    const s = await json(await chat(req(HELLO)))
    expect(s.body).toMatchObject({ status: 503, reason: 'secret_unavailable', code: 'secret_not_mounted', provider_id: 'anthropic', provider_name: 'Anthropic', secret_ref: 'openbao:c1/providers/anthropic', model_id: 'claude-opus-5-5' })
    expect(s.body).not.toHaveProperty('path')
    expect(JSON.stringify(s.body)).not.toMatch(new RegExp(`${RAW_KEY}|127\\.0\\.0\\.1|${TOKEN}`))
    reply = () => ({ status: 502, body: { refusal: { code: 'provider_error', detail: 'the provider answered HTTP 404: no route https://gw.internal.example/v1/chat from 203.0.113.7:8443 or [fe80::1]; cannot read /run/secrets/k and/or HTTP/1.1 (path:/var/run/k)' } } })
    const masked = await json(await chat(req(HELLO)))
    expect(masked.body.detail).toBe('the provider answered HTTP 404: no route [url] from [address] or [address]; cannot read [path] and/or HTTP/1.1 (path:[path]')
    reply = () => ({ status: 503, body: { refusal: { code: 'secret_ref_disallowed', secret_ref: RAW_KEY, provider_id: 'Not A Slug' } } })
    const dropped = await json(await chat(req(HELLO)))
    expect(dropped.body).not.toHaveProperty('secret_ref')
    expect(dropped.body).not.toHaveProperty('provider_id')
    reply = () => ({ status: 429, body: { refusal: { code: 'rpm_exceeded', policy: { requests_last_60s: 30, rpm_limit: 30, daily_tokens: 9, daily_tokens_limit: 99, daily_cost_usd: '0', daily_cost_usd_limit: null, pinned_ip: '203.0.113.7' } } } })
    const p = await json(await chat(req(HELLO)))
    expect(p.body.policy).toEqual({ requests_last_60s: 30, rpm_limit: 30, daily_tokens: 9, daily_tokens_limit: 99, daily_cost_usd: '0', daily_cost_usd_limit: null })
    for (const [code, reason] of [[401, 'loop_api_unauthorized'], [503, 'loop_api_unavailable'], [500, 'loop_api_error']] as const) {
      reply = () => ({ status: code, body: { error: `boom ${TOKEN}` } })
      const r = await json(await chat(req(HELLO)))
      expect(r.body.reason).toBe(reason)
      expect(JSON.stringify(r.body)).not.toContain(TOKEN)
    }
  })
  it('waits up to 120 seconds for a model, and times out as loop_api_timeout', async () => {
    expect(CHAT_TIMEOUT_MS).toBe(120_000)
    reply = () => ({ status: 200, body: TURN })
    const slow: typeof fetch = (_u, init) => new Promise((_ok, no) => init?.signal?.addEventListener('abort', () => no(Object.assign(new Error('t'), { name: 'TimeoutError' }))))
    const a = await workbenchChat(req(HELLO), { fetchFn: slow, timeoutMs: 20 })
    expect([a.status, a.body.reason]).toEqual([504, 'loop_api_timeout'])
  })
  it('the request check keeps lines and tabs and an absent model', () => {
    const m = [{ role: 'user', content: 'a\n\tb' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'c' }]
    expect(checkChat({ agent_id: 'a', messages: m })).toEqual({ agent_id: 'a', messages: m })
    expect(checkChat({ agent_id: 'a', messages: m, model_id: null })).toEqual({ agent_id: 'a', messages: m })
  })
})

describe('the workbench answers spec 0038 adds to (spec 0035\'s routes)', () => {
  const P = { provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: 'openbao:c1/providers/anthropic', key_hint: null, enabled: true, status: 'unknown', latency_ms: null, last_checked_at: null, has_secret_ref: true, created_at: T, updated_at: T }
  const M = { model_id: 'm', provider_id: 'p', display_name: 'M', context_window: null, capabilities: [], enabled: true, updated_at: T }
  it('a provider keeps its secret_status when sent, one of five words; a model its prices', () => {
    for (const s of SECRET_STATUSES) expect(providerOut({ ...P, secret_status: s })).toMatchObject({ secret_status: s })
    expect(providerOut(P)).not.toHaveProperty('secret_status')
    expect(providerOut({ ...P, secret_status: KEY })).toBeNull()
    expect(modelOut({ ...M, input_cost_per_mtok: '2.500000', output_cost_per_mtok: null })).toMatchObject({ input_cost_per_mtok: '2.500000', output_cost_per_mtok: null })
    expect(modelOut(M)).not.toHaveProperty('input_cost_per_mtok')
    expect(modelOut({ ...M, input_cost_per_mtok: 0 })).toBeNull()
    expect(checkModel({ model_id: 'm', provider_id: 'p', display_name: 'M', input_cost_per_mtok: '2.5', output_cost_per_mtok: null })).toMatchObject({ input_cost_per_mtok: '2.5', output_cost_per_mtok: null })
    expect(() => checkModel({ model_id: 'm', provider_id: 'p', display_name: 'M', input_cost_per_mtok: '-1' })).toThrow()
  })
  it('an openai_compatible provider may be on loopback or a cluster Service, as an ollama may; no other kind', () => {
    expect([...LOCAL_KINDS]).toEqual(['ollama', 'openai_compatible'])
    expect(checkBaseUrl('openai_compatible', 'http://127.0.0.1:8000/v1')).toBe('http://127.0.0.1:8000/v1')
    expect(checkBaseUrl('openai_compatible', 'http://gw.ai.svc.cluster.local/v1')).toBe('http://gw.ai.svc.cluster.local/v1')
    for (const kind of ['openai', 'anthropic']) expect(() => checkBaseUrl(kind, 'http://127.0.0.1:8000')).toThrow()
    for (const s of PROVIDER_SLOTS.filter((x) => x.kind === 'openai' || x.provider_id === 'openrouter' || x.provider_id === 'omniroute')) expect(s.base_url).toMatch(/\/v1$/)
  })
})

// --- the workspace ------------------------------------------------------------------------------------------------------

const agent = (id: string, over: Partial<WbAgent> = {}): WbAgent => ({
  agent_id: id, display_name: id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' '), handle: `@${id}`, role: 'Builds specs in a worktree', status: 'idle', owner: 'the owner',
  soul_md: 'Ship small.', rules: ['[locked] Never push to main'], skills: ['git-worktree', 'test-runner'], tools: ['hub_orient', 'github_read', 'git_worktree'],
  primary_model: 'stub-model', fallback_model: null, rpm_limit: 30, daily_tokens_limit: 1000000, daily_cost_usd_limit: null,
  max_delegation_depth: 1, box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false, version: 1, created_at: T, updated_at: T, ...over,
})
const provider = (id: string, over: Partial<WbProvider> = {}): WbProvider => ({
  provider_id: id, display_name: id, kind: 'openai_compatible', base_url: 'http://127.0.0.1:9/v1', secret_ref: null, key_hint: null, enabled: true,
  status: 'unknown', latency_ms: null, last_checked_at: null, has_secret_ref: false, created_at: T, updated_at: T, secret_status: 'not_required', ...over,
})
const model = (id: string, prov: string, over: Partial<WbModel> = {}): WbModel => ({ model_id: id, provider_id: prov, display_name: id, context_window: null, capabilities: [], enabled: true, updated_at: T, ...over })
const VIEW: WorkbenchView = {
  state: 'on', canWrite: true,
  agents: [
    agent('builder-core'),
    agent('architect-opus', { primary_model: 'claude-opus-5-5', daily_cost_usd_limit: '5.000000' }),
    agent('verifier-sol', { primary_model: 'gpt-6-sol', fallback_model: 'gpt-6-mini' }),
    agent('drafter', { primary_model: null }),
  ],
  providers: [
    provider('local-gateway'),
    provider('anthropic', { display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: 'openbao:c1/providers/anthropic', has_secret_ref: true, secret_status: 'not_mounted' }),
    provider('openai', { display_name: 'OpenAI', kind: 'openai', base_url: 'https://api.openai.com/v1', secret_ref: 'env:LOOP_ENGINE_PROVIDER_DEMO_KEY', has_secret_ref: true, secret_status: 'ready' }),
  ],
  models: [model('stub-model', 'local-gateway'), model('claude-opus-5-5', 'anthropic'), model('gpt-6-sol', 'openai', { input_cost_per_mtok: '2.500000', output_cost_per_mtok: '10.000000' }), model('gpt-6-mini', 'openai')],
  usage: { day_start: T, as_of: T, calls: 1, tokens_in: 120, tokens_out: 30, tokens_total: 150, priced_calls: 0, unpriced_calls: 1, cost_usd: null, principals: 1, by_principal: [] },
  notes: {},
}
const render = (v: WorkbenchView, initialAgent?: string) => renderToStaticMarkup(createElement(ChatWorkspaceClient, { view: v, initialAgent }))

describe('the /chat workspace (spec 0038)', () => {
  it('says whether each agent can chat, from its model, provider and key status: never a guess', () => {
    const [b, a, v, d] = VIEW.agents!
    expect(readiness(b, VIEW.models, VIEW.providers)).toMatchObject({ state: 'ready', label: 'Ready' })
    expect(readiness(a, VIEW.models, VIEW.providers)).toMatchObject({ state: 'key_needed', label: 'Key needed', detail: 'Anthropic: key not mounted' })
    expect(readiness(v, VIEW.models, VIEW.providers).state).toBe('ready')
    expect(readiness(d, VIEW.models, VIEW.providers)).toMatchObject({ state: 'no_model', label: 'No model' })
    expect(readiness(b, null, VIEW.providers).state).toBe('unknown')
    expect(readiness(b, VIEW.models, [provider('local-gateway', { secret_status: undefined })]).state).toBe('unknown')
    expect(readiness(b, [model('stub-model', 'local-gateway', { enabled: false })], VIEW.providers).state).toBe('no_model')
    expect(readiness(b, VIEW.models, [provider('local-gateway', { enabled: false })]).state).toBe('no_model')
    expect(readiness(b, VIEW.models, [provider('local-gateway', { secret_status: 'disallowed' })]).state).toBe('key_needed')
    expect(Object.keys(SECRET_STATUS_LABELS).sort()).toEqual([...PROVIDER_SECRET_STATUSES].sort()) // spec 0044 adds subscription_harness
  })
  it('offers the primary then the fallback model, sends a history within loop-engine\'s limits, and writes an honest receipt', () => {
    expect(chatModels(VIEW.agents![2])).toEqual(['gpt-6-sol', 'gpt-6-mini'])
    expect(chatModels(agent('x', { primary_model: 'm', fallback_model: 'm' }))).toEqual(['m'])
    expect(chatModels(VIEW.agents![3])).toEqual([])
    const long = Array.from({ length: 50 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `m${i}` }))
    const h = chatHistory(long, 'next')
    expect(h.length).toBeLessThanOrEqual(40)
    expect([h[0].role, h[h.length - 1]]).toEqual(['user', { role: 'user', content: 'next' }])
    const turns: ChatMessage[] = [{ role: 'user', content: 'x'.repeat(32_000) }, { role: 'assistant', content: 'y'.repeat(32_000) }, ...Array(6).fill({ role: 'user', content: 'z'.repeat(32_000) })]
    const big = chatHistory(turns, 'q')
    expect(big.reduce((n, m) => n + m.content.length, 0)).toBeLessThanOrEqual(200_000)
    expect(big[0].role).toBe('user')
    expect(receipt(TURN as never)).toBe('stub-model · 120 in / 30 out tokens · 12ms · $0.000600')
    expect(receipt({ ...TURN, cost_usd: null, tokens_in: null, usage_recorded: false, truncated: true } as never)).toBe('stub-model · tokens unreported · 12ms · unpriced · not recorded in the ledger · prompt cut at 16 KiB')
    expect(ceiling(VIEW.agents![1])).toBe('30 rpm · 1,000,000 tokens/day · $5/day')
    expect(ceiling(VIEW.agents![0])).toBe('30 rpm · 1,000,000 tokens/day · no $ cap')
    expect(priceText(VIEW.models![2])).toBe('$2.50 / $10.00')
    expect(priceText(VIEW.models![0])).toBe('Unpriced')
  })
  it('shows the agents rail with readiness, the selected agent\'s header strip, starters and an enabled composer', () => {
    const html = render(VIEW)
    expect(html).toMatch(/class="ch-ag on" aria-pressed="true">.*?<b>Builder Core<\/b>/)
    expect(html).toContain('class="ch-ready r-ready"')
    expect(html).toContain('class="ch-ready r-key_needed"')
    expect(html).toContain('class="ch-ready r-no_model"')
    expect(html).toContain('<h2>Builder Core</h2>')
    expect(html).toContain('href="/agents?agent=builder-core">Edit in Studio</a>')
    expect(html).toContain('2 skills')
    expect(html).toContain('3 tools &amp; MCP')
    expect(html).toContain('k8s-job on c1')
    expect(html).toContain('30 rpm · 1,000,000 tokens/day · no $ cap')
    for (const s of CHAT_STARTERS) expect(html).toContain(`>${s}</button>`)
    expect(html).toMatch(/<textarea[^>]*aria-label="Message Builder Core"/)
    expect(html).not.toMatch(/<textarea[^>]*disabled/)
    expect(html).not.toContain('class="ch-setup"')
    expect(html).toContain('<option value="builder-core" selected="">Builder Core · Ready</option>')
  })
  it('an agent whose key is not mounted gets an amber notice naming the provider and secret_ref, and a link to /connect', () => {
    const html = render(VIEW, 'architect-opus')
    expect(html).toContain('class="ch-setup" role="status"')
    expect(html).toContain('<strong>Key needed.</strong> Anthropic needs its key: loop-engine cannot find <code>openbao:c1/providers/anthropic</code>')
    expect(html).toContain('href="/connect">Open Connect</a>')
    expect(html).toContain('No call is made until it is there.')
  })
  it('offers both models of an agent with a fallback, and an agent with no model sends nothing', () => {
    expect(render(VIEW, 'verifier-sol')).toContain('<option value="gpt-6-sol" selected="">gpt-6-sol (primary)</option><option value="gpt-6-mini">gpt-6-mini (fallback)</option>')
    const none = render(VIEW, 'drafter')
    expect(none).toContain('No primary model: set one in Studio')
    expect(none).toMatch(/<textarea[^>]*disabled/)
  })
  it('a viewer reads the workspace but cannot send; with loop control off it says Not connected and sends nothing', () => {
    const ro = render({ ...VIEW, canWrite: false })
    expect(ro).toContain('Read-only: sending needs loop control on and an admin (lab-admins).')
    expect(ro).toMatch(/<textarea[^>]*disabled/)
    expect(ro).toMatch(/class="ch-starter" disabled=""/)
    const off = render({ state: 'off', canWrite: false, agents: null, providers: null, models: null, usage: null, notes: {} })
    expect(off).toContain('<h2>Not connected</h2>')
    expect(off).toContain('LOOP_ENGINE_API_URL is not set')
    expect(off).not.toContain('<textarea')
  })
  it('/chat reads the workbench on the server for a signed-in admin and honours ?agent= (spec 0081)', async () => {
    process.env.LOOP_ENGINE_API_URL = BASE
    jar.value = ADMIN
    reply = (s) => ({ status: 200, body: s.url === '/workbench/agents' ? { agents: VIEW.agents } : s.url === '/workbench/providers' ? { providers: VIEW.providers } : s.url === '/workbench/models' ? { models: VIEW.models } : VIEW.usage })
    const html = renderToStaticMarkup(await ChatPage({ searchParams: Promise.resolve({ agent: 'verifier-sol' }) }))
    expect(html).toContain('tkr-chat-shell')
    expect(html).toContain('Verifier Sol')
    expect(html).toContain('tkr-agent-chan active')
    expect(seen.map((s) => s.url).sort()).toEqual(['/workbench/agents', '/workbench/models', '/workbench/providers', '/workbench/usage'])
    expect((await loadWorkbench(() => ADMIN)).providers?.map((p) => p.secret_status)).toEqual(['not_required', 'not_mounted', 'ready'])
  })
  it('the entry points: Chat in the menu, a Workspaces card, Open in Chat in Studio, key status and prices on /connect', () => {
    // Spec 0081: Chat icon is bound in HUB_ICONS (HubSelfEditor.tsx) and /chat in DEFAULT_NAV_ITEMS.
    expect(readFileSync('src/components/studio/HubSelfEditor.tsx', 'utf8')).toMatch(/chat: MessageSquare,/)
    expect(WORKSPACES.map((w) => w.href).slice(0, 2)).toEqual(['/runs', '/chat'])
    const studio = renderToStaticMarkup(createElement(AgentsStudioClient, { view: VIEW, sheets: [], sheetsNote: null, initialAgent: 'architect-opus' }))
    expect(studio).toContain('href="/chat?agent=architect-opus"')
    expect(studio).toContain('Open in Chat</a>')
    const connect = renderToStaticMarkup(createElement(ConnectClient, { view: VIEW, initialTab: 'models' }))
    expect(connect).toContain('class="wb-tag wb-secret warn"')
    expect(connect).toContain('>Key not mounted</span>')
    expect(connect).toContain('>Key mounted</span>')
    expect(connect).toContain('>No key needed</span>')
    expect(connect).toContain('>$2.50 / $10.00</td>')
    expect(connect).toContain('>Unpriced</td>')
  })
  it('the client sends only through /api/v1/workbench with the action header, and the page imports only TinkerChat (spec 0081)', () => {
    const src = readFileSync('src/components/ChatWorkspaceClient.tsx', 'utf8')
    expect(src.startsWith("'use client'")).toBe(true)
    expect(src).not.toMatch(/fetch\(/)
    expect(readFileSync('src/components/workbench-api.ts', 'utf8')).toContain("const CHAT_API = '/api/v1/workbench/chat'")
    const chatPageSrc = readFileSync('src/app/chat/page.tsx', 'utf8')
    expect(chatPageSrc).toContain("from '@/components/TinkerChat'")
    const tinkerChatSrc = readFileSync('src/components/TinkerChat.tsx', 'utf8')
    expect(tinkerChatSrc).toContain("'/api/v1/workbench/chat'")
    expect(tinkerChatSrc).toContain("'X-Central-Hub-Action': '1'")
    const css = readFileSync('src/styles/app.css', 'utf8')
    expect(css).toMatch(/@media \(max-width: 900px\) \{\s*\.ch-ws \{ grid-template-columns: minmax\(0, 1fr\);/)
    expect(css).toMatch(/\.ch-rail \{ display: none; \}/)
  })
})
