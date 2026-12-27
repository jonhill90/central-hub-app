// The Living Knowledge Graph on /facts (spec 0050, spec 0052): the facts the page read, as up to NODE_CAP entities laid
// out as constellations. A fact whose object is another entity is an edge; a fact whose object is a plain value
// (description, status, url, …) is folded into its subject's attributes and shown in the inspector and the hover card,
// never drawn as a node unless "Show values" asks for leaves. Each entity hangs off its busiest neighbour (a note off
// its project or area, a project off a busier area), so a cluster gathers round its hub; the hubs are packed on a
// spiral, then a force simulation (springs, repulsion, collision) settles it. Also: each node's blast radius, a
// bi-temporal filter (valid time and recorded time), the agents that recently touched each node, and where the labels
// go (greedy, never overlapping). Pure: no data is read here, nothing is random and no clock is read unless a caller
// passes one, so the server, the browser and a test get the same answer for the same input. LivingKnowledgeGraph.tsx
// draws it on a canvas and steps the simulation.
//
// What a "touch" is, from real rows only:
// - asserted: a runtime fact (loop.runtime_facts) asserted by an actor, on its subject and its entity object;
// - verified: a current runtime fact whose evidence is a run receipt, a test output or a live probe, by its actor, and
//   a DELIVERED run with a receipt that a node names;
// - read: a loop run (loop.runs) still RUNNING or waiting at an ask that a node names (`loop-run:<id>`, `run:<id>`, or a
//   fact whose evidence names the run), and a /work task's run that an agent holds (loop.work_tasks, its claim).
import type { EntityMeta, Fact, RunSummary, TrustGrade } from './hub'
import type { WorkEvent, WorkTask } from './work-board-catalog'
import { ENTITY_KINDS, GRADES, entityKind, isEntity, literalId, type EntityKind } from './facts-graph-layout'

export const NODE_CAP = 250
/** A label is cut to this many characters, with an ellipsis. */
export const LABEL_MAX = 24
/** Taste/Preference ontology predicates projected from loop.preferences (taste_ontology.py). */
export const TASTE_PREDICATES = ['PREFERS', 'CONSTRAINS', 'DECIDED_BY'] as const
export type TastePredicate = (typeof TASTE_PREDICATES)[number]
const TASTE_PREDICATE_SET = new Set<string>(TASTE_PREDICATES)

export interface TasteOntologyCounts {
  nodes: number; edges: number; prefers: number; constrains: number; decided_by: number; superseded: number
}
export interface TasteOntologyGraph {
  facts: Fact[]
  meta: Record<string, EntityMeta>
  counts?: TasteOntologyCounts
}

/** Kinds that anchor a constellation when they tie with a neighbour on degree. */
const ANCHOR: Partial<Record<EntityKind, number>> = { project: 3, area: 2, system: 2, host: 2, db: 1, repository: 1 }

/** One value folded into its subject (spec 0052): the predicate, the value and the fact it came from. */
export interface LgAttr { predicate: string; value: string; factId: string }
export interface LgNode {
  id: string; kind: 'entity' | 'literal'; ek: EntityKind | null
  /** The human label (the entities table's, else the id), cut to LABEL_MAX; `name` is the whole of it. */
  label: string; name: string; degree: number
  /** Position and velocity; the simulation changes them. */
  x: number; y: number; vx: number; vy: number; r: number
  /** Held where a person dragged it. */
  pinned: boolean
  /** The values folded into it, in predicate order. */
  attrs: LgAttr[]
  /** The neighbour it hangs off in its constellation (null for a hub), and how far from it it was seeded. */
  parent: string | null; rest: number
  /** True when this node participates in a projected Taste/Preference fact. */
  isTaste?: boolean
}
export interface LgEdge {
  id: string; factId: string; from: string; to: string; predicate: string; grade: TrustGrade; superseded: boolean
  /** Set for edges projected from loop.preferences (PREFERS, CONSTRAINS, DECIDED_BY). */
  taste?: TastePredicate | null
}
export interface LivingGraph {
  nodes: LgNode[]; edges: LgEdge[]
  /** How many facts the input had and how many are shown (an edge, or a value folded into a drawn entity, or a leaf); how
   *  many distinct nodes the input names. */
  facts: number; drawnFacts: number; totalNodes: number
  /** The constellations' hubs: entities nothing busier holds, with at least one member. */
  hubs: string[]
}
export interface BuildOptions {
  /** The entities table's kind and label for each entity it names (spec 0052). */
  meta?: Readonly<Record<string, EntityMeta>>
  /** Draw each value as a leaf of its subject, as spec 0050 did, instead of folding it in. */
  showValues?: boolean
  /** Include Taste/Preference facts (defaults to true). */
  includeTaste?: boolean
  /** Optional projected Taste/Preference ontology graph to merge before layout. */
  tasteOntology?: TasteOntologyGraph | null
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s)
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** A number from a string, for spreading nodes the same way every time. */
export function hash01(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return ((h >>> 0) % 100000) / 100000
}

/** A node's radius from its degree: a leaf is small, a hub large. */
export const radiusFor = (degree: number, literal = false) => (literal ? 6 : Math.min(22, 5 + 2.3 * Math.sqrt(degree)))

/** Whether a fact came from the Taste/Preferences ontology projection. */
export function isTasteFact(f: Pick<Fact, 'fact_id' | 'predicate' | 'evidence'>): boolean {
  return f.fact_id.startsWith('taste:') || f.evidence?.source_kind === 'preferences' || TASTE_PREDICATE_SET.has(f.predicate)
}

