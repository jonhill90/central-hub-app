import { readFileSync } from 'node:fs'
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
  ['POST', '/api/v1/workbench/chat'], // spec 0038
  ['GET', '/api/v1/workbench/ontology'], ['GET', '/api/v1/workbench/facts'], ['POST', '/api/v1/workbench/facts'], // spec 0041
  // Spec 0042.
  ['GET', '/api/v1/workbench/connectors'], ['POST', '/api/v1/workbench/connectors'], ['PATCH', '/api/v1/workbench/connectors/proxmox'],
  ['DELETE', '/api/v1/workbench/connectors/proxmox'], ['POST', '/api/v1/workbench/connectors/proxmox/test'],
  ['GET', '/api/v1/workbench/plugins'], ['POST', '/api/v1/workbench/plugins'], ['PATCH', '/api/v1/workbench/plugins/skill%3Atdd'],
  ['DELETE', '/api/v1/workbench/plugins/skill%3Atdd'], ['GET', '/api/v1/workbench/marketplace'], ['GET', '/api/v1/workbench/agents/builder/box-spec'],
  // Spec 0043.
  ['GET', '/api/v1/workbench/chat/threads'], ['POST', '/api/v1/workbench/chat/threads'],
  ['GET', '/api/v1/workbench/chat/threads/ct-0123456789abcdef'], ['PATCH', '/api/v1/workbench/chat/threads/ct-0123456789abcdef'],
  // Spec 0044.
  ['GET', '/api/v1/workbench/harness/workers'], ['GET', '/api/v1/workbench/harness/jobs/hj-0123456789abcdef'],
  // Spec 0045.
  ['GET', '/api/v1/workbench/secrets/status'], ['POST', '/api/v1/workbench/secrets'], ['DELETE', '/api/v1/workbench/secrets/providers/anthropic'],
  // Spec 0046.
  ['GET', '/api/v1/workbench/boxes/status'], ['GET', '/api/v1/workbench/boxes'], ['POST', '/api/v1/workbench/boxes'],
  ['GET', '/api/v1/workbench/boxes/bx-0123456789abcdef'], ['POST', '/api/v1/workbench/boxes/bx-0123456789abcdef/exec'],
  ['POST', '/api/v1/workbench/boxes/bx-0123456789abcdef/stop'], ['POST', '/api/v1/workbench/connectors/github/execute'],
  // Spec 0047.
  ['GET', '/api/v1/workbench/schedules'], ['POST', '/api/v1/workbench/schedules'], ['PATCH', '/api/v1/workbench/schedules/sch-0123456789abcdef'],
  ['DELETE', '/api/v1/workbench/schedules/sch-0123456789abcdef'], ['POST', '/api/v1/workbench/schedules/sch-0123456789abcdef/trigger'],
  // Spec 0049.
  ['GET', '/api/v1/workbench/skill-sources'], ['POST', '/api/v1/workbench/skill-sources'], ['PATCH', '/api/v1/workbench/skill-sources/src-0123456789abcdef'],
  ['DELETE', '/api/v1/workbench/skill-sources/src-0123456789abcdef'],
  // Spec 0050.
  ['GET', '/api/v1/workbench/box-templates'], ['POST', '/api/v1/workbench/box-templates'], ['POST', '/api/v1/workbench/box-templates/preview'],
  ['PATCH', '/api/v1/workbench/box-templates/bt-0123456789abcdef'], ['DELETE', '/api/v1/workbench/box-templates/bt-0123456789abcdef'],
  // Spec 0058: loop control off comes first, whatever HUB_ENABLE_BOX_TTY says.
  ['POST', '/api/v1/workbench/boxes/bx-0123456789abcdef/tty'], ['GET', `/api/v1/workbench/boxes/bx-0123456789abcdef/tty/tty-${'0'.repeat(32)}`],
  ['POST', `/api/v1/workbench/boxes/bx-0123456789abcdef/tty/tty-${'0'.repeat(32)}`], ['DELETE', `/api/v1/workbench/boxes/bx-0123456789abcdef/tty/tty-${'0'.repeat(32)}`],
  ['GET', '/api/v1/workbench/boxes/bx-0123456789abcdef/watch'],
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
    for (const [method, path] of [['PATCH', '/api/v1/workbench/agents'], ['GET', '/api/v1/workbench/providers/anthropic'], ['GET', '/api/v1/workbench/providers/anthropic/test'], ['PUT', '/api/v1/workbench/models/m1'], ['POST', '/api/v1/workbench/usage'], ['DELETE', '/api/v1/workbench/models'], ['GET', '/api/v1/workbench/chat'], ['PUT', '/api/v1/workbench/chat'], ['PUT', '/api/v1/workbench/connectors/proxmox'], ['GET', '/api/v1/workbench/connectors/proxmox/test'], ['POST', '/api/v1/workbench/marketplace'], ['POST', '/api/v1/workbench/agents/builder/box-spec'], ['GET', '/api/v1/workbench/plugins/skill%3Atdd'], ['PUT', '/api/v1/workbench/chat/threads'], ['DELETE', '/api/v1/workbench/chat/threads/ct-0123456789abcdef'], ['POST', '/api/v1/workbench/chat/threads/ct-0123456789abcdef'], ['POST', '/api/v1/workbench/harness/workers'], ['DELETE', '/api/v1/workbench/harness/workers'], ['POST', '/api/v1/workbench/harness/jobs/hj-0123456789abcdef'], ['PATCH', '/api/v1/workbench/harness/jobs/hj-0123456789abcdef'], ['GET', '/api/v1/workbench/secrets'], ['POST', '/api/v1/workbench/secrets/status'], ['GET', '/api/v1/workbench/secrets/providers/anthropic'], ['POST', '/api/v1/workbench/secrets/providers/anthropic'], ['DELETE', '/api/v1/workbench/boxes'], ['POST', '/api/v1/workbench/boxes/status'], ['DELETE', '/api/v1/workbench/boxes/bx-0123456789abcdef'], ['GET', '/api/v1/workbench/boxes/bx-0123456789abcdef/exec'], ['GET', '/api/v1/workbench/boxes/bx-0123456789abcdef/stop'], ['GET', '/api/v1/workbench/connectors/github/execute'], ['PUT', '/api/v1/workbench/schedules'], ['GET', '/api/v1/workbench/schedules/sch-0123456789abcdef'], ['GET', '/api/v1/workbench/schedules/sch-0123456789abcdef/trigger'], ['PUT', '/api/v1/workbench/skill-sources'], ['GET', '/api/v1/workbench/skill-sources/src-0123456789abcdef'], ['POST', '/api/v1/workbench/skill-sources/src-0123456789abcdef'], ['PUT', '/api/v1/workbench/box-templates'], ['GET', '/api/v1/workbench/box-templates/preview'], ['GET', '/api/v1/workbench/box-templates/bt-0123456789abcdef'], ['GET', '/api/v1/workbench/boxes/bx-0123456789abcdef/tty'], ['DELETE', '/api/v1/workbench/boxes/bx-0123456789abcdef/tty'], ['PUT', `/api/v1/workbench/boxes/bx-0123456789abcdef/tty/tty-${'0'.repeat(32)}`], ['POST', '/api/v1/workbench/boxes/bx-0123456789abcdef/watch']]) {
      expect((await fetch(BASE + path, { method })).status, `${method} ${path}`).toBe(405)
    }
    expect((await fetch(BASE + '/api/v1/workbench/vaults/x/y')).status).toBe(404)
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
    const agent = { agent_id: 'builder', display_name: 'Builder', handle: '@builder', role: '', status: 'idle', owner: 'the owner', soul_md: '', rules: [], skills: [], tools: [], primary_model: null, fallback_model: null, rpm_limit: 30, daily_tokens_limit: 1000000, daily_cost_usd_limit: null, max_delegation_depth: 1, box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false, version: 1, created_at: at, updated_at: at }
    expect(validator('WorkbenchAgentResult')({ ok: true, status: 201, result: { agent } }).errors).toEqual([])
    expect(validator('WorkbenchAgentResult')({ ok: true, status: 201, result: { agent: { ...agent, secret: 'x' } } }).ok).toBe(false)
    expect(validator('WorkbenchDeletedResult')({ ok: true, status: 200, result: { deleted: true, model_id: 'anthropic/claude-opus-5-5' } }).errors).toEqual([])
    expect(validator('WorkbenchDeletedResult')({ ok: true, status: 200, result: { deleted: true } }).ok).toBe(false)
  })
})

