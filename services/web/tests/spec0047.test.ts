import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { GET as listRoute, POST as createRoute } from '@/app/api/v1/workbench/schedules/route'
import { DELETE as deleteRoute, PATCH as patchRoute } from '@/app/api/v1/workbench/schedules/[scheduleId]/route'
import { POST as triggerRoute } from '@/app/api/v1/workbench/schedules/[scheduleId]/trigger/route'
import LoopsPage from '@/app/loops/page'
import RunsPage from '@/app/runs/page'
import { checkCreate, checkPayload, checkUpdate, listOut, loadSchedules, scheduleOut } from '@/lib/schedules-control'
import { intervalText, parseInputLines, scheduleBody, schedulerBadge, BLANK_SCHEDULE, type Schedule, type SchedulesView } from '@/lib/schedules'
import { LANE_LABELS, OPEN_WEIGHT_PRESETS, laneOf, missingModels, modelLane, presetModelBody, speedText } from '@/lib/open-weight'
import { checkProvider, modelOut, providerOut } from '@/lib/workbench-control'
import { chatOut } from '@/lib/workbench-chat'
import { receipt, type WbModel, type WbProvider, type WorkbenchView } from '@/lib/workbench-catalog'
import { TASK_DAG_GRAPH, isDagParent, subTasks, taskDagRunBody } from '@/lib/task-dag-run'
import type { WorkBoardView, WorkTask } from '@/lib/work-board-catalog'
import { graphTopology, type GraphEntry, type GraphTopology } from '@/lib/loop-control'
import { ScheduledLoops } from '@/components/ScheduledLoops'
import { ConnectClient, presetForm } from '@/components/ConnectClient'
import { LaneBadge } from '@/components/LaneBadge'
import { GraphCatalog } from '@/components/GraphCatalog'
import { OPERATIONAL_GRAPHS } from '@/lib/operational-graphs'
import { WorkBoardClient } from '@/components/WorkBoardClient'
import { RunTaskDag } from '@/components/RunTaskDag'

