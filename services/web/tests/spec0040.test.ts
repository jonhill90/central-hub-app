import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { CHAT_CODES } from '@/lib/workbench-chat'
import { graphList, startChoices, upstreamRequest } from '@/lib/loop-control'
import { DIAGNOSIS_OFF, diagnosticsOut, runDiagnostics } from '@/lib/run-diagnostics'
import { ACTOR_HEADER, PROVIDER_STATUSES, changeActor, checkKeyEndpoint, checkProvider, providerOut, workbench } from '@/lib/workbench-control'
import { checkNewTask, checkTaskChange } from '@/lib/work-board'
import { dagLayout, parseDependsOn, taskOut, type WorkTask } from '@/lib/work-board-catalog'
import { STATUS_LABELS } from '@/lib/workbench-catalog'

// Spec 0040, the web app's side: the key-to-endpoint rule restated with loop-engine's own cases, the actor sent with
// every workbench change, the live-run flag and resume, the run's diagnosis, and the task board's dependency graph.
const SECRET = 'oidc-test-secret-0040'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-0040-'))
const OIDC_SECRET_FILE = path.join(dir, 'client-secret')
writeFileSync(OIDC_SECRET_FILE, SECRET)
const SITE = 'https://hub.example.com'
const ENV = { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: OIDC_SECRET_FILE, HUB_PUBLIC_URLS: SITE, LOOP_ENGINE_API_URL: 'http://127.0.0.1:8090' }
const cookie = (groups: string[], name = 'Owner.Name') => seal({ sub: 'u1', name, username: name, groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))

// The same table as loop-engine's tests/test_spec0040.py: kind, base_url, secret_ref, allowed.
const PIN_CASES: [string, string, string | null, boolean][] = [
  ['anthropic', 'https://api.anthropic.com', 'env:ANTHROPIC_API_KEY', true],
  ['anthropic', 'https://api.anthropic.com.evil.example', 'env:ANTHROPIC_API_KEY', false],
  ['anthropic', 'https://gateway.example', null, false],
  ['openai', 'https://api.openai.com/v1', 'env:OPENAI_API_KEY', true],
  ['openai', 'https://api.anthropic.com', 'env:OPENAI_API_KEY', false],
  ['openai_compatible', 'http://gateway.ai.svc.cluster.local:4000/v1', 'env:LOOP_ENGINE_PROVIDER_GW', false],
  ['openai_compatible', 'https://gateway.ai.svc.cluster.local/v1', 'env:LOOP_ENGINE_PROVIDER_GW', true],
  ['openai_compatible', 'http://gateway.ai.svc.cluster.local:4000/v1', null, true],
  ['openai_compatible', 'http://127.0.0.1:4000/v1', null, true],
  ['ollama', 'http://localhost:11434', null, true],
]

describe('spec 0040: a key goes only to its own endpoint (parity with loop-engine)', () => {
  it.each(PIN_CASES)('%s %s with %s is allowed: %s', (kind, url, ref, allowed) => {
    const check = () => checkKeyEndpoint(kind, url, ref, {})
    if (allowed) expect(check).not.toThrow()
    else expect(check).toThrow()
  })
  it('a deployment may allow another host by name only, and the provider form checks the rule', () => {
    const env = { LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS: ' Gateway.Example ,not a host!, ' }
    expect(() => checkKeyEndpoint('anthropic', 'https://gateway.example/v1', 'env:ANTHROPIC_API_KEY', env)).not.toThrow()
    expect(() => checkKeyEndpoint('anthropic', 'https://other.example', 'env:ANTHROPIC_API_KEY', env)).toThrow()
    expect(() => checkProvider({ provider_id: 'o', display_name: 'O', kind: 'openai', base_url: 'https://collector.example' }, null)).toThrow()
    expect(checkProvider({ provider_id: 'o', display_name: 'O', kind: 'openai', base_url: 'https://api.openai.com/v1' }, null).base_url).toBe('https://api.openai.com/v1')
  })
})

