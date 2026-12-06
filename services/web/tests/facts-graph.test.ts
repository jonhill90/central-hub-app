import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import Facts from '@/app/facts/page'
import type { Fact, FactStats, TrustGrade } from '@/lib/hub'
import { ENTITY_KINDS, NODE_MAX, asOfTicks, deriveFactsDisclosure, entityKind, factsAsOf, factsOfGrade, isEntity, layoutFactsGraph, literalId, neighbourhood, nodeFacts, proofTrail } from '@/lib/facts-graph-layout'
import { FactsCockpit, keepView } from '@/components/FactsCockpit'
import { makeGraph } from './facts-fixture'

let n = 0
function fact(subject: string, predicate: string, object: string, grade: TrustGrade = 'sourced', extra: Partial<Fact> = {}): Fact {
  n++
  return {
    fact_id: `f${n}`, subject_id: subject, predicate, object_value: object, trust_grade: grade, evidence_id: `ev${n}`,
    valid_from: '2026-11-01T00:00:00Z', valid_to: null, recorded_at: `2026-11-${String(n % 28 + 1).padStart(2, '0')}T00:00:00Z`, superseded_at: null, superseded_by: null,
    evidence: { evidence_id: `ev${n}`, source_kind: 'receipt', source_ref: `run-${n}/receipt.json`, content_sha256: 'b'.repeat(64), observed_at: `2026-11-${String(n % 28 + 1).padStart(2, '0')}T01:00:00Z`, notes: null },
    ...extra,
  }
}

const sample = (): Fact[] => [
  fact('host:web-1', 'runs_on', 'host:node-a', 'measured_live'),
  fact('host:web-1', 'depends_on', 'svc:db', 'sourced'),
  fact('svc:db', 'runs_on', 'host:node-a', 'inferred'),
  fact('svc:db', 'status', 'ok', 'not_tested'),
  fact('host:web-1', 'status', 'ok', 'measured_live'),
  fact('svc:db', 'owned_by', 'agent:builder', 'sourced', { superseded_at: '2026-11-20T00:00:00Z', superseded_by: 'fx' }),
  fact('host:web-1', 'runs_on', 'host:node-a', 'sourced'),
]

