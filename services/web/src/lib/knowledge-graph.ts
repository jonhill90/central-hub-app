// The knowledge graph on /facts (spec 0051): the model under its three modes, Living Brain, 3D Hologram Pedestal and
// Evidence Waffle & Proof Trail. Pure: no data is read here, nothing is random and no clock is read unless a caller
// passes one, so the server, the browser and a test get the same answer for the same input.
//
// What spec 0050's living graph got wrong on real data: it drew every scalar value (`status = done`, a handbook kind, a
// date) as a node on a stick, and it drew the API's first 50 rows, which are mostly those values. Here an edge is only
// ever a fact between two entities (an object that is a row of `entities`, or some fact's subject); every other fact is
// an attribute folded onto its subject's node, shown in the hover card and the inspector. Values are drawn as leaves only
// when a person asks to (Show literal values). Each node carries its entity row's kind and human label.
import type { Fact, GraphEntity, TrustGrade } from './hub'
import type { Contradiction } from './kg'
import type { Touch } from './living-graph'

export const KG_NODE_CAP = 400

// --- entity kinds -----------------------------------------------------------------------------------------------------

/** The entity kinds the fact graph holds (the notebook's export and loop-engine's runtime facts), in legend order. Each
 *  has a glyph drawn in its node, so a kind is never told by colour alone, and a tone: one of the theme's tokens. */
export const KG_KINDS = [
  { id: 'project', label: 'Projects', glyph: 'P', tone: 'cat1', aliases: ['project'] },
  { id: 'area', label: 'Areas', glyph: 'A', tone: 'cat3', aliases: ['area'] },
  { id: 'decision', label: 'Decisions', glyph: 'D', tone: 'warn', aliases: ['decision', 'adr'] },
  { id: 'requirement', label: 'Requirements', glyph: 'Q', tone: 'warn', aliases: ['requirement', 'req'] },
  { id: 'repository', label: 'Repositories', glyph: 'R', tone: 'cat2', aliases: ['repository', 'repo'] },
  { id: 'handbook_page', label: 'Handbook pages', glyph: 'H', tone: 'info', aliases: ['handbook_page', 'handbook'] },
  { id: 'research_batch', label: 'Research batches', glyph: 'B', tone: 'muted', aliases: ['research_batch', 'batch'] },
  { id: 'note', label: 'Notes', glyph: 'N', tone: 'text', aliases: ['note'] },
  { id: 'agent', label: 'Agents', glyph: '@', tone: 'cat1', aliases: ['agent'] },
  { id: 'service', label: 'Services', glyph: 'S', tone: 'cat2', aliases: ['service', 'svc', 'system'] },
  { id: 'host', label: 'Hosts', glyph: 'H', tone: 'cat3', aliases: ['host', 'node', 'vm'] },
  { id: 'db', label: 'Databases', glyph: 'D', tone: 'text', aliases: ['db', 'database'] },
  { id: 'run', label: 'Loop runs', glyph: 'L', tone: 'info', aliases: ['loop-run', 'loop_run', 'run'] },
  { id: 'other', label: 'Other', glyph: '·', tone: 'muted', aliases: [] },
] as const
export type KgKind = (typeof KG_KINDS)[number]['id']
export type KgTone = (typeof KG_KINDS)[number]['tone']
const KIND_BY_ALIAS = new Map<string, KgKind>(KG_KINDS.flatMap((k) => k.aliases.map((a) => [a, k.id] as [string, KgKind])))
export const kindInfo = (k: KgKind) => KG_KINDS.find((x) => x.id === k)!

/** An entity's kind: its `entities` row's kind when there is one, else the prefix of its id; `other` when neither names one. */
export function kgKind(id: string, rowKind?: string | null): KgKind {
  const fromRow = rowKind ? KIND_BY_ALIAS.get(rowKind.toLowerCase()) : undefined
  if (fromRow) return fromRow
  const i = id.indexOf(':')
  return (i > 0 ? KIND_BY_ALIAS.get(id.slice(0, i).toLowerCase()) : undefined) ?? 'other'
}

