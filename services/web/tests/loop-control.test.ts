import { POST as postEdit } from "@/app/api/v1/studio/code-edit/route"
import { GET as getEdit } from "@/app/api/v1/studio/code-edit/[jobId]/route"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { POST as startRoute, GET as listRoute } from '@/app/api/v1/runs/route'
import { POST as steerRoute } from '@/app/api/v1/runs/[runId]/steer/route'
import { POST as approveRoute } from '@/app/api/v1/runs/[runId]/approve/route'
import { POST as resumeRoute } from '@/app/api/v1/runs/[runId]/resume/route'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { NextRequest } from 'next/server'
import { proxy } from '@/proxy'
import { REASONS, adminGroups, baseUrl, control, controlState, isAdmin, isControlPost, redact, sameOrigin, upstreamRequest } from '@/lib/loop-control'
import { offers } from '@/app/runs/control'

// Spec 0025: every requirement's test. A live loopback mock of `loop-engine serve` stands in for loop-engine.
const SECRET = 'oidc-test-secret'
const TOKEN = 'loop-engine-test-token-0123456789'
const SITE = 'https://hub.example.com'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-loop-control-'))
const TOKEN_FILE = path.join(dir, 'token')
const OIDC_SECRET_FILE = path.join(dir, 'client-secret')
writeFileSync(TOKEN_FILE, TOKEN + '\n')
writeFileSync(OIDC_SECRET_FILE, SECRET)

type Seen = { method: string; url: string; auth: string | undefined; body: unknown }
type Reply = { status: number; body?: unknown; headers?: Record<string, string>; raw?: string; hang?: boolean }
let seen: Seen[] = []
let reply: (s: Seen) => Reply = () => ({ status: 202, body: {} })
let server: Server
let otherSeen = 0
let other: Server
let BASE = ''
let OTHER = ''

const listen = (s: Server) => new Promise<string>((ok) => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)))
const readAll = (req: IncomingMessage) => new Promise<string>((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => ok(d)) })

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await readAll(req)
    const s: Seen = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null }
    seen.push(s)
    const r = reply(s)
    if (r.hang) return
    res.writeHead(r.status, { 'content-type': 'application/json', ...(r.headers ?? {}) })
    res.end(r.raw ?? JSON.stringify(r.body ?? {}))
  })
  other = createServer((_req, res) => { otherSeen++; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"stolen":true}') })
  BASE = await listen(server)
  OTHER = await listen(other)
})
afterAll(() => { server.closeAllConnections(); server.close(); other.close() })

const ENV_KEYS = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'LOOP_ENGINE_API_URL', 'LOOP_ENGINE_API_TOKEN_FILE', 'LOOP_ENGINE_ADMIN_GROUPS']
function setEnv(on = true) {
  process.env.HUB_AUTH = 'oidc'
  process.env.HUB_OIDC_ISSUER = 'https://sso.example.com/realms/lab'
  process.env.HUB_OIDC_CLIENT_SECRET_FILE = OIDC_SECRET_FILE
  process.env.HUB_PUBLIC_URLS = SITE
  if (on) { process.env.LOOP_ENGINE_API_URL = BASE; process.env.LOOP_ENGINE_API_TOKEN_FILE = TOKEN_FILE }
}
const session = (groups: string[], key = deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session')) => seal({ sub: 'u1', name: 'person', username: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, key)
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])

function req(p: string, body: unknown, opts: { cookie?: string | null; headers?: Record<string, string>; raw?: string } = {}): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(opts.headers ?? {}) }
  const cookie = opts.cookie === undefined ? ADMIN : opts.cookie
  if (cookie !== null) headers.cookie = `other=1; hub_session=${cookie}`
  return new Request(SITE + p, { method: 'POST', headers, body: opts.raw ?? JSON.stringify(body) })
}
const params = (runId: string) => ({ params: Promise.resolve({ runId }) })
const start = (body: unknown, o?: Parameters<typeof req>[2]) => startRoute(req('/api/v1/runs', body, o))
const steer = (id: string, body: unknown, o?: Parameters<typeof req>[2]) => steerRoute(req(`/api/v1/runs/${id}/steer`, body, o), params(id))
const approve = (id: string, body: unknown, o?: Parameters<typeof req>[2]) => approveRoute(req(`/api/v1/runs/${id}/approve`, body, o), params(id))
const resume = (id: string, body: unknown, o?: Parameters<typeof req>[2]) => resumeRoute(req(`/api/v1/runs/${id}/resume`, body, o), params(id))
const all = (o?: Parameters<typeof req>[2]) => [
  start({ graph: 'g.json' }, o), steer('r-1', { message: 'hi' }, o), approve('r-1', { answer: 'YES' }, o), resume('r-1', {}, o),
]
async function answers(rs: Promise<Response>[]) {
  return Promise.all(rs.map(async (p) => { const r = await p; return { status: r.status, text: await r.text() } }))
}

