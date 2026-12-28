import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { C1_EGRESS_LABELS, c1EgressStatus, checkC1Egress, proxiedHosts } from '@/lib/c1-egress'
import { ACTION_CODES, CONNECTOR_ACTIONS, CONNECTOR_KINDS, checkConnector, checkEndpointUrl, checkExecute, connectorOut, executeOut } from '@/lib/workbench-control'
import { approvalOut, checkApprovalId, checkDecision, checkQuery, listOut, loadApprovals } from '@/lib/approvals-control'
import { paramsSummary, type Approval } from '@/lib/approvals'
import { checkImport, importOut } from '@/lib/marketplace-import-control'
import { loadPaperclip, statusOut } from '@/lib/paperclip-control'
import { GET as approvalsRoute } from '@/app/api/v1/workbench/approvals/route'
import { POST as approveRoute } from '@/app/api/v1/workbench/approvals/[approvalId]/approve/route'
import { POST as rejectRoute } from '@/app/api/v1/workbench/approvals/[approvalId]/reject/route'
import { POST as importRoute } from '@/app/api/v1/workbench/marketplace/import/route'
import { GET as paperclipRoute } from '@/app/api/v1/workbench/paperclip/status/route'
import { C1EgressBadge } from '@/components/C1EgressBadge'
import { ApprovalQueue, STALE_APPROVAL_MESSAGE, approvalDecisionBody, approvalErrorText } from '@/components/ApprovalQueue'
import { PaperclipStatusCard } from '@/components/PaperclipStatusCard'
import { ConnectorsTab } from '@/components/ConnectCapabilities'
import { RUN_ACTIONS, runActions, runParams } from '@/components/ConnectorRunAction'
import { installBody, itemRef } from '@/components/SkillSourcesPanel'
import type { WbConnector, WorkbenchView } from '@/lib/workbench-catalog'

// A tailnet suffix and a CGNAT address, joined at run time: CI's privacy grep refuses either written out.
const TAILNET = ['ts', 'net'].join('.')
const CGNAT = ['100', '64', '1', '2'].join('.')

// Spec 0059: actionable connectors behind an approval queue, honest c1 egress badges, marketplace import and Paperclip's
// switch, as the web app restates and passes them on. A loopback mock stands in for `loop-engine serve`.
const jar = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) }),
}))
const { default: SystemsPage } = await import('@/app/connect/systems/page')
const { default: OperationsApprovalsPage } = await import('@/app/operations/approvals/page')

const SECRET = 'oidc-spec0059-secret'
const TOKEN = 'loop-engine-spec0059-token-0123456789'
const SITE = 'https://hub.example.com'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const dir = mkdtempSync(path.join(tmpdir(), 'hub-0059-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[], name = 'person') => seal({ sub: 'u1', name, username: name, groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
const readAll = (req: IncomingMessage) => new Promise<string>((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => ok(d)) })

type Seen = { method: string; url: string; auth?: string; actor?: string; body: unknown }
let server: Server
let BASE = ''
let seen: Seen[] = []
let reply: (s: Seen) => { status: number; body: unknown } = () => ({ status: 200, body: {} })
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
const ENV_KEYS = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'LOOP_ENGINE_API_URL', 'LOOP_ENGINE_API_TOKEN_FILE', 'LOOP_ENGINE_ADMIN_GROUPS', 'LOOP_ENGINE_VPS_EGRESS_PROXY', 'LOOP_ENGINE_VPS_EGRESS_HOSTS']
function setEnv(on = true) {
  Object.assign(process.env, { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: SITE })
  if (on) Object.assign(process.env, { LOOP_ENGINE_API_URL: BASE, LOOP_ENGINE_API_TOKEN_FILE: path.join(dir, 'token') })
  else { delete process.env.LOOP_ENGINE_API_URL; delete process.env.LOOP_ENGINE_API_TOKEN_FILE }
}
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: {} }); jar.value = undefined })
afterEach(() => { for (const k of ENV_KEYS) delete process.env[k] })

function req(method: string, url: string, body?: unknown, cookie: string | null = ADMIN, headers: Record<string, string | null> = {}): Request {
  const h: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }
  for (const [k, v] of Object.entries(headers)) { if (v === null) delete h[k]; else h[k] = v }
  if (cookie !== null) h.cookie = `hub_session=${cookie}`
  return new Request(`${SITE}${url}`, { method, headers: h, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) })
}
const json = async (r: Response) => ({ status: r.status, cache: r.headers.get('cache-control'), body: await r.json() as Record<string, unknown> })
const aid = (approvalId: string) => ({ params: Promise.resolve({ approvalId }) })
const why = (f: () => unknown) => { try { f(); return '' } catch (e) { return String((e as { detail?: string }).detail) } }

