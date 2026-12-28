import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import {
  AGENT_STATUSES, BOX_RUNTIMES, BOX_TARGETS, HANDLE, MODEL_ID, PROVIDER_KINDS, SLUG, checkAgent, checkKeyHint, checkSecretRef, loadWorkbench, readWorkbench,
} from '@/lib/workbench-control'
import {
  AGENT_ID_RE, AGENT_STATUS_CHOICES, BOX_RUNTIME_CHOICES, BOX_TARGET_CHOICES, CONNECTOR_TEMPLATES, HANDLE_RE, LOCK_PREFIX, MODEL_ID_RE, PROVIDER_KIND_CHOICES,
  PROVIDER_SLOTS, SKILLS, TEMPLATES, TOOLS, agentTab, connectTab, draftBody, filterModels, filterSkills, formatRule, looksLikeKey, money, newAgentBody,
  parseRule, toDraft, unsavedSlots, type WbAgent, type WbModel, type WbProvider, type WbUsage, type WorkbenchView,
} from '@/lib/workbench-catalog'
import { AgentsStudioClient } from '@/components/AgentsStudioClient'
import { ConnectClient } from '@/components/ConnectClient'
import { PROVIDER_CATALOG } from '@/lib/connect-catalog'

// Spec 0036: the A1 Agents Studio (/agents) and C1 Connect & Guardrails (/connect), their server-side first read, and
// the client rules they restate. The pages render on the server here; a loopback mock stands in for `loop-engine serve`.
const jar = vi.hoisted(() => ({ value: undefined as string | undefined, reads: 0 }))
vi.mock('next/headers', () => ({
  cookies: async () => { jar.reads++; return { get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) } },
}))
const { default: AgentsPage } = await import('@/app/agents/page')
const { default: ConnectPage } = await import('@/app/connect/page')
const { default: GuardrailsPage } = await import('@/app/connect/guardrails/page')

const SECRET = 'oidc-workbench-ui-secret'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-wb-ui-'))
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', username: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const T = '2026-12-04T09:00:00.000000Z'

const agent = (id: string, over: Partial<WbAgent> = {}): WbAgent => ({
  agent_id: id, display_name: id[0].toUpperCase() + id.slice(1), handle: `@${id}`, role: 'Builds things', status: 'idle', owner: 'the owner',
  soul_md: 'Ship small.', rules: ['[locked] Never push to main', 'Name the test'], skills: ['tdd', 'spec'], tools: ['hub_orient', 'git_worktree'],
  primary_model: 'claude-sonnet-5-5', fallback_model: null, rpm_limit: 30, daily_tokens_limit: 1000000, daily_cost_usd_limit: null,
  max_delegation_depth: 1, box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false, version: 3, created_at: T, updated_at: T, ...over,
})
const provider = (id: string, over: Partial<WbProvider> = {}): WbProvider => ({
  provider_id: id, display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: `openbao:c1/providers/${id}`,
  key_hint: '••••7Q2f', enabled: true, status: 'connected', latency_ms: 412, last_checked_at: T, has_secret_ref: true, created_at: T, updated_at: T, ...over,
})
const model = (id: string, prov = 'anthropic', enabled = true): WbModel => ({ model_id: id, provider_id: prov, display_name: id, context_window: 200000, capabilities: ['tools'], enabled, updated_at: T })
const usage = (cost: string | null): WbUsage => ({
  day_start: '2026-12-04T00:00:00Z', as_of: T, calls: 2, tokens_in: 1200, tokens_out: 340, tokens_total: 1540, priced_calls: cost === null ? 0 : 1, unpriced_calls: cost === null ? 2 : 1,
  cost_usd: cost, principals: 1, by_principal: [{ principal: 'builder', calls: 2, tokens_in: 1200, tokens_out: 340, tokens_total: 1540, priced_calls: 0, unpriced_calls: 2, cost_usd: cost }],
})
const view = (over: Partial<WorkbenchView> = {}): WorkbenchView => ({
  state: 'on', canWrite: true, agents: [agent('builder'), agent('reviewer', { status: 'running', daily_cost_usd_limit: '2.500000' })],
  providers: [provider('anthropic')], models: [model('claude-sonnet-5-5'), model('claude-haiku-5-5', 'anthropic', false)], usage: usage(null), notes: {}, ...over,
})
const OFF: WorkbenchView = { state: 'off', canWrite: false, agents: null, providers: null, models: null, usage: null, notes: {} }
const sheets = [{ id: 'builder', name: 'Builder', purpose: 'Builds specs' }, { id: 'reviewer', name: 'Reviewer', purpose: 'Reviews pull requests' }]
const studio = (v: WorkbenchView, extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(AgentsStudioClient, { view: v, sheets, sheetsNote: null, ...extra }))
const connect = (v: WorkbenchView, tab: ReturnType<typeof connectTab> = 'models', extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(ConnectClient, { view: v, initialTab: tab, ...extra }))