beforeEach(() => { seen = []; otherSeen = 0; reply = () => ({ status: 202, body: { run_id: 'r-1', graph_id: 'g', status: 'RUNNING' } }) })
afterEach(() => { for (const k of ENV_KEYS) delete process.env[k]; vi.restoreAllMocks() })

describe('off by default (spec 0025 rule 1)', () => {
  it('with LOOP_ENGINE_API_URL unset every route answers 503 loop_control_not_configured and makes no call', async () => {
    setEnv(false)
    const spy = vi.spyOn(globalThis, 'fetch')
    for (const opts of [{}, { cookie: null }, { headers: { origin: 'https://evil.example' } }, { raw: 'not json' }]) {
      for (const a of await answers(all(opts))) {
        expect(a.status).toBe(503)
        expect(JSON.parse(a.text)).toEqual({ error: REASONS.loop_control_not_configured, reason: 'loop_control_not_configured' })
      }
    }
    expect(spy).not.toHaveBeenCalled()
    expect(seen).toEqual([])
    expect(controlState({})).toBe('off')
    // The read route is untouched.
    expect((await listRoute(new Request(SITE + '/api/v1/runs'))).status).toBe(200)
  })
})

describe('the origin, the caller and the payload come before any call (rules 2 to 4)', () => {
  it('refuses a cross-site request 403 forbidden_cross_origin with no call', async () => {
    setEnv()
    const bad: Record<string, string>[] = [
      { origin: 'https://evil.example' }, { origin: 'https://hub.example.com.evil.example' }, { origin: 'null' },
      { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { 'x-central-hub-action': '0' },
    ]
    for (const headers of bad) {
      for (const a of await answers(all({ headers }))) {
        expect(a.status, JSON.stringify(headers)).toBe(403)
        expect(JSON.parse(a.text).reason).toBe('forbidden_cross_origin')
      }
    }
    // Without the action header at all (a plain HTML form from another site cannot set it).
    const r = new Request(SITE + '/api/v1/runs', { method: 'POST', headers: { 'content-type': 'application/json', cookie: `hub_session=${ADMIN}` }, body: '{"graph":"g.json"}' })
    expect((await startRoute(r)).status).toBe(403)
    expect(seen).toEqual([])
  })

  it('answers 401 sign_in_required without a valid session, with no call', async () => {
    setEnv()
    for (const cookie of [null, 'junk', session(['lab-admins'], deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: 'another-secret' }, 'session')), session(['lab-admins'], deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'login'))]) {
      for (const a of await answers(all({ cookie }))) {
        expect(a.status).toBe(401)
        expect(JSON.parse(a.text)).toEqual({ error: 'sign in first', reason: 'sign_in_required' })
      }
    }
    // Sign-in off: no session can exist, so no one may act.
    delete process.env.HUB_AUTH
    expect((await start({ graph: 'g.json' })).status).toBe(401)
    expect(seen).toEqual([])
  })

  it('answers a lab-viewers session 403 forbidden_admin_required, with no call, even for a bad payload', async () => {
    setEnv()
    for (const a of await answers([...all({ cookie: VIEWER }), start({ graph: '../evil.json' }, { cookie: VIEWER }), steer('-bad', {}, { cookie: VIEWER })])) {
      expect(a.status).toBe(403)
      expect(JSON.parse(a.text)).toEqual({ error: REASONS.forbidden_admin_required, reason: 'forbidden_admin_required' })
    }
    expect(seen).toEqual([])
  })

  it('LOOP_ENGINE_ADMIN_GROUPS decides who is an admin; an empty list admits nobody', () => {
    const s = (groups: string[]) => ({ sub: 's', name: 'n', groups, exp: 0 })
    expect([...adminGroups({})]).toEqual(['lab-admins'])
    expect(isAdmin(s(['/lab-admins']), {})).toBe(true)
    expect(isAdmin(s(['lab-viewers']), {})).toBe(false)
    expect(isAdmin(s(['ops']), { LOOP_ENGINE_ADMIN_GROUPS: 'ops, /lab-admins' })).toBe(true)
    expect(isAdmin(s(['lab-admins']), { LOOP_ENGINE_ADMIN_GROUPS: '' })).toBe(false)
    expect(isAdmin(null, {})).toBe(false)
  })

  it('refuses a bad run id or body 400 bad_request with no call', async () => {
    setEnv()
    const cases: Promise<Response>[] = [
      ...['../evil.json', 'a/b.json', '/abs.json', 'x..json', 'g.yaml', 'a'.repeat(129) + '.json', 5, ''].map((graph) => start({ graph })),
      start({ graph: 'g.json', run_id: '-x' }), start({ graph: 'g.json', dry_run: 'yes' }), start({ graph: 'g.json', extra: 1 }),
      start({ graph: 'g.json', inputs: { 'Bad-Key': 'v' } }), start({ graph: 'g.json', inputs: { k: 1 } }), start({ graph: 'g.json', inputs: [] }),
      start(null, { raw: 'not json' }), start(null, { raw: '[1]' }), start({ graph: 'g.json' }, { headers: { 'content-type': 'text/plain' } }),
      start(null, { raw: JSON.stringify({ graph: 'g.json', inputs: { k: 'x'.repeat(17_000) } }) }),
      ...['', '   ', 'x'.repeat(2001), 'a\0b', 5].map((message) => steer('r-1', { message })), steer('r-1', { message: 'ok', x: 1 }),
      ...['yes', 'MAYBE', '', true].map((answer) => approve('r-1', { answer })), approve('r-1', {}),
      resume('r-1', { dry_run: 'no' }), resume('r-1', { x: 1 }),
      ...['-x', 'a b', "x' OR '1'='1", 'a'.repeat(129), '..'].flatMap((id) => [steer(id, { message: 'hi' }), approve(id, { answer: 'YES' }), resume(id, {})]),
    ]
    for (const a of await answers(cases)) {
      expect(a.status, a.text).toBe(400)
      expect(JSON.parse(a.text).reason).toBe('bad_request')
    }
    expect(seen).toEqual([])
  })

  it('the limits are inclusive', () => {
    expect(upstreamRequest('start', null, { graph: 'a'.repeat(128) + '.json' }).body).toEqual({ graph: 'a'.repeat(128) + '.json', dry_run: true })
    expect(upstreamRequest('steer', 'r'.repeat(128), { message: 'x'.repeat(2000) }).path).toBe(`/runs/${'r'.repeat(128)}/steer`)
    expect(upstreamRequest('start', null, { graph: 'g.json', run_id: '', inputs: {} }).body).toEqual({ graph: 'g.json', dry_run: true })
  })
})