// Spec 0047: the Scheduled Loops panel and /api/v1/workbench/schedules* against a loopback mock of `loop-engine serve`
// (an admin's only, reads too, a change also from this site, every check before any call, the answer rebuilt
// to the contract's fields, a refusal the app's own sentence); the Fast Open-Weight presets and the Speed / Lane badge;
// Run Task DAG on /work; and the twelve graphs, the three operational ones of arXiv:2608.21156v2 among them.
const SECRET = 'oidc-schedule-test-secret'
const TOKEN = 'loop-engine-schedule-token-0123456789'
const SITE = 'https://hub.example.com'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const dir = mkdtempSync(path.join(tmpdir(), 'hub-sch-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
const T = '2026-12-06T12:00:00.000000+00:00'
const SCH = 'sch-0123456789abcdef'

const SCHEDULE: Schedule = {
  schedule_id: SCH, name: 'Nightly contradiction sweep', graph_id: 'contradiction-resolve.json', agent_id: null, interval_seconds: 86_400,
  payload: { inputs: { subject: 'svc:loop-engine' }, dry_run: true }, enabled: true, last_run_id: 'sch-run-42', last_run_at: T,
  next_run_at: '2026-12-07T12:00:00.000000+00:00', last_error: null, created_by: 'web:person', created_at: T, updated_at: T,
}
const LIST = { scheduler_enabled: false, tick_seconds: 15, dispatch_enabled: true, schedules: [SCHEDULE], count: 1 }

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
const id = (scheduleId: string) => ({ params: Promise.resolve({ scheduleId }) })

describe('/api/v1/workbench/schedules* (spec 0047)', () => {
  it('lists, makes, changes, runs and deletes for an admin only, passing the actor and keeping the contract\'s fields', async () => {
    reply = (s) => s.method === 'GET' ? { status: 200, body: { ...LIST, extra: 'never' } }
      : s.method === 'POST' && s.url.endsWith('/trigger') ? { status: 202, body: { schedule: SCHEDULE, run_id: 'sch-run-43', status: 'RUNNING', secret: 'x' } }
        : s.method === 'POST' ? { status: 201, body: { schedule: { ...SCHEDULE, extra: 1 } } }
          : s.method === 'DELETE' ? { status: 200, body: { deleted: true, schedule_id: SCH } }
            : { status: 200, body: { schedule: { ...SCHEDULE, enabled: false, next_run_at: null } } }
    const viewer = await json(await listRoute(req('GET', '/api/v1/workbench/schedules', undefined, VIEWER)))
    expect(viewer.status).toBe(403)
    expect(viewer.body.error).toBe('only an admin may read or change the schedules')
    expect(seen).toHaveLength(0)
    const list = await json(await listRoute(req('GET', '/api/v1/workbench/schedules', undefined, ADMIN)))
    expect(list.status).toBe(200)
    expect(list.cache).toContain('no-store')
    expect(list.body.result).toEqual(LIST)
    expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/workbench/schedules', auth: `Bearer ${TOKEN}`, actor: undefined })
    const body = { name: 'Nightly contradiction sweep', graph_id: 'contradiction-resolve/v1', interval_seconds: 86_400, payload: { inputs: { subject: 'svc:loop-engine' }, dry_run: true }, enabled: true }
    const made = await json(await createRoute(req('POST', '/api/v1/workbench/schedules', body)))
    expect(made.status).toBe(201)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/workbench/schedules', actor: 'web:person', body })
    expect(made.body.result).toEqual({ schedule: SCHEDULE })
    const paused = await json(await patchRoute(req('PATCH', `/api/v1/workbench/schedules/${SCH}`, { enabled: false }), id(SCH)))
    expect(paused.status).toBe(200)
    expect(seen.at(-1)).toMatchObject({ method: 'PATCH', url: `/workbench/schedules/${SCH}`, body: { enabled: false } })
    expect((paused.body.result as { schedule: Schedule }).schedule.enabled).toBe(false)
    const run = await json(await triggerRoute(req('POST', `/api/v1/workbench/schedules/${SCH}/trigger`, {}), id(SCH)))
    expect(run.status).toBe(202)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: `/workbench/schedules/${SCH}/trigger`, body: {} })
    expect(run.body.result).toEqual({ schedule: SCHEDULE, run_id: 'sch-run-43', status: 'RUNNING' })
    const gone = await json(await deleteRoute(req('DELETE', `/api/v1/workbench/schedules/${SCH}`), id(SCH)))
    expect(gone.body.result).toEqual({ deleted: true, schedule_id: SCH })
  })
  it('a change is an admin\'s from this site, and nothing is called before every check passes', async () => {
    reply = () => ({ status: 200, body: { schedule: SCHEDULE } })
    const good = { name: 'n', graph_id: 'task-dag-execute.json', interval_seconds: 600 }
    expect((await createRoute(req('POST', '/api/v1/workbench/schedules', good, VIEWER))).status).toBe(403)
    expect((await listRoute(req('GET', '/api/v1/workbench/schedules', undefined, null))).status).toBe(401)
    expect((await createRoute(req('POST', '/api/v1/workbench/schedules', good, ADMIN, { origin: 'https://evil.example' }))).status).toBe(403)
    expect((await triggerRoute(req('POST', `/api/v1/workbench/schedules/${SCH}/trigger`, {}, ADMIN, { 'x-central-hub-action': null }), id(SCH))).status).toBe(403)
    expect((await patchRoute(req('PATCH', `/api/v1/workbench/schedules/${SCH}`, { enabled: true }, VIEWER), id(SCH))).status).toBe(403)
    for (const [r, what] of [
      [await createRoute(req('POST', '/api/v1/workbench/schedules', { ...good, interval_seconds: 30 })), 'interval_seconds'],
      [await createRoute(req('POST', '/api/v1/workbench/schedules', { ...good, graph_id: '../etc/x.json' })), 'graph_id'],
      [await createRoute(req('POST', '/api/v1/workbench/schedules', { ...good, cron: '* * * * *' })), 'only name'],
      [await createRoute(req('POST', '/api/v1/workbench/schedules', { ...good, payload: { inputs: { token: RAW_KEY } } })), 'key'],
      [await createRoute(req('POST', '/api/v1/workbench/schedules', { ...good, payload: { inputs: { 'Bad-Key': 'x' } } })), 'snake_case'],
      [await createRoute(req('POST', '/api/v1/workbench/schedules', { graph_id: 'x.json', interval_seconds: 600 })), 'names name'],
      [await patchRoute(req('PATCH', '/api/v1/workbench/schedules/sch-NOPE', { enabled: true }), id('sch-NOPE')), 'schedule id'],
      [await patchRoute(req('PATCH', `/api/v1/workbench/schedules/${SCH}`, {}), id(SCH)), 'at least one'],
      [await patchRoute(req('PATCH', `/api/v1/workbench/schedules/${SCH}`, { enabled: 'yes' }), id(SCH)), 'enabled'],
      [await triggerRoute(req('POST', `/api/v1/workbench/schedules/${SCH}/trigger`, { now: true }), id(SCH)), 'nothing else'],
      [await listRoute(req('GET', '/api/v1/workbench/schedules?all=1')), 'query'],
    ] as const) {
      const a = await json(r)
      expect(a.status, what).toBe(400)
      expect(String(a.body.error), what).toContain(what)
      expect(JSON.stringify(a.body)).not.toContain(RAW_KEY)
    }
    expect(seen).toEqual([])
  })
  it('passes on loop-engine\'s refusal as the app\'s own sentence, never its text, and a bad answer is 502', async () => {
    reply = () => ({ status: 429, body: { error: 'the server\'s limit of 2 runs at once is reached on sched-node-7' } })
    const busy = await json(await triggerRoute(req('POST', `/api/v1/workbench/schedules/${SCH}/trigger`, {}), id(SCH)))
    expect(busy).toMatchObject({ status: 429, body: { reason: 'too_many_runs' } })
    expect(String(busy.body.error)).toContain('Run Now again later')
    expect(JSON.stringify(busy.body)).not.toContain('sched-node-7')
    reply = () => ({ status: 403, body: { error: 'this server starts dry runs only; nothing was started' } })
    expect((await json(await triggerRoute(req('POST', `/api/v1/workbench/schedules/${SCH}/trigger`, {}), id(SCH)))).body.reason).toBe('loop_api_forbidden')
    reply = () => ({ status: 404, body: { error: 'no such schedule' } })
    expect((await json(await patchRoute(req('PATCH', `/api/v1/workbench/schedules/${SCH}`, { enabled: true }), id(SCH)))).body).toMatchObject({ reason: 'not_found', error: 'no such schedule' })
    reply = () => ({ status: 200, body: { ...LIST, schedules: [{ ...SCHEDULE, graph_id: '/etc/passwd' }] } })
    expect((await json(await listRoute(req('GET', '/api/v1/workbench/schedules')))).status).toBe(502)
    reply = () => ({ status: 202, body: { schedule: SCHEDULE, run_id: 'x y', status: 'RUNNING' } })
    expect((await json(await triggerRoute(req('POST', `/api/v1/workbench/schedules/${SCH}/trigger`, {}), id(SCH)))).status).toBe(502)
  })
  it('answers 503 and calls nothing while loop control is off', async () => {
    setEnv(false)
    const a = await json(await createRoute(req('POST', '/api/v1/workbench/schedules', { name: 'n', graph_id: 'x.json', interval_seconds: 600 })))
    expect(a).toMatchObject({ status: 503, body: { reason: 'loop_control_not_configured' } })
    expect(await loadSchedules(() => { throw new Error('no cookie may be read') }, true)).toEqual({ state: 'off', list: null, note: null, canWrite: false })
    expect(seen).toEqual([])
  })
  it('the checks and the answer\'s rebuild say what they keep', () => {
    expect(checkCreate({ name: 'n', graph_id: 'x.json', interval_seconds: 60, agent_id: null, enabled: false })).toEqual({ name: 'n', graph_id: 'x.json', interval_seconds: 60, agent_id: null, enabled: false })
    expect(() => checkCreate({ name: 'n', graph_id: 'x.json', interval_seconds: 604_801 })).toThrow()
    expect(checkUpdate({ interval_seconds: 3600, payload: { dry_run: false } })).toEqual({ interval_seconds: 3600, payload: { dry_run: false } })
    expect(() => checkPayload({ inputs: { a: 'x' }, secret: 'y' })).toThrow()
    expect(scheduleOut({ ...SCHEDULE, last_error: `refused ${RAW_KEY}` })?.last_error).toBe('refused [redacted]')
    expect(scheduleOut({ ...SCHEDULE, interval_seconds: 59 })).toBeNull()
    expect(scheduleOut({ ...SCHEDULE, payload: { inputs: {} } })?.payload).toEqual({ inputs: {}, dry_run: true })
    expect(listOut({ ...LIST, tick_seconds: 0 })).toBeNull()
  })
})