describe('the restated rules agree with the server\'s (spec 0036)', () => {
  it('lists the same statuses, runtimes, targets and kinds, and the same id, handle and model id patterns', () => {
    expect([...AGENT_STATUS_CHOICES].sort()).toEqual([...AGENT_STATUSES].sort())
    expect([...BOX_RUNTIME_CHOICES]).toEqual([...BOX_RUNTIMES])
    expect([...BOX_TARGET_CHOICES]).toEqual([...BOX_TARGETS])
    expect([...PROVIDER_KIND_CHOICES]).toEqual([...PROVIDER_KINDS])
    expect([AGENT_ID_RE.source, HANDLE_RE.source, MODEL_ID_RE.source]).toEqual([SLUG.source, HANDLE.source, MODEL_ID.source])
  })
  it('grants hub-mcp\'s tools by name, and every skill and tool is a short unique slug', () => {
    expect(TOOLS.filter((t) => t.group === 'hub-mcp').map((t) => t.id)).toEqual([
      'hub_orient', 'notebook_search', 'notebook_read', 'c1_read', 'github_read', 'graph_query', 'graph_stats',
      'loop_runs', 'loop_run_detail', 'loop_graphs', 'loop_start', 'loop_steer', 'loop_approve', 'loop_resume',
      'work_list', 'work_get', 'work_create', 'work_claim', 'work_update', 'work_handoff', 'work_release', 'work_comment',
      'ontology_read', 'facts_neighbors', 'facts_path', 'facts_blast_radius', 'facts_contradictions', 'rag_search', 'facts_assert',
      'chat_list_threads', 'chat_read_thread', 'chat_send', 'approval_list', 'approval_decide', 'gateway_policy_status',  // spec 0078
      'gateway_list_tools', 'gateway_invoke',  // spec 0080
      'hub_capability_list', 'hub_capability_query',  // ASK-25
    ])
    expect(TOOLS.filter((t) => t.group === 'worker').map((t) => t.id)).toEqual(['git_worktree', 'test_runner', 'safe_fetch'])
    expect(TOOLS.filter((t) => t.writes).map((t) => t.id)).toEqual(['loop_start', 'loop_steer', 'loop_approve', 'loop_resume',
      'work_create', 'work_claim', 'work_update', 'work_handoff', 'work_release', 'work_comment', 'facts_assert', 'chat_send',
      'approval_decide', 'gateway_invoke', 'git_worktree'])
    const ids = [...SKILLS.map((s) => s.slug), ...TOOLS.map((t) => t.id)]
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9_-]{1,40}$/)
    // Spec 0042: the skills are jonhill90/skills at the pinned commit, in its six categories.
    expect(new Set(SKILLS.map((s) => s.category))).toEqual(new Set(['planning', 'verification', 'engineering', 'orchestration', 'knowledge', 'integrations']))
    expect(SKILLS).toHaveLength(44)
  })
  it('every template makes a body the server takes, and a bad id, name or handle is refused before any call', () => {
    for (const t of TEMPLATES) {
      const b = newAgentBody(t, 'agent-1', ' Agent One ', '')
      expect('body' in b, t.id).toBe(true)
      if ('body' in b) { expect(b.body).toMatchObject({ agent_id: 'agent-1', display_name: 'Agent One', handle: '@agent-1', status: 'draft' }); expect(() => checkAgent(b.body, null)).not.toThrow() }
    }
    expect(newAgentBody(TEMPLATES[3], 'Bad Id', 'x', '')).toEqual({ error: expect.stringContaining('Agent id') })
    expect(newAgentBody(TEMPLATES[3], 'ok', '  ', '')).toEqual({ error: expect.stringContaining('Display name') })
    expect(newAgentBody(TEMPLATES[3], 'ok', 'Ok', 'nohandle')).toEqual({ error: expect.stringContaining('Handle') })
  })
  it('a draft saves as a PUT body the server takes: an empty cost cap is null (unset), never 0, and the version read goes with it', () => {
    const a = agent('builder', { daily_cost_usd_limit: '2.500000' })
    const d = toDraft(a)
    expect(d.daily_cost_usd_limit).toBe('2.5')
    const b = draftBody({ ...d, daily_cost_usd_limit: '' }, a.version)
    expect('body' in b && b.body).toMatchObject({ daily_cost_usd_limit: null, version: 3, primary_model: 'claude-sonnet-5-5', fallback_model: null })
    if ('body' in b) expect(() => checkAgent(b.body, 'builder')).not.toThrow()
    expect(draftBody({ ...d, daily_cost_usd_limit: '0' }, 3)).toMatchObject({ body: { daily_cost_usd_limit: '0' } })
    expect(draftBody({ ...d, daily_cost_usd_limit: '12345' }, 3)).toEqual({ error: expect.stringContaining('USD cap') })
    expect(draftBody({ ...d, max_delegation_depth: '6' }, 3)).toEqual({ error: expect.stringContaining('0 to 5') })
    expect(draftBody({ ...d, rpm_limit: '-1' }, 3)).toEqual({ error: expect.stringContaining('Requests / min') })
    expect(draftBody({ ...d, handle: 'x' }, 3)).toEqual({ error: expect.stringContaining('Handle') })
    expect(draftBody({ ...d, owner: ' ' }, 3)).toEqual({ error: 'Owner is required' })
  })
  it('a locked rule keeps its lock in its saved text, and toggles back', () => {
    expect(parseRule('[locked] Never push')).toEqual({ text: 'Never push', locked: true })
    expect(parseRule('Name the test')).toEqual({ text: 'Name the test', locked: false })
    expect(formatRule('Never push', true)).toBe(`${LOCK_PREFIX}Never push`)
    expect(parseRule(formatRule('x', false))).toEqual({ text: 'x', locked: false })
  })
  it('the provider slots name only references, which the server takes; a key typed in is caught first', () => {
    for (const s of PROVIDER_SLOTS) { expect(() => checkSecretRef(s.secret_ref || null)).not.toThrow(); expect(looksLikeKey(s.secret_ref)).toBe(false) }
    expect(() => checkKeyHint('••••7Q2f')).not.toThrow()
    expect(looksLikeKey('sk-ant-api03-' + 'Zq9'.repeat(20))).toBe(true)
    expect(looksLikeKey('ghp_abcdef')).toBe(true)
    // Spec 0049: the local Ollama server is offered once, as the open-weight preset local-ollama, not as a slot too.
    expect(unsavedSlots([{ provider_id: 'anthropic' }]).map((s) => s.provider_id)).toEqual(['openai', 'omniroute', 'openrouter'])
  })
  it('money says "Not reported" for an unknown cost, never a made-up amount', () => {
    expect(money(null)).toBe('Not reported')
    expect(money('0.000000')).toBe('$0.00')
    expect(money('14.750000')).toBe('$14.75')
    expect(money('0.004200')).toBe('$0.0042')
    expect(connectTab('policies')).toBe('policies')
    expect(connectTab('nope')).toBe('models')
    expect(agentTab('box')).toBe('box')
    expect(agentTab(undefined)).toBe('identity')
  })
  it('filters skills by words, category and the chosen ones, and models by words, provider and switch', () => {
    expect(filterSkills('tmux', 'all').map((s) => s.slug)).toEqual(['tmux'])
    expect(filterSkills('', 'knowledge').every((s) => s.category === 'knowledge')).toBe(true)
    expect(filterSkills('', 'all', ['spec', 'tdd'], true).map((s) => s.slug)).toEqual(['spec', 'tdd'])
    const ms = [model('a1'), model('b1', 'openai'), model('a2', 'anthropic', false)]
    expect(filterModels(ms, '', ['anthropic'], false).map((m) => m.model_id)).toEqual(['a1', 'a2'])
    expect(filterModels(ms, '', [], true).map((m) => m.model_id)).toEqual(['a1', 'b1'])
    expect(filterModels(ms, 'b1', [], false).map((m) => m.model_id)).toEqual(['b1'])
  })
})

