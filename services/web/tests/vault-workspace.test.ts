import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { POST as revealRoute } from '@/app/api/v1/workbench/secrets/[namespace]/[slug]/reveal/route'
import { POST as storeRoute } from '@/app/api/v1/workbench/secrets/route'
import { checkNamespace, checkSecretWrite, revealedOut, statusOut } from '@/lib/secret-vault'
import {
  PASSWORD_ALPHABET, PASSWORD_LENGTH, VAULT_NAMESPACES, VAULT_REF, externalUiUrl, filterVaultRows, generatePassword, revealPath, sopsTemplate, vaultLinksFrom, vaultRows,
  type VaultView,
} from '@/lib/vault'
import { REVEAL_SECONDS, VaultWorkspace } from '@/components/VaultWorkspace'

// Spec 0084: the vault's `credentials` namespace and its human-only reveal, POST
// /api/v1/workbench/secrets/<namespace>/<slug>/reveal, against a loopback mock of `loop-engine serve`; and
// /connect/guardrails?view=vault's VaultWorkspace. A reveal needs every gate (loop control on, a same-origin Origin,
// X-Central-Hub-Action: 1, X-Central-Hub-Reveal: human, a session, an admin group, a good namespace and slug) before any
// call; every answer is no-store; no refusal ever carries the value.
const SECRET = 'oidc-vault-workspace-test-secret'
const TOKEN = 'loop-engine-vault-ws-token-0123456789'
const SITE = 'https://hub.example.com'
const VALUE = 'test-only-console-pass-KKKKw9Zq'
const T = '2026-12-12T09:00:00Z'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-vault-ws-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', username: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])

type Seen = { method: string; url: string; auth: string | undefined; actor: string | undefined; reveal: string | undefined; body: string }
let seen: Seen[] = []
let reply: (s: Seen) => { status: number; body: unknown } = () => ({ status: 200, body: {} })
let server: Server
let BASE = ''
const readAll = (req: IncomingMessage) => new Promise<string>((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => ok(d)) })
beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await readAll(req)
    const s = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, actor: req.headers['x-central-hub-actor'] as string | undefined, reveal: req.headers['x-central-hub-reveal'] as string | undefined, body }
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
const GOOD = { secret_ref: 'vault:credentials/proxmox-root', found: true, value: VALUE, hint: 'w9Zq', revealed_at: T }
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: GOOD }); setEnv() })
afterEach(() => { for (const k of ENV_KEYS) delete process.env[k] })

const HUMAN = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', 'x-central-hub-reveal': 'human', host: 'hub.example.com' }
function revealReq(namespace: string, slug: string, cookie: string | null = ADMIN, headers: Record<string, string | null> = {}, query = '') {
  const h: Record<string, string> = { ...HUMAN }
  for (const [k, v] of Object.entries(headers)) { if (v === null) delete h[k]; else h[k] = v }
  if (cookie !== null) h.cookie = `hub_session=${cookie}`
  return revealRoute(new Request(`${SITE}/api/v1/workbench/secrets/${namespace}/${slug}/reveal${query}`, { method: 'POST', headers: h }), { params: Promise.resolve({ namespace, slug }) })
}
const answer = async (r: Response) => ({ status: r.status, cache: r.headers.get('cache-control'), text: await r.text() })
const json = (a: { text: string }) => JSON.parse(a.text) as Record<string, unknown>