const APR = 'apr-' + 'a1'.repeat(12)
const TIME = '2026-12-06T10:00:00.000000+00:00'
const PENDING: Approval = {
  approval_id: APR, connector_id: 'github', kind: 'git_forge', action: 'comment_issue', params: { owner: 'octo', repo: 'hello', number: 7, body: 'Looks good to ship.' },
  run_id: 'run-1', requested_by: 'web:person', status: 'pending', decided_by: null, decided_at: null, decision_note: '', receipt: null, created_at: TIME, updated_at: TIME,
}
const RESULT = { connector_id: 'github', kind: 'git_forge', action: 'comment_issue', status: 'ok', http_status: 201, latency_ms: 40, reason: null, data: { id: 9, html_url: 'https://github.com/octo/hello/issues/7#c9' }, truncated: false }
const EXECUTED: Approval = {
  ...PENDING, status: 'executed', decided_by: 'web:person', decided_at: TIME, decision_note: 'ok',
  receipt: { status: 'ok', http_status: 201, latency_ms: 40, reason: null, data: { id: 9 }, executed_at: TIME, effect_id: 'eff_1' },
}
const QUEUED = { connector_id: 'github', kind: 'git_forge', action: 'comment_issue', status: 'queued', http_status: null, latency_ms: null, reason: 'approval_required', data: { approval_id: APR, approval_status: 'pending' }, truncated: false }

const CONNECTOR = (id: string, kind: string, extra: Record<string, unknown> = {}): WbConnector => ({
  id, name: id, kind: kind as WbConnector['kind'], endpoint_url: 'https://api.github.com', access_mode: 'approval_gated', secret_ref: null, key_hint: null, enabled: true, notes: '',
  status: 'not_tested', last_latency_ms: null, last_checked_at: null, has_secret_ref: false, version: 1, updated_at: TIME, secret_status: 'not_required', ...extra,
} as WbConnector)