describe('the A1 Agents Studio (spec 0036)', () => {
  it('shows the roster with brand marks, handles, models and status, the selected agent\'s workbench and the fleet summary', () => {
    const html = studio(view())
    expect(html).toMatch(/<strong>Agents<\/strong><span class="wb-count">2<\/span>/)
    // Spec 0049: the agent's tile is its model's maker's mark (Anthropic for claude-sonnet-5-5), never its initials.
    expect(html).toMatch(/<span class="wb-mono st-idle" aria-hidden="true"><svg viewBox="0 0 24 24"[^>]*data-brand="anthropic"/)
    expect(html).toContain('<small>@builder · claude-sonnet-5-5</small>')
    expect(html).toContain('href="/agents/builder"')
    expect(html).toMatch(/class="wb-ag on"/)
    for (const t of ['Identity &amp; Soul', 'Skills', 'Tools &amp; MCP', 'Model &amp; Policy', 'Box / Sandbox']) expect(html).toContain(t)
    expect(html).toContain('<span class="wb-ver">v3</span>')
    expect(html).toMatch(/<textarea aria-label="SOUL.md"[^>]*>Ship small.<\/textarea>/)
    expect(html).toContain('Never push to main')
    expect(html).toContain('class="wb-ibtn x" disabled="" aria-label="Remove rule 1" title="Unlock before removing"')
    // The fleet summary: usage with no reported cost is "Not reported", never $0.
    expect(html).toMatch(/<dt>Spend today<\/dt><dd>Not reported<\/dd>/)
    expect(html).toMatch(/<dt>Configured boxes<\/dt><dd>2<\/dd>/)
    expect(html).not.toContain('$14.75')
    // An admin: New Agent on; Save waits for a change.
    expect(html).toMatch(/<button type="button" class="btn primary sm wb-new" title="Create a workbench agent">/)
    expect(html).toMatch(/<button type="button" class="btn primary sm" disabled="" title="Nothing to save">/)
    expect(html).not.toContain('<fieldset class="wb-fs" disabled=""')
  })
  it('shows a viewer the same studio read-only: New Agent, Save and Delete off with a reason, the fields disabled', () => {
    const html = studio(view({ canWrite: false }))
    expect(html).toMatch(/class="btn primary sm wb-new" disabled="" title="Read-only: changes need loop control on and an admin \(lab-admins\)"/)
    expect(html).toMatch(/<button type="button" class="btn sm" disabled="" title="Read-only[^"]*"><svg[^>]*>.*?<\/svg>Delete<\/button>/)
    expect(html).toContain('<fieldset class="wb-fs" disabled="">')
    expect(html).not.toContain('Unsaved changes')
  })
  it('the skills, tools, policy and box tabs show what the agent has', () => {
    const skills = studio(view(), { initialTab: 'skills' })
    expect(skills).toMatch(/class="wb-sk on" aria-pressed="true" title="[^"]*"><span class="wb-ck" aria-hidden="true"><\/span><span class="wb-sk-t"><b>tdd<\/b>/)
    expect(skills).toMatch(/<span class="wb-cnt"><b>2<\/b> selected<\/span>/)
    const tools = studio(view(), { initialTab: 'tools' })
    expect(tools).toMatch(/hub-mcp <small>1 \/ 39 granted/)
    expect(tools).toContain('role="switch" aria-checked="true" aria-label="Grant hub_orient"')
    expect(tools).toContain('role="switch" aria-checked="false" aria-label="Grant loop_start"')
    const policy = studio(view(), { initialTab: 'policy' })
    expect(policy).toContain('<option value="claude-sonnet-5-5" selected="">claude-sonnet-5-5 · anthropic</option>')
    expect(policy).toContain('claude-haiku-5-5 · anthropic (off)')
    expect(policy).toMatch(/Daily USD cap<\/span><input inputMode="decimal" placeholder="Unset" value=""\/>/)
    const box = studio(view(), { initialTab: 'box' })
    expect(box).toContain('role="radio" aria-checked="true" class="wb-tgt"><b>k8s-job</b>')
    expect(box).toContain('GUI / VNC profile')
    expect(box).toContain('otherwise a launch is a dry run that builds it and applies nothing') // spec 0046
    expect(box).toContain('Live Box &amp; Watch')
    expect(box).toContain('K8s Job &amp; NetworkPolicy Spec')
  })
  it('with no workbench agent, prompts New Agent; the drawer offers the four templates', () => {
    const empty = studio(view({ agents: [] }))
    // Spec 0053: the empty roster shows the starter blueprints (six since spec 0062), each marked not yet activated.
    expect(empty).toContain('No workbench agent yet.')
    expect(empty).toContain('data-starter-blueprints="6"')
    expect(empty.match(/Starter blueprint · not yet activated/g)?.length).toBeGreaterThanOrEqual(6)
    expect(empty).toMatch(/<span class="wb-count">0<\/span>/)
    expect(empty).toContain('<dt>Configured boxes</dt><dd>0</dd>')
    const drawer = studio(view(), { initialNew: true })
    expect(drawer).toContain('role="dialog" aria-modal="true" aria-labelledby="wb-new-title"')
    for (const t of ['Builder', 'Reviewer', 'Researcher', 'Blank']) expect(drawer).toContain(`<b>${t}</b>`)
    // A viewer never gets the drawer, even asked for it.
    expect(studio(view({ canWrite: false }), { initialNew: true })).not.toContain('wb-new-title')
  })
  it('with loop control off or no session, says Not connected and still lists the agent sheets', () => {
    const off = studio(OFF)
    expect(off).toContain('<strong>Not connected.</strong> Loop control is off')
    expect(off).toContain('data-starter-blueprints="6"')
    expect(off).toContain('LOOP_ENGINE_API_URL is not set')
    expect(off).toMatch(/<span class="wb-count">—<\/span>/)
    expect(off).toContain('<dt>Spend today</dt><dd>Unavailable</dd>')
    for (const s of sheets) expect(off).toContain(`href="/agents/${s.id}"`)
    expect(off).toMatch(/class="btn primary sm wb-new" disabled=""/)
    expect(studio({ ...OFF, state: 'signed_out' })).toContain('Sign in to read the workbench.')
    expect(studio({ ...view(), agents: null, notes: { agents: 'loop-engine could not be reached' } })).toContain('The workbench agents cannot be read: loop-engine could not be reached.')
  })
})