describe('an admin against a live loop-engine mock (rules 5 and 6)', () => {
  it('starts, steers, approves YES and NO and resumes, with the bearer token, exact paths and bodies', async () => {
    setEnv()
    const r1 = await start({ graph: 'starter.json' })
    expect(r1.status).toBe(202)
    expect(await r1.json()).toEqual({ ok: true, status: 202, result: { run_id: 'r-1', graph_id: 'g', status: 'RUNNING' } })
    reply = () => ({ status: 202, body: { run_id: 'r-1', steer_id: 7, queued: true } })
    expect((await steer('r-1', { message: '  look at the tests  ' })).status).toBe(202)
    reply = (s) => ({ status: 202, body: { run_id: 'r-1', answer: (s.body as { answer: string }).answer, recorded: true } })
    const y = await approve('r-1', { answer: 'YES' })
    expect([y.status, (await y.json()).result.answer]).toEqual([202, 'YES'])
    const n = await approve('r-1', { answer: 'NO' })
    expect([n.status, (await n.json()).result.answer]).toEqual([202, 'NO'])
    reply = () => ({ status: 202, body: { run_id: 'r-1', graph_id: 'g', status: 'RUNNING' } })
    expect((await resume('r-1', {})).status).toBe(202)
    expect((await start({ graph: 'starter.json', run_id: 'my.run_1', dry_run: false, inputs: { topic: 'x' } })).status).toBe(202)
    expect(seen).toEqual([
      { method: 'POST', url: '/runs', auth: `Bearer ${TOKEN}`, body: { graph: 'starter.json', dry_run: true } },
      { method: 'POST', url: '/runs/r-1/steer', auth: `Bearer ${TOKEN}`, body: { message: '  look at the tests  ' } },
      { method: 'POST', url: '/runs/r-1/answer', auth: `Bearer ${TOKEN}`, body: { answer: 'YES' } },
      { method: 'POST', url: '/runs/r-1/answer', auth: `Bearer ${TOKEN}`, body: { answer: 'NO' } },
      // Spec 0040: a resume with no dry_run sends {}, so loop-engine resumes the run as it started.
      { method: 'POST', url: '/runs/r-1/resume', auth: `Bearer ${TOKEN}`, body: {} },
      { method: 'POST', url: '/runs', auth: `Bearer ${TOKEN}`, body: { graph: 'starter.json', dry_run: false, run_id: 'my.run_1', inputs: { topic: 'x' } } },
    ])
  })

  it('passes 409, 422, 429, 404 and 503 on with fixed reasons, and maps 401 and 500 to 502', async () => {
    setEnv()
    const cases: [number, unknown, number, string][] = [
      [409, { error: 'the run is DELIVERED, which is final; nothing to steer' }, 409, 'conflict'],
      [422, { error: 'the graph is not valid', errors: Array.from({ length: 25 }, (_, i) => `V0${i % 8} problem ${i}`) }, 422, 'invalid_graph'],
      [429, { error: 'too many runs' }, 429, 'too_many_runs'],
      [404, { error: 'no such run' }, 404, 'not_found'],
      [503, { error: 'the checkpoint store is unavailable' }, 503, 'loop_api_unavailable'],
      [403, { error: 'this server starts dry runs only; nothing was started' }, 403, 'loop_api_forbidden'],
      [401, { error: 'unauthorized' }, 502, 'loop_api_unauthorized'],
      [500, { error: 'internal error' }, 502, 'loop_api_error'],
      [418, 'not an object', 502, 'loop_api_error'],
    ]
    for (const [up, body, status, reason] of cases) {
      reply = () => ({ status: up, body })
      const r = await steer('r-1', { message: 'hi' })
      const j = await r.json()
      expect([r.status, j.reason, j.status], String(up)).toEqual([status, reason, up])
      expect(typeof j.error).toBe('string')
      if (up === 422) expect(j.errors).toHaveLength(20)
    }
  })

  it('never shows the token, the URL or the token path, in a refusal or a success, however deep', async () => {
    setEnv()
    const host = BASE.replace('http://', '')
    const echo = `token ${TOKEN} at ${BASE}/runs from ${TOKEN_FILE} host ${host}`
    reply = () => ({ status: 409, body: { error: echo, errors: [echo] } })
    const bad = await (await steer('r-1', { message: 'hi' })).text()
    reply = () => ({ status: 202, body: { run_id: 'r-1', deep: [{ [TOKEN]: { note: echo } }], url: BASE } })
    const good = await (await start({ graph: 'g.json' })).text()
    for (const text of [bad, good]) {
      for (const secret of [TOKEN, BASE, TOKEN_FILE, host, dir]) expect(text).not.toContain(secret)
      expect(text).toContain('[redacted]')
    }
    expect(JSON.parse(good).result.deep[0]).toHaveProperty('[redacted]')
    expect(redact({ [TOKEN]: [TOKEN] }, [TOKEN])).toEqual({ '[redacted]': ['[redacted]'] })
  })

  it('refuses 301, 302, 307 and 308 without following them, so the token never reaches the redirect target', async () => {
    setEnv()
    for (const code of [301, 302, 303, 307, 308]) {
      reply = () => ({ status: code, headers: { location: `${OTHER}/steal` } })
      const r = await start({ graph: 'g.json' })
      expect([r.status, (await r.json()).reason], String(code)).toEqual([502, 'loop_api_redirect_refused'])
    }
    expect(otherSeen).toBe(0)
  })

  it('a closed port is loop_api_unreachable, a hang is loop_api_timeout, non-JSON or oversized is loop_api_bad_response', async () => {
    setEnv()
    const closed = createServer()
    const url = await listen(closed)
    await new Promise((ok) => closed.close(ok))
    process.env.LOOP_ENGINE_API_URL = url
    expect((await (await start({ graph: 'g.json' })).json()).reason).toBe('loop_api_unreachable')
    process.env.LOOP_ENGINE_API_URL = BASE
    reply = () => ({ status: 202, hang: true })
    const t = await control(req('/api/v1/runs', { graph: 'g.json' }), 'start', null, { timeoutMs: 200 })
    expect([t.status, t.body.reason]).toEqual([504, 'loop_api_timeout'])
    reply = () => ({ status: 202, raw: 'not json' })
    expect((await (await start({ graph: 'g.json' })).json()).reason).toBe('loop_api_bad_response')
    reply = () => ({ status: 202, raw: JSON.stringify({ pad: 'x'.repeat(300 * 1024) }) })
    const big = await start({ graph: 'g.json' })
    expect([big.status, (await big.json()).reason]).toEqual([502, 'loop_api_bad_response'])
  })
})