describe('/api/v1/workbench/chat (spec 0038)', () => {
  const at = '2026-12-05T12:00:00.000000+00:00'
  it('takes 1 to 40 messages ending with the user\'s, an agent id and an optional model, and nothing else', () => {
    const input = validator('WorkbenchChatInput')
    const good = { agent_id: 'builder-core', messages: [{ role: 'user', content: 'Summarize your role' }] }
    expect(input(good).errors).toEqual([])
    expect(input({ ...good, model_id: 'gpt-6-mini', messages: [...good.messages, { role: 'assistant', content: 'ok\n\tdone' }, { role: 'user', content: 'next' }] }).errors).toEqual([])
    for (const bad of [{ ...good, api_key: RAW_KEY }, { ...good, agent_id: 'Bad Id' }, { ...good, messages: [] }, { ...good, messages: Array(41).fill(good.messages[0]) },
      { ...good, messages: [{ role: 'system', content: 'x' }] }, { ...good, messages: [{ role: 'user', content: '' }] }, { ...good, messages: [{ role: 'user', content: 'x'.repeat(32_001) }] },
      { ...good, messages: [{ role: 'user', content: 'a\u0000b' }] }, { ...good, messages: [{ role: 'user', content: 'hi', name: 'x' }] }, { ...good, model_id: 'has space' }]) {
      expect(input(bad).ok, JSON.stringify(bad).slice(0, 60)).toBe(false)
    }
  })
  it('answers the reply with its receipt; a cost is null, never 0, when unpriced; no key, URL or address field exists', () => {
    const result = validator('WorkbenchChatResult')
    const turn = { agent_id: 'builder-core', agent_name: 'Builder Core', provider_id: 'local-gateway', provider_name: 'Local gateway', provider_kind: 'openai_compatible', model_id: 'stub-model', reply: 'hello', reply_truncated: false, finish_reason: 'stop', tokens_in: 120, tokens_out: 30, cost_usd: null, latency_ms: 12, usage_recorded: true, truncated: false }
    expect(result({ ok: true, status: 200, result: turn }).errors).toEqual([])
    expect(result({ ok: true, status: 200, result: { ...turn, cost_usd: '0.000600', tokens_in: null, tokens_out: null, finish_reason: null } }).errors).toEqual([])
    for (const bad of [{ ...turn, cost_usd: 0 }, { ...turn, api_key: RAW_KEY }, { ...turn, base_url: 'http://127.0.0.1:1' }, { ...turn, reply: 'x'.repeat(32_001) }, { ...turn, provider_kind: 'azure' }, { ...turn, usage_recorded: undefined }]) {
      expect(result({ ok: true, status: 200, result: bad }).ok, JSON.stringify(bad).slice(0, 60)).toBe(false)
    }
  })
  it('a refusal names its code, the provider and secret_ref to fix, and the gate\'s counts, never a key or address', () => {
    const err = validator('WorkbenchChatError')
    expect(err({ error: 'the provider\'s key is not available to loop-engine', reason: 'secret_unavailable', status: 503, code: 'secret_not_mounted', detail: 'provider secrets directory is not mounted', provider_id: 'anthropic', provider_name: 'Anthropic', secret_ref: 'openbao:c1/providers/anthropic', model_id: 'claude-opus-5-5' }).errors).toEqual([])
    expect(err({ error: 'the agent is over a ceiling of its policy', reason: 'budget_exceeded', status: 429, code: 'rpm_exceeded', detail: 'the agent is at its requests-a-minute ceiling; try again in a minute', policy: { requests_last_60s: 30, rpm_limit: 30, daily_tokens: 1200, daily_tokens_limit: 1000000, daily_cost_usd: '0.000600', daily_cost_usd_limit: null } }).errors).toEqual([])
    expect(err({ error: 'loop-engine could not be reached', reason: 'loop_api_unreachable' }).errors).toEqual([])
    for (const bad of [{ error: 'x', reason: 'secret_unavailable', secret_ref: RAW_KEY }, { error: 'x', reason: 'provider_error', key: RAW_KEY }, { error: 'x', reason: 'provider_error', code: 'made_up' },
      { error: 'x', reason: 'budget_exceeded', policy: { pinned_ip: '203.0.113.7' } }, { error: 'x', reason: 'nope' }]) {
      expect(err(bad).ok, JSON.stringify(bad).slice(0, 60)).toBe(false)
    }
  })
  it('a provider may say whether its key is mounted, and a model its price; neither is ever the key or a 0 for unknown', () => {
    const at2 = at
    const provider = { provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: 'openbao:c1/providers/anthropic', key_hint: null, enabled: true, status: 'unknown', latency_ms: null, last_checked_at: null, has_secret_ref: true, created_at: at2, updated_at: at2 }
    const providers = validator('WorkbenchProvidersResult')
    for (const s of ['ready', 'not_required', 'not_mounted', 'missing_ref', 'disallowed']) expect(providers({ ok: true, status: 200, result: { providers: [{ ...provider, secret_status: s }], count: 1 } }).errors).toEqual([])
    expect(providers({ ok: true, status: 200, result: { providers: [{ ...provider, secret_status: RAW_KEY }], count: 1 } }).ok).toBe(false)
    expect(validator('WorkbenchProviderInput')({ provider_id: 'gw', display_name: 'Gateway', kind: 'openai_compatible', base_url: 'http://127.0.0.1:8000/v1' }).errors).toEqual([])
    const model = { model_id: 'gpt-6-mini', provider_id: 'openai', display_name: 'GPT', context_window: null, capabilities: [], enabled: true, updated_at: at2 }
    const models = validator('WorkbenchModelsResult')
    expect(models({ ok: true, status: 200, result: { models: [{ ...model, input_cost_per_mtok: '2.500000', output_cost_per_mtok: null }], count: 1 } }).errors).toEqual([])
    expect(models({ ok: true, status: 200, result: { models: [{ ...model, input_cost_per_mtok: 0 }], count: 1 } }).ok).toBe(false)
    const input = validator('WorkbenchModelInput')
    expect(input({ model_id: 'm', provider_id: 'p', display_name: 'M', input_cost_per_mtok: '2.5', output_cost_per_mtok: 10 }).errors).toEqual([])
    expect(input({ model_id: 'm', provider_id: 'p', display_name: 'M', input_cost_per_mtok: '-1' }).ok).toBe(false)
  })
})

