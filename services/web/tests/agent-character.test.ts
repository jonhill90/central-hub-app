import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import AgentPage from '@/app/agents/[agent]/page'
import { loadAgents } from '@/lib/agents'
import { loadCatalog } from '@/lib/catalog'
import { AGENT_TABS, agentTab, buildAgentCharacter, characterSections, factsAbout, fingerprint, linkedRunIds, noteSections } from '@/lib/agent-character'
import type { Fact, FactAnswer, RunList, RunSummary } from '@/lib/hub'
import type { AgentView } from '@/lib/sheet'
import { parseAgentTabView } from '@/lib/page-views'

const builder = () => loadAgents('catalog/agents').find((a) => a.id === 'builder')!
const catalog = loadCatalog('catalog')

const fact = (id: string, subject: string, predicate: string, object: string, recorded = '2026-11-02T00:00:00Z'): Fact => ({
  fact_id: id, subject_id: subject, predicate, object_value: object, trust_grade: 'sourced', evidence_id: 'ev', valid_from: '2026-11-01T00:00:00Z', valid_to: null,
  recorded_at: recorded, superseded_at: null, superseded_by: null,
  evidence: { evidence_id: 'ev', source_kind: 'receipt', source_ref: 'r.json', content_sha256: null, observed_at: '2026-11-01T00:00:00Z', notes: null },
})
const run = (id: string, updated: string): RunSummary => ({ run_id: id, graph_id: 'pr-review-loop/v1', status: 'DELIVERED', final_node: 'deliver_pr', total_tokens_in: 1, total_tokens_out: 2, created_at: updated, updated_at: updated, finished_at: updated, receipt_sha256: null })
const answer = (facts: Fact[]): FactAnswer => ({ available: true, filters: { subject: null, predicate: null, valid_at: null, recorded_at: '2026-12-01T00:00:00Z', min_trust: null }, limit: 200, count: facts.length, truncated: false, facts })
const runs = (list: RunSummary[]): RunList => ({ available: true, filters: { status: null }, limit: 200, count: list.length, truncated: false, runs: list })

describe('an agent\'s character spec (spec 0030)', () => {
  it('fills the five sections from the sheet, and a section the sheet leaves empty is not present (typed absence)', () => {
    const s = characterSections(builder())
    expect(s.map((x) => x.key)).toEqual(['soul', 'rules', 'skills', 'tools', 'autonomy'])
    expect(s.every((x) => x.present)).toBe(true)
    expect(s.find((x) => x.key === 'soul')!.fields.find((f) => f.label === 'purpose')!.value).toContain('Writes code and docs')
    const bare: AgentView = { ...builder(), sections: builder().sections.map((x) => ({ ...x, fields: x.fields.map((f) => ({ ...f, value: x.title === 'Equipment' || x.title === 'Capabilities' ? 'none listed' : f.value })) })) }
    const absent = characterSections(bare)
    expect(absent.find((x) => x.key === 'tools')!.present).toBe(false)
    expect(absent.find((x) => x.key === 'skills')!.present).toBe(false)
  })
  it('takes a section from a matching note heading too', () => {
    expect(noteSections('# Builder\n\nintro\n\n## Soul\n\nCalm and exact.\n\n## Other\n\nx')).toEqual([{ heading: 'Builder', body: 'intro' }, { heading: 'Soul', body: 'Calm and exact.' }, { heading: 'Other', body: 'x' }])
    const empty: AgentView = { ...builder(), sections: [], notes: '## Guardrails\n\nNever push to main.' }
    const s = characterSections(empty)
    expect(s.find((x) => x.key === 'rules')).toMatchObject({ present: true, note: 'Never push to main.' })
    expect(s.find((x) => x.key === 'soul')!.present).toBe(false)
  })
  it('pins the sheet as served with a sha256 that changes with any field', () => {
    const a = fingerprint(builder())!
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(fingerprint(builder())).toBe(a)
    expect(fingerprint({ ...builder(), revision: '2' })).not.toBe(a)
  })
})