describe('changed_files and an audited force_reason on POST /api/v1/runs (spec 0031)', () => {
  it('forwards a dry run\'s changed files and the trimmed reason, and sends neither when not given', async () => {
    setEnv()
    const files = ['hosts/x.yaml', '.github/workflows/ci.yml', 'a b/c-d_e.f', 'x..y']
    expect((await start({ graph: 'g.json', changed_files: files })).status).toBe(202)
    expect((await start({ graph: 'g.json', changed_files: files, force_reason: '  reviewed: the other lane only reads it  ' })).status).toBe(202)
    expect((await start({ graph: 'g.json', changed_files: [], force_reason: null })).status).toBe(202)
    expect((await start({ graph: 'g.json', changed_files: Array(200).fill('p'), force_reason: 'x'.repeat(500) })).status).toBe(202) // inclusive
    expect(seen.map((s) => s.body)).toEqual([
      { graph: 'g.json', dry_run: true, changed_files: files },
      { graph: 'g.json', dry_run: true, changed_files: files, force_reason: 'reviewed: the other lane only reads it' },
      { graph: 'g.json', dry_run: true },
      { graph: 'g.json', dry_run: true, changed_files: Array(200).fill('p'), force_reason: 'x'.repeat(500) },
    ])
  })

  it('refuses a bad changed file or reason 400 bad_request with no call', async () => {
    setEnv()
    const badFiles: unknown[] = ['hosts/x.yaml', Array(201).fill('p'), [7], [''], ['/etc/passwd'], ['../secret'], ['a/../../b'], ['a/..'], ['a\\b'], ['x'.repeat(257)], ['a\0b'], ['a\nb'], ['é.txt']]
    const badReasons: unknown[] = ['', '   ', 'x'.repeat(501), ' ' + 'x'.repeat(501), 'a\0b', 'one\ntwo', 'tab\there', '\x7f', 7, ['why'], {}]
    const cases = [
      ...badFiles.map((changed_files) => start({ graph: 'g.json', changed_files })),
      start({ graph: 'g.json', dry_run: false, changed_files: ['p'] }), // a live run reads its own change
      ...badReasons.map((force_reason) => start({ graph: 'g.json', force_reason })),
    ]
    for (const a of await answers(cases)) {
      expect(a.status, a.text).toBe(400)
      expect(JSON.parse(a.text).reason).toBe('bad_request')
    }
    expect(seen).toEqual([])
  })

  it('says collision: true for loop-engine\'s changed_files_conflict, and passes on no list of the other runs', async () => {
    setEnv()
    reply = () => ({ status: 409, body: { error: 'a changed file is also changed by an open run; nothing was started', reason: 'changed_files_conflict', conflicts: [{ run_id: 'busy-1', files: ['hosts/x.yaml'] }] } })
    const r = await start({ graph: 'g.json', changed_files: ['hosts/x.yaml'] })
    const j = await r.json()
    expect([r.status, j.reason, j.status, j.collision]).toEqual([409, 'conflict', 409, true])
    expect(j).not.toHaveProperty('conflicts')
    expect(JSON.stringify(j)).not.toContain('busy-1')
    reply = () => ({ status: 409, body: { error: 'the run already exists' } })
    const dup = await (await start({ graph: 'g.json', run_id: 'r-1' })).json()
    expect([dup.reason, dup.collision]).toEqual(['conflict', undefined])
    reply = () => ({ status: 422, body: { error: 'x', reason: 'changed_files_conflict' } })
    expect((await (await start({ graph: 'g.json' })).json()).collision).toBeUndefined()
  })
})

