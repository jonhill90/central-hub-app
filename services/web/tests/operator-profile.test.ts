import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DELETE, GET, POST } from '@/app/api/v1/profile/rules/route'
import { OperatorProfileView, Verdict } from '@/components/OperatorProfilePanel'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { HARNESS_EXPORTS, exportCommand, type OperatorProfile } from '@/lib/operator-profile'

// SPEC-0128: /api/v1/profile/rules against a loopback stand-in for loop-engine, and what /profile draws from it.
const SITE = 'https://hub.example.com'
const PATH = '/api/v1/profile/rules'
const TOKEN = 'loop-engine-test-token-0123456789'
const ID = 'a'.repeat(32)
const dir = mkdtempSync(path.join(tmpdir(), 'hub-operator-profile-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'secret'), 'oidc-test-secret')
const KEY = deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: 'oidc-test-secret' }, 'session')
const session = (group: string) => seal({ sub: 'u1', name: 'Person', username: 'person', groups: [group], exp: Math.floor(Date.now() / 1000) + 600 }, KEY)
const ADMIN = session('lab-admins')

const PROFILE: OperatorProfile = {
  slice: '# Operator profile\n', bytes: 19, limit: 2048, omitted: [],
  priorities: [1, 2, 3, 4, 5].map((slot) => ({ slot, id: slot === 1 ? ID : null, directive: slot === 1 ? 'First goal' : null })),
  hard: [{ id: 'b'.repeat(32), directive: 'No promises', priority: 0, gate: 'no_promises', injected: true }],
  soft: [{ id: 'c'.repeat(32), directive: 'Be brief', priority: 0 }],
  gates: [{ id: 'no_promises', label: 'No promises', directive: 'x' }, { id: 'max_table_rows', label: '5-row tables', directive: 'y' }],
}

type Seen = { method?: string; url?: string; auth?: string; actor?: string | string[]; body: unknown }
let seen: Seen[] = []
let reply: { status: number; body: unknown }
let server: Server
beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c)).on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, actor: req.headers['x-central-hub-actor'], body: raw ? JSON.parse(raw) : null })
      res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body))
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
})
afterAll(() => { server.closeAllConnections(); server.close() })

const saved = { ...process.env }
beforeEach(() => {
  seen = []
  reply = { status: 200, body: PROFILE }
  Object.assign(process.env, {
    HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'secret'), HUB_PUBLIC_URLS: SITE,
    LOOP_ENGINE_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, LOOP_ENGINE_API_TOKEN_FILE: path.join(dir, 'token'),
  })
})
afterEach(() => { process.env = { ...saved } })