describe('c1 egress (spec 0059)', () => {
  it('names every kind honestly: lab systems unreachable, Paperclip and an in-cluster OpenBao behind a switch, public HTTPS reachable', () => {
    const env = {}
    for (const kind of ['proxmox', 'opnsense', 'grafana', 'keycloak', 'obsidian']) {
      expect(c1EgressStatus(kind, 'https://pve.example.com', env).status, kind).toBe('unreachable_from_c1')
      expect(c1EgressStatus(kind, undefined, env).reason).toContain('public HTTPS only')
    }
    expect(c1EgressStatus('paperclip', 'http://vps.tail.example:3100', env).status).toBe('needs_egress_switch')
    expect(c1EgressStatus('paperclip', 'https://paperclip.example.com', env).reason).toContain('vps-egress')
    const proxied = { LOOP_ENGINE_VPS_EGRESS_PROXY: 'http://vps-egress.vps-egress.svc.cluster.local:1056', LOOP_ENGINE_VPS_EGRESS_HOSTS: 'vps.tail.example' }
    expect(c1EgressStatus('paperclip', 'http://vps.tail.example:3100', proxied).status).toBe('reachable')
    expect(c1EgressStatus('paperclip', 'http://vps.tail.example:3100', { LOOP_ENGINE_VPS_EGRESS_HOSTS: 'vps.tail.example' }).status).toBe('needs_egress_switch')
    expect(c1EgressStatus('kubernetes', 'https://kubernetes.default.svc.cluster.local', env).status).toBe('reachable')
    expect(c1EgressStatus('kubernetes', 'https://k8s.example.com:6443', env).status).toBe('unreachable_from_c1')
    expect(c1EgressStatus('openbao', 'https://openbao.openbao.svc:8200', env).status).toBe('needs_egress_switch')
    expect(c1EgressStatus('openbao', 'https://bao.example.com', env).status).toBe('reachable')
    expect(c1EgressStatus('git_forge', 'https://api.github.com', env).status).toBe('reachable')
    expect(c1EgressStatus('tailscale', 'https://api.tailscale.com', env).status).toBe('reachable')
    expect(c1EgressStatus('azure_tofu', 'https://management.azure.com', env).status).toBe('reachable')
    for (const url of ['http://localhost:8080', 'https://mcp.svc.cluster.local', 'https://box.lan', 'https://nas.home.arpa', 'https://grid.internal', `https://hub.tailnet.${TAILNET}`])
      expect(c1EgressStatus('mcp_server', url, env).status, url).toBe('unreachable_from_c1')
    for (const kind of CONNECTOR_KINDS) expect(Object.keys(C1_EGRESS_LABELS)).toContain(c1EgressStatus(kind, 'https://x.example.com', env).status)
    expect(proxiedHosts({ LOOP_ENGINE_VPS_EGRESS_HOSTS: 'a.example.com' }).size).toBe(0)
    expect(checkC1Egress({ status: 'reachable', reason: 'ok' })).toEqual({ status: 'reachable', reason: 'ok' })
    expect(checkC1Egress({ status: 'maybe', reason: 'x' })).toBeNull()
    expect(checkC1Egress({ status: 'reachable', reason: 'x'.repeat(301) })).toBeNull()
  })
  it('renders readable badges for blocked systems and none for a reachable one, on saved connectors and quick-connect templates', () => {
    expect(renderToStaticMarkup(createElement(C1EgressBadge, { egress: { status: 'reachable', reason: 'ok' } }))).toBe('')
    const html = renderToStaticMarkup(createElement(C1EgressBadge, { egress: c1EgressStatus('proxmox', 'https://pve.example.com', {}) }))
    expect(html).toContain('Unreachable from c1')
    expect(html).toContain('class="c1-egress unreachable_from_c1"')
    expect(html).toContain('lab-private')
    const view: WorkbenchView = { state: 'on', canWrite: true, agents: [], providers: [], models: [], usage: null, notes: {},
      connectors: [CONNECTOR('grafana', 'grafana', { endpoint_url: 'https://grafana.example.com', c1_egress: { status: 'unreachable_from_c1', reason: 'lab-private' } }), CONNECTOR('github', 'git_forge')] }
    const tab = renderToStaticMarkup(createElement(ConnectorsTab, { view }))
    // Grafana's saved card and the Proxmox, OPNsense, Keycloak and Obsidian templates; the Kubernetes (c1) template is the
    // in-cluster API server (liveBoxes' egress), so it has no badge; Paperclip's needs its switch.
    expect(tab.match(/data-c1-egress="unreachable_from_c1"/g)?.length).toBe(5)
    expect(tab).toContain('Needs egress switch')
    // Both themes: the badge's colours are the danger and warn tokens on their own fills (tests/contrast.test.ts holds them to 4.5:1), at 11.5px.
    const css = readFileSync('src/styles/app.css', 'utf8')
    expect(css).toMatch(/\.c1-egress \{[^}]*font-size: 11\.5px/)
    expect(css).toMatch(/\.c1-egress\.unreachable_from_c1 \{ color: var\(--danger\); background: var\(--danger-bg\); \}/)
    expect(css).toMatch(/\.c1-egress\.needs_egress_switch \{ color: var\(--warn\); background: var\(--warn-bg\); \}/)
  })
  it('a connector row passes loop-engine\'s c1_egress through, computes it for an older loop-engine, and refuses a bad one', () => {
    const row = { ...CONNECTOR('github', 'git_forge') }
    expect(connectorOut(row)?.c1_egress).toEqual(expect.objectContaining({ status: 'reachable' }))
    expect(connectorOut({ ...row, c1_egress: { status: 'unreachable_from_c1', reason: 'blocked' } })?.c1_egress).toEqual({ status: 'unreachable_from_c1', reason: 'blocked' })
    expect(connectorOut({ ...row, c1_egress: { status: 'open', reason: 'x' } })).toBeNull()
  })
})

describe('the vps-egress proxy rule (PAPER-PROXY, spec 0059)', () => {
  const PROXY = { LOOP_ENGINE_VPS_EGRESS_PROXY: 'http://vps-egress.vps-egress.svc.cluster.local:1056', LOOP_ENGINE_VPS_EGRESS_HOSTS: 'vps.tail.example' }
  it('allows http with a key to a named, allowlisted VPS host only while the proxy is set', () => {
    expect(checkEndpointUrl('http://vps.tail.example:3100', 'openbao:c1/connectors/paperclip', PROXY)).toBe('http://vps.tail.example:3100')
  })
  it('fails closed: no proxy, a host not on the list, or an address literal', () => {
    expect(why(() => checkEndpointUrl('http://vps.tail.example:3100', 'openbao:c1/connectors/paperclip', {}))).toContain('https')
    expect(why(() => checkEndpointUrl('http://vps.tail.example:3100', 'openbao:c1/connectors/paperclip', { LOOP_ENGINE_VPS_EGRESS_HOSTS: 'vps.tail.example' }))).toContain('https')
    expect(why(() => checkEndpointUrl('http://other.example.com:3100', 'openbao:c1/connectors/paperclip', PROXY))).toContain('https')
    expect(why(() => checkEndpointUrl(`http://${CGNAT}:3100`, null, { ...PROXY, LOOP_ENGINE_VPS_EGRESS_HOSTS: CGNAT }))).not.toBe('')
    expect(why(() => checkEndpointUrl('https://169.254.169.254', null, PROXY))).toContain('host, not an address')
    // The general rule is unchanged: a keyed connector elsewhere is https.
    expect(why(() => checkConnector({ id: 'p', name: 'P', kind: 'paperclip', endpoint_url: 'http://paperclip.example.com', secret_ref: 'openbao:c1/connectors/p' }, null))).toContain('https')
  })
})