describe('the Scheduled Loops panel on /loops (spec 0047)', () => {
  const view = (over: Partial<SchedulesView> = {}): SchedulesView => ({ state: 'on', list: LIST, note: null, canWrite: true, ...over })
  const graphs = [{ name: 'contradiction-resolve.json', id: 'contradiction-resolve/v1' }, { name: 'task-dag-execute.json', id: 'task-dag-execute/v1' }]
  it('an admin gets the honest scheduler badge, the list, the toggle, Run Now and New Schedule', () => {
    const html = renderToStaticMarkup(createElement(ScheduledLoops, { view: view(), graphs }))
    expect(html).toContain('Scheduled Loops')
    expect(html).toContain('Scheduler paused (manual Run Now available)')
    expect(html).toContain('Nightly contradiction sweep')
    expect(html).toContain('<code>contradiction-resolve.json</code> · every day · dry run')
    expect(html).toContain('href="/runs/sch-run-42"')
    expect(html).toContain('2026-12-07 12:00 UTC')
    expect(html).toContain('subject=svc:loop-engine')
    expect(html).toMatch(/<button type="button" role="switch" aria-checked="true" class="wb-switch" aria-label="Pause Nightly contradiction sweep"/)
    expect(html).toMatch(/<button type="button" class="btn sm" title="Start the graph once now">.*Run Now<\/button>/)
    expect(html).toMatch(/<button type="button" class="btn primary sm" title="Schedule a graph to run on an interval">.*New Schedule<\/button>/)
    const on = renderToStaticMarkup(createElement(ScheduledLoops, { view: view({ list: { ...LIST, scheduler_enabled: true } }), graphs }))
    expect(on).toContain('Scheduler active · ticks every 15 s')
  })
  it('a viewer reads the same list with every change switched off; off and errors say why', () => {
    const html = renderToStaticMarkup(createElement(ScheduledLoops, { view: view({ canWrite: false }), graphs: [] }))
    expect(html).toContain('Nightly contradiction sweep')
    expect(html).toContain('Read-only: changes need loop control on and an admin (lab-admins).')
    expect(html).toMatch(/aria-label="Pause Nightly contradiction sweep" disabled=""/)
    expect(html).toMatch(/<button type="button" class="btn primary sm" disabled=""/)
    expect(renderToStaticMarkup(createElement(ScheduledLoops, { view: view({ state: 'off', list: null, canWrite: false }), graphs: [] }))).toContain('Loop control is off')
    const viewerPage = renderToStaticMarkup(createElement(ScheduledLoops, { view: view({ state: 'admin_only', list: null, canWrite: false }), graphs: [] }))
    expect(viewerPage).toContain('Scheduled loops are read and changed by an admin (lab-admins).')
    expect(viewerPage).not.toContain('Nightly contradiction sweep')
    expect(renderToStaticMarkup(createElement(ScheduledLoops, { view: view({ state: 'error', list: null, note: 'loop-engine could not be reached' }), graphs: [] }))).toContain('The schedules cannot be read.')
  })
  it('the form\'s helpers: intervals in words, key=value inputs, the body and its first fault', () => {
    expect([60, 900, 3600, 21_600, 86_400, 172_800, 604_800, 90].map(intervalText)).toEqual(['every 1 min', 'every 15 min', 'every hour', 'every 6 h', 'every day', 'every 2 days', 'every week', 'every 90 s'])
    expect(parseInputLines('subject = svc:a\n\npredicate=runs_on')).toEqual({ inputs: { subject: 'svc:a', predicate: 'runs_on' } })
    expect(parseInputLines('Bad=1')).toHaveProperty('error')
    expect(parseInputLines('novalue')).toHaveProperty('error')
    expect(scheduleBody({ ...BLANK_SCHEDULE, name: 'Sweep', graph_id: 'contradiction-resolve.json', inputs: 'subject=svc:a' })).toEqual({
      body: { name: 'Sweep', graph_id: 'contradiction-resolve.json', interval_seconds: 3600, payload: { inputs: { subject: 'svc:a' }, dry_run: true }, enabled: false },
    })
    expect(scheduleBody({ ...BLANK_SCHEDULE, name: 'x', graph_id: 'a.json', interval_seconds: '59' })).toEqual({ error: 'The interval is 60 to 604,800 seconds' })
    expect(schedulerBadge(null).text).toBe('Scheduler unknown')
  })
})

