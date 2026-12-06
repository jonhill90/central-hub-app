// The /facts graph, cells and disclosure strip, worked out from the facts the page read (spec 0030). Pure: no data is
// read here and nothing is random, so the server and the browser draw the same picture for the same facts.
//
// A subject is always an entity. An object is an entity when it is some fact's subject too, or reads as a kind-prefixed
// id (`host:web-1`, `agent:builder`); any other object is a literal value, drawn as a leaf of its own subject, so two
// subjects that both say `status = ok` do not look linked. Positions come from a fixed number of force steps that start
// from a circle in a sorted order.
import type { EntityMeta, Fact, FactStats, TrustGrade } from './hub'

export const GRADES = ['measured_live', 'sourced', 'inferred', 'not_tested'] as const satisfies readonly TrustGrade[]
export const NODE_MAX = 60
const ENTITY_RE = /^[a-z][a-z0-9_-]*:[^\s]+$/

export type NodeKind = 'entity' | 'literal'
export interface GraphNode {
  id: string; kind: NodeKind; label: string; x: number; y: number; r: number; w: number; degree: number
  /** An entity's kind, read from its id's prefix (spec 0037); null for a literal value. */
  ek: EntityKind | null
}

// --- entity kinds (spec 0037, spec 0052) --------------------------------------------------------------------------------

/** The kinds an entity can be, in the legend's order: the runtime's (spec 0037) and the notebook's own (spec 0052, as its
 *  entities table names them). The glyph is drawn inside the node, so the kind is never told by colour alone. */
export const ENTITY_KINDS = [
  { id: 'agent', label: 'agent', glyph: 'A', prefixes: ['agent'] },
  { id: 'system', label: 'system / svc', glyph: 'S', prefixes: ['system', 'svc', 'service'] },
  { id: 'host', label: 'host', glyph: 'H', prefixes: ['host', 'node', 'vm'] },
  { id: 'db', label: 'db', glyph: 'D', prefixes: ['db', 'database'] },
  { id: 'run', label: 'loop-run', glyph: 'R', prefixes: ['loop-run', 'run'] },
  { id: 'project', label: 'project', glyph: 'P', prefixes: ['project'] },
  { id: 'area', label: 'area', glyph: '◎', prefixes: ['area'] },
  { id: 'note', label: 'note', glyph: 'N', prefixes: ['note'] },
  { id: 'research_batch', label: 'research batch', glyph: 'RB', prefixes: ['research_batch', 'research-batch', 'rb'] },
  { id: 'handbook_page', label: 'handbook', glyph: 'HB', prefixes: ['handbook_page', 'handbook-page', 'handbook'] },
  { id: 'repository', label: 'repository', glyph: 'G', prefixes: ['repository', 'repo'] },
  { id: 'decision', label: 'decision', glyph: 'Δ', prefixes: ['decision', 'adr'] },
  { id: 'requirement', label: 'requirement', glyph: '§', prefixes: ['requirement', 'req'] },
  { id: 'other', label: 'other', glyph: '·', prefixes: [] },
] as const
export type EntityKind = (typeof ENTITY_KINDS)[number]['id']

const kindOf = (name: string): EntityKind | null => {
  const s = name.trim().toLowerCase()
  return ENTITY_KINDS.find((k) => k.id === s || (k.prefixes as readonly string[]).includes(s))?.id ?? null
}

/** An entity's kind: the entities table's own `kind` when it names one (spec 0052), else the prefix before its id's first
 *  colon (`host:web-1` is a host); anything else is `other`. */
