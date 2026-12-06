// The Living Knowledge Graph on /facts (spec 0050): the facts the page read, as up to NODE_CAP nodes laid out by a
// force-directed simulation over radial layers (one orbit per entity kind; a value hangs off its own subject as a leaf,
// on a short spring and on no orbit, so two subjects that both say `status = ok` never look linked), with each node's blast
// radius, a bi-temporal filter (valid time and recorded time) and the agents that recently touched each node. Pure: no
// data is read here, nothing is random and no clock is read unless a caller passes one, so the server, the browser and a
// test get the same answer for the same input. LivingKnowledgeGraph.tsx draws it on a canvas and steps the simulation.
//
// What a "touch" is, from real rows only:
// - asserted: a runtime fact (loop.runtime_facts) asserted by an actor, on its subject and its entity object;
// - verified: a current runtime fact whose evidence is a run receipt, a test output or a live probe, by its actor, and
//   a DELIVERED run with a receipt that a node names;
// - read: a loop run (loop.runs) still RUNNING or waiting at an ask that a node names (`loop-run:<id>`, `run:<id>`, or a
//   fact whose evidence names the run), and a /work task's run that an agent holds (loop.work_tasks, its claim).
import type { Fact, RunSummary, TrustGrade } from './hub'
import type { WorkEvent, WorkTask } from './work-board-catalog'
import { ENTITY_KINDS, GRADES, entityKind, isEntity, literalId, type EntityKind } from './facts-graph-layout'

export const NODE_CAP = 250
export const LAYER_ORDER = ['agent', 'system', 'host', 'db', 'run', 'other', 'literal'] as const
export type Layer = (typeof LAYER_ORDER)[number]
export const RING_BASE = 70
export const RING_STEP = 105

