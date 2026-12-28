import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseAllDocuments } from 'yaml'
import { GET as listConnectors, POST as createConnector } from '@/app/api/v1/workbench/connectors/route'
import { DELETE as deleteConnector, PATCH as patchConnector } from '@/app/api/v1/workbench/connectors/[connectorId]/route'
import { POST as testConnector } from '@/app/api/v1/workbench/connectors/[connectorId]/test/route'
import { GET as listPlugins, POST as installPlugin } from '@/app/api/v1/workbench/plugins/route'
import { DELETE as uninstallPlugin, PATCH as patchPlugin } from '@/app/api/v1/workbench/plugins/[pluginId]/route'
import { GET as marketplace } from '@/app/api/v1/workbench/marketplace/route'
import { GET as boxSpec } from '@/app/api/v1/workbench/agents/[agentId]/box-spec/route'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { boxSpecOut, checkConnector, checkEndpointUrl, checkPlugin, loadWorkbench } from '@/lib/workbench-control'
import {
  CONNECTOR_TEMPLATES, SKILLS, SKILLS_CATALOG, SKILLS_PINNED_REF, TEMPLATES, bundledMarketplace, filterMarket, installBody, isPinnedSkill,
  type WbAgent, type WbConnector, type WbMarketplace, type WorkbenchView,
} from '@/lib/workbench-catalog'
import { AgentsStudioClient } from '@/components/AgentsStudioClient'
import { ConnectClient } from '@/components/ConnectClient'
import { checkAgent } from '@/lib/workbench-control'

// Spec 0042: the pinned skills catalog, the connector and plugin routes and their checks, the marketplace, an agent's box
// spec, and what /connect and /agents show of them. A live loopback mock of `loop-engine serve` stands in for it.
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

const SECRET = 'oidc-spec0042-secret'
const TOKEN = 'loop-engine-test-token-0042-abcdef'
const SITE = 'https://hub.example.com'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const dir = mkdtempSync(path.join(tmpdir(), 'hub-0042-'))
const TOKEN_FILE = path.join(dir, 'token')
const OIDC_SECRET_FILE = path.join(dir, 'client-secret')
writeFileSync(TOKEN_FILE, TOKEN + '\n')
writeFileSync(OIDC_SECRET_FILE, SECRET)
const BOX = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'box-spec-builder.json'), 'utf8'))

type Seen = { method: string; url: string; actor: string | undefined; body: unknown }
let seen: Seen[] = []
let reply: (s: Seen) => { status: number; body?: unknown } = () => ({ status: 200, body: {} })
let server: Server
let BASE = ''
const readAll = (req: IncomingMessage) => new Promise<string>((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => ok(d)) })
beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await readAll(req)
    const s: Seen = { method: req.method ?? '', url: req.url ?? '', actor: req.headers['x-central-hub-actor'] as string | undefined, body: raw ? JSON.parse(raw) : null }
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
  if (on) { process.env.LOOP_ENGINE_API_URL = BASE; process.env.LOOP_ENGINE_API_TOKEN_FILE = TOKEN_FILE } else { delete process.env.LOOP_ENGINE_API_URL; delete process.env.LOOP_ENGINE_API_TOKEN_FILE }
}
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: {} }); setEnv() })

