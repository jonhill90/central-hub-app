import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { GET as workersRoute } from '@/app/api/v1/workbench/harness/workers/route'
import { GET as jobRoute } from '@/app/api/v1/workbench/harness/jobs/[jobId]/route'
import { POST as chat } from '@/app/api/v1/workbench/chat/route'
import { CHAT_CODES, chatOut, messageOut, queuedOut } from '@/lib/workbench-chat'
import { contextOut, jobOut, loadHarness, workersOut } from '@/lib/harness-workers'
import { ACPX_HARNESSES, PROVIDER_KINDS, PROVIDER_SECRET_STATUSES, checkBaseUrl, checkProvider, isWorkbenchPath, providerOut } from '@/lib/workbench-control'
import { ACPX_HARNESS_CHOICES, KIND_LABELS, PROVIDER_KIND_CHOICES, SECRET_STATUS_LABELS, readiness, type WbAgent, type WbChatResult, type WorkbenchView } from '@/lib/workbench-catalog'
import { QUICK_HARNESSES, heartbeatAge, originOf, pendingText, provenanceText, provenanceTitle, quickModelBody, quickProviderBody, type HarnessView, type WbHarnessWorkers } from '@/lib/acpx'
import { leaseOut, originsOut, diagnosticsOut } from '@/lib/run-diagnostics'
import { graphTopology } from '@/lib/loop-control'
import { inspectNode } from '@/lib/graph-layout'
import { RUN_SQL } from '@/lib/runs-pg'
import { ConnectClient } from '@/components/ConnectClient'
import { ProvenancePill } from '@/components/ChatWorkspaceClient'
import { LeasePanel, OriginBadge, RunDetailCockpit } from '@/components/RunDetailCockpit'

// Spec 0044: the acpx subscription harnesses. /api/v1/workbench/harness/* and the chat turn's 202 against a loopback
// mock of `loop-engine serve`; the acpx_harness provider's rules; /connect's card, /chat's pill and /runs' lease.
const SECRET = 'oidc-acpx-test-secret'
const TOKEN = 'loop-engine-acpx-token-0123456789'
const SITE = 'https://hub.example.com'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const dir = mkdtempSync(path.join(tmpdir(), 'hub-acpx-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
const T = '2026-12-06T09:00:00.000000+00:00'
const JID = 'hj-0123456789abcdef'
const TID = 'ct-0123456789abcdef01234567'
const U1 = 'cm-aaaaaaaaaaaaaaaaaaaaaaaa'
const A1 = 'cm-bbbbbbbbbbbbbbbbbbbbbbbb'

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
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: {} }); setEnv() })
afterEach(() => { for (const k of ENV_KEYS) delete process.env[k] })

