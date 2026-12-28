import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { POST as storeRoute } from '@/app/api/v1/workbench/secrets/route'
import { GET as statusRoute } from '@/app/api/v1/workbench/secrets/status/route'
import { DELETE as deleteRoute } from '@/app/api/v1/workbench/secrets/[namespace]/[slug]/route'
import { GET as ontologyRoute } from '@/app/api/v1/workbench/ontology/route'
import { checkSecretValue, checkSecretWrite, hintFor, loadVault, maskedHint, statusOut, storedInVault, storedOut, type VaultView } from '@/lib/secret-vault'
import { checkConnector, checkKeyHint, checkProvider, checkSecretRef, connectorOut, isWorkbenchPath, providerOut } from '@/lib/workbench-control'
import { BUNDLED_ONTOLOGY, projectionOut, type Ontology } from '@/lib/ontology'
import type { WbConnector, WorkbenchView } from '@/lib/workbench-catalog'
import { ConnectClient, withRef } from '@/components/ConnectClient'
import { ConnectorDrawer, ConnectorsTab } from '@/components/ConnectCapabilities'
import { OntologyPanel } from '@/components/FactsKnowledge'

// Spec 0045: the write-only secret vault and the ontology's PostgreSQL projection. /api/v1/workbench/secrets* against a
// loopback mock of `loop-engine serve`; the vault references in the provider and connector rules; /connect's key field,
// saved pill and Advanced disclosure; /facts' projection badge.
const SECRET = 'oidc-vault-test-secret'
const TOKEN = 'loop-engine-vault-token-0123456789'
const SITE = 'https://hub.example.com'
// An obviously fake value: long enough to get a hint, and never a real provider's shape.
const VALUE = 'test-only-not-a-real-key-Q7x9'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const dir = mkdtempSync(path.join(tmpdir(), 'hub-vault-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', username: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
const T = '2026-12-06T09:00:00.000000+00:00'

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
const answer = async (r: Response) => ({ status: r.status, cache: r.headers.get('cache-control'), text: await r.text() })
const store = (body: unknown, cookie: string | null = ADMIN, headers: Record<string, string | null> = {}) => storeRoute(req('POST', '/api/v1/workbench/secrets', body, cookie, headers))
const del = (namespace: string, slug: string, cookie: string | null = ADMIN, headers: Record<string, string | null> = {}) =>
  deleteRoute(req('DELETE', `/api/v1/workbench/secrets/${namespace}/${slug}`, undefined, cookie, headers), { params: Promise.resolve({ namespace, slug }) })
const status = (cookie: string | null = ADMIN, url = '/api/v1/workbench/secrets/status') => statusRoute(req('GET', url, undefined, cookie))
const GOOD = { namespace: 'providers', slug: 'anthropic', value: VALUE }
const detailOf = (f: () => unknown): string => { try { f() } catch (e) { return (e as { detail?: string }).detail ?? String(e) } return '' }

describe('/api/v1/workbench/secrets* (spec 0045)', () => {
  it('is off with no call while loop control is off, never cached, and lies under the workbench path the sign-in proxy lets through', async () => {
    setEnv(false)
    for (const r of [await store(GOOD), await del('providers', 'anthropic'), await status()]) {
      const a = await answer(r)
      expect(a.status).toBe(503)
      expect(a.cache).toBe('no-store')
      expect(JSON.parse(a.text).reason).toBe('loop_control_not_configured')
      expect(a.text).not.toContain(VALUE)
    }
    expect(seen).toEqual([])
    expect(isWorkbenchPath('/api/v1/workbench/secrets/status')).toBe(true)
  })
  it('needs a session (401) of an admin (403), even to read the status, and a change from this site (403 without the action header or with a foreign Origin)', async () => {
    expect((await answer(await store(GOOD, null))).status).toBe(401)
    expect((await answer(await status(null))).status).toBe(401)
    for (const r of [await store(GOOD, VIEWER), await del('providers', 'anthropic', VIEWER), await status(VIEWER)]) {
      const a = await answer(r)
      expect(a.status).toBe(403)
      expect(JSON.parse(a.text).reason).toBe('forbidden_admin_required')
      expect(a.cache).toBe('no-store')
    }
    const foreign: Record<string, string | null>[] = [{ 'x-central-hub-action': null }, { origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }, { origin: 'null' }]
    for (const headers of foreign) {
      for (const r of [await store(GOOD, ADMIN, headers), await del('providers', 'anthropic', ADMIN, headers)]) {
        const a = await answer(r)
        expect(a.status, JSON.stringify(headers)).toBe(403)
        expect(JSON.parse(a.text).reason).toBe('forbidden_cross_origin')
        expect(a.text).not.toContain(VALUE)
      }
    }
    expect(seen).toEqual([])
  })
  it('refuses a bad namespace, slug, size, control character or extra field with 400, naming the field and never the value, with no call', async () => {
    const bads: unknown[] = [
      { ...GOOD, namespace: 'agents' }, { ...GOOD, slug: 'Anthropic' }, { ...GOOD, slug: '../x' }, { ...GOOD, slug: '' }, { ...GOOD, value: '' }, { ...GOOD, value: '   ' },
      { ...GOOD, value: 'x'.repeat(8193) }, { ...GOOD, value: 'é'.repeat(4097) }, { ...GOOD, value: `${VALUE}\n` }, { ...GOOD, value: `${VALUE}\u0000` }, { ...GOOD, value: `a\tb${VALUE}` },
      { ...GOOD, value: 42 }, { ...GOOD, extra: VALUE }, { namespace: 'providers', slug: 'anthropic' },
    ]
    for (const b of bads) {
      const a = await answer(await store(b))
      expect(a.status, JSON.stringify(b).slice(0, 60)).toBe(400)
      expect(a.cache).toBe('no-store')
      expect(a.text).not.toContain(VALUE)
      expect(JSON.parse(a.text).reason).toBe('bad_request')
    }
    expect((await answer(await store('not json'))).status).toBe(400)
    expect((await answer(await store(GOOD, ADMIN, { 'content-type': 'text/plain' }))).status).toBe(400)
    for (const [ns, slug] of [['agents', 'a'], ['providers', 'Bad'], ['providers', '..']]) expect((await answer(await del(ns, slug))).status).toBe(400)
    expect((await answer(await status(ADMIN, '/api/v1/workbench/secrets/status?all=1'))).status).toBe(400)
    expect(seen).toEqual([])
    // Exactly at the limits is fine.
    expect(checkSecretValue('x'.repeat(8192))).toHaveLength(8192)
    expect(detailOf(() => checkSecretWrite({ ...GOOD, value: `${VALUE}\r` }))).not.toContain(VALUE)
  })
  it('passes a good write on once, as the person, and answers only the reference, stored true and the last 4 characters', async () => {
    reply = (s) => (s.url === '/workbench/secrets' ? { status: 201, body: { secret_ref: 'vault:providers/anthropic', stored: true, hint: 'Q7x9' } } : { status: 200, body: {} })
    const a = await answer(await store(GOOD))
    expect(a.status).toBe(201)
    expect(a.cache).toBe('no-store')
    expect(JSON.parse(a.text)).toEqual({ ok: true, status: 201, result: { secret_ref: 'vault:providers/anthropic', stored: true, hint: 'Q7x9' } })
    expect(a.text).not.toContain(VALUE)
    expect(seen).toEqual([{ method: 'POST', url: '/workbench/secrets', auth: `Bearer ${TOKEN}`, actor: 'web:person', body: GOOD }])
  })
  it('trims a pasted key of spaces and tabs at both ends before it is checked, sent and hinted, as loop-engine does', async () => {
    reply = (s) => (s.url === '/workbench/secrets' ? { status: 201, body: { secret_ref: 'vault:providers/anthropic', stored: true, hint: 'abcd' } } : { status: 200, body: {} })
    const a = await answer(await store({ ...GOOD, value: '  sk-test-1234567890abcd  ' }))
    expect(a.status).toBe(201)
    expect(JSON.parse(a.text)).toEqual({ ok: true, status: 201, result: { secret_ref: 'vault:providers/anthropic', stored: true, hint: 'abcd' } })
    expect(seen.map((s) => (s.body as { value: string }).value)).toEqual(['sk-test-1234567890abcd'])
    expect(checkSecretValue('\t ' + VALUE + ' \t')).toBe(VALUE)
    expect(checkSecretValue(' ' + 'x'.repeat(8192) + ' ')).toHaveLength(8192)
    expect(detailOf(() => checkSecretValue(' \t '))).toBe('value is a non-empty string')
  })
  it('never passes on an answer that holds more of the key, another reference, or loop-engine\'s own words', async () => {
    for (const body of [
      { secret_ref: 'vault:providers/anthropic', stored: true, hint: VALUE }, // the whole value
      { secret_ref: 'vault:providers/anthropic', stored: true, hint: 'x7x9' }, // not its last 4
      { secret_ref: 'vault:providers/openai', stored: true, hint: 'Q7x9' },
      { secret_ref: 'vault:providers/anthropic', stored: false, hint: null },
    ]) {
      reply = () => ({ status: 201, body })
      const a = await answer(await store(GOOD))
      expect(a.status).toBe(502)
      expect(JSON.parse(a.text).reason).toBe('loop_api_bad_response')
      expect(a.text).not.toContain(VALUE)
    }
    // A value echoed in loop-engine's refusal never reaches the caller: the app's fixed sentence does.
    reply = () => ({ status: 400, body: { error: `bad value ${VALUE}` } })
    let a = await answer(await store(GOOD))
    expect(a.status).toBe(400)
    expect(a.text).not.toContain(VALUE)
    reply = () => ({ status: 503, body: { error: `vault down, value ${VALUE}` } })
    a = await answer(await store(GOOD))
    expect(a.status).toBe(503)
    expect(JSON.parse(a.text)).toMatchObject({ reason: 'loop_api_unavailable', error: 'the secret vault is off or unavailable in loop-engine' })
    expect(a.text).not.toContain(VALUE)
    // A short value gets no hint at all.
    reply = () => ({ status: 201, body: { secret_ref: 'vault:connectors/grafana', stored: true, hint: null } })
    a = await answer(await store({ namespace: 'connectors', slug: 'grafana', value: 'short-test' }))
    expect(JSON.parse(a.text).result.hint).toBeNull()
  })
  it('deletes once and reads the status, kept to the contract\'s fields', async () => {
    reply = (s) => s.method === 'DELETE'
      ? { status: 200, body: { secret_ref: 'vault:connectors/grafana', deleted: true, path: 'kept-nowhere' } }
      : { status: 200, body: { backend: 'file', writable: true, refs: ['vault:providers/anthropic', 'vault:connectors/grafana', 'vault:providers/anthropic'], dir: 'kept-nowhere' } }
    const d = await answer(await del('connectors', 'grafana'))
    expect(JSON.parse(d.text)).toEqual({ ok: true, status: 200, result: { secret_ref: 'vault:connectors/grafana', deleted: true } })
    const s = await answer(await status())
    expect(JSON.parse(s.text)).toEqual({ ok: true, status: 200, result: { backend: 'file', writable: true, refs: ['vault:connectors/grafana', 'vault:providers/anthropic'] } })
    expect(seen.map((x) => [x.method, x.url])).toEqual([['DELETE', '/workbench/secrets/connectors/grafana'], ['GET', '/workbench/secrets/status']])
    expect(statusOut({ backend: 'disabled', writable: true, refs: [] })).toEqual({ backend: 'disabled', writable: false, refs: [] })
    expect(statusOut({ backend: 'file', writable: true, refs: ['openbao:c1/x'] })).toBeNull()
    reply = () => ({ status: 200, body: { secret_ref: 'vault:connectors/other', deleted: true } })
    expect((await answer(await del('connectors', 'grafana'))).status).toBe(502)
  })
  it('loads the status on /connect for an admin only, and no cookie or call while off', async () => {
    reply = () => ({ status: 200, body: { backend: 'k8s-secret', writable: true, refs: [] } })
    expect(await loadVault(() => ADMIN)).toEqual({ state: 'on', status: { backend: 'k8s-secret', writable: true, refs: [] }, note: null })
    expect(await loadVault(() => VIEWER)).toEqual({ state: 'viewer', status: null, note: null })
    expect(await loadVault(() => undefined)).toEqual({ state: 'signed_out', status: null, note: null })
    expect(seen).toHaveLength(1)
    setEnv(false)
    let read = false
    expect(await loadVault(() => { read = true; return ADMIN })).toEqual({ state: 'off', status: null, note: null })
    expect(read).toBe(false)
  })
})

describe('vault references in the provider and connector rules (spec 0045)', () => {
  it('accepts vault:providers/<slug> and vault:connectors/<slug>, each for its own kind, and still refuses a raw key', () => {
    expect(checkSecretRef('vault:providers/anthropic')).toBe('vault:providers/anthropic')
    expect(checkSecretRef('vault:connectors/azure-tofu')).toBe('vault:connectors/azure-tofu')
    for (const bad of ['vault:agents/x', 'vault:providers/Bad', 'vault:providers/', 'vault:providers/a/b', 'vault:providers/sk-abcdef', `vault:${RAW_KEY}`, RAW_KEY, 'vault:providers/' + 'a'.repeat(64)]) {
      expect(() => checkSecretRef(bad), bad).toThrow()
      expect(detailOf(() => checkSecretRef(bad))).not.toContain(RAW_KEY)
    }
    const p = { provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: 'vault:providers/anthropic', key_hint: maskedHint('Q7x9') }
    expect(checkProvider(p, null)).toMatchObject({ secret_ref: 'vault:providers/anthropic', key_hint: '••••Q7x9' })
    expect(() => checkProvider({ ...p, secret_ref: 'vault:connectors/anthropic' }, null)).toThrow()
    const c = { id: 'grafana', name: 'Grafana', kind: 'grafana', endpoint_url: 'https://grafana.example.com', secret_ref: 'vault:connectors/grafana', key_hint: null }
    expect(checkConnector(c, null)).toMatchObject({ secret_ref: 'vault:connectors/grafana' })
    expect(() => checkConnector({ ...c, secret_ref: 'vault:providers/grafana' }, null)).toThrow()
    // A connector on plain http to loopback still may not carry a reference.
    expect(() => checkConnector({ ...c, endpoint_url: 'http://localhost:3000' }, null)).toThrow()
    // What a provider or connector answer carries back is checked with the same rules.
    const at = T
    expect(providerOut({ ...p, enabled: true, status: 'connected', latency_ms: 1, last_checked_at: at, has_secret_ref: true, created_at: at, updated_at: at, secret_status: 'ready' })).not.toBeNull()
    const conn: WbConnector = { ...c, access_mode: 'read_only', key_hint: null, enabled: true, notes: '', status: 'not_tested', last_latency_ms: null, last_checked_at: null, has_secret_ref: true, version: 1, updated_at: at, secret_status: 'ready' } as WbConnector
    expect(connectorOut(conn)).not.toBeNull()
  })
  it('a hint is the last 4 characters of a value of 12 or more, always a valid masked key_hint', () => {
    expect(hintFor(VALUE)).toBe('Q7x9')
    expect(hintFor('elevenchars')).toBeNull()
    expect(hintFor('twelve-chars')).toBe('hars')
    expect(checkKeyHint(maskedHint('Q7x9'))).toBe('••••Q7x9')
    expect(maskedHint(null)).toBeNull()
    expect(storedOut({ secret_ref: 'vault:providers/x', stored: true, hint: 'Q7x9' }, 'vault:providers/x', VALUE)).not.toBeNull()
    expect(storedOut({ secret_ref: 'vault:providers/x', stored: true, hint: null }, 'vault:providers/x', VALUE)).toBeNull()
  })
})

// --- /connect --------------------------------------------------------------------------------------------------------------

const PROVIDER = { provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic' as const, base_url: 'https://api.anthropic.com', secret_ref: 'vault:providers/anthropic', key_hint: '••••Q7x9', enabled: true, status: 'connected' as const, latency_ms: 210, last_checked_at: T, has_secret_ref: true, created_at: T, updated_at: T, secret_status: 'ready' as const }
const VIEW: WorkbenchView = { state: 'on', canWrite: true, agents: [], providers: [PROVIDER], models: [], usage: null, connectors: [], marketplace: null, notes: {} }
const ON: VaultView = { state: 'on', status: { backend: 'k8s-secret', writable: true, refs: ['vault:providers/anthropic'] }, note: null }
const DISABLED: VaultView = { state: 'on', status: { backend: 'disabled', writable: false, refs: [] }, note: null }
const page = (vault: VaultView, initialModal = true) => renderToStaticMarkup(createElement(ConnectClient, { view: VIEW, vault, initialTab: 'models', initialModal }))

describe('/connect\'s key field (spec 0045)', () => {
  it('with the vault writable, a new provider gets a password field with a show toggle, Save & Test, and the reference under a shut Advanced disclosure', () => {
    const html = page(ON)
    expect(html).toContain('<span>API Key / Token</span>')
    expect(html).toMatch(/<input type="password" autoComplete="new-password"[^>]*value=""/)
    expect(html).toContain('aria-label="Show the key"')
    expect(html).toContain('>Save &amp; Test</button>')
    expect(html).toMatch(/<details class="vault-adv"><summary>Advanced: custom openbao: or env: reference<\/summary>/)
    expect(html).not.toMatch(/<details class="vault-adv" open/)
    expect(html).toContain('<span>Secret Ref</span>')
    expect(html).not.toContain('Key saved in vault') // a new provider has none yet
    // The saved provider's card says its key is in the vault.
    expect(html).toContain('<span class="vault-pill">In vault</span><code>vault:providers/anthropic</code>')
  })
  it('with the vault off, an honest note and the reference inputs, and no password field', () => {
    const html = page(DISABLED)
    expect(html).toContain('The secret vault is off on this server (backend: disabled); name where the key is kept instead.')
    expect(html).not.toContain('type="password"')
    expect(html).not.toContain('Save &amp; Test')
    expect(html).toContain('<span>Secret Ref</span>')
    expect(page({ state: 'on', status: null, note: 'loop-engine could not be reached' })).toContain('The secret vault cannot be read (loop-engine could not be reached)')
  })
  it('a connector form takes a key the same way, and every quick-connect template opens it', () => {
    const conn = (vault: VaultView) => renderToStaticMarkup(createElement(ConnectorsTab, { view: { ...VIEW, connectors: [] }, vault }))
    const html = conn(ON)
    for (const name of ['Proxmox VE', 'Grafana', 'OPNsense', 'Keycloak', 'Obsidian', 'Azure OpenTofu']) expect(html).toContain(`<b>${name}</b>`)
    const drawer = (vault: VaultView, secret_ref = '') => renderToStaticMarkup(createElement(ConnectorDrawer, {
      form: { mode: secret_ref ? 'edit' : 'create', version: 1, id: 'grafana', name: 'Grafana', kind: 'grafana', endpoint_url: 'https://grafana.example.com', access_mode: 'read_only', secret_ref, key_hint: secret_ref ? '••••Q7x9' : '', notes: '' },
      taken: [], vault, onVault: () => undefined, onClose: () => undefined, onSaved: () => undefined, onChanged: () => undefined,
    }))
    const fresh = drawer(ON)
    expect(fresh).toContain('<span>API Key / Token</span>')
    expect(fresh).toMatch(/<input type="password" autoComplete="new-password"/)
    expect(fresh).toContain('>Save &amp; Test</button>')
    expect(fresh).toContain('<summary>Advanced: custom openbao: or env: reference</summary>')
    const saved = drawer({ ...ON, status: { ...ON.status!, refs: ['vault:connectors/grafana'] } }, 'vault:connectors/grafana')
    expect(saved).toContain('<span class="vault-pill">')
    expect(saved).toContain('Key saved in vault</span>')
    expect(saved).toContain('>Replace key</button>')
    expect(saved).toContain('>Remove key</button>')
    expect(saved).not.toContain('type="password"')
    expect(drawer(DISABLED)).toContain('The secret vault is off on this server (backend: disabled)')
    expect(drawer(DISABLED)).not.toContain('type="password"')
  })
  it('the key leaves the page\'s state as Save & Test starts, before any request, in both forms', () => {
    for (const f of ['src/components/ConnectClient.tsx', 'src/components/ConnectCapabilities.tsx']) {
      const src = readFileSync(f, 'utf8')
      const save = src.slice(src.indexOf('async function save(andTest: boolean)'))
      const cleared = save.indexOf("setKey('')")
      expect(cleared, f).toBeGreaterThan(0)
      expect(cleared, f).toBeLessThan(save.indexOf('await send'))
      expect(src).not.toMatch(/console\.(log|info|debug)/)
    }
  })
  it('the vault references the page knows change as a key is stored or removed', () => {
    expect(withRef(ON, 'vault:connectors/grafana', true).status?.refs).toEqual(['vault:connectors/grafana', 'vault:providers/anthropic'])
    expect(withRef(ON, 'vault:providers/anthropic', false).status?.refs).toEqual([])
    expect(storedInVault('vault:providers/anthropic', ON.status)).toBe(true)
    expect(storedInVault('vault:providers/openai', ON.status)).toBe(false)
    expect(storedInVault('openbao:c1/providers/anthropic', ON.status)).toBe(false)
    expect(storedInVault('vault:providers/openai', null)).toBe(true)
  })
})

// --- /facts' projection badge ---------------------------------------------------------------------------------------------

const PROJECTION = { db_projected: true, db_sha256: 'ab12cd34ef56'.padEnd(64, '0'), synced_at: T, source_sha256: 'ab12cd34ef56'.padEnd(64, '0'), version: '2.0', kind_count: 14, predicate_count: 18, in_sync: true }

describe('the ontology\'s projection to facts-db (spec 0045)', () => {
  it('passes a checked projection on with GET /api/v1/workbench/ontology, and drops a malformed one', async () => {
    reply = () => ({ status: 200, body: { ...BUNDLED_ONTOLOGY, projection: PROJECTION, db_projected: true, db_sha256: PROJECTION.db_sha256, synced_at: T, extra: 'dropped' } })
    const a = JSON.parse((await answer(await ontologyRoute(req('GET', '/api/v1/workbench/ontology')))).text)
    expect(a.result.projection).toEqual(PROJECTION)
    expect(a.result).toMatchObject({ db_projected: true, db_sha256: PROJECTION.db_sha256, synced_at: T })
    expect(a.result.extra).toBeUndefined()
    reply = () => ({ status: 200, body: { ...BUNDLED_ONTOLOGY, projection: { ...PROJECTION, db_sha256: 'not-a-sha' } } })
    const b = JSON.parse((await answer(await ontologyRoute(req('GET', '/api/v1/workbench/ontology')))).text)
    expect(b.ok).toBe(true)
    expect(b.result.projection).toBeUndefined()
    expect(projectionOut({ ...PROJECTION, kind_count: -1 })).toBeNull()
    expect(projectionOut(undefined)).toBeNull()
  })
  it('shows Projected to facts-db with a short sha256 when it is, and says so when it is not', () => {
    const o: Ontology = { ...BUNDLED_ONTOLOGY, projection: PROJECTION }
    const html = renderToStaticMarkup(createElement(OntologyPanel, { o, source: 'live' }))
    expect(html).toContain('>Projected to facts-db</span>')
    expect(html).toContain('sha256 ab12cd34ef56</code>')
    expect(html).toContain('14 kinds, 18 predicates · synced 2026-12-06 09:00 UTC')
    expect(renderToStaticMarkup(createElement(OntologyPanel, { o: { ...o, projection: { ...PROJECTION, in_sync: false } }, source: 'live' }))).toContain('>Projection out of date</span>')
    expect(renderToStaticMarkup(createElement(OntologyPanel, { o: { ...o, projection: { ...PROJECTION, db_projected: false, db_sha256: null, synced_at: null } }, source: 'live' }))).toContain('>Not projected to facts-db</span>')
    expect(renderToStaticMarkup(createElement(OntologyPanel, { o: BUNDLED_ONTOLOGY, source: 'bundled' }))).toContain('>Not projected to facts-db</span>')
  })
})
