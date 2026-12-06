import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { EntityMeta, Fact } from '@/lib/hub'
import { GRAPH_LIMIT, LIMIT_MAX, parseFactQuery, queryGraph } from '@/lib/facts'
import { ENTITY_META_SQL, factsSql, runtimeFactsSql } from '@/lib/facts-pg'
import { httpHub } from '@/lib/hub'
import { ENTITY_KINDS, entityKind, isEntity, layoutFactsGraph } from '@/lib/facts-graph-layout'
import {
  LABEL_MAX, NODE_CAP, bounds, buildLivingGraph, fitView, graphMetrics, kindCounts, labelAlpha, placeLabels, seedConstellation, settle, type LgNode,
} from '@/lib/living-graph'
import { LivingKnowledgeGraph } from '@/components/LivingKnowledgeGraph'
import Facts from '@/app/facts/page'
import { SCHEMA_SQL, tmp } from './facts-fixture'

// Spec 0052: /facts draws the notebook's real fact graph. The fixture is made here, shaped like the notebook's export
// (224 entities of six kinds: research batches, areas, handbook pages, projects, notes and repositories; about 300
// relationships, one project far busier than the rest, a few entities with values only; descriptions, statuses, labels,
// handbook kinds and urls as values). Its names are made up: the real export is never copied into this repository.

const COUNTS = { research_batch: 63, area: 42, handbook_page: 41, project: 38, note: 24, repository: 16 } as const
const PREFIX: Record<keyof typeof COUNTS, string> = { research_batch: 'research_batch:RB-0', area: 'area:a', handbook_page: 'handbook_page:h', project: 'project:p', note: 'note:n', repository: 'repository:owner/r' }
const id = (k: keyof typeof COUNTS, i: number) => `${PREFIX[k]}${i}`
const T = '2026-11-18T00:00:00Z'

interface Shape { entities: [string, string, string][]; facts: [string, string, string, string][] }
function notebookShape(): Shape {
  const entities: [string, string, string][] = []
  for (const [k, n] of Object.entries(COUNTS) as [keyof typeof COUNTS, number][]) for (let i = 0; i < n; i++) {
    entities.push([id(k, i), k, k === 'research_batch' ? `RB-0${i} A research batch with a title far longer than a label` : `${k.replace('_', ' ')} ${i}`])
  }
  const facts: [string, string, string, string][] = []
  const rel = (s: string, p: string, o: string) => facts.push([`r${facts.length}`, s, p, o])
  for (let i = 0; i < COUNTS.research_batch; i++) {
    rel(id('research_batch', i), 'in_project', id('project', i < 40 ? 0 : 1 + (i % 6)))
    if (i % 2 === 0) rel(id('research_batch', i), 'in_area', id('area', i % 10))
    if (i % 9 === 0) rel(id('research_batch', i), 'cites_repository', id('repository', i % 16))
  }
  for (let i = 0; i < COUNTS.note; i++) {
    rel(id('note', i), 'in_project', id('project', 1 + (i % 3)))
    rel(id('note', i), 'in_area', id('area', i % 8))
    rel(id('note', i), 'in_area', id('area', 8 + (i % 5)))
  }
  for (let i = 0; i < COUNTS.handbook_page; i++) {
    rel(id('handbook_page', i), 'in_area', id('area', i % 12))
    if (i % 3 === 0) rel(id('handbook_page', i), 'in_area', id('area', 12 + (i % 6)))
    if (i % 4 === 0) rel(id('handbook_page', i), 'cites_repository', id('repository', i % 16))
  }
  for (let j = 1; j < COUNTS.project; j++) {
    rel(id('project', j), 'in_area', id('area', 18 + (j % 18)))
    if (j % 3 === 0) rel(id('project', j), 'in_area', id('area', j % 12))
  }
  // Areas 36 to 41 and the last repositories hold values only.
  const val = (s: string, p: string, o: string) => facts.push([`v${facts.length}`, s, p, o])
  for (const [e, k] of entities) {
    val(e, 'description', `What ${e} is about, in a sentence or two.`)
    if (k !== 'repository') val(e, 'status', 'current')
    if (k === 'research_batch') val(e, 'label', e.slice(e.indexOf(':') + 1))
    if (k === 'handbook_page') val(e, 'handbook_kind', 'guide')
    if (k === 'repository') val(e, 'url', `https://github.com/${e.slice(e.indexOf(':') + 1)}`)
  }
  return { entities, facts }
}