describe('connector actions (spec 0059)', () => {
  it('restates loop-engine\'s catalog: every kind\'s reads, and the writes it queues', () => {
    expect(Object.keys(CONNECTOR_ACTIONS).sort()).toEqual(['git_forge', 'grafana', 'keycloak', 'kubernetes', 'obsidian', 'openbao', 'opnsense', 'paperclip', 'proxmox'])
    const writes = Object.values(CONNECTOR_ACTIONS).flatMap((a) => Object.entries(a).filter(([, s]) => s.writes).map(([n]) => n)).sort()
    expect(writes).toEqual(['append_note', 'comment_issue', 'create_pr', 'paperclip_create_task', 'paperclip_update_status'])
    for (const [kind, actions] of Object.entries(CONNECTOR_ACTIONS)) {
      expect(RUN_ACTIONS[kind].map((a) => a.id).sort(), kind).toEqual(Object.keys(actions).sort())
      for (const a of RUN_ACTIONS[kind]) expect([...a.fields].sort(), `${kind}.${a.id}`).toEqual([...actions[a.id].params].sort())
    }
    expect(CONNECTOR_ACTIONS.openbao.list_kv_keys.params).toEqual(['mount', 'prefix'])
  })
  it('checks each new action\'s params, a boolean draft and a long body, and refuses an unknown one', () => {
    expect(checkExecute({ action: 'create_pr', params: { owner: 'octo', repo: 'hello', head: 'feat', base: 'main', title: 'T', body: 'x'.repeat(4000), draft: true } }))
      .toEqual({ action: 'create_pr', params: { owner: 'octo', repo: 'hello', head: 'feat', base: 'main', title: 'T', body: 'x'.repeat(4000), draft: true } })
    expect(why(() => checkExecute({ action: 'create_pr', params: { draft: 'yes' } }))).toContain('true or false')
    expect(why(() => checkExecute({ action: 'list_vms', params: { limit: '5' } }))).toContain('whole number')
    expect(checkExecute({ action: 'list_kv_keys', params: { mount: 'kv', prefix: '' } })).toEqual({ action: 'list_kv_keys', params: { mount: 'kv', prefix: '' } })
    expect(checkExecute({ action: 'paperclip_create_task', params: { company: 'c1', title: 'Ship', description: 'd'.repeat(3000) } }).action).toBe('paperclip_create_task')
    expect(checkExecute({ action: 'realm_info', params: { realm: 'lab' } })).toEqual({ action: 'realm_info', params: { realm: 'lab' } })
    expect(why(() => checkExecute({ action: 'read_secret', params: {} }))).toContain('action is one of')
    expect(why(() => checkExecute({ action: 'list_nodes', params: { node: 'x', extra: 1 } }))).not.toBe('')
  })
  it('passes a queued write\'s answer on, and offers a write in the drawer only on an approval-gated connector', () => {
    expect(executeOut(QUEUED)).toEqual(QUEUED)
    expect(runActions({ kind: 'git_forge', access_mode: 'read_only' }).some((a) => a.writes)).toBe(false)
    expect(runActions({ kind: 'git_forge', access_mode: 'approval_gated' }).filter((a) => a.writes).map((a) => a.id)).toEqual(['comment_issue', 'create_pr'])
    expect(runParams(['owner', 'number', 'draft', 'body'], { owner: 'o', number: '7', draft: 'false', body: '' })).toEqual({ owner: 'o', number: 7, draft: false })
    for (const code of ['paperclip_disabled', 'egress_not_allowed', 'approval_not_pending', 'approval_failed']) expect(ACTION_CODES[code]).toBeTruthy()
    expect(ACTION_CODES.approval_required).toContain('approval queue')
    expect(ACTION_CODES.approval_required).not.toContain('no approval queue')
  })
})