describe('the graphs and the /loops page (spec 0047; sixteen since spec 0048, nineteen since spec 0057)', () => {
  const DIR = 'tests/fixtures/loop-graphs'
  const names = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort()
  const load = (n: string) => graphTopology(JSON.parse(readFileSync(path.join(DIR, n), 'utf8'))) as GraphTopology
  it('has nineteen valid graphs, the three operational ones of spec 0047 with their own scripts and asks', () => {
    expect(names).toHaveLength(19)
    for (const n of names) expect(load(n).valid, n).toBe(true)
    expect(load('task-dag-execute.json').nodes.filter((x) => x.kind === 'script').map((x) => x.check)).toEqual(['task_dag_plan', 'task_dag_dispatch', 'task_dag_verify', 'task_dag_close'])
    expect(load('error-recovery.json').nodes.map((x) => x.id)).toContain('owner_gate')
    expect(load('contradiction-resolve.json').nodes.find((x) => x.id === 'owner_approval')?.kind).toBe('ask')
    expect(Object.keys(OPERATIONAL_GRAPHS)).toEqual(expect.arrayContaining(['contradiction-resolve.json', 'error-recovery.json', 'task-dag-execute.json']))
  })
  it('the catalog lists every valid graph and marks the operational ones; /loops is its own page since spec 0076', () => {
    const entries: GraphEntry[] = names.map((n) => ({ name: n, valid: true, id: load(n).id, node_count: load(n).nodes.length }))
    const html = renderToStaticMarkup(createElement(GraphCatalog, { graphs: [...entries, { name: 'broken.json', valid: false }] }))
    expect(html).toContain(' Loop Definitions (19)</h2>')
    expect(html).toContain('G-Exec · task DAG waves')
    expect(html).toContain('href="/runs?view=graph&amp;graph=error-recovery.json"')
    expect(html).not.toContain('broken.json')
    expect(LoopsPage).not.toBe(RunsPage)  // spec 0076: the loop graph explorer, no longer the Runs page
  })
})