const SHAPE = notebookShape()
const META: Record<string, EntityMeta> = Object.fromEntries(SHAPE.entities.map(([e, kind, label]) => [e, { kind, label }]))
const asFact = ([fid, s, p, o]: [string, string, string, string]): Fact => ({
  fact_id: fid, subject_id: s, predicate: p, object_value: o, trust_grade: 'sourced', evidence_id: 'ev', valid_from: T, valid_to: null, recorded_at: T,
  superseded_at: null, superseded_by: null, evidence: { evidence_id: 'ev', source_kind: 'notebook', source_ref: 'export.md', content_sha256: null, observed_at: T, notes: null },
})
const FACTS = SHAPE.facts.map(asFact)
const RELS = SHAPE.facts.filter(([, , , o]) => Object.hasOwn(META, o)).length

/** The fixture as a SQLite fact graph, the same three tables the loader writes. */
function shapeDb(): string {
  const file = path.join(tmp(), 'graph.sqlite')
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false })
  db.exec(SCHEMA_SQL)
  const en = db.prepare('INSERT INTO entities VALUES (?, ?, ?, ?)')
  for (const [e, k, l] of SHAPE.entities) en.run(e, k, l, T)
  db.prepare('INSERT INTO evidence VALUES (?, ?, ?, ?, ?, ?)').run('ev', 'notebook', 'export.md', null, T, null)
  const f = db.prepare('INSERT INTO facts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  for (const [fid, s, p, o] of SHAPE.facts) f.run(fid, s, p, o, 'sourced', 'ev', T, null, T, null, null)
  db.close()
  return file
}

/** The fixture laid out on a `w` by `h` stage and fitted, as the canvas does it. */
function fitted(w: number, h: number) {
  const g = buildLivingGraph(FACTS, NODE_CAP, { meta: META })
  seedConstellation(g, w / h)
  settle(g, 260, { aspect: w / h })
  const v = fitView(bounds(g.nodes, 24), w, h)
  return { g, v, labels: placeLabels(g.nodes, v, w, h) }
}

describe('the fixture is shaped like the notebook export (spec 0052)', () => {
  it('has 224 entities of six kinds, about 300 relationships and many more values', () => {
    expect(SHAPE.entities).toHaveLength(224)
    expect(RELS).toBeGreaterThanOrEqual(250)
    expect(FACTS.length).toBeGreaterThan(700)
  })
})