export interface LgNode {
  id: string; kind: 'entity' | 'literal'; ek: EntityKind | null; label: string; layer: number; degree: number
  /** Position and velocity; the simulation changes them. */
  x: number; y: number; vx: number; vy: number; r: number
  /** Held where a person dragged it. */
  pinned: boolean
}
export interface LgEdge { id: string; factId: string; from: string; to: string; predicate: string; grade: TrustGrade; superseded: boolean }
export interface LivingGraph {
  nodes: LgNode[]; edges: LgEdge[]
  /** How many facts the input had and how many are drawn; how many distinct nodes the input names. */
  facts: number; drawnFacts: number; totalNodes: number
  /** Each layer's orbit radius, for the lattice. */
  rings: number[]
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** A number from a string, for spreading nodes on their orbit the same way every time. */
export function hash01(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return ((h >>> 0) % 100000) / 100000
}

/** The facts as nodes and edges, every node placed on its kind's orbit. Facts that would take the nodes past `max` are
 *  left out (and counted), the most connected subjects first, so the cut keeps the busiest part of the graph. */
export function buildLivingGraph(facts: readonly Fact[], max = NODE_CAP): LivingGraph {
  const subjects = new Set(facts.map((f) => f.subject_id))
  const weight = new Map<string, number>()
  for (const f of facts) weight.set(f.subject_id, (weight.get(f.subject_id) ?? 0) + 1)
  const ordered = [...facts].sort((a, b) => (weight.get(b.subject_id)! - weight.get(a.subject_id)!) || cmp(a.subject_id, b.subject_id) || cmp(a.fact_id, b.fact_id))
  const nodes = new Map<string, LgNode>()
  const drawn: LgEdge[] = []
  const all = new Set<string>()
  const add = (id: string, literal: boolean, label: string) => {
    if (nodes.has(id)) return
    const ek = literal ? null : entityKind(id)
    const layer = literal ? LAYER_ORDER.length - 1 : LAYER_ORDER.indexOf(ek as Layer)
    nodes.set(id, { id, kind: literal ? 'literal' : 'entity', ek, label: clip(label, literal ? 22 : 28), layer, degree: 0, x: 0, y: 0, vx: 0, vy: 0, r: literal ? 7 : 14, pinned: false })
  }
  for (const f of ordered) {
    const toEntity = isEntity(f.object_value, subjects)
    const to = toEntity ? f.object_value : literalId(f.subject_id, f.object_value)
    all.add(f.subject_id); all.add(to)
    const need = [f.subject_id, to].filter((id) => !nodes.has(id)).length
    if (nodes.size + need > max) continue
    add(f.subject_id, false, f.subject_id)
    add(to, !toEntity, toEntity ? to : f.object_value)
    drawn.push({ id: `e:${f.fact_id}`, factId: f.fact_id, from: f.subject_id, to, predicate: f.predicate, grade: f.trust_grade, superseded: f.superseded_at !== null })
  }
  for (const e of drawn) { nodes.get(e.from)!.degree++; nodes.get(e.to)!.degree++ }
  const list = [...nodes.values()].sort((a, b) => a.layer - b.layer || b.degree - a.degree || cmp(a.id, b.id))
  const rings = seedRadial(list, drawn)
  drawn.sort((a, b) => cmp(a.id, b.id))
  return { nodes: list, edges: drawn, facts: facts.length, drawnFacts: drawn.length, totalNodes: all.size, rings }
}

/** Place each entity on its layer's orbit: the orbit grows with how many nodes share it, angles spread evenly with a
 *  fixed per-node offset; each value just outside its subject. Returns each entity layer's radius (0 for an empty layer,
 *  and for the values, which have no orbit). */
export function seedRadial(list: LgNode[], edges: readonly Pick<LgEdge, 'from' | 'to'>[] = []): number[] {
  const LIT = LAYER_ORDER.length - 1
  const byLayer = LAYER_ORDER.map((_, i) => (i === LIT ? [] : list.filter((n) => n.layer === i)))
  let radius = 0
  const rings: number[] = []
  byLayer.forEach((members, i) => {
    if (!members.length) { rings.push(0); return }
    const need = members.reduce((s, n) => s + n.r * 2 + (n.kind === 'entity' ? 70 : 40), 0) / (2 * Math.PI)
    radius = Math.max(RING_BASE, radius + RING_STEP, need)
    rings.push(radius)
    members.forEach((n, k) => {
      n.r = n.kind === 'entity' ? Math.min(26, 12 + 2 * n.degree) : 7
      const a = (2 * Math.PI * k) / members.length + i * 0.61 + (hash01(n.id) - 0.5) * (0.5 / Math.max(members.length, 1))
      n.x = Math.cos(a) * radius; n.y = Math.sin(a) * radius
    })
  })
  rings.push(0)
  const at = new Map(list.map((n) => [n.id, n]))
  const leaves = new Map<string, number>()
  for (const e of edges) {
    const leaf = at.get(e.to), owner = at.get(e.from)
    if (!leaf || !owner || leaf.kind !== 'literal') continue
    const k = leaves.get(owner.id) ?? 0
    leaves.set(owner.id, k + 1)
    const base = Math.atan2(owner.y, owner.x) || hash01(owner.id) * 2 * Math.PI
    const a = base + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.55
    leaf.r = 7; leaf.x = owner.x + Math.cos(a) * LEAF_LENGTH; leaf.y = owner.y + Math.sin(a) * LEAF_LENGTH
  }
  return rings
}
export const LEAF_LENGTH = 58

export interface SimOptions { repulsion?: number; spring?: number; springLength?: number; radial?: number; damping?: number }

/** One step of the simulation at temperature `alpha` (1 hot, 0 still): every pair repels, each edge is a spring, each
 *  node is pulled toward its layer's orbit, and a pinned node does not move. Returns the total movement, so a caller can
 *  stop stepping when the graph has settled. */
export function stepLayout(g: Pick<LivingGraph, 'nodes' | 'edges' | 'rings'>, alpha: number, o: SimOptions = {}): number {
  const { repulsion = 5200, spring = 0.004, springLength = 120, radial = 0.22, damping = 0.8 } = o
  const n = g.nodes, N = n.length
  const index = new Map(n.map((x, i) => [x.id, i]))
  const fx = new Float64Array(N), fy = new Float64Array(N)
  for (let i = 0; i < N; i++) {
    for (let j = i + 1; j < N; j++) {
      let dx = n[i].x - n[j].x, dy = n[i].y - n[j].y
      if (dx === 0 && dy === 0) { dx = (j - i) * 0.31; dy = (i - j) * 0.17 }
      const d2 = Math.max(dx * dx + dy * dy, 25), d = Math.sqrt(d2)
      const leaves = (n[i].kind === 'literal' ? 1 : 0) + (n[j].kind === 'literal' ? 1 : 0)
      const minD = n[i].r + n[j].r + (leaves ? 18 : 34)
      // Nodes on one orbit push each other harder, so a kind spreads round its ring instead of bunching on one side.
      const sameRing = !leaves && n[i].layer === n[j].layer ? 4 : 1
      const f = (repulsion * sameRing) / (leaves ? 6 : 1) / d2 + (d < minD ? (minD - d) * 0.5 : 0)
      fx[i] += (dx / d) * f; fy[i] += (dy / d) * f
      fx[j] -= (dx / d) * f; fy[j] -= (dy / d) * f
    }
  }
  for (const e of g.edges) {
    const a = index.get(e.from), b = index.get(e.to)
    if (a === undefined || b === undefined || a === b) continue
    const dx = n[b].x - n[a].x, dy = n[b].y - n[a].y
    const d = Math.max(Math.hypot(dx, dy), 1)
    // A value is a leaf: a short, stiff spring to its subject, and it pulls its subject only a little.
    const leaf = n[b].kind === 'literal'
    const f = leaf ? (d - LEAF_LENGTH) * 0.12 : (d - springLength) * spring
    if (leaf) { fx[b] -= (dx / d) * f; fy[b] -= (dy / d) * f; fx[a] += (dx / d) * f * 0.1; fy[a] += (dy / d) * f * 0.1; continue }
    fx[a] += (dx / d) * f; fy[a] += (dy / d) * f
    fx[b] -= (dx / d) * f; fy[b] -= (dy / d) * f
  }
  let moved = 0
  for (let i = 0; i < N; i++) {
    const p = n[i]
    if (p.pinned) { p.vx = 0; p.vy = 0; continue }
    if (p.kind === 'entity') {
      const ring = g.rings[p.layer] ?? 0
      const d = Math.hypot(p.x, p.y) || 1
      const pull = (ring - d) * radial
      fx[i] += (p.x / d) * pull; fy[i] += (p.y / d) * pull
    }
    p.vx = (p.vx + fx[i] * alpha) * damping
    p.vy = (p.vy + fy[i] * alpha) * damping
    const sp = Math.hypot(p.vx, p.vy), cap = 30
    if (sp > cap) { p.vx *= cap / sp; p.vy *= cap / sp }
    p.x += p.vx; p.y += p.vy
    moved += Math.abs(p.vx) + Math.abs(p.vy)
  }
  return moved
}

/** Settle a graph with a fixed number of steps (the server's and a test's picture; the browser animates instead). */
export function settle(g: Pick<LivingGraph, 'nodes' | 'edges' | 'rings'>, steps = 160): void {
  for (let s = 0; s < steps; s++) stepLayout(g, 1 - s / steps)
}

/** The bounding box of the nodes, padded, for fitting the view. */
export function bounds(nodes: readonly Pick<LgNode, 'x' | 'y' | 'r'>[], pad = 40): { minX: number; minY: number; maxX: number; maxY: number } {
  if (!nodes.length) return { minX: -pad, minY: -pad, maxX: pad, maxY: pad }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const p of nodes) { minX = Math.min(minX, p.x - p.r); minY = Math.min(minY, p.y - p.r); maxX = Math.max(maxX, p.x + p.r); maxY = Math.max(maxY, p.y + p.r) }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad }
}

