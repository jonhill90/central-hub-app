import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { checkCreate, checkTemplateId, checkUpdate, listBoxTemplates, listOut, previewOut, templateOut } from '@/lib/box-templates-control'
import { commandProblem, egressProblem, hostProblem, type BoxTemplate } from '@/lib/box-templates'
import { checkLaunch } from '@/lib/box-live'
import { GET as listRoute, POST as createRoute } from '@/app/api/v1/workbench/box-templates/route'
import { DELETE as deleteRoute, PATCH as patchRoute } from '@/app/api/v1/workbench/box-templates/[templateId]/route'
import { POST as previewRoute } from '@/app/api/v1/workbench/box-templates/preview/route'

// Spec 0050: the agent-box templates' same-origin admin routes, their checks before any call (an argv never a shell, a
// digest-pinned image, bounds, egress and public hosts, no key), the answers rebuilt to the contract and the first read
// for /agents. A loopback mock stands in for `loop-engine serve`.
const SECRET = 'oidc-spec0050-secret'
const TOKEN = 'loop-engine-spec0050-token-0123456789'
const SITE = 'https://hub.example.com'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const PEM = '-----BEGIN ' + 'RSA PRIV' + 'ATE KEY-----'
const IMAGE = 'ghcr.io/example/agent-box@sha256:' + 'a'.repeat(64)
const TID = 'bt-0123456789abcdef'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-0050-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[], name = 'person') => seal({ sub: 'u1', name, username: name, groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
const TEMPLATE: BoxTemplate = {
  template_id: TID, name: 'Builder box', description: '', base_image: IMAGE, command: ['sleep', '3600'], cpu_millicores: 1000,
  memory_mb: 1024, ephemeral_mb: 2048, timeout_seconds: 3600, egress_policy: 'https_allowlist', allowed_hosts: ['pypi.org'],
  connector_ids: ['github'], created_by: 'web:person', created_at: '2026-12-06T10:00:00Z', updated_at: '2026-12-06T10:00:00Z',
}
const PREVIEW = {
  agent_id: 'preview', image: IMAGE, image_pinned: true, command: ['sleep', '1800'], egress_policy: 'loop_engine_only', loop_namespace: 'loop-engine',
  manifest_yaml: 'apiVersion: "batch/v1"\nkind: "Job"\n', checklist: [{ id: 'argv_command', label: 'argv command, no shell', ok: true }], checks_passed: 1, checks_total: 1,
}

type Seen = { method: string; url: string; auth?: string; actor?: string; body: unknown }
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
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: {} }) })
afterEach(() => { for (const k of ENV_KEYS) delete process.env[k] })

