import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { POST as chat } from '@/app/api/v1/workbench/chat/route'
import { GET as listThreads, POST as createThread } from '@/app/api/v1/workbench/chat/threads/route'
import { GET as getThread, PATCH as patchThread } from '@/app/api/v1/workbench/chat/threads/[threadId]/route'
import { CHAT_CODES, checkChat, checkThreadCreate, checkThreadPatch, checkThreadQuery, messageOut, threadOut } from '@/lib/workbench-chat'
import { WB_REASONS, isWorkbenchPath } from '@/lib/workbench-control'
import { factDraftFrom, factReady, firstLine, taskBody, taskDraftFrom, threadHistory, threadsQuery, type WbChatThreadMessage } from '@/lib/chat-threads'
import { BUNDLED_ONTOLOGY } from '@/lib/ontology'
import type { WbAgent, WorkbenchView } from '@/lib/workbench-catalog'
import { ChatWorkspaceClient } from '@/components/ChatWorkspaceClient'
import { AssertFactDrawer, CreateTaskDrawer } from '@/components/ChatActionDrawers'

// Spec 0043: /chat's threads. /api/v1/workbench/chat/threads and the thread a turn names, against a loopback mock of
// `loop-engine serve`; the helpers that turn kept messages into history and replies into drafts; and the page.
const SECRET = 'oidc-threads-test-secret'
const TOKEN = 'loop-engine-threads-token-0123456789'
const SITE = 'https://hub.example.com'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const dir = mkdtempSync(path.join(tmpdir(), 'hub-threads-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
const T = '2026-12-05T09:00:00.000000+00:00'
const TID = 'ct-0123456789abcdef01234567'
const U1 = 'cm-aaaaaaaaaaaaaaaaaaaaaaaa'
const A1 = 'cm-bbbbbbbbbbbbbbbbbbbbbbbb'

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

function req(method: string, url: string, body?: unknown, opts: { cookie?: string | null; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(opts.headers ?? {}) }
  const cookie = opts.cookie === undefined ? ADMIN : opts.cookie
  if (cookie !== null) headers.cookie = `hub_session=${cookie}`
  return new Request(`${SITE}${url}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
}
const json = async (r: Response) => ({ status: r.status, body: await r.json() })
const params = (threadId: string) => ({ params: Promise.resolve({ threadId }) })
/** The sentence a check refused with (Refused keeps it in `detail`). */
const detailOf = (f: () => unknown): string => { try { f() } catch (e) { return (e as { detail?: string }).detail ?? String(e) } return '' }

const THREAD = { thread_id: TID, agent_id: 'builder-core', title: 'Plan the release', task_id: 'spec-0043.tasks', run_id: null, archived: false, message_count: 4, last_message_at: T, created_at: T, updated_at: T }
const msg = (over: Partial<WbChatThreadMessage>): WbChatThreadMessage => ({
  message_id: U1, thread_id: TID, seq: 1, role: 'user', status: 'ok', content: 'Plan the release', provider_id: null, model_id: null, usage_id: null,
  tokens_in: 0, tokens_out: 0, cost_usd: null, created_at: T, metadata: { redacted: false }, ...over,
})
const MESSAGES = [
  msg({}),
  msg({ message_id: A1, seq: 2, role: 'assistant', content: '## Ship spec 0043\nThreads first, then the graph.', provider_id: 'openai', model_id: 'gpt-6-sol', usage_id: '7', tokens_in: 120, tokens_out: 30, cost_usd: '0.000600', metadata: { finish_reason: 'stop', latency_ms: 12, redacted: false } }),
  msg({ message_id: 'cm-cccccccccccccccccccccccc', seq: 3, content: 'and again' }),
  msg({ message_id: 'cm-dddddddddddddddddddddddd', seq: 4, role: 'system', status: 'blocked', content: 'the agent\'s requests-a-minute ceiling is 0', metadata: { code: 'rpm_denied', http_status: 403, redacted: false } }),
]
const TURN = {
  agent_id: 'builder-core', agent_name: 'Builder Core', provider_id: 'openai', provider_name: 'OpenAI', provider_kind: 'openai',
  model_id: 'gpt-6-sol', reply: 'hello', reply_truncated: false, finish_reason: 'stop', tokens_in: 120, tokens_out: 30, cost_usd: '0.000600',
  latency_ms: 12, usage_recorded: true, truncated: false, thread_id: TID, user_message_id: U1, assistant_message_id: A1, thread_created: true,
  history_recorded: true, usage_id: '7',
}

describe('/api/v1/workbench/chat/threads (spec 0043)', () => {
  it('is off with no call while loop control is off', async () => {
    setEnv(false)
    expect((await json(await listThreads(req('GET', '/api/v1/workbench/chat/threads')))).body.reason).toBe('loop_control_not_configured')
    expect((await json(await getThread(req('GET', `/api/v1/workbench/chat/threads/${TID}`), params(TID)))).status).toBe(503)
    expect(isWorkbenchPath('/api/v1/workbench/chat/threads')).toBe(true)
    expect(seen).toEqual([])
  })
  it('is an admin\'s only, even to read, and a change comes from this site, before any call', async () => {
    expect((await json(await listThreads(req('GET', '/api/v1/workbench/chat/threads', undefined, { cookie: null })))).status).toBe(401)
    const viewer = await json(await listThreads(req('GET', '/api/v1/workbench/chat/threads', undefined, { cookie: VIEWER })))
    expect([viewer.status, viewer.body.reason]).toEqual([403, 'forbidden_admin_required'])
    expect((await json(await createThread(req('POST', '/api/v1/workbench/chat/threads', { agent_id: 'builder-core' }, { headers: { origin: 'https://evil.example' } })))).body.reason).toBe('forbidden_cross_origin')
    expect((await json(await patchThread(req('PATCH', `/api/v1/workbench/chat/threads/${TID}`, { archived: true }, { headers: { 'x-central-hub-action': '0' } }), params(TID)))).status).toBe(403)
    expect(seen).toEqual([])
  })
  it('refuses a bad id, query or body with 400 naming the field, never the value, before any call', async () => {
    const bad = [
      await getThread(req('GET', '/api/v1/workbench/chat/threads/not-a-thread'), params('not-a-thread')),
      await listThreads(req('GET', '/api/v1/workbench/chat/threads?agent_id=Bad%20Id')),
      await listThreads(req('GET', '/api/v1/workbench/chat/threads?include_archived=maybe')),
      await listThreads(req('GET', `/api/v1/workbench/chat/threads?${RAW_KEY}=1`)),
      await listThreads(req('GET', '/api/v1/workbench/chat/threads?limit=0')),
      await getThread(req('GET', `/api/v1/workbench/chat/threads/${TID}?x=1`), params(TID)),
      await createThread(req('POST', '/api/v1/workbench/chat/threads', { agent_id: 'builder-core', title: RAW_KEY.slice(0, 60) })),
      await createThread(req('POST', '/api/v1/workbench/chat/threads', { agent_id: 'builder-core', [RAW_KEY]: 1 })),
      await createThread(req('POST', '/api/v1/workbench/chat/threads', { agent_id: 'builder-core', title: 'x'.repeat(121) })),
      await createThread(req('POST', '/api/v1/workbench/chat/threads', { agent_id: 'builder-core', task_id: 'Not A Task' })),
      await patchThread(req('PATCH', `/api/v1/workbench/chat/threads/${TID}`, {}), params(TID)),
      await patchThread(req('PATCH', `/api/v1/workbench/chat/threads/${TID}`, { archived: 'yes' }), params(TID)),
      await patchThread(req('PATCH', `/api/v1/workbench/chat/threads/${TID}`, { message_count: 0 }), params(TID)),
      await patchThread(req('PATCH', `/api/v1/workbench/chat/threads/${TID}`, { title: 'two\nlines' }), params(TID)),
    ]
    for (const r of bad) {
      const { status, body } = await json(r)
      expect(status).toBe(400)
      expect(JSON.stringify(body)).not.toContain(RAW_KEY.slice(0, 12))
    }
    expect(seen).toEqual([])
  })
  it('lists, makes, reads and changes a thread through loop-engine with the token and the actor, each answer rebuilt', async () => {
    reply = (s) => ({
      status: s.method === 'POST' ? 201 : 200,
      body: s.method === 'GET' && s.url.startsWith('/workbench/chat/threads?') ? { threads: [THREAD], count: 1, total: 1, limit: 100, filters: { agent_id: 'builder-core', include_archived: true } }
        : s.method === 'GET' ? { thread: THREAD, messages: MESSAGES, messages_total: 4, truncated: false }
        : { thread: { ...THREAD, ...(s.body as object) } },
    })
    const list = await json(await listThreads(req('GET', '/api/v1/workbench/chat/threads?agent_id=builder-core&include_archived=true')))
    expect([list.status, list.body.result]).toEqual([200, { threads: [THREAD], count: 1, total: 1, filters: { agent_id: 'builder-core', include_archived: true } }])
    const made = await json(await createThread(req('POST', '/api/v1/workbench/chat/threads', { agent_id: 'builder-core', title: 'Plan the release' })))
    expect([made.status, made.body.result.thread.title]).toEqual([201, 'Plan the release'])
    const detail = await json(await getThread(req('GET', `/api/v1/workbench/chat/threads/${TID}`), params(TID)))
    expect(detail.body.result.messages.map((m: WbChatThreadMessage) => [m.seq, m.role, m.status])).toEqual([[1, 'user', 'ok'], [2, 'assistant', 'ok'], [3, 'user', 'ok'], [4, 'system', 'blocked']])
    const changed = await json(await patchThread(req('PATCH', `/api/v1/workbench/chat/threads/${TID}`, { archived: true, run_id: 'pr-review-1' }), params(TID)))
    expect([changed.body.result.thread.archived, changed.body.result.thread.run_id]).toEqual([true, 'pr-review-1'])
    expect(seen.map((s) => [s.method, s.url, s.auth, s.actor ?? null])).toEqual([
      ['GET', '/workbench/chat/threads?agent_id=builder-core&include_archived=true', `Bearer ${TOKEN}`, null],
      ['POST', '/workbench/chat/threads', `Bearer ${TOKEN}`, 'web:person'],
      ['GET', `/workbench/chat/threads/${TID}`, `Bearer ${TOKEN}`, null],
      ['PATCH', `/workbench/chat/threads/${TID}`, `Bearer ${TOKEN}`, 'web:person'],
    ])
  })
  it('passes loop-engine\'s refusal on as the app\'s fixed sentence, and refuses an answer that is not a thread', async () => {
    reply = () => ({ status: 404, body: { error: `no such thread ${RAW_KEY}` } })
    const missing = await json(await getThread(req('GET', `/api/v1/workbench/chat/threads/${TID}`), params(TID)))
    expect([missing.status, missing.body.reason, missing.body.error]).toEqual([404, 'not_found', WB_REASONS.not_found])
    for (const thread of [{ ...THREAD, thread_id: 'x' }, { ...THREAD, title: 'a\nb' }, { ...THREAD, archived: 'no' }, { ...THREAD, task_id: 'Bad Task' }]) {
      reply = () => ({ status: 200, body: { thread, messages: [], messages_total: 0 } })
      expect((await json(await getThread(req('GET', `/api/v1/workbench/chat/threads/${TID}`), params(TID)))).body.reason).toBe('loop_api_bad_response')
    }
    reply = () => ({ status: 200, body: { thread: THREAD, messages: [msg({ thread_id: 'ct-ffffffffffffffff' })], messages_total: 1 } })
    expect((await json(await getThread(req('GET', `/api/v1/workbench/chat/threads/${TID}`), params(TID)))).body.reason).toBe('loop_api_bad_response')
  })
  it('keeps a message to the contract: a receipt is a system message, its text cleaned, its metadata only the known keys', () => {
    expect(threadOut(THREAD)).toEqual(THREAD)
    expect(messageOut(msg({ role: 'assistant', status: 'blocked' }))).toBeNull()
    expect(messageOut(msg({ content: 'x'.repeat(32_001) }))).toBeNull()
    const receipt = messageOut(msg({ role: 'system', status: 'error', content: 'the provider answered HTTP 500 from https://gw.example.com/v1 at 203.0.113.7', metadata: { code: 'provider_error', http_status: 502, secret: RAW_KEY, nested: { a: 1 } } as never }))
    expect(receipt?.content).toBe('the provider answered HTTP 500 from [url] at [address]')
    expect(receipt?.metadata).toEqual({ code: 'provider_error', http_status: 502 })
  })
})

describe('a chat turn names its thread (spec 0043)', () => {
  it('takes thread_id, checked, and sends it on', async () => {
    expect(checkChat({ agent_id: 'builder-core', messages: [{ role: 'user', content: 'hi' }], thread_id: TID })).toMatchObject({ thread_id: TID })
    expect(detailOf(() => checkChat({ agent_id: 'builder-core', messages: [{ role: 'user', content: 'hi' }], thread_id: 'ct-XYZ' }))).toMatch(/^thread_id /)
    reply = () => ({ status: 200, body: TURN })
    const r = await json(await chat(new Request(`${SITE}/api/v1/workbench/chat`, { method: 'POST', headers: { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', 'content-type': 'application/json', cookie: `hub_session=${ADMIN}` }, body: JSON.stringify({ agent_id: 'builder-core', thread_id: TID, messages: [{ role: 'user', content: 'hi' }] }) })))
    expect(r.body.result).toMatchObject({ thread_id: TID, user_message_id: U1, assistant_message_id: A1, thread_created: true, history_recorded: true, usage_id: '7' })
    expect(seen[0].body).toMatchObject({ thread_id: TID })
  })
  it('a refusal says where it was kept; a thread that is archived, missing or another agent\'s is the app\'s conflict or not found', async () => {
    expect([CHAT_CODES.thread_archived, CHAT_CODES.thread_agent_mismatch, CHAT_CODES.thread_not_found]).toEqual([
      { status: 409, reason: 'conflict' }, { status: 409, reason: 'conflict' }, { status: 404, reason: 'not_found' }])
    reply = () => ({ status: 403, body: { error: 'x', refusal: { code: 'rpm_denied', detail: 'the agent\'s requests-a-minute ceiling is 0', thread_id: TID, user_message_id: U1, assistant_message_id: A1, thread_created: false, history_recorded: true } } })
    const r = await json(await chat(new Request(`${SITE}/api/v1/workbench/chat`, { method: 'POST', headers: { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', 'content-type': 'application/json', cookie: `hub_session=${ADMIN}` }, body: JSON.stringify({ agent_id: 'builder-core', messages: [{ role: 'user', content: 'hi' }] }) })))
    expect(r.body).toMatchObject({ status: 403, code: 'rpm_denied', thread_id: TID, user_message_id: U1, assistant_message_id: A1, history_recorded: true })
  })
})

describe('kept messages become history and replies become drafts (spec 0043)', () => {
  it('sends back answered prompts and their replies only, never a refused prompt or its receipt', () => {
    expect(threadHistory(MESSAGES)).toEqual([{ role: 'user', content: 'Plan the release' }, { role: 'assistant', content: '## Ship spec 0043\nThreads first, then the graph.' }])
    expect(threadHistory([])).toEqual([])
    expect(threadsQuery('builder-core', true)).toBe('/api/v1/workbench/chat/threads?agent_id=builder-core&include_archived=true')
  })
  it('Create Task takes the reply\'s first line as the title, the reply and its source as the description, the agent as assignee', () => {
    const d = taskDraftFrom(MESSAGES[1].content, 'builder-core', THREAD, A1)
    expect(d).toMatchObject({ title: 'Ship spec 0043', assignee_agent_id: 'builder-core', priority: 'p1' })
    expect(d.description).toContain(`From /chat: "Plan the release" (${TID}, ${A1})`)
    expect(taskBody(d)).toEqual({ title: 'Ship spec 0043', description: d.description, priority: 'p1', assignee_agent_id: 'builder-core', labels: ['from-chat'] })
    expect(taskBody({ ...d, title: '  ' })).toBeNull()
    expect(firstLine('- **Bold** item that is long', 10)).toBe('Bold item…')
  })
  it('Assert Fact prefills the agent\'s status, inferred from the reply as evidence, and refuses a credential', () => {
    const d = factDraftFrom(MESSAGES[1].content, 'builder-core', TID, A1, BUNDLED_ONTOLOGY)
    expect(d).toMatchObject({ kind: 'agent', slug: 'builder-core', predicate: 'status', object: 'Ship spec 0043', trust_grade: 'inferred', evidence_kind: 'inferred', evidence_ref: `chat:${TID}/${A1}` })
    expect(factReady(d, BUNDLED_ONTOLOGY)).toBe(true)
    expect(factReady({ ...d, object: `use ${RAW_KEY}` }, BUNDLED_ONTOLOGY)).toBe(false)
    expect(factReady({ ...d, evidence_kind: 'probe' }, BUNDLED_ONTOLOGY)).toBe(false)
  })
  it('the checks restate loop-engine\'s rules for a title, a body and a query', () => {
    expect(checkThreadCreate({ agent_id: 'builder-core' })).toEqual({ agent_id: 'builder-core' })
    expect(checkThreadPatch({ task_id: null, run_id: 'pr-review-1' })).toEqual({ task_id: null, run_id: 'pr-review-1' })
    expect(checkThreadQuery(new URLSearchParams('agent_id=a&limit=200'))).toBe('?agent_id=a&limit=200')
    expect(detailOf(() => checkThreadQuery(new URLSearchParams('agent_id=a&agent_id=b')))).toBe('agent_id is given more than once')
  })
})

const agent = (id: string, over: Partial<WbAgent> = {}): WbAgent => ({
  agent_id: id, display_name: 'Builder Core', handle: `@${id}`, role: 'Builds specs', status: 'idle', owner: 'the owner', soul_md: '', rules: [], skills: ['tdd'], tools: ['hub_orient'],
  primary_model: 'gpt-6-sol', fallback_model: null, rpm_limit: 30, daily_tokens_limit: 1_000_000, daily_cost_usd_limit: null, max_delegation_depth: 1,
  box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false, version: 1, created_at: T, updated_at: T, ...over,
})
const VIEW: WorkbenchView = {
  state: 'on', canWrite: true, agents: [agent('builder-core')],
  providers: [{ provider_id: 'openai', display_name: 'OpenAI', kind: 'openai', base_url: 'https://api.openai.com/v1', secret_ref: 'env:OPENAI_API_KEY', key_hint: null, enabled: true, status: 'connected', latency_ms: 10, last_checked_at: T, created_at: T, updated_at: T, has_secret_ref: true, secret_status: 'ready' }] as never,
  models: [{ model_id: 'gpt-6-sol', provider_id: 'openai', display_name: 'GPT', context_window: null, capabilities: [], enabled: true, updated_at: T, input_cost_per_mtok: null, output_cost_per_mtok: null }] as never,
  usage: null, notes: {},
}

describe('the /chat page keeps threads (spec 0043)', () => {
  it('an admin gets the Threads column with + New thread and Show archived; a viewer is told threads are an admin\'s', () => {
    const html = renderToStaticMarkup(createElement(ChatWorkspaceClient, { view: VIEW, initialAgent: 'builder-core', initialThread: TID }))
    expect(html).toContain('class="ch-ws with-threads"')
    expect(html).toContain('aria-label="Builder Core&#x27;s threads"')
    expect(html).toMatch(/class="btn sm primary ch-th-new"[^>]*>.*New thread<\/button>/)
    expect(html).toContain('Show archived')
    expect(html).toContain('Reading threads…')
    const ro = renderToStaticMarkup(createElement(ChatWorkspaceClient, { view: { ...VIEW, canWrite: false } }))
    expect(ro).not.toContain('ch-threads')
    expect(ro).toContain('Threads are kept for admins only.')
  })
  it('the drawers open prefilled from a reply: Create Task with the agent as assignee, Assert Fact reading the ontology', () => {
    const ref = { content: MESSAGES[1].content, message_id: A1, agent: VIEW.agents![0], thread: THREAD }
    const task = renderToStaticMarkup(createElement(CreateTaskDrawer, { reply: ref, agents: VIEW.agents!, onClose: () => {}, onLinked: () => {} }))
    expect(task).toContain('Create a task from this reply')
    expect(task).toContain('value="Ship spec 0043"')
    expect(task).toContain('<option value="builder-core" selected="">Builder Core (builder-core)</option>')
    expect(task).toContain(`Links to <code>${TID}</code>`)
    const fact = renderToStaticMarkup(createElement(AssertFactDrawer, { reply: ref, onClose: () => {} }))
    expect(fact).toContain('Assert a fact from this reply')
    expect(fact).toContain('Reading the ontology…')
  })
  it('the page sends only through the app\'s routes, and the styles stack the threads on a narrow screen', () => {
    for (const f of ['src/components/ChatWorkspaceClient.tsx', 'src/components/ChatActionDrawers.tsx']) {
      const src = readFileSync(f, 'utf8')
      expect(src.startsWith("'use client'")).toBe(true)
      expect(src).not.toMatch(/fetch\(/)
    }
    const drawers = readFileSync('src/components/ChatActionDrawers.tsx', 'utf8')
    for (const route of ["'/api/v1/workbench/tasks'", "'/api/v1/workbench/facts'", "'/api/v1/workbench/ontology'", 'threadPath(']) expect(drawers).toContain(route)
    const css = readFileSync('src/styles/app.css', 'utf8')
    expect(css).toContain('/* Spec 0043: /chat\'s threads, the reply actions and their drawers */')
    expect(css).toMatch(/@media \(max-width: 900px\) \{\s*\.ch-ws\.with-threads \{ grid-template-columns: minmax\(0, 1fr\); \}/)
  })
})