export function entityKind(id: string, kind?: string | null): EntityKind {
  const own = typeof kind === 'string' && kind ? kindOf(kind) : null
  if (own && own !== 'other') return own
  const i = id.indexOf(':')
  return (i > 0 ? kindOf(id.slice(0, i)) : null) ?? 'other'
}
export interface GraphEdge { id: string; factId: string; from: string; to: string; predicate: string; grade: TrustGrade; superseded: boolean; path: string; lx: number; ly: number }
export interface FactsGraph {
  width: number; height: number; nodes: GraphNode[]; edges: GraphEdge[]
  /** How many facts and nodes the answer had, and how many are drawn. */
  facts: number; drawnFacts: number; totalNodes: number
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
export const literalId = (subject: string, value: string) => `lit:${subject}\u0000${value}`
const textW = (s: string, px = 6.6) => Math.round(s.length * px)

/** Whether an object value names an entity (some fact's subject, a row of the entities table when it was read, or a
 *  kind-prefixed id that is not a URL) rather than a plain value. */
export function isEntity(value: string, subjects: ReadonlySet<string>, known?: ReadonlySet<string> | null): boolean {
  if (subjects.has(value) || known?.has(value)) return true
  return !(known && known.size) && ENTITY_RE.test(value) && !value.includes('://')
}

/** The facts as nodes and edges, with fixed positions. At most NODE_MAX nodes; facts that would add more are left out.
 *  With the entities table's rows (spec 0052) an entity shows its own label and kind. */
export function layoutFactsGraph(facts: Fact[], max = NODE_MAX, meta: Readonly<Record<string, EntityMeta>> = {}): FactsGraph {
  const subjects = new Set(facts.map((f) => f.subject_id))
  const known = new Set(Object.keys(meta))
  const nodes = new Map<string, Omit<GraphNode, 'x' | 'y'>>()
  const drawn: { f: Fact; to: string }[] = []
  const add = (id: string, kind: NodeKind, label: string) => {
    if (nodes.has(id)) return
    const m = kind === 'entity' && Object.hasOwn(meta, id) ? meta[id] : null
    const shown = clip(m?.label || label, kind === 'entity' ? 24 : 20)
    nodes.set(id, { id, kind, label: shown, r: kind === 'entity' ? 16 : 0, w: kind === 'entity' ? 0 : textW(shown) + 16, degree: 0, ek: kind === 'entity' ? entityKind(id, m?.kind) : null })
  }
  for (const f of facts) {
    const to = isEntity(f.object_value, subjects, known) ? f.object_value : literalId(f.subject_id, f.object_value)
    const need = [f.subject_id, to].filter((id) => !nodes.has(id)).length
    if (nodes.size + need > max) continue
    add(f.subject_id, 'entity', f.subject_id)
    add(to, to.startsWith('lit:') ? 'literal' : 'entity', to.startsWith('lit:') ? f.object_value : to)
    drawn.push({ f, to })
  }
  for (const { f, to } of drawn) { nodes.get(f.subject_id)!.degree++; nodes.get(to)!.degree++ }
  for (const n of nodes.values()) if (n.kind === 'entity') n.r = Math.min(28, 14 + 2 * n.degree)

  // Every distinct subject and entity object, so the cap can be told about.
  const all = new Set<string>()
  for (const f of facts) { all.add(f.subject_id); all.add(isEntity(f.object_value, subjects, known) ? f.object_value : literalId(f.subject_id, f.object_value)) }

  const list = [...nodes.values()].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'entity' ? -1 : 1) || b.degree - a.degree || a.id.localeCompare(b.id))
  const idx = new Map(list.map((n, i) => [n.id, i]))
  const links = drawn.map(({ f, to }) => [idx.get(f.subject_id)!, idx.get(to)!] as const)
  const tagW = drawn.map(({ f }) => textW(f.predicate, 6.4) + 14)

  // Each node and each edge's predicate tag is a particle with a box: an entity's circle with its label under it, a
  // value's pill, a tag's pill. Boxes push apart wherever they overlap, every particle repels the others a little, each
  // edge is a spring long enough for its tag, and each tag is pulled to the middle of its edge.
  const N = list.length, M = drawn.length
  const box = [
    ...list.map((n) => (n.kind === 'entity' ? { hx: Math.max(n.r, textW(n.label, 6.6) / 2) + 4, hy: n.r + 10, oy: 9 } : { hx: n.w / 2 + 4, hy: 13, oy: 0 })),
    ...tagW.map((w) => ({ hx: w / 2 + 3, hy: 11, oy: 0 })),
  ]
  const ents = list.filter((n) => n.kind === 'entity').length
  const pos = list.map((n, i) => {
    const ring = n.kind === 'entity' ? 60 + 34 * ents : 160 + 40 * ents
    const k = n.kind === 'entity' ? i : i - ents
    const of = n.kind === 'entity' ? Math.max(ents, 1) : Math.max(N - ents, 1)
    const a = (2 * Math.PI * k) / of + (n.kind === 'entity' ? 0 : 0.3)
    return { x: Math.cos(a) * ring, y: Math.sin(a) * ring * 0.55 }
  })
  const pairCount = new Map<string, number>()
  for (let e = 0; e < M; e++) {
    const [a, b] = links[e], key = a < b ? `${a},${b}` : `${b},${a}`
    const k = pairCount.get(key) ?? 0
    pairCount.set(key, k + 1)
    const off = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 30
    pos.push({ x: (pos[a].x + pos[b].x) / 2 + off, y: (pos[a].y + pos[b].y) / 2 + off })
  }
  const STEPS = 400
  for (let step = 0; step < STEPS; step++) {
    const cool = 1 - step / STEPS
    const d = pos.map(() => ({ x: 0, y: 0 }))
    for (let i = 0; i < N + M; i++) {
      for (let j = i + 1; j < N + M; j++) {
        let dx = pos[i].x - pos[j].x, dy = pos[i].y + box[i].oy - pos[j].y - box[j].oy
        if (dx === 0 && dy === 0) { dx = (j - i) * 0.37; dy = (j - i) * 0.21 }
        const dist2 = Math.max(dx * dx + dy * dy, 1), dist = Math.sqrt(dist2)
        const rep = (i < N && j < N ? 26000 : i < N || j < N ? 6000 : 3000) / dist2
        d[i].x += (dx / dist) * rep; d[i].y += (dy / dist) * rep
        d[j].x -= (dx / dist) * rep; d[j].y -= (dy / dist) * rep
        const ox = box[i].hx + box[j].hx - Math.abs(dx), oy = box[i].hy + box[j].hy - Math.abs(dy)
        if (ox > 0 && oy > 0) {
          const sx = dx >= 0 ? 1 : -1, sy = dy >= 0 ? 1 : -1
          if (ox / box[i].hx < oy / box[i].hy) { d[i].x += sx * ox * 0.5; d[j].x -= sx * ox * 0.5 } else { d[i].y += sy * oy * 0.5; d[j].y -= sy * oy * 0.5 }
        }
      }
    }
    for (let e = 0; e < M; e++) {
      const [a, b] = links[e]
      const dx = pos[b].x - pos[a].x, dy = pos[b].y - pos[a].y
      const dist = Math.max(Math.hypot(dx, dy), 1)
      const want = box[a].hx + box[b].hx + tagW[e] + 36
      const pull = (dist - want) * 0.05
      d[a].x += (dx / dist) * pull; d[a].y += (dy / dist) * pull
      d[b].x -= (dx / dist) * pull; d[b].y -= (dy / dist) * pull
      const t = N + e
      d[t].x += ((pos[a].x + pos[b].x) / 2 - pos[t].x) * 0.12; d[t].y += ((pos[a].y + pos[b].y) / 2 - pos[t].y) * 0.12
    }
    for (let i = 0; i < N + M; i++) {
      if (i < N) { d[i].x -= pos[i].x * 0.003; d[i].y -= pos[i].y * 0.016 }
      const m = Math.hypot(d[i].x, d[i].y), cap = 24 * cool + 1.5
      const s = m > cap ? cap / m : 1
      pos[i].x += d[i].x * s; pos[i].y += d[i].y * s
    }
  }
  // Then only the overlaps, until none is left or the steps run out.
  for (let step = 0; step < 120; step++) {
    let moved = false
    for (let i = 0; i < N + M; i++) {
      for (let j = i + 1; j < N + M; j++) {
        const dx = pos[i].x - pos[j].x, dy = pos[i].y + box[i].oy - pos[j].y - box[j].oy
        const ox = box[i].hx + box[j].hx - Math.abs(dx), oy = box[i].hy + box[j].hy - Math.abs(dy)
        if (ox <= 0 || oy <= 0) continue
        moved = true
        const sx = dx > 0 || (dx === 0 && i < j) ? 1 : -1, sy = dy > 0 || (dy === 0 && i < j) ? 1 : -1
        if (ox < oy) { pos[i].x += sx * (ox / 2 + 0.5); pos[j].x -= sx * (ox / 2 + 0.5) } else { pos[i].y += sy * (oy / 2 + 0.5); pos[j].y -= sy * (oy / 2 + 0.5) }
      }
    }
    if (!moved) break
  }
  // Shift every box into a padded picture, and round.
  const pad = 16
  const minX = Math.min(...pos.map((p, i) => p.x - box[i].hx)) - pad
  const minY = Math.min(...pos.map((p, i) => p.y + box[i].oy - box[i].hy)) - pad
  const maxX = Math.max(...pos.map((p, i) => p.x + box[i].hx)) + pad
  const maxY = Math.max(...pos.map((p, i) => p.y + box[i].oy + box[i].hy)) + pad
  const xy = pos.map((p) => ({ x: Math.round(p.x - minX), y: Math.round(p.y - minY) }))
  const placed: GraphNode[] = list.map((n, i) => ({ ...n, x: xy[i].x, y: xy[i].y }))
  const at = new Map(placed.map((n) => [n.id, n]))

  // Each edge passes through its tag: a straight line when the tag sits on it, else a curve bent through the tag.
  const edges: GraphEdge[] = drawn.map(({ f, to }, e) => {
    const a = at.get(f.subject_id)!, b = at.get(to)!, t = xy[N + e]
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
    const straight = Math.hypot(t.x - mx, t.y - my) < 4
    return {
      id: `e:${f.fact_id}`, factId: f.fact_id, from: a.id, to: b.id, predicate: f.predicate, grade: f.trust_grade, superseded: f.superseded_at !== null,
      path: straight ? `M${a.x},${a.y} L${b.x},${b.y}` : `M${a.x},${a.y} Q${Math.round(2 * t.x - mx)},${Math.round(2 * t.y - my)} ${b.x},${b.y}`,
      lx: t.x, ly: t.y,
    }
  })
  return { width: Math.round(Math.max(maxX - minX, 320)), height: Math.round(Math.max(maxY - minY, 240)), nodes: placed, edges, facts: facts.length, drawnFacts: drawn.length, totalNodes: all.size }
}

