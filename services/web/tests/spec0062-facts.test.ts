import { describe, expect, it } from 'vitest'
import { accessSync, constants, readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { EntityMeta, Fact } from '@/lib/hub'
import { TOP_HUBS, bounds, buildLivingGraph, fitView, graphMetrics, placeLabels, seedConstellation, settle, stepLayout, topHubs, NODE_CAP, type LgNode } from '@/lib/living-graph'
import { BRAIN, GOLDEN_ANGLE, brainLayout, cometsFromEvents, fibonacciEllipsoid, projectPoint } from '@/lib/facts-brain'
import { compileWiki } from '@/lib/facts-wiki'
import { fromFacts, linkPulses } from '@/lib/hub-activity-stream'
import { LivingKnowledgeGraph } from '@/components/LivingKnowledgeGraph'
import { FactsWiki } from '@/components/FactsWiki'
import { countUpAt, useCountUp } from '@/components/useCountUp'
import { pedestalRingAt, pedestalRings } from '@/components/interactions/canvas'
import { dumpToFacts, parseFactsDump } from './facts-sql'

// Spec 0062: the G9 audit's /facts items. FACTS-06 (the top 12 hubs always labelled, at 1440 and at 390), FACTS-08 (the
// activity chip), FACTS-10 (the real export, read from its SQL), XR-LIVING-BRAIN (the Fibonacci ellipsoid and comets),
// XR-H50 (the Compiled wiki) and XR-M03 (the pedestal's brushing and count-up).

/** The stages the canvas gets: 1440 by 900 (main 1440 wide less its padding; 62vh tall) and 390 by 844 (the 720px rule). */
const STAGES = [['1440 by 900', 1392, 558], ['390 by 844', 356, 440], ['390 wide, edge to edge', 390, 440]] as const

/** One settled frame as LiveStage draws it: seeded for the stage's shape, settled, then (motion allowed) the warm tail
 *  the frame loop steps until alpha falls under 0.004, fitted, labelled; and the numbers it publishes. */
function frame(facts: Fact[], meta: Record<string, EntityMeta>, w: number, h: number, reduced: boolean) {
  const g = buildLivingGraph(facts, NODE_CAP, { meta })
  const aspect = Math.max(0.5, Math.min(2.6, w / h))
  seedConstellation(g, aspect)
  if (reduced) settle(g, 260, { aspect })
  else { settle(g, 200, { aspect }); for (let a = 0.25; a > 0.004; a *= 0.96) stepLayout(g, a, { aspect }) }
  const v = fitView(bounds(g.nodes, 24), w, h)
  const labels = placeLabels(g.nodes, v, w, h)
  return { g, v, labels, m: graphMetrics(g, v.k, w, h, labels, 0) }
}
const overlapping = (ls: readonly { x: number; y: number; w: number; h: number }[]) =>
  ls.filter((a, i) => ls.some((b, j) => i !== j && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)).length

// --- FACTS-10: the SQL export's shape, parsed (a made-up dump, not real data) ------------------------------------------

/** A dump in facts_export.py's exact format. Its rows are made up for this test; they are not the real export. */
const SYNTHETIC_SQL = `-- facts-graph.sql: a made-up dump in the export's format, for the parser's test only.
-- Rows: 3 entities, 2 evidence, 4 facts (made up).
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
TRUNCATE TABLE public.facts, public.evidence, public.entities;
INSERT INTO public.entities (entity_id, kind, label, created_at) VALUES
('area:made-up', 'area', 'A made-up area', '2026-11-03T00:00:00Z'),
('project:sample', 'project', 'The sample''s project', '2026-11-04T00:00:00Z');
INSERT INTO public.entities (entity_id, kind, label, created_at) VALUES
('note:0001', 'note', 'Note, with a comma; and a semicolon', '2026-11-05T00:00:00Z');
INSERT INTO public.evidence (evidence_id, source_kind, source_ref, content_sha256, observed_at, notes) VALUES
('evidence:a.md', 'notebook_note', 'a.md', '${'a'.repeat(64)}', '2026-11-05T00:00:00Z', 'Front matter (made up)'),
('evidence:b.md', 'area_note', 'b.md', NULL, '2026-11-06T00:00:00Z', NULL);
INSERT INTO public.facts (fact_id, subject_id, predicate, object_value, trust_grade, evidence_id, valid_from, valid_to, recorded_at, superseded_at, superseded_by) VALUES
('fact:1', 'note:0001', 'in_project', 'project:sample', 'sourced', 'evidence:a.md', '2026-11-05T00:00:00Z', NULL, '2026-11-05T00:00:00Z', NULL, NULL),
('fact:2', 'project:sample', 'in_area', 'area:made-up', 'sourced', 'evidence:b.md', '2026-11-04T00:00:00Z', NULL, '2026-11-06T00:00:00Z', NULL, NULL),
('fact:3', 'project:sample', 'status', 'draft', 'inferred', 'evidence:b.md', '2026-11-04T00:00:00Z', '2026-11-06T00:00:00Z', '2026-11-04T00:00:00Z', '2026-11-06T00:00:00Z', 'fact:4'),
('fact:4', 'project:sample', 'status', 'it''s live (1, 2)', 'sourced', 'evidence:b.md', '2026-11-06T00:00:00Z', NULL, '2026-11-06T00:00:00Z', NULL, NULL);
`

describe('the fact-graph SQL export, parsed (spec 0062, FACTS-10)', () => {
  it('reads a made-up dump in the export\'s exact format: header, several INSERT blocks, doubled quotes, NULL, commas in strings', () => {
    const d = parseFactsDump(SYNTHETIC_SQL)
    expect(d.header).toEqual({ entities: 3, evidence: 2, facts: 4 })
    expect([d.tables.entities.length, d.tables.evidence.length, d.tables.facts.length]).toEqual([3, 2, 4])
    expect(d.tables.entities[1].label).toBe("The sample's project")
    expect(d.tables.entities[2].label).toBe('Note, with a comma; and a semicolon')
    expect(d.tables.evidence[1]).toMatchObject({ content_sha256: null, notes: null })
    const { facts, meta, dropped } = dumpToFacts(d)
    expect(dropped).toBe(0)
    expect(meta['project:sample']).toEqual({ kind: 'project', label: "The sample's project" })
    expect(facts[3]).toMatchObject({ object_value: "it's live (1, 2)", valid_to: null, superseded_at: null, source: 'notebook' })
    expect(facts[2]).toMatchObject({ superseded_at: '2026-11-06T00:00:00Z', superseded_by: 'fact:4', valid_to: '2026-11-06T00:00:00Z' })
    expect(facts[0].evidence.content_sha256).toBe('a'.repeat(64))
    expect(() => parseFactsDump("INSERT INTO public.facts (a, b) VALUES\n('x');")).toThrow(/1 values for 2 columns/)
  })
})

// --- FACTS-06: the top 12 hubs labelled at every width -------------------------------------------------------------------

/** A made-up graph shaped like the notebook's export (224 entities of six kinds; areas and projects the hubs, with labels
 *  as long as the real ones), written as a dump in the export's format and read back through the parser. */
function syntheticDump(): string {
  const q = (s: string | null) => (s === null ? 'NULL' : `'${s.replaceAll("'", "''")}'`)
  const T = '2026-11-18T00:00:00Z'
  const AREAS = ['Platform engineering', 'Graph engineering', 'Loop engineering', 'Agent coordination', 'Knowledge architecture lab', 'Kubernetes platform', 'Observability', 'Identity and access', 'Dashboards and views', 'Backup and restore', 'Networking', 'Documentation research']
  const ents: [string, string, string][] = []
  AREAS.forEach((l, i) => ents.push([`area:a${i}`, 'area', l]))
  for (let i = 12; i < 42; i++) ents.push([`area:a${i}`, 'area', `Area number ${i} of the made-up lab`])
  for (let i = 0; i < 38; i++) ents.push([`project:p${i}`, 'project', i === 0 ? 'Central Hub' : `Made-up project ${i}`])
  for (let i = 0; i < 63; i++) ents.push([`research_batch:RB-${i}`, 'research_batch', `RB-${i} A made-up research batch title`])
  for (let i = 0; i < 41; i++) ents.push([`handbook_page:h${i}`, 'handbook_page', `Handbook page ${i}`])
  for (let i = 0; i < 24; i++) ents.push([`note:n${i}`, 'note', `Note ${i}`])
  for (let i = 0; i < 16; i++) ents.push([`repository:o/r${i}`, 'repository', `o/r${i}`])
  const facts: string[] = []
  const f = (s: string, p: string, o: string) => facts.push(`(${q(`fact:${facts.length}`)}, ${q(s)}, ${q(p)}, ${q(o)}, 'sourced', 'evidence:x', ${q(T)}, NULL, ${q(T)}, NULL, NULL)`)
  for (let i = 0; i < 63; i++) { f(`research_batch:RB-${i}`, 'in_project', `project:p${i < 30 ? 0 : 1 + (i % 7)}`); f(`research_batch:RB-${i}`, 'in_area', `area:a${i % 12}`) }
  for (let i = 0; i < 24; i++) { f(`note:n${i}`, 'in_project', `project:p${1 + (i % 5)}`); f(`note:n${i}`, 'in_area', `area:a${i % 9}`) }
  for (let i = 0; i < 41; i++) { f(`handbook_page:h${i}`, 'in_area', `area:a${(i * 5) % 12}`); if (i % 4 === 0) f(`handbook_page:h${i}`, 'cites_repository', `repository:o/r${i % 16}`) }
  for (let i = 1; i < 38; i++) f(`project:p${i}`, 'in_area', `area:a${12 + (i % 30)}`)
  for (let i = 12; i < 42; i++) f(`area:a${i}`, 'part_of', `area:a${i % 12}`)
  for (let i = 0; i < 16; i++) f(`repository:o/r${i}`, 'used_by', `project:p${i % 4}`)
  for (const [e] of ents) f(e, 'description', `What ${e} is about.`)
  const rows = (xs: string[]) => xs.join(',\n') + ';'
  return [
    '-- A made-up dump in the export\'s format (not real data).',
    `-- Rows: ${ents.length} entities, 1 evidence, ${facts.length} facts.`,
    'INSERT INTO public.entities (entity_id, kind, label, created_at) VALUES', rows(ents.map(([e, k, l]) => `(${q(e)}, ${q(k)}, ${q(l)}, ${q(T)})`)),
    'INSERT INTO public.evidence (evidence_id, source_kind, source_ref, content_sha256, observed_at, notes) VALUES', rows([`('evidence:x', 'notebook_note', 'x.md', NULL, ${q(T)}, NULL)`]),
    'INSERT INTO public.facts (fact_id, subject_id, predicate, object_value, trust_grade, evidence_id, valid_from, valid_to, recorded_at, superseded_at, superseded_by) VALUES', rows(facts),
  ].join('\n')
}

describe('the top 12 hubs are always labelled, none overlapping (spec 0062, FACTS-06)', () => {
  const { facts, meta } = dumpToFacts(parseFactsDump(syntheticDump()))
  for (const [name, w, h] of STAGES) for (const reduced of [true, false]) {
    it(`labels every one of the top ${TOP_HUBS} hubs on the ${name} stage (${w} by ${h}), motion ${reduced ? 'reduced' : 'allowed'}, with no two labels overlapping`, () => {
      const { g, labels, m } = frame(facts, meta, w, h, reduced)
      const top = topHubs(g.nodes)
      expect(top).toHaveLength(TOP_HUBS)
      const drawn = new Set(labels.map((l) => l.id))
      expect(top.filter((n) => !drawn.has(n.id)).map((n) => n.label)).toEqual([])
      expect(overlapping(labels)).toBe(0)
      expect(labels.every((l) => l.x >= 0 && l.y >= 0 && l.x + l.w <= w && l.y + l.h <= h)).toBe(true)
      expect(m.top_hub_labels).toEqual(top.map((n) => n.label))
      expect(m.top_hubs_labelled).toBe(TOP_HUBS)
      expect(m.label_overlap_ratio).toBe(0)
    })
  }
  it('stands a hub\'s label off its node, smaller or cut, rather than drop it, when its four spots are taken', () => {
    // Thirty nodes in one tight knot in the middle of a narrow stage: every hub's own spots collide.
    const knot: LgNode[] = Array.from({ length: 30 }, (_, i) => ({ id: `area:k${String(i).padStart(2, '0')}`, kind: 'entity', ek: 'area', label: `Knotted area number ${i}`, name: '', degree: 40 - i,
      x: (i % 6) * 3, y: Math.floor(i / 6) * 3, vx: 0, vy: 0, r: 8, pinned: false, attrs: [], parent: null, rest: 0 }))
    const labels = placeLabels(knot, { x: 180, y: 200, k: 1 }, 356, 440)
    const top = topHubs(knot).map((n) => n.id)
    expect(top.every((id) => labels.some((l) => l.id === id))).toBe(true)
    expect(overlapping(labels)).toBe(0)
    expect(labels.filter((l) => l.hub && l.leader).length).toBeGreaterThan(0)
  })
  it('publishes top_hub_labels and top_hubs_labelled in window.__HUB_GRAPH_METRICS__', () => {
    const src = readFileSync('src/components/LivingKnowledgeGraph.tsx', 'utf8')
    expect(src).toMatch(/labels\.map\(\(\{ id, x, y, w: bw, h: bh \}\) => \(\{ id, x, y, w: bw, h: bh \}\)\)/)
    const m = graphMetrics({ facts: 1, drawnFacts: 1, nodes: [{ id: 'a:1', kind: 'entity', ek: 'other', degree: 3, label: 'One' }, { id: 'a:2', kind: 'entity', ek: 'other', degree: 1, label: 'Two' }], edges: [] }, 1, 100, 100, [{ id: 'a:2', x: 10, y: 10, w: 20, h: 10 }], 0)
    expect(m.top_hub_labels).toEqual(['One', 'Two'])
    expect(m.top_hubs_labelled).toBe(1)
  })
})

// --- FACTS-10: the real export, when the run names it ----------------------------------------------------------------

const REAL = process.env.HUB_REALDATA_FACTS_SQL ?? ''
const readable = (() => { if (!REAL) return false; try { accessSync(REAL, constants.R_OK); return true } catch { return false } })()

describe('the real fact-graph export (spec 0062, FACTS-10)', () => {
  it.skipIf(!readable)('[skipped unless HUB_REALDATA_FACTS_SQL names a readable facts-graph.sql] parses the real export and meets Wave 1 at 1440 and at 390', () => {
    const d = parseFactsDump(readFileSync(REAL, 'utf8'))
    expect(d.header).not.toBeNull()
    expect({ entities: d.tables.entities?.length, evidence: d.tables.evidence?.length, facts: d.tables.facts?.length }).toEqual(d.header)
    const { facts, meta, dropped } = dumpToFacts(d)
    expect(facts.length + dropped).toBe(d.header!.facts)
    for (const [name, w, h] of STAGES) for (const reduced of [true, false]) {
      const { g, labels, m } = frame(facts, meta, w, h, reduced)
      const at = `${name}, motion ${reduced ? 'reduced' : 'allowed'}`
      expect(m.rendered_entity_nodes, at).toBeGreaterThanOrEqual(150)
      expect(m.share_kind_other, at).toBeLessThanOrEqual(0.1)
      expect(m.literal_leaf_nodes, at).toBe(0)
      expect(m.entity_edges, at).toBeGreaterThanOrEqual(0.8 * m.rendered_entity_nodes)
      expect(m.label_overlap_ratio, at).toBeLessThanOrEqual(0.05)
      expect(overlapping(labels), at).toBe(0)
      expect(m.top_hubs_labelled, `${at}: ${m.top_hub_labels.join(', ')}`).toBe(Math.min(TOP_HUBS, m.rendered_entity_nodes))
      expect(m.top_hub_labels).toEqual(topHubs(g.nodes).map((n) => n.label))
    }
  })
})

// --- XR-LIVING-BRAIN: the Fibonacci ellipsoid and the comets ------------------------------------------------------------

describe('the Living Brain\'s Fibonacci ellipsoid (spec 0062, XR-LIVING-BRAIN)', () => {
  it('puts n points on the ellipsoid, one per height band, a golden angle apart in longitude, evenly spread', () => {
    const [a, b, c] = [340, 230, 260]
    const pts = fibonacciEllipsoid(200, a, b, c)
    expect(pts).toHaveLength(200)
    for (const p of pts) expect(p.x * p.x / (a * a) + p.y * p.y / (b * b) + p.z * p.z / (c * c)).toBeCloseTo(1, 9)
    for (let i = 1; i < pts.length; i++) expect(pts[i].y).toBeLessThan(pts[i - 1].y)
    expect(pts[0].y / b).toBeCloseTo(1 - 1 / 200, 9)
    const lon = (p: { x: number; z: number }) => Math.atan2(p.z / c, p.x / a)
    for (let i = 1; i < 20; i++) {
      const d = (((lon(pts[i]) - lon(pts[i - 1])) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
      expect(d).toBeCloseTo(GOLDEN_ANGLE, 9)
    }
    // Even: on the unit sphere every point's nearest neighbour is within a narrow band, so no clump and no hole.
    const unit = fibonacciEllipsoid(200)
    const nn = unit.map((p, i) => Math.min(...unit.filter((_, j) => j !== i).map((q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z))))
    expect(Math.min(...nn) / Math.max(...nn)).toBeGreaterThan(0.5)
    const mean = unit.reduce((s, p) => ({ x: s.x + p.x / 200, y: s.y + p.y / 200, z: s.z + p.z / 200 }), { x: 0, y: 0, z: 0 })
    expect(Math.hypot(mean.x, mean.y, mean.z)).toBeLessThan(0.02)
  })
  it('turns and tilts a point without changing its length, and shades by depth: near 1, far 0', () => {
    expect(projectPoint({ x: 0, y: 0, z: 100 }, 0, 0, 100).depth).toBeCloseTo(1, 9)
    expect(projectPoint({ x: 0, y: 0, z: -100 }, 0, 0, 100).depth).toBeCloseTo(0, 9)
    expect(projectPoint({ x: 100, y: 0, z: 0 }, Math.PI / 2, 0, 100).depth).toBeCloseTo(0, 9)
    const p = { x: 30, y: -40, z: 50 }
    for (const [yaw, tilt] of [[0.3, 0.32], [2, -1], [5, 0.1]]) {
      const r = projectPoint(p, yaw, tilt, 100)
      const z = (r.depth * 2 - 1) * 100
      expect(Math.hypot(r.x, r.y, z)).toBeCloseTo(Math.hypot(p.x, p.y, p.z), 9)
    }
  })
  it('deals the nodes onto the lattice by kind, so each kind is one band, deterministically', () => {
    const nodes = [...Array.from({ length: 10 }, (_, i) => ({ id: `note:${i}`, ek: 'note' as const, degree: i })), ...Array.from({ length: 10 }, (_, i) => ({ id: `area:${i}`, ek: 'area' as const, degree: i }))]
    const at = brainLayout(nodes, 0, { ...BRAIN, tilt: 0 })
    expect(brainLayout(nodes, 0, { ...BRAIN, tilt: 0 })).toEqual(at)
    // The legend puts area before note, so every area sits above every note (y down on the stage).
    const ys = (k: string) => nodes.filter((n) => n.ek === k).map((n) => at.get(n.id)!.y)
    expect(Math.max(...ys('area'))).toBeLessThan(Math.min(...ys('note')))
    for (const p of at.values()) { expect(p.depth).toBeGreaterThanOrEqual(0); expect(p.depth).toBeLessThanOrEqual(1) }
  })
})

const T0 = '2026-12-05T10:00:00Z'
const mk = (id: string, s: string, p: string, o: string, extra: Partial<Fact> = {}): Fact => ({
  fact_id: id, subject_id: s, predicate: p, object_value: o, trust_grade: 'sourced', evidence_id: `ev-${id}`, valid_from: T0, valid_to: null, recorded_at: T0, superseded_at: null, superseded_by: null,
  evidence: { evidence_id: `ev-${id}`, source_kind: 'notebook_note', source_ref: `${id}.md`, content_sha256: null, observed_at: T0, notes: null }, source: 'notebook', ...extra,
})

describe('the Living Brain\'s comets come from events only (spec 0062, XR-LIVING-BRAIN)', () => {
  const facts = [mk('f1', 'note:a', 'in_project', 'project:x'), mk('f2', 'project:x', 'in_area', 'area:y'), mk('f3', 'note:b', 'in_area', 'area:y')]
  const g = buildLivingGraph(facts)
  it('draws no comet with no event, however busy the graph', () => {
    expect(cometsFromEvents(g.edges, [], [])).toEqual([])
  })
  it('puts a comet on each drawn edge an event names, by its fact or as an agent\'s hop, once, and none elsewhere', () => {
    const runtime = mk('f2', 'project:x', 'in_area', 'area:y', { source: 'runtime', evidence: { ...facts[1].evidence, source_kind: 'api', source_ref: 'api-call-1', notes: 'asserted by builder' } })
    const events = fromFacts([runtime])
    const comets = cometsFromEvents(g.edges, events, [])
    expect(comets.map((c) => [c.edgeId, c.agent, c.verb])).toEqual([['e:f2', 'builder', 'asserting']])
    const hop = cometsFromEvents(g.edges, [], [{ from: 'area:y', to: 'note:b', agent: 'scout', verb: 'reading' }])
    expect(hop).toMatchObject([{ edgeId: 'e:f3', from: 'area:y', to: 'note:b', agent: 'scout' }])
    expect(cometsFromEvents(g.edges, [{ factId: 'not-drawn', agent: 'x', verb: 'reading' }], [{ from: 'note:a', to: 'area:y', agent: 'x', verb: 'reading' }])).toEqual([])
    const ids = new Set(g.nodes.map((n) => n.id))
    expect(cometsFromEvents(g.edges, events, linkPulses(events, ids)).length).toBe(1)
  })
  it('the stage draws comets with paintComets from cometsFromEvents, and still with motion reduced', () => {
    const src = readFileSync('src/components/LivingKnowledgeGraph.tsx', 'utf8')
    expect(src).toContain('cometsFromEvents(lg.edges, activity, xr.pulses)')
    expect(src).toMatch(/activity\.length \? cometsFromEvents/)
    expect(src).toMatch(/paintComets\([\s\S]*tone, now, still\)/)
    expect(readFileSync('src/components/interactions/canvas.ts', 'utf8')).toMatch(/const head = still \? /)
  })
})

// --- FACTS-08: the activity chip -----------------------------------------------------------------------------------------

describe('the /facts activity chip (spec 0062, FACTS-08)', () => {
  const facts = [mk('f1', 'note:a', 'in_project', 'project:x'), mk('f2', 'project:x', 'in_area', 'area:y')]
  const chip = (html: string) => /<span class="lkg-activity-chip[^"]*" role="status" data-testid="facts-activity-chip"[^>]*><span class="lkg-chip-dot" aria-hidden="true"><\/span>[\s\S]*?<\/span>/.exec(html)?.[0] ?? ''
  it('is a status chip with a dot, first in the graph\'s toolbar, saying honestly that no agent touched the graph', () => {
    const html = renderToStaticMarkup(createElement(LivingKnowledgeGraph, { facts, query: {} }))
    const tools = html.indexOf('role="toolbar" aria-label="Graph tools"')
    const at = html.indexOf('data-testid="facts-activity-chip"')
    expect(at).toBeGreaterThan(tools)
    expect(at).toBeLessThan(html.indexOf('lkg-search'))
    const c = chip(html)
    expect(c).toContain('class="lkg-chip-dot"')
    expect(c).toContain('No agent touched this graph in the last 24h')
    expect(c).toContain('data-graph-activity="0"')
    expect(html).not.toContain('lkg-idle')
    expect(readFileSync('src/styles/app.css', 'utf8')).not.toMatch(/\.lkg-idle/)
  })
  it('shows the live count and the newest agent\'s verb when events name the graph', () => {
    const runtime = mk('f9', 'project:x', 'status', 'ok', { source: 'runtime', evidence: { ...facts[0].evidence, source_kind: 'api', source_ref: 'api-call-1', notes: 'asserted by builder' } })
    const html = renderToStaticMarkup(createElement(LivingKnowledgeGraph, { facts: [...facts, runtime], query: {}, activity: fromFacts([runtime]) }))
    const c = chip(html)
    expect(c).toMatch(/class="lkg-activity-chip on"/)
    expect(c).toMatch(/\d+ live events? · <strong>builder<\/strong> asserting/)
    expect(c).not.toContain('No agent touched')
  })
})

// --- XR-H50: the Compiled wiki ---------------------------------------------------------------------------------------

describe('the Compiled wiki: the tangle as a tree (spec 0062, XR-H50)', () => {
  const facts = [
    mk('f1', 'note:a', 'in_project', 'project:x'), mk('f2', 'note:b', 'in_project', 'project:x'), mk('f3', 'project:x', 'in_area', 'area:y'),
    mk('f4', 'note:c', 'in_area', 'area:y'), mk('f5', 'project:x', 'status', 'draft', { valid_to: '2026-12-04T00:00:00Z', superseded_at: '2026-12-04T00:00:00Z', superseded_by: 'f6', recorded_at: '2026-12-01T00:00:00Z' }),
    mk('f6', 'project:x', 'status', 'live', { valid_from: '2026-12-04T00:00:00Z', recorded_at: '2026-12-04T12:00:00Z' }), mk('f7', 'lone:z', 'colour', 'blue'),
  ]
  const meta = { 'project:x': { kind: 'project', label: 'Project X' }, 'area:y': { kind: 'area', label: 'Area Y' } }
  it('hangs each entity off its busiest neighbour, outlines kind → hub → entity, and splits current from was', () => {
    const w = compileWiki(facts, meta)
    expect(w).toMatchObject({ entities: 6, facts: 7, current: 6, superseded: 1 })
    // project:x (3 links) is the hub: the notes hang off it, and area:y (2 links) hangs off it too.
    const proj = w.sections.find((s) => s.kind === 'project')!
    expect(proj.hubs.map((h) => h.hub.id)).toEqual(['project:x'])
    expect(proj.hubs[0].members.map((m) => m.id).sort()).toEqual(['area:y', 'note:a', 'note:b', 'note:c'])
    expect(w.sections.find((s) => s.kind === 'other')!.hubs.map((h) => h.hub.id)).toEqual(['lone:z'])
    const x = proj.hubs[0].hub
    expect(x.label).toBe('Project X')
    expect(x.current.map((s) => `${s.predicate} ${s.object}`)).toEqual(['in_area Area Y', 'status live'])
    expect(x.was).toMatchObject([{ predicate: 'status', object: 'draft', supersededAt: '2026-12-04T00:00:00Z', supersededBy: 'f6', validTo: '2026-12-04T00:00:00Z', recordedAt: '2026-12-01T00:00:00Z' }])
    expect(x.current[1]).toMatchObject({ validFrom: '2026-12-04T00:00:00Z', recordedAt: '2026-12-04T12:00:00Z' })
    // Every entity appears exactly once in the tree.
    const all = w.sections.flatMap((s) => s.hubs.flatMap((h) => [h.hub.id, ...h.members.map((m) => m.id)]))
    expect(all.length).toBe(new Set(all).size)
    expect(all.length).toBe(w.entities)
  })
  it('renders each fact as a sentence with its times, a superseded one struck through as "was"', () => {
    const html = renderToStaticMarkup(createElement(FactsWiki, { facts, meta }))
    expect(html).toContain('aria-label="Compiled wiki"')
    expect(html).toContain('data-wiki-entities="6"')
    expect(html).toMatch(/<li class="fw-s fw-was" data-fact="f5"><span class="fw-was-tag">was<\/span><s>/)
    expect(html).toContain('held from <time dateTime="2026-12-04T00:00:00Z">2026-12-04</time>')
    expect(html).toContain('recorded <time dateTime="2026-12-04T12:00:00Z">2026-12-04</time>')
    expect(html).toContain('superseded <time dateTime="2026-12-04T00:00:00Z">')
  })
  it('is offered on /facts\' graph as the Compiled Wiki view (spec 0063 renamed the Compiled wiki · Tangle → Tree toggle)', () => {
    const html = renderToStaticMarkup(createElement(LivingKnowledgeGraph, { facts, query: {}, entityMeta: meta }))
    expect(html).toMatch(/class="btn sm lkg-wiki-toggle" aria-pressed="false" title="Compiled wiki: the tangle as a tree[^>]*>.*Compiled Wiki/)
    expect(html).toMatch(/class="btn sm lkg-brain-toggle" aria-pressed="false"/)
  })
})

// --- XR-M03: the pedestal's brushing and count-up ----------------------------------------------------------------------

describe('the pedestal hero: linked brushing and count-up (spec 0062, XR-M03)', () => {
  it('finds the ring a point lies on, innermost first, and none away from them', () => {
    const rings = pedestalRings({ minX: 100, maxX: 700, maxY: 400 }, 500)
    expect(rings).toHaveLength(3)
    const on = (i: number) => ({ x: rings[i].cx + rings[i].rx, y: rings[i].cy })
    expect([0, 1, 2].map((i) => pedestalRingAt(rings, on(i).x, on(i).y))).toEqual([0, 1, 2])
    expect(pedestalRingAt(rings, rings[0].cx, rings[0].cy + rings[0].ry)).toBe(0)
    expect(pedestalRingAt(rings, 400, 100)).toBeNull()
  })
  it('counts up with an ease-out to the value, and is the value itself at the end, at once, and on the server', () => {
    expect(countUpAt(0, 250, 0, 900)).toBe(0)
    expect(countUpAt(0, 250, 450, 900)).toBeGreaterThan(125)
    expect(countUpAt(0, 250, 900, 900)).toBe(250)
    expect(countUpAt(10, 250, 0, 0)).toBe(250)
    function Probe() { return createElement('b', null, useCountUp(858)) }
    expect(renderToStaticMarkup(createElement(Probe))).toBe('<b>858</b>')
  })
  it('the stage brushes the pedestal ring\'s nodes, and its stats light their ring, from the real graph only', () => {
    const src = readFileSync('src/components/LivingKnowledgeGraph.tsx', 'utf8')
    expect(src).toContain('pedestalRingAt(rings.current, p.x, p.y)')
    expect(src).toContain('paintPedestal(ctx, box, pal.accent, now, still, h, bs?.ring ?? null)')
    expect(src).toMatch(/onPointerEnter=\{\(\) => setRing\(i\)\}/)
    expect(src).toMatch(/useCountUp\(s\.n, \{ still \}\)/)
  })
})