/** The pan and zoom that fit `b` into a `w` by `h` stage, the zoom kept within [min, max]. */
export function fitView(b: ReturnType<typeof bounds>, w: number, h: number, min = 0.2, max = 2.5): { x: number; y: number; k: number } {
  const k = Math.max(min, Math.min(max, Math.min(w / Math.max(b.maxX - b.minX, 1), h / Math.max(b.maxY - b.minY, 1))))
  return { k, x: w / 2 - ((b.minX + b.maxX) / 2) * k, y: h / 2 - ((b.minY + b.maxY) / 2) * k }
}

/** Zoom by `factor` about the stage point (sx, sy), so the point under the cursor stays put. */
export function zoomAt(v: { x: number; y: number; k: number }, factor: number, sx: number, sy: number, min = 0.15, max = 4): { x: number; y: number; k: number } {
  const k = Math.max(min, Math.min(max, v.k * factor))
  const f = k / v.k
  return { k, x: sx - (sx - v.x) * f, y: sy - (sy - v.y) * f }
}

// --- the drawn frame's numbers (spec 0051) ------------------------------------------------------------------------------

/** A label as drawn, in stage pixels. */
export interface LabelBox { x: number; y: number; w: number; h: number }
/** What one frame drew, as the real-data harness reads it (window.__HUB_GRAPH_METRICS__). */
export interface GraphMetrics {
  facts_loaded: number; drawn_facts: number; rendered_entity_nodes: number; literal_leaf_nodes: number; entity_edges: number
  entity_kinds: Record<string, number>; share_kind_other: number; visible_labels: number; label_overlap_ratio: number
  zoom: number; stage_width: number; stage_height: number; settled: boolean
}
const overlaps = (a: LabelBox, b: LabelBox) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** The frame's numbers: entity and value nodes, the edges between two entities, the share of entities of kind `other`,
 *  the labels whose centre is on the stage and the share of those that overlap another. Reads; changes nothing. */
