// Spec 0062 (XR-H50): /facts' Compiled wiki, the tangle of the fact graph turned into a tree. Each entity hangs off its
// busiest relationship neighbour (more relationships, then id), as the living graph's constellations do; following the
// hangs up gives each entity one root, its hub. The outline is kind (the hub's) → hub → the entities under it, and each
// entity reads as sentences, one per fact it is the subject of: the current ones (not superseded) first, each with when
// it held (valid_from, valid_to) and when the graph learnt it (recorded_at), then the superseded ones as "was", with when
// they were replaced. Pure: worked out from the facts the page read, nothing made up and nothing read here.
// Spec 0072 (XR-H50, XR-HI5): wikiTouches (the entities the agents' events touched, for the wiki to light and open),
// tangleTree (the tangle of hubs and members, the outline it becomes and each hub's move) and gradeCells.
import type { EntityMeta, Fact, TrustGrade } from './hub'
import { ENTITY_KINDS, entityKind, isEntity, type EntityKind } from './facts-graph-layout'

export interface WikiSentence {
  factId: string; predicate: string
  /** The object as shown: an entity's label, else the value itself. */
  object: string; objectId: string | null
  grade: TrustGrade; validFrom: string; validTo: string | null; recordedAt: string
  /** Null while the fact is current; else when it was replaced, and by which fact. */
  supersededAt: string | null; supersededBy: string | null
}
export interface WikiEntry { id: string; label: string; kind: EntityKind; degree: number; current: WikiSentence[]; was: WikiSentence[]; incoming: number }
export interface WikiHub { hub: WikiEntry; members: WikiEntry[] }
export interface WikiSection { kind: EntityKind; label: string; hubs: WikiHub[]; entities: number }
export interface CompiledWiki { sections: WikiSection[]; entities: number; facts: number; current: number; superseded: number }

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The facts as an outline: kind → hub → entity → its facts as sentences. */
export function compileWiki(facts: readonly Fact[], meta: Readonly<Record<string, EntityMeta>> = {}): CompiledWiki {
  const subjects = new Set(facts.map((f) => f.subject_id)), known = new Set(Object.keys(meta))
  const ent = (v: string) => isEntity(v, subjects, known)
  const label = (id: string) => (Object.hasOwn(meta, id) && meta[id].label) || id
  const kindOf = (id: string) => entityKind(id, Object.hasOwn(meta, id) ? meta[id].kind : null)
  const ids = new Set<string>()
  const nbrs = new Map<string, Set<string>>()
  const degree = new Map<string, number>()
  const incoming = new Map<string, number>()
  const link = (a: string, b: string) => { if (!nbrs.has(a)) nbrs.set(a, new Set()); nbrs.get(a)!.add(b) }
  for (const f of facts) {
    ids.add(f.subject_id)
    if (!ent(f.object_value)) continue
    ids.add(f.object_value)
    if (f.object_value === f.subject_id) continue
    link(f.subject_id, f.object_value); link(f.object_value, f.subject_id)
    degree.set(f.subject_id, (degree.get(f.subject_id) ?? 0) + 1); degree.set(f.object_value, (degree.get(f.object_value) ?? 0) + 1)
    incoming.set(f.object_value, (incoming.get(f.object_value) ?? 0) + 1)
  }
  const deg = (id: string) => degree.get(id) ?? 0
  const above = (a: string, b: string) => deg(a) > deg(b) || (deg(a) === deg(b) && cmp(a, b) < 0)
  const parent = new Map<string, string | null>()
  for (const id of ids) {
    let best: string | null = null
    for (const y of nbrs.get(id) ?? []) if (above(y, id) && (!best || above(y, best))) best = y
    parent.set(id, best)
  }
  // `above` is a strict order, so every chain of hangs ends at a root.
  const root = (id: string) => { let x = id; while (parent.get(x)) x = parent.get(x)!; return x }
  const sentence = (f: Fact): WikiSentence => ({
    factId: f.fact_id, predicate: f.predicate, object: ent(f.object_value) ? label(f.object_value) : f.object_value, objectId: ent(f.object_value) ? f.object_value : null,
    grade: f.trust_grade, validFrom: f.valid_from, validTo: f.valid_to, recordedAt: f.recorded_at, supersededAt: f.superseded_at, supersededBy: f.superseded_by,
  })
  const own = new Map<string, Fact[]>()
  for (const f of facts) own.set(f.subject_id, [...(own.get(f.subject_id) ?? []), f])
  const order = (a: Fact, b: Fact) => cmp(a.predicate, b.predicate) || cmp(b.valid_from, a.valid_from) || cmp(a.fact_id, b.fact_id)
  const entry = (id: string): WikiEntry => {
    const list = [...(own.get(id) ?? [])].sort(order)
    return { id, label: label(id), kind: kindOf(id), degree: deg(id), incoming: incoming.get(id) ?? 0,
      current: list.filter((f) => f.superseded_at === null).map(sentence), was: list.filter((f) => f.superseded_at !== null).map(sentence) }
  }
  const groups = new Map<string, string[]>()
  for (const id of ids) { const r = root(id); if (r !== id) groups.set(r, [...(groups.get(r) ?? []), id]) }
  const byDeg = (a: string, b: string) => deg(b) - deg(a) || cmp(a, b)
  const hubs: WikiHub[] = [...ids].filter((id) => !parent.get(id))
    .map((id) => ({ hub: entry(id), members: (groups.get(id) ?? []).sort(byDeg).map(entry) }))
    .sort((a, b) => b.members.length - a.members.length || byDeg(a.hub.id, b.hub.id))
  const sections = ENTITY_KINDS.map((k) => {
    const mine = hubs.filter((h) => h.hub.kind === k.id)
    return { kind: k.id, label: k.label, hubs: mine, entities: mine.reduce((s, h) => s + 1 + h.members.length, 0) }
  }).filter((s) => s.hubs.length)
  const superseded = facts.filter((f) => f.superseded_at !== null).length
  return { sections, entities: ids.size, facts: facts.length, current: facts.length - superseded, superseded }
}