const ENTITY_RE = /^[a-z][a-z0-9_-]*:[^\s]+$/
/** Whether an object names an entity: a row of `entities`, some fact's subject, or (with no entity rows at all) a
 *  kind-prefixed id. A URL (`https://…`) is never an entity. */
export function isEntityValue(value: string, known: ReadonlySet<string>, subjects: ReadonlySet<string>, rows: boolean): boolean {
  if (known.has(value) || subjects.has(value)) return true
  return !rows && ENTITY_RE.test(value) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)
}

// --- the graph --------------------------------------------------------------------------------------------------------

export interface KgAttr { factId: string; predicate: string; value: string; grade: TrustGrade; superseded: boolean }
export interface KgNode {
  id: string; kind: KgKind; label: string; degree: number; literal: boolean
  /** The scalar facts folded onto this node (empty for a literal leaf). */
  attrs: KgAttr[]
  /** Its cluster (index into clusters); the simulation moves x, y. */
  cluster: number; x: number; y: number; vx: number; vy: number; r: number; pinned: boolean
}
export interface KgEdge { id: string; factId: string; from: string; to: string; predicate: string; grade: TrustGrade; superseded: boolean; literal: boolean; runtime: boolean }
export interface KgCluster { kind: KgKind; label: string; count: number; x: number; y: number; r: number }
export interface KnowledgeGraph {
  nodes: KgNode[]; edges: KgEdge[]; clusters: KgCluster[]
  /** How many facts came in; how many are edges between entities; how many are attributes folded onto nodes. */
  facts: number; relationFacts: number; attributeFacts: number
  /** Entities named by the facts, and how many of them fit the cap. */
  totalEntities: number; cut: number
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
export const literalNodeId = (subject: string, value: string) => `lit:${subject}\u0000${value}`

/** A readable label: the entity row's label, else the id after its kind prefix. */
export function labelOf(id: string, row?: GraphEntity): string {
  if (row?.label && row.label.trim()) return row.label.trim()
  const i = id.indexOf(':')
  return i > 0 ? id.slice(i + 1) : id
}

export interface BuildOptions { cap?: number; showLiterals?: boolean }

/** The facts and entity rows as a graph of entities. Facts between two entities are edges; the rest are attributes of
 *  their subject (or literal leaves when showLiterals). Past `cap` nodes the least connected entities are left out. */
export function buildKnowledgeGraph(facts: readonly Fact[], entities: readonly GraphEntity[] = [], o: BuildOptions = {}): KnowledgeGraph {
  const { cap = KG_NODE_CAP, showLiterals = false } = o
  const rows = new Map(entities.map((e) => [e.entity_id, e]))
  const subjects = new Set(facts.map((f) => f.subject_id))
  const isEnt = (v: string) => isEntityValue(v, rows as unknown as ReadonlySet<string>, subjects, entities.length > 0)
  const relations = facts.filter((f) => isEnt(f.object_value))
  const attributes = facts.filter((f) => !isEnt(f.object_value))
  const degree = new Map<string, number>()
  for (const f of relations) for (const id of [f.subject_id, f.object_value]) degree.set(id, (degree.get(id) ?? 0) + 1)
  for (const f of attributes) if (!degree.has(f.subject_id)) degree.set(f.subject_id, 0)
  const ranked = [...degree.keys()].sort((a, b) => degree.get(b)! - degree.get(a)! || cmp(a, b))
  const kept = new Set(ranked.slice(0, cap))
  const nodes = new Map<string, KgNode>()
  const node = (id: string, literal = false, label = ''): KgNode => {
    let n = nodes.get(id)
    if (!n) {
      n = { id, kind: literal ? 'other' : kgKind(id, rows.get(id)?.kind), label: clip(literal ? label : labelOf(id, rows.get(id)), literal ? 24 : 34), degree: 0, literal, attrs: [], cluster: 0, x: 0, y: 0, vx: 0, vy: 0, r: 0, pinned: false }
      nodes.set(id, n)
    }
    return n
  }
  for (const id of ranked) if (kept.has(id)) node(id)
  const edges: KgEdge[] = []
  for (const f of relations) {
    if (!kept.has(f.subject_id) || !kept.has(f.object_value) || f.subject_id === f.object_value) continue
    edges.push({ id: `e:${f.fact_id}`, factId: f.fact_id, from: f.subject_id, to: f.object_value, predicate: f.predicate, grade: f.trust_grade, superseded: f.superseded_at !== null, literal: false, runtime: f.source === 'runtime' })
    node(f.subject_id).degree++; node(f.object_value).degree++
  }
  for (const f of attributes) {
    if (!kept.has(f.subject_id)) continue
    node(f.subject_id).attrs.push({ factId: f.fact_id, predicate: f.predicate, value: f.object_value, grade: f.trust_grade, superseded: f.superseded_at !== null })
    if (showLiterals) {
      const leaf = node(literalNodeId(f.subject_id, f.object_value), true, f.object_value)
      edges.push({ id: `e:${f.fact_id}`, factId: f.fact_id, from: f.subject_id, to: leaf.id, predicate: f.predicate, grade: f.trust_grade, superseded: f.superseded_at !== null, literal: true, runtime: f.source === 'runtime' })
      leaf.degree++
    }
  }
  for (const n of nodes.values()) n.attrs.sort((a, b) => cmp(a.predicate, b.predicate) || cmp(a.value, b.value))
  edges.sort((a, b) => cmp(a.id, b.id))
  const list = [...nodes.values()].sort((a, b) => Number(a.literal) - Number(b.literal) || b.degree - a.degree || cmp(a.id, b.id))
  const g: KnowledgeGraph = {
    nodes: list, edges, clusters: [], facts: facts.length, relationFacts: relations.length, attributeFacts: attributes.length,
    totalEntities: degree.size, cut: degree.size - kept.size,
  }
  seedConstellation(g)
  return g
}

// --- the constellation layout -----------------------------------------------------------------------------------------

const GOLDEN = Math.PI * (3 - Math.sqrt(5))
export const nodeRadius = (degree: number) => Math.min(22, 5 + 2.4 * Math.sqrt(degree))

/** One cluster a kind. The kind most named as an object (the hub, e.g. areas) sits in the middle; the others sit round
 *  it on a ring, each laid out as a sunflower with its busiest members at its heart. Literal leaves sit by their owner. */
export function seedConstellation(g: KnowledgeGraph): void {
  const ents = g.nodes.filter((n) => !n.literal)
  const byKind = new Map<KgKind, KgNode[]>()
  for (const n of ents) byKind.set(n.kind, [...(byKind.get(n.kind) ?? []), n])
  const incoming = new Map<KgKind, number>()
  const at = new Map(g.nodes.map((n) => [n.id, n]))
  for (const e of g.edges) if (!e.literal) { const k = at.get(e.to)!.kind; incoming.set(k, (incoming.get(k) ?? 0) + 1) }
  const order = KG_KINDS.map((k) => k.id).filter((k) => byKind.has(k))
  const hub = [...order].sort((a, b) => (incoming.get(b) ?? 0) - (incoming.get(a) ?? 0) || order.indexOf(a) - order.indexOf(b))[0]
  const SPACING = 26
  const radius = (n: number) => SPACING * Math.sqrt(n) + 34
  const ring = order.filter((k) => k !== hub || order.length === 1 ? k !== hub : false)
  const hubR = hub && order.length > 1 ? radius(byKind.get(hub)!.length) : 0
  const ringSum = ring.reduce((s, k) => s + 2 * radius(byKind.get(k)!.length) + 40, 0)
  const R = Math.max(ringSum / (2 * Math.PI), hubR + Math.max(0, ...ring.map((k) => radius(byKind.get(k)!.length))) + 90)
  g.clusters = []
  const place = (k: KgKind, cx: number, cy: number) => {
    const members = byKind.get(k)!
    const ci = g.clusters.length
    g.clusters.push({ kind: k, label: kindInfo(k).label, count: members.length, x: cx, y: cy, r: radius(members.length) })
    members.sort((a, b) => b.degree - a.degree || cmp(a.id, b.id)).forEach((n, i) => {
      const a = i * GOLDEN, d = SPACING * Math.sqrt(i + 0.35)
      n.cluster = ci; n.r = nodeRadius(n.degree)
      n.x = cx + Math.cos(a) * d; n.y = cy + Math.sin(a) * d
    })
  }
  if (order.length === 1) place(order[0], 0, 0)
  else {
    if (hub) place(hub, 0, 0)
    let acc = 0
    for (const k of ring) {
      const span = (2 * radius(byKind.get(k)!.length) + 40) / Math.max(ringSum, 1) * Math.PI * 2
      const a = -Math.PI / 2 + acc + span / 2
      acc += span
      place(k, Math.cos(a) * R, Math.sin(a) * R)
    }
  }
  const leafCount = new Map<string, number>()
  for (const e of g.edges) {
    if (!e.literal) continue
    const owner = at.get(e.from)!, leaf = at.get(e.to)!
    const k = leafCount.get(owner.id) ?? 0
    leafCount.set(owner.id, k + 1)
    const a = Math.atan2(owner.y - g.clusters[owner.cluster].y, owner.x - g.clusters[owner.cluster].x) + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.5
    leaf.cluster = owner.cluster; leaf.r = 4
    leaf.x = owner.x + Math.cos(a) * 46; leaf.y = owner.y + Math.sin(a) * 46
  }
}

/** One step at temperature alpha: nodes of one cluster repel each other and anything they overlap, edges pull a little
 *  (so a node leans toward what it links to), and each node is held near its cluster's centre. Returns the movement. */
export function stepConstellation(g: Pick<KnowledgeGraph, 'nodes' | 'edges' | 'clusters'>, alpha: number): number {
  const n = g.nodes, N = n.length
  const fx = new Float64Array(N), fy = new Float64Array(N)
  const index = new Map(n.map((x, i) => [x.id, i]))
  for (let i = 0; i < N; i++) {
    for (let j = i + 1; j < N; j++) {
      let dx = n[i].x - n[j].x, dy = n[i].y - n[j].y
      if (dx === 0 && dy === 0) { dx = (j - i) * 0.29; dy = (i - j) * 0.13 }
      const d2 = Math.max(dx * dx + dy * dy, 4), d = Math.sqrt(d2)
      const same = n[i].cluster === n[j].cluster
      if (!same && d > 160) continue
      const minD = n[i].r + n[j].r + (n[i].literal || n[j].literal ? 4 : 9)
      const f = (same ? 900 : 300) / d2 + (d < minD ? (minD - d) * 0.6 : 0)
      fx[i] += (dx / d) * f; fy[i] += (dy / d) * f; fx[j] -= (dx / d) * f; fy[j] -= (dy / d) * f
    }
  }
  for (const e of g.edges) {
    const a = index.get(e.from), b = index.get(e.to)
    if (a === undefined || b === undefined) continue
    const dx = n[b].x - n[a].x, dy = n[b].y - n[a].y, d = Math.max(Math.hypot(dx, dy), 1)
    const f = e.literal ? (d - 46) * 0.2 : d * 0.0016
    if (e.literal) { fx[b] -= (dx / d) * f; fy[b] -= (dy / d) * f; continue }
    fx[a] += (dx / d) * f; fy[a] += (dy / d) * f; fx[b] -= (dx / d) * f; fy[b] -= (dy / d) * f
  }
  let moved = 0
  for (let i = 0; i < N; i++) {
    const p = n[i]
    if (p.pinned) { p.vx = 0; p.vy = 0; continue }
    const c = g.clusters[p.cluster]
    if (c && !p.literal) {
      const dx = c.x - p.x, dy = c.y - p.y, d = Math.hypot(dx, dy)
      const k = d > c.r ? 0.06 : 0.012
      fx[i] += dx * k; fy[i] += dy * k
    }
    p.vx = (p.vx + fx[i] * alpha) * 0.78; p.vy = (p.vy + fy[i] * alpha) * 0.78
    const sp = Math.hypot(p.vx, p.vy)
    if (sp > 18) { p.vx *= 18 / sp; p.vy *= 18 / sp }
    p.x += p.vx; p.y += p.vy
    moved += Math.abs(p.vx) + Math.abs(p.vy)
  }
  return moved
}

export function settleConstellation(g: Pick<KnowledgeGraph, 'nodes' | 'edges' | 'clusters'>, steps = 140): void {
  for (let s = 0; s < steps; s++) stepConstellation(g, 1 - s / steps)
}

/** An edge's bend: between two clusters it passes the midpoint of their centres, drawn a little toward the middle, so
 *  edges between the same two clusters bundle; inside one cluster it bows to one side. */
export function edgeControl(g: Pick<KnowledgeGraph, 'clusters'>, a: Pick<KgNode, 'x' | 'y' | 'cluster'>, b: Pick<KgNode, 'x' | 'y' | 'cluster'>): { x: number; y: number } {
  if (a.cluster !== b.cluster) {
    const ca = g.clusters[a.cluster], cb = g.clusters[b.cluster]
    if (ca && cb) {
      const mx = (ca.x + cb.x) / 2, my = (ca.y + cb.y) / 2
      return { x: mx * 0.7 + (a.x + b.x) / 2 * 0.3, y: my * 0.7 + (a.y + b.y) / 2 * 0.3 }
    }
  }
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, dx = b.x - a.x, dy = b.y - a.y
  return { x: mx - dy * 0.18, y: my + dx * 0.18 }
}

/** A point on the quadratic curve from a through c to b at t. */
export function curvePoint(a: { x: number; y: number }, c: { x: number; y: number }, b: { x: number; y: number }, t: number) {
  const u = 1 - t
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y }
}