/** A node's one-hop neighbourhood: itself, every node one edge away, and those edges. */
export function neighbourhood(g: Pick<FactsGraph, 'edges'>, id: string): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set([id]), edges = new Set<string>()
  for (const e of g.edges) if (e.from === id || e.to === id) { edges.add(e.id); nodes.add(e.from); nodes.add(e.to) }
  return { nodes, edges }
}

/** The facts a node takes part in: outgoing (it is the subject) and incoming (it is the object). */
export function nodeFacts(g: Pick<FactsGraph, 'edges'>, facts: Fact[], id: string): { outgoing: Fact[]; incoming: Fact[] } {
  const byId = new Map(facts.map((f) => [f.fact_id, f]))
  const out: Fact[] = [], inc: Fact[] = []
  for (const e of g.edges) {
    const f = byId.get(e.factId)
    if (!f) continue
    if (e.from === id) out.push(f)
    else if (e.to === id) inc.push(f)
  }
  return { outgoing: out, incoming: inc }
}

/** One fact's proof chain, step by step, from what the fact and its evidence row hold. */
export interface ProofStep { key: 'subject' | 'claim' | 'grade' | 'evidence' | 'valid' | 'recorded'; label: string; value: string; detail: string | null }
export function proofTrail(f: Fact): ProofStep[] {
  const t = (s: string | null, open: string) => (s ? s.replace('T', ' ').replace('Z', ' UTC') : open)
  const e = f.evidence
  return [
    { key: 'subject', label: 'Subject', value: f.subject_id, detail: null },
    { key: 'claim', label: 'Predicate = Object', value: `${f.predicate} = ${f.object_value}`, detail: null },
    { key: 'grade', label: 'Trust grade', value: f.trust_grade, detail: null },
    { key: 'evidence', label: 'Evidence', value: `${e.source_kind}: ${e.source_ref}`, detail: [e.content_sha256 ? `sha256 ${e.content_sha256.slice(0, 12)}` : 'no sha256', `observed ${t(e.observed_at, '')}`, e.notes].filter(Boolean).join(' · ') },
    { key: 'valid', label: 'Valid window', value: `${t(f.valid_from, '')} → ${t(f.valid_to, 'now')}`, detail: null },
    { key: 'recorded', label: f.superseded_at ? 'Recorded / Superseded' : 'Recorded', value: t(f.recorded_at, ''), detail: f.superseded_at ? `superseded ${t(f.superseded_at, '')}${f.superseded_by ? ` by ${f.superseded_by}` : ''}` : 'current' },
  ]
}