/** Return the Taste predicate if `predicate` is PREFERS, CONSTRAINS, or DECIDED_BY. */
export function tastePredicateOf(predicate: string): TastePredicate | null {
  return TASTE_PREDICATE_SET.has(predicate) ? (predicate as TastePredicate) : null
}

const normIdPart = (value: string): string => value.trim().toLowerCase().replaceAll(' ', '_').slice(0, 64) || 'global'
const clipTasteLabel = (text: string, limit = 48): string => {
  const s = text.trim().replace(/\s+/g, ' ')
  return s.length <= limit ? s : s.slice(0, limit - 1).trimEnd() + '…'
}

/** Pure TypeScript mirror of `loop_engine.taste_ontology.project_preferences_to_graph` for fallback projection when
 *  only `/api/v1/preferences` is available. */
export function projectPreferencesToFacts(
  payload: Record<string, unknown>,
  opts: { actor?: string; defaultRecordedAt?: string } = {},
): TasteOntologyGraph {
  const nowIso = opts.defaultRecordedAt ?? new Date().toISOString()
  const actor = opts.actor ?? 'owner'
  const sourceName = String(payload.source || 'preferences.yaml')
  const actorId = `agent:${normIdPart(actor)}`
  const facts: Fact[] = []
  const meta: Record<string, EntityMeta> = {}
  const counts: TasteOntologyCounts = { nodes: 0, edges: 0, prefers: 0, constrains: 0, decided_by: 0, superseded: 0 }

  const ensureMeta = (id: string, label: string, kind: string) => {
    if (!Object.hasOwn(meta, id)) meta[id] = { label: clipTasteLabel(label), kind }
  }
  const makeFact = (args: {
    fact_id: string; subject_id: string; predicate: TastePredicate; object_value: string
    observed_at: string; source_ref: string; valid_to?: string | null; superseded_at?: string | null; notes?: string
  }): Fact => {
    const suffix = `asserted by ${actor}`
    return {
      fact_id: args.fact_id,
      subject_id: args.subject_id,
      predicate: args.predicate,
      object_value: args.object_value,
      trust_grade: 'sourced',
      source: 'runtime',
      evidence_id: `ev:${args.fact_id}`,
      valid_from: args.observed_at,
      valid_to: args.valid_to ?? null,
      recorded_at: nowIso,
      superseded_at: args.superseded_at ?? null,
      superseded_by: null,
      evidence: {
        evidence_id: `ev:${args.fact_id}`,
        source_kind: 'preferences',
        source_ref: args.source_ref,
        content_sha256: null,
        observed_at: args.observed_at,
        notes: args.notes ? `${args.notes}; ${suffix}` : suffix,
      },
    }
  }
  const addDecidedBy = (itemId: string, prefNode: string, item: Record<string, unknown>, observedAt: string, ref: string) => {
    ensureMeta(actorId, actor, 'agent')
    facts.push(makeFact({
      fact_id: `taste:${itemId}:decided_by:actor`, subject_id: prefNode, predicate: 'DECIDED_BY',
      object_value: actorId, observed_at: observedAt, source_ref: ref, notes: `source=${sourceName}`,
    }))
    counts.decided_by++
    const route = typeof item.route === 'string' ? item.route.trim() : ''
    if (route) {
      const routeNode = `system:route:${normIdPart(route)}`
      ensureMeta(routeNode, route, 'system')
      facts.push(makeFact({
        fact_id: `taste:${itemId}:decided_by:route`, subject_id: prefNode, predicate: 'DECIDED_BY',
        object_value: routeNode, observed_at: observedAt, source_ref: ref, notes: `route=${route}`,
      }))
      counts.decided_by++
    }
    const element = typeof item.element === 'string' ? item.element.trim() : ''
    if (element) {
      const elNode = `note:element:${normIdPart(element)}`
      ensureMeta(elNode, element, 'note')
      facts.push(makeFact({
        fact_id: `taste:${itemId}:decided_by:element`, subject_id: prefNode, predicate: 'DECIDED_BY',
        object_value: elNode, observed_at: observedAt, source_ref: ref, notes: `element=${element}`,
      }))
      counts.decided_by++
    }
  }

  for (const [bucket, polarity] of [['likes', 'like'], ['dislikes', 'dislike']] as const) {
    const arr = Array.isArray(payload[bucket]) ? payload[bucket] : []
    for (const raw of arr) {
      if (!raw || typeof raw !== 'object') continue
      const item = raw as Record<string, unknown>
      const itemId = String(item.id ?? '').trim()
      if (!itemId) continue
      const scope = normIdPart(String(item.scope || 'global'))
      const scopeNode = `area:${scope}`
      const prefNode = `requirement:${itemId}`
      const text = String(item.text || itemId)
      const observedAt = String(item.created_at || nowIso)
      const ref = `loop.preferences:${itemId}`
      ensureMeta(scopeNode, scope, 'area')
      ensureMeta(prefNode, `[${polarity}] ${text}`, 'requirement')
      facts.push(makeFact({
        fact_id: `taste:${itemId}:prefers`, subject_id: scopeNode, predicate: 'PREFERS',
        object_value: prefNode, observed_at: observedAt, source_ref: ref, notes: `polarity=${polarity}`,
      }))
      counts.prefers++
      addDecidedBy(itemId, prefNode, item, observedAt, ref)
    }
  }

  for (const [bucket, retired] of [['active_constraints', false], ['retired_constraints', true]] as const) {
    const arr = Array.isArray(payload[bucket]) ? payload[bucket] : []
    for (const raw of arr) {
      if (!raw || typeof raw !== 'object') continue
      const item = raw as Record<string, unknown>
      const itemId = String(item.id ?? '').trim()
      if (!itemId) continue
      const scope = normIdPart(String(item.scope || 'global'))
      const scopeNode = `area:${scope}`
      const prefNode = `decision:${itemId}`
      const rule = String(item.rule || item.text || itemId)
      const observedAt = String(item.last_triggered_at || item.created_at || nowIso)
      const retiredAt = retired && typeof item.retired_at === 'string' && item.retired_at ? item.retired_at : null
      const reason = typeof item.reason === 'string' ? item.reason.trim() : ''
      const ref = `loop.preferences:${itemId}`
      ensureMeta(scopeNode, scope, 'area')
      ensureMeta(prefNode, `${retired ? '[retired] ' : ''}${rule}`, 'decision')
      const noteParts = [`bucket=${bucket}`]
      if (reason) noteParts.push(`reason=${reason}`)
      facts.push(makeFact({
        fact_id: `taste:${itemId}:constrains`, subject_id: prefNode, predicate: 'CONSTRAINS',
        object_value: scopeNode, observed_at: observedAt, source_ref: ref,
        valid_to: retiredAt, superseded_at: retiredAt, notes: noteParts.join(', '),
      }))
      counts.constrains++
      if (retiredAt) counts.superseded++
      addDecidedBy(itemId, prefNode, item, observedAt, ref)
    }
  }

  counts.nodes = Object.keys(meta).length
  counts.edges = facts.length
  return { facts, meta, counts }
}