function req(method: string, url: string, body?: unknown, cookie: string | null = ADMIN): Request {
  const headers: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }
  if (cookie !== null) headers.cookie = `hub_session=${cookie}`
  return new Request(`${SITE}${url}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
}
const json = async (r: Response) => ({ status: r.status, body: await r.json() })
const jobParams = (jobId: string) => ({ params: Promise.resolve({ jobId }) })
const detailOf = (f: () => unknown): string => { try { f() } catch (e) { return (e as { detail?: string }).detail ?? String(e) } return '' }

const CONTEXT = { skills_injected: 3, facts_injected: 4, ontology_version: '2.0', skills: ['tdd', 'code-review', 'release-notes'] }
const WORKER = { worker_id: 'agent-box-1', display_name: 'Agent box 1', host_label: 'agent-box', harnesses: ['claude-acpx', 'codex-acpx'], status: 'online', state: 'online', active_job_id: null, last_heartbeat_at: T, heartbeat_age_seconds: 12, created_at: T, updated_at: T }
const WORKERS = { workers: [WORKER, { ...WORKER, worker_id: 'agent-box-2', display_name: 'Agent box 2', state: 'busy', status: 'busy', active_job_id: JID, harnesses: ['codex-acpx'] }], count: 2, online: 2, stale_after_seconds: 90, queue: { queued: 1, claimed: 0, running: 1, by_harness: { 'claude-acpx': 1, 'codex-acpx': 1 } } }
const JOB = {
  job_id: JID, job_kind: 'chat', harness: 'claude-acpx', agent_id: 'builder-core', thread_id: TID, run_id: null, step_id: null, status: 'running', prompt_chars: 1200,
  context: { ...CONTEXT, model_hint: 'claude-max-acpx/default' }, result_text: null, error_text: null, tokens_in: 0, tokens_out: 0, duration_ms: 0, claimed_by: 'agent-box-1',
  progress_note: 'thinking', lease_expires_at: T, heartbeat_at: T, created_at: T, updated_at: T, completed_at: null,
}
const HARNESS_TURN = {
  agent_id: 'builder-core', agent_name: 'Builder Core', provider_id: 'claude-max-acpx', provider_name: 'Claude Max (acpx)', provider_kind: 'acpx_harness',
  model_id: 'claude-max-acpx/default', reply: 'hello from the box', reply_truncated: false, finish_reason: 'stop', tokens_in: 10, tokens_out: 4, cost_usd: '0.000000',
  latency_ms: 9000, usage_recorded: true, truncated: false, thread_id: TID, user_message_id: U1, assistant_message_id: A1, thread_created: false, history_recorded: true,
  usage_id: '9', context: CONTEXT, status: 'completed', harness: 'claude-acpx', harness_job_id: JID, worker_id: 'agent-box-1',
}
const QUEUED = {
  status: 'running', job_id: JID, harness: 'claude-acpx', agent_id: 'builder-core', agent_name: 'Builder Core', model_id: 'claude-max-acpx/default', provider_id: 'claude-max-acpx',
  provider_name: 'Claude Max (acpx)', provider_kind: 'acpx_harness', thread_id: TID, user_message_id: U1, thread_created: true, history_recorded: true, context: CONTEXT,
}

describe('/api/v1/workbench/harness/* (spec 0044)', () => {
  it('is off with no call while loop control is off, and lies under the workbench path the sign-in proxy lets through', async () => {
    setEnv(false)
    const w = await json(await workersRoute(req('GET', '/api/v1/workbench/harness/workers')))
    expect([w.status, w.body.reason]).toEqual([503, 'loop_control_not_configured'])
    expect((await json(await jobRoute(req('GET', `/api/v1/workbench/harness/jobs/${JID}`), jobParams(JID)))).status).toBe(503)
    expect(isWorkbenchPath('/api/v1/workbench/harness/workers')).toBe(true)
    expect(await loadHarness(() => { throw new Error('no cookie is read while off') })).toEqual({ state: 'off', workers: null, note: null })
    expect(seen).toEqual([])
  })
  it('is an admin\'s only, even to read: signed out is 401 and a viewer 403, before any call', async () => {
    expect((await json(await workersRoute(req('GET', '/api/v1/workbench/harness/workers', undefined, null)))).status).toBe(401)
    const viewer = await json(await workersRoute(req('GET', '/api/v1/workbench/harness/workers', undefined, VIEWER)))
    expect([viewer.status, viewer.body.reason]).toEqual([403, 'forbidden_admin_required'])
    expect((await json(await jobRoute(req('GET', `/api/v1/workbench/harness/jobs/${JID}`, undefined, VIEWER), jobParams(JID)))).status).toBe(403)
    expect(await loadHarness(() => VIEWER)).toEqual({ state: 'viewer', workers: null, note: null })
    expect(seen).toEqual([])
  })
  it('refuses a bad job id or any query with 400, never echoing it, before any call', async () => {
    for (const id of ['job-1', 'hj-XYZ', 'hj-0123', `hj-${'a'.repeat(65)}`, RAW_KEY, '../workers']) {
      const r = await json(await jobRoute(req('GET', `/api/v1/workbench/harness/jobs/${encodeURIComponent(id)}`), jobParams(id)))
      expect(r.status, id).toBe(400)
      expect(JSON.stringify(r.body)).not.toContain(RAW_KEY.slice(0, 12))
    }
    expect((await json(await workersRoute(req('GET', '/api/v1/workbench/harness/workers?all=1')))).status).toBe(400)
    expect(seen).toEqual([])
  })
  it('reads the workers and a job through loop-engine with the token, each answer rebuilt to the contract\'s fields', async () => {
    reply = (s) => ({ status: 200, body: s.url === '/workbench/harness/workers' ? { ...WORKERS, extra: 'dropped', workers: WORKERS.workers.map((w) => ({ ...w, hostname: 'kept-nowhere' })) } : { job: { ...JOB, prompt: 'never passed on' } } })
    const w = await json(await workersRoute(req('GET', '/api/v1/workbench/harness/workers')))
    expect([w.status, w.body.result]).toEqual([200, WORKERS])
    const j = await json(await jobRoute(req('GET', `/api/v1/workbench/harness/jobs/${JID}`), jobParams(JID)))
    expect([j.status, j.body.result]).toEqual([200, { job: JOB }])
    expect(JSON.stringify(j.body)).not.toContain('never passed on')
    expect(seen.map((s) => [s.method, s.url, s.auth])).toEqual([['GET', '/workbench/harness/workers', `Bearer ${TOKEN}`], ['GET', `/workbench/harness/jobs/${JID}`, `Bearer ${TOKEN}`]])
    const view = await loadHarness(() => ADMIN)
    expect([view.state, view.workers?.count]).toEqual(['on', 2])
  })
  it('refuses an answer that is not the contract\'s shape, and passes on a refusal as the app\'s sentence', async () => {
    for (const bad of [{ ...WORKERS, workers: [{ ...WORKER, host_label: 'Box One' }] }, { ...WORKERS, workers: [{ ...WORKER, harnesses: ['other-acpx'] }] }, { ...WORKERS, queue: { ...WORKERS.queue, by_harness: { x: 1 } } }, { ...WORKERS, workers: [{ ...WORKER, display_name: RAW_KEY }] }]) {
      reply = () => ({ status: 200, body: bad })
      expect((await json(await workersRoute(req('GET', '/api/v1/workbench/harness/workers')))).body.reason).toBe('loop_api_bad_response')
    }
    for (const job of [{ ...JOB, status: 'lost' }, { ...JOB, job_id: 'hj-ffffffffffffffff' }, { ...JOB, context: CONTEXT }, { ...JOB, error_text: `failed with ${RAW_KEY}` }]) {
      reply = () => ({ status: 200, body: { job } })
      expect((await json(await jobRoute(req('GET', `/api/v1/workbench/harness/jobs/${JID}`), jobParams(JID)))).body.reason).toBe('loop_api_bad_response')
    }
    reply = () => ({ status: 404, body: { error: 'no such job' } })
    const missing = await json(await jobRoute(req('GET', `/api/v1/workbench/harness/jobs/${JID}`), jobParams(JID)))
    expect([missing.status, missing.body.reason]).toEqual([404, 'not_found'])
    expect(workersOut(WORKERS)).toEqual(WORKERS)
    expect(jobOut(JOB)).toEqual(JOB)
    expect(contextOut({ ...CONTEXT, skills: ['Bad Slug'] })).toBeNull()
  })
})

describe('an acpx_harness provider (spec 0044)', () => {
  it('is one more kind, the same in the forms and the server, each with a label', () => {
    expect([...PROVIDER_KIND_CHOICES]).toEqual([...PROVIDER_KINDS])
    expect(PROVIDER_KINDS).toContain('acpx_harness')
    expect([...ACPX_HARNESS_CHOICES]).toEqual([...ACPX_HARNESSES])
    expect(KIND_LABELS.acpx_harness).toBe('Subscription harness (acpx)')
    expect(Object.keys(SECRET_STATUS_LABELS).sort()).toEqual([...PROVIDER_SECRET_STATUSES].sort())
  })
  it('takes acpx://claude-acpx, codex-acpx or gemini-acpx only, and only for its kind', () => {
    for (const h of ACPX_HARNESSES) expect(checkBaseUrl('acpx_harness', `acpx://${h}`)).toBe(`acpx://${h}`)
    for (const v of ['acpx://other-acpx', 'acpx://claude-acpx/', 'acpx://claude-acpx?x=1', 'acpx://user@claude-acpx', 'ACPX://claude-acpx', 'https://claude-acpx', 'acpx://']) {
      expect(detailOf(() => checkBaseUrl('acpx_harness', v)), v).toMatch(/^(an acpx_harness provider's base_url is acpx:\/\/|base_url )/)
    }
    expect(detailOf(() => checkBaseUrl('openai_compatible', 'acpx://claude-acpx'))).toBe('only an acpx_harness provider\'s base_url is acpx://<harness>')
    expect(checkProvider(quickProviderBody(QUICK_HARNESSES[0]), null)).toEqual({ provider_id: 'claude-max-acpx', display_name: 'Claude Max (acpx)', kind: 'acpx_harness', base_url: 'acpx://claude-acpx', secret_ref: null, key_hint: null })
  })
  it('refuses a secret_ref or a key hint: a subscription harness has no key', () => {
    const base = { provider_id: 'claude-max-acpx', display_name: 'Claude Max', kind: 'acpx_harness', base_url: 'acpx://claude-acpx' }
    expect(detailOf(() => checkProvider({ ...base, secret_ref: 'openbao:c1/providers/claude' }, null))).toBe('an acpx_harness provider has no key: secret_ref and key_hint are null')
    expect(detailOf(() => checkProvider({ ...base, key_hint: '••••7Q2f' }, null))).toBe('an acpx_harness provider has no key: secret_ref and key_hint are null')
    expect(detailOf(() => checkProvider({ base_url: 'acpx://codex-acpx', secret_ref: 'env:OPENAI_API_KEY' }, 'codex-plus-acpx'))).toBe('an acpx_harness provider has no key: secret_ref and key_hint are null')
  })
  it('reads back with its harness and secret_status subscription_harness; no other kind may claim either', () => {
    const P = { provider_id: 'claude-max-acpx', display_name: 'Claude Max (acpx)', kind: 'acpx_harness', base_url: 'acpx://claude-acpx', secret_ref: null, key_hint: null, enabled: true, status: 'connected', latency_ms: null, last_checked_at: T, has_secret_ref: false, created_at: T, updated_at: T, secret_status: 'subscription_harness', harness: 'claude-acpx' }
    expect(providerOut(P)).toEqual(P)
    expect(providerOut({ ...P, harness: 'codex-acpx' })).toBeNull()
    expect(providerOut({ ...P, base_url: 'acpx://other' })).toBeNull()
    expect(providerOut({ ...P, secret_ref: 'env:ANTHROPIC_API_KEY' })).toBeNull()
    const openai = { ...P, provider_id: 'openai', kind: 'openai', base_url: 'https://api.openai.com/v1', secret_status: 'ready', harness: null }
    expect(providerOut(openai)).toMatchObject({ harness: null })
    expect(providerOut({ ...openai, secret_status: 'subscription_harness' })).toBeNull()
    expect(providerOut({ ...openai, harness: 'claude-acpx' })).toBeNull()
  })
  it('a chat agent on it is ready: it needs a worker, not a key', () => {
    const a = { agent_id: 'builder-core', primary_model: 'claude-max-acpx/default', fallback_model: null } as WbAgent
    const providers = [{ provider_id: 'claude-max-acpx', display_name: 'Claude Max (acpx)', kind: 'acpx_harness', enabled: true, secret_status: 'subscription_harness' }] as never
    const models = [{ model_id: 'claude-max-acpx/default', provider_id: 'claude-max-acpx', enabled: true }] as never
    expect(readiness(a, models, providers)).toMatchObject({ state: 'ready', label: 'Ready' })
    expect(quickModelBody(QUICK_HARNESSES[1])).toEqual({ model_id: 'codex-plus-acpx/default', provider_id: 'codex-plus-acpx', display_name: 'Codex Plus (acpx) default', capabilities: [], input_cost_per_mtok: null, output_cost_per_mtok: null })
  })
})