// --- labels, spotlight and search ---------------------------------------------------------------------------------------

export interface LabelBox { id: string; x: number; y: number; w: number; h: number; priority: number }
/** The labels to draw: highest priority first, each kept only when its box overlaps none already kept, so labels never
 *  pile up in the middle. Zooming in spreads the boxes apart, so more of them fit. */
export function declutterLabels(boxes: readonly LabelBox[], max = 160): Set<string> {
  const kept: LabelBox[] = []
  for (const b of [...boxes].sort((p, q) => q.priority - p.priority || cmp(p.id, q.id))) {
    if (kept.length >= max) break
    if (kept.some((k) => Math.abs(k.x - b.x) * 2 < k.w + b.w && Math.abs(k.y - b.y) * 2 < k.h + b.h)) continue
    kept.push(b)
  }
  return new Set(kept.map((k) => k.id))
}

/** Neighbour Spotlight (1437): the picked node, every node one edge away and those edges; the rest are dimmed. */
export function spotlight(g: Pick<KnowledgeGraph, 'edges'>, id: string): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set([id]), edges = new Set<string>()
  for (const e of g.edges) if (e.from === id || e.to === id) { edges.add(e.id); nodes.add(e.from); nodes.add(e.to) }
  return { nodes, edges }
}

/** Nodes whose label or id holds the query (case-folded), an exact label or id first, at most `limit`. */
export function searchKg(nodes: readonly Pick<KgNode, 'id' | 'label' | 'literal'>[], q: string, limit = 8): string[] {
  const s = q.trim().toLowerCase()
  if (!s) return []
  return nodes.filter((n) => !n.literal && `${n.id} ${n.label}`.toLowerCase().includes(s))
    .sort((a, b) => Number(b.label.toLowerCase() === s || b.id.toLowerCase() === s) - Number(a.label.toLowerCase() === s || a.id.toLowerCase() === s) || a.label.length - b.label.length || cmp(a.id, b.id))
    .slice(0, limit).map((n) => n.id)
}