export interface GradeShare { grade: TrustGrade; count: number; pct: number }
export interface FactsDisclosure {
  /** Where the grade counts come from: the whole graph's stats, or only the facts shown. */
  gradesFrom: 'graph' | 'shown'
  grades: GradeShare[]
  total: number
  active: number; superseded: number; activePct: number
  /** The newest evidence observed_at and fact recorded_at among the facts shown, or null when none is shown. */
  newestObserved: string | null; newestRecorded: string | null
  shown: number; truncated: boolean; limit: number | null
}

/** Whole-percent shares that add up to 100 for a non-empty total (largest remainder). */
function shares(counts: number[]): number[] {
  const total = counts.reduce((a, b) => a + b, 0)
  if (!total) return counts.map(() => 0)
  const exact = counts.map((c) => (c * 100) / total)
  const out = exact.map(Math.floor)
  let left = 100 - out.reduce((a, b) => a + b, 0)
  for (const i of exact.map((v, i) => i).sort((a, b) => (exact[b] - out[b]) - (exact[a] - out[a]) || a - b)) { if (left-- <= 0) break; out[i]++ }
  return out
}

/** The strip above the views: grades, freshness, active against superseded, and whether the answer was cut. */
export function deriveFactsDisclosure(stats: FactStats | null, facts: Fact[], answer: { truncated: boolean; limit: number } | null = null): FactsDisclosure {
  const whole = stats && stats.available ? stats : null
  const counts = GRADES.map((g) => (whole ? whole.by_trust[g] ?? 0 : facts.filter((f) => f.trust_grade === g).length))
  const pct = shares(counts)
  const superseded = whole ? whole.superseded_facts : facts.filter((f) => f.superseded_at !== null).length
  const active = whole ? whole.active_facts : facts.length - superseded
  const max = (xs: string[]) => (xs.length ? xs.reduce((a, b) => (b > a ? b : a)) : null)
  return {
    gradesFrom: whole ? 'graph' : 'shown',
    grades: GRADES.map((g, i) => ({ grade: g, count: counts[i], pct: pct[i] })),
    total: counts.reduce((a, b) => a + b, 0),
    active, superseded, activePct: shares([active, superseded])[0],
    newestObserved: max(facts.map((f) => f.evidence.observed_at)), newestRecorded: max(facts.map((f) => f.recorded_at)),
    shown: facts.length, truncated: answer?.truncated ?? false, limit: answer?.limit ?? null,
  }
}

