// SPEC-0130: the universal harness Connect drawer, its five options, and the admin + same-origin sign-in broker routes.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { POST as START } from '@/app/api/v1/harnesses/connect/route'
import { GET as STATUS, POST as CODE_POST } from '@/app/api/v1/harnesses/connect/[sessionId]/route'
import { HarnessConnectDrawer } from '@/components/HarnessConnectDrawer'
import { PackModsCatalog } from '@/components/PackModsCatalog'
import { handleModalKeyDown } from '@/components/ui/Modal'
import { deriveKey, seal } from '@/lib/auth/crypto'
import {
  API_KEY_FLOW, CONNECT_OPTION_IDS, IN_APP_DESKTOP, IN_APP_TERMINAL, connectLinksFrom, connectOptions, hasConnect,
  isRawIp, safeAuthUrl, sshCommand, sshTargetFrom,
} from '@/lib/harness-connect'
import { cleanSession } from '@/lib/harness-connect-control'
import type { PackWidgetGroup } from '@/lib/studio-presets'

const SITE = 'https://hub.example.com'
const TOKEN = 'loop-engine-test-token-0123456789'
const SID = 'a'.repeat(32)
const AUTH_URL = 'https://accounts.example.com/o/oauth2/auth?client_id=x'
const SECRET_CODE = '4/0Ab-SECRET-one-time-CODE_xyz'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-harness-connect-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'secret'), 'oidc-test-secret')
const KEY = deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: 'oidc-test-secret' }, 'session')
const session = (group: string) => seal({ sub: 'u1', name: 'Person', username: 'person', groups: [group], exp: Math.floor(Date.now() / 1000) + 600 }, KEY)
const ADMIN = session('lab-admins')
const IPV4 = /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/

const view = (state = 'awaiting_code', extra: Record<string, unknown> = {}) => ({
  session: { session_id: SID, harness: 'antigravity', state, auth_url: AUTH_URL, expires_in_s: 150, ...extra },
})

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
  reply = { status: 201, body: view('pending', { auth_url: null }) }
  Object.assign(process.env, {
    HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'secret'), HUB_PUBLIC_URLS: SITE,
    LOOP_ENGINE_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, LOOP_ENGINE_API_TOKEN_FILE: path.join(dir, 'token'),
  })
})
afterEach(() => { process.env = { ...saved } })

type Opts = { body?: unknown; cookie?: string | null; headers?: Record<string, string>; id?: string }
function request(method: 'GET' | 'POST', p: string, opts: Opts = {}) {
  const headers: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', 'content-type': 'application/json', ...opts.headers }
  const cookie = opts.cookie === undefined ? ADMIN : opts.cookie
  if (cookie) headers.cookie = `hub_session=${cookie}`
  return new Request(SITE + p, { method, headers, ...(method === 'POST' ? { body: JSON.stringify(opts.body ?? {}) } : {}) })
}
const ctx = (id = SID) => ({ params: Promise.resolve({ sessionId: id }) })
const start = (opts: Opts = {}) => START(request('POST', '/api/v1/harnesses/connect', { body: { harness: 'antigravity' }, ...opts }))
const status = (opts: Opts = {}) => STATUS(request('GET', `/api/v1/harnesses/connect/${opts.id ?? SID}`, opts), ctx(opts.id))
const submit = (opts: Opts = {}) => CODE_POST(request('POST', `/api/v1/harnesses/connect/${opts.id ?? SID}`, { body: { code: SECRET_CODE }, ...opts }), ctx(opts.id))

