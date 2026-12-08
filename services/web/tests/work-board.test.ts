import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { GET as listTasks, POST as createTask } from '@/app/api/v1/workbench/tasks/route'
import { GET as getTask, PATCH as patchTask } from '@/app/api/v1/workbench/tasks/[taskId]/route'
import { POST as claimTask } from '@/app/api/v1/workbench/tasks/[taskId]/claim/route'
import { POST as releaseTask } from '@/app/api/v1/workbench/tasks/[taskId]/release/route'
import { POST as handoffTask } from '@/app/api/v1/workbench/tasks/[taskId]/handoff/route'
import { POST as commentTask } from '@/app/api/v1/workbench/tasks/[taskId]/comment/route'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { proxy } from '@/proxy'
import { isWorkbenchPath } from '@/lib/workbench-control'
import { actorFor, checkTaskQuery } from '@/lib/work-board'
import {
  ACTOR_RE, LABEL_RE, PRIORITIES, REPO_RE, TASK_STATUSES, RUN_ID_RE, SPEC_REF_RE, TASK_ID_RE, columns, countsLine, eventLine, filterTasks, looksLikeCredential, progress, taskListOut,
  type WorkBoardView, type WorkEvent, type WorkTask,
} from '@/lib/work-board-catalog'
import { WorkBoardClient } from '@/components/WorkBoardClient'

// Spec 0039: the task board's routes (/api/v1/workbench/tasks/*), their checks restated from loop-engine's
// work_store.py, and the /work board. A live loopback mock stands in for `loop-engine serve`.
const jar = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) }) }))
const { default: WorkPage } = await import('@/app/work/page')

const SECRET = 'oidc-work-board-secret'
const TOKEN = 'loop-engine-test-token-0123456789'
const SITE = 'https://hub.example.com'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const dir = mkdtempSync(path.join(tmpdir(), 'hub-work-board-'))
const TOKEN_FILE = path.join(dir, 'token')
const OIDC_SECRET_FILE = path.join(dir, 'client-secret')
writeFileSync(TOKEN_FILE, TOKEN + '\n')
writeFileSync(OIDC_SECRET_FILE, SECRET)

type Seen = { method: string; url: string; auth: string | undefined; body: unknown }
let seen: Seen[] = []
let reply: (s: Seen) => { status: number; body?: unknown } = () => ({ status: 200, body: {} })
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
  delete process.env.HUB_FACTS_DSN
  if (on) { process.env.LOOP_ENGINE_API_URL = BASE; process.env.LOOP_ENGINE_API_TOKEN_FILE = TOKEN_FILE } else { delete process.env.LOOP_ENGINE_API_URL; delete process.env.LOOP_ENGINE_API_TOKEN_FILE }
}
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: {} }); jar.value = undefined; setEnv() })

const session = (groups: string[], name = 'Rex.Builder@lab') => seal({ sub: 'u1', name, groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])