/** Normalize either `/api/v1/preferences/ontology` response or raw `/api/v1/preferences` payload into a graph slice. */
export function normalizeTasteOntologyResponse(raw: unknown): TasteOntologyGraph | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.offline === true) return null
  if (Array.isArray(r.facts) && r.meta && typeof r.meta === 'object' && !Array.isArray(r.meta)) {
    const facts: Fact[] = []
    for (const f of r.facts) {
      if (!f || typeof f !== 'object') continue
      const row = f as Record<string, unknown>
      const factId = String(row.fact_id ?? '').trim()
      const subjectId = String(row.subject_id ?? '').trim()
      const predicate = String(row.predicate ?? '').trim()
      const objectValue = String(row.object_value ?? '').trim()
      if (!factId || !subjectId || !predicate || !objectValue) continue
      const evRaw = (row.evidence && typeof row.evidence === 'object' ? row.evidence : {}) as Record<string, unknown>
      const evId = String(row.evidence_id ?? evRaw.evidence_id ?? `ev:${factId}`)
      facts.push({
        fact_id: factId,
        subject_id: subjectId,
        predicate,
        object_value: objectValue,
        trust_grade: (GRADES as readonly string[]).includes(String(row.trust_grade)) ? (row.trust_grade as TrustGrade) : 'sourced',
        source: row.source === 'notebook' ? 'notebook' : 'runtime',
        evidence_id: evId,
        valid_from: String(row.valid_from ?? row.recorded_at ?? new Date().toISOString()),
        valid_to: typeof row.valid_to === 'string' ? row.valid_to : null,
        recorded_at: String(row.recorded_at ?? new Date().toISOString()),
        superseded_at: typeof row.superseded_at === 'string' ? row.superseded_at : null,
        superseded_by: typeof row.superseded_by === 'string' ? row.superseded_by : null,
        evidence: {
          evidence_id: evId,
          source_kind: String(evRaw.source_kind ?? 'preferences'),
          source_ref: String(evRaw.source_ref ?? `loop.preferences:${factId}`),
          content_sha256: typeof evRaw.content_sha256 === 'string' ? evRaw.content_sha256 : null,
          observed_at: String(evRaw.observed_at ?? row.recorded_at ?? new Date().toISOString()),
          notes: typeof evRaw.notes === 'string' ? evRaw.notes : null,
        },
      })
    }
    const meta: Record<string, EntityMeta> = {}
    for (const [id, m] of Object.entries(r.meta as Record<string, unknown>)) {
      if (m && typeof m === 'object') {
        const mr = m as Record<string, unknown>
        meta[id] = { label: String(mr.label ?? id), kind: String(mr.kind ?? 'other') }
      }
    }
    const rawCounts = r.counts && typeof r.counts === 'object' ? (r.counts as Record<string, unknown>) : null
    const counts: TasteOntologyCounts | undefined = rawCounts
      ? {
          nodes: Number(rawCounts.nodes ?? Object.keys(meta).length),
          edges: Number(rawCounts.edges ?? facts.length),
          prefers: Number(rawCounts.prefers ?? facts.filter((x) => x.predicate === 'PREFERS').length),
          constrains: Number(rawCounts.constrains ?? facts.filter((x) => x.predicate === 'CONSTRAINS').length),
          decided_by: Number(rawCounts.decided_by ?? facts.filter((x) => x.predicate === 'DECIDED_BY').length),
          superseded: Number(rawCounts.superseded ?? facts.filter((x) => x.superseded_at !== null).length),
        }
      : undefined
    return { facts, meta, counts }
  }
  if (Array.isArray(r.likes) || Array.isArray(r.dislikes) || Array.isArray(r.active_constraints) || Array.isArray(r.retired_constraints)) {
    return projectPreferencesToFacts(r)
  }
  if (Array.isArray(r.items)) {
    const likes: Record<string, unknown>[] = []
    const dislikes: Record<string, unknown>[] = []
    const active_constraints: Record<string, unknown>[] = []
    const retired_constraints: Record<string, unknown>[] = []
    for (const rawItem of r.items) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const bucket = String(item.bucket ?? item.vote ?? item.kind ?? '').toLowerCase()
      const status = String(item.status ?? (item.retired ? 'retired' : 'active')).toLowerCase()
      if (status === 'retired' || bucket === 'retired_constraints') retired_constraints.push(item)
      else if (bucket === 'like' || bucket === 'likes' || bucket === 'keep') likes.push(item)
      else if (bucket === 'dislike' || bucket === 'dislikes' || bucket === 'never_again') dislikes.push(item)
      else active_constraints.push(item)
    }
    return projectPreferencesToFacts({ likes, dislikes, active_constraints, retired_constraints })
  }
  return null
}

