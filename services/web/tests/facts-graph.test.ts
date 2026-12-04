import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import Facts from '@/app/facts/page'
import type { Fact, FactStats, TrustGrade } from '@/lib/hub'
import { NODE_MAX, deriveFactsDisclosure, isEntity, layoutFactsGraph, literalId, neighbourhood, nodeFacts, proofTrail } from '@/lib/facts-graph-layout'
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

describe('/facts views (spec 0030)', () => {
  const render = async (sp: Record<string, string> = {}) => renderToStaticMarkup(await Facts({ searchParams: Promise.resolve(sp) }))
  beforeEach(() => { process.env.HUB_FACTS_DB = makeGraph(); process.env.HUB_ALLOW_OPEN_DATA = 'yes' })
  afterEach(() => { delete process.env.HUB_FACTS_DB; delete process.env.HUB_ALLOW_OPEN_DATA })

  it('shows the table with no ?view=, and the disclosure strip above every view', async () => {
    const html = await render()
    expect(html).toContain('<table class="sys-table">')
    expect(html).not.toContain('facts-svg')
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
  it('an unknown view is the table, and view is never sent to the facts query', async () => {
    const html = await render({ view: 'nope' })
    expect(html).toContain('<table class="sys-table">')
    expect(html).not.toContain('This filter is not allowed.')
  })
})