export function graphMetrics(g: Pick<LivingGraph, 'nodes' | 'edges' | 'facts' | 'drawnFacts'>, k: number, w: number, h: number, labels: readonly LabelBox[], simAlpha: number): GraphMetrics {
  const entities = g.nodes.filter((n) => n.kind === 'entity')
  const ids = new Set(entities.map((n) => n.id))
  const kinds: Record<string, number> = {}
  for (const n of entities) kinds[n.ek ?? 'other'] = (kinds[n.ek ?? 'other'] ?? 0) + 1
  // A label counts as visible only when its centre is on the stage: one cut off at an edge cannot be read.
  const shown = labels.filter((b) => { const cx = b.x + b.w / 2, cy = b.y + b.h / 2; return cx >= 0 && cx <= w && cy >= 0 && cy <= h })
  const hit = shown.filter((a, i) => shown.some((b, j) => i !== j && overlaps(a, b))).length
  const round = (x: number) => Math.round(x * 10000) / 10000
  return {
    facts_loaded: g.facts, drawn_facts: g.drawnFacts, rendered_entity_nodes: entities.length, literal_leaf_nodes: g.nodes.length - entities.length,
    entity_edges: g.edges.filter((e) => ids.has(e.from) && ids.has(e.to)).length, entity_kinds: kinds,
    share_kind_other: entities.length ? round((kinds.other ?? 0) / entities.length) : 0,
    visible_labels: shown.length, label_overlap_ratio: shown.length ? round(hit / shown.length) : 0,
    zoom: round(k), stage_width: w, stage_height: h, settled: simAlpha <= 0.004,
  }
}

// --- the blast radius ---------------------------------------------------------------------------------------------------

export interface BlastRadius {
  /** Each node reached and its hop count (the picked node is 0). */
  hops: Map<string, number>
  /** Nodes reached by following facts backward (what points at it: what it depends on being true) and forward. */
  upstream: Set<string>; downstream: Set<string>
  /** Edges on the way, and which way they were walked. */
  edges: Map<string, 'in' | 'out'>
}

/** The impact neighbourhood of `id` within `depth` hops: forward along facts it is the subject of (downstream) and
 *  backward along facts naming it as their object (upstream). */