/** How many entities of each kind the graph draws, in legend order. */
export function kindCounts(g: Pick<KnowledgeGraph, 'nodes'>): { kind: KgKind; label: string; glyph: string; n: number }[] {
  return KG_KINDS.map((k) => ({ kind: k.id, label: k.label, glyph: k.glyph, n: g.nodes.filter((x) => !x.literal && x.kind === k.id).length })).filter((k) => k.n > 0)
}

// --- activity: verb tags, agent orbs and the replay ----------------------------------------------------------------------

export const VERBS = ['LOADED', 'READ', 'ASSERTED', 'VERIFIED', 'CONFLICT'] as const
export type Verb = (typeof VERBS)[number]
export interface KgEvent { id: string; at: string; agent: string; verb: Verb; node: string; target: string | null; via: string; live: boolean }

/** What happened to the graph, newest first, from real rows only:
 *  - READ / ASSERTED / VERIFIED: living-graph.ts' agent touches (runtime facts, live runs, claimed /work tasks), live;
 *  - CONFLICT: a single-valued predicate holding two values at once (kg.ts' contradictions), live;
 *  - LOADED: the newest facts the facts-db loader recorded, a replay of the last refresh, not a live event. */
export function activityFeed(facts: readonly Fact[], touches: ReadonlyMap<string, readonly Touch[]>, contra: readonly Contradiction[], drawn: ReadonlySet<string>, limit = 24): KgEvent[] {
  const out: KgEvent[] = []
  const verb = { read: 'READ', asserted: 'ASSERTED', verified: 'VERIFIED' } as const
  for (const [node, list] of touches) if (drawn.has(node)) for (const t of list) out.push({ id: `t:${node}:${t.agent}:${t.kind}:${t.via}`, at: t.at, agent: t.agent, verb: verb[t.kind], node, target: null, via: t.via, live: true })
  for (const c of contra) if (drawn.has(c.subject)) {
    const newest = c.facts.reduce((m, f) => (f.recorded_at > m ? f.recorded_at : m), '')
    const other = c.objects.find((o) => drawn.has(o)) ?? null
    out.push({ id: `c:${c.subject}:${c.predicate}`, at: newest, agent: 'ontology check', verb: 'CONFLICT', node: c.subject, target: other, via: `${c.predicate}: ${c.objects.join(' ≠ ')}`, live: true })
  }
  const loaded = facts.filter((f) => f.source !== 'runtime' && drawn.has(f.subject_id)).sort((a, b) => cmp(b.recorded_at, a.recorded_at) || cmp(a.fact_id, b.fact_id)).slice(0, limit)
  for (const f of loaded) out.push({ id: `l:${f.fact_id}`, at: f.recorded_at, agent: 'facts-db loader', verb: 'LOADED', node: f.subject_id, target: drawn.has(f.object_value) ? f.object_value : null, via: `${f.predicate} → ${clip(f.object_value, 40)}`, live: false })
  return out.sort((a, b) => Number(b.live) - Number(a.live) || cmp(b.at, a.at) || cmp(a.id, b.id)).slice(0, limit)
}