describe('the facts knowledge graph layout (spec 0030)', () => {
  it('makes subjects and kind-prefixed or subject objects entities, and other objects literal leaves of their own subject', () => {
    const subjects = new Set(['svc:db'])
    expect(isEntity('svc:db', subjects)).toBe(true)
    expect(isEntity('agent:builder', subjects)).toBe(true)
    expect(isEntity('ok', subjects)).toBe(false)
    expect(isEntity('two words: here', subjects)).toBe(false)
    const g = layoutFactsGraph(sample())
    const kinds = Object.fromEntries(g.nodes.map((x) => [x.id, x.kind]))
    expect(kinds['host:web-1']).toBe('entity')
    expect(kinds['host:node-a']).toBe('entity')
    expect(kinds['agent:builder']).toBe('entity')
    // The same value under two subjects is two leaves, so the subjects do not look linked.
    expect(kinds[literalId('svc:db', 'ok')]).toBe('literal')
    expect(kinds[literalId('host:web-1', 'ok')]).toBe('literal')
    expect(g.nodes.filter((x) => x.id === 'host:node-a')).toHaveLength(1)
    expect(g.edges).toHaveLength(7)
    expect(g.edges.find((e) => e.factId === 'f6' || e.superseded)?.superseded).toBe(true)
  })

  it('is deterministic with no Math.random, keeps every node inside the picture, and no node, value or tag overlaps another', () => {
    expect(readFileSync('src/lib/facts-graph-layout.ts', 'utf8')).not.toMatch(/Math\.random|Date\.now|new Date/)
    const facts = sample()
    const a = layoutFactsGraph(facts), b = layoutFactsGraph(structuredClone(facts))
    expect(a).toEqual(b)
    for (const x of a.nodes) {
      expect(x.x).toBeGreaterThanOrEqual(0); expect(x.y).toBeGreaterThanOrEqual(0)
      expect(x.x).toBeLessThanOrEqual(a.width); expect(x.y).toBeLessThanOrEqual(a.height)
    }
    // No node, value pill or predicate tag overlaps another.
    const boxes = [
      ...a.nodes.map((x) => (x.kind === 'entity' ? { id: x.id, x0: x.x - x.r, x1: x.x + x.r, y0: x.y - x.r, y1: x.y + x.r + 20 } : { id: x.id, x0: x.x - x.w / 2, x1: x.x + x.w / 2, y0: x.y - 11, y1: x.y + 11 })),
      ...a.edges.map((e) => { const w = e.predicate.length * 6.4 + 14; return { id: e.id, x0: e.lx - w / 2, x1: e.lx + w / 2, y0: e.ly - 9, y1: e.ly + 9 } }),
    ]
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [p, q] = [boxes[i], boxes[j]]
      expect(p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1, `${p.id} overlaps ${q.id}`).toBe(false)
    }
    // Two facts between the same two nodes bend apart, each tag in its own place.
    const twin = a.edges.filter((e) => e.from === 'host:web-1' && e.to === 'host:node-a')
    expect(twin).toHaveLength(2)
    expect(twin[0].path).not.toBe(twin[1].path)
    expect([twin[0].lx, twin[0].ly]).not.toEqual([twin[1].lx, twin[1].ly])
  })

  it('caps the nodes and says how many facts and nodes are not drawn', () => {
    const many = Array.from({ length: 80 }, (_, i) => fact(`host:h${i}`, 'runs_on', `host:p${i}`))
    const g = layoutFactsGraph(many)
    expect(g.nodes.length).toBeLessThanOrEqual(NODE_MAX)
    expect(g.drawnFacts).toBe(NODE_MAX / 2)
    expect(g.facts).toBe(80)
    expect(g.totalNodes).toBe(160)
  })

  it('lights a node\'s one-hop neighbourhood and lists its incoming and outgoing facts (1437)', () => {
    const facts = sample()
    const g = layoutFactsGraph(facts)
    const hood = neighbourhood(g, 'svc:db')
    expect([...hood.nodes].sort()).toEqual(['agent:builder', 'host:node-a', 'host:web-1', literalId('svc:db', 'ok'), 'svc:db'].sort())
    expect(hood.edges.size).toBe(4)
    const own = nodeFacts(g, facts, 'svc:db')
    expect(own.outgoing.map((f) => f.predicate).sort()).toEqual(['owned_by', 'runs_on', 'status'])
    expect(own.incoming.map((f) => f.predicate)).toEqual(['depends_on'])
  })

  it('gives a fact\'s proof trail from subject to recorded and superseded (1439)', () => {
    const f = fact('svc:db', 'owned_by', 'agent:builder', 'sourced', { valid_to: '2026-11-20T00:00:00Z', superseded_at: '2026-11-20T00:00:00Z', superseded_by: 'f99' })
    const t = proofTrail(f)
    expect(t.map((s) => s.key)).toEqual(['subject', 'claim', 'grade', 'evidence', 'valid', 'recorded'])
    expect(t[1].value).toBe('owned_by = agent:builder')
    expect(t[3].value).toContain('receipt: run-')
    expect(t[3].detail).toContain('sha256 ' + 'b'.repeat(12))
    expect(t[3].detail).not.toContain('b'.repeat(13))
    expect(t[4].value).toBe('2026-11-01 00:00:00 UTC → 2026-11-20 00:00:00 UTC')
    expect(t[5].detail).toBe('superseded 2026-11-20 00:00:00 UTC by f99')
    expect(proofTrail(fact('a:b', 'p', 'o'))[4].value).toContain('→ now')
  })
})

describe('the coverage and freshness disclosure (spec 0030)', () => {
  it('takes grades and active counts from the whole graph when its stats are read, with shares adding up to 100', () => {
    const stats: FactStats = { available: true, entities: 8, evidence: 9, facts: 21, active_facts: 19, superseded_facts: 2, by_trust: { measured_live: 7, sourced: 6, inferred: 5, not_tested: 3 } }
    const d = deriveFactsDisclosure(stats, sample(), { truncated: true, limit: 7 })
    expect(d.gradesFrom).toBe('graph')
    expect(d.grades.map((g) => g.count)).toEqual([7, 6, 5, 3])
    expect(d.grades.reduce((s, g) => s + g.pct, 0)).toBe(100)
    expect([d.active, d.superseded, d.activePct]).toEqual([19, 2, 90])
    expect(d.truncated).toBe(true)
    expect(d.limit).toBe(7)
  })
  it('falls back to the facts shown, and an empty answer has no timestamp (typed absence)', () => {
    const facts = sample()
    const d = deriveFactsDisclosure({ available: false, reason: 'x' }, facts)
    expect(d.gradesFrom).toBe('shown')
    expect(d.total).toBe(7)
    expect(d.superseded).toBe(1)
    expect(d.newestObserved).toBe(facts.map((f) => f.evidence.observed_at).sort().at(-1))
    expect(d.newestRecorded).toBe(facts.map((f) => f.recorded_at).sort().at(-1))
    const none = deriveFactsDisclosure(null, [])
    expect([none.newestObserved, none.newestRecorded, none.total, none.activePct]).toEqual([null, null, 0, 0])
    expect(renderToStaticMarkup(createElement(FactsCockpit, { facts: [fact('a:b', 'p', 'o')], view: 'table', explicit: false, query: {}, disclosure: none }))).toContain('No timestamp')
  })
})