export function blastRadius(g: Pick<LivingGraph, 'edges'>, id: string, depth = 2): BlastRadius {
  const out = new Map<string, LgEdge[]>(), inc = new Map<string, LgEdge[]>()
  for (const e of g.edges) {
    if (!out.has(e.from)) out.set(e.from, [])
    if (!inc.has(e.to)) inc.set(e.to, [])
    out.get(e.from)!.push(e); inc.get(e.to)!.push(e)
  }
  const hops = new Map<string, number>([[id, 0]])
  const edges = new Map<string, 'in' | 'out'>()
  const walk = (dir: 'in' | 'out', into: Set<string>) => {
    let frontier = [id]
    for (let h = 1; h <= depth && frontier.length; h++) {
      const next: string[] = []
      for (const at of frontier) {
        for (const e of (dir === 'out' ? out.get(at) : inc.get(at)) ?? []) {
          const other = dir === 'out' ? e.to : e.from
          if (!edges.has(e.id)) edges.set(e.id, dir)
          if (other === id || into.has(other)) continue
          into.add(other); next.push(other)
          if (!hops.has(other) || hops.get(other)! > h) hops.set(other, h)
        }
      }
      frontier = next
    }
  }
  const upstream = new Set<string>(), downstream = new Set<string>()
  walk('out', downstream); walk('in', upstream)
  return { hops, upstream, downstream, edges }
}

// --- the bi-temporal filter -------------------------------------------------------------------------------------------

const ms = (t: string | null) => (t ? Date.parse(t) : NaN)

/** Every distinct valid-time instant (valid_from and valid_to) of the facts, oldest first. */
export function validTicks(facts: readonly Pick<Fact, 'valid_from' | 'valid_to'>[]): string[] {
  const seen = new Map<number, string>()
  for (const f of facts) for (const t of [f.valid_from, f.valid_to]) if (t && !Number.isNaN(ms(t)) && !seen.has(ms(t))) seen.set(ms(t), t)
  return [...seen.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t)
}

/** The facts that held in the world at `at` (valid_from <= at < valid_to); null is every fact. */
export function factsValidAt<T extends Pick<Fact, 'valid_from' | 'valid_to'>>(facts: readonly T[], at: string | null): T[] {
  if (at === null) return [...facts]
  const t = ms(at)
  return facts.filter((f) => ms(f.valid_from) <= t && (f.valid_to === null || ms(f.valid_to) > t))
}

// --- live agent touches ---------------------------------------------------------------------------------------------

export type TouchKind = 'read' | 'asserted' | 'verified'
export const TOUCH_KINDS: readonly TouchKind[] = ['read', 'asserted', 'verified']
export interface Touch { agent: string; kind: TouchKind; at: string; via: string }
export interface TouchInput {
  facts: readonly Fact[]
  runs?: readonly RunSummary[] | null
  tasks?: readonly WorkTask[] | null
  events?: readonly WorkEvent[] | null
  /** Touches older than this many hours before `now` are dropped; `now` null keeps every touch. */
  windowHours?: number; now?: number | null
}

const ASSERTED_BY = /asserted by (\S{1,128})$/
const VERIFYING = new Set(['run_receipt', 'test_output', 'probe', 'receipt'])
const ACTIVE_RUN = new Set(['RUNNING', 'PAUSED_ASK'])

/** The run id a node names, or null: `loop-run:<id>` and `run:<id>`. */
export function runOf(nodeId: string): string | null {
  const m = /^(?:loop-run|run):(.+)$/.exec(nodeId)
  return m ? m[1] : null
}