describe('/api/v1/workbench/chat/threads (spec 0043)', () => {
  const at = '2026-12-05T12:00:00.000000+00:00'
  const thread = { thread_id: 'ct-0123456789abcdef', agent_id: 'builder-core', title: 'Plan the release', task_id: null, run_id: null, archived: false, message_count: 2, last_message_at: at, created_at: at, updated_at: at }
  const message = { message_id: 'cm-0123456789abcdef', thread_id: thread.thread_id, seq: 1, role: 'user', status: 'ok', content: 'Plan the release', provider_id: null, model_id: null, usage_id: null, tokens_in: 0, tokens_out: 0, cost_usd: null, created_at: at, metadata: { redacted: false } }
  it('a thread and its messages are valid; a receipt is a system message, and a message keeps no key or unknown field', () => {
    expect(validator('ChatThreadListResult')({ ok: true, status: 200, result: { threads: [thread], count: 1, total: 1, filters: { agent_id: 'builder-core', include_archived: false } } }).errors).toEqual([])
    const receipt = { ...message, message_id: 'cm-fedcba9876543210', seq: 2, role: 'system', status: 'blocked', content: 'the agent\'s requests-a-minute ceiling is 0', metadata: { code: 'rpm_denied', http_status: 403, redacted: false } }
    const reply = { ...message, message_id: 'cm-aaaaaaaaaaaaaaaa', seq: 2, role: 'assistant', provider_id: 'openai', model_id: 'gpt-6-sol', usage_id: '7', tokens_in: 120, tokens_out: 30, cost_usd: '0.000600', metadata: { finish_reason: 'stop', latency_ms: 12 } }
    const detail = validator('ChatThreadDetailResult')
    expect(detail({ ok: true, status: 200, result: { thread, messages: [message, receipt], messages_total: 2, truncated: false } }).errors).toEqual([])
    expect(detail({ ok: true, status: 200, result: { thread, messages: [message, reply], messages_total: 2, truncated: false } }).errors).toEqual([])
    for (const bad of [{ ...message, role: 'tool' }, { ...message, status: 'maybe' }, { ...message, api_key: RAW_KEY }, { ...message, metadata: { secret: RAW_KEY } }, { ...message, cost_usd: 0 }, { ...message, message_id: 'x' }]) {
      expect(detail({ ok: true, status: 200, result: { thread, messages: [bad], messages_total: 1, truncated: false } }).ok, JSON.stringify(bad).slice(0, 60)).toBe(false)
    }
    expect(validator('ChatThreadResult')({ ok: true, status: 201, result: { thread: { ...thread, title: '' } } }).ok).toBe(false)
  })
  it('a new thread names its agent and may name a title, task and run; a change names at least one field it takes', () => {
    const input = validator('ChatThreadInput')
    expect(input({ agent_id: 'builder-core', title: 'Release plan', task_id: 'spec-0043.tasks', run_id: null }).errors).toEqual([])
    for (const bad of [{}, { agent_id: 'Bad Id' }, { agent_id: 'a', title: 'two\nlines' }, { agent_id: 'a', title: 'x'.repeat(121) }, { agent_id: 'a', task_id: 'Not A Task' }, { agent_id: 'a', archived: true }]) {
      expect(input(bad).ok, JSON.stringify(bad)).toBe(false)
    }
    const change = validator('ChatThreadChange')
    expect(change({ archived: true, task_id: null }).errors).toEqual([])
    for (const bad of [{}, { message_count: 0 }, { archived: 'yes' }, { agent_id: 'other' }]) expect(change(bad).ok, JSON.stringify(bad)).toBe(false)
  })
  it('a chat turn may name its thread, and its answer and refusals name the thread they were kept in', () => {
    expect(validator('WorkbenchChatInput')({ agent_id: 'builder-core', thread_id: thread.thread_id, messages: [{ role: 'user', content: 'hi' }] }).errors).toEqual([])
    expect(validator('WorkbenchChatInput')({ agent_id: 'builder-core', thread_id: 'ct-NOPE', messages: [{ role: 'user', content: 'hi' }] }).ok).toBe(false)
    const turn = { agent_id: 'builder-core', agent_name: 'Builder Core', provider_id: 'openai', provider_name: 'OpenAI', provider_kind: 'openai', model_id: 'gpt-6-sol', reply: 'hello', reply_truncated: false, finish_reason: 'stop', tokens_in: 120, tokens_out: 30, cost_usd: null, latency_ms: 12, usage_recorded: true, truncated: false }
    expect(validator('WorkbenchChatResult')({ ok: true, status: 200, result: { ...turn, thread_id: thread.thread_id, user_message_id: 'cm-0123456789abcdef', assistant_message_id: 'cm-fedcba9876543210', thread_created: true, history_recorded: true, usage_id: '7' } }).errors).toEqual([])
    expect(validator('WorkbenchChatResult')({ ok: true, status: 200, result: { ...turn, thread_id: null, user_message_id: null, assistant_message_id: null, thread_created: false, history_recorded: false, usage_id: null } }).errors).toEqual([])
    const err = validator('WorkbenchChatError')
    expect(err({ error: 'the id is taken, the row changed since it was read, or another agent holds the task', reason: 'conflict', status: 409, code: 'thread_archived', detail: 'the thread is archived; restore it or start a new one' }).errors).toEqual([])
    expect(err({ error: 'the policy gate refused the call', reason: 'policy_denied', status: 403, code: 'rpm_denied', thread_id: thread.thread_id, user_message_id: 'cm-0123456789abcdef', assistant_message_id: 'cm-fedcba9876543210', thread_created: false, history_recorded: true }).errors).toEqual([])
  })
})