describe('C1 Connect & Guardrails (spec 0036)', () => {
  it('shows each saved provider with its live status, latency and reference, and a slot for each common one not saved', () => {
    const html = connect(view({ providers: [provider('anthropic'), provider('openai', { display_name: 'OpenAI', kind: 'openai', status: 'not_connected', latency_ms: null, last_checked_at: null, key_hint: null }), provider('ollama', { display_name: 'Local Ollama', kind: 'ollama', base_url: 'http://localhost:11434', status: 'not_connected', latency_ms: null, secret_ref: null, key_hint: null })] }))
    expect(html).toContain('<b>Anthropic</b><small>Anthropic API · anthropic</small>')
    expect(html).toContain('<span class="wb-pill ps-connected"><span class="wb-dot" aria-hidden="true"></span>connected</span>')
    expect(html).toContain('<dd>412 ms</dd>')
    expect(html).toContain('<span class="wb-pill ps-not_connected"><span class="wb-dot" aria-hidden="true"></span>not connected</span>')
    expect(html).toContain('<dd>Not tested</dd>')
    // Probed, with no answer: not "Not tested".
    expect(html).toContain('<dd>No answer</dd>')
    expect(html).toContain('<code>no secret_ref</code>')
    expect(html).toContain('<code>openbao:c1/providers/anthropic</code><span class="wb-hintkey">••••7Q2f</span>')
    for (const s of ['OmniRoute Gateway', 'OpenRouter']) expect(html).toContain(`<b>${s}</b>`)
    // Spec 0049: one grid: every catalog entry not saved (the saved ollama, a local server, takes local-ollama's place too).
    expect(html.match(/class="wb-pv off"/g)?.length).toBe(PROVIDER_CATALOG.length - 3)
    expect(html).toMatch(/>Test<\/button>/)
    expect(html).toMatch(/>Configure<\/button>/)
    expect(html).toContain('aria-label="Remove anthropic"')
  })
  it('lists the models with real switches and one single-screen view switcher per route (zero duplicate cx-nav strip)', () => {
    const html = connect(view())
    expect(html).not.toContain('class="cx-nav"')
    expect(html).toContain('data-testid="connect-view-switcher"')
    expect(html).toContain('Providers &amp; Models')
    expect(html).toContain('Provider c1 Egress')
    expect(html).toContain('Available Models')
    expect(html).toContain('role="switch" aria-checked="true" aria-label="Disable claude-sonnet-5-5"')
    expect(html).toContain('role="switch" aria-checked="false" aria-label="Enable claude-haiku-5-5"')
    expect(html).toContain('<td class="num">200K</td>')
    expect(html).toMatch(/<span class="wb-cnt"><b>1<\/b> \/ 2 on<\/span>/)
    const integrations = connect(view(), 'connectors')
    expect(integrations).not.toContain('class="cx-nav"')
    for (const c of CONNECTOR_TEMPLATES) expect(integrations).toContain(`<b>${c.name}</b>`)
    expect(integrations).not.toMatch(/uptime|p50|99\.9|Planned seam/)
    const mcp = connect(view(), 'marketplace', { initialExtensionsView: 'mcp' })
    expect(mcp).toContain('39 tools')
    const sk = connect(view(), 'marketplace')
    for (const s of SKILLS) expect(sk).toContain(`<b>${s.slug}</b>`)
    expect(connectTab('skills')).toBe('marketplace')
  })
  it('Policies & Spend shows the ledger\'s numbers, "Not reported" for a null cost, the gate and each agent\'s ceilings', () => {
    const html = connect(view(), 'policies')
    expect(html).toMatch(/Calls today<\/div><div class="n">2<\/div>/)
    expect(html).toMatch(/Tokens today<\/div><div class="n">1,540<\/div>/)
    expect(html).toMatch(/Spend today<\/div><div class="n absent">Not reported<\/div><small class="muted">0 priced, 2 unpriced<\/small>/)
    expect(html).toContain('<code class="wb-mid">builder</code>')
    expect(html).toContain('Deny-all by default')
    expect(html).toContain('<span class="muted">Unset</span>')
    expect(html).toContain('<td class="num">$2.5</td>')
    expect(html).not.toContain('$14.75')
    expect(connect(view({ usage: usage('14.750000') }), 'policies')).toMatch(/Spend today<\/div><div class="n">\$14.75<\/div>/)
  })
  it('the provider modal says keys are never stored, and a viewer gets no change button', () => {
    const modal = connect(view(), 'models', { initialModal: true })
    expect(modal).toContain('role="dialog" aria-modal="true" aria-labelledby="wb-pm-title"')
    expect(modal).toContain('Raw API keys are never sent to or stored in PostgreSQL; reference a secret in OpenBao or an environment variable.')
    for (const f of ['Provider ID', 'Display Name', 'Kind', 'Base URL', 'Secret Ref', 'Key Hint (masked, optional)']) expect(modal).toContain(`<span>${f}</span>`)
    expect(modal).not.toMatch(/type="password"|name="api_?key"|Paste (your|the) key/i)
    const ro = connect(view({ canWrite: false }), 'models', { initialModal: true })
    expect(ro).not.toContain('wb-pm-title')
    expect(ro).toContain('<strong>Read-only.</strong>')
    for (const m of ro.matchAll(/<button[^>]*>(?:<svg[^>]*>.*?<\/svg>)?(Test|Configure|Connect|Add Model)<\/button>/g)) expect(m[0], m[1]).toContain('disabled=""')
    expect(ro).toMatch(/role="switch" aria-checked="true" aria-label="Disable claude-sonnet-5-5" class="wb-switch" disabled=""/)
  })
  it('with loop control off, says Not connected, shows the slots to connect and no number', () => {
    const html = connect(OFF)
    expect(html).toContain('<strong>Not connected.</strong> Loop control is off: LOOP_ENGINE_API_URL is not set')
    expect(html.match(/class="wb-pv off"/g)?.length).toBe(PROVIDER_CATALOG.length)
    expect(html).toContain('Not connected: the models are read from loop-engine once loop control is on.')
    const pol = connect(OFF, 'policies')
    expect(pol).toContain('<strong>Unavailable.</strong>')
    expect(pol).not.toMatch(/class="n"/)
  })
})