describe('SPEC-0130 /api/v1/harnesses/connect is admin + same-origin only', () => {
  it('refuses cross-origin, signed-out and non-admin callers on every method and calls nothing', async () => {
    const cases: [Opts, number, string][] = [
      [{ headers: { origin: 'https://evil.example' } }, 403, 'forbidden_cross_origin'],
      [{ headers: { 'sec-fetch-site': 'cross-site' } }, 403, 'forbidden_cross_origin'],
      [{ headers: { 'x-central-hub-action': '0' } }, 403, 'forbidden_cross_origin'],
      [{ cookie: null }, 401, 'sign_in_required'],
      [{ cookie: 'junk' }, 401, 'sign_in_required'],
      [{ cookie: session('lab-viewers') }, 403, 'forbidden_admin_required'],
    ]
    for (const [opts, code, reason] of cases) {
      for (const call of [start, status, submit]) {
        const res = await call(opts)
        expect(res.status).toBe(code)
        expect((await res.json()).reason).toBe(reason)
      }
    }
    expect(seen).toEqual([])
  })

  it('starts a session for an allowed harness only, with the session actor and the app token', async () => {
    for (const body of [{ harness: 'hermes' }, { harness: 'github' }, { harness: 'antigravity', extra: 1 }, {}]) {
      expect((await start({ body })).status).toBe(400)
    }
    expect(seen).toEqual([])
    const res = await start()
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ session: { session_id: SID, harness: 'antigravity', state: 'pending', auth_url: null, expires_in_s: 150 } })
    expect(seen).toEqual([{ method: 'POST', url: '/workbench/harness/auth-sessions', auth: `Bearer ${TOKEN}`, actor: 'web:person', body: { harness: 'antigravity' } }])
  })

  it('answers an honest 503 when no worker is connected or loop-engine is down, never a URL', async () => {
    reply = { status: 503, body: { error: 'no harness worker with the sign-in broker is connected for this harness' } }
    let res = await start()
    let body = await res.json()
    expect(res.status).toBe(503)
    expect(body.error).toContain('no harness worker')
    expect(JSON.stringify(body)).not.toMatch(/https?:\/\//)
    process.env.LOOP_ENGINE_API_URL = 'http://127.0.0.1:1'
    res = await start()
    body = await res.json()
    expect(res.status).toBe(503)
    expect(body.reason).toBe('loop_api_unreachable')
    expect(JSON.stringify(body)).not.toMatch(/https?:\/\//)
    delete process.env.LOOP_ENGINE_API_URL
    expect((await start()).status).toBe(503)
  })

  it('polls status and passes a code through once, never echoing it', async () => {
    reply = { status: 200, body: view() }
    const res = await status()
    expect(res.status).toBe(200)
    expect((await res.json()).session.auth_url).toBe(AUTH_URL)
    expect(seen.at(-1)).toMatchObject({ method: 'GET', url: `/workbench/harness/auth-sessions/${SID}` })
    reply = { status: 202, body: view('awaiting_code', { code: SECRET_CODE }) } // even if upstream leaked it
    const sent = await submit()
    const text = JSON.stringify(await sent.json())
    expect(sent.status).toBe(202)
    expect(text).not.toContain(SECRET_CODE)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: `/workbench/harness/auth-sessions/${SID}/code`, body: { code: SECRET_CODE } })
    for (const id of ['short', '../x', 'A'.repeat(32)]) expect((await status({ id })).status).toBe(400)
    for (const body of [{ code: 'x' }, { code: 'has space' }, { code: SECRET_CODE, x: 1 }]) expect((await submit({ body })).status).toBe(400)
  })

  it('cleanSession drops unknown fields and any non-https or raw-IP sign-in URL', () => {
    expect(cleanSession({ ...view().session, code: SECRET_CODE, worker_id: 'w' })).toEqual(view().session)
    expect(cleanSession({ ...view().session, auth_url: 'http://accounts.example.com/x' })?.auth_url).toBeNull()
    expect(cleanSession({ ...view().session, auth_url: 'https://192.0.2.4/x' })?.auth_url).toBeNull()
    expect(cleanSession({ ...view().session, auth_url: 'javascript:alert(1)' })?.auth_url).toBeNull()
    expect(cleanSession({ ...view().session, harness: 'hermes' })).toBeNull()
    expect(cleanSession({ ...view().session, session_id: 'nope' })).toBeNull()
  })
})