function req(method: string, url: string, body?: unknown, cookie: string | null = ADMIN, headers: Record<string, string | null> = {}): Request {
  const h: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }
  for (const [k, v] of Object.entries(headers)) { if (v === null) delete h[k]; else h[k] = v }
  if (cookie !== null) h.cookie = `hub_session=${cookie}`
  return new Request(`${SITE}${url}`, { method, headers: h, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
}
const json = async (r: Response) => ({ status: r.status, cache: r.headers.get('cache-control'), body: await r.json() as Record<string, unknown> })
const tid = (templateId: string) => ({ params: Promise.resolve({ templateId }) })
const why = (f: () => unknown) => { try { f(); return '' } catch (e) { return String((e as { detail?: string }).detail) } }

describe('/api/v1/workbench/box-templates* (spec 0050)', () => {
  it('lists, adds, previews, changes and deletes for an admin only, passing the actor and keeping the contract\'s fields', async () => {
    setEnv()
    reply = (s) => s.url.endsWith('/preview') ? { status: 200, body: PREVIEW }
      : s.method === 'GET' ? { status: 200, body: { box_templates: [{ ...TEMPLATE, extra: 'never' }], count: 1 } }
        : s.method === 'POST' ? { status: 201, body: { box_template: TEMPLATE } }
          : s.method === 'DELETE' ? { status: 200, body: { deleted: true, template_id: TID } }
            : { status: 200, body: { box_template: { ...TEMPLATE, memory_mb: 2048 } } }
    const viewer = await json(await listRoute(req('GET', '/api/v1/workbench/box-templates', undefined, VIEWER)))
    expect(viewer.status).toBe(403)
    expect(viewer.body.error).toBe('only an admin may read or change the box templates')
    expect(seen).toHaveLength(0)
    const list = await json(await listRoute(req('GET', '/api/v1/workbench/box-templates')))
    expect(list.status).toBe(200)
    expect(list.cache).toContain('no-store')
    expect(list.body.result).toEqual({ box_templates: [TEMPLATE], count: 1 })
    expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/workbench/box-templates', auth: `Bearer ${TOKEN}`, actor: undefined })
    const body = { name: 'Builder box', base_image: IMAGE, command: ['sleep', '3600'], egress_policy: 'https_allowlist', allowed_hosts: ['pypi.org'] }
    const made = await json(await createRoute(req('POST', '/api/v1/workbench/box-templates', body)))
    expect(made.status).toBe(201)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/workbench/box-templates', actor: 'web:person', body })
    const preview = await json(await previewRoute(req('POST', '/api/v1/workbench/box-templates/preview', { name: 'x', base_image: IMAGE, agent_id: 'builder' })))
    expect(preview.body.result).toEqual(PREVIEW)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/workbench/box-templates/preview', body: { name: 'x', base_image: IMAGE, agent_id: 'builder' } })
    const changed = await json(await patchRoute(req('PATCH', `/api/v1/workbench/box-templates/${TID}`, { memory_mb: 2048 }), tid(TID)))
    expect((changed.body.result as { box_template: BoxTemplate }).box_template.memory_mb).toBe(2048)
    const gone = await json(await deleteRoute(req('DELETE', `/api/v1/workbench/box-templates/${TID}`), tid(TID)))
    expect(gone.body.result).toEqual({ deleted: true, template_id: TID })
    reply = () => ({ status: 409, body: { error: 'loop-engine text', reason: 'conflict' } })
    const taken = await json(await createRoute(req('POST', '/api/v1/workbench/box-templates', body)))
    expect(taken.status).toBe(409)
    expect(JSON.stringify(taken.body)).not.toContain('loop-engine text')
  })
  it('is off with no call while loop control is off, and a change is an admin\'s from this site', async () => {
    setEnv(false)
    const r = await json(await listRoute(req('GET', '/api/v1/workbench/box-templates')))
    expect(r.status).toBe(503)
    expect(r.body.reason).toBe('loop_control_not_configured')
    setEnv()
    const good = { name: 'n', base_image: IMAGE }
    expect((await createRoute(req('POST', '/api/v1/workbench/box-templates', good, VIEWER))).status).toBe(403)
    expect((await listRoute(req('GET', '/api/v1/workbench/box-templates', undefined, null))).status).toBe(401)
    expect((await createRoute(req('POST', '/api/v1/workbench/box-templates', good, ADMIN, { origin: 'https://evil.example' }))).status).toBe(403)
    expect((await previewRoute(req('POST', '/api/v1/workbench/box-templates/preview', good, ADMIN, { 'x-central-hub-action': null }))).status).toBe(403)
    expect((await patchRoute(req('PATCH', '/api/v1/workbench/box-templates/bt-NOPE', { memory_mb: 256 }), tid('bt-NOPE'))).status).toBe(400)
    expect((await listRoute(req('GET', '/api/v1/workbench/box-templates?x=1'))).status).toBe(400)
    expect(seen).toHaveLength(0)
  })
  it('refuses a shell, a metacharacter, an unpinned image, a bound out of range, a private host and a key, before any call', () => {
    const t = { name: 'Builder', base_image: IMAGE }
    expect(checkCreate(t)).toEqual(t)
    for (const [body, words] of [
      [{ ...t, command: 'sleep 1800' }, 'argv'],
      [{ ...t, command: ['sh', '-c', 'sleep 1800'] }, 'never a shell'],
      [{ ...t, command: ['/bin/bash', 'x'] }, 'never a shell'],
      [{ ...t, command: ['env', 'sh'] }, 'never a shell'],
      [{ ...t, command: ['python3', '-c', 'print(1)'] }, 'interpreter'],
      [{ ...t, command: ['sleep', '1; rm -rf /'] }, 'metacharacter'],
      [{ ...t, command: ['sleep', '$(id)'] }, 'metacharacter'],
      [{ ...t, command: ['echo', RAW_KEY] }, 'no key'],
      [{ ...t, base_image: 'ghcr.io/example/agent-box:latest' }, 'pinned by digest'],
      [{ ...t, cpu_millicores: 50 }, 'cpu_millicores'],
      [{ ...t, memory_mb: 9000 }, 'memory_mb'],
      [{ ...t, ephemeral_mb: 1.5 }, 'ephemeral_mb'],
      [{ ...t, timeout_seconds: 7201 }, 'timeout_seconds'],
      [{ ...t, egress_policy: 'allow_all' }, 'egress_policy'],
      [{ ...t, egress_policy: 'https_allowlist' }, '1 to 16 hosts'],
      [{ ...t, allowed_hosts: ['pypi.org'] }, 'Only an HTTPS allowlist'],
      [{ ...t, egress_policy: 'https_allowlist', allowed_hosts: ['192.0.2.4'] }, 'never an address'],
      [{ ...t, egress_policy: 'https_allowlist', allowed_hosts: ['hub.internal'] }, 'public DNS name'],
      [{ ...t, egress_policy: 'https_allowlist', allowed_hosts: ['loop-engine.loop-engine.svc'] }, 'public DNS name'],
      [{ ...t, connector_ids: ['Not A Slug'] }, 'connector_ids'],
      [{ ...t, name: RAW_KEY }, 'name'],
      [{ ...t, description: PEM }, 'description'],
      [{ ...t, template_id: TID }, 'takes only'],
      [{ name: 'n' }, 'names base_image'],
    ] as const) expect(why(() => checkCreate(body as never)), JSON.stringify(body).slice(0, 80)).toContain(words)
    expect(checkCreate({ ...t, agent_id: 'builder' }, true)).toEqual({ ...t, agent_id: 'builder' })
    expect(why(() => checkCreate({ ...t, agent_id: 'builder' }))).toContain('takes only')
    expect(why(() => checkUpdate({}))).toContain('at least one')
    expect(checkUpdate({ memory_mb: 2048 })).toEqual({ memory_mb: 2048 })
    expect(why(() => checkTemplateId('bt-XYZ'))).toContain('bt-')
    expect(commandProblem(['sleep', '1800'])).toBeNull()
    expect(hostProblem('api.github.com')).toBeNull()
    expect(egressProblem('deny_all', [])).toBeNull()
  })
  it('keeps only the contract\'s fields of an answer, refuses one out of shape and masks a key that slipped through', () => {
    expect(templateOut({ ...TEMPLATE, extra: 1 })).toEqual(TEMPLATE)
    expect(templateOut({ ...TEMPLATE, command: ['sh', '-c', 'x'] })).toBeNull()
    expect(templateOut({ ...TEMPLATE, base_image: 'x:latest' })).toBeNull()
    expect(templateOut({ ...TEMPLATE, egress_policy: 'deny_all' })).toBeNull() // hosts only under an allowlist
    expect(templateOut({ ...TEMPLATE, description: `key ${RAW_KEY}` })?.description).toBe('key [redacted]')
    expect(listOut({ box_templates: [TEMPLATE, { bad: true }], count: 2 })).toBeNull()
    expect(previewOut({ ...PREVIEW, manifest_yaml: `token ${RAW_KEY}` })).toBeNull()
    expect(previewOut(PREVIEW)).toEqual(PREVIEW)
  })
  it('a box launch may name a template, and only a template id', () => {
    expect(checkLaunch({ agent_id: 'builder', template_id: TID, dry_run: true })).toEqual({ agent_id: 'builder', template_id: TID, dry_run: true })
    expect(checkLaunch({ agent_id: 'builder', template_id: null })).toEqual({ agent_id: 'builder' })
    expect(why(() => checkLaunch({ agent_id: 'builder', template_id: 'nope' }))).toContain('template_id')
  })
  it('the first read for /agents: off and signed out call nothing, a viewer is not called, an admin gets the templates', async () => {
    expect((await listBoxTemplates(() => { throw new Error('read the cookie') }, true)).templates).toEqual([])
    setEnv()
    expect((await listBoxTemplates(() => undefined, true)).error).toBeTruthy()
    expect((await listBoxTemplates(() => VIEWER, false)).error).toBe('only an admin may read or change the box templates')
    expect(seen).toHaveLength(0)
    reply = () => ({ status: 200, body: { box_templates: [TEMPLATE], count: 1 } })
    expect(await listBoxTemplates(() => ADMIN, true)).toEqual({ templates: [TEMPLATE] })
  })
})