describe('the sign-in proxy and the control POSTs (rule 1)', () => {
  const at = (p: string, method = 'POST') => proxy(new NextRequest(SITE + p, { method }))
  it('lets the four POSTs through to their 503 while loop control is off, and needs a session for them once it is on', async () => {
    setEnv(false)
    for (const p of ['/api/v1/runs', '/api/v1/runs/r-1/steer', '/api/v1/runs/r-1/approve', '/api/v1/runs/r-1/resume']) {
      expect(at(p).headers.get('x-middleware-next'), p).toBe('1')
      expect(isControlPost('POST', p)).toBe(true)
    }
    // Only those four: a GET, another path or another method still needs a session.
    for (const [p, m] of [['/api/v1/runs', 'GET'], ['/api/v1/runs/r-1', 'POST'], ['/api/v1/runs/r-1/answer', 'POST'], ['/api/v1/runs/r-1/steer/x', 'POST'], ['/api/v1/facts', 'POST']]) {
      expect(at(p, m).status, `${m} ${p}`).toBe(401)
    }
    process.env.LOOP_ENGINE_API_URL = BASE
    for (const p of ['/api/v1/runs', '/api/v1/runs/r-1/steer']) expect(at(p).status, p).toBe(401)
    expect(seen).toEqual([])
  })
})