describe('POST /api/v1/workbench/secrets/<namespace>/<slug>/reveal (spec 0084): human-only', () => {
  it('a signed-in admin from this site gets the value, no-store, after one call carrying X-Central-Hub-Reveal: human and the actor', async () => {
    const a = await answer(await revealReq('credentials', 'proxmox-root'))
    expect(a.status).toBe(200)
    expect(a.cache).toBe('no-store')
    expect(json(a)).toEqual({ ok: true, status: 200, result: { secret_ref: 'vault:credentials/proxmox-root', value: VALUE, hint: 'w9Zq', revealed_at: T } })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/workbench/secrets/credentials/proxmox-root/reveal', auth: `Bearer ${TOKEN}`, actor: 'web:person', reveal: 'human', body: '' })
  })

  it.each([
    ['no X-Central-Hub-Reveal', { 'x-central-hub-reveal': null }, 403, 'human_reveal_required'],
    ['X-Central-Hub-Reveal: agent', { 'x-central-hub-reveal': 'agent' }, 403, 'human_reveal_required'],
    ['X-Central-Hub-Reveal: 1', { 'x-central-hub-reveal': '1' }, 403, 'human_reveal_required'],
    ['no X-Central-Hub-Action', { 'x-central-hub-action': null }, 403, 'forbidden_cross_origin'],
    ['no Origin (allowed for a change, never for a reveal)', { origin: null }, 403, 'forbidden_cross_origin'],
    ['another site\'s Origin', { origin: 'https://evil.example.net' }, 403, 'forbidden_cross_origin'],
    ['Sec-Fetch-Site: cross-site', { 'sec-fetch-site': 'cross-site' }, 403, 'forbidden_cross_origin'],
  ])('%s is refused before any call', async (_name, headers, status, reason) => {
    const a = await answer(await revealReq('credentials', 'proxmox-root', ADMIN, headers))
    expect([a.status, json(a).reason, a.cache]).toEqual([status, reason, 'no-store'])
    expect(seen).toHaveLength(0)
    expect(a.text).not.toContain(VALUE)
  })

  it('signed out is 401, a viewer 403, loop control off 503, each before any call', async () => {
    const out = await answer(await revealReq('credentials', 'proxmox-root', null))
    expect([out.status, json(out).reason, out.cache]).toEqual([401, 'sign_in_required', 'no-store'])
    const viewer = await answer(await revealReq('credentials', 'proxmox-root', VIEWER))
    expect([viewer.status, json(viewer).reason, json(viewer).error]).toEqual([403, 'forbidden_admin_required', 'only an admin may reveal a secret'])
    setEnv(false)
    const off = await answer(await revealReq('credentials', 'proxmox-root'))
    expect([off.status, json(off).reason]).toEqual([503, 'loop_control_not_configured'])
    expect(seen).toHaveLength(0)
  })

  it('a bad namespace or slug, or a query, is 400 before any call', async () => {
    for (const [ns, slug, q] of [['secrets', 'a', ''], ['credentials', 'A', ''], ['credentials', '..', ''], ['credentials', 'a', '?x=1']]) {
      const a = await answer(await revealReq(ns, slug, ADMIN, {}, q))
      expect(a.status, `${ns}/${slug}${q}`).toBe(400)
    }
    expect(seen).toHaveLength(0)
  })

  it('loop-engine\'s refusals come back as fixed sentences: nothing stored 404, the vault off 503, a refused reveal 403', async () => {
    reply = () => ({ status: 404, body: { error: `nothing at ${VALUE}`, code: 'vault_not_found' } })
    const missing = await answer(await revealReq('credentials', 'missing'))
    expect([missing.status, json(missing).error, missing.cache]).toEqual([404, 'nothing is stored under that reference', 'no-store'])
    reply = () => ({ status: 503, body: { error: 'the secret vault is off', code: 'vault_disabled' } })
    const off = await answer(await revealReq('credentials', 'proxmox-root'))
    expect([off.status, json(off).reason, json(off).error]).toEqual([503, 'loop_api_unavailable', 'the secret vault is off or unavailable in loop-engine'])
    reply = () => ({ status: 403, body: { error: 'x', code: 'human_reveal_required' } })
    expect((await revealReq('credentials', 'proxmox-root')).status).toBe(403)
    for (const r of [missing, off]) expect(r.text).not.toContain(VALUE)
  })

  it('an answer outside the contract is 502 and never carries the value', async () => {
    for (const body of [
      { ...GOOD, secret_ref: 'vault:credentials/other' }, { ...GOOD, found: false }, { ...GOOD, hint: 'Zq' }, { ...GOOD, hint: VALUE },
      { ...GOOD, revealed_at: 'yesterday' }, { ...GOOD, value: `${VALUE}\n${VALUE}` }, { ...GOOD, value: 'x'.repeat(8193), hint: 'xxxx' },
      { ...GOOD, value: ` ${VALUE}` }, { ...GOOD, value: '' }, { ...GOOD, value: 42 },
    ]) {
      reply = () => ({ status: 200, body })
      const a = await answer(await revealReq('credentials', 'proxmox-root'))
      expect([a.status, json(a).reason, a.cache], JSON.stringify(body).slice(0, 80)).toEqual([502, 'loop_api_bad_response', 'no-store'])
      expect(a.text).not.toContain(VALUE)
    }
  })

  it('revealedOut keeps exactly the four fields', () => {
    expect(revealedOut({ ...GOOD, extra: 'drop me' }, 'vault:credentials/proxmox-root')).toEqual({ secret_ref: 'vault:credentials/proxmox-root', value: VALUE, hint: 'w9Zq', revealed_at: T })
    expect(revealedOut({ ...GOOD, value: 'short', hint: null }, 'vault:credentials/proxmox-root')?.hint).toBeNull()
    expect(revealedOut({ ...GOOD, revealed_at: '2026-12-12T09:00:00.123456+00:00' }, 'vault:credentials/proxmox-root')).not.toBeNull()
    expect(revealedOut(null, 'vault:credentials/proxmox-root')).toBeNull()
  })
})