describe('an agent\'s stat sheet and activity (spec 0030, 1451)', () => {
  it('counts from the sheet: sections, known fields, tools, methods and approval gates', () => {
    const c = buildAgentCharacter(builder(), catalog, null, null)
    expect(c.stats.coverage).toEqual({ defined: 5, total: 5 })
    expect(c.stats.tools).toBe(2)
    expect(c.stats.methods).toBe(1)
    expect(c.stats.approvalGates).toBe(5)
    expect(c.stats.fieldsKnown.total).toBe(builder().sections.flatMap((s) => s.fields).length)
    expect(c.stats.fieldsKnown.known).toBeLessThan(c.stats.fieldsKnown.total)
    expect(c.stats.rooms).toEqual({ known: true, list: [] })
  })
  it('says a live count is not known when its source cannot be read, never 0', () => {
    const c = buildAgentCharacter(builder(), catalog, { available: false, reason: 'sign_in_off', detail: 'the runs view is closed: sign-in is off' }, { available: false, reason: 'no graph' })
    expect(c.stats.runs).toEqual({ known: false, value: null, detail: 'the runs view is closed: sign-in is off' })
    expect(c.stats.facts).toEqual({ known: false, value: null, detail: 'no graph' })
    expect(c.stats.linkedRuns.known).toBe(false)
    expect(c.activity).toEqual([])
    // An unreadable catalog is not known, never "owns none".
    expect(buildAgentCharacter(builder(), null, null, null).stats.rooms).toEqual({ known: false, detail: 'the catalog cannot be read' })
  })
  it('links facts that name the agent and the runs those facts are about, newest first', () => {
    const facts = [fact('f1', 'run:r1', 'owner', 'builder', '2026-11-03T00:00:00Z'), fact('f2', 'agent:builder', 'status', 'idle', '2026-11-05T00:00:00Z'), fact('f3', 'run:r2', 'owner', 'reviewer'), fact('f4', 'loop-run:r3', 'worker', 'Builder', '2026-11-01T00:00:00Z')]
    expect(factsAbout(builder(), facts).map((f) => f.fact_id)).toEqual(['f1', 'f2', 'f4'])
    expect([...linkedRunIds(factsAbout(builder(), facts))].sort()).toEqual(['r1', 'r3'])
    const c = buildAgentCharacter(builder(), catalog, runs([run('r1', '2026-11-04T00:00:00Z'), run('r2', '2026-11-06T00:00:00Z')]), answer(facts))
    expect(c.stats.facts).toMatchObject({ known: true, value: 3 })
    expect(c.stats.linkedRuns).toMatchObject({ known: true, value: 1 })
    expect(c.stats.runs).toMatchObject({ known: true, value: 2 })
    expect(c.activity.map((a) => `${a.kind}:${a.at.slice(0, 10)}`)).toEqual(['fact:2026-11-05', 'run:2026-11-04', 'fact:2026-11-03', 'fact:2026-11-01'])
  })
})

describe('/agents/<agent> tabs (spec 0030)', () => {
  const render = async (tab?: string) => renderToStaticMarkup(await AgentPage({ params: Promise.resolve({ agent: 'builder' }), searchParams: Promise.resolve(tab ? { tab } : {}) }))
  afterEach(() => { delete process.env.HUB_ALLOW_OPEN_DATA })

  it('opens on Overview & Instructions (Soul + Rules), with the sha256 chip, the whole sheet below and the four tabs', async () => {
    expect(AGENT_TABS).toEqual(['spec', 'stats', 'activity', 'raw'])
    expect(agentTab('nope')).toBe('spec')
    // The page's tabs (IA rework): ?tab=overview|model|skills|activity; the old spec/raw map to overview, stats/activity to activity.
    expect(parseAgentTabView(undefined)).toBe('overview')
    expect(['spec', 'raw', 'nope'].map(parseAgentTabView)).toEqual(['overview', 'overview', 'overview'])
    expect(['stats', 'activity'].map(parseAgentTabView)).toEqual(['activity', 'activity'])
    expect(parseAgentTabView('model')).toBe('model')
    expect(parseAgentTabView('skills')).toBe('skills')
    const html = await render()
    expect(html).toContain(`sheet sha256 ${fingerprint(builder())!.slice(0, 12)}`)
    expect(html).toContain('data-testid="agent-view-switcher"')
    expect(html).toContain('data-active-view="overview"')
    for (const t of ['Overview &amp; Instructions', 'Model &amp; Limits', 'Skills &amp; Tools', 'Activity']) expect(html).toContain(`<span>${t}</span>`)
    for (const t of ['Soul', 'Rules']) expect(html).toContain(`>${t}</h3>`)
    for (const t of ['Skills', 'Tools', 'Autonomy']) expect(html).not.toContain(`>${t}</h3>`)
    expect(html).toContain('5/5 character sections defined')
    for (const s of builder().sections) expect(html).toContain(`<h2>${s.title.replace('&', '&amp;')}</h2>`)
  })
  it('Model & Limits and Skills & Tools each show only their own character cards', async () => {
    const model = await render('model')
    expect(model).toContain('data-active-view="model"')
    expect(model).toContain('>Autonomy</h3>')
    expect(model).not.toContain('>Soul</h3>')
    const skills = await render('skills')
    expect(skills).toContain('data-active-view="skills"')
    for (const t of ['Skills', 'Tools']) expect(skills).toContain(`>${t}</h3>`)
    expect(skills).not.toContain('>Autonomy</h3>')
  })
  it('the stat sheet has no level, rating or score, and says the live sources are not connected', async () => {
    const html = await render('stats')
    expect(html).toContain('Character sections defined')
    expect(html).toContain('Approval gates')
    expect(html).toMatch(/Facts about this agent<\/span><span class="n">Unavailable<\/span>/)
    expect(html.replace(/none is a level, a rating or a score/, '')).not.toMatch(/\b(level|rating|score|xp)\b/i)
  })
  it('activity is calm and honest when nothing can be read; raw is the sheet as before', async () => {
    expect(await render('activity')).toContain('<strong>Not connected.</strong>')
    const raw = await render('raw')
    expect(raw).toContain('<h2>Authority (ceiling)</h2>')
    expect(raw).toContain('Sample sheet. Values marked unknown are unknown, not zero.')
    expect(raw).not.toContain('Character spec</h2>')
  })
})
