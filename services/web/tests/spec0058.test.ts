import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { POST as openRoute } from '@/app/api/v1/workbench/boxes/[boxId]/tty/route'
import { DELETE as closeRoute, GET as pollRoute, POST as inputRoute } from '@/app/api/v1/workbench/boxes/[boxId]/tty/[sessionId]/route'
import { GET as watchRoute } from '@/app/api/v1/workbench/boxes/[boxId]/watch/route'
import { GET as statusRoute } from '@/app/api/v1/workbench/boxes/status/route'
import { boxTtyEnabled, checkPollQuery, checkSessionId, checkTtyInput, checkTtyOpen, checkWatchQuery, ttySessionOut, watchOut } from '@/lib/box-tty'
import {
  BOX_TTY_OFF, InputBatcher, TTY_OFF_SENTENCE, WATCH_OFF_SENTENCE, chunkInput, decodeB64, stripAnsi, textOf, ttyFlagOn, ttyPath, ttySize, ttyStatusLine,
  type WbTtySession,
} from '@/lib/boxes'
import type { WbAgent } from '@/lib/workbench-catalog'
import { AgentBoxWatch } from '@/components/AgentBoxWatch'
import { BoxTerminal } from '@/components/BoxTerminal'
import { BoxWatchPanel, watchText } from '@/components/BoxWatchPanel'

