import { describe, expect, it } from 'vitest'
import { BASE, validator } from './schema'

// Spec 0035. The contract server runs with LOOP_ENGINE_API_URL unset, as every deployment does by default: each
// workbench operation answers 503 loop_control_not_configured, whatever the caller, origin or body, and calls nothing.
const OPS: [string, string][] = [
  ['GET', '/api/v1/workbench/agents'], ['POST', '/api/v1/workbench/agents'],
  ['GET', '/api/v1/workbench/agents/builder'], ['PUT', '/api/v1/workbench/agents/builder'], ['DELETE', '/api/v1/workbench/agents/builder'],
  ['GET', '/api/v1/workbench/providers'], ['POST', '/api/v1/workbench/providers'],
  ['PUT', '/api/v1/workbench/providers/anthropic'], ['DELETE', '/api/v1/workbench/providers/anthropic'],
  ['POST', '/api/v1/workbench/providers/anthropic/test'],
  ['GET', '/api/v1/workbench/models'], ['POST', '/api/v1/workbench/models'],
  ['PATCH', '/api/v1/workbench/models/anthropic%2Fclaude-opus-5-5'], ['DELETE', '/api/v1/workbench/models/m1'],
  ['GET', '/api/v1/workbench/usage'],
]
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)

describe('/api/v1/workbench/* (spec 0035)', () => {
  it('every operation answers 503 loop_control_not_configured, valid against WorkbenchError, while loop control is off', async () => {
    const isError = validator('WorkbenchError')
    for (const [method, path] of OPS) {
      const inits: RequestInit[] = [
        { headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' }, body: method === 'GET' || method === 'DELETE' ? undefined : '{}' },
        { headers: { 'content-type': 'application/json', origin: 'https://evil.example', cookie: 'hub_session=junk' }, body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify({ secret_ref: RAW_KEY }) },
      ]
      for (const init of inits) {
        const res = await fetch(BASE + path, { method, ...init })
        expect(res.status, `${method} ${path}`).toBe(503)
        const body = await res.json()
        expect(isError(body).errors, `${method} ${path}`).toEqual([])
        expect(body.reason).toBe('loop_control_not_configured')
        expect(JSON.stringify(body)).not.toContain(RAW_KEY)
      }
    }
  })
  it('a method a path does not take is 405, and a path it does not have is 404', async () => {
    for (const [method, path] of [['PATCH', '/api/v1/workbench/agents'], ['GET', '/api/v1/workbench/providers/anthropic'], ['GET', '/api/v1/workbench/providers/anthropic/test'], ['PUT', '/api/v1/workbench/models/m1'], ['POST', '/api/v1/workbench/usage'], ['DELETE', '/api/v1/workbench/models']]) {
      expect((await fetch(BASE + path, { method })).status, `${method} ${path}`).toBe(405)
    }
    expect((await fetch(BASE + '/api/v1/workbench/secrets/x/y')).status).toBe(404)
  })
  it('the request schemas take good input and refuse a key, an unmasked hint, a URL that reaches inside, and unknown fields', () => {
    const agent = validator('WorkbenchAgentInput')
    const good = { agent_id: 'builder', display_name: 'Builder', rules: ['cite sources'], daily_cost_usd_limit: '2.50', max_delegation_depth: 2, box_gui_vnc: false, soul_md: '# Soul\n\nkind\tand brief' }
    expect(agent(good).errors).toEqual([])
    expect(agent({ ...good, daily_cost_usd_limit: null }).errors).toEqual([])
    for (const change of [{ api_key: RAW_KEY }, { rpm_limit: -1 }, { agent_id: 'Builder' }, { soul_md: 's'.repeat(16_001) }, { max_delegation_depth: 6 }, { status: 'busy' }, { display_name: 'a\u0000b' }, { daily_cost_usd_limit: '1.0000001' }, { box_target: 'aws' }]) {
      expect(agent({ ...good, ...change }).ok, JSON.stringify(change).slice(0, 40)).toBe(false)
    }
    expect(validator('WorkbenchAgentChange')({ status: 'paused', version: 3 }).errors).toEqual([])
    expect(validator('WorkbenchAgentChange')({ status: 'paused', token: 'x' }).ok).toBe(false)

    const provider = validator('WorkbenchProviderInput')
    const p = { provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: 'openbao:c1/providers/anthropic', key_hint: '••••7Q2f' }
    expect(provider(p).errors).toEqual([])
    expect(provider({ ...p, kind: 'ollama', base_url: 'http://ollama.ai.svc.cluster.local:11434', secret_ref: 'env:OLLAMA_TOKEN', key_hint: null }).errors).toEqual([])
    for (const change of [{ secret_ref: RAW_KEY }, { secret_ref: 'env:' + RAW_KEY }, { secret_ref: 'openbao:sk-abc' }, { secret_ref: 'Bearer abc' }, { secret_ref: 'openbao:' + 'ab12'.repeat(10) }, { key_hint: 'sk-ab12' }, { key_hint: 'abcdefg' }, { key_hint: 'Bearer x' }, { key_hint: '•'.repeat(17) }, { base_url: 'https://user:pw@api.anthropic.com' }, { base_url: 'https://api.anthropic.com/?key=x' }, { base_url: 'https://[::1]' }, { base_url: 'ftp://api.anthropic.com' }, { api_key: RAW_KEY }, { kind: 'azure' }]) {
      expect(provider({ ...p, ...change }).ok, JSON.stringify(change).slice(0, 40)).toBe(false)
    }
    const model = validator('WorkbenchModelInput')
    expect(model({ model_id: 'anthropic/claude-opus-5-5', provider_id: 'anthropic', display_name: 'Opus 5.5', context_window: 200000, capabilities: ['chat', 'tools'] }).errors).toEqual([])
    expect(model({ model_id: 'has space', provider_id: 'anthropic', display_name: 'x' }).ok).toBe(false)
    expect(validator('WorkbenchModelChange')({ enabled: false }).errors).toEqual([])
    expect(validator('WorkbenchModelChange')({ enabled: false, display_name: 'x' }).ok).toBe(false)
  })
  it('the answer schemas hold a reference and a hint but never a key, a probe never names its URL or address, and a cost is null, never 0, when none was reported', () => {
    const at = '2026-12-04T12:00:00.000000+00:00'
    const provider = { provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: 'env:ANTHROPIC_API_KEY', key_hint: '••••7Q2f', enabled: true, status: 'connected', latency_ms: 120, last_checked_at: at, has_secret_ref: true, created_at: at, updated_at: at }
    const providers = validator('WorkbenchProvidersResult')
    expect(providers({ ok: true, status: 200, result: { providers: [provider], count: 1 } }).errors).toEqual([])
    for (const bad of [{ ...provider, api_key: RAW_KEY }, { ...provider, secret_ref: RAW_KEY }, { ...provider, key_hint: '0123456789abcdef' }]) {
      expect(providers({ ok: true, status: 200, result: { providers: [bad], count: 1 } }).ok).toBe(false)
    }
    const probe = validator('WorkbenchProbeResult')
    const found = { provider_id: 'anthropic', status: 'not_connected', latency_ms: null, http_status: null, reason: 'ssrf_blocked', checked_at: at }
    expect(probe({ ok: true, status: 200, result: found }).errors).toEqual([])
    expect(probe({ ok: true, status: 200, result: { ...found, pinned_ip: '169.254.169.254' } }).ok).toBe(false)
    expect(probe({ ok: true, status: 200, result: { ...found, url: 'https://api.anthropic.com/v1/models' } }).ok).toBe(false)
    const usage = validator('WorkbenchUsageResult')
    const empty = { day_start: '2026-12-04T00:00:00.000000+00:00', as_of: at, calls: 0, tokens_in: 0, tokens_out: 0, tokens_total: 0, cost_usd: null, priced_calls: 0, unpriced_calls: 0, principals: 0, by_principal: [] }
    expect(usage({ ok: true, status: 200, result: empty }).errors).toEqual([])
    const one = { principal: 'builder', calls: 3, tokens_in: 111, tokens_out: 56, tokens_total: 167, cost_usd: '0.010001', priced_calls: 2, unpriced_calls: 1 }
    expect(usage({ ok: true, status: 200, result: { ...empty, calls: 3, tokens_in: 111, tokens_out: 56, tokens_total: 167, cost_usd: '0.010001', priced_calls: 2, unpriced_calls: 1, principals: 1, by_principal: [one] } }).errors).toEqual([])
    expect(usage({ ok: true, status: 200, result: { ...empty, cost_usd: 0 } }).ok).toBe(false)
    expect(usage({ ok: true, status: 200, result: { ...empty, by_principal: [{ ...one, model: 'x' }] } }).ok).toBe(false)
    const agent = { agent_id: 'builder', display_name: 'Builder', handle: '@builder', role: '', status: 'idle', owner: 'Jon', soul_md: '', rules: [], skills: [], tools: [], primary_model: null, fallback_model: null, rpm_limit: 30, daily_tokens_limit: 1000000, daily_cost_usd_limit: null, max_delegation_depth: 1, box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false, version: 1, created_at: at, updated_at: at }
    expect(validator('WorkbenchAgentResult')({ ok: true, status: 201, result: { agent } }).errors).toEqual([])
    expect(validator('WorkbenchAgentResult')({ ok: true, status: 201, result: { agent: { ...agent, secret: 'x' } } }).ok).toBe(false)
    expect(validator('WorkbenchDeletedResult')({ ok: true, status: 200, result: { deleted: true, model_id: 'anthropic/claude-opus-5-5' } }).errors).toEqual([])
    expect(validator('WorkbenchDeletedResult')({ ok: true, status: 200, result: { deleted: true } }).ok).toBe(false)
  })
})