const session = (groups: string[]) => seal({ sub: 'u1', name: 'Owner Admin', username: 'owner-admin', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
function req(method: string, p: string, body?: unknown, opts: { cookie?: string | null; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(opts.headers ?? {}) }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const cookie = opts.cookie === undefined ? ADMIN : opts.cookie
  if (cookie !== null) headers.cookie = `hub_session=${cookie}`
  return new Request(SITE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
}
const params = <K extends string>(k: K, v: string) => ({ params: Promise.resolve({ [k]: v } as Record<K, string>) })
const json = async (r: Response) => ({ status: r.status, body: await r.json() })

const AT = '2026-12-05T09:30:00.000000+00:00'
const CONNECTOR: WbConnector = {
  id: 'proxmox', name: 'Proxmox VE', kind: 'proxmox', endpoint_url: 'https://pve.example.com:8006', access_mode: 'approval_gated',
  secret_ref: 'openbao:c1/connectors/proxmox', key_hint: '••••7Q2f', enabled: true, notes: '', status: 'auth_required', last_latency_ms: 38,
  last_checked_at: AT, has_secret_ref: true, version: 2, updated_at: AT, secret_status: 'ready',
}
const PLUGIN = { id: 'skill:tdd', kind: 'skill', name: 'tdd', source_repo: 'jonhill90/skills', pinned_ref: 'dc7989d', sha256: SKILLS.find((s) => s.slug === 'tdd')!.sha256, category: 'engineering', description: 'Write a failing test first.', enabled: true, installed_by: 'web:owner-admin', version: 1, updated_at: AT }
function liveMarket(): WbMarketplace {
  const m = bundledMarketplace()
  const items = m.items.map((i) => (['skill:tdd', 'skill:spec', 'mcp_bundle:hub-mcp'].includes(i.id) ? { ...i, installed: true, enabled: i.id !== 'skill:spec', installed_version: 1, installed_ref: i.pinned_ref, pin_matches: true } : i))
  return { ...m, items, installed: 3, enabled: 2 }
}
const AGENT: WbAgent = {
  agent_id: 'builder', display_name: 'Builder', handle: '@builder', role: 'Builds', status: 'idle', owner: 'the owner', soul_md: '', rules: [], skills: ['tdd', 'git-worktree'], tools: [],
  primary_model: null, fallback_model: null, rpm_limit: 30, daily_tokens_limit: 1000000, daily_cost_usd_limit: null, max_delegation_depth: 1,
  box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: true, version: 4, created_at: AT, updated_at: AT,
}

describe('the pinned skills catalog (spec 0042)', () => {
  it('bundles jonhill90/skills @ dc7989d: 44 skills, each with its SKILL.md sha256 (CI compares the copies byte for byte)', () => {
    expect([SKILLS_CATALOG.format, SKILLS_CATALOG.source_repo, SKILLS_PINNED_REF]).toEqual(['central-hub-skills-catalog/v1', 'jonhill90/skills', 'dc7989d'])
    expect(SKILLS).toHaveLength(44)
    for (const s of SKILLS) expect(s.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(SKILLS_CATALOG.plugins.map((p) => p.id)).toEqual(['plugin:chrome-devtools', 'mcp_bundle:hub-mcp', 'plugin:agent-box-k8s'])
    expect(isPinnedSkill('tdd')).toBe(true)
    expect(isPinnedSkill('git-worktree')).toBe(false)
    // The templates give only pinned skills, and every catalog item installs with a body the server takes.
    for (const t of TEMPLATES) for (const s of (t.fields.skills as string[] | undefined) ?? []) expect(isPinnedSkill(s), s).toBe(true)
    for (const i of bundledMarketplace().items) expect(() => checkPlugin(installBody(i), null)).not.toThrow()
  })
  it('filters the marketplace by words, category and installed', () => {
    const m = liveMarket()
    expect(filterMarket(m.items, 'tmux', 'all', false).map((i) => i.id)).toEqual(['skill:tmux'])
    expect(filterMarket(m.items, '', 'all', true).map((i) => i.id)).toEqual(['skill:spec', 'skill:tdd', 'mcp_bundle:hub-mcp'])
    expect(filterMarket(m.items, '', 'integrations', false).every((i) => i.category === 'integrations')).toBe(true)
  })
})

describe('the connector and plugin checks restate loop-engine\'s (spec 0042)', () => {
  it('refuses a key, an endpoint that could leak one or reach the inside, and an env name off the allowlist, naming the field only', () => {
    const base = { id: 'grafana', name: 'Grafana', kind: 'grafana', endpoint_url: 'https://grafana.example.com' }
    expect(checkConnector({ ...base, secret_ref: 'openbao:c1/connectors/grafana', key_hint: '••••7Q2f' }, null)).toMatchObject({ id: 'grafana' })
    expect(checkEndpointUrl('http://localhost:27123', null)).toBe('http://localhost:27123')
    for (const [body, rule] of [
      [{ ...base, secret_ref: RAW_KEY }, 'never the key itself'],
      [{ ...base, key_hint: 'abcdefgh' }, 'at most 6 letters or digits'],
      [{ ...base, secret_ref: 'env:ANTHROPIC_API_KEY' }, 'LOOP_ENGINE_CONNECTOR_ or HUB_CONNECTOR_'],
      [{ ...base, endpoint_url: 'http://grafana.example.com' }, 'http is only for a keyless connector'],
      [{ ...base, endpoint_url: 'http://localhost:3000', secret_ref: 'env:HUB_CONNECTOR_GRAFANA' }, 'a key never goes in plaintext'],
      [{ ...base, endpoint_url: 'https://192.168.1.4' }, 'names a host, not an address'],
      [{ ...base, endpoint_url: 'https://grafana.example.com/sk-' + 'Q'.repeat(30) }, 'endpoint_url holds no key'],
      [{ ...base, kind: 'ssh' }, 'kind is one of'],
      [{ ...base, notes: `token ${RAW_KEY}` }, 'notes holds no key'],
      [{ ...base, password: 'x' }, 'unknown field: password'],
    ] as const) {
      let msg = ''
      try { checkConnector(body as Record<string, unknown>, null) } catch (e) { msg = (e as Error & { detail?: string }).detail ?? String(e) }
      expect(msg, rule).toContain(rule)
      expect(msg).not.toContain(RAW_KEY)
    }
    expect(() => checkPlugin({ id: 'skill:tdd', kind: 'plugin', name: 'tdd' }, null)).toThrow()
    expect(() => checkPlugin({ kind: 'plugin' }, 'skill:tdd')).toThrow()
    expect(checkPlugin({ enabled: false, version: 2 }, 'skill:tdd')).toEqual({ enabled: false, version: 2 })
  })
  it('the quick-connect templates make bodies the server takes', () => {
    // Spec 0049: and GitHub, OpenBao, Kubernetes (c1), Paperclip and Tailscale.
    expect(CONNECTOR_TEMPLATES.map((t) => t.kind)).toEqual(['proxmox', 'grafana', 'opnsense', 'keycloak', 'obsidian', 'azure_tofu', 'git_forge', 'openbao', 'kubernetes', 'paperclip', 'tailscale', 'cloudflare', 'web_feed'])  // + spec 0078, web_feed
    for (const t of CONNECTOR_TEMPLATES) expect(() => checkConnector({ id: t.id, name: t.name, kind: t.kind, endpoint_url: t.endpoint, access_mode: t.access_mode, secret_ref: t.secret_ref || null }, null)).not.toThrow()
  })
})

describe('/api/v1/workbench/connectors, plugins, marketplace and box-spec (spec 0042)', () => {
  it('are off with no call while loop control is off', async () => {
    setEnv(false)
    for (const r of [
      await listConnectors(req('GET', '/api/v1/workbench/connectors')), await marketplace(req('GET', '/api/v1/workbench/marketplace')),
      await createConnector(req('POST', '/api/v1/workbench/connectors', {})), await installPlugin(req('POST', '/api/v1/workbench/plugins', {})),
      await boxSpec(req('GET', '/api/v1/workbench/agents/builder/box-spec'), params('agentId', 'builder')),
    ]) expect(await json(r)).toMatchObject({ status: 503, body: { reason: 'loop_control_not_configured' } })
    expect(seen).toEqual([])
  })
  it('reads for any signed-in person; a change needs an admin, from this site, and carries the actor', async () => {
    reply = (s) => (s.url === '/workbench/connectors' && s.method === 'GET' ? { status: 200, body: { connectors: [CONNECTOR], count: 1 } }
      : s.url === '/workbench/connectors' ? { status: 201, body: { connector: { ...CONNECTOR, version: 1, status: 'not_tested', last_latency_ms: null, last_checked_at: null } } }
        : s.url === '/workbench/connectors/proxmox/test' ? { status: 200, body: { id: 'proxmox', status: 'auth_required', latency_ms: 38, http_status: 401, reason: 'auth_required', checked_at: AT } }
          : s.url === '/workbench/connectors/proxmox' && s.method === 'PATCH' ? { status: 200, body: { connector: { ...CONNECTOR, enabled: false, version: 3 } } }
            : { status: 200, body: { deleted: true, id: 'proxmox' } })
    expect(await json(await listConnectors(req('GET', '/api/v1/workbench/connectors', undefined, { cookie: VIEWER })))).toMatchObject({ status: 200, body: { ok: true, result: { count: 1, connectors: [{ id: 'proxmox', secret_status: 'ready' }] } } })
    expect((await json(await createConnector(req('POST', '/api/v1/workbench/connectors', { id: 'proxmox', name: 'Proxmox VE', kind: 'proxmox', endpoint_url: 'https://pve.example.com:8006' }, { cookie: VIEWER })))).body.reason).toBe('forbidden_admin_required')
    expect((await json(await createConnector(req('POST', '/api/v1/workbench/connectors', {}, { headers: { origin: 'https://evil.example.com' } })))).body.reason).toBe('forbidden_cross_origin')
    expect((await json(await createConnector(req('POST', '/api/v1/workbench/connectors', { id: 'proxmox', name: 'P', kind: 'proxmox', endpoint_url: 'https://pve.example.com:8006', secret_ref: RAW_KEY })))).status).toBe(400)
    expect(seen.map((s) => s.method)).toEqual(['GET'])
    const made = await json(await createConnector(req('POST', '/api/v1/workbench/connectors', { id: 'proxmox', name: 'Proxmox VE', kind: 'proxmox', endpoint_url: 'https://pve.example.com:8006', access_mode: 'approval_gated', secret_ref: 'openbao:c1/connectors/proxmox' })))
    expect(made).toMatchObject({ status: 201, body: { result: { connector: { id: 'proxmox', status: 'not_tested' } } } })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/workbench/connectors', actor: 'web:owner-admin' })
    expect(await json(await testConnector(req('POST', '/api/v1/workbench/connectors/proxmox/test', {}), params('connectorId', 'proxmox')))).toMatchObject({ status: 200, body: { result: { status: 'auth_required', http_status: 401 } } })
    expect(await json(await patchConnector(req('PATCH', '/api/v1/workbench/connectors/proxmox', { enabled: false, version: 2 }), params('connectorId', 'proxmox')))).toMatchObject({ status: 200, body: { result: { connector: { enabled: false, version: 3 } } } })
    expect(seen.at(-1)).toMatchObject({ method: 'PATCH', body: { enabled: false, version: 2 } })
    expect((await json(await patchConnector(req('PATCH', '/api/v1/workbench/connectors/proxmox', { id: 'other' }), params('connectorId', 'proxmox')))).status).toBe(400)
    expect(await json(await deleteConnector(req('DELETE', '/api/v1/workbench/connectors/proxmox'), params('connectorId', 'proxmox')))).toMatchObject({ status: 200, body: { result: { deleted: true, id: 'proxmox' } } })
    // A reply loop-engine's own rules would refuse is not passed on: a key-like hint, a key in the endpoint, an env
    // reference off the connectors' allowlist, an http endpoint with a key, an address literal.
    for (const bad of [{ key_hint: 'sk-abcdefgh' }, { endpoint_url: `https://pve.example.com/${RAW_KEY}` }, { secret_ref: 'env:ANTHROPIC_API_KEY' },
      { endpoint_url: 'http://localhost:8006' }, { endpoint_url: 'https://172.16.2.3' }]) {
      reply = () => ({ status: 200, body: { connectors: [{ ...CONNECTOR, ...bad }], count: 1 } })
      const r = await json(await listConnectors(req('GET', '/api/v1/workbench/connectors')))
      expect(r.body.reason, JSON.stringify(bad)).toBe('loop_api_bad_response')
      expect(JSON.stringify(r.body)).not.toContain(RAW_KEY)
    }
  })
  it('installs, switches and uninstalls a plugin by its encoded id, and reads the marketplace', async () => {
    reply = (s) => (s.url === '/workbench/marketplace' ? { status: 200, body: liveMarket() }
      : s.url === '/workbench/plugins' && s.method === 'GET' ? { status: 200, body: { plugins: [PLUGIN], count: 1 } }
        : s.method === 'DELETE' ? { status: 200, body: { deleted: true, id: 'skill:tdd' } }
          : { status: s.method === 'POST' ? 201 : 200, body: { plugin: { ...PLUGIN, enabled: s.method === 'POST' } } })
    const m = await json(await marketplace(req('GET', '/api/v1/workbench/marketplace', undefined, { cookie: VIEWER })))
    expect(m.body.result).toMatchObject({ pinned_ref: 'dc7989d', skills: 44, installed: 3, count: 47 })
    expect(await json(await listPlugins(req('GET', '/api/v1/workbench/plugins')))).toMatchObject({ status: 200, body: { result: { count: 1 } } })
    const tdd = bundledMarketplace().items.find((i) => i.id === 'skill:tdd')!
    expect((await json(await installPlugin(req('POST', '/api/v1/workbench/plugins', installBody(tdd))))).status).toBe(201)
    expect(await json(await patchPlugin(req('PATCH', '/api/v1/workbench/plugins/skill%3Atdd', { enabled: false }), params('pluginId', 'skill:tdd')))).toMatchObject({ status: 200, body: { result: { plugin: { enabled: false } } } })
    expect(seen.at(-1)?.url).toBe('/workbench/plugins/skill%3Atdd')
    expect((await json(await patchPlugin(req('PATCH', '/api/v1/workbench/plugins/tdd', { enabled: false }), params('pluginId', 'tdd')))).status).toBe(400)
    expect((await json(await uninstallPlugin(req('DELETE', '/api/v1/workbench/plugins/skill%3Atdd'), params('pluginId', 'skill:tdd')))).body.result).toEqual({ deleted: true, id: 'skill:tdd' })
  })
  it('passes an agent\'s box spec on as loop-engine built it, and refuses one that would carry a key', async () => {
    reply = () => ({ status: 200, body: BOX })
    const r = await json(await boxSpec(req('GET', '/api/v1/workbench/agents/builder/box-spec', undefined, { cookie: VIEWER }), params('agentId', 'builder')))
    expect(r.status).toBe(200)
    const spec = r.body.result
    expect([spec.target_status, spec.readiness.label, spec.vnc.vncProfile]).toEqual(['manifest_ready_manual_apply', 'Manifest ready · c1', 'opt-in-sidecar-required'])
    // The YAML is the same two manifests as the JSON.
    expect(parseAllDocuments(spec.manifest_yaml).map((d) => d.toJSON())).toEqual(Object.values(spec.manifests))
    expect(spec.checklist.find((c: { id: string }) => c.id === 'image_pinned_by_digest').ok).toBe(false)
    expect(boxSpecOut({ ...BOX, manifest_yaml: BOX.manifest_yaml + `# ${RAW_KEY}\n` })).toBeNull()
    expect(boxSpecOut({ ...BOX, vnc: { ...BOX.vnc, exposed: true } })).toBeNull()
    expect(boxSpecOut({ ...BOX, manifests: { ...BOX.manifests, job: { ...BOX.manifests.job, env: [{ valueFrom: { secretKeyRef: {} } }] } } })).toBeNull()
    expect(seen.at(-1)?.url).toBe('/workbench/agents/builder/box-spec')
  })
  it('loadWorkbench reads the connectors and the marketplace only when asked', async () => {
    reply = (s) => ({ status: 200, body: s.url === '/workbench/connectors' ? { connectors: [CONNECTOR], count: 1 } : s.url === '/workbench/marketplace' ? liveMarket()
      : s.url === '/workbench/usage' ? { day_start: AT, as_of: AT, calls: 0, tokens_in: 0, tokens_out: 0, tokens_total: 0, priced_calls: 0, unpriced_calls: 0, cost_usd: null, principals: 0, by_principal: [] }
        : { [s.url.split('/')[2]]: [], count: 0 } })
    const plain = await loadWorkbench(() => ADMIN)
    expect(seen.map((s) => s.url).sort()).toEqual(['/workbench/agents', '/workbench/models', '/workbench/providers', '/workbench/usage'])
    expect('connectors' in plain).toBe(false)
    seen = []
    const full = await loadWorkbench(() => ADMIN, {}, ['connectors', 'marketplace'])
    expect(full.connectors?.[0].id).toBe('proxmox')
    expect(full.marketplace?.installed).toBe(3)
  })
})

const view = (over: Partial<WorkbenchView> = {}): WorkbenchView => ({
  state: 'on', canWrite: true, agents: [AGENT], providers: [], models: [], usage: null, connectors: [CONNECTOR], marketplace: liveMarket(), notes: {}, ...over,
})
const connect = (v: WorkbenchView, tab: 'connectors' | 'marketplace') => renderToStaticMarkup(createElement(ConnectClient, { view: v, initialTab: tab }))
const studio = (v: WorkbenchView, tab: 'skills' | 'box') => renderToStaticMarkup(createElement(AgentsStudioClient, { view: v, sheets: [], sheetsNote: null, initialTab: tab }))

describe('/connect and /agents show the capabilities (spec 0042)', () => {
  it('MCP & Connectors lists the saved systems live with their status, key reference and secret status, and the templates not yet used', () => {
    const html = connect(view(), 'connectors')
    expect(html).toContain('<b>Proxmox VE</b><small>Proxmox · proxmox</small>')
    expect(html).toContain('<span class="wb-pill ps-auth_required"')
    expect(html).toContain('<dd title="https://pve.example.com:8006">pve.example.com:8006</dd>')
    expect(html).toContain('<code>openbao:c1/connectors/proxmox</code><span class="wb-hintkey">••••7Q2f</span>')
    expect(html).toContain('>Key mounted</span>')
    expect(html).toContain('<dd>Approval-gated</dd>')
    expect(html).toMatch(/>Connect System<\/button>/)
    for (const t of ['Grafana', 'OPNsense', 'Keycloak', 'Obsidian', 'Azure OpenTofu']) expect(html).toContain(`<b>${t}</b>`)
    expect(html).not.toContain('Planned seam')
    const ro = connect(view({ canWrite: false }), 'connectors')
    expect(ro).toMatch(/disabled="" title="Read-only[^"]*"><svg[^>]*>.*?<\/svg>Connect System/)
    expect(connect({ ...view(), state: 'off', canWrite: false, connectors: null, marketplace: null }, 'connectors')).toContain('Not connected: saved systems are read from loop-engine')
  })
  it('Marketplace & Skills shows all 44 pinned skills and the plugins, with installed switches, sha256 and Assign to agent', () => {
    const html = connect(view(), 'marketplace')
    expect(html).toContain('jonhill90/skills @ <code>dc7989d</code>')
    expect(html.match(/class="wb-mk[ "]/g)?.length).toBe(47)
    expect(html).toContain('role="switch" aria-checked="true" aria-label="Disable skill:tdd"')
    expect(html).toContain('role="switch" aria-checked="false" aria-label="Enable skill:spec"')
    expect(html).toMatch(/sha256 [0-9a-f]{12}…/)
    expect(html).toContain('>Assign to agent</button>')
    expect(html).toContain('>unpinned</span>')
    expect(html.match(/>Install<\/button>/g)?.length).toBe(44)
    const off = connect({ ...view(), state: 'off', canWrite: false, connectors: null, marketplace: null }, 'marketplace')
    expect(off).toContain('This is the pinned catalog bundled with the app')
    expect(off.match(/class="wb-mk[ "]/g)?.length).toBe(47)
    expect(off).not.toContain('role="switch"')
  })
  it('the Skills tab badges pinned skills and warns of a saved slug the catalog does not have', () => {
    const html = studio(view(), 'skills')
    expect(html).toContain('pinned @ <code>dc7989d</code>')
    expect(html.match(/class="wb-sk-pin"/g)?.length).toBe(44)
    expect(html).toContain('<span class="wb-unv-l">unverified slug</span> git-worktree')
    expect(html).not.toContain('unverified slug</span> tdd')
    expect(() => checkAgent({ skills: SKILLS.map((s) => s.slug) }, 'builder')).not.toThrow()
  })
  it('the Box tab keeps its controls and has the manifest card, which it fills from box-spec in the browser', () => {
    const html = studio(view(), 'box')
    expect(html).toContain('role="radio" aria-checked="true" class="wb-tgt"><b>c1</b>')
    expect(html).toContain('K8s Job &amp; NetworkPolicy Spec')
    expect(html).toContain('Building the manifest…')
  })
})