/** The edges a contradiction runs along: a subject holding two entity objects for one single-valued predicate. */
export function conflictEdges(g: Pick<KnowledgeGraph, 'edges'>, contra: readonly Contradiction[]): Set<string> {
  const bad = new Set(contra.flatMap((c) => c.objects.map((o) => `${c.subject}\u0000${c.predicate}\u0000${o}`)))
  return new Set(g.edges.filter((e) => bad.has(`${e.from}\u0000${e.predicate}\u0000${e.to}`)).map((e) => e.id))
}

// --- the 3D hologram pedestal -----------------------------------------------------------------------------------------

export interface SpherePoint { id: string; x: number; y: number; z: number }
/** Each entity a point on the unit sphere: one patch a kind (a Fibonacci sphere walked in kind order, busiest first), so
 *  clusters read as bands of colour as it turns. */
export function spherePoints(nodes: readonly Pick<KgNode, 'id' | 'kind' | 'degree' | 'literal'>[]): SpherePoint[] {
  const order = KG_KINDS.map((k) => k.id)
  const list = nodes.filter((n) => !n.literal).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.degree - a.degree || cmp(a.id, b.id))
  const N = Math.max(list.length, 1)
  return list.map((n, i) => {
    const y = 1 - (2 * (i + 0.5)) / N, r = Math.sqrt(Math.max(0, 1 - y * y)), a = i * GOLDEN
    return { id: n.id, x: Math.cos(a) * r, y, z: Math.sin(a) * r }
  })
}