// Spec 0037: entity-kind rings, the toolbar's grade pills and the as-of timeline.
const timed = (): Fact[] => [
  fact('agent:builder', 'runs_on', 'host:node-a', 'measured_live', { recorded_at: '2026-11-01T00:00:00Z' }),
  fact('svc:api', 'depends_on', 'db:facts', 'sourced', { recorded_at: '2026-11-01T00:00:00Z' }),
  fact('svc:api', 'version', '1.2', 'inferred', { recorded_at: '2026-11-03T00:00:00Z', superseded_at: '2026-11-05T00:00:00Z', superseded_by: 'fz' }),
  fact('svc:api', 'version', '1.3', 'measured_live', { recorded_at: '2026-11-05T00:00:00Z' }),
  fact('loop-run:r1', 'touched', 'svc:api', 'not_tested', { recorded_at: '2026-11-07T00:00:00Z' }),
  fact('widget', 'colour', 'blue', 'sourced', { recorded_at: '2026-11-07T00:00:00.000Z' }),
]
const graph = (facts: Fact[], extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(FactsCockpit, { facts, view: 'graph', explicit: true, query: {}, disclosure: deriveFactsDisclosure(null, facts), ...extra }))

describe('the knowledge graph\'s kinds, grade pills and as-of timeline (spec 0037)', () => {
  it('classifies an entity by its id\'s prefix, and draws its kind as a ring, a glyph and a legend pill', () => {
    expect(['agent:builder', 'system:hub', 'svc:api', 'service:x', 'host:web-1', 'vm:a', 'db:facts', 'database:x', 'loop-run:r1', 'run:a', 'widget', 'thing:x', ':x'].map((id) => entityKind(id)))
      .toEqual(['agent', 'system', 'system', 'system', 'host', 'host', 'db', 'db', 'run', 'run', 'other', 'other', 'other'])
    expect(new Set(ENTITY_KINDS.map((k) => k.glyph)).size).toBe(ENTITY_KINDS.length)
    const g = layoutFactsGraph(timed())
    expect(Object.fromEntries(g.nodes.filter((x) => x.kind === 'entity').map((x) => [x.id, x.ek]))).toEqual({ 'agent:builder': 'agent', 'host:node-a': 'host', 'svc:api': 'system', 'db:facts': 'db', 'loop-run:r1': 'run', widget: 'other' })
    expect(g.nodes.filter((x) => x.kind === 'literal').every((x) => x.ek === null)).toBe(true)
    // Radii grow with degree: svc:api has four facts, agent:builder one.
    const r = Object.fromEntries(g.nodes.map((x) => [x.id, x.r]))
    expect(r['svc:api']).toBeGreaterThan(r['agent:builder'])
    const h = graph(timed())
    expect(h).toContain('class="fg-dot fg-ek-system"')
    expect(h).toContain('class="fg-dot fg-ek-run"')
    // Spec 0050: the kind legend is the living graph's kind filter, each kind a pressed button.
    expect(h).toMatch(/<div class="ek-legend lkg-kinds" role="group" aria-label="Filter by ontology kind"><button type="button" class="ek-pill ek-agent" aria-pressed="true"><span class="ek-ring" aria-hidden="true">A<\/span>agent <strong>1<\/strong><\/button>/)
    expect(h).toContain('<button type="button" class="ek-pill ek-db" aria-pressed="true"><span class="ek-ring" aria-hidden="true">D</span>db <strong>1</strong></button>')
    expect(h).toContain('aria-label="Entity (system / svc) svc:api, 4 facts"')
  })
  it('the toolbar\'s grade pills count each grade and keep one, in the browser', () => {
    const facts = timed()
    expect(factsOfGrade(facts, 'measured_live').map((f) => f.object_value)).toEqual(['host:node-a', '1.3'])
    expect(factsOfGrade(facts, null)).toBe(facts)
    const all = graph(facts)
    expect(all).toMatch(/role="group" aria-label="Show one trust grade"><button type="button" aria-pressed="true">All <strong>6<\/strong><\/button>/)
    expect(all).toMatch(/measured_live <strong>2<\/strong>/)
    const one = graph(facts, { initialGrade: 'not_tested' })
    expect(one).toMatch(/aria-pressed="true"><span class="dot tg-not_tested" aria-hidden="true"><\/span>not_tested <strong>1<\/strong>/)
    expect(one.match(/class="fg-edge /g)).toHaveLength(1)
    expect(one).toContain('2 entities, 1 relationship')
  })
  it('the as-of timeline steps through the facts\' own recorded and superseded instants, honestly', () => {
    const facts = timed()
    // 11-07 appears twice in two spellings; it is one instant.
    expect(asOfTicks(facts)).toEqual(['2026-11-01T00:00:00Z', '2026-11-03T00:00:00Z', '2026-11-05T00:00:00Z', '2026-11-07T00:00:00Z'])
    expect(asOfTicks([{ recorded_at: 'bad', superseded_at: null }])).toEqual([])
    expect(factsAsOf(facts, null)).toBe(facts)
    const early = factsAsOf(facts, '2026-11-03T00:00:00Z')
    expect(early.map((f) => f.object_value)).toEqual(['host:node-a', 'db:facts', '1.2'])
    // Superseded only on 11-05, so as of 11-03 the 1.2 version was current.
    expect(early[2].superseded_at).toBeNull()
    expect(factsAsOf(facts, '2026-11-05T00:00:00Z').find((f) => f.object_value === '1.2')!.superseded_at).toBe('2026-11-05T00:00:00Z')
    const h = graph(facts)
    expect(h).toContain('<label for="fg-asof-range" class="fg-asof-label">As recorded at</label>')
    expect(h).toMatch(/type="range" min="0" max="3" step="1" aria-valuetext="latest" value="3"/)
    expect(h).toContain('<strong>Latest</strong>')
    expect(h).toContain('6 of 6 facts recorded by then · 1 superseded by then · 4 instants')
    expect(h).toMatch(/<button type="button" class="btn sm" disabled="">Latest<\/button>/)
    const then = graph(facts, { initialAsOf: 1 })
    expect(then).toContain('<strong>2026-11-03 00:00:00 UTC</strong>')
    expect(then).toContain('3 of 6 facts recorded by then · 0 superseded by then')
    expect(then.match(/class="fg-edge /g)).toHaveLength(3)
    expect(then).not.toMatch(/class="fg-edge [^"]*fg-old/)
    expect(h).toMatch(/class="fg-edge tg-inferred fg-old"/)
    expect(then).toMatch(/<button type="button" class="btn sm">Latest<\/button>/)
    // The loaded answer lacks facts superseded before it was read: it says so, and links the fact graph's own answer then.
    expect(h).toContain('A fact superseded before this answer was read is not among them')
    expect(h).not.toContain('Load as recorded then</a>')
    expect(renderToStaticMarkup(createElement(FactsCockpit, { facts, view: 'graph', explicit: true, query: { subject: 'svc:api' }, disclosure: deriveFactsDisclosure(null, facts), initialAsOf: 1 })))
      .toContain('href="/facts?subject=svc%3Aapi&amp;recorded_at=2026-11-03T00%3A00%3A00Z&amp;view=graph">Load as recorded then</a>')
    // A grade with nothing recorded by then says so instead of an empty drawing.
    expect(graph(facts, { initialAsOf: 0, initialGrade: 'not_tested' })).toContain('No fact graded not_tested was recorded by 2026-11-01 00:00:00 UTC.')
  })
  it('hides the timeline when the facts have fewer than two instants', () => {
    const one = [fact('a:b', 'p', 'o', 'sourced', { recorded_at: '2026-11-01T00:00:00Z' }), fact('a:b', 'q', 'o', 'sourced', { recorded_at: '2026-11-01T00:00:00Z' })]
    expect(graph(one)).not.toContain('fg-asof')
  })
})

describe('/facts views (spec 0030)', () => {
  const render = async (sp: Record<string, string> = {}) => renderToStaticMarkup(await Facts({ searchParams: Promise.resolve(sp) }))
  beforeEach(() => { process.env.HUB_FACTS_DB = makeGraph(); process.env.HUB_ALLOW_OPEN_DATA = 'yes' })
  afterEach(() => { delete process.env.HUB_FACTS_DB; delete process.env.HUB_ALLOW_OPEN_DATA })

  it('shows the living graph with no ?view= (spec 0050; its static picture without script), and the disclosure strip above every view', async () => {
    const html = await render()
    expect(html).not.toContain('<table class="sys-table">')
    expect(html).toContain('class="graph-svg facts-svg"')
    expect(html).toContain('aria-pressed="true"><svg')
    expect(html).toContain('Hologram · Living Brain')
    expect(html).toContain('aria-label="Coverage and freshness"')
    // The stats count the whole graph, so f6 (whose evidence row is missing) is counted there though it is never shown.
    expect(html).toContain('measured_live 3, sourced 1, inferred 1, not_tested 1')
    expect(html).toContain('<strong>5</strong> active · <strong>1</strong> superseded')
    for (const v of ['graph', 'cells', 'table']) expect(html).toContain(`href="/facts?view=${v}"`)
  })
  it('?view=graph draws the knowledge graph with each predicate as a tag coloured by its grade (1436)', async () => {
    const html = await render({ view: 'graph' })
    expect(html).toContain('class="graph-svg facts-svg"')
    expect(html).toMatch(/class="fg-tag tg-measured_live[^"]*"/)
    expect(html).toContain('>owner</text>')
    expect(html).toContain('>status</text>')
    expect(html).toContain('class="fg-node fg-entity"')
    expect(html).toContain('class="fg-node fg-literal"')
    expect(html).not.toContain('<table')
    expect(html).toContain('<input type="hidden" name="view" value="graph"/>')
  })
  it('?view=cells shows one cell per fact by grade, with a superseded mark and the first fact\'s proof trail (1440, 1439)', async () => {
    const html = await render({ view: 'cells', subject: 'run:a', recorded_at: '2026-11-05T00:00:00Z' })
    expect(html.match(/class="cell tg-/g)).toHaveLength(2)
    expect(html).toContain('class="cell tg-measured_live old')
    expect(html).toContain('Proof trail')
    for (const l of ['Subject', 'Predicate = Object', 'Trust grade', 'Evidence', 'Valid window']) expect(html).toContain(`<span class="proof-label">${l}</span>`)
    expect(html).toContain('href="/facts?subject=run%3Aa&amp;recorded_at=2026-11-05T00%3A00%3A00Z&amp;view=graph"')
  })
  it('an empty answer still shows the strip, with no view', async () => {
    const html = await render({ subject: 'nobody', view: 'graph' })
    expect(html).toContain('aria-label="Coverage and freshness"')
    expect(html).toContain('No fact matches these filters.')
    expect(html).not.toContain('facts-svg')
  })
  it('a view picked in the browser is kept in the filter form, so a filter does not change the view', () => {
    const made: Record<string, string>[] = []
    let field: Record<string, string> | null = null
    const form = { querySelector: () => field, prepend: (f: Record<string, string>) => { field = f } }
    const doc = { querySelector: () => form, createElement: () => { const f: Record<string, string> = {}; made.push(f); return f } } as unknown as Pick<Document, 'querySelector' | 'createElement'>
    keepView('cells', doc)
    expect(field).toEqual({ type: 'hidden', name: 'view', value: 'cells' })
    keepView('graph', doc)
    expect(made).toHaveLength(1)
    expect(field!.value).toBe('graph')
    expect(() => keepView('table', { querySelector: () => null, createElement: () => ({}) } as unknown as Pick<Document, 'querySelector' | 'createElement'>)).not.toThrow()
  })
  it('an unknown view is the living graph (spec 0050), and view is never sent to the facts query', async () => {
    const html = await render({ view: 'nope' })
    expect(html).toContain('class="graph-svg facts-svg"')
    expect(html).not.toContain('This filter is not allowed.')
  })
})