/** Merge projected Taste facts & entity metadata into base Living Graph inputs, deduped by `fact_id`. */
export function mergeTasteIntoGraphInput(
  facts: readonly Fact[],
  meta: Readonly<Record<string, EntityMeta>>,
  taste: TasteOntologyGraph | null | undefined,
): { facts: Fact[]; meta: Record<string, EntityMeta> } {
  if (!taste || !taste.facts.length) return { facts: [...facts], meta: { ...meta } }
  const seen = new Set(facts.map((f) => f.fact_id))
  const mergedFacts = [...facts]
  for (const tf of taste.facts) {
    if (!seen.has(tf.fact_id)) {
      seen.add(tf.fact_id)
      mergedFacts.push(tf)
    }
  }
  return { facts: mergedFacts, meta: { ...taste.meta, ...meta } }
}

/** The facts as entities, relationship edges and folded values, laid out as constellations. At most `max` nodes, the most
 *  connected entities first, so the cut keeps the busiest part of the graph; the rest are counted. */
export function buildLivingGraph(facts: readonly Fact[], max = NODE_CAP, o: BuildOptions = {}): LivingGraph {
  const includeTaste = o.includeTaste !== false
  const merged = includeTaste && o.tasteOntology ? mergeTasteIntoGraphInput(facts, o.meta ?? {}, o.tasteOntology) : { facts: [...facts], meta: { ...(o.meta ?? {}) } }
  const inputFacts = includeTaste ? merged.facts : merged.facts.filter((f) => !isTasteFact(f))
  const meta = merged.meta
  const known = new Set(Object.keys(meta))
  const subjects = new Set(inputFacts.map((f) => f.subject_id))
  const tasteNodes = new Set<string>()
  for (const f of inputFacts) {
    if (isTasteFact(f)) {
      tasteNodes.add(f.subject_id)
      if (isEntity(f.object_value, subjects, known)) tasteNodes.add(f.object_value)
    }
  }
  const rel: Fact[] = [], vals: Fact[] = []
  for (const f of inputFacts) (isEntity(f.object_value, subjects, known) ? rel : vals).push(f)
  const degree = new Map<string, number>()
  for (const id of subjects) degree.set(id, 0)
  for (const f of rel) {
    degree.set(f.subject_id, (degree.get(f.subject_id) ?? 0) + 1)
    if (f.object_value !== f.subject_id) degree.set(f.object_value, (degree.get(f.object_value) ?? 0) + 1)
  }
  const ranked = [...degree.keys()].sort((a, b) => degree.get(b)! - degree.get(a)! || cmp(a, b))
  const nodes = new Map<string, LgNode>()
  const make = (id: string, literal: boolean, text: string): LgNode => {
    const m = !literal && Object.hasOwn(meta, id) ? meta[id] : null
    const name = m?.label || text
    return { id, kind: literal ? 'literal' : 'entity', ek: literal ? null : entityKind(id, m?.kind), label: clip(name, literal ? 22 : LABEL_MAX), name, degree: 0, x: 0, y: 0, vx: 0, vy: 0, r: radiusFor(0, literal), pinned: false, attrs: [], parent: null, rest: 0, ...(tasteNodes.has(id) ? { isTaste: true } : {}) }
  }
  for (const id of ranked.slice(0, max)) nodes.set(id, make(id, false, id))
  const drawn: LgEdge[] = []
  const edge = (f: Fact, to: string): LgEdge => {
    const taste = tastePredicateOf(f.predicate)
    return { id: `e:${f.fact_id}`, factId: f.fact_id, from: f.subject_id, to, predicate: f.predicate, grade: f.trust_grade, superseded: f.superseded_at !== null, ...(taste ? { taste } : {}) }
  }
  for (const f of rel) if (nodes.has(f.subject_id) && nodes.has(f.object_value)) drawn.push(edge(f, f.object_value))
  let shownVals = 0
  const literals = new Set<string>()
  for (const f of [...vals].sort((a, b) => cmp(a.subject_id, b.subject_id) || cmp(a.predicate, b.predicate) || cmp(a.fact_id, b.fact_id))) {
    const owner = nodes.get(f.subject_id)
    const lit = literalId(f.subject_id, f.object_value)
    literals.add(lit)
    if (!owner) continue
    if (!o.showValues) { owner.attrs.push({ predicate: f.predicate, value: f.object_value, factId: f.fact_id }); shownVals++; continue }
    if (!nodes.has(lit)) { if (nodes.size >= max) continue; nodes.set(lit, make(lit, true, f.object_value)) }
    drawn.push(edge(f, lit)); shownVals++
  }
  for (const e of drawn) { nodes.get(e.from)!.degree++; if (e.to !== e.from) nodes.get(e.to)!.degree++ }
  for (const n of nodes.values()) n.r = radiusFor(n.degree, n.kind === 'literal')
  const list = [...nodes.values()].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'entity' ? -1 : 1) || b.degree - a.degree || cmp(a.id, b.id))
  drawn.sort((a, b) => cmp(a.id, b.id))
  const relDrawn = drawn.filter((e) => !e.to.startsWith('lit:')).length
  const g: LivingGraph = { nodes: list, edges: drawn, facts: inputFacts.length, drawnFacts: relDrawn + shownVals, totalNodes: degree.size + (o.showValues ? literals.size : 0), hubs: [] }
  seedConstellation(g)
  return g
}