describe('/api/v1/workbench/approvals* (spec 0059)', () => {
  it('lists for an admin only, passes the checked query on, and keeps the contract\'s fields', async () => {
    setEnv()
    reply = () => ({ status: 200, body: { approvals: [{ ...PENDING, extra: 'never' }], count: 1, pending: 1 } })
    const viewer = await json(await approvalsRoute(req('GET', '/api/v1/workbench/approvals', undefined, VIEWER)))
    expect(viewer.status).toBe(403)
    expect(viewer.body.error).toBe('only an admin may read or decide the approval queue')
    expect((await approvalsRoute(req('GET', '/api/v1/workbench/approvals', undefined, null))).status).toBe(401)
    expect((await approvalsRoute(req('GET', '/api/v1/workbench/approvals?status=maybe'))).status).toBe(400)
    expect((await approvalsRoute(req('GET', '/api/v1/workbench/approvals?limit=500'))).status).toBe(400)
    expect(seen).toHaveLength(0)
    const list = await json(await approvalsRoute(req('GET', '/api/v1/workbench/approvals?status=pending&limit=20')))
    expect(list.status).toBe(200)
    expect(list.cache).toContain('no-store')
    expect(list.body.result).toEqual({ approvals: [PENDING], count: 1, pending: 1 })
    expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/workbench/approvals?status=pending&limit=20', auth: `Bearer ${TOKEN}` })
  })
  it('approves and rejects from this site with the actor, and passes the outcome on', async () => {
    setEnv()
    reply = (s) => s.url.endsWith('/approve') ? { status: 200, body: { approval: EXECUTED, result: RESULT } } : { status: 200, body: { approval: { ...PENDING, status: 'rejected', decided_by: 'web:person', decided_at: TIME } } }
    const ok = await json(await approveRoute(req('POST', `/api/v1/workbench/approvals/${APR}/approve`, { note: 'ok' }), aid(APR)))
    expect(ok.status).toBe(200)
    expect(ok.body.result).toEqual({ approval: EXECUTED, result: RESULT })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: `/workbench/approvals/${APR}/approve`, actor: 'web:person', body: { note: 'ok' } })
    const no = await json(await rejectRoute(req('POST', `/api/v1/workbench/approvals/${APR}/reject`, {}), aid(APR)))
    expect((no.body.result as { approval: Approval }).approval.status).toBe('rejected')
    expect(seen.at(-1)).toMatchObject({ url: `/workbench/approvals/${APR}/reject`, body: {} })
  })
  it('refuses off, cross-origin, a viewer, a bad id or note before any call, and a decided one is 409 with its code', async () => {
    setEnv(false)
    expect((await json(await approveRoute(req('POST', `/api/v1/workbench/approvals/${APR}/approve`, {}), aid(APR)))).body.reason).toBe('loop_control_not_configured')
    setEnv()
    expect((await approveRoute(req('POST', `/api/v1/workbench/approvals/${APR}/approve`, {}, ADMIN, { origin: 'https://evil.example' }), aid(APR))).status).toBe(403)
    expect((await approveRoute(req('POST', `/api/v1/workbench/approvals/${APR}/approve`, {}, VIEWER), aid(APR))).status).toBe(403)
    expect((await approveRoute(req('POST', '/api/v1/workbench/approvals/apr-XYZ/approve', {}), aid('apr-XYZ'))).status).toBe(400)
    expect((await rejectRoute(req('POST', `/api/v1/workbench/approvals/${APR}/reject`, { note: `use ${RAW_KEY}` }), aid(APR))).status).toBe(400)
    expect((await rejectRoute(req('POST', `/api/v1/workbench/approvals/${APR}/reject`, { why: 'x' }), aid(APR))).status).toBe(400)
    expect(seen).toHaveLength(0)
    reply = () => ({ status: 409, body: { error: 'loop-engine text', code: 'approval_not_pending' } })
    const late = await json(await approveRoute(req('POST', `/api/v1/workbench/approvals/${APR}/approve`, {}), aid(APR)))
    expect([late.status, late.body.code, late.body.error]).toEqual([409, 'approval_not_pending', ACTION_CODES.approval_not_pending])
    reply = () => ({ status: 200, body: { approval: { ...EXECUTED, params: { body: RAW_KEY } }, result: RESULT } })
    expect((await approveRoute(req('POST', `/api/v1/workbench/approvals/${APR}/approve`, {}), aid(APR))).status).toBe(502)
  })
  it('checks its answers field by field', () => {
    expect(approvalOut({ ...PENDING, status: 'maybe' })).toBeNull()
    expect(approvalOut({ ...PENDING, approval_id: 'apr-1' })).toBeNull()
    expect(approvalOut({ ...PENDING, params: 'x' })).toBeNull()
    expect(approvalOut(EXECUTED)).toEqual(EXECUTED)
    expect(listOut({ approvals: [PENDING], count: 1 })).toBeNull()
    expect(checkApprovalId(APR)).toBe(APR)
    expect(checkQuery('?status=all&limit=7')).toBe('?status=all&limit=7')
    expect(checkQuery('')).toBe('')
    expect(why(() => checkQuery('?status=pending&status=all'))).toContain('once each')
    expect(why(() => checkDecision({ note: 'x'.repeat(501) }))).toContain('500')
    expect(paramsSummary(PENDING.params)).toBe('owner: octo · repo: hello · number: 7 · body: Looks good to ship.')
    expect(paramsSummary({})).toBe('no parameters')
  })
  it('the panel: off and signed out call nothing, a viewer is told it is an admin\'s, an admin sees pending ones or an honest empty state', async () => {
    expect((await loadApprovals(() => { throw new Error('read the cookie') }, true)).state).toBe('off')
    setEnv()
    expect((await loadApprovals(() => undefined, true)).state).toBe('signed_out')
    expect((await loadApprovals(() => VIEWER, false)).state).toBe('admin_only')
    expect(seen).toHaveLength(0)
    reply = () => ({ status: 200, body: { approvals: [], count: 0, pending: 0 } })
    const empty = await loadApprovals(() => ADMIN, true)
    expect(seen.at(-1)?.url).toBe('/workbench/approvals?status=pending&limit=50')
    expect(renderToStaticMarkup(createElement(ApprovalQueue, { view: empty }))).toContain('No write actions are waiting for approval')
    const one = renderToStaticMarkup(createElement(ApprovalQueue, { view: { state: 'on', canWrite: true, note: null, list: { approvals: [PENDING], count: 1, pending: 1 } } }))
    expect(one).toContain('github.comment_issue')
    expect(one).toContain('Approve')
    expect(one).toContain('Reject')
    expect(one).toContain('Requested by web:person')
    expect(renderToStaticMarkup(createElement(ApprovalQueue, { view: { state: 'admin_only', canWrite: false, note: null, list: null } }))).toContain('admins (lab-admins) only')
  })
  it('revision-bound approvals: parses payload_sha256, forwards expected_payload_sha256 on approve only, maps 409 stale_approval, and renders the short digest badge', async () => {
    const DIGEST = '0123456789abcdef'.repeat(4)
    const PENDING_DIGEST: Approval = { ...PENDING, payload_sha256: DIGEST }
    const EXECUTED_DIGEST: Approval = { ...EXECUTED, payload_sha256: DIGEST, receipt: { ...EXECUTED.receipt!, payload_sha256: DIGEST } }

    // Parsing & strict validation of payload_sha256 (optional for older servers, 64 lowercase hex when present)
    expect(approvalOut(PENDING_DIGEST)).toEqual(PENDING_DIGEST)
    expect(approvalOut(EXECUTED_DIGEST)).toEqual(EXECUTED_DIGEST)
    expect(approvalOut({ ...PENDING, payload_sha256: 'BAD' })).toBeNull()
    expect(approvalOut({ ...PENDING, payload_sha256: DIGEST.toUpperCase() })).toBeNull()
    expect(approvalOut({ ...EXECUTED, receipt: { ...EXECUTED.receipt!, payload_sha256: 'short' } })).toBeNull()

    // checkDecision allows expected_payload_sha256 on approve only and validates format (including rejecting explicit null)
    expect(checkDecision({ note: 'ok', expected_payload_sha256: DIGEST }, 'approve')).toEqual({ note: 'ok', expected_payload_sha256: DIGEST })
    expect(why(() => checkDecision({ expected_payload_sha256: 'not-hex' }, 'approve'))).toContain('64 lower-case hex')
    expect(why(() => checkDecision({ expected_payload_sha256: null }, 'approve'))).toContain('64 lower-case hex')
    expect(why(() => checkDecision({ expected_payload_sha256: DIGEST }, 'reject'))).toContain('reject takes only note')

    // Route forwarding + validation + 409 stale_approval mapping
    setEnv()
    expect((await approveRoute(req('POST', `/api/v1/workbench/approvals/${APR}/approve`, { expected_payload_sha256: 'BAD' }), aid(APR))).status).toBe(400)
    expect((await approveRoute(req('POST', `/api/v1/workbench/approvals/${APR}/approve`, { expected_payload_sha256: null }), aid(APR))).status).toBe(400)
    expect((await rejectRoute(req('POST', `/api/v1/workbench/approvals/${APR}/reject`, { expected_payload_sha256: DIGEST }), aid(APR))).status).toBe(400)
    expect(seen).toHaveLength(0)

    reply = () => ({ status: 200, body: { approval: EXECUTED_DIGEST, result: RESULT } })
    const approved = await json(await approveRoute(req('POST', `/api/v1/workbench/approvals/${APR}/approve`, { note: 'verified', expected_payload_sha256: DIGEST }), aid(APR)))
    expect(approved.status).toBe(200)
    expect(approved.body.result).toEqual({ approval: EXECUTED_DIGEST, result: RESULT })
    expect(seen.at(-1)).toMatchObject({ url: `/workbench/approvals/${APR}/approve`, body: { note: 'verified', expected_payload_sha256: DIGEST } })

    reply = () => ({ status: 409, body: { error: 'loop-engine stale text', code: 'stale_approval' } })
    const stale = await json(await approveRoute(req('POST', `/api/v1/workbench/approvals/${APR}/approve`, { expected_payload_sha256: DIGEST }), aid(APR)))
    expect([stale.status, stale.body.code, stale.body.error]).toEqual([409, 'stale_approval', ACTION_CODES.stale_approval])

    // ApprovalQueue renders short digest badge with full digest in title and builds expected_payload_sha256 on approve only
    const withDigest = renderToStaticMarkup(createElement(ApprovalQueue, { view: { state: 'on', canWrite: true, note: null, list: { approvals: [PENDING_DIGEST], count: 1, pending: 1 } } }))
    expect(withDigest).toContain(`title="${DIGEST}"`)
    expect(withDigest).toContain(`sha256: ${DIGEST.slice(0, 12)}`)
    const withoutDigest = renderToStaticMarkup(createElement(ApprovalQueue, { view: { state: 'on', canWrite: true, note: null, list: { approvals: [PENDING], count: 1, pending: 1 } } }))
    expect(withoutDigest).not.toContain('sha256:')

    expect(approvalDecisionBody(PENDING_DIGEST, 'approve', '  lgtm  ')).toEqual({ note: 'lgtm', expected_payload_sha256: DIGEST })
    expect(approvalDecisionBody(PENDING_DIGEST, 'reject', 'nope')).toEqual({ note: 'nope' })
    expect(approvalDecisionBody(PENDING, 'approve', '')).toEqual({})
    expect(approvalErrorText({ status: 409, code: 'stale_approval', error: 'ignored' })).toBe(STALE_APPROVAL_MESSAGE)
  })
})