// --- the server-side first read, against a loopback mock of loop-engine ---------------------------------------------------

let server: Server
let BASE = ''
let replies: Record<string, { status: number; body: unknown }> = {}
let calls: string[] = []
beforeAll(async () => {
  server = createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`)
    const r = replies[req.url ?? ''] ?? { status: 404, body: { error: 'no' } }
    res.writeHead(r.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(r.body))
  })
  BASE = await new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
})
afterAll(() => { server.closeAllConnections(); server.close() })
const ENV_KEYS = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'LOOP_ENGINE_API_URL', 'LOOP_ENGINE_API_TOKEN_FILE', 'LOOP_ENGINE_ADMIN_GROUPS']
const live = () => {
  replies = {
    '/workbench/agents': { status: 200, body: { agents: [agent('builder'), { ...agent('rogue'), status: 'flying' }] } },
    '/workbench/providers': { status: 200, body: { providers: [{ ...provider('anthropic'), extra: 'dropped' }] } },
    '/workbench/models': { status: 200, body: { models: [model('claude-sonnet-5-5')] } },
    '/workbench/usage': { status: 200, body: usage(null) },
  }
}

describe('the pages\' server-side read (spec 0036)', () => {
  beforeEach(() => {
    Object.assign(process.env, { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: 'https://hub.example.com' })
    jar.value = undefined; jar.reads = 0; calls = []; live()
  })
  afterEach(() => { for (const k of ENV_KEYS) delete process.env[k] })

  it('with LOOP_ENGINE_API_URL unset, reads no cookie and calls nothing; both pages say Not connected', async () => {
    jar.value = session(['lab-admins'])
    expect(await loadWorkbench(() => { throw new Error('read the cookie') })).toEqual(OFF)
    const a = renderToStaticMarkup(await AgentsPage({ searchParams: Promise.resolve({}) }))
    // Spec 0049: spec 0036's ?tab=policies is sent on to its own section, which reads the same.
    await expect(ConnectPage({ searchParams: Promise.resolve({ tab: 'policies' }) })).rejects.toMatchObject({ digest: expect.stringContaining(';/connect/guardrails;') })
    const c = renderToStaticMarkup(await GuardrailsPage({}))
    // /agents opens on the Roster tab (the live card grid): the 'Not connected.' note is the studio's (Edit workbench agents),
    // so the page itself is checked for the roster pane + the agent links, and the studio for the note.
    expect(a).toContain('data-testid="agents-roster-pane"')
    expect(renderToStaticMarkup(createElement(AgentsStudioClient, { view: OFF, sheets: [], sheetsNote: null }))).toContain('<strong>Not connected.</strong>')
    expect(a).toContain('href="/agents/builder"')
    expect(c).toContain('<strong>Not connected.</strong>')
    expect(c).toContain('Guardrails &amp; Vault</h1>')
    expect(c).not.toContain('class="cx-nav"')
    expect(jar.reads).toBe(0)
    expect(calls).toEqual([])
    expect((await readWorkbench('agents.list', session(['lab-admins']))).status).toBe(503)
  })

  it('with no valid session, is signed_out and calls nothing', async () => {
    process.env.LOOP_ENGINE_API_URL = BASE
    for (const c of [undefined, 'junk']) expect((await loadWorkbench(() => c)).state).toBe('signed_out')
    expect((await readWorkbench('usage', undefined)).status).toBe(401)
    expect(calls).toEqual([])
  })

  it('reads the four lists at once for an admin (canWrite) and a viewer (read-only), each answer checked', async () => {
    process.env.LOOP_ENGINE_API_URL = BASE
    replies['/workbench/agents'] = { status: 200, body: { agents: [agent('builder')] } }
    const admin = await loadWorkbench(() => session(['lab-admins']))
    expect(calls.sort()).toEqual(['GET /workbench/agents', 'GET /workbench/models', 'GET /workbench/providers', 'GET /workbench/usage'])
    expect(admin).toMatchObject({ state: 'on', canWrite: true, notes: {} })
    expect(admin.agents?.map((a) => a.agent_id)).toEqual(['builder'])
    expect(admin.providers?.[0]).not.toHaveProperty('extra')
    expect(admin.usage?.cost_usd).toBeNull()
    expect((await loadWorkbench(() => session(['lab-viewers']))).canWrite).toBe(false)
  })

  it('a list that fails or is out of shape is null with its sentence; the others still show', async () => {
    process.env.LOOP_ENGINE_API_URL = BASE
    replies['/workbench/models'] = { status: 503, body: { error: 'internal detail', reason: 'loop_api_unavailable' } }
    const v = await loadWorkbench(() => session(['lab-admins']))
    expect(v.agents).toBeNull()
    expect(v.notes.agents).toBe('loop-engine\'s answer could not be read')
    expect(v.models).toBeNull()
    expect(v.notes.models).toBe('loop-engine or its workbench store is unavailable')
    expect(JSON.stringify(v)).not.toContain('internal detail')
    expect(v.providers).toHaveLength(1)
  })

  it('/agents and /connect render the live studio and connect page for a signed-in admin', async () => {
    process.env.LOOP_ENGINE_API_URL = BASE
    replies['/workbench/agents'] = { status: 200, body: { agents: [agent('builder'), agent('scout', { status: 'paused' })] } }
    jar.value = session(['lab-admins'])
    const a = renderToStaticMarkup(await AgentsPage({ searchParams: Promise.resolve({ agent: 'scout', tab: 'skills' }) }))
    expect(a).toContain('<h1>')
    expect(a).toMatch(/class="wb-ag on"><button type="button" class="wb-ag-pick" aria-pressed="true"><span class="wb-mono st-paused" aria-hidden="true"><svg[^>]*data-brand="anthropic"/)
    expect(a).toMatch(/id="wb-tab-skills" aria-selected="true"/)
    expect(a).toMatch(/class="btn primary sm wb-new" title="Create a workbench agent"/)
    const c = renderToStaticMarkup(await ConnectPage({ searchParams: Promise.resolve({}) }))
    expect(c).toContain('<b>Anthropic</b>')
    expect(c).toContain('aria-label="Disable claude-sonnet-5-5"')
    expect(jar.reads).toBe(2)
  })
})

describe('the shell and the styles (spec 0036)', () => {
  const css = readFileSync('src/styles/app.css', 'utf8')
  it('the menu\'s Connect link has the Plug icon, and the studio keeps a 260px roster that stacks on a phone', () => {
    // Spec 0081 + W41: Plug icon is bound in HUB_ICONS (hub-icons.ts) and used by the Connect drawer in hub-workspace-doc.ts.
    expect(readFileSync('src/components/studio/hub-icons.ts', 'utf8')).toMatch(/plug: Plug,/)
    expect(readFileSync('src/lib/hub-workspace-doc.ts', 'utf8')).toContain("id: 'connect', label: 'Connect', icon: 'plug'")
    expect(css).toMatch(/\.wb-studio \{[^}]*grid-template-columns: 260px minmax\(0, 1fr\);/)
    expect(css).toMatch(/@media \(max-width: 860px\) \{\s*\.wb-studio \{ grid-template-columns: minmax\(0, 1fr\);/)
    expect(css).toMatch(/\.wb-table-scroll \{ position: relative;[^}]*overflow-x: auto;/)
  })
  it('a server page calls nothing from a client module: it imports only components and types from one', () => {
    // A function exported from a 'use client' file cannot run on the server (it answers 500 at run time, not in a test).
    const client = new Set(['AgentsStudioClient', 'ConnectClient'])
    for (const f of ['src/app/agents/page.tsx', 'src/app/connect/page.tsx']) {
      for (const m of readFileSync(f, 'utf8').matchAll(/import \{([^}]+)\} from '@\/components\/(\w+)'/g)) {
        if (!client.has(m[2])) continue
        for (const name of m[1].split(',').map((x) => x.trim()).filter(Boolean)) expect(name, `${f}: ${name}`).toMatch(/^(type [A-Z]\w*|[A-Z]\w*)$/)
      }
    }
    for (const f of ['src/components/AgentsStudioClient.tsx', 'src/components/ConnectClient.tsx']) expect(readFileSync(f, 'utf8').startsWith("'use client'"), f).toBe(true)
  })
  it('the components change data only through /api/v1/workbench with the action header', () => {
    const api = readFileSync('src/components/workbench-api.ts', 'utf8')
    expect(api).toContain("'x-central-hub-action': '1'")
    expect(api).toContain("credentials: 'same-origin'")
    for (const f of ['src/components/AgentsStudioClient.tsx', 'src/components/ConnectClient.tsx']) {
      const src = readFileSync(f, 'utf8')
      expect(src, f).not.toMatch(/fetch\(/)
      for (const m of src.matchAll(/'(\/api\/[^']+)'/g)) expect(m[1], f).toMatch(/^\/api\/v1\/workbench\//)
    }
  })
})