/** Spec 0052: seed the constellations. Each node hangs off its busiest neighbour (more connections, then an anchoring
 *  kind, then id), which makes a forest whose roots are the hubs. Bottom up, each node gets a disc that holds its members
 *  on a ring round it; the hubs' discs are packed on a spiral stretched to the stage's `aspect` (width over height), and
 *  top down each member is placed on its parent's ring, facing away from the parent's own parent. Deterministic. */
export function seedConstellation(g: Pick<LivingGraph, 'nodes' | 'edges' | 'hubs'>, aspect = 1.6): void {
  const n = g.nodes
  const at = new Map(n.map((x) => [x.id, x]))
  const key = (x: LgNode) => x.degree * 8 + (x.ek ? ANCHOR[x.ek] ?? 0 : 0)
  const above = (a: LgNode, b: LgNode) => key(a) > key(b) || (key(a) === key(b) && cmp(a.id, b.id) < 0)
  const nbrs = new Map<string, LgNode[]>()
  for (const e of g.edges) {
    const a = at.get(e.from), b = at.get(e.to)
    if (!a || !b || a === b) continue
    nbrs.set(a.id, [...(nbrs.get(a.id) ?? []), b]); nbrs.set(b.id, [...(nbrs.get(b.id) ?? []), a])
  }
  const kids = new Map<string, LgNode[]>()
  for (const x of n) {
    let best: LgNode | null = null
    for (const y of nbrs.get(x.id) ?? []) if (above(y, x) && (!best || above(y, best))) best = y
    x.parent = best?.id ?? null
    if (best) kids.set(best.id, [...(kids.get(best.id) ?? []), x])
  }
  // Bottom up (a parent is always above its members): each node's disc, and the ring its members sit on.
  const R = new Map<string, number>(), ring = new Map<string, number>()
  const order = [...n].sort((a, b) => (above(a, b) ? 1 : above(b, a) ? -1 : 0))
  for (const x of order) {
    const ks = (kids.get(x.id) ?? []).sort((a, b) => R.get(b.id)! - R.get(a.id)! || cmp(a.id, b.id))
    kids.set(x.id, ks)
    if (!ks.length) { R.set(x.id, x.r + 9); continue }
    const around = ks.reduce((s, k) => s + 2 * R.get(k.id)! + 4, 0) / (2 * Math.PI)
    const rr = Math.max(x.r + R.get(ks[0].id)! + 16, around)
    ring.set(x.id, rr)
    R.set(x.id, rr + R.get(ks[0].id)!)
  }
  // The hubs, biggest first, each at the first spiral point where its disc overlaps none placed.
  const roots = n.filter((x) => !x.parent).sort((a, b) => R.get(b.id)! - R.get(a.id)! || cmp(a.id, b.id))
  const sx = Math.sqrt(Math.max(0.5, Math.min(2.6, aspect))), sy = 1 / sx
  const placed: { x: number; y: number; r: number }[] = []
  const GOLDEN = Math.PI * (3 - Math.sqrt(5))
  for (const x of roots) {
    const r = R.get(x.id)!
    for (let t = 0; ; t++) {
      const d = 9 * Math.sqrt(t), a = t * GOLDEN
      const px = Math.cos(a) * d * sx, py = Math.sin(a) * d * sy
      if (placed.every((p) => Math.hypot(p.x - px, p.y - py) >= p.r + r + 12) || t > 40000) { x.x = px; x.y = py; placed.push({ x: px, y: py, r }); break }
    }
  }
  // Top down: each member on its parent's ring, in a fan facing away from where the parent hangs.
  const place = (x: LgNode, facing: number | null) => {
    const ks = kids.get(x.id) ?? []
    if (!ks.length) return
    const rr = ring.get(x.id)!
    const total = ks.reduce((s, k) => s + 2 * R.get(k.id)! + 4, 0)
    const span = facing === null ? 2 * Math.PI : Math.min(2 * Math.PI, Math.max(Math.PI * 0.9, total / rr))
    let a = (facing === null ? hash01(x.id) * 2 * Math.PI : facing) - span / 2
    for (const k of ks) {
      const share = ((2 * R.get(k.id)! + 4) / total) * span
      const t = a + share / 2
      k.x = x.x + Math.cos(t) * rr; k.y = x.y + Math.sin(t) * rr; k.rest = rr
      a += share
      place(k, t)
    }
  }
  for (const x of roots) place(x, null)
  for (const x of n) { x.vx = 0; x.vy = 0 }
  g.hubs = roots.filter((x) => (kids.get(x.id) ?? []).length > 0).map((x) => x.id)
}

export interface SimOptions { repulsion?: number; spring?: number; tie?: number; gravity?: number; damping?: number; aspect?: number }

/** One step of the simulation at temperature `alpha` (1 hot, 0 still): every pair repels a little and no two discs
 *  overlap, each member is held near its seeded distance from its parent, every other edge pulls gently, and a weak
 *  gravity (stronger across the stage's short side) keeps the picture together. A pinned node does not move. Returns the
 *  total movement, so a caller can stop stepping when the graph has settled. */