describe('the acpx subscription harnesses (spec 0044)', () => {
  const at = '2026-12-06T12:00:00.000000+00:00'
  const context = { skills_injected: 3, facts_injected: 4, ontology_version: '2.0', skills: ['tdd', 'code-review', 'release-notes'] }
  const worker = { worker_id: 'agent-box-1', display_name: 'Agent box 1', host_label: 'agent-box', harnesses: ['claude-acpx', 'codex-acpx'], status: 'online', state: 'online', active_job_id: null, last_heartbeat_at: at, heartbeat_age_seconds: 12, created_at: at, updated_at: at }
  const job = {
    job_id: 'hj-0123456789abcdef', job_kind: 'chat', harness: 'claude-acpx', agent_id: 'builder-core', thread_id: 'ct-0123456789abcdef', run_id: null, step_id: null,
    status: 'running', prompt_chars: 1200, context: { ...context, model_hint: 'claude-max-acpx/default' }, result_text: null, error_text: null, tokens_in: 0, tokens_out: 0,
    duration_ms: 0, claimed_by: 'agent-box-1', progress_note: null, lease_expires_at: at, heartbeat_at: at, created_at: at, updated_at: at, completed_at: null,
  }
  it('the workers and the queue are valid; a worker names a generic host label and only known harnesses', () => {
    const workers = validator('HarnessWorkersResult')
    const ok = { ok: true, status: 200, result: { workers: [worker], count: 1, online: 1, stale_after_seconds: 90, queue: { queued: 1, claimed: 0, running: 1, by_harness: { 'claude-acpx': 2 } } } }
    expect(workers(ok).errors).toEqual([])
    expect(workers({ ...ok, result: { ...ok.result, workers: [], count: 0, online: 0 } }).errors).toEqual([])
    for (const bad of [{ ...worker, host_label: 'Box One' }, { ...worker, harnesses: ['other-acpx'] }, { ...worker, state: 'asleep' }, { ...worker, worker_id: 'Agent Box' }, { ...worker, token: RAW_KEY }]) {
      expect(workers({ ...ok, result: { ...ok.result, workers: [bad] } }).ok, JSON.stringify(bad).slice(0, 60)).toBe(false)
    }
    expect(workers({ ...ok, result: { ...ok.result, queue: { ...ok.result.queue, by_harness: { 'other-acpx': 1 } } } }).ok).toBe(false)
  })
  it('a job is valid without its prompt; a prompt or an unknown status is not', () => {
    const one = validator('HarnessJobResult')
    expect(one({ ok: true, status: 200, result: { job } }).errors).toEqual([])
    expect(one({ ok: true, status: 200, result: { job: { ...job, status: 'completed', result_text: 'done', completed_at: at } } }).errors).toEqual([])
    for (const bad of [{ ...job, prompt: 'the whole prompt' }, { ...job, status: 'lost' }, { ...job, job_id: 'job-1' }, { ...job, context }]) expect(one({ ok: true, status: 200, result: { job: bad } }).ok).toBe(false)
  })
  it('a harness turn\'s reply names its job and worker, a running one is a 202, and its refusals are codes the contract names', () => {
    const turn = { agent_id: 'builder-core', agent_name: 'Builder Core', provider_id: 'claude-max-acpx', provider_name: 'Claude Max (acpx)', provider_kind: 'acpx_harness', model_id: 'claude-max-acpx/default', reply: 'hello', reply_truncated: false, finish_reason: 'stop', tokens_in: 10, tokens_out: 2, cost_usd: '0.000000', latency_ms: 9000, usage_recorded: true, truncated: false }
    expect(validator('WorkbenchChatResult')({ ok: true, status: 200, result: { ...turn, context, status: 'completed', harness: 'claude-acpx', harness_job_id: job.job_id, worker_id: 'agent-box-1' } }).errors).toEqual([])
    expect(validator('WorkbenchChatResult')({ ok: true, status: 200, result: { ...turn, provider_kind: 'openai', context } }).errors).toEqual([])
    const queued = validator('WorkbenchChatQueuedResult')
    const q = { status: 'running', job_id: job.job_id, harness: 'claude-acpx', agent_id: 'builder-core', agent_name: 'Builder Core', model_id: 'claude-max-acpx/default', provider_id: 'claude-max-acpx', provider_name: 'Claude Max (acpx)', provider_kind: 'acpx_harness', thread_id: 'ct-0123456789abcdef', user_message_id: 'cm-0123456789abcdef', thread_created: false, history_recorded: true, context }
    expect(queued({ ok: true, status: 202, result: q }).errors).toEqual([])
    expect(queued({ ok: true, status: 202, result: { ...q, status: 'completed' } }).ok).toBe(false)
    expect(queued({ ok: true, status: 202, result: { ...q, reply: 'early' } }).ok).toBe(false)
    const err = validator('WorkbenchChatError')
    expect(err({ error: 'the model provider did not answer as it should', reason: 'provider_error', status: 502, code: 'harness_failed' }).errors).toEqual([])
    expect(err({ error: 'the model or its provider is not available', reason: 'model_not_available', status: 503, code: 'harness_unavailable' }).errors).toEqual([])
  })
  it('an acpx_harness provider is acpx://<harness> with no key; its probe counts the workers online', () => {
    const input = validator('WorkbenchProviderInput')
    expect(input({ provider_id: 'claude-max-acpx', display_name: 'Claude Max (acpx)', kind: 'acpx_harness', base_url: 'acpx://claude-acpx', secret_ref: null, key_hint: null }).errors).toEqual([])
    for (const base_url of ['acpx://other-acpx', 'acpx://claude-acpx/x', 'acpx://']) expect(input({ provider_id: 'p', display_name: 'P', kind: 'acpx_harness', base_url }).ok, base_url).toBe(false)
    const provider = { provider_id: 'claude-max-acpx', display_name: 'Claude Max (acpx)', kind: 'acpx_harness', base_url: 'acpx://claude-acpx', secret_ref: null, key_hint: null, enabled: true, status: 'connected', latency_ms: null, last_checked_at: at, has_secret_ref: false, created_at: at, updated_at: at, secret_status: 'subscription_harness', harness: 'claude-acpx' }
    expect(validator('WorkbenchProvidersResult')({ ok: true, status: 200, result: { providers: [provider], count: 1 } }).errors).toEqual([])
    expect(validator('WorkbenchProbeResult')({ ok: true, status: 200, result: { provider_id: 'claude-max-acpx', status: 'not_connected', latency_ms: null, http_status: null, reason: 'worker_offline', checked_at: at, harness: 'claude-acpx', workers_online: 0 } }).errors).toEqual([])
  })
  it('a kept reply\'s metadata may name its context, harness, job and worker, and nothing else new', () => {
    const thread = { thread_id: 'ct-0123456789abcdef', agent_id: 'builder-core', title: 'Plan', task_id: null, run_id: null, archived: false, message_count: 1, last_message_at: at, created_at: at, updated_at: at }
    const reply = { message_id: 'cm-0123456789abcdef', thread_id: thread.thread_id, seq: 1, role: 'assistant', status: 'ok', content: 'done', provider_id: 'claude-max-acpx', model_id: 'claude-max-acpx/default', usage_id: '9', tokens_in: 10, tokens_out: 2, cost_usd: '0.000000', created_at: at, metadata: { context, harness: 'claude-acpx', harness_job_id: job.job_id, worker_id: 'agent-box-1' } }
    const detail = validator('ChatThreadDetailResult')
    expect(detail({ ok: true, status: 200, result: { thread, messages: [reply], messages_total: 1, truncated: false } }).errors).toEqual([])
    expect(detail({ ok: true, status: 200, result: { thread, messages: [{ ...reply, metadata: { ...reply.metadata, prompt: 'x' } }], messages_total: 1, truncated: false } }).ok).toBe(false)
  })
  it('spec 0045: the secret vault answers only a reference, stored true and a 4-character hint, never the key, and is never cached', async () => {
    const at = '2026-12-06T12:00:00.000000+00:00'
    const write = validator('VaultSecretWrite')
    expect(write({ namespace: 'providers', slug: 'anthropic', value: 'test-only-not-a-real-key-0001' }).errors).toEqual([])
    for (const bad of [{ namespace: 'agents', slug: 'a', value: 'x' }, { namespace: 'providers', slug: 'Bad', value: 'x' }, { namespace: 'providers', slug: 'a', value: '' },
      { namespace: 'providers', slug: 'a', value: 'two\nlines' }, { namespace: 'providers', slug: 'a', value: 'nul\u0000' }, { namespace: 'providers', slug: 'a', value: 'x'.repeat(8193) },
      { namespace: 'providers', slug: 'a', value: 'x', extra: 1 }]) expect(write(bad).ok, JSON.stringify(bad).slice(0, 50)).toBe(false)
    const stored = validator('VaultStoredResult')
    expect(stored({ ok: true, status: 201, result: { secret_ref: 'vault:providers/anthropic', stored: true, hint: '0001' } }).errors).toEqual([])
    expect(stored({ ok: true, status: 201, result: { secret_ref: 'vault:connectors/grafana', stored: true, hint: null } }).errors).toEqual([])
    expect(stored({ ok: true, status: 201, result: { secret_ref: 'vault:providers/anthropic', stored: true, hint: 'key-0001' } }).ok).toBe(false)
    expect(stored({ ok: true, status: 201, result: { secret_ref: 'vault:providers/anthropic', stored: true, hint: null, value: RAW_KEY } }).ok).toBe(false)
    expect(validator('VaultStatusResult')({ ok: true, status: 200, result: { backend: 'k8s-secret', writable: true, refs: ['vault:providers/anthropic', 'vault:connectors/grafana'] } }).errors).toEqual([])
    expect(validator('VaultStatusResult')({ ok: true, status: 200, result: { backend: 'aws', writable: true, refs: [] } }).ok).toBe(false)
    expect(validator('VaultDeletedResult')({ ok: true, status: 200, result: { secret_ref: 'vault:providers/anthropic', deleted: true } }).errors).toEqual([])
    // A provider and a connector name a vault reference as they name an openbao: one, and a key is still refused.
    const p = { provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: 'vault:providers/anthropic', key_hint: '••••0001' }
    expect(validator('WorkbenchProviderInput')(p).errors).toEqual([])
    for (const secret_ref of ['vault:agents/x', 'vault:providers/Bad', 'vault:providers/sk-abc', 'vault:' + RAW_KEY]) expect(validator('WorkbenchProviderInput')({ ...p, secret_ref }).ok, secret_ref).toBe(false)
    const connector = { id: 'grafana', name: 'Grafana', kind: 'grafana', endpoint_url: 'https://grafana.example.com', access_mode: 'read_only', secret_ref: 'vault:connectors/grafana', key_hint: null }
    expect(validator('WorkbenchConnectorInput')(connector).errors).toEqual([])
    // The ontology may carry its projection to PostgreSQL.
    const ontology = JSON.parse(readFileSync('src/lib/ontology.json', 'utf8'))
    const projection = { db_projected: true, db_sha256: 'a'.repeat(64), synced_at: at, source_sha256: 'a'.repeat(64), version: '2.0', kind_count: 14, predicate_count: 18, in_sync: true }
    expect(validator('OntologyResult')({ ok: true, status: 200, result: { ...ontology, projection, db_projected: true, db_sha256: 'a'.repeat(64), synced_at: at } }).errors).toEqual([])
    expect(validator('OntologyResult')({ ok: true, status: 200, result: { ...ontology, projection: { ...projection, db_sha256: 'short' } } }).ok).toBe(false)
    // Off, a write with a raw key in its body answers 503 with no-store and never the key.
    const res = await fetch(BASE + '/api/v1/workbench/secrets', { method: 'POST', headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' }, body: JSON.stringify({ namespace: 'providers', slug: 'anthropic', value: RAW_KEY }) })
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.text()).not.toContain(RAW_KEY)
  })
})

describe('a box\'s interactive terminal and watch view (spec 0058)', () => {
  const at = '2026-12-06T12:00:00.000000+00:00'
  const session = {
    session_id: `tty-${'a'.repeat(32)}`, box_id: 'bx-0123456789abcdef', transport: 'k8s', cols: 100, rows: 30, status: 'open', created_at: at,
    last_activity_at: at, expires_at: at, idle_timeout_seconds: 900, bytes_in: 3, bytes_out: 12, exit_code: null, close_reason: null,
  }
  it('a session, its output and the watch view are valid; loop-engine\'s ws_path and unknown fields are not passed on', () => {
    expect(validator('BoxTtySessionResult')({ ok: true, status: 201, result: { session } }).errors).toEqual([])
    expect(validator('BoxTtySessionResult')({ ok: true, status: 200, result: { session: { ...session, ws_path: '/workbench/boxes/x/tty/y' } } }).ok).toBe(false)
    expect(validator('BoxTtySessionResult')({ ok: true, status: 200, result: { session: { ...session, status: 'closed', exit_code: 0, close_reason: 'exited' } } }).errors).toEqual([])
    const out = validator('BoxTtyOutput')
    expect(out({ ok: true, status: 200, result: { session, output_b64: 'aGkNCg==', offset: 0, next_offset: 4, closed: false, truncated: false } }).errors).toEqual([])
    expect(out({ ok: true, status: 200, result: { session, output_b64: 'not base64!', offset: 0, next_offset: 4, closed: false, truncated: false } }).ok).toBe(false)
    const watch = validator('BoxWatchResult')
    const w = { box_id: 'bx-0123456789abcdef', enabled: false, status: 'disabled', bind: '127.0.0.1', port: 7681, detail: 'the watch sidecar is off', snapshot_b64: null }
    expect(watch({ ok: true, status: 200, result: w }).errors).toEqual([])
    expect(watch({ ok: true, status: 200, result: { ...w, status: 'asleep' } }).ok).toBe(false)
  })
  it('the request bodies take a size and at most 8192 characters of input, and nothing else', () => {
    expect(validator('BoxTtyOpen')({ cols: 120, rows: 40 }).errors).toEqual([])
    expect(validator('BoxTtyOpen')({ cols: 501 }).ok).toBe(false)
    const input = validator('BoxTtyInput')
    expect(input({ input: 'ls -la\r\u0003' }).errors).toEqual([])
    expect(input({ cols: 80, rows: 24 }).errors).toEqual([])
    for (const bad of [{}, { input: 'x'.repeat(8193) }, { rows: 0 }, { input: 'ls', command: 'ls' }]) expect(input(bad).ok, JSON.stringify(bad).slice(0, 40)).toBe(false)
  })
  it('the status read names the terminal transport, box tokens and watch default; a refusal may name box_tty_off', () => {
    const st = { live_enabled: true, target: 'c1', target_namespace: 'hub-agents', active_count: 0, max_active: 3, tty_transport: 'off', box_tokens_enabled: false, watch_default_enabled: false }
    expect(validator('BoxStatusResult')({ ok: true, status: 200, result: st }).errors).toEqual([])
    expect(validator('BoxStatusResult')({ ok: true, status: 200, result: { ...st, tty_transport: 'ssh' } }).ok).toBe(false)
    expect(validator('WorkbenchError')({ error: 'the box terminal is off (HUB_ENABLE_BOX_TTY)', reason: 'not_found', code: 'box_tty_off' }).errors).toEqual([])
  })
})