const turnReq = (body: unknown) => new Request(`${SITE}/api/v1/workbench/chat`, { method: 'POST', headers: { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', 'content-type': 'application/json', cookie: `hub_session=${ADMIN}` }, body: JSON.stringify(body) })
const TURN_BODY = { agent_id: 'builder-core', thread_id: TID, model_id: 'claude-max-acpx/default', messages: [{ role: 'user', content: 'hi' }] }

describe('a chat turn on a subscription harness (spec 0044)', () => {
  it('a reply within the wait names its context, job and worker', async () => {
    reply = () => ({ status: 200, body: { ...HARNESS_TURN, prompt: 'dropped' } })
    const r = await json(await chat(turnReq(TURN_BODY)))
    expect(r.status).toBe(200)
    expect(r.body.result).toMatchObject({ provider_kind: 'acpx_harness', cost_usd: '0.000000', context: CONTEXT, status: 'completed', harness: 'claude-acpx', harness_job_id: JID, worker_id: 'agent-box-1' })
    expect(r.body.result.prompt).toBeUndefined()
    expect(chatOut({ ...HARNESS_TURN, worker_id: 'Agent Box' })).toBeNull()
    expect(chatOut({ ...HARNESS_TURN, context: { ...CONTEXT, skills_injected: -1 } })).toBeNull()
    const { context: _, status: __, harness: ___, harness_job_id: ____, worker_id: _____, ...plain } = HARNESS_TURN
    expect(chatOut({ ...plain, provider_kind: 'openai', provider_id: 'openai' })).not.toHaveProperty('harness')
    expect(chatOut({ ...plain, provider_kind: 'openai', provider_id: 'openai', context: CONTEXT })).toMatchObject({ context: CONTEXT })
  })
  it('a job still running is passed on as loop-engine\'s 202, rebuilt; one that is not that shape is refused', async () => {
    reply = () => ({ status: 202, body: { ...QUEUED, reply: 'not yet' } })
    const r = await json(await chat(turnReq(TURN_BODY)))
    expect([r.status, r.body.ok, r.body.status, r.body.result]).toEqual([202, true, 202, QUEUED])
    for (const bad of [{ ...QUEUED, status: 'completed' }, { ...QUEUED, job_id: 'job-1' }, { ...QUEUED, provider_kind: 'openai' }, { ...QUEUED, harness: 'other-acpx' }]) {
      reply = () => ({ status: 202, body: bad })
      expect((await json(await chat(turnReq(TURN_BODY)))).body.reason).toBe('loop_api_bad_response')
    }
    expect(queuedOut({ ...QUEUED, thread_id: null, user_message_id: null })).toMatchObject({ thread_id: null, user_message_id: null })
  })
  it('a failed job is a 502 receipt and no online worker a 503; both are loop-engine\'s codes, kept with their thread', async () => {
    expect([CHAT_CODES.harness_failed, CHAT_CODES.harness_unavailable]).toEqual([{ status: 502, reason: 'provider_error' }, { status: 503, reason: 'model_not_available' }])
    reply = () => ({ status: 502, body: { error: 'x', refusal: { code: 'harness_failed', detail: 'the claude-acpx job failed: exit 1', thread_id: TID, user_message_id: U1, assistant_message_id: A1, history_recorded: true } } })
    const failed = await json(await chat(turnReq(TURN_BODY)))
    expect(failed.body).toMatchObject({ status: 502, reason: 'provider_error', code: 'harness_failed', thread_id: TID, history_recorded: true })
    reply = () => ({ status: 503, body: { error: 'x', refusal: { code: 'harness_unavailable', detail: 'no online worker advertises the harness', thread_id: TID, user_message_id: U1, assistant_message_id: A1, history_recorded: true } } })
    const none = await json(await chat(turnReq(TURN_BODY)))
    expect([none.status, none.body.code, none.body.detail]).toEqual([503, 'harness_unavailable', 'no online worker advertises the harness'])
  })
  it('a kept reply\'s metadata keeps its context, harness, job and worker, each checked, and nothing else', () => {
    const m = messageOut({
      message_id: A1, thread_id: TID, seq: 2, role: 'assistant', status: 'ok', content: 'hello', provider_id: 'claude-max-acpx', model_id: 'claude-max-acpx/default', usage_id: '9',
      tokens_in: 10, tokens_out: 4, cost_usd: '0.000000', created_at: T,
      metadata: { latency_ms: 9000, context: { ...CONTEXT, extra: RAW_KEY }, harness: 'claude-acpx', harness_job_id: JID, worker_id: 'agent-box-1', prompt: 'dropped' },
    })
    expect(m?.metadata).toEqual({ latency_ms: 9000, harness: 'claude-acpx', harness_job_id: JID, worker_id: 'agent-box-1', context: CONTEXT })
    const odd = messageOut({ message_id: A1, thread_id: TID, seq: 2, role: 'assistant', status: 'ok', content: 'x', provider_id: null, model_id: null, usage_id: null, tokens_in: 0, tokens_out: 0, cost_usd: null, created_at: T,
      metadata: { harness: 'https://elsewhere', harness_job_id: RAW_KEY, worker_id: 'Bad Worker', context: { skills_injected: 'three' } } })
    expect(odd?.metadata).toEqual({})
  })
})

describe('the pages show the harnesses (spec 0044)', () => {
  const VIEW: WorkbenchView = { state: 'on', canWrite: true, agents: [], providers: [], models: [], usage: null, connectors: [], marketplace: null, notes: {} }
  const ON: HarnessView = { state: 'on', workers: WORKERS as WbHarnessWorkers, note: null }
  it('/connect\'s card lists each worker with its host label, harnesses, state and heartbeat, the queue, and Quick Connect for each subscription', () => {
    const html = renderToStaticMarkup(createElement(ConnectClient, { view: VIEW, harness: ON, initialTab: 'models', initialModelsView: 'harnesses' }))
    // Spec 0049 + single-screen Harnesses view: the workers' panel sits beside subscription Quick Connect cards.
    expect(html).toContain('Harness workers <small class="muted">acpx</small>')
    expect(html).toContain('<b>Agent box 1</b><small><code>agent-box</code> · agent-box-1</small>')
    expect(html).toContain('<span class="hx-chip">claude-acpx</span><span class="hx-chip">codex-acpx</span>')
    expect(html).toMatch(/class="hx-state s-online"><span class="wb-dot" aria-hidden="true"><\/span>online<\/span><small class="hx-w-hb"[^>]*>12s ago<\/small>/)
    expect(html).toContain('class="hx-state s-busy"')
    expect(html).toContain(`<code class="hx-w-job" title="The job this worker is running">${JID}</code>`)
    expect(html).toContain('<b>1</b> queued')
    expect(html).toContain('2 / 2 online')
    for (const q of QUICK_HARNESSES) expect(html).toContain(`<b>${q.display_name}</b>`)
    expect(html.match(/Quick Connect<\/button>/g)).toHaveLength(2)
    expect(html.slice(html.indexOf('<section class="hx-card"'))).not.toMatch(/openbao:|secret_ref|Secret Ref|key_hint/)
    for (const q of QUICK_HARNESSES) expect(html).toMatch(new RegExp(`data-entry="harness"><div class="wb-pv-top"><span class="wb-pmono brand-tile" aria-hidden="true"><svg[^>]*data-brand="${q.harness === 'claude-acpx' ? 'claude' : 'codex'}"`))
  })
  it('a saved subscription shows as connected; no worker is an honest empty state with the command to start one; a viewer is told it is an admin\'s', () => {
    const saved = { provider_id: 'claude-max-acpx', display_name: 'Claude Max (acpx)', kind: 'acpx_harness', base_url: 'acpx://claude-acpx', secret_ref: null, key_hint: null, enabled: true, status: 'connected', latency_ms: null, last_checked_at: null, has_secret_ref: false, created_at: T, updated_at: T, secret_status: 'subscription_harness', harness: 'claude-acpx' }
    const html = renderToStaticMarkup(createElement(ConnectClient, {
      view: { ...VIEW, providers: [saved] as never, models: [{ model_id: 'claude-max-acpx/default', provider_id: 'claude-max-acpx', display_name: 'd', context_window: null, capabilities: [], enabled: true, updated_at: T }] },
      harness: { state: 'on', workers: { ...WORKERS, workers: [], count: 0, online: 0 } as WbHarnessWorkers, note: null }, initialTab: 'models', initialModelsView: 'harnesses',
    }))
    expect(html.match(/Quick Connect<\/button>/g)).toHaveLength(1)
    expect(html).toContain('<span class="wb-pill ps-connected"><span class="wb-dot" aria-hidden="true"></span>connected</span>')
    expect(html).toContain('<strong>No acpx worker has registered.</strong>')
    expect(html).toContain('python -m loop_engine worker --hub-url … --token-file … --worker-id agent-box-1 --harnesses claude-acpx,codex-acpx')
    expect(html).toMatch(/<code>acpx:\/\/claude-acpx<\/code><span class="wb-tag wb-secret ok"[^>]*>Subscription · no key<\/span>/)
    const ro = renderToStaticMarkup(createElement(ConnectClient, { view: { ...VIEW, canWrite: false }, harness: { state: 'viewer', workers: null, note: null }, initialTab: 'models', initialModelsView: 'harnesses' }))
    expect(ro).toContain('The acpx workers and their jobs are shown to admins (lab-admins) only.')
    expect(ro).not.toContain('hx-workers')
    expect(ro).toMatch(/<button type="button" class="btn sm primary" disabled=""[^>]*title="Quick Connect needs loop control on and an admin/)
  })
  it('/chat\'s provenance pill names the injected skills and facts, the ontology and the harness; a pending job says where it runs', () => {
    expect(provenanceText(CONTEXT, 'claude-acpx')).toBe('3 skills · 4 facts · ontology v2.0 · via claude-acpx')
    expect(provenanceText({ ...CONTEXT, skills_injected: 1, facts_injected: 1, skills: ['tdd'] })).toBe('1 skill · 1 fact · ontology v2.0')
    expect(provenanceTitle(CONTEXT, null)).toBe('Skills injected: tdd, code-review, release-notes. 4 facts injected. Ontology 2.0.')
    const pill = renderToStaticMarkup(createElement(ProvenancePill, { turn: { result: HARNESS_TURN as unknown as WbChatResult } }))
    expect(pill).toContain('aria-label="Skills injected: tdd, code-review, release-notes. 4 facts injected. Ontology 2.0. Run via claude-acpx."')
    expect(pill).toContain('3 skills · 4 facts · ontology v2.0 · via claude-acpx')
    expect(renderToStaticMarkup(createElement(ProvenancePill, { turn: {} }))).toBe('')
    expect(pendingText('claude-acpx', 'running', 'agent-box-1')).toBe('Running via claude-acpx on agent-box-1…')
    expect(pendingText('codex-acpx', 'queued', null)).toBe('Queued for codex-acpx: waiting for a worker…')
    expect([heartbeatAge(12), heartbeatAge(240), heartbeatAge(7200), heartbeatAge(null)]).toEqual(['12s ago', '4m ago', '2h ago', 'never'])
    const src = readFileSync('src/components/ChatWorkspaceClient.tsx', 'utf8')
    expect(src).toContain('harnessJobPath(id)')
    expect(src).toMatch(/return \(\) => \{ stop = true; if \(timer\) clearTimeout\(timer\) \}/)
  })
})

describe('a run\'s lease and its steps\' origins (spec 0044)', () => {
  const LEASE = { owner: 'loop-engine:serve-1', expires_at: '2026-12-06T09:01:30.000000Z', heartbeat_at: '2026-12-06T09:00:48.000000Z', state: 'active' as const }
  const NOW = Date.parse('2026-12-06T09:01:00.000000Z')
  it('reads loop-engine\'s lease and each step an engine decided or a harness ran, checked', () => {
    expect(leaseOut(LEASE)).toEqual(LEASE)
    expect(leaseOut({ ...LEASE, state: 'stolen' })).toBeNull()
    expect(leaseOut({ ...LEASE, owner: 'two words' })).toBeNull()
    expect(originsOut([{ step_index: 0, node_id: 'build', engine: null, harness: null }, { step_index: 1, node_id: 'blast', engine: 'blast_radius', harness: null }, { step_index: 2, node_id: 'build', engine: null, harness: 'codex-acpx' }, { step_index: 3, node_id: 'x', engine: 'magic' }]))
      .toEqual([{ step_index: 1, node_id: 'blast', engine: 'blast_radius', harness: null }, { step_index: 2, node_id: 'build', engine: null, harness: 'codex-acpx' }])
    const d = diagnosticsOut({ run: { dry_run: false, lease: LEASE }, steps: [{ step_index: 1, node_id: 'blast', engine: 'blast_radius', harness: null }], diagnostics: { stall: { state: 'moving', stalled: false, active: true, idle_steps: 0, threshold: 3, reason: 'ok' }, fault_localization: { first_deviation_node: null, first_deviation: null, trusted_nodes: [], affected_nodes: [], recovery_frontier_node: null, recovery_action: null, checkpoint_next_node: null, basis: 'graph', summary: 'fine' } } })
    expect([d?.lease, d?.origins.length]).toEqual([LEASE, 1])
    expect(originOf(d!.origins, { step_index: 1, node_id: 'blast' })?.engine).toBe('blast_radius')
  })
  it('the Lease panel shows the owner, its state, the heartbeat\'s age and the expiry; a step\'s badge says deterministic or via a harness', () => {
    const html = renderToStaticMarkup(createElement(LeasePanel, { lease: LEASE, now: NOW }))
    expect(html).toContain('<section class="lease-card l-active" aria-label="Lease">')
    expect(html).toContain('<span class="lease-pill l-active"><span class="wb-dot" aria-hidden="true"></span>held</span>')
    expect(html).toContain('<code>loop-engine:serve-1</code>')
    expect(html).toContain('12s ago')
    expect(html).toContain('2026-12-06 09:01:30 UTC (in 30s)')
    expect(renderToStaticMarkup(createElement(LeasePanel, { lease: null, now: NOW }))).toBe('')
    expect(renderToStaticMarkup(createElement(OriginBadge, { origin: { step_index: 1, node_id: 'blast', engine: 'blast_radius', harness: null } }))).toContain('deterministic · blast_radius')
    expect(renderToStaticMarkup(createElement(OriginBadge, { origin: { step_index: 2, node_id: 'build', engine: null, harness: 'codex-acpx' } }))).toContain('via codex-acpx')
    const run = { run_id: 'r1', graph_id: 'g/v1', status: 'RUNNING' as const, final_node: null, total_tokens_in: 0, total_tokens_out: 0, created_at: T, updated_at: T, finished_at: null, receipt_sha256: null, lease: { ...LEASE, state: 'expired' as const } }
    const cockpit = renderToStaticMarkup(createElement(RunDetailCockpit, { run, steps: [], events: [], topology: null, topologyNote: 'off', tables: null, now: NOW }))
    expect(cockpit).toContain('<section class="lease-card l-expired" aria-label="Lease">')
  })
  it('the run reader takes the lease from loop.runs through to_jsonb, so a schema from before it reads as no lease', () => {
    for (const col of ['lease_owner', 'lease_expires_at', 'heartbeat_at']) expect(RUN_SQL).toContain(`(to_jsonb(r) ->> '${col}')`)
    expect(RUN_SQL).toContain("THEN 'none'")
    expect(RUN_SQL).not.toMatch(/r\.lease_owner|r\.heartbeat_at/)
  })
  it('a judge may name a deterministic engine; the topology keeps it and the inspector says so', () => {
    const t = graphTopology({ name: 'g.json', valid: true, id: 'g/v1', format: 'loop-engine-graph/v1', entry: 'build', nodes: [{ id: 'build', kind: 'worker', agent: 'builder-core' }, { id: 'blast', kind: 'judge', engine: 'blast_radius' }, { id: 'odd', kind: 'judge', engine: 'magic' }], edges: [{ from: 'build', to: 'blast', on: null }] })
    expect(t && t.valid && t.nodes.map((n) => n.engine ?? null)).toEqual([null, 'blast_radius', null])
    const facts = t && t.valid ? inspectNode(t, 'blast')!.facts : []
    expect(facts).toContainEqual({ label: 'Engine', value: 'blast_radius (deterministic, no model)' })
    expect(t && t.valid ? inspectNode(t, 'build')!.facts : []).toContainEqual({ label: 'Agent', value: 'builder-core' })
  })
  it('the styles keep the new parts on the slate tokens and wrap them on a narrow screen', () => {
    const css = readFileSync('src/styles/app.css', 'utf8')
    expect(css).toContain('/* Spec 0044: the acpx subscription harnesses on /connect, a harness reply\'s provenance on /chat, and a run\'s lease */')
    expect(css).toMatch(/\.hx-quick \{[^}]*minmax\(min\(320px, 100%\), 1fr\)/)
    expect(css).toMatch(/\.hx-cmd \{[^}]*overflow-x: auto/)
  })
})