export function stepLayout(g: Pick<LivingGraph, 'nodes' | 'edges'>, alpha: number, o: SimOptions = {}): number {
  const { repulsion = 1400, spring = 0.08, tie = 0.0006, gravity = 0.003, damping = 0.72, aspect = 1.6 } = o
  const n = g.nodes, N = n.length
  const index = new Map(n.map((x, i) => [x.id, i]))
  const fx = new Float64Array(N), fy = new Float64Array(N)
  for (let i = 0; i < N; i++) {
    for (let j = i + 1; j < N; j++) {
      let dx = n[i].x - n[j].x, dy = n[i].y - n[j].y
      if (dx === 0 && dy === 0) { dx = (j - i) * 0.31; dy = (i - j) * 0.17 }
      const d2 = Math.max(dx * dx + dy * dy, 25), d = Math.sqrt(d2)
      if (d > 420) continue
      const minD = n[i].r + n[j].r + 7
      const f = repulsion / d2 + (d < minD ? (minD - d) * 0.6 : 0)
      fx[i] += (dx / d) * f; fy[i] += (dy / d) * f
      fx[j] -= (dx / d) * f; fy[j] -= (dy / d) * f
    }
  }
  for (const e of g.edges) {
    const a = index.get(e.from), b = index.get(e.to)
    if (a === undefined || b === undefined || a === b) continue
    const dx = n[b].x - n[a].x, dy = n[b].y - n[a].y
    const d = Math.max(Math.hypot(dx, dy), 1)
    // A member's own edge to its parent is a firm spring at its seeded length; any other edge only leans the two together.
    const own = n[a].parent === n[b].id ? n[a] : n[b].parent === n[a].id ? n[b] : null
    const f = own ? (d - own.rest) * spring : (d - 140) * tie
    fx[a] += (dx / d) * f; fy[a] += (dy / d) * f
    fx[b] -= (dx / d) * f; fy[b] -= (dy / d) * f
  }
  const gx = gravity / Math.sqrt(aspect), gy = gravity * Math.sqrt(aspect)
  let moved = 0
  for (let i = 0; i < N; i++) {
    const p = n[i]
    if (p.pinned) { p.vx = 0; p.vy = 0; continue }
    fx[i] -= p.x * gx; fy[i] -= p.y * gy
    p.vx = (p.vx + fx[i] * alpha) * damping
    p.vy = (p.vy + fy[i] * alpha) * damping
    const sp = Math.hypot(p.vx, p.vy), cap = 24
    if (sp > cap) { p.vx *= cap / sp; p.vy *= cap / sp }
    p.x += p.vx; p.y += p.vy
    moved += Math.abs(p.vx) + Math.abs(p.vy)
  }
  return moved
}