// Spec 0058: a box's interactive terminal and watch view. /api/v1/workbench/boxes/<id>/tty* and /watch against a
// loopback mock of `loop-engine serve`: admins only, a change from this site, HUB_ENABLE_BOX_TTY checked after the
// caller and before any call, the answer rebuilt to the contract's fields, never cached; and the pure helpers the
// terminal uses (base64, ANSI, batching, sizes).
const SECRET = 'oidc-tty-test-secret'
const TOKEN = 'loop-engine-tty-token-0123456789'
const SITE = 'https://hub.example.com'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-tty-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const sealed = (groups: string[]) => seal({ sub: 'u1', name: 'person', username: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = sealed(['lab-admins'])
const VIEWER = sealed(['lab-viewers'])
const T = '2026-12-06T12:00:00.000000+00:00'
const BOX_ID = 'bx-0123456789abcdef'
const SID = `tty-${'ab'.repeat(16)}`
const SESSION: WbTtySession = {
  session_id: SID, box_id: BOX_ID, transport: 'k8s', cols: 100, rows: 30, status: 'open', created_at: T, last_activity_at: T, expires_at: T,
  idle_timeout_seconds: 900, bytes_in: 0, bytes_out: 0, exit_code: null, close_reason: null,
}
const WS = { ...SESSION, ws_path: `/workbench/boxes/${BOX_ID}/tty/${SID}` }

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
const ENV_KEYS = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'LOOP_ENGINE_API_URL', 'LOOP_ENGINE_API_TOKEN_FILE', 'LOOP_ENGINE_ADMIN_GROUPS', 'HUB_ENABLE_BOX_TTY']
function setEnv(tty: string | null = '1', on = true) {
  Object.assign(process.env, { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: SITE })
  if (on) Object.assign(process.env, { LOOP_ENGINE_API_URL: BASE, LOOP_ENGINE_API_TOKEN_FILE: path.join(dir, 'token') })
  else { delete process.env.LOOP_ENGINE_API_URL; delete process.env.LOOP_ENGINE_API_TOKEN_FILE }
  if (tty === null) delete process.env.HUB_ENABLE_BOX_TTY
  else process.env.HUB_ENABLE_BOX_TTY = tty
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
const box = (boxId: string) => ({ params: Promise.resolve({ boxId }) })
const ses = (boxId: string, sessionId: string) => ({ params: Promise.resolve({ boxId, sessionId }) })
const TTY = `/api/v1/workbench/boxes/${BOX_ID}/tty`

describe('/api/v1/workbench/boxes/<id>/tty* and /watch (spec 0058)', () => {
  it('opens, polls, types, resizes and closes a session for an admin, with the actor, and drops ws_path', async () => {
    reply = (s) => s.method === 'POST' && s.url.endsWith('/tty') ? { status: 201, body: { session: WS } }
      : s.method === 'GET' ? { status: 200, body: { session: WS, output_b64: 'aGkNCg==', offset: 0, next_offset: 4, closed: false, truncated: false, extra: 1 } }
        : s.method === 'DELETE' ? { status: 200, body: { session: { ...WS, status: 'closed', close_reason: 'closed by the owner', exit_code: 0 } } }
          : { status: 200, body: { session: { ...WS, bytes_in: 3 } } }
    const made = await json(await openRoute(req('POST', TTY, { cols: 120, rows: 40 }), box(BOX_ID)))
    expect(made.status).toBe(201)
    expect(made.cache).toContain('no-store')
    expect(made.body.result).toEqual({ session: SESSION })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: `/workbench/boxes/${BOX_ID}/tty`, auth: `Bearer ${TOKEN}`, actor: 'web:person', body: { cols: 120, rows: 40 } })
    const polled = await json(await pollRoute(req('GET', `${TTY}/${SID}?after=0&wait_ms=2000`), ses(BOX_ID, SID)))
    expect(polled.status).toBe(200)
    expect(seen.at(-1)?.url).toBe(`/workbench/boxes/${BOX_ID}/tty/${SID}?after=0&wait_ms=2000`)
    expect(Object.keys(polled.body.result as object).sort()).toEqual(['closed', 'next_offset', 'offset', 'output_b64', 'session', 'truncated'])
    const typed = await json(await inputRoute(req('POST', `${TTY}/${SID}`, { input: 'ls\r' }), ses(BOX_ID, SID)))
    expect(typed.status).toBe(200)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', body: { input: 'ls\r' }, actor: 'web:person' })
    expect((await inputRoute(req('POST', `${TTY}/${SID}`, { cols: 80, rows: 24 }), ses(BOX_ID, SID))).status).toBe(200)
    const closed = await json(await closeRoute(req('DELETE', `${TTY}/${SID}`), ses(BOX_ID, SID)))
    expect(closed.status).toBe(200)
    expect(seen.at(-1)).toMatchObject({ method: 'DELETE', url: `/workbench/boxes/${BOX_ID}/tty/${SID}`, body: null })
    expect((closed.body.result as { session: WbTtySession }).session.status).toBe('closed')
  })
  it('reads the watch view with ?snapshot=1', async () => {
    reply = () => ({ status: 200, body: { box_id: BOX_ID, enabled: true, status: 'ready', bind: '127.0.0.1', port: 7681, detail: 'ready', snapshot_b64: 'JCBscw==' } })
    const w = await json(await watchRoute(req('GET', `/api/v1/workbench/boxes/${BOX_ID}/watch?snapshot=1`), box(BOX_ID)))
    expect(w.status).toBe(200)
    expect(seen.at(-1)?.url).toBe(`/workbench/boxes/${BOX_ID}/watch?snapshot=1`)
    expect((w.body.result as { snapshot_b64: string }).snapshot_b64).toBe('JCBscw==')
  })
  it('off by default: 404 box_tty_off after the caller is checked, and nothing is called', async () => {
    for (const flag of [null, '0', 'yes', 'TRUE', ' 1']) {
      setEnv(flag)
      const off = await json(await openRoute(req('POST', TTY, {}), box(BOX_ID)))
      expect([off.status, off.body.code, off.body.error, off.body.reason], String(flag)).toEqual([404, 'box_tty_off', BOX_TTY_OFF, 'not_found'])
      expect((await watchRoute(req('GET', `/api/v1/workbench/boxes/${BOX_ID}/watch`), box(BOX_ID))).status).toBe(404)
      expect((await pollRoute(req('GET', `${TTY}/${SID}`), ses(BOX_ID, SID))).status).toBe(404)
      // The caller still first: no session is 401, a viewer 403, a change from elsewhere 403.
      expect((await pollRoute(req('GET', `${TTY}/${SID}`, undefined, null), ses(BOX_ID, SID))).status).toBe(401)
      expect((await watchRoute(req('GET', `/api/v1/workbench/boxes/${BOX_ID}/watch`, undefined, VIEWER), box(BOX_ID))).status).toBe(403)
      expect((await closeRoute(req('DELETE', `${TTY}/${SID}`, undefined, ADMIN, { origin: 'https://evil.example' }), ses(BOX_ID, SID))).status).toBe(403)
    }
    setEnv('true')
    expect(boxTtyEnabled()).toBe(true)
    setEnv('1', false)
    const unset = await json(await openRoute(req('POST', TTY, {}), box(BOX_ID)))
    expect([unset.status, unset.body.reason]).toEqual([503, 'loop_control_not_configured'])
    expect(seen).toEqual([])
  })
  it('is admins only and refuses a bad id, query or body before any call', async () => {
    expect((await openRoute(req('POST', TTY, {}, VIEWER), box(BOX_ID))).status).toBe(403)
    expect((await inputRoute(req('POST', `${TTY}/${SID}`, { input: 'x' }, ADMIN, { 'x-central-hub-action': null }), ses(BOX_ID, SID))).status).toBe(403)
    for (const [r, what] of [
      [await openRoute(req('POST', '/api/v1/workbench/boxes/bx-NOPE/tty', {}), box('bx-NOPE')), 'box id'],
      [await pollRoute(req('GET', `${TTY}/tty-123`), ses(BOX_ID, 'tty-123')), 'session id'],
      [await pollRoute(req('GET', `${TTY}/${SID}?after=-1`), ses(BOX_ID, SID)), 'after'],
      [await pollRoute(req('GET', `${TTY}/${SID}?wait_ms=5001`), ses(BOX_ID, SID)), 'wait_ms'],
      [await pollRoute(req('GET', `${TTY}/${SID}?after=1&after=2`), ses(BOX_ID, SID)), 'once each'],
      [await watchRoute(req('GET', `/api/v1/workbench/boxes/${BOX_ID}/watch?snapshot=true`), box(BOX_ID)), 'snapshot=1'],
      [await openRoute(req('POST', TTY, { cols: 501 }), box(BOX_ID)), 'cols'],
      [await openRoute(req('POST', TTY, { image: 'x' }), box(BOX_ID)), 'the body is'],
      [await inputRoute(req('POST', `${TTY}/${SID}`, {}), ses(BOX_ID, SID)), 'at least one'],
      [await inputRoute(req('POST', `${TTY}/${SID}`, { input: 'x'.repeat(8193) }), ses(BOX_ID, SID)), '8192'],
      [await closeRoute(req('DELETE', `${TTY}/${SID}?force=1`), ses(BOX_ID, SID)), 'no query'],
    ] as const) {
      const a = await json(r as Response)
      expect(a.status, what).toBe(400)
      expect(String(a.body.error)).toContain(what)
    }
    expect(seen).toEqual([])
  })
  it('passes on loop-engine\'s known code with the app\'s sentence; a bad answer is 502', async () => {
    reply = () => ({ status: 503, body: { error: 'tty off on internal host', code: 'tty_disabled' } })
    const off = await json(await openRoute(req('POST', TTY, {}), box(BOX_ID)))
    expect([off.status, off.body.code]).toEqual([503, 'tty_disabled'])
    expect(JSON.stringify(off.body)).not.toContain('internal host')
    reply = () => ({ status: 409, body: { error: 'x', code: 'session_closed' } })
    expect((await json(await inputRoute(req('POST', `${TTY}/${SID}`, { input: 'x' }), ses(BOX_ID, SID)))).body.code).toBe('session_closed')
    reply = () => ({ status: 404, body: { error: 'x', code: 'no_such_session' } })
    expect((await json(await pollRoute(req('GET', `${TTY}/${SID}`), ses(BOX_ID, SID)))).body).toMatchObject({ reason: 'not_found', code: 'no_such_session' })
    reply = () => ({ status: 200, body: { session: { ...WS, session_id: `tty-${'c'.repeat(32)}` }, output_b64: '', offset: 0, next_offset: 0, closed: false, truncated: false } })
    expect((await pollRoute(req('GET', `${TTY}/${SID}`), ses(BOX_ID, SID))).status).toBe(502)
    reply = () => ({ status: 200, body: { session: WS, output_b64: '<script>', offset: 0, next_offset: 0, closed: false, truncated: false } })
    expect((await pollRoute(req('GET', `${TTY}/${SID}`), ses(BOX_ID, SID))).status).toBe(502)
    reply = () => ({ status: 200, body: { box_id: BOX_ID, enabled: true, status: 'ready', bind: 'box.example.com', port: 7681, detail: '', snapshot_b64: null } })
    expect((await watchRoute(req('GET', `/api/v1/workbench/boxes/${BOX_ID}/watch`), box(BOX_ID))).status).toBe(502)
  })
  it('the status read passes on loop-engine\'s three new fields when it names them', async () => {
    reply = () => ({ status: 200, body: { live_enabled: true, target: 'c1', target_namespace: 'hub-agents', active_count: 0, max_active: 3, tty_transport: 'k8s', box_tokens_enabled: true, watch_default_enabled: true } })
    const st = await json(await statusRoute(req('GET', '/api/v1/workbench/boxes/status')))
    expect(st.body.result).toMatchObject({ tty_transport: 'k8s', box_tokens_enabled: true, watch_default_enabled: true })
    reply = () => ({ status: 200, body: { live_enabled: true, target: 'c1', target_namespace: 'hub-agents', active_count: 0, max_active: 3, tty_transport: 'ssh' } })
    expect((await statusRoute(req('GET', '/api/v1/workbench/boxes/status'))).status).toBe(502)
  })
})