// --- the as-of timeline (spec 0037) -------------------------------------------------------------------------------------
// Transaction time: what the fact graph held at an instant is every fact recorded by then, and a fact superseded by then
// is shown as superseded; one superseded later was still current then. The instants are the facts' own recorded_at and
// superseded_at values, nothing made up.

const ms = (t: string) => Date.parse(t)

/** Every distinct instant the loaded facts were recorded or superseded at, oldest first (bad times left out). */
export function asOfTicks(facts: Pick<Fact, 'recorded_at' | 'superseded_at'>[]): string[] {
  const seen = new Map<number, string>()
  for (const f of facts) for (const t of [f.recorded_at, f.superseded_at]) if (t && !Number.isNaN(ms(t)) && !seen.has(ms(t))) seen.set(ms(t), t)
  return [...seen.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t)
}

/** The facts as the graph held them at `at`: those recorded by then, a supersession after then undone. Null is now. */
export function factsAsOf(facts: Fact[], at: string | null): Fact[] {
  if (at === null) return facts
  const t = ms(at)
  return facts.filter((f) => ms(f.recorded_at) <= t)
    .map((f) => (f.superseded_at && ms(f.superseded_at) > t ? { ...f, superseded_at: null, superseded_by: null } : f))
}

/** The facts of one grade, or all with null. */
export const factsOfGrade = (facts: Fact[], grade: TrustGrade | null) => (grade ? facts.filter((f) => f.trust_grade === grade) : facts)
