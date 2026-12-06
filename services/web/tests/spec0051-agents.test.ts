import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import AgentPage from '@/app/agents/[agent]/page'
import { loadAgents } from '@/lib/agents'
import { buildAgentCharacter } from '@/lib/agent-character'
import { BOX_STARTER_BLUEPRINTS, SEGMENTS, STARTER_BLUEPRINTS, fleetCards, fleetCounts, statSheet, toSegments } from '@/lib/agent-fleet'
import { IMAGE_PRESETS } from '@/lib/box-template-preview'
import { TEMPLATES, newAgentBody, type WbAgent, type WorkbenchView } from '@/lib/workbench-catalog'
import type { Fact, FactAnswer, RunList, RunSummary } from '@/lib/hub'
import { AgentsStudioClient } from '@/components/AgentsStudioClient'
import { BoxTemplateBuilder, draftProblems } from '@/components/BoxTemplateBuilder'
import { StatSheet20 } from '@/components/AgentFleet'

// Spec 0051: /agents' Agent Fleet Studio, its starter blueprints (agents and boxes) and /agents/[agent]'s 20-segment stat sheet.
const T = '2026-12-04T09:00:00.000000Z'
const agent = (id: string, over: Partial<WbAgent> = {}): WbAgent => ({
  agent_id: id, display_name: id[0].toUpperCase() + id.slice(1), handle: `@${id}`, role: 'Builds things', status: 'idle', owner: 'Jon',
  soul_md: '', rules: [], skills: ['tdd', 'spec'], tools: ['hub_orient', 'git_worktree'], primary_model: 'claude-sonnet-5-5', fallback_model: null,
  rpm_limit: 30, daily_tokens_limit: 1000000, daily_cost_usd_limit: null, max_delegation_depth: 1, box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false,
  version: 1, created_at: T, updated_at: T, ...over,
})
const providers = [{ provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic' as const, base_url: 'https://api.anthropic.com', secret_ref: null, key_hint: null, enabled: true, status: 'connected' as const, latency_ms: null, last_checked_at: null, has_secret_ref: false, created_at: T, updated_at: T }]
const models = [{ model_id: 'claude-sonnet-5-5', provider_id: 'anthropic', display_name: 'Sonnet', context_window: 200000, capabilities: [], enabled: true, updated_at: T }]
const view = (over: Partial<WorkbenchView> = {}): WorkbenchView => ({
  state: 'on', canWrite: true, providers, models, usage: null, notes: {},
  agents: [agent('builder'), agent('reviewer', { status: 'running', box_runtime: 'none', connector_ids: ['grafana'] }), agent('scout', { status: 'paused' }), agent('drafty', { status: 'draft', skills: [], tools: [], box_runtime: 'none' })],
  ...over,
})
const OFF: WorkbenchView = { state: 'off', canWrite: false, agents: null, providers: null, models: null, usage: null, notes: {} }
const studio = (v: WorkbenchView, extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(AgentsStudioClient, { view: v, sheets: [], sheetsNote: null, ...extra }))
const run = (status: RunSummary['status'], mins: number): RunSummary => ({ run_id: `r-${status}-${mins}`, graph_id: 'g', status, final_node: null, total_tokens_in: 0, total_tokens_out: 0, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', finished_at: new Date(Date.parse('2026-12-01T00:00:00Z') + mins * 60000).toISOString(), receipt_sha256: null })

describe('the Agent Fleet Studio (spec 0051)', () => {
  it('gives each agent a scene by its status, its brand mark and its box, connector and skill chips', () => {
    const cards = fleetCards(view().agents!, models, providers, [{ id: 'grafana', name: 'Grafana' } as never])
    expect(cards.map((c) => [c.id, c.scene])).toEqual([['builder', 'rings'], ['reviewer', 'radar'], ['scout', 'heartbeat'], ['drafty', 'orbit']])
    expect(cards[0].slug).toBe('anthropic')
    expect(cards[0].chips.map((c) => `${c.kind}:${c.label}`)).toEqual(['box:k8s-job · c1', 'skill:tdd', 'skill:spec', 'tool:hub_orient', 'tool:git_worktree'])
    expect(cards[1].chips[0]).toEqual({ kind: 'connector', label: 'Grafana' })
    expect(cards[3].chips).toEqual([])
    expect(fleetCounts(cards)).toEqual({ radar: 1, heartbeat: 1, orbit: 1, rings: 1 })
    expect(fleetCards([agent('x', { skills: ['a', 'b', 'c', 'd', 'e', 'f'] })], null, null)[0].more).toBe(4)
  })

  it('renders the fleet above the roster: one live SVG scene a card, its pill, and a pick selects the agent', () => {
    const html = studio(view())
    expect(html).toContain('aria-label="Agent Fleet Studio"')
    expect(html.indexOf('Agent Fleet Studio')).toBeLessThan(html.indexOf('class="wb-studio"'))
    for (const s of ['radar', 'heartbeat', 'orbit', 'rings']) expect(html).toContain(`class="af-scene af-${s}"`)
    expect(html).toMatch(/class="af-card st-idle on" aria-pressed="true"/)
    expect(html).toContain('<span class="wb-pill st-running"><span class="wb-dot" aria-hidden="true"></span>running</span>')
    expect(html).toContain('4 agents · 1 running · 1 paused · 1 draft · 1 idle')
    expect(html).toContain('data-brand="anthropic"')
    expect(html).not.toContain('aria-label="Starter blueprints"')
  })

  it('shows the starter blueprints when no agent is saved or loop control is off, read-only for a viewer', () => {
    const empty = studio(view({ agents: [] }))
    expect(empty).toContain('aria-label="Starter blueprints"')
    expect(empty).toContain('No workbench agent is saved yet.')
    expect(empty.match(/>Use Blueprint<\/button>/g)?.length).toBe(STARTER_BLUEPRINTS.length)
    expect(empty).not.toMatch(/class="btn sm af-use" disabled=""/)
    const off = studio(OFF)
    expect(off).toContain('aria-label="Starter blueprints"')
    expect(off).toContain('<h2>Not connected</h2>')
    expect(off.match(/class="btn sm af-use" disabled="" title="Read-only: changes need loop control on and an admin \(lab-admins\)"/g)?.length).toBe(STARTER_BLUEPRINTS.length)
    for (const b of STARTER_BLUEPRINTS) expect(off).toContain(`<b>${b.template.label}</b>`)
    expect(off).not.toContain('aria-label="Agent Fleet Studio"')
  })

  it('a blueprint is the drawer\'s own template, pre-filled, and makes a body the server takes only on Create', () => {
    expect(STARTER_BLUEPRINTS.map((b) => b.template)).toEqual(TEMPLATES.filter((t) => t.id !== 'blank'))
    for (const b of STARTER_BLUEPRINTS) {
      const body = newAgentBody(b.template, b.prefill.agent_id, b.prefill.display_name, b.prefill.handle)
      expect('body' in body && body.body).toMatchObject({ agent_id: b.prefill.agent_id, handle: b.prefill.handle, status: 'draft' })
    }
    // The studio's code opens the drawer with the blueprint and saves through the same POST as before, nowhere else.
    const src = readFileSync('src/components/AgentsStudioClient.tsx', 'utf8')
    expect(src).toContain('useState(blueprint?.template ?? TEMPLATES[0])')
    expect(src.match(/send<[^>]*>\('POST', '\/api\/v1\/workbench\/agents'/g)?.length).toBe(1)
    expect(readFileSync('src/lib/agent-fleet.ts', 'utf8')).not.toMatch(/\bfetch\(|send\(/)
  })

  it('every box blueprint is a preset image and passes the builder\'s checks; the builder lists them, unsaved', () => {
    expect(BOX_STARTER_BLUEPRINTS.map((b) => b.draft.egress_policy)).toEqual(['loop_engine_only', 'https_allowlist', 'deny_all'])
    for (const b of BOX_STARTER_BLUEPRINTS) {
      expect(draftProblems(b.draft), b.id).toEqual({})
      expect(IMAGE_PRESETS.map((p) => p.image)).toContain(b.draft.base_image)
    }
    expect(BOX_STARTER_BLUEPRINTS[1].draft.allowed_hosts).toEqual(['github.com', 'pypi.org'])
    const html = renderToStaticMarkup(createElement(BoxTemplateBuilder, { templates: [], agents: [], canWrite: false }))
    expect(html).toContain('Starter blueprints <span class="muted">built in, not saved</span>')
    for (const b of BOX_STARTER_BLUEPRINTS) expect(html).toContain(`<b>${b.label}</b>`)
  })
})

describe('the 20-segment stat sheet (spec 0051)', () => {
  it('says unmeasured, never a number, when no fact or finished run is linked', () => {
    const lines = statSheet({ facts: [], runs: [run('RUNNING', 5)], fieldsKnown: { known: 0, total: 0 } })
    expect(lines.map((l) => l.label)).toEqual(['Evidence Rigor', 'Speed', 'Tool Coverage', 'Policy Compliance', 'Completion Rate'])
    for (const l of lines) { expect(l.measured).toBe(false); expect(l.segments).toBe(0) }
    const html = renderToStaticMarkup(createElement(StatSheet20, { lines }))
    expect(html.match(/>unmeasured</g)?.length).toBe(5)
    expect(html.match(/<i( style="[^"]*")?><\/i>/g)?.length).toBe(5 * SEGMENTS)
  })

  it('measures each line as a share in 20 segments, with the count it comes from', () => {
    expect([toSegments(0, 4), toSegments(1, 4), toSegments(4, 4), toSegments(5, 0)]).toEqual([0, 5, 20, 0])
    const facts = ['measured_live', 'sourced', 'inferred', 'not_tested'].map((g) => ({ trust_grade: g as Fact['trust_grade'] }))
    const lines = statSheet({ facts, runs: [run('DELIVERED', 30), run('DELIVERED', 90), run('FAILED', 200), run('ABORTED', 10), run('RUNNING', 1)], fieldsKnown: { known: 15, total: 20 } })
    const by = Object.fromEntries(lines.map((l) => [l.key, l]))
    expect(by.evidence).toMatchObject({ measured: true, segments: 10, basis: '2 of 4 facts about it are measured_live or sourced' })
    expect(by.completion).toMatchObject({ segments: 10, basis: '2 of 4 finished runs delivered' })
    expect(by.policy).toMatchObject({ segments: 15 })
    expect(by.tools).toMatchObject({ segments: 15 })
    // Median of 10, 30, 90 and 200 minutes (the lower middle) is 30 min: within an hour fills all 20.
    expect(by.speed).toMatchObject({ segments: 20, basis: expect.stringContaining('median 30 min over 4 finished runs') })
    for (const l of lines) expect(l.segments).toBeGreaterThanOrEqual(0)
    const html = renderToStaticMarkup(createElement(StatSheet20, { lines }))
    expect(html.match(/<i class="on"/g)?.length).toBe(10 + 20 + 15 + 15 + 10)
  })

  it('/agents/<agent>\'s stat sheet tab draws the 20 segments from the linked rows, with no level, rating or score', async () => {
    const builder = loadAgents('catalog/agents').find((a) => a.id === 'builder')!
    const fact: Fact = { fact_id: 'f1', subject_id: 'run:r1', predicate: 'agent', object_value: 'builder', trust_grade: 'sourced', evidence_id: 'ev', valid_from: T, valid_to: null, recorded_at: T, superseded_at: null, superseded_by: null, evidence: { evidence_id: 'ev', source_kind: 'receipt', source_ref: 'r', content_sha256: null, observed_at: T, notes: null } }
    const answer: FactAnswer = { available: true, filters: { subject: null, predicate: null, valid_at: null, recorded_at: T, min_trust: null }, limit: 200, count: 1, truncated: false, facts: [fact] }
    const runs: RunList = { available: true, filters: { status: null }, limit: 200, count: 1, truncated: false, runs: [{ ...run('DELIVERED', 20), run_id: 'r1' }] }
    const c = buildAgentCharacter(builder, null, runs, answer)
    expect(c.linked.facts).toEqual([{ trust_grade: 'sourced' }])
    expect(c.linked.runs).toHaveLength(1)
    expect(statSheet({ facts: c.linked.facts, runs: c.linked.runs, fieldsKnown: c.stats.fieldsKnown }).find((l) => l.key === 'completion')).toMatchObject({ segments: 20 })
    const html = renderToStaticMarkup(await AgentPage({ params: Promise.resolve({ agent: 'builder' }), searchParams: Promise.resolve({ tab: 'stats' }) }))
    expect(html).toContain('aria-label="Stat sheet, 20 segments"')
    expect(html).toContain('Evidence Rigor')
    expect(html).toMatch(/Tool Coverage<\/span><span class="af-segs" role="img" aria-label="Tool Coverage: \d+ of 20 segments"/)
    expect(html).toContain('Completion Rate: unmeasured')
    expect(html.replace(/none is a level, a rating or a score/, '')).not.toMatch(/\b(level|rating|score|xp)\b/i)
  })

  it('stops every fleet animation under reduced motion and uses no hex colour or accent', () => {
    const css = readFileSync('src/styles/x-agents.css', 'utf8')
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*\.af-sweep[^}]*\.af-planet[^}]*animation: none/)
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|var\(--accent/)
    for (const m of css.matchAll(/border-radius:\s*([^;]+);/g)) expect(['var(--radius)', 'calc(var(--radius) / 2)', '50%', '999px']).toContain(m[1].trim())
  })
})