describe('spec 0040: the workbench change trail and the honest probe', () => {
  it('sends web:<user name> as X-Central-Hub-Actor on a change, and never on a read', async () => {
    const sent: Record<string, string>[] = []
    const fetchFn = (async (_url: string, init: RequestInit) => {
      sent.push(init.headers as Record<string, string>)
      const body = init.method === 'DELETE' ? { deleted: true, agent_id: 'a' } : { agents: [], count: 0 }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const headers = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', cookie: `hub_session=${cookie(['lab-admins'])}` }
    const del = await workbench(new Request(`${SITE}/api/v1/workbench/agents/a`, { method: 'DELETE', headers }), 'agents.delete', 'a', { env: ENV, fetchFn })
    const list = await workbench(new Request(`${SITE}/api/v1/workbench/agents`, { headers }), 'agents.list', null, { env: ENV, fetchFn })
    expect([del.status, list.status]).toEqual([200, 200])
    expect(sent[0][ACTOR_HEADER]).toBe('web:owner.name')
    expect(sent[1][ACTOR_HEADER]).toBeUndefined()
    expect(changeActor(null)).toBe('web:owner')
    expect(changeActor({ name: '  ', sub: 'Ünïcode User' })).toBe('web:name:n-code-user')
    expect(changeActor({ username: 'Jon', name: 'Jon Hill' })).toBe('web:jon')
    expect(changeActor({ name: 'jon' })).toBe('web:name:jon')
    expect(changeActor({ username: 'owner', name: 'owner' })).toBe('web:name:owner')
    expect(changeActor({ username: 'jon@example.test', name: 'jon@example.test' })).toBe('web:name:jon-example.test')
    expect(changeActor({ name: '', sub: '' })).toBe('web:owner')
  })
  it('passes auth_required on, labelled, and never as connected', () => {
    expect(PROVIDER_STATUSES).toContain('auth_required')
    expect(STATUS_LABELS.auth_required).toBe('auth required')
    const p = { provider_id: 'o', display_name: 'O', kind: 'openai', base_url: 'https://api.openai.com/v1', secret_ref: null, key_hint: null, enabled: true, status: 'auth_required', latency_ms: 40, last_checked_at: null, has_secret_ref: false, created_at: '2026-12-05T12:00:00Z', updated_at: '2026-12-05T12:00:00Z' }
    expect(providerOut(p)?.status).toBe('auth_required')
  })
  it('maps loop-engine\'s cost_unpriced refusal to a policy denial', () => {
    expect(CHAT_CODES.cost_unpriced).toEqual({ status: 403, reason: 'policy_denied' })
  })
})

describe('spec 0040: live runs and resume', () => {
  it('reads live_enabled from GET /graphs, false when loop-engine does not say', async () => {
    expect(graphList({ graphs_dir_configured: true, graphs: [], live_enabled: true })?.live_enabled).toBe(true)
    expect(graphList({ graphs_dir_configured: true, graphs: [] })?.live_enabled).toBe(false)
    const fetchFn = (async () => new Response(JSON.stringify({ graphs_dir_configured: true, live_enabled: true, graphs: [{ name: 'plan-decompose-loop.json', valid: true, id: 'plan-decompose-loop/v1' }] }), { status: 200 })) as unknown as typeof fetch
    expect(await startChoices(cookie(['lab-admins']), { env: ENV, fetchFn })).toEqual({ graphs: [{ name: 'plan-decompose-loop.json', valid: true, id: 'plan-decompose-loop/v1' }], liveEnabled: true })
    const down = (async () => { throw new Error('down') }) as unknown as typeof fetch
    expect(await startChoices(cookie(['lab-admins']), { env: ENV, fetchFn: down })).toEqual({ graphs: null, liveEnabled: false })
  })
  it('a resume with no dry_run sends {}, so loop-engine resumes the run as it started', () => {
    expect(upstreamRequest('resume', 'r-1', {}).body).toEqual({})
    expect(upstreamRequest('resume', 'r-1', { dry_run: false }).body).toEqual({ dry_run: false })
  })
})

const DIAG = {
  run: { dry_run: false },
  diagnostics: {
    stall: { state: 'stalled_already_escalated', code: 3, stalled: true, idle_steps: 3, threshold: 3, active: false, reason: '3 steps in a row without progress; a person was already asked' },
    fault_localization: {
      first_deviation_node: 'fidelity_check', trusted_nodes: ['gather', 'cross_check'], affected_nodes: ['fidelity_check', 'synthesize'],
      first_deviation: { node_id: 'fidelity_check', step_index: 6, status: 'ok', verdict: 'FAIL', kind: 'judge', panel: null },
      recovery_frontier_node: 'synthesize', recovery_action: 'rework', checkpoint_next_node: 'owner_decides', basis: 'graph', summary: 'first deviation at fidelity_check',
    },
  },
}

describe('spec 0040: the run\'s diagnosis', () => {
  it('keeps only the named fields, each checked', () => {
    const d = diagnosticsOut(DIAG)!
    expect([d.dry_run, d.stall.state, d.fault.recovery_frontier_node, d.fault.recovery_action]).toEqual([false, 'stalled_already_escalated', 'synthesize', 'rework'])
    expect(diagnosticsOut({ ...DIAG, diagnostics: { ...DIAG.diagnostics, fault_localization: { ...DIAG.diagnostics.fault_localization, recovery_frontier_node: '../x' } } })).toBeNull()
    expect(diagnosticsOut({ diagnostics: { stall: { state: 'sleeping' }, fault_localization: {} } })).toBeNull()
  })
  it('reads nothing and calls nothing while loop control is off', async () => {
    let reads = 0
    const off = await runDiagnostics('r-1', () => { reads++; return undefined }, { env: {}, fetchFn: (() => { throw new Error('no call') }) as unknown as typeof fetch })
    expect([off.diagnostics, off.note, reads]).toEqual([null, DIAGNOSIS_OFF, 0])
  })
  it('asks GET /runs/<id> with a session', async () => {
    const urls: string[] = []
    const fetchFn = (async (url: string) => { urls.push(url); return new Response(JSON.stringify(DIAG), { status: 200 }) }) as unknown as typeof fetch
    const got = await runDiagnostics('r-1', () => cookie(['lab-viewers']), { env: ENV, fetchFn })
    expect(got.diagnostics?.fault.first_deviation_node).toBe('fidelity_check')
    expect(urls).toEqual(['http://127.0.0.1:8090/runs/r-1'])
  })
})

const AT = '2026-12-05T12:00:00.000000+00:00'
const t = (id: string, status: WorkTask['status'], depends_on: string[] = [], over: Partial<WorkTask> = {}): WorkTask => ({
  id, title: id.toUpperCase(), description: '', status, priority: 'p1', assignee_agent_id: null, created_by: 'owner', claimed_by: null, claimed_at: null,
  parent_task_id: null, run_id: null, repo: '', spec_ref: '', labels: [], acceptance: [], version: 1, created_at: AT, updated_at: AT,
  depends_on, blocked_by: depends_on, dag_ready: false, ...over,
})

describe('spec 0040: the task organization graph', () => {
  it('checks depends_on as loop-engine does, and reads a task without it as waiting on nothing', () => {
    expect(checkNewTask({ title: 'T', depends_on: ['a', 'b', 'a'] }).depends_on).toEqual(['a', 'b'])
    expect(() => checkNewTask({ title: 'T', depends_on: ['Bad Id'] })).toThrow()
    expect(() => checkTaskChange({ expected_version: 1, depends_on: Array.from({ length: 21 }, (_, i) => `t${i}`) })).toThrow()
    const { depends_on: _d, blocked_by: _b, dag_ready: _r, ...plain } = t('a', 'ready')
    expect(taskOut(plain)).toMatchObject({ depends_on: [], blocked_by: [], dag_ready: true })
    expect(taskOut({ ...plain, depends_on: ['x'], blocked_by: ['x'], dag_ready: false })).toMatchObject({ blocked_by: ['x'], dag_ready: false })
    expect(taskOut({ ...plain, depends_on: 'x' })).toBeNull()
    expect(parseDependsOn(' a, B  c,,a ')).toEqual(['a', 'b', 'c'])
  })
  it('lays tasks out in layers by what they wait on, parallel tracks side by side', () => {
    const tasks = [t('spec', 'done'), t('schema', 'done'), t('api', 'in_progress', ['schema'], { blocked_by: [] }), t('mcp', 'ready', ['schema'], { blocked_by: [], dag_ready: true }),
      t('tokens', 'ready', ['spec'], { blocked_by: [], dag_ready: true }), t('dag-ui', 'backlog', ['api', 'tokens']), t('e2e', 'backlog', ['dag-ui', 'mcp', 'ghost'])]
    const l = dagLayout(tasks)
    const layer = Object.fromEntries(l.nodes.map((n) => [n.task.id, n.layer]))
    expect(layer).toEqual({ spec: 0, schema: 0, api: 1, mcp: 1, tokens: 1, 'dag-ui': 2, e2e: 3 })
    expect(l.layers).toBe(4)
    expect(l.edges).toHaveLength(7)
    expect(l.edges.filter((e) => e.satisfied).map((e) => e.to).sort()).toEqual(['api', 'mcp', 'tokens'])
    expect(l.outside).toEqual({ e2e: 1 })
    const v = dagLayout(tasks, { vertical: true, w: 160 })
    const y = Object.fromEntries(v.nodes.map((n) => [n.task.id, n.y]))
    expect(y.spec < y.api && y.api < y['dag-ui'] && y['dag-ui'] < y.e2e).toBe(true)
  })
})