/** Which agents touched which nodes, newest first per node, at most 6 a node. */
export function agentTouches(input: TouchInput): Map<string, Touch[]> {
  const { facts, runs = [], tasks = [], events = [], windowHours = 72, now = null } = input
  const touches = new Map<string, Touch[]>()
  const put = (node: string, t: Touch) => {
    if (now !== null && !Number.isNaN(ms(t.at)) && now - ms(t.at) > windowHours * 3_600_000) return
    const list = touches.get(node) ?? []
    if (!list.some((x) => x.agent === t.agent && x.kind === t.kind && x.via === t.via)) list.push(t)
    touches.set(node, list)
  }
  const subjects = new Set(facts.map((f) => f.subject_id))
  const ends = (f: Fact) => [f.subject_id, ...(isEntity(f.object_value, subjects) ? [f.object_value] : [])]
  for (const f of facts) {
    const actor = f.source === 'runtime' ? ASSERTED_BY.exec(f.evidence.notes ?? '')?.[1] ?? null : null
    if (actor) for (const id of ends(f)) put(id, { agent: actor, kind: 'asserted', at: f.recorded_at, via: f.fact_id })
    if (actor && VERIFYING.has(f.evidence.source_kind) && f.superseded_at === null) put(f.subject_id, { agent: actor, kind: 'verified', at: f.evidence.observed_at, via: f.fact_id })
  }
  const nodeIds = new Set(facts.flatMap(ends))
  const runNodes = new Map<string, string[]>()
  for (const id of nodeIds) { const r = runOf(id); if (r) runNodes.set(r, [...(runNodes.get(r) ?? []), id]) }
  for (const f of facts) for (const r of (runs ?? [])) if (f.evidence.source_ref.includes(r.run_id)) runNodes.set(r.run_id, [...new Set([...(runNodes.get(r.run_id) ?? []), f.subject_id])])
  for (const r of runs ?? []) {
    for (const id of runNodes.get(r.run_id) ?? []) {
      if (ACTIVE_RUN.has(r.status)) put(id, { agent: r.graph_id, kind: 'read', at: r.updated_at, via: r.run_id })
      else if (r.status === 'DELIVERED' && r.receipt_sha256) put(id, { agent: r.graph_id, kind: 'verified', at: r.finished_at ?? r.updated_at, via: r.run_id })
    }
  }
  for (const t of tasks ?? []) {
    const who = t.claimed_by ?? t.assignee_agent_id
    if (!t.run_id || !who || t.status === 'done' || t.status === 'cancelled') continue
    for (const id of runNodes.get(t.run_id) ?? []) put(id, { agent: who, kind: 'read', at: t.claimed_at ?? t.updated_at, via: t.id })
  }
  for (const e of events ?? []) {
    const task = (tasks ?? []).find((t) => t.id === e.task_id)
    const who = e.to_agent ?? e.from_agent ?? e.actor
    if (!task?.run_id || !who) continue
    for (const id of runNodes.get(task.run_id) ?? []) put(id, { agent: who, kind: 'read', at: e.created_at, via: `${e.task_id}#${e.seq}` })
  }
  for (const [k, list] of touches) touches.set(k, list.sort((a, b) => cmp(b.at, a.at) || cmp(a.agent, b.agent)).slice(0, 6))
  return touches
}

// --- search and filters -------------------------------------------------------------------------------------------------

/** The nodes whose id or label holds `q` (case-folded), exact matches first, at most `limit`. */
export function searchNodes(nodes: readonly Pick<LgNode, 'id' | 'label'>[], q: string, limit = 8): string[] {
  const s = q.trim().toLowerCase()
  if (!s) return []
  const hay = (n: Pick<LgNode, 'id' | 'label'>) => (n.id.startsWith('lit:') ? n.label : `${n.id} ${n.label}`).toLowerCase()
  return nodes.filter((n) => hay(n).includes(s))
    .sort((a, b) => Number(b.id.toLowerCase() === s) - Number(a.id.toLowerCase() === s) || a.id.length - b.id.length || cmp(a.id, b.id))
    .slice(0, limit).map((n) => n.id)
}

/** The facts kept by the kind and grade filters: a fact stays when its grade is allowed and its subject's kind is. */
export function filterFacts(facts: readonly Fact[], kinds: ReadonlySet<EntityKind> | null, grades: ReadonlySet<TrustGrade> | null): Fact[] {
  return facts.filter((f) => (!grades || grades.has(f.trust_grade)) && (!kinds || kinds.has(entityKind(f.subject_id))))
}

export const KIND_IDS = ENTITY_KINDS.map((k) => k.id) as EntityKind[]
export { GRADES }