/** Settle a graph with a fixed number of steps (the server's and a test's picture; the browser animates the rest). */
export function settle(g: Pick<LivingGraph, 'nodes' | 'edges'>, steps = 160, o: SimOptions = {}): void {
  for (let s = 0; s < steps; s++) stepLayout(g, 1 - s / steps, o)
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

// --- labels (spec 0052) -------------------------------------------------------------------------------------------------

/** How strongly a node's label shows (0 none, 1 full), from hill90's degree × zoom fade: a node near the pointer or the
 *  pick, and the `top` busiest, always; any other fades in with its degree and with the zoom, either one alone bringing it
 *  most of the way. */
export function labelAlpha(n: Pick<LgNode, 'degree' | 'kind'>, k: number, rank: number, near = false, top = 28): number {
  if (near) return 1
  if (n.kind === 'literal') return Math.min(Math.max((k - 1.1) / 0.6, 0), 1)
  if (rank < top) return 1
  const degreeAlpha = Math.min(n.degree / 6, 1) * 0.55
  const zoomAlpha = Math.min(Math.max((k - 0.8) / 0.7, 0), 1) * 0.7
  return Math.min(degreeAlpha + zoomAlpha, 1)
}

/** A label to draw, in stage pixels: its text box (x, y, w, h), where its text is anchored, and how strongly it shows.
 *  Spec 0062: its font size, whether it is one of the TOP_HUBS busiest, and, when it had to stand off its node to find
 *  room, the node's centre and radius, so a thin leader joins the two. */
export interface PlacedLabel extends LabelBox {
  id: string; text: string; alpha: number; tx: number; ty: number; align: 'center' | 'left' | 'right'; strong: boolean
  size: number; hub: boolean; leader: { x: number; y: number; r: number } | null
}
/** Spec 0062 (FACTS-06): the busiest entities whose labels are always drawn, at any stage width. */
export const TOP_HUBS = 12

/** The `n` busiest entities (degree, then id), the ones the title promises are always labelled. */
export function topHubs<T extends Pick<LgNode, 'id' | 'kind' | 'degree'>>(nodes: readonly T[], n = TOP_HUBS): T[] {
  return nodes.filter((x) => x.kind === 'entity').sort((a, b) => b.degree - a.degree || cmp(a.id, b.id)).slice(0, n)
}
export interface LabelOptions {
  /** Nodes labelled first and in full: the picked or hovered one, its neighbours, search hits. */
  near?: ReadonlySet<string>
  /** Nodes not labelled (dimmed by a spotlight). */
  hidden?: (id: string) => boolean
  /** A text's width in pixels at `px`; by default about 0.56 em a character. */
  measure?: (text: string, px: number) => number
  /** The labels' size in pixels, and the least alpha worth drawing. */
  px?: number; minAlpha?: number
}

/** Greedy label placement: nodes in order (near first, then the TOP_HUBS busiest, then the rest by degree), each label
 *  tried below, above, right and left of its disc and kept at the first spot that lies wholly on the stage and overlaps no
 *  label already kept (with a 2px gap). So no two labels ever overlap, and the busiest nodes win the room.
 *  Spec 0062 (FACTS-06): a top hub's label is never dropped. When none of the four spots is free it stands off its node
 *  on widening rings (a leader joins them), then at a smaller size, then cut shorter, and last at the free spot on the
 *  stage nearest its node; only a stage with no free room at all leaves it out. The other labels are placed after the
 *  hubs, so they give way. */
export function placeLabels(nodes: readonly LgNode[], v: { x: number; y: number; k: number }, w: number, h: number, o: LabelOptions = {}): PlacedLabel[] {
  const { near = new Set<string>(), hidden = () => false, measure = (t, px) => t.length * px * 0.56, px = 12, minAlpha = 0.45 } = o
  const ranked = topHubs(nodes, Infinity)
  const rank = new Map(ranked.map((n, i) => [n.id, i]))
  const order = [...nodes].sort((a, b) => Number(near.has(b.id)) - Number(near.has(a.id)) || (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9) || cmp(a.id, b.id))
  const kept: PlacedLabel[] = []
  const GAP = 2, EDGE = 3
  const free = (b: LabelBox) => kept.every((q) => b.x + b.w + GAP <= q.x || q.x + q.w + GAP <= b.x || b.y + b.h + GAP <= q.y || q.y + q.h + GAP <= b.y)
  const onStage = (b: LabelBox) => b.x >= EDGE && b.y >= EDGE && b.x + b.w <= w - EDGE && b.y + b.h <= h - EDGE
  const clear = (b: LabelBox) => onStage(b) && free(b)
  for (const n of order) {
    const isNear = near.has(n.id)
    if (!isNear && hidden(n.id)) continue
    const r = rank.get(n.id) ?? 1e9
    const alpha = labelAlpha(n, v.k, r, isNear)
    if (alpha < minAlpha) continue
    const hub = r < TOP_HUBS
    const strong = isNear || hub
    const cx = v.x + n.x * v.k, cy = v.y + n.y * v.k, rs = n.r * v.k
    const near4 = (text: string, size: number): [LabelBox, number, number, PlacedLabel['align']][] => {
      const tw = Math.ceil(measure(text, size)), th = Math.ceil(size * 1.25)
      return [
        [{ x: cx - tw / 2, y: cy + rs + 3, w: tw, h: th }, cx, cy + rs + 3, 'center'],
        [{ x: cx - tw / 2, y: cy - rs - 3 - th, w: tw, h: th }, cx, cy - rs - 3 - th, 'center'],
        [{ x: cx + rs + 5, y: cy - th / 2, w: tw, h: th }, cx + rs + 5, cy - th / 2, 'left'],
        [{ x: cx - rs - 5 - tw, y: cy - th / 2, w: tw, h: th }, cx - rs - 5, cy - th / 2, 'right'],
      ]
    }
    const size0 = strong ? px : px - 1
    const spot = near4(n.label, size0).find(([b]) => clear(b))
    if (spot) { kept.push({ ...spot[0], id: n.id, text: n.label, alpha, tx: spot[1], ty: spot[2], align: spot[3], strong, size: size0, hub, leader: null }); continue }
    if (!hub) continue
    const placed = standOff(n.label, size0, cx, cy, rs, w, h, EDGE, measure, near4, clear)
    if (placed) kept.push({ ...placed, id: n.id, alpha: 1, strong, hub, leader: placed.off ? { x: cx, y: cy, r: rs } : null })
  }
  return kept
}

/** Spec 0062: where a top hub's label goes when its four spots are taken. In order: its four spots and then rings of
 *  sixteen points round its node 8px further out each time (up to 120px), at its size, one and two pixels smaller, then
 *  its text cut to 14 and to 10 characters; last, the free spot on a 4px grid over the whole stage nearest its node. */
function standOff(label: string, size0: number, cx: number, cy: number, rs: number, w: number, h: number, EDGE: number,
  measure: (t: string, px: number) => number, near4: (t: string, s: number) => [LabelBox, number, number, PlacedLabel['align']][], clear: (b: LabelBox) => boolean,
): (LabelBox & { text: string; size: number; tx: number; ty: number; align: PlacedLabel['align']; off: boolean }) | null {
  const texts = [label, ...[14, 10].filter((m) => label.length > m).map((m) => clip(label, m))]
  const sizes = [size0, size0 - 1, size0 - 2].filter((s) => s >= 9)
  const box = (text: string, size: number, x: number, y: number) => {
    const bw = Math.ceil(measure(text, size)), bh = Math.ceil(size * 1.25)
    // Kept on the stage: a box past an edge is slid back inside it.
    const bx = Math.min(Math.max(x - bw / 2, EDGE), w - EDGE - bw), by = Math.min(Math.max(y - bh / 2, EDGE), h - EDGE - bh)
    return { x: bx, y: by, w: bw, h: bh }
  }
  for (const text of texts) for (const size of sizes) {
    if (text !== label || size !== size0) {
      const s = near4(text, size).find(([b]) => clear(b))
      if (s) return { ...s[0], text, size, tx: s[1], ty: s[2], align: s[3], off: false }
    }
    for (let d = 8; d <= 120; d += 8) for (let i = 0; i < 16; i++) {
      const a = (i / 16) * 2 * Math.PI + Math.PI / 2
      const b = box(text, size, cx + Math.cos(a) * (rs + d + measure(text, size) / 2 * Math.abs(Math.cos(a))), cy + Math.sin(a) * (rs + d + size * 0.7))
      if (b.w <= w - 2 * EDGE && clear(b)) return { ...b, text, size, tx: b.x, ty: b.y, align: 'left', off: true }
    }
  }
  const text = texts[texts.length - 1], size = sizes[sizes.length - 1]
  let best: LabelBox | null = null, bd = Infinity
  for (let y = EDGE; y < h; y += 4) for (let x = EDGE; x < w; x += 4) {
    const b = box(text, size, x, y), d = Math.hypot(b.x + b.w / 2 - cx, b.y + b.h / 2 - cy)
    if (d < bd && clear(b)) { best = b; bd = d }
  }
  return best ? { ...best, text, size, tx: best.x, ty: best.y, align: 'left', off: true } : null
}

/** Each node's neighbours (one edge away), for the spotlight. */
export function neighbours(g: Pick<LivingGraph, 'edges'>): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>()
  const add = (a: string, b: string) => { if (!m.has(a)) m.set(a, new Set()); m.get(a)!.add(b) }
  for (const e of g.edges) { add(e.from, e.to); add(e.to, e.from) }
  return m
}