describe('the terminal\'s pure helpers (spec 0058)', () => {
  it('the flag is exactly "1" or "true"', () => {
    expect([ttyFlagOn('1'), ttyFlagOn('true'), ttyFlagOn(undefined), ttyFlagOn('0'), ttyFlagOn('True'), ttyFlagOn('yes'), ttyFlagOn('')]).toEqual([true, true, false, false, false, false, false])
    expect(boxTtyEnabled({})).toBe(false)
    expect(boxTtyEnabled({ HUB_ENABLE_BOX_TTY: '1' })).toBe(true)
  })
  it('the checks take what loop-engine takes and nothing else', () => {
    expect(checkSessionId(SID)).toBe(SID)
    expect(() => checkSessionId('tty-ABC')).toThrow()
    expect(checkPollQuery(new URLSearchParams('after=007&wait_ms=0'))).toBe('?after=7&wait_ms=0')
    expect(checkPollQuery(new URLSearchParams(''))).toBe('')
    for (const q of ['after=1.5', 'wait_ms=-1', 'wait_ms=9999', 'limit=1', 'after=']) expect(() => checkPollQuery(new URLSearchParams(q)), q).toThrow()
    expect(checkWatchQuery(new URLSearchParams('snapshot=1'))).toBe('?snapshot=1')
    expect(checkWatchQuery(new URLSearchParams(''))).toBe('')
    for (const q of ['snapshot=0', 'snapshot=1&x=1', 'x=1']) expect(() => checkWatchQuery(new URLSearchParams(q)), q).toThrow()
    expect(checkTtyOpen({})).toEqual({})
    expect(checkTtyOpen({ cols: 1, rows: 200 })).toEqual({ cols: 1, rows: 200 })
    for (const b of [{ cols: 0 }, { rows: 201 }, { cols: 1.5 }, { shell: 'bash' }]) expect(() => checkTtyOpen(b)).toThrow()
    expect(checkTtyInput({ input: '\u001b[A' })).toEqual({ input: '\u001b[A' })
    expect(checkTtyInput({ input: '😀'.repeat(2048) })).toHaveProperty('input')
    expect(() => checkTtyInput({ input: '😀'.repeat(2049) })).toThrow() // 8196 UTF-8 bytes
    for (const b of [{}, { input: 3 }, { input: 'x', note: 'y' }]) expect(() => checkTtyInput(b)).toThrow()
    expect(ttySessionOut(WS, BOX_ID)).toEqual(SESSION)
    expect(ttySessionOut(WS, 'bx-ffffffffffffffff')).toBeNull()
    expect(ttySessionOut({ ...WS, transport: 'ssh' }, BOX_ID)).toBeNull()
    expect(watchOut({ box_id: BOX_ID, enabled: false, status: 'disabled', bind: '127.0.0.1', port: 7681, detail: 'off' }, BOX_ID)).toMatchObject({ snapshot_b64: null })
  })
  it('decodes base64 to bytes, bytes to text across a split character, and takes escape sequences out', () => {
    expect([...decodeB64('aGk=')]).toEqual([104, 105])
    expect(decodeB64('!!!').length).toBe(0)
    expect(decodeB64('').length).toBe(0)
    const d = new TextDecoder()
    const euro = new TextEncoder().encode('€')
    expect(textOf(euro.slice(0, 1), d) + textOf(euro.slice(1), d)).toBe('€')
    expect(stripAnsi('\u001b[1;32mok\u001b[0m\r\n$ \u001b]0;title\u0007ls\u0007')).toBe('ok\n$ ls')
  })
  it('sizes, paths, chunks and the status line', () => {
    expect(ttySize(900.7, 40.2)).toEqual({ cols: 500, rows: 40 })
    expect(ttySize(0, 10)).toBeNull()
    expect(ttySize(NaN, 10)).toBeNull()
    expect(ttyPath(BOX_ID)).toBe(`/api/v1/workbench/boxes/${BOX_ID}/tty`)
    expect(ttyPath(BOX_ID, SID)).toBe(`/api/v1/workbench/boxes/${BOX_ID}/tty/${SID}`)
    expect(chunkInput('abcde', 2)).toEqual(['ab', 'cd', 'e'])
    expect(chunkInput('', 2)).toEqual([])
    expect(chunkInput('a€b', 3)).toEqual(['a', '€', 'b']) // € is 3 UTF-8 bytes, never split
    expect(ttyStatusLine(null)).toBe('No session')
    expect(ttyStatusLine(SESSION)).toBe('open · k8s · 100×30 · 0 B in · 0 B out')
    expect(ttyStatusLine({ ...SESSION, status: 'closed', close_reason: 'idle', exit_code: 130 })).toBe('closed (idle, exit 130) · k8s · 100×30 · 0 B in · 0 B out')
  })
  it('the batcher gathers keystrokes for 20 ms and sends them in order, one request at a time', async () => {
    vi.useFakeTimers()
    try {
      const sent: string[] = []
      let inFlight = 0
      let most = 0
      const b = new InputBatcher(async (s) => { inFlight++; most = Math.max(most, inFlight); await Promise.resolve(); sent.push(s); inFlight-- }, 20, 4)
      b.push('l'); b.push('s')
      expect(sent).toEqual([])
      await vi.advanceTimersByTimeAsync(20)
      expect(sent).toEqual(['ls'])
      b.push('abcdefghij')
      await b.flush()
      expect(sent).toEqual(['ls', 'abcd', 'efgh', 'ij'])
      expect(most).toBe(1)
      b.push('x')
      b.dispose()
      await vi.advanceTimersByTimeAsync(50)
      expect(sent).toHaveLength(4)
    } finally {
      vi.useRealTimers()
    }
  })
})