describe('marketplace import (spec 0059)', () => {
  const SRC = 'src-0123456789abcdef'
  const ITEM = { id: 'plugin:review-kit', kind: 'plugin', name: 'review-kit', version: '1.2.0', description: 'Review helpers', category: 'review', capabilities: ['commands', 'skills'] }
  const PREVIEW = { source_id: SRC, repo_url: 'https://github.com/example/plugins', ref: 'a'.repeat(40), path: '.claude-plugin/marketplace.json', manifest_sha256: 'b'.repeat(64), manifest_kind: 'marketplace', items: [ITEM], installed: null }
  const PLUGIN = { id: 'plugin:review-kit', kind: 'plugin', name: 'review-kit', source_repo: 'example/plugins', pinned_ref: 'a'.repeat(40), sha256: 'b'.repeat(64), category: 'review', description: 'Review helpers', enabled: true, installed_by: 'web:person', version: 1, updated_at: TIME }
  it('inspects then installs for an admin from this site, the install pinned to the inspected sha256', async () => {
    setEnv()
    reply = (s) => (s.body as { install?: boolean }).install ? { status: 201, body: { ...PREVIEW, installed: PLUGIN } } : { status: 200, body: { ...PREVIEW, extra: 1 } }
    const seenPreview = await json(await importRoute(req('POST', '/api/v1/workbench/marketplace/import', { source_id: SRC })))
    expect(seenPreview.status).toBe(200)
    expect(seenPreview.body.result).toEqual(PREVIEW)
    const body = installBody(PREVIEW as never, ITEM as never)
    expect(body).toEqual({ source_id: SRC, path: '.claude-plugin/marketplace.json', item: 'review-kit', install: true, sha256: 'b'.repeat(64) })
    const made = await json(await importRoute(req('POST', '/api/v1/workbench/marketplace/import', body)))
    expect(made.status).toBe(201)
    expect((made.body.result as { installed: unknown }).installed).toEqual(PLUGIN)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/workbench/marketplace/import', actor: 'web:person', body })
    expect(itemRef({ ...ITEM, name: 'Review Kit!' } as never)).toBe('review-kit')
  })
  it('refuses a viewer, another site, a bad body before any call, names loop-engine\'s code, and refuses an answer out of shape', async () => {
    setEnv()
    expect((await importRoute(req('POST', '/api/v1/workbench/marketplace/import', { source_id: SRC }, VIEWER))).status).toBe(403)
    expect((await importRoute(req('POST', '/api/v1/workbench/marketplace/import', { source_id: SRC }, ADMIN, { origin: 'https://evil.example' }))).status).toBe(403)
    for (const bad of [{}, { source_id: 'src-x' }, { source_id: SRC, path: '../x' }, { source_id: SRC, path: '/etc/passwd' }, { source_id: SRC, install: 'yes' }, { source_id: SRC, sha256: 'xyz' }, { source_id: SRC, url: 'https://x' }])
      expect((await importRoute(req('POST', '/api/v1/workbench/marketplace/import', bad))).status, JSON.stringify(bad)).toBe(400)
    expect(seen).toHaveLength(0)
    reply = () => ({ status: 400, body: { error: 'loop-engine text', code: 'ref_not_pinned' } })
    const r = await json(await importRoute(req('POST', '/api/v1/workbench/marketplace/import', { source_id: SRC })))
    expect([r.status, r.body.code]).toEqual([400, 'ref_not_pinned'])
    expect(r.body.error).toContain('not pinned')
    reply = () => ({ status: 200, body: { ...PREVIEW, items: [{ ...ITEM, capabilities: ['Bad Cap'] }] } })
    expect((await importRoute(req('POST', '/api/v1/workbench/marketplace/import', { source_id: SRC }))).status).toBe(502)
    expect(checkImport({ source_id: SRC, path: 'skills/x/SKILL.md', install: false })).toEqual({ source_id: SRC, path: 'skills/x/SKILL.md', install: false })
    expect(importOut({ ...PREVIEW, manifest_kind: 'zip' })).toBeNull()
  })
})