/** Each entity kind's count among the entities the facts name (spec 0052: the entities table's kind first), in the
 *  legend's order, the empty ones left out. */
export function kindCounts(facts: readonly Fact[], meta: Readonly<Record<string, EntityMeta>> = {}): { id: EntityKind; label: string; glyph: string; n: number }[] {
  const subjects = new Set(facts.map((f) => f.subject_id)), known = new Set(Object.keys(meta))
  const ents = new Set(facts.flatMap((f) => [f.subject_id, ...(isEntity(f.object_value, subjects, known) ? [f.object_value] : [])]))
  const count = new Map<EntityKind, number>()
  for (const id of ents) { const k = entityKind(id, Object.hasOwn(meta, id) ? meta[id].kind : null); count.set(k, (count.get(k) ?? 0) + 1) }
  return ENTITY_KINDS.map((k) => ({ id: k.id, label: k.label, glyph: k.glyph, n: count.get(k.id) ?? 0 })).filter((k) => k.n)
}

// --- the drawn frame's numbers (spec 0051) ------------------------------------------------------------------------------

/** A label as drawn, in stage pixels. */
export interface LabelBox { x: number; y: number; w: number; h: number }
/** What one frame drew, as the real-data harness reads it (window.__HUB_GRAPH_METRICS__). */
export interface GraphMetrics {
  facts_loaded: number; drawn_facts: number; rendered_entity_nodes: number; literal_leaf_nodes: number; entity_edges: number
  entity_kinds: Record<string, number>; share_kind_other: number; visible_labels: number; label_overlap_ratio: number
  zoom: number; stage_width: number; stage_height: number; settled: boolean
  /** Spec 0062 (FACTS-06): the TOP_HUBS busiest entities' labels, and how many of them the frame drew on the stage. */
  top_hub_labels: string[]; top_hubs_labelled: number
}
const overlaps = (a: LabelBox, b: LabelBox) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** The frame's numbers: entity and value nodes, the edges between two entities, the share of entities of kind `other`,
 *  the labels whose centre is on the stage and the share of those that overlap another, and (spec 0062) the top hubs'
 *  labels and how many of them are among those drawn. Reads; changes nothing. */
export function graphMetrics(g: { nodes: readonly (Pick<LgNode, 'id' | 'kind' | 'ek'> & Partial<Pick<LgNode, 'degree' | 'label'>>)[]; edges: readonly Pick<LgEdge, 'from' | 'to'>[]; facts: number; drawnFacts: number }, k: number, w: number, h: number, labels: readonly (LabelBox & { id?: string })[], simAlpha: number): GraphMetrics {
  const entities = g.nodes.filter((n) => n.kind === 'entity')
  const ids = new Set(entities.map((n) => n.id))
  const kinds: Record<string, number> = {}
  for (const n of entities) kinds[n.ek ?? 'other'] = (kinds[n.ek ?? 'other'] ?? 0) + 1
  // A label counts as visible only when its centre is on the stage: one cut off at an edge cannot be read.
  const shown = labels.filter((b) => { const cx = b.x + b.w / 2, cy = b.y + b.h / 2; return cx >= 0 && cx <= w && cy >= 0 && cy <= h })
  const hit = shown.filter((a, i) => shown.some((b, j) => i !== j && overlaps(a, b))).length
  const round = (x: number) => Math.round(x * 10000) / 10000
  const top = topHubs(g.nodes.map((n) => ({ ...n, degree: n.degree ?? 0 })))
  const drawn = new Set(shown.map((b) => b.id))
  return {
    top_hub_labels: top.map((n) => n.label ?? n.id), top_hubs_labelled: top.filter((n) => drawn.has(n.id)).length,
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
const ACTIVE_RUN = new Set(['RUNNING', 'PAUSED_ASK', 'WAITING_CHILDREN'])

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

/** The facts kept by the kind and grade filters: a fact stays when its grade is allowed and its subject's kind is, and,
 *  when its object is an entity, the object's kind too (spec 0052: the entities table's kind first). */
export function filterFacts(facts: readonly Fact[], kinds: ReadonlySet<EntityKind> | null, grades: ReadonlySet<TrustGrade> | null, meta: Readonly<Record<string, EntityMeta>> = {}): Fact[] {
  const subjects = new Set(facts.map((f) => f.subject_id)), known = new Set(Object.keys(meta))
  const kindOf = (id: string) => entityKind(id, Object.hasOwn(meta, id) ? meta[id].kind : null)
  return facts.filter((f) => (!grades || grades.has(f.trust_grade))
    && (!kinds || (kinds.has(kindOf(f.subject_id)) && (!isEntity(f.object_value, subjects, known) || kinds.has(kindOf(f.object_value))))))
}

export const KIND_IDS = ENTITY_KINDS.map((k) => k.id) as EntityKind[]
export { GRADES }