describe('SPEC-0130 five connect options, private DNS only', () => {
  it('offers all five options in order, OAuth recommended and the API key badged optional PAYG', () => {
    const opts = connectOptions('antigravity')
    expect(opts.map((o) => o.id)).toEqual([...CONNECT_OPTION_IDS])
    expect(opts[0]).toMatchObject({ id: 'oauth', available: true })
    expect(opts[0].badge).toMatch(/Recommended/)
    expect(opts.find((o) => o.id === 'api-key')).toMatchObject({ badge: 'Optional · Bills per token', href: API_KEY_FLOW })
    expect(opts.find((o) => o.id === 'terminal')).toMatchObject({ href: IN_APP_TERMINAL, command: 'agy login --no-browser' })
    expect(opts.find((o) => o.id === 'desktop')).toMatchObject({ href: IN_APP_DESKTOP })
    expect(connectOptions('claude-code').find((o) => o.id === 'terminal')?.command).toBe('claude auth login')
    expect(connectOptions('codex').find((o) => o.id === 'terminal')?.command).toBe('codex login')
    const gh = connectOptions('github')
    expect(gh[0].available).toBe(false)
    expect(gh.find((o) => o.id === 'terminal')?.command).toBe('gh auth login --web')
  })

  it('takes terminal, desktop and SSH addresses from settings and refuses raw IPs', () => {
    const links = connectLinksFrom({
      HUB_HARNESS_TERMINAL_URL: 'https://terminal.lab.example.com', HUB_HARNESS_DESKTOP_URL: 'https://desktop.lab.example.com/vnc.html',
      HUB_HARNESS_SSH_TARGET: 'agent@jump.lab.example.com',
    })
    expect(links).toMatchObject({ terminal: 'https://terminal.lab.example.com/', terminalConfigured: true, desktop: 'https://desktop.lab.example.com/vnc.html', sshTarget: 'agent@jump.lab.example.com' })
    expect(sshCommand('antigravity', links.sshTarget)).toBe("ssh agent@jump.lab.example.com '~/.local/bin/agy login --no-browser'")
    const ips = connectLinksFrom({ HUB_HARNESS_TERMINAL_URL: 'https://192.0.2.7:7681', HUB_HARNESS_DESKTOP_URL: 'http://desktop.lab.example.com', HUB_HARNESS_SSH_TARGET: 'agent@192.0.2.7' })
    expect(ips).toMatchObject({ terminal: IN_APP_TERMINAL, terminalConfigured: false, desktop: IN_APP_DESKTOP, sshTarget: null })
    expect(sshTargetFrom('agent@[::1]')).toBeNull()
    expect(sshTargetFrom('root;rm@host.example.com')).toBeNull()
    expect(isRawIp('192.0.2.1')).toBe(true)
    expect(isRawIp('host.example.com')).toBe(false)
    expect(safeAuthUrl('https://198.51.100.2/auth')).toBeNull()
    for (const o of connectOptions('antigravity', ips)) {
      expect(`${o.href ?? ''} ${o.command ?? ''}`).not.toMatch(IPV4)
    }
  })

  it('the drawer renders an accessible dialog with all five options and copyable commands', () => {
    const html = renderToStaticMarkup(createElement(HarnessConnectDrawer, { target: { pack_id: 'antigravity', name: 'Google Antigravity' }, onClose: () => undefined }))
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('aria-labelledby=')
    expect(html).toContain('data-testid="harness-connect-drawer"')
    for (const id of CONNECT_OPTION_IDS) expect(html).toContain(`data-testid="harness-connect-option-${id}"`)
    for (const t of ['1-Click Sign-In', 'Browser Terminal', 'VM Desktop (noVNC / Neko)', 'API Key (Vault)', 'SSH Command']) expect(html).toContain(t)
    expect(html).toContain('Optional · Bills per token')
    expect(html).toContain('data-testid="harness-connect-oauth-start"')
    expect(html).toContain('data-testid="harness-connect-ssh-cmd-copy"')
    expect(html).toContain('data-testid="harness-connect-terminal-cmd-copy"')
    expect(html).toContain(`href="${IN_APP_DESKTOP.replace('&', '&amp;')}"`)
    expect(html).not.toMatch(IPV4)
    expect(renderToStaticMarkup(createElement(HarnessConnectDrawer, { target: null, onClose: () => undefined }))).toBe('')
  })

  it('Escape dismisses the dialog (the shared modal keyboard contract)', () => {
    const onClose = vi.fn()
    const stop = vi.fn()
    handleModalKeyDown({ key: 'Escape', shiftKey: false, preventDefault: vi.fn(), stopPropagation: stop }, null, onClose)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledTimes(1)
    handleModalKeyDown({ key: 'Enter', shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() }, null, onClose)
    expect(onClose).toHaveBeenCalledTimes(1)
    const src = readFileSync(path.join(__dirname, '..', 'src', 'components', 'HarnessConnectDrawer.tsx'), 'utf8')
    expect(src).toContain("from '@/components/ui/Modal'")
    expect(src).toMatch(/onClose=\{close\}/)
  })
})

describe('SPEC-0130 Connect on every Agent Harness pack card and GitHub', () => {
  const repo = path.resolve(__dirname, '..', '..', '..')
  const packsDir = path.join(repo, 'packs')
  const packs = readdirSync(packsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(packsDir, e.name, 'pack.json')))
    .map((e) => {
      const m = JSON.parse(readFileSync(path.join(packsDir, e.name, 'pack.json'), 'utf8'))
      return { pack_id: m.id, name: m.name, version: m.version, mode: m.connector?.mode ?? null, read_only: true, status: 'manifest_ready', measured: false,
        probe: m.connector?.probe ?? {}, widgets: m.widgets, widget_count: m.widgets.length, category: m.category, kind: m.kind, description: m.description } as PackWidgetGroup
    })
  const html = renderToStaticMarkup(createElement(PackModsCatalog, { initialPacks: packs, initialProbes: [] }))

  it('shows Connect on harness packs and GitHub only, and keeps Add Block and Inspect Live', () => {
    const harness = packs.filter((p) => hasConnect(p))
    expect(harness.map((p) => p.pack_id)).toEqual(expect.arrayContaining(['antigravity', 'claude-code', 'codex', 'github']))
    for (const p of packs) {
      expect(html.includes(`data-testid="pack-connect-${p.pack_id}"`), p.pack_id).toBe(hasConnect(p))
      expect(html).toContain(`data-testid="pack-inspect-${p.pack_id}"`)
    }
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).not.toContain('data-testid="harness-connect-drawer"') // closed: no overlay on the page
  })
})