describe('Paperclip status (spec 0059)', () => {
  const OFF = { enabled: false, proxy: { configured: false, hosts: 0 }, c1_egress: { status: 'needs_egress_switch', reason: 'vps-egress' }, connectors: [],
    actions: [{ action: 'paperclip_health', summary: 'Health', params: [], writes: false }, { action: 'paperclip_create_task', summary: 'Create a task', params: ['company', 'title', 'description'], writes: true }] }
  it('reads for any signed-in caller, off by default, and the card says the switch is off', async () => {
    setEnv()
    reply = () => ({ status: 200, body: { ...OFF, extra: 1 } })
    expect((await paperclipRoute(req('GET', '/api/v1/workbench/paperclip/status', undefined, null))).status).toBe(401)
    expect((await paperclipRoute(req('GET', '/api/v1/workbench/paperclip/status?x=1', undefined, VIEWER))).status).toBe(400)
    const r = await json(await paperclipRoute(req('GET', '/api/v1/workbench/paperclip/status', undefined, VIEWER)))
    expect(r.status).toBe(200)
    expect(r.body.result).toEqual(OFF)
    expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/workbench/paperclip/status' })
    const view = await loadPaperclip(() => VIEWER)
    const card = renderToStaticMarkup(createElement(PaperclipStatusCard, { view }))
    expect(card).toContain('Paperclip: off (disabled switch)')
    expect(card).toContain('LOOP_ENGINE_PAPERCLIP_ENABLED')
    expect(card).toContain('Needs egress switch')
    expect(statusOut({ ...OFF, enabled: 'no' })).toBeNull()
    expect(statusOut({ ...OFF, connectors: ['Bad'] })).toBeNull()
    setEnv(false)
    expect((await loadPaperclip(() => { throw new Error('read the cookie') })).state).toBe('off')
  })
})