function req(method: string, p: string, body?: unknown, opts: { cookie?: string | null; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(opts.headers ?? {}) }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const cookie = opts.cookie === undefined ? ADMIN : opts.cookie
  if (cookie !== null) headers.cookie = `hub_session=${cookie}`
  return new Request(SITE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
}
const id = (taskId = 'spec-0039-board') => ({ params: Promise.resolve({ taskId }) })
const json = async (r: Response) => ({ status: r.status, body: await r.json() })

const AT = '2026-12-05T12:00:00.000000+00:00'
const task = (over: Partial<WorkTask> = {}): WorkTask => ({
  id: 'spec-0039-board', title: 'Build the /work board', description: 'Kanban and a queue.', status: 'in_progress', priority: 'p0',
  assignee_agent_id: 'rex', created_by: 'owner', claimed_by: 'rex', claimed_at: AT, parent_task_id: null, run_id: 'run-42', repo: 'central-hub-app',
  spec_ref: 'SPEC-0039', labels: ['ui'], acceptance: [{ text: 'Kanban', done: true }, { text: 'Table', done: false }], version: 3, created_at: AT, updated_at: AT,
  depends_on: [], blocked_by: [], dag_ready: false, ...over,
})
const event = (seq: number, over: Partial<WorkEvent> = {}): WorkEvent => ({ seq, task_id: 'spec-0039-board', kind: 'created', actor: 'owner', from_agent: null, to_agent: null, body: '', meta: {}, created_at: AT, ...over })
const COUNTS = { backlog: 1, ready: 3, in_progress: 2, review: 1, blocked: 1, done: 4, cancelled: 2 }
const LIST = { tasks: [task()], count: 1, total: 1, limit: 200, counts_by_status: COUNTS }
const WRITE = { task: task({ version: 4 }), events: [event(9, { kind: 'claimed', actor: 'rex' })] }

const EVERY: { name: string; write: boolean; send: (o?: Parameters<typeof req>[3]) => Promise<Response>; engine: [string, string, unknown] }[] = [
  { name: 'tasks.list', write: false, send: (o) => listTasks(req('GET', '/api/v1/workbench/tasks?status=ready&limit=50', undefined, o)), engine: ['GET', '/workbench/tasks?status=ready&limit=50', LIST] },
  { name: 'tasks.create', write: true, send: (o) => createTask(req('POST', '/api/v1/workbench/tasks', { title: 'Build the /work board', priority: 'p0', acceptance: [{ text: 'Kanban' }] }, o)), engine: ['POST', '/workbench/tasks', WRITE] },
  { name: 'tasks.get', write: false, send: (o) => getTask(req('GET', '/api/v1/workbench/tasks/spec-0039-board', undefined, o), id()), engine: ['GET', '/workbench/tasks/spec-0039-board', { task: task(), events: [event(1)], events_total: 1 }] },
  { name: 'tasks.update', write: true, send: (o) => patchTask(req('PATCH', '/api/v1/workbench/tasks/spec-0039-board', { expected_version: 3, status: 'review' }, o), id()), engine: ['PATCH', '/workbench/tasks/spec-0039-board', WRITE] },
  { name: 'tasks.claim', write: true, send: (o) => claimTask(req('POST', '/api/v1/workbench/tasks/spec-0039-board/claim', { expected_version: 3 }, o), id()), engine: ['POST', '/workbench/tasks/spec-0039-board/claim', WRITE] },
  { name: 'tasks.release', write: true, send: (o) => releaseTask(req('POST', '/api/v1/workbench/tasks/spec-0039-board/release', {}, o), id()), engine: ['POST', '/workbench/tasks/spec-0039-board/release', WRITE] },
  { name: 'tasks.handoff', write: true, send: (o) => handoffTask(req('POST', '/api/v1/workbench/tasks/spec-0039-board/handoff', { to_agent: 'neon', note: 'Ready for review.', status: 'review' }, o), id()), engine: ['POST', '/workbench/tasks/spec-0039-board/handoff', WRITE] },
  { name: 'tasks.comment', write: true, send: (o) => commentTask(req('POST', '/api/v1/workbench/tasks/spec-0039-board/comment', { body: 'Looks good.' }, o), id()), engine: ['POST', '/workbench/tasks/spec-0039-board/comment', WRITE] },
]

describe('/api/v1/workbench/tasks/* (spec 0039)', () => {
  it('is off with no call while loop control is off, whoever asks, and the sign-in proxy lets it through to say so', async () => {
    setEnv(false)
    for (const op of EVERY) {
      for (const o of [{}, { cookie: null }, { headers: { origin: 'https://evil.example' } }]) {
        const { status, body } = await json(await op.send(o))
        expect([status, body.reason], op.name).toEqual([503, 'loop_control_not_configured'])
      }
    }
    expect(seen).toEqual([])
    expect(isWorkbenchPath('/api/v1/workbench/tasks/t1/claim')).toBe(true)
    const at = (p: string, method = 'GET') => proxy(new NextRequest(SITE + p, { method }))
    expect(at('/api/v1/workbench/tasks').headers.get('x-middleware-next')).toBe('1')
    expect(at('/api/v1/workbench/tasks/t1/handoff', 'POST').headers.get('x-middleware-next')).toBe('1')
    setEnv(true)
    expect(at('/api/v1/workbench/tasks').status).toBe(401)
  })
  it('an admin\'s request reaches loop-engine once with the token, the method, the path and the signed-in actor, and its answer is kept to the contract', async () => {
    for (const op of EVERY) {
      const [method, upstream, answer] = op.engine
      seen = []
      reply = () => ({ status: op.name === 'tasks.create' ? 201 : 200, body: { ...(answer as object), extra: 'dropped' } })
      const { status, body } = await json(await op.send())
      expect(status, op.name).toBe(op.name === 'tasks.create' ? 201 : 200)
      expect(body.ok, op.name).toBe(true)
      expect(JSON.stringify(body), op.name).not.toContain('dropped')
      expect(seen.length, op.name).toBe(1)
      expect([seen[0].method, seen[0].url, seen[0].auth], op.name).toEqual([method, upstream, `Bearer ${TOKEN}`])
      if (op.write) expect((seen[0].body as Record<string, unknown>).actor, op.name).toBe('rex.builder-lab')
    }
    expect(seen.at(-1)!.body).toEqual({ body: 'Looks good.', actor: 'rex.builder-lab' })
  })
  it('the actor is always the signed-in person\'s own name, never one the page sends', async () => {
    expect(actorFor({ name: 'Rex.Builder@lab', sub: 'x' })).toBe('rex.builder-lab')
    expect(actorFor({ name: 'neon', sub: 'x' })).toBe('neon')
    expect(actorFor({ name: '', sub: '__' })).toBe('owner')
    expect(actorFor({ name: '***', sub: 'x' })).toBe('owner')
    expect(actorFor(null)).toBe('owner')
    expect(actorFor({ name: 'a'.repeat(90), sub: 'x' })).toBe('a'.repeat(64))
    const { status, body } = await json(await claimTask(req('POST', '/api/v1/workbench/tasks/t1/claim', { actor: 'codex' }), id('t1')))
    expect([status, body.reason]).toEqual([400, 'bad_request'])
    expect(body.error).not.toContain('codex')
    expect(seen).toEqual([])
  })
  it('a viewer may read but not change; signed out is 401; a change from another site is 403; none of them calls', async () => {
    reply = () => ({ status: 200, body: LIST })
    expect((await json(await EVERY[0].send({ cookie: VIEWER }))).status).toBe(200)
    seen = []
    for (const op of EVERY.filter((o) => o.write)) {
      expect((await json(await op.send({ cookie: VIEWER }))).body.reason, op.name).toBe('forbidden_admin_required')
      expect((await json(await op.send({ cookie: null }))).body.reason, op.name).toBe('sign_in_required')
      expect((await json(await op.send({ headers: { origin: 'https://evil.example' } }))).body.reason, op.name).toBe('forbidden_cross_origin')
      expect((await json(await op.send({ headers: { 'x-central-hub-action': '0' } }))).status, op.name).toBe(403)
    }
    expect((await json(await EVERY[0].send({ cookie: null }))).status).toBe(401)
    expect(seen).toEqual([])
  })
  it('refuses a bad id, query or body with 400 naming the field, never its value, and text that looks like a credential, before any call', async () => {
    const bad: [string, Promise<Response>][] = [
      ['id', getTask(req('GET', '/api/v1/workbench/tasks/Bad%20Id'), id('Bad Id'))],
      ['query', listTasks(req('GET', '/api/v1/workbench/tasks?owner=rex'))],
      ['query twice', listTasks(req('GET', '/api/v1/workbench/tasks?status=ready&status=done'))],
      ['status', listTasks(req('GET', '/api/v1/workbench/tasks?status=doing'))],
      ['limit', listTasks(req('GET', '/api/v1/workbench/tasks?limit=501'))],
      ['query on one', getTask(req('GET', '/api/v1/workbench/tasks/t1?x=1'), id('t1'))],
      ['no title', createTask(req('POST', '/api/v1/workbench/tasks', { priority: 'p1' }))],
      ['closed', createTask(req('POST', '/api/v1/workbench/tasks', { title: 'x', status: 'done' }))],
      ['priority', createTask(req('POST', '/api/v1/workbench/tasks', { title: 'x', priority: 'urgent' }))],
      ['labels', createTask(req('POST', '/api/v1/workbench/tasks', { title: 'x', labels: Array.from({ length: 21 }, (_, i) => `l${i}`) }))],
      ['criterion', createTask(req('POST', '/api/v1/workbench/tasks', { title: 'x', acceptance: [{ text: 'a', done: 'yes' }] }))],
      ['key in title', createTask(req('POST', '/api/v1/workbench/tasks', { title: `use ${RAW_KEY}` }))],
      ['key in description', createTask(req('POST', '/api/v1/workbench/tasks', { title: 'x', description: `token\nBearer abcdefgh12345678` }))],
      ['no version', patchTask(req('PATCH', '/api/v1/workbench/tasks/t1', { status: 'review' }), id('t1'))],
      ['run id', patchTask(req('PATCH', '/api/v1/workbench/tasks/t1', { expected_version: 1, run_id: 'bad run' }), id('t1'))],
      ['force no reason', claimTask(req('POST', '/api/v1/workbench/tasks/t1/claim', { force: true }), id('t1'))],
      ['reason no force', claimTask(req('POST', '/api/v1/workbench/tasks/t1/claim', { force_reason: 'stalled' }), id('t1'))],
      ['handoff to self', handoffTask(req('POST', '/api/v1/workbench/tasks/t1/handoff', { to_agent: 'rex.builder-lab', note: 'x' }), id('t1'))],
      ['handoff closes', handoffTask(req('POST', '/api/v1/workbench/tasks/t1/handoff', { to_agent: 'neon', note: 'x', status: 'done' }), id('t1'))],
      ['handoff no note', handoffTask(req('POST', '/api/v1/workbench/tasks/t1/handoff', { to_agent: 'neon' }), id('t1'))],
      ['empty comment', commentTask(req('POST', '/api/v1/workbench/tasks/t1/comment', { body: '   ' }), id('t1'))],
      ['key in comment', commentTask(req('POST', '/api/v1/workbench/tasks/t1/comment', { body: `ghp_${'a'.repeat(36)}` }), id('t1'))],
    ]
    for (const [what, p] of bad) {
      const { status, body } = await json(await p)
      expect([status, body.reason], what).toEqual([400, 'bad_request'])
      expect(JSON.stringify(body), what).not.toContain('Zq9Zq9')
      expect(JSON.stringify(body), what).not.toContain('abcdefgh12345678')
    }
    expect((await json(await createTask(req('POST', '/api/v1/workbench/tasks', { title: `use ${RAW_KEY}` })))).body.error).toContain('title looks like it holds a credential')
    expect(seen).toEqual([])
    expect(checkTaskQuery(new URLSearchParams('label=ui&assignee=neon&priority=p0&repo=central-hub-app&limit=10'))).toBe('?label=ui&assignee=neon&priority=p0&repo=central-hub-app&limit=10')
    expect(looksLikeCredential('commit 4f0c2a9e1b7d3c5a6e8f0a1b2c3d4e5f6a7b8c9d')).toBe(false)
  })
  it('loop-engine\'s 409 is passed on as conflict, a 404 as not_found, and an answer outside the contract is a 502', async () => {
    reply = () => ({ status: 409, body: { error: 'the task is claimed by another agent; claim it with force and a force_reason' } })
    let r = await json(await claimTask(req('POST', '/api/v1/workbench/tasks/t1/claim', {}), id('t1')))
    expect([r.status, r.body.reason, r.body.error]).toEqual([409, 'conflict', 'the id is taken, the row changed since it was read, or another agent holds the task'])
    reply = () => ({ status: 404, body: { error: 'no such task' } })
    r = await json(await getTask(req('GET', '/api/v1/workbench/tasks/t1'), id('t1')))
    expect([r.status, r.body.reason]).toEqual([404, 'not_found'])
    for (const broken of [{ ...WRITE, task: { ...task(), claimed_at: null } }, { ...WRITE, task: { ...task(), status: 'doing' } }, { ...WRITE, events: [{ ...event(1), kind: 'deleted' }] }, { task: task() }]) {
      reply = () => ({ status: 200, body: broken })
      r = await json(await claimTask(req('POST', '/api/v1/workbench/tasks/t1/claim', {}), id('t1')))
      expect([r.status, r.body.reason]).toEqual([502, 'loop_api_bad_response'])
    }
  })
})

describe('the task board\'s rules, restated from loop-engine (spec 0039)', () => {
  it('restates work_store.py\'s patterns, statuses and priorities (copied, since no service reads another\'s files)', () => {
    expect([TASK_ID_RE.source, ACTOR_RE.source, RUN_ID_RE.source, REPO_RE.source, SPEC_REF_RE.source, LABEL_RE.source]).toEqual([
      '^[a-z0-9][a-z0-9._-]{0,79}$', '^[a-z0-9][a-z0-9._-]{0,63}$', '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$', '^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$',
      '^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,63}$', '^[a-z0-9][a-z0-9._:/-]{0,39}$',
    ])
    expect([...TASK_STATUSES]).toEqual(['backlog', 'ready', 'in_progress', 'review', 'blocked', 'done', 'cancelled'])
    expect([...PRIORITIES]).toEqual(['p0', 'p1', 'p2', 'p3'])
  })
  it('counts, filters, columns and the history read in words', () => {
    expect(countsLine(COUNTS)).toBe('3 ready · 2 in progress · 1 in review · 1 blocked')
    expect(progress(task())).toBe('1/2')
    expect(progress(task({ acceptance: [] }))).toBeNull()
    const tasks = [task(), task({ id: 'b', priority: 'p2', assignee_agent_id: null, claimed_by: null, claimed_at: null, status: 'ready', repo: 'skills', title: 'Docs pass' })]
    expect(filterTasks(tasks, { q: 'docs', priority: 'all', assignee: '', repo: '' }).map((t) => t.id)).toEqual(['b'])
    expect(filterTasks(tasks, { q: '', priority: 'p0', assignee: '', repo: '' }).map((t) => t.id)).toEqual(['spec-0039-board'])
    expect(filterTasks(tasks, { q: '', priority: 'all', assignee: '-', repo: '' }).map((t) => t.id)).toEqual(['b'])
    expect(filterTasks(tasks, { q: '', priority: 'all', assignee: '', repo: 'skills' }).map((t) => t.id)).toEqual(['b'])
    expect(columns(tasks).map((c) => [c.label, c.tasks.length])).toEqual([['Backlog', 0], ['Ready', 1], ['In Progress', 1], ['Review', 0], ['Blocked', 0], ['Done', 0]])
    expect(eventLine(event(2, { kind: 'handoff', actor: 'rex', from_agent: 'rex', to_agent: 'neon' }))).toBe('rex → neon')
    expect(eventLine(event(3, { kind: 'status_changed', actor: 'neon', meta: { from: 'ready', to: 'in_progress' } }))).toBe('neon: Ready → In Progress')
    expect(eventLine(event(4, { kind: 'claimed', actor: 'codex', from_agent: 'neon', meta: { forced: true } }))).toBe('codex took the claim from neon')
    expect(taskListOut({ ...LIST, counts_by_status: { ...COUNTS, cancelled: -1 } })).toBeNull()
  })
})

const VIEW = (over: Partial<WorkBoardView> = {}): WorkBoardView => ({
  state: 'on', canWrite: true, actor: 'rex', notes: {},
  agents: [{ agent_id: 'rex', display_name: 'Rex' }, { agent_id: 'neon', display_name: 'Neon' }, { agent_id: 'codex', display_name: 'Codex' }],
  board: {
    tasks: [
      task(),
      task({ id: 'review-me', title: 'Review the schema', status: 'review', priority: 'p1', assignee_agent_id: 'neon', claimed_by: null, claimed_at: null, run_id: null, acceptance: [] }),
      task({ id: 'stuck', title: 'Wire hub-mcp', status: 'blocked', priority: 'p2', claimed_by: null, claimed_at: null, run_id: null }),
      task({ id: 'later', title: 'Polish the drawer', status: 'backlog', priority: 'p3', assignee_agent_id: null, claimed_by: null, claimed_at: null, run_id: null, repo: '', spec_ref: '' }),
    ],
    count: 4, total: 4, limit: 200, counts_by_status: COUNTS,
  },
  ...over,
})
const render = (v: WorkBoardView, extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(WorkBoardClient, { view: v, ...extra }))

describe('the /work coordination board (spec 0039)', () => {
  it('shows the live counts, the view toggle, New Task, the filter strip and the six columns', () => {
    const html = render(VIEW())
    expect(html).toContain('3 ready · 2 in progress · 1 in review · 1 blocked')
    expect(html).toContain('4 tasks on the board · 2 cancelled')
    expect(html).toContain('Kanban Board')
    expect(html).toContain('Table / Queue')
    expect(html).toMatch(/<button type="button" class="btn primary sm" title="Add a task to the board">.*New Task<\/button>/)
    for (const label of ['Backlog', 'Ready', 'In Progress', 'Review', 'Blocked', 'Done']) expect(html).toContain(`aria-label="${label}"`)
    expect(html).toContain('+2 cancelled')
    for (const p of ['All', 'P0', 'P1', 'P2', 'P3']) expect(html).toContain(`>${p}</button>`)
    expect(html).toContain('<option value="-">Unassigned</option>')
    expect(html).toContain('<option value="central-hub-app">central-hub-app</option>')
  })
  it('each card carries its priority badge, repo and spec, assignee with its claim lock, acceptance progress, run link and Inspect', () => {
    const html = render(VIEW())
    expect(html).toContain('<span class="wk-pri p0" title="Priority P0">P0</span>')
    expect(html).toContain('<span class="wk-pri p1" title="Priority P1">P1</span>')
    expect(html).toContain('<span class="wk-pri p2" title="Priority P2">P2</span>')
    expect(html).toContain('<span class="wk-pri p3" title="Priority P3">P3</span>')
    expect(html).toContain('<span class="wk-ref">central-hub-app</span><span class="wk-ref">SPEC-0039</span>')
    expect(html).toMatch(/class="wk-card held" data-task="spec-0039-board"/)
    expect(html).toContain('aria-label="claimed"')
    expect(html).toContain('<span class="wk-acc" title="Acceptance criteria done">1/2</span>')
    expect(html).toContain('href="/runs/run-42"')
    expect(html).toContain('aria-label="Inspect Build the /work board"')
    expect(html).toContain('unassigned')
  })
  it('the table view lists the same tasks with status, claim, acceptance and run', () => {
    const html = render(VIEW(), { initialView: 'table' })
    expect(html).toContain('<table class="sys-table wk-table">')
    expect(html).toContain('<span class="wk-st s-review">Review</span>')
    expect(html).toContain('<a href="/runs/run-42">run-42</a>')
  })
  it('the inspector shows the fields, the checklist, claim, the handoff form and the append-only history with a handoff A → B', () => {
    const detail = {
      task: task(), events_total: 4, events: [
        event(1, { actor: 'owner', to_agent: 'rex' }),
        event(2, { kind: 'claimed', actor: 'rex', to_agent: 'rex', meta: { forced: false } }),
        event(3, { kind: 'handoff', actor: 'rex', from_agent: 'rex', to_agent: 'neon', body: 'Schema done; please review the grants.', meta: { status_from: 'in_progress', status_to: 'review' } }),
        event(4, { kind: 'comment', actor: 'neon', body: 'On it.' }),
      ],
    }
    const html = render(VIEW({ actor: 'owner' }), { initialTask: 'spec-0039-board', initialDetail: detail })
    expect(html).toContain('role="dialog"')
    expect(html).toContain('spec-0039-board · v3 · by owner')
    expect(html).toContain('<input type="checkbox" checked=""/> <span class="done">Kanban</span>')
    expect(html).toContain('Take over')
    expect(html).toContain('Reason to take it from rex (kept in the history)')
    expect(html).toContain('Hand off')
    expect(html).toContain('<option value="neon">Neon (neon)</option>')
    expect(html).toContain('append-only · 4 events')
    expect(html).toContain('rex → neon')
    expect(html).toContain('Schema done; please review the grants.')
    expect(html).toContain('neon commented')
    expect(html.indexOf('neon commented')).toBeLessThan(html.indexOf('owner created the task'))
  })
  it('the holder sees Release; a viewer reads the same board but cannot change it', () => {
    expect(render(VIEW(), { initialTask: 'spec-0039-board' })).toContain('>Release</button>')
    const html = render(VIEW({ canWrite: false }), { initialTask: 'spec-0039-board' })
    expect(html).toContain('Read-only: changes need loop control on and an admin (lab-admins)')
    expect(html).toMatch(/<button type="button" class="btn primary sm" disabled="" title="Read-only/)
    expect(html).toContain('<input maxLength="200" disabled="" value="Build the /work board"/>')
  })
  it('with loop control off it says Not connected, or shows the read-only copy from the facts database', () => {
    const off = render({ state: 'off', canWrite: false, actor: null, board: null, agents: null, notes: {} })
    expect(off).toContain('<strong>Not connected.</strong>')
    expect(off).not.toContain('wk-board')
    const copy = render({ state: 'off', canWrite: false, actor: null, board: null, agents: null, notes: {}, fallback: { board: VIEW().board, note: null } })
    expect(copy).toContain('<strong>Read-only copy.</strong>')
    expect(copy).toContain('Build the /work board')
    expect(render({ state: 'signed_out', canWrite: false, actor: null, board: null, agents: null, notes: {} })).toContain('to read the task board')
  })
  it('/work reads the board and the agents on the server for a signed-in admin, opens ?task=, and keeps the notebook\'s work graph folded below', async () => {
    jar.value = ADMIN
    reply = (s) => s.url.startsWith('/workbench/agents') ? { status: 200, body: { agents: [], count: 0 } }
      : s.url.startsWith('/workbench/tasks?') ? { status: 200, body: LIST }
        : { status: 200, body: { task: task(), events: [event(1), event(2, { kind: 'handoff', actor: 'rex', from_agent: 'rex', to_agent: 'neon', body: 'over to you' })], events_total: 2 } }
    const html = renderToStaticMarkup(await WorkPage({ searchParams: Promise.resolve({ task: 'spec-0039-board' }) }))
    expect(html).toContain('Work &amp; Coordination')
    expect(html).toContain('3 ready · 2 in progress · 1 in review · 1 blocked')
    expect(html).toContain('rex → neon')
    expect(html).toMatch(/<details class="wk-legacy"><summary>Legacy Catalog Threads/)
    // Spec 0047: an admin's page also asks GET /graphs, whether Run Task DAG starts live runs.
    expect(seen.map((s) => s.url).sort()).toEqual(['/graphs', '/workbench/agents', '/workbench/tasks/spec-0039-board', '/workbench/tasks?limit=200'])
    setEnv(false)
    seen = []
    const off = renderToStaticMarkup(await WorkPage({ searchParams: Promise.resolve({}) }))
    expect(off).toContain('Not connected.')
    expect(seen).toEqual([])
  })
})