describe('the Fast Open-Weight lane and the Speed / Lane badge (spec 0047)', () => {
  const T2 = '2026-12-06T09:00:00.000000Z'
  const provider = (pid: string, over: Partial<WbProvider> = {}): WbProvider => ({
    provider_id: pid, display_name: pid, kind: 'openai_compatible', base_url: 'https://api.groq.com/openai/v1', secret_ref: `vault:providers/${pid}`, key_hint: null,
    enabled: true, status: 'connected', latency_ms: 88, last_checked_at: T2, has_secret_ref: true, created_at: T2, updated_at: T2, ...over,
  })
  const model = (mid: string, pid: string, over: Partial<WbModel> = {}): WbModel => ({ model_id: mid, provider_id: pid, display_name: mid, context_window: 131072, capabilities: [], enabled: true, updated_at: T2, ...over })
  it('offers seven presets, each an open-weight form whose key goes to the vault (none for a keyless local server)', () => {
    expect(OPEN_WEIGHT_PRESETS.map((p) => p.provider_id)).toEqual(['omniroute-open', 'groq', 'cerebras', 'together', 'local-vllm', 'local-ollama', 'local-llamacpp'])
    const ids = OPEN_WEIGHT_PRESETS.flatMap((p) => p.models.map((m) => m.model_id))
    expect(new Set(ids).size).toBe(ids.length)
    for (const p of OPEN_WEIGHT_PRESETS) {
      const form = presetForm(p)
      expect(form.lane).toBe('open_weight_fast')
      expect(form.secret_ref).toBe(p.keyed ? `vault:providers/${p.provider_id}` : '')
      expect(() => checkProvider({ provider_id: p.provider_id, display_name: p.display_name, kind: p.kind, base_url: p.base_url, secret_ref: form.secret_ref || null, lane: 'open_weight_fast' }, null), p.provider_id).not.toThrow()
      expect(/10\.\d+\.\d+\.\d+|100\.\d+\.\d+\.\d+|ts\.net/.test(p.base_url)).toBe(false)
    }
    const groq = OPEN_WEIGHT_PRESETS[1]
    expect(presetModelBody(groq, groq.models[0])).toEqual({ model_id: 'llama-3.3-70b-versatile', provider_id: 'groq', display_name: 'Llama 3.3 70B Versatile', context_window: 131072, capabilities: ['open-weight', 'fast'] })
    expect(missingModels(groq, [{ model_id: 'llama-3.3-70b-versatile' }]).map((m) => m.model_id)).toEqual(['openai/gpt-oss-120b'])
  })
  it('a lane is checked both ways: subscription is a harness\'s alone, and the speed passes as a number', () => {
    expect(checkProvider({ lane: 'open_weight_fast' }, 'groq')).toEqual({ lane: 'open_weight_fast' })
    const why = (f: () => unknown) => { try { f(); return '' } catch (e) { return String((e as { detail?: string }).detail) } }
    expect(why(() => checkProvider({ kind: 'openai_compatible', lane: 'subscription' }, 'groq'))).toContain('subscription')
    expect(why(() => checkProvider({ kind: 'acpx_harness', base_url: 'acpx://claude-acpx', lane: 'open_weight_fast' }, 'max'))).toContain('subscription')
    expect(why(() => checkProvider({ lane: 'turbo' }, 'groq'))).toContain('lane')
    const out = providerOut({ ...provider('groq'), lane: 'open_weight_fast', tokens_per_sec: '412.50', measured_at: T2 })
    expect(out).toMatchObject({ lane: 'open_weight_fast', tokens_per_sec: 412.5, measured_at: T2 })
    expect(providerOut({ ...provider('groq'), lane: 'subscription' })).toBeNull()
    expect(providerOut({ ...provider('groq'), tokens_per_sec: -1 })).toBeNull()
    expect(providerOut(provider('old'))).not.toHaveProperty('lane')  // a loop-engine before spec 0047
    expect(modelOut({ ...model('llama-3.3-70b-versatile', 'groq'), latency_ms: 640, tokens_per_sec: 388.1, measured_at: T2 })).toMatchObject({ latency_ms: 640, tokens_per_sec: 388.1 })
    expect(modelOut({ ...model('m', 'groq'), tokens_per_sec: 'fast' })).toBeNull()
  })
  it('the badge names the lane and the measured speed; a chat receipt carries tok/s', () => {
    expect(laneOf({ kind: 'acpx_harness' })).toBe('subscription')
    expect(laneOf({ kind: 'openai_compatible', lane: 'open_weight_fast' })).toBe('open_weight_fast')
    expect(laneOf({ kind: 'anthropic' })).toBe('api')
    expect(speedText({ latency_ms: 1240, tokens_per_sec: 412.4 })).toBe('1,240 ms · 412 tok/s')
    expect(speedText({ tokens_per_sec: 41.27 })).toBe('41.3 tok/s')
    expect(speedText({})).toBeNull()
    expect(modelLane(model('m', 'groq'), [provider('groq', { lane: 'open_weight_fast' })])).toBe('open_weight_fast')
    expect(modelLane(model('m', 'nope'), [])).toBeNull()
    const badge = renderToStaticMarkup(createElement(LaneBadge, { lane: 'open_weight_fast', latency_ms: 640, tokens_per_sec: 388 }))
    expect(badge).toContain('Open-Weight · fast')
    expect(badge).toContain('640 ms · 388 tok/s')
    expect(Object.values(LANE_LABELS)).toEqual(['Subscription · acpx', 'Open-Weight · fast', 'API'])
    const chat = { agent_id: 'builder', agent_name: 'Builder', provider_id: 'groq', provider_name: 'Groq', provider_kind: 'openai_compatible', model_id: 'llama-3.3-70b-versatile', reply: 'hi', finish_reason: 'stop', tokens_in: 10, tokens_out: 400, cost_usd: null, latency_ms: 1000, usage_recorded: true, truncated: false }
    expect(chatOut({ ...chat, tokens_per_sec: 400 })).toMatchObject({ tokens_per_sec: 400 })
    expect(chatOut({ ...chat, tokens_per_sec: 'x' })).toBeNull()
    expect(chatOut(chat)).not.toHaveProperty('tokens_per_sec')
    expect(receipt({ ...chat, tokens_per_sec: 400 })).toContain('400.0 tok/s')
  })
  it('/connect shows the open-weight presets beside the subscription and API providers in one grid, each badged', () => {
    const view: WorkbenchView = {
      state: 'on', canWrite: true, agents: [], usage: null, notes: {},
      providers: [
        provider('groq', { display_name: 'Groq Open-Weight', lane: 'open_weight_fast', tokens_per_sec: 512 }),
        provider('claude-max', { display_name: 'Claude Max', kind: 'acpx_harness', base_url: 'acpx://claude-acpx', secret_ref: null, has_secret_ref: false, lane: 'subscription' }),
        provider('anthropic', { display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', lane: 'api' }),
      ],
      models: [model('llama-3.3-70b-versatile', 'groq', { latency_ms: 610, tokens_per_sec: 498.6 })],
    }
    const html = renderToStaticMarkup(createElement(ConnectClient, { view, initialTab: 'models' }))
    // Spec 0049: open-weight is a lane of the one grid, not a section of its own.
    expect(html).not.toContain('Fast Open-Weight')
    expect(html).toContain('Subscription · acpx')
    expect(html).toContain('Open-Weight · fast')
    expect(html).toContain('>API<')
    expect(html).toContain('512 tok/s')
    expect(html).toContain('610 ms · 499 tok/s')
    expect(html).toContain('data-preset="cerebras"')
    expect(html).toContain('Add 1 suggested model')  // groq is saved, one of its two suggested models is there
    const ro = renderToStaticMarkup(createElement(ConnectClient, { view: { ...view, canWrite: false, providers: [], models: [] }, initialTab: 'models' }))
    expect(ro).toMatch(/data-preset="groq">[\s\S]*?<button type="button" class="btn sm" disabled="" title="Read-only/)
  })
})

describe('Run Task DAG on /work (spec 0047)', () => {
  const AT = '2026-12-06T10:00:00.000000Z'
  const task = (over: Partial<WorkTask> = {}): WorkTask => ({
    id: 'epic', title: 'Ship spec 0047', description: '', status: 'ready', priority: 'p1', assignee_agent_id: null, created_by: 'owner', claimed_by: null,
    claimed_at: null, parent_task_id: null, run_id: null, repo: '', spec_ref: 'SPEC-0047', labels: [], acceptance: [], version: 1, created_at: AT, updated_at: AT,
    depends_on: [], blocked_by: [], dag_ready: true, ...over,
  })
  const tasks = [task(), task({ id: 'schema', title: 'Schema', parent_task_id: 'epic' }), task({ id: 'api', title: 'API', parent_task_id: 'epic', depends_on: ['schema'], blocked_by: ['schema'], dag_ready: false }), task({ id: 'lone', title: 'Lone' })]
  const board = (over: Partial<WorkBoardView> = {}): WorkBoardView => ({
    state: 'on', canWrite: true, actor: 'person', notes: {}, agents: [],
    board: { tasks, count: tasks.length, total: tasks.length, limit: 200, counts_by_status: { backlog: 0, ready: 4, in_progress: 0, review: 0, blocked: 0, done: 0, cancelled: 0 } }, ...over,
  })
  it('the body starts task-dag-execute for the parent, dry unless loop-engine runs live', () => {
    expect(taskDagRunBody('epic', false)).toEqual({ graph: TASK_DAG_GRAPH, inputs: { parent_task_id: 'epic', max_parallel: '3' }, dry_run: true })
    expect(taskDagRunBody('epic', true, 40)).toEqual({ graph: 'task-dag-execute.json', inputs: { parent_task_id: 'epic', max_parallel: '16' }, dry_run: false })
    expect(subTasks(tasks, 'epic').map((t) => t.id)).toEqual(['schema', 'api'])
    expect(isDagParent(tasks[0], tasks)).toBe(true)
    expect(isDagParent(tasks[3], tasks)).toBe(false)
    expect(isDagParent(task({ status: 'done' }), tasks)).toBe(false)
  })
  it('an admin gets Run Task DAG on a parent task only; a viewer and a board without live control get none', () => {
    const html = renderToStaticMarkup(createElement(WorkBoardClient, { view: board(), dagRun: { liveEnabled: false } }))
    expect(html.match(/Run Task DAG/g)).toHaveLength(1)
    expect(html).toContain('2 sub-tasks')
    expect(html).toContain('title="Run task-dag-execute over this task&#x27;s 2 sub-tasks (dry run, child runs of pr-review-loop.json)"')
    expect(renderToStaticMarkup(createElement(WorkBoardClient, { view: board({ canWrite: false }), dagRun: { liveEnabled: true } }))).not.toContain('Run Task DAG')
    expect(renderToStaticMarkup(createElement(WorkBoardClient, { view: board() }))).not.toContain('Run Task DAG')
    const live = renderToStaticMarkup(createElement(RunTaskDag, { parentId: 'epic', subTaskCount: 2, liveEnabled: true, withParallel: true }))
    expect(live).toContain('<span class="dag-mode">live</span>')
    expect(live).toContain('Max parallel')
  })
})