describe('the setting (rule 5)', () => {
  const read = () => Buffer.from(TOKEN)
  it('accepts https, loopback http and cluster Service http, and keeps a path prefix', () => {
    expect(baseUrl({ LOOP_ENGINE_API_URL: 'https://loop.example/api/' })).toEqual({ base: 'https://loop.example/api', loopback: false })
    expect(baseUrl({ LOOP_ENGINE_API_URL: 'http://127.0.0.1:8090' }).loopback).toBe(true)
    expect(baseUrl({ LOOP_ENGINE_API_URL: 'http://localhost:8090' }).loopback).toBe(true)
    expect(baseUrl({ LOOP_ENGINE_API_URL: 'http://[::1]:8090' }).loopback).toBe(true)
    expect(baseUrl({ LOOP_ENGINE_API_URL: 'http://loop-engine.lab.svc:8090' }).loopback).toBe(false)
    expect(baseUrl({ LOOP_ENGINE_API_URL: 'http://loop-engine.lab.svc.cluster.local:8090' }).loopback).toBe(false)
  })
  it('refuses any other URL as loop_control_misconfigured, with no call', async () => {
    for (const u of ['http://loop.example', 'ftp://loop.example', 'https://u:p@loop.example', 'https://u@loop.example', 'https://loop.example?x=1', 'https://loop.example#f', 'https://loop.example?', 'not a url', 'http://svc.evil.example']) {
      expect(controlState({ LOOP_ENGINE_API_URL: u, LOOP_ENGINE_API_TOKEN_FILE: TOKEN_FILE }, read), u).toBe('misconfigured')
    }
    setEnv()
    process.env.LOOP_ENGINE_API_URL = 'http://loop.example:8090'
    const spy = vi.spyOn(globalThis, 'fetch')
    const r = await start({ graph: 'g.json' })
    expect([r.status, await r.json()]).toEqual([503, { error: REASONS.loop_control_misconfigured, reason: 'loop_control_misconfigured' }])
    expect(spy).not.toHaveBeenCalled()
  })
  it('a host off loopback needs a readable, well-formed token file; loopback needs none', async () => {
    const off = { LOOP_ENGINE_API_URL: 'https://loop.example' }
    expect(controlState(off, read)).toBe('misconfigured')
    expect(controlState({ ...off, LOOP_ENGINE_API_TOKEN_FILE: '/nope' }, () => { throw new Error('ENOENT /nope') })).toBe('misconfigured')
    expect(controlState({ ...off, LOOP_ENGINE_API_TOKEN_FILE: TOKEN_FILE }, () => Buffer.from('two words'))).toBe('misconfigured')
    expect(controlState({ ...off, LOOP_ENGINE_API_TOKEN_FILE: TOKEN_FILE }, () => Buffer.alloc(5000, 'a'))).toBe('misconfigured')
    expect(controlState({ ...off, LOOP_ENGINE_API_TOKEN_FILE: TOKEN_FILE }, read)).toBe('on')
    expect(controlState({ LOOP_ENGINE_API_URL: 'http://127.0.0.1:8090' }, read)).toBe('on')
    // Loopback without a token file sends no Authorization header.
    setEnv()
    delete process.env.LOOP_ENGINE_API_TOKEN_FILE
    expect((await start({ graph: 'g.json' })).status).toBe(202)
    expect(seen[0].auth).toBeUndefined()
  })
  it('a same-origin request: the action header, and an Origin and Sec-Fetch-Site that name this site when present', () => {
    const env = { HUB_AUTH: 'off' }
    const h = (x: Record<string, string>) => new Headers({ 'x-central-hub-action': '1', host: 'hub.test:3000', ...x })
    expect(sameOrigin(h({}), 'http://hub.test:3000/api/v1/runs', env)).toBe(true)
    expect(sameOrigin(h({ origin: 'http://hub.test:3000' }), 'http://hub.test:3000/api/v1/runs', env)).toBe(true)
    expect(sameOrigin(h({ origin: 'http://hub.test:3001' }), 'http://hub.test:3000/api/v1/runs', env)).toBe(false)
    expect(sameOrigin(h({ 'x-forwarded-host': 'hub.example.com', 'x-forwarded-proto': 'https', origin: 'https://hub.example.com' }), 'http://hub.test:3000/', env)).toBe(true)
    expect(sameOrigin(h({ 'sec-fetch-site': 'none' }), 'http://hub.test:3000/', env)).toBe(false)
    // The scheme counts: the same host over another scheme is another origin.
    expect(sameOrigin(h({ origin: 'https://hub.test:3000' }), 'http://hub.test:3000/api/v1/runs', env)).toBe(false)
    expect(sameOrigin(h({ 'x-forwarded-host': 'hub.example.com', origin: 'https://hub.example.com' }), 'http://hub.test:3000/', env)).toBe(false)
    expect(sameOrigin(h({ 'x-forwarded-host': 'hub.example.com', 'x-forwarded-proto': 'https', origin: 'http://hub.example.com' }), 'http://hub.test:3000/', env)).toBe(false)
  })
  it('with sign-in on, an Origin must be one of HUB_PUBLIC_URLS exactly, scheme included', async () => {
    setEnv()
    for (const origin of ['http://hub.example.com', 'https://hub.example.com:8443', 'https://other.example.com']) {
      const r = await start({ graph: 'g.json' }, { headers: { origin } })
      expect([r.status, (await r.json()).reason], origin).toEqual([403, 'forbidden_cross_origin'])
    }
    // The request's own Host is not enough while sign-in names the public URLs.
    const own = await start({ graph: 'g.json' }, { headers: { origin: 'http://hub.example.com', host: 'hub.example.com', 'x-forwarded-proto': 'http' } })
    expect(own.status).toBe(403)
    expect(seen).toEqual([])
  })
})

