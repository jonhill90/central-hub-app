// Spec 0062 (XR-H50): /facts' Compiled wiki, the tangle of the fact graph turned into a tree. Each entity hangs off its
// busiest relationship neighbour (more relationships, then id), as the living graph's constellations do; following the
// hangs up gives each entity one root, its hub. The outline is kind (the hub's) → hub → the entities under it, and each
// entity reads as sentences, one per fact it is the subject of: the current ones (not superseded) first, each with when
// it held (valid_from, valid_to) and when the graph learnt it (recorded_at), then the superseded ones as "was", with when
// they were replaced. Pure: worked out from the facts the page read, nothing made up and nothing read here.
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