const HANDLERS = { GET, POST, DELETE }
function ask(method: keyof typeof HANDLERS, opts: { body?: unknown; query?: string; cookie?: string | null; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', 'content-type': 'application/json', ...opts.headers }
  const cookie = opts.cookie === undefined ? ADMIN : opts.cookie
  if (cookie) headers.cookie = `hub_session=${cookie}`
  return HANDLERS[method](new Request(SITE + PATH + (opts.query ?? ''), { method, headers, ...(method === 'POST' ? { body: JSON.stringify(opts.body ?? { action: 'test', reply: 'x' }) } : {}) }))
}

describe('/api/v1/profile/rules', () => {
  it('refuses every method cross-origin, signed out or without an admin group, and calls nothing', async () => {
    const cases: [Parameters<typeof ask>[1], number, string][] = [
      [{ headers: { origin: 'https://evil.example' } }, 403, 'forbidden_cross_origin'],
      [{ headers: { 'sec-fetch-site': 'cross-site' } }, 403, 'forbidden_cross_origin'],
      [{ headers: { 'x-central-hub-action': '0' } }, 403, 'forbidden_cross_origin'],
      [{ cookie: null }, 401, 'sign_in_required'],
      [{ cookie: 'junk' }, 401, 'sign_in_required'],
      [{ cookie: session('lab-viewers') }, 403, 'forbidden_admin_required'],
    ]
    for (const [opts, status, reason] of cases) {
      for (const method of ['GET', 'POST', 'DELETE'] as const) {
        const res = await ask(method, { query: method === 'DELETE' ? `?id=${ID}` : '', ...opts })
        expect([res.status, (await res.json()).reason], `${method} ${JSON.stringify(opts)}`).toEqual([status, reason])
      }
    }
    delete process.env.LOOP_ENGINE_API_URL
    expect((await ask('GET')).status).toBe(503)
    expect(seen).toEqual([])
  })

  it('reads, saves, supersedes, tests and deactivates as the signed-in person', async () => {
    const res = await ask('GET')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ ok: true, status: 200, result: PROFILE, actor: 'web:person' })
    const save = { action: 'save', directive: 'Be brief', gate: 'preference', priority: 0 }
    await ask('POST', { body: save })
    await ask('POST', { body: { ...save, id: ID } })
    await ask('POST', { body: { action: 'test', reply: 'All live.' } })
    await ask('DELETE', { query: `?id=${ID}` })
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['GET', '/workbench/operator-rules?view=profile', null],
      ['POST', '/workbench/operator-rules', save],
      ['POST', '/workbench/operator-rules', { ...save, id: ID }],
      ['POST', '/workbench/operator-rules', { action: 'test', reply: 'All live.' }],
      ['POST', '/workbench/operator-rules', { action: 'deactivate', id: ID }],
    ])
    for (const s of seen) expect([s.auth, s.actor]).toEqual([`Bearer ${TOKEN}`, 'web:person'])
  })

  it('forwards only save and test, with known fields and no key', async () => {
    const save = { action: 'save', directive: 'x', gate: 'preference' }
    for (const body of [{ action: 'supersede', id: ID, supersedes_id: ID }, { ...save, actor: 'web:other' }, { ...save, regex_check: '.*' },
      { ...save, id: '../x' }, { ...save, directive: ' ' }, { ...save, directive: 'use ghp_' + 'a'.repeat(36) }, { action: 'test', reply: 'x', id: ID }, []]) {
      expect((await ask('POST', { body })).status, JSON.stringify(body)).toBe(400)
    }
    for (const query of ['', '?id=x', '?id=../../runs']) expect((await ask('DELETE', { query })).status).toBe(400)
    expect(seen).toEqual([])
  })

  it('passes on loop-engine\'s 2 KiB refusal in its own words', async () => {
    reply = { status: 409, body: { error: 'the slice would pass 2048 bytes; shorten or remove a rule first' } }
    const res = await ask('POST', { body: { action: 'save', directive: 'x', gate: 'preference' } })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('2048 bytes')
  })
})

describe('the /profile panel', () => {
  const render = (profile = PROFILE) => renderToStaticMarkup(createElement(OperatorProfileView, {
    profile, actor: 'web:person', busy: false, error: null, save: async () => true, remove: async () => true,
  }))

  it('shows the locked order, both rule groups and the exact byte count', () => {
    const html = render()
    expect(html).toContain('<b>19</b> / 2048 bytes')
    expect(html).toContain('aria-label="Replace priority 1"')
    expect(html.match(/aria-label="Set priority \d"/g)).toHaveLength(4)
    expect(html).not.toContain('aria-label="Deactivate: First goal"')
    for (const text of ['No promises', 'Be brief']) expect(html).toContain(`aria-label="Deactivate: ${text}"`)
    expect(html).toContain('aria-label="Turn on: 5-row tables"')
    expect(html).not.toContain('aria-label="Turn on: No promises"')
    expect(render({ ...PROFILE, omitted: ['c'.repeat(32)] })).toContain('Not in the slice: no room')
  })

  it('offers all four harnesses, with no address, token or home folder', () => {
    const html = render()
    for (const h of HARNESS_EXPORTS) expect(html).toContain(`>${h.label}</button>`)
    expect(HARNESS_EXPORTS.map((h) => h.id)).toEqual(['antigravity', 'codex', 'claude-code', 'hermes'])
    expect(html).not.toContain('~/')
    expect(exportCommand(HARNESS_EXPORTS[1], 'web:person')).toBe('loop-engine export-profile --api-url "$ENGINE_URL" --token-file "$ENGINE_TOKEN_FILE" --actor web:person --harness codex')
  })

  it('never shows an unchecked reply as a pass, and escapes the match', () => {
    const verdict = (v: Parameters<typeof Verdict>[0]['v']) => renderToStaticMarkup(createElement(Verdict, { v }))
    expect(verdict({ verdict: 'UNCHECKED', checked: 0, unchecked: [ID], violations: [] })).toMatch(/Not checked.*1 custom rule was not run/)
    expect(verdict({ verdict: 'PASS', checked: 1, unchecked: [], violations: [] })).toContain('1 active gate.')
    const rejected = verdict({ verdict: 'REJECT', checked: 1, unchecked: [], violations: [{ id: ID, gate: 'x', directive: 'Rule', match: '<img>' }] })
    expect(rejected).toContain('Rejected')
    expect(rejected).toContain('<mark>&lt;img&gt;</mark>')
  })
})