const AGENT: WbAgent = {
  agent_id: 'builder', display_name: 'Builder', handle: '@builder', role: 'Builds specs', status: 'idle', owner: 'the owner', soul_md: '', rules: [],
  skills: [], tools: [], primary_model: null, fallback_model: null, rpm_limit: 30, daily_tokens_limit: 1000, daily_cost_usd_limit: null,
  max_delegation_depth: 1, box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false, version: 2, created_at: T, updated_at: T, connector_ids: [],
}

describe('the Box tab\'s terminal and watch view (spec 0058)', () => {
  it('off, the panel says how to turn them on; on, it does not, and the command bar stays', () => {
    const off = renderToStaticMarkup(createElement(AgentBoxWatch, { agent: AGENT, canWrite: true }))
    expect(off).toContain('Interactive terminal is off — set HUB_ENABLE_BOX_TTY=1 (and loop-engine&#x27;s LOOP_ENGINE_BOX_TTY) to enable it.')
    expect(off).toContain(WATCH_OFF_SENTENCE)
    expect(TTY_OFF_SENTENCE).toContain('HUB_ENABLE_BOX_TTY=1')
    const on = renderToStaticMarkup(createElement(AgentBoxWatch, { agent: AGENT, canWrite: true, ttyEnabled: true }))
    expect(on).not.toContain('Interactive terminal is off')
    expect(on).toContain('Launch Box')
    const viewer = renderToStaticMarkup(createElement(AgentBoxWatch, { agent: AGENT, canWrite: false, ttyEnabled: true }))
    expect(viewer).not.toContain('Interactive terminal')
  })
  it('the terminal and watch panel render on the server without loading xterm.js, labelled for assistive technology', () => {
    const term = renderToStaticMarkup(createElement(BoxTerminal, { boxId: BOX_ID }))
    expect(term).toContain('aria-label="Interactive box terminal"')
    expect(term).toContain('Loading terminal')
    expect(term).toContain('Close session')
    const watch = renderToStaticMarkup(createElement(BoxWatchPanel, { boxId: BOX_ID }))
    expect(watch).toContain('aria-label="Box watch view (read-only)"')
    expect(watchText({ box_id: BOX_ID, enabled: true, status: 'ready', bind: '127.0.0.1', port: 7681, detail: '', snapshot_b64: 'G1szMm0kIGxzG1swbQ==' })).toBe('$ ls')
    expect(watchText(null)).toBeNull()
  })
  it('xterm.js is only ever loaded by a dynamic import, in the browser', () => {
    for (const f of ['src/components/BoxTerminal.tsx', 'src/components/BoxWatchPanel.tsx', 'src/components/AgentBoxWatch.tsx', 'src/lib/boxes.ts', 'src/lib/box-tty.ts']) {
      const src = readFileSync(f, 'utf8')
      expect(src, f).not.toMatch(/from ['"]@xterm\/(xterm|addon-fit)['"]/)
    }
    expect(readFileSync('src/components/BoxTerminal.tsx', 'utf8')).toMatch(/await import\('@xterm\/xterm'\)|import\('@xterm\/xterm'\)/)
  })
})