describe('the credentials namespace (spec 0084)', () => {
  it('is a third namespace the routes, the reference rule and the status take', async () => {
    expect(VAULT_NAMESPACES).toEqual(['providers', 'connectors', 'credentials'])
    expect(checkNamespace('credentials')).toBe('credentials')
    expect(VAULT_REF.test('vault:credentials/proxmox-root')).toBe(true)
    expect(VAULT_REF.test('vault:credential/proxmox-root')).toBe(false)
    expect(checkSecretWrite({ namespace: 'credentials', slug: 'proxmox-root', value: VALUE })).toEqual({ namespace: 'credentials', slug: 'proxmox-root', value: VALUE })
    expect(statusOut({ backend: 'openbao', writable: true, refs: ['vault:credentials/b', 'vault:providers/a'] })?.refs).toEqual(['vault:credentials/b', 'vault:providers/a'])
    expect(revealPath('credentials', 'proxmox-root')).toBe('/api/v1/workbench/secrets/credentials/proxmox-root/reveal')
    reply = () => ({ status: 201, body: { secret_ref: 'vault:credentials/proxmox-root', stored: true, hint: 'w9Zq' } })
    const r = await storeRoute(new Request(`${SITE}/api/v1/workbench/secrets`, { method: 'POST', headers: { ...HUMAN, 'content-type': 'application/json', cookie: `hub_session=${ADMIN}` }, body: JSON.stringify({ namespace: 'credentials', slug: 'proxmox-root', value: VALUE }) }))
    const a = await answer(r)
    expect([a.status, a.cache]).toEqual([201, 'no-store'])
    expect(a.text).not.toContain(VALUE)
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/workbench/secrets', reveal: undefined })
  })
})