// --- spec 0072 (XR-H50, XR-HI5): the wiki wired to the agents' events, and the tangle turned into a tree -------------

/** What the agents' events touched in the wiki: each entity an event names (its node or target, or the subject of the
 *  fact it names), with the newest event's verb and whether a contradiction names it. */
export interface WikiTouch { verb: string; agent: string; at: string; contradicted: boolean }
export function wikiTouches(events: readonly { kind: string; verb: string; agent: string; at: string; nodeId: string | null; target: string | null; factId: string | null }[],
  facts: readonly Pick<Fact, 'fact_id' | 'subject_id'>[]): Map<string, WikiTouch> {
  const subjectOf = new Map(facts.map((f) => [f.fact_id, f.subject_id]))
  const ids = new Set(facts.map((f) => f.subject_id))
  const out = new Map<string, WikiTouch>()
  for (const e of [...events].sort((a, b) => cmp(b.at, a.at))) {
    const named = [e.nodeId, e.target, e.factId ? subjectOf.get(e.factId) ?? null : null].filter((x): x is string => !!x && ids.has(x))
    for (const id of new Set(named)) {
      const t = out.get(id)
      if (!t) out.set(id, { verb: e.verb, agent: e.agent, at: e.at, contradicted: e.kind === 'fact_contradicted' })
      else if (e.kind === 'fact_contradicted') t.contradicted = true
    }
  }
  return out
}

export interface TangleNode { id: string; x: number; y: number }
export interface TreeNode { id: string; label: string; depth: 0 | 1 | 2; parent: string | null; x: number; y: number; touched: boolean; count: number }
export interface TangleTree { tangle: TangleNode[]; links: [string, string][]; tree: TreeNode[]; moves: { id: string; from: { x: number; y: number }; to: { x: number; y: number } }[] }
const h01 = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return ((h >>> 0) % 10007) / 10007 }