/** A point turned by yaw (about the vertical axis) then pitch, and its perspective projection: f shrinks with depth. */
export function project(p: { x: number; y: number; z: number }, yaw: number, pitch: number, distance = 2.8): { x: number; y: number; z: number; f: number } {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch)
  const x1 = p.x * cy + p.z * sy, z1 = -p.x * sy + p.z * cy
  const y2 = p.y * cp - z1 * sp, z2 = p.y * sp + z1 * cp
  const f = distance / (distance + z2)
  return { x: x1 * f, y: y2 * f, z: z2, f }
}

/** A count-up from 0 to `to` over `ms`, eased; the whole number at once when motion is reduced. */
export function countUp(to: number, elapsed: number, ms = 1200, reduced = false): number {
  if (reduced || elapsed >= ms) return to
  const t = Math.max(0, elapsed) / ms
  return Math.round(to * (1 - Math.pow(1 - t, 3)))
}

// --- evidence cells and the proof trail ---------------------------------------------------------------------------------

/** Evidence-Grade Cells (1440): solid for measured live, half for sourced, dashed for inferred, hollow for not tested. */
export const CELL_FILL: Record<TrustGrade, 'solid' | 'half' | 'dashed' | 'hollow'> = { measured_live: 'solid', sourced: 'half', inferred: 'dashed', not_tested: 'hollow' }