describe('the Vault workspace helpers (spec 0084)', () => {
  const refs = ['vault:providers/anthropic', 'vault:connectors/grafana', 'vault:credentials/proxmox-root', 'not-a-ref']
  it('lists the references as rows, filtered by namespace tab and search', () => {
    const rows = vaultRows(refs)
    expect(rows.map((r) => [r.namespace, r.slug])).toEqual([['providers', 'anthropic'], ['connectors', 'grafana'], ['credentials', 'proxmox-root']])
    expect(filterVaultRows(rows, 'credentials', '').map((r) => r.ref)).toEqual(['vault:credentials/proxmox-root'])
    expect(filterVaultRows(rows, 'all', 'GRAF').map((r) => r.ref)).toEqual(['vault:connectors/grafana'])
    expect(filterVaultRows(rows, 'providers', 'grafana')).toEqual([])
  })
  it('generates a 32-character password from crypto.getRandomValues, evenly over its alphabet', () => {
    const a = generatePassword()
    const b = generatePassword()
    expect(a).toHaveLength(PASSWORD_LENGTH)
    expect(PASSWORD_LENGTH).toBe(32)
    expect([...a].every((c) => PASSWORD_ALPHABET.includes(c))).toBe(true)
    expect(a).not.toBe(b)
    // Bytes at or over the largest multiple of the alphabet's size are dropped, never folded in.
    const limit = 256 - (256 % PASSWORD_ALPHABET.length)
    let calls = 0
    const fill = (buf: Uint8Array) => { calls++; buf.fill(calls === 1 ? limit : 1); return buf }
    expect(generatePassword(fill)).toBe(PASSWORD_ALPHABET[1].repeat(32))
    expect(calls).toBe(2)
  })
  it('the SOPS template holds key names, placeholders and the sops -e command, never a value', () => {
    const t = sopsTemplate(refs)
    expect(t).toContain('credentials:\n  proxmox-root: <fill-in-locally>')
    expect(t).toContain('providers:\n  anthropic: <fill-in-locally>')
    expect(t).toContain("sops -e --age \"$SOPS_AGE_RECIPIENT\" --encrypted-regex '^(providers|connectors|credentials)$' -i vault.sops.yml")
    expect(t).not.toContain('not-a-ref')
    expect(t).not.toContain(VALUE)
    expect(sopsTemplate([])).toContain('example-slug: <fill-in-locally>')
  })
  it('links an external UI only from an https setting, else "Not configured"', () => {
    expect(externalUiUrl('https://bao.example.com/ui/')).toBe('https://bao.example.com/ui/')
    for (const bad of [undefined, '', '  ', 'http://bao.example.com', 'javascript:alert(1)', 'https://user:pw@bao.example.com', 'not a url']) expect(externalUiUrl(bad), String(bad)).toBeNull()
    expect(vaultLinksFrom({})).toEqual({ openbao: null, vaultwarden: null })
    expect(vaultLinksFrom({ NEXT_PUBLIC_OPENBAO_URL: 'https://bao.example.com', NEXT_PUBLIC_VAULTWARDEN_URL: 'https://vw.example.com' })).toEqual({ openbao: 'https://bao.example.com/', vaultwarden: 'https://vw.example.com/' })
  })
})