/** The tangle and the tree it becomes, in a W x H box: on the left the wiki's hubs and their busiest members scattered
 *  with the relationships among them (the tangle), on the right the outline (wiki → kind → hub), and for each hub its
 *  move from its place in the tangle to its place in the tree. A hub is touched when an event touched it or a member. */
export function tangleTree(w: CompiledWiki, facts: readonly Pick<Fact, 'subject_id' | 'object_value'>[], touched: ReadonlySet<string> = new Set(),
  o: { W?: number; H?: number; kinds?: number; hubs?: number; members?: number } = {}): TangleTree {
  const W = o.W ?? 560, H = o.H ?? 200, half = W * 0.42
  const kinds = w.sections.slice(0, o.kinds ?? 5)
  const picked = kinds.map((k) => ({ k, hubs: k.hubs.slice(0, o.hubs ?? 3) }))
  const ent = new Set<string>()
  for (const { hubs } of picked) for (const h of hubs) { ent.add(h.hub.id); for (const m of h.members.slice(0, o.members ?? 3)) ent.add(m.id) }
  const tangle = [...ent].sort().map((id) => ({ id, x: 14 + h01(id) * (half - 28), y: 14 + h01(`${id}#y`) * (H - 28) }))
  const seen = new Set<string>()
  const links: [string, string][] = []
  for (const f of facts) {
    if (!ent.has(f.subject_id) || !ent.has(f.object_value) || f.subject_id === f.object_value) continue
    const k = f.subject_id < f.object_value ? `${f.subject_id}\u0000${f.object_value}` : `${f.object_value}\u0000${f.subject_id}`
    if (seen.has(k)) continue
    seen.add(k); links.push([f.subject_id, f.object_value])
  }
  const tree: TreeNode[] = [{ id: 'wiki', label: 'wiki', depth: 0, parent: null, x: half + 30, y: H / 2, touched: false, count: w.entities }]
  const hubCount = picked.reduce((s, x) => s + x.hubs.length, 0)
  let row = 0
  picked.forEach(({ k, hubs }, ki) => {
    const kid = `kind:${k.kind}`
    const hubTouched = hubs.some((h) => touched.has(h.hub.id) || h.members.some((m) => touched.has(m.id)))
    tree.push({ id: kid, label: k.label, depth: 1, parent: 'wiki', x: half + 110, y: 12 + ((ki + 0.5) * (H - 24)) / Math.max(1, picked.length), touched: hubTouched, count: k.entities })
    for (const h of hubs) {
      tree.push({ id: h.hub.id, label: h.hub.label, depth: 2, parent: kid, x: half + 210, y: 10 + ((row + 0.5) * (H - 20)) / Math.max(1, hubCount), count: h.members.length + 1,
        touched: touched.has(h.hub.id) || h.members.some((m) => touched.has(m.id)) })
      row++
    }
  })
  const at = new Map(tangle.map((t) => [t.id, t]))
  const moves = tree.filter((n) => n.depth === 2 && at.has(n.id)).map((n) => ({ id: n.id, from: { x: at.get(n.id)!.x, y: at.get(n.id)!.y }, to: { x: n.x, y: n.y } }))
  return { tangle, links, tree, moves }
}

/** Spec 0072 (XR-HI5): an entity's facts as evidence-grade cells, best grade first, the superseded ones marked. */
export function gradeCells(e: Pick<WikiEntry, 'current' | 'was'>): { grade: TrustGrade; was: boolean }[] {
  const order: TrustGrade[] = ['measured_live', 'sourced', 'inferred', 'not_tested']
  return [...e.current.map((s) => ({ grade: s.grade, was: false })), ...e.was.map((s) => ({ grade: s.grade, was: true }))]
    .sort((a, b) => order.indexOf(a.grade) - order.indexOf(b.grade) || Number(a.was) - Number(b.was))
}