export type ProofVerdict = 'certified' | 'unverified' | 'superseded' | 'conflict'
export interface ProofLink { key: 'evidence' | 'fact' | 'conclusion'; title: string; value: string; detail: string }
export interface ProofChain { steps: ProofLink[]; verdict: ProofVerdict; why: string; corroboration: number }

/** Proof Trail (1439): the evidence row, the fact it backs, and what may be concluded from it, with a verdict:
 *  conflict when the subject holds a contradiction on that predicate; superseded when a newer fact replaced it;
 *  certified when it is measured live, or sourced with a content hash; unverified otherwise. */
export function proofChain(f: Fact, all: readonly Fact[], contra: readonly Contradiction[], labels: ReadonlyMap<string, string> = new Map()): ProofChain {
  const e = f.evidence
  const name = (id: string) => labels.get(id) ?? id
  const same = all.filter((x) => x.subject_id === f.subject_id && x.predicate === f.predicate && x.object_value === f.object_value && x.fact_id !== f.fact_id && x.superseded_at === null)
  const clash = contra.find((c) => c.subject === f.subject_id && c.predicate === f.predicate)
  const verdict: ProofVerdict = clash ? 'conflict' : f.superseded_at ? 'superseded' : f.trust_grade === 'measured_live' || (f.trust_grade === 'sourced' && e.content_sha256) ? 'certified' : 'unverified'
  const why = verdict === 'conflict' ? `${f.predicate} holds ${clash!.objects.join(' and ')} at once`
    : verdict === 'superseded' ? `replaced${f.superseded_by ? ` by ${f.superseded_by}` : ''} at ${f.superseded_at}`
    : verdict === 'certified' ? (f.trust_grade === 'measured_live' ? 'measured live' : 'sourced, and the source is pinned by its sha256')
    : `graded ${f.trust_grade}${e.content_sha256 ? '' : ', with no content hash'}`
  return {
    verdict, why, corroboration: same.length,
    steps: [
      { key: 'evidence', title: 'Evidence', value: `${e.source_kind}: ${e.source_ref}`, detail: [e.content_sha256 ? `sha256 ${e.content_sha256.slice(0, 12)}` : 'no sha256', `observed ${e.observed_at}`].join(' · ') },
      { key: 'fact', title: 'Fact', value: `${name(f.subject_id)} · ${f.predicate} · ${name(f.object_value)}`, detail: `${f.trust_grade}${f.source === 'runtime' ? ' · runtime' : ' · notebook'} · valid from ${f.valid_from}` },
      { key: 'conclusion', title: 'Conclusion', value: verdict === 'superseded' ? `${name(f.subject_id)} no longer has ${f.predicate} = ${name(f.object_value)}` : `${name(f.subject_id)} has ${f.predicate} = ${name(f.object_value)}`, detail: same.length ? `${same.length} more current ${same.length === 1 ? 'fact says' : 'facts say'} the same` : 'one fact backs it' },
    ],
  }
}