describe('VaultWorkspace (spec 0084)', () => {
  const on: VaultView = { state: 'on', status: { backend: 'openbao', writable: true, refs: ['vault:connectors/grafana', 'vault:credentials/proxmox-root', 'vault:providers/anthropic'] }, note: null }
  const render = (vault: VaultView, links = { openbao: null, vaultwarden: null } as { openbao: string | null; vaultwarden: string | null }) =>
    renderToStaticMarkup(createElement(VaultWorkspace, { vault, links, onVault: () => undefined }))

  it('shows the live backend, the namespace tabs with counts, and each reference masked with Reveal, Copy, Rotate and Delete', () => {
    const html = render(on)
    expect(html).toMatch(/data-backend="openbao"><b>OpenBao KV v2<\/b><span class="wb-tag ok">in use · writable/)
    for (const [b, label] of [['k8s-secret', 'Kubernetes Secret'], ['file', 'Local File'], ['disabled', 'Disabled']]) expect(html).toMatch(new RegExp(`data-backend="${b}"><b>${label}</b><span class="wb-tag">not used`))
    for (const [n, label, count] of [['all', 'All', 3], ['credentials', 'Credentials', 1], ['providers', 'Providers', 1], ['connectors', 'Connectors', 1]]) {
      expect(html).toMatch(new RegExp(`data-ns="${n}"[^>]*>${label}<span class="vw-count">${count}</span>`))
    }
    for (const ref of on.status!.refs) {
      expect(html).toContain(`data-ref="${ref}"`)
      for (const action of ['Copy', 'Rotate', 'Delete']) expect(html).toContain(`aria-label="${action} ${ref}"`)
    }
    expect(html.match(/••••••••••••/g)).toHaveLength(3)
    expect(html.match(/>Reveal</g)).toHaveLength(3)
    expect(html).not.toContain('data-testid="vault-revealed-value"')
    expect(html).toContain('Generate 32-char password')
    expect(html).toContain('<option value="credentials" selected="">credentials</option>')
    expect(html).toContain('type="password"')
    expect(html).toContain('data-testid="vault-sops-copy"')
    expect(html).toContain('not read by this page')
    expect(REVEAL_SECONDS).toBe(15)
  })
  it('says "Not configured" for an unset external UI and links a configured one safely', () => {
    expect(render(on)).toContain('OpenBao UI: Not configured')
    expect(render(on)).toContain('Vaultwarden: Not configured')
    const linked = render(on, { openbao: 'https://bao.example.com/', vaultwarden: null })
    expect(linked).toContain('href="https://bao.example.com/" target="_blank" rel="noopener noreferrer"')
    expect(linked).toContain('Vaultwarden: Not configured')
  })
  it('is honest when the vault is off, disabled or a viewer\'s, with every action disabled', () => {
    const viewer = render({ state: 'viewer', status: null, note: null })
    expect(viewer).toContain('The vault&#x27;s status is shown to admins (lab-admins) only.')
    expect(viewer).not.toContain('class="wb-tag ok"')
    expect(render({ state: 'off', status: null, note: null })).toContain('Loop control is off')
    const disabled = render({ state: 'on', status: { backend: 'disabled', writable: false, refs: [] }, note: null })
    expect(disabled).toMatch(/data-backend="disabled"><b>Disabled<\/b><span class="wb-tag">in use · off/)
    expect(disabled).toContain('No secret is held yet.')
    expect(disabled).toMatch(/<button type="button" class="btn sm" disabled="" data-testid="vault-generate"/)
    const readOnly = render({ state: 'on', status: { backend: 'file', writable: false, refs: ['vault:credentials/a'] }, note: null })
    expect(readOnly).toMatch(/<button type="button" class="btn sm"[^>]*>.*?Reveal/)
    expect(readOnly).toMatch(/aria-label="Delete vault:credentials\/a"[^>]*disabled=""|disabled=""[^>]*aria-label="Delete vault:credentials\/a"/)
  })
})

describe('public-repository hygiene (spec 0084)', () => {
  // The owner's domain, spelled in parts so this file never holds it.
  const OWNER_DOMAIN = new RegExp(['hill' + '90', '\\.ts\\.net', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.'].join('|'), 'i')
  const FILES = [
    'src/components/VaultWorkspace.tsx', 'src/lib/vault.ts', 'src/lib/secret-vault.ts', 'src/app/connect/guardrails/page.tsx',
    'src/app/api/v1/workbench/secrets/[namespace]/[slug]/reveal/route.ts', 'tests/vault-workspace.test.ts',
  ]
  it('names no private domain, address or host; only example.com placeholders', () => {
    for (const f of FILES) {
      const s = readFileSync(f, 'utf8')
      expect(s, f).not.toMatch(OWNER_DOMAIN)
      // Every https host named (a userinfo test case's `user:` is not a host) is a reserved example one.
      for (const host of s.match(/https:\/\/[a-z0-9.-]+(?![a-z0-9.:@-])/gi) ?? []) expect(/\.example\.(com|net)$/.test(host), `${f}: ${host}`).toBe(true)
    }
  })
  it('the workspace never logs, and keeps a value in its state only until the countdown or Hide', () => {
    const s = readFileSync('src/components/VaultWorkspace.tsx', 'utf8')
    expect(s).not.toMatch(/console\.|localStorage|sessionStorage|document\.cookie/)
    expect(readFileSync('src/lib/secret-vault.ts', 'utf8')).not.toMatch(/console\./)
    expect(s).toContain("[REVEAL_HEADER]: 'human'")
    expect(s).toContain("'x-central-hub-action': '1'")
  })
})