describe('the graph view reads its own answer with each entity\'s kind and label (spec 0052)', () => {
  beforeEach(() => { process.env.HUB_FACTS_DB = shapeDb(); process.env.HUB_ALLOW_OPEN_DATA = 'yes' })
  afterEach(() => { delete process.env.HUB_FACTS_DB; delete process.env.HUB_ALLOW_OPEN_DATA })

  it('reads up to GRAPH_LIMIT facts, relationships first, and joins the entities table\'s kind and label', async () => {
    expect(GRAPH_LIMIT).toBe(1000)
    const a = await queryGraph({ subject: null, predicate: null, valid_at: null, recorded_at: null, min_trust: null })
    if (!a.available) throw new Error('unavailable')
    expect(a.count).toBe(FACTS.length)
    expect(a.truncated).toBe(false)
    expect(a.facts.slice(0, RELS).every((f) => Object.hasOwn(a.entities, f.object_value))).toBe(true)
    expect(a.facts.slice(RELS).some((f) => Object.hasOwn(a.entities, f.object_value))).toBe(false)
    expect(a.entities['project:p0']).toEqual({ kind: 'project', label: 'project 0' })
    expect(Object.keys(a.entities)).toHaveLength(224)
    // A cut keeps the relationships: with a limit of 100, every fact read is one.
    const cut = await queryGraph({ subject: null, predicate: null, valid_at: null, recorded_at: null, min_trust: null, limit: 100 })
    if (!cut.available) throw new Error('unavailable')
    expect(cut.truncated).toBe(true)
    expect(cut.facts.every((f) => Object.hasOwn(cut.entities, f.object_value))).toBe(true)
    await expect(queryGraph({ subject: null, predicate: null, valid_at: null, recorded_at: null, min_trust: null, limit: GRAPH_LIMIT + 1 })).rejects.toThrow(/limit must be a whole number from 1 to 1000/)
  })
  it('keeps the API and the table at LIMIT_MAX', () => {
    expect(LIMIT_MAX).toBe(200)
    expect(() => parseFactQuery([['limit', '201']])).toThrow(/from 1 to 200/)
    expect(() => parseFactQuery([['limit', '1000']])).toThrow(/from 1 to 200/)
  })
  it('the page draws the graph from the graph read, folds its filter into Filter query and starts the graph high', async () => {
    const html = renderToStaticMarkup(await Facts({ searchParams: Promise.resolve({}) }))
    expect(html).toContain('<div class="facts-page">')
    expect(html).toContain('<details class="facts-fold facts-filter-box"><summary>Filter query</summary><form class="facts-filter" action="/facts" method="get">')
    expect(html).toMatch(/<details class="facts-fold facts-about"><summary>About this view<\/summary>/)
    expect(html).toContain(`${FACTS.length} facts, as recorded at`)
    expect(html).not.toContain('More facts match than the limit')
    // The no-script picture already names entities by their label and kind.
    expect(html).toMatch(/aria-label="Entity \(area\) area \d+, /)
    expect(html).toMatch(/aria-label="Entity \(handbook\) handbook page \d+, /)
    expect(html).toContain('<span class="ek-ring" aria-hidden="true">RB</span>research batch <strong>63</strong>')
    // An explicit table view reads no graph and keeps the bounded answer.
    const table = renderToStaticMarkup(await Facts({ searchParams: Promise.resolve({ view: 'table' }) }))
    expect(table).toContain('50 facts, as recorded at')
    expect(table).toContain('More facts match than the limit of 50')
  })
})

describe('the PostgreSQL reader and the remote client (spec 0052)', () => {
  const cols = { entities: ['entity_id', 'kind', 'label', 'created_at'], evidence: ['evidence_id'], facts: ['fact_id', 'object_value'] }
  it('orders relationships first only for the graph, and reads entities by a bound array', () => {
    expect(factsSql(cols)).not.toContain('EXISTS')
    expect(factsSql(cols, true)).toMatch(/ORDER BY CASE WHEN EXISTS \(SELECT 1 FROM entities AS x WHERE x\.entity_id COLLATE "C" = f\.object_value COLLATE "C"\) THEN 0 ELSE 1 END, CASE/)
    expect(runtimeFactsSql(true)).toContain('= f.object COLLATE "C") THEN 0 ELSE 1 END')
    expect(ENTITY_META_SQL).toBe('SELECT entity_id, kind, label FROM entities WHERE entity_id COLLATE "C" = ANY($1::text[]) ORDER BY entity_id COLLATE "C"')
  })
  it('a remote backend gives the API\'s bounded answer and no labels', async () => {
    const asked: string[] = []
    const hub = httpHub('http://api.example', (async (url: string) => { asked.push(url); return new Response(JSON.stringify({ available: true, filters: {}, limit: 200, count: 0, truncated: false, facts: [] })) }) as unknown as typeof fetch)
    const a = await hub.facts.queryGraph({ subject: null, predicate: null, valid_at: null, recorded_at: null, min_trust: null })
    expect(asked).toEqual(['http://api.example/api/v1/facts?limit=200'])
    expect(a.available && a.entities).toEqual({})
  })
})

describe('kinds come from the entities table (spec 0052)', () => {
  it('knows the notebook\'s kinds, each with its own glyph, the table\'s kind first and the id\'s prefix after', () => {
    const notebook = ['project', 'area', 'note', 'research_batch', 'handbook_page', 'repository', 'decision', 'requirement']
    for (const k of notebook) expect(ENTITY_KINDS.some((x) => x.id === k)).toBe(true)
    expect(new Set(ENTITY_KINDS.map((k) => k.glyph)).size).toBe(ENTITY_KINDS.length)
    expect(entityKind('x:1', 'research_batch')).toBe('research_batch')
    expect(entityKind('area:a1')).toBe('area')
    expect(entityKind('handbook:h', 'unknown-kind')).toBe('handbook_page')
    expect(entityKind('weird', 'service')).toBe('system')
    expect(kindCounts(FACTS, META).map((k) => `${k.label} ${k.n}`)).toEqual(['project 38', 'area 42', 'note 24', 'research batch 63', 'handbook 41', 'repository 16'])
  })
  it('never takes a URL for an entity, and with the entities table only its rows and subjects are entities', () => {
    const subjects = new Set(['project:p0'])
    expect(isEntity('https://github.com/owner/r1', subjects)).toBe(false)
    expect(isEntity('repository:owner/r1', subjects)).toBe(true)
    expect(isEntity('repository:owner/r1', subjects, new Set(['area:a0']))).toBe(false)
    expect(isEntity('area:a0', subjects, new Set(['area:a0']))).toBe(true)
  })
})

describe('values are folded into their entity (spec 0052)', () => {
  it('draws no value as a node by default, and puts each one on its subject', () => {
    const g = buildLivingGraph(FACTS, NODE_CAP, { meta: META })
    expect(g.nodes.filter((n) => n.kind === 'literal')).toHaveLength(0)
    expect(g.drawnFacts).toBe(FACTS.length)
    const repo = g.nodes.find((n) => n.id === 'repository:owner/r1')!
    expect(repo.attrs.map((a) => a.predicate)).toEqual(['description', 'url'])
    expect(repo.attrs[1].value).toBe('https://github.com/owner/r1')
    expect(repo.ek).toBe('repository')
    const rb = g.nodes.find((n) => n.id === 'research_batch:RB-03')!
    expect(rb.name).toBe('RB-03 A research batch with a title far longer than a label')
    expect(rb.label.length).toBeLessThanOrEqual(LABEL_MAX)
    expect(rb.label.endsWith('…')).toBe(true)
  })
  it('draws them as leaves when Show values is on', () => {
    const g = buildLivingGraph(FACTS.slice(0, 400), NODE_CAP, { meta: META, showValues: true })
    expect(g.nodes.some((n) => n.kind === 'literal')).toBe(true)
    expect(g.nodes.length).toBeLessThanOrEqual(NODE_CAP)
    expect(g.nodes.every((n) => n.attrs.length === 0)).toBe(true)
  })
})

describe('constellations: each entity round the busiest neighbour it hangs off (spec 0052)', () => {
  it('draws every entity and relationship, and makes the projects and areas the hubs', () => {
    const { g } = fitted(1140, 556)
    expect(g.nodes).toHaveLength(224)
    expect(g.edges).toHaveLength(RELS)
    const at = new Map(g.nodes.map((n) => [n.id, n]))
    for (const h of g.hubs) expect(['project', 'area']).toContain(at.get(h)!.ek)
    expect(g.hubs[0]).toBe('project:p0')
    // A member hangs off a neighbour it is linked to, and sits nearer it than the graph's spread.
    const spread = Math.hypot(...(['x', 'y'] as const).map((c) => Math.max(...g.nodes.map((n) => n[c])) - Math.min(...g.nodes.map((n) => n[c]))))
    for (const n of g.nodes.filter((x) => x.parent)) {
      expect(g.edges.some((e) => (e.from === n.id && e.to === n.parent) || (e.to === n.id && e.from === n.parent))).toBe(true)
      const p = at.get(n.parent!)!
      expect(Math.hypot(n.x - p.x, n.y - p.y)).toBeLessThan(spread / 2)
    }
    // No two discs overlap once it has settled.
    let overlapping = 0
    for (let i = 0; i < g.nodes.length; i++) for (let j = i + 1; j < g.nodes.length; j++) {
      const a = g.nodes[i], b = g.nodes[j]
      if (Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r) overlapping++
    }
    expect(overlapping).toBe(0)
  })
  it('is deterministic', () => {
    const a = fitted(900, 512).g.nodes.map((n) => [n.id, Math.round(n.x), Math.round(n.y)])
    const b = fitted(900, 512).g.nodes.map((n) => [n.id, Math.round(n.x), Math.round(n.y)])
    expect(a).toEqual(b)
  })
})

describe('labels at the fitted zoom: greedy, never overlapping (spec 0052)', () => {
  const inside = (l: { x: number; y: number; w: number; h: number }, w: number, h: number) => l.x >= 0 && l.y >= 0 && l.x + l.w <= w && l.y + l.h <= h
  for (const [name, w, h, floor] of [['desktop', 1140, 556, 14], ['the audit\'s 900 by 512 stage', 900, 512, 12], ['mobile', 356, 438, 7]] as const) {
    it(`labels at least ${floor} entities on ${name}, none overlapping, all on the stage, the busiest first`, () => {
      const { g, v, labels } = fitted(w, h)
      expect(labels.length).toBeGreaterThanOrEqual(floor)
      expect(labels.every((l) => inside(l, w, h))).toBe(true)
      const m = graphMetrics(g, v.k, w, h, labels, 0)
      expect(m).toMatchObject({ rendered_entity_nodes: 224, literal_leaf_nodes: 0, share_kind_other: 0, label_overlap_ratio: 0, settled: true })
      expect(m.entity_edges).toBeGreaterThanOrEqual(0.8 * m.rendered_entity_nodes)
      expect(labels[0].id).toBe('project:p0')
      expect(labels[0].text).toBe('project 0')
    })
  }
  it('labels a spotlit node and its neighbours first, and hides the dimmed', () => {
    const { g, v } = fitted(900, 512)
    const near = new Set(['note:n0', 'project:p1'])
    const labels = placeLabels(g.nodes, v, 900, 512, { near, hidden: (id) => !near.has(id) })
    expect(labels.map((l) => l.id).sort()).toEqual(['note:n0', 'project:p1'])
  })
  it('fades a label in with its degree and with the zoom, hill90\'s labelAlphaFor', () => {
    const leaf = { degree: 1, kind: 'entity' } as Pick<LgNode, 'degree' | 'kind'>
    expect(labelAlpha(leaf, 0.5, 100)).toBeLessThan(0.45)
    expect(labelAlpha(leaf, 1.6, 100)).toBeGreaterThan(0.75)
    expect(labelAlpha({ degree: 6, kind: 'entity' }, 0.5, 100)).toBeCloseTo(0.55, 5)
    expect(labelAlpha(leaf, 0.3, 3)).toBe(1)
    expect(labelAlpha(leaf, 0.3, 100, true)).toBe(1)
  })
})

describe('the living graph\'s toolbar and status (spec 0052)', () => {
  const view = (extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(LivingKnowledgeGraph, { facts: FACTS, query: {}, entityMeta: META, ...extra }))
  it('counts each real kind, offers Show values (off) and says honestly when no agent touched the graph', () => {
    const h = view()
    for (const s of ['project <strong>38</strong>', 'area <strong>42</strong>', 'note <strong>24</strong>', 'research batch <strong>63</strong>', 'handbook <strong>41</strong>', 'repository <strong>16</strong>']) expect(h).toContain(s)
    expect(h).not.toContain('other <strong>')
    expect(h).toMatch(/class="btn sm lkg-values-toggle" aria-pressed="false"/)
    expect(h).toContain('No agent touched this graph in the last 24h')
    expect(h).not.toContain('0 recent touches')
    expect(view({ facts: [...FACTS.slice(1), { ...FACTS[0], recorded_at: '2026-11-20T00:00:00Z' }] })).toContain('<details class="lkg-time-box"><summary>')
    expect(layoutFactsGraph(FACTS.slice(0, 10), undefined, META).nodes.find((n) => n.id === 'research_batch:RB-00')!.label).toBe('RB-00 A research batch …')
  })
})