describe('what the run page offers (rule 7)', () => {
  it('answers while a question waits, resumes once answered or failed, steers while not final', () => {
    const ev = (...kinds: string[]) => kinds.map((kind) => ({ kind }))
    expect(offers('PAUSED_ASK', ev('created', 'ask'))).toEqual({ canAnswer: true, canResume: false, canSteer: true })
    expect(offers('PAUSED_ASK', ev('created', 'ask', 'answer'))).toEqual({ canAnswer: false, canResume: true, canSteer: true })
    expect(offers('FAILED', ev('created'))).toEqual({ canAnswer: false, canResume: true, canSteer: false })
    expect(offers('RUNNING', ev('created'))).toEqual({ canAnswer: false, canResume: false, canSteer: true })
    for (const s of ['DELIVERED', 'ABORTED'] as const) expect(offers(s, ev('created', 'finished'))).toEqual({ canAnswer: false, canResume: false, canSteer: false })
  })
})

describe('SPEC-0126 remote Studio edits', () => {
  const path = '/api/v1/studio/code-edit'
  const jobId = 'hj-1234abcd'
  const params = { params: Promise.resolve({ jobId }) }
  const edit = { prompt: 'Update heading', routePath: '/studio', pickedElement: { selector: 'h1' } }
  const job = { job_id: jobId, agent_id: 'studio-edit', step_id: 'studio-edit', harness: 'antigravity', job_kind: 'loop_step' }
  const poll = (cookie = ADMIN) => getEdit(new Request(SITE + path + '/' + jobId, {
    headers: req(path, {}, { cookie }).headers,
  }), params)

  it('queues a fixed scope, polls the diff, and exposes only the expected PR URL', async () => {
    setEnv()
    reply = () => ({ status: 202, body: { job: { ...job, status: 'queued' } } })
    const response = await postEdit(req(path, { ...edit, repo: 'other', agent: 'other' }))
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ ok: true, mode: 'remote_queue', jobId, status: 'queued' })
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/workbench/harness/jobs',
      body: { ...edit, repo: 'central-hub-app', mode: 'remote_queue', agent: 'antigravity' } })
    const prUrl = 'https://github.com/jonhill90/central-hub-app/pull/123'
    for (const link of [prUrl, 'https://evil.example.com']) {
      reply = () => ({ status: 200, body: { job: { ...job, status: 'completed', prompt_text: 'hidden',
        result_text: JSON.stringify({ diff: '+PASSWORD=abcdefghijklmnop', prUrl: link }) } } })
      const result = await poll()
      expect(result.headers.get('cache-control')).toBe('no-store')
      expect(await result.json()).toEqual({ ok: true, jobId, status: 'completed', diff: '+PASSWORD=[REDACTED]',
        prUrl: link === prUrl ? link : null, truncated: false })
    }
    expect(seen[1].url).toBe('/workbench/harness/jobs/' + jobId)
    reply = () => ({ status: 200, body: { job: { ...job, job_kind: 'chat' } } })
    expect((await poll()).status).toBe(404)
  })

  it('passes on which worker claimed the job and why it failed, scrubbed', async () => {
    setEnv()
    reply = () => ({ status: 200, body: { job: { ...job, status: 'failed', claimed_by: 'box-studio',
      error_text: 'agy exited 1 PASSWORD=abcdefghijklmnop' } } })
    expect(await (await poll()).json()).toMatchObject({ status: 'failed', workerId: 'box-studio',
      error: 'agy exited 1 PASSWORD=[REDACTED]' })
  })

  it('rejects viewers, missing sessions, cross-origin requests, unsafe fields and bad IDs before forwarding', async () => {
    setEnv()
    const denied: Parameters<typeof req>[2][] = [{ cookie: VIEWER }, { cookie: null }, { headers: { origin: 'https://evil.example' } },
      { headers: { 'x-central-hub-action': '0' } }]
    for (const opts of denied) {
      expect((await postEdit(req(path, edit, opts))).status).toBe(403)
      expect((await getEdit(req(path, edit, opts), params)).status).toBe(403)
    }
    for (const change of [{ prompt: 'rm -rf /' }, { prompt: 'cat .env' }, { routePath: '/%2e%2e/x' },
      { path: '../x' }, { pickedElement: { selector: 'kubectl get nodes' } }, { annotationSvg: 'ssh root@example' }]) {
      expect([400, 403]).toContain((await postEdit(req(path, { ...edit, ...change }))).status)
    }
    expect((await getEdit(req(path, edit), { params: Promise.resolve({ jobId: '../jobs' }) })).status).toBe(400)
    vi.stubEnv('STUDIO_CODE_EDIT_WORKTREE', '/invalid')
    try {
      expect((await postEdit(req(path, edit))).status).toBe(403)
    } finally {
      vi.unstubAllEnvs()
    }
    expect(seen).toEqual([])
  })
})