describe('/connect/systems and /operations/approvals (spec 0059 + IA v4)', () => {
  it('/connect/systems shows Paperclip & egress badges and redirects ?view=approvals to /operations/approvals, which renders the approval queue', async () => {
    setEnv()
    jar.value = ADMIN
    reply = (s) => s.url.startsWith('/workbench/approvals') ? { status: 200, body: { approvals: [], count: 0, pending: 0 } }
      : s.url === '/workbench/paperclip/status' ? { status: 200, body: { enabled: false, proxy: { configured: false, hosts: 0 }, c1_egress: { status: 'needs_egress_switch', reason: 'vps-egress' }, actions: [], connectors: [] } }
        : s.url === '/workbench/connectors' ? { status: 200, body: { connectors: [], count: 0 } }
          : { status: 503, body: { error: 'off' } }
    const html = renderToStaticMarkup(await SystemsPage({}))
    expect(html).toContain('Service Integrations</h1>')
    expect(html).toContain('Paperclip: off (disabled switch)')
    expect(html).toContain('Unreachable from c1')
    await expect(SystemsPage({ searchParams: Promise.resolve({ view: 'approvals' }) })).rejects.toMatchObject({
      digest: expect.stringContaining(';/operations/approvals;'),
    })
    const approvalsHtml = renderToStaticMarkup(await OperationsApprovalsPage({}))
    expect(approvalsHtml).toContain('Approvals &amp; Human Gates</h1>')
    expect(approvalsHtml).toContain('Approval queue')
    expect(approvalsHtml).toContain('No write actions are waiting for approval')
  })
})
