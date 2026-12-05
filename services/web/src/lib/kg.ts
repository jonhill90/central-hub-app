// Traversal and reasoning over the facts /facts read (spec 0041): loop-engine's graph_analyze.py restated, pure and
// deterministic, so the server and the browser answer the same. Only active facts (not superseded, still valid) between
// two entities are edges; an object is an entity when it is an ontology entity key or some fact's subject.
//
// - neighbourEdges: an entity's edges either way;
// - shortestPath: breadth-first over the edges taken both ways, ties by the neighbour's key, the predicate, the fact id;
// - blastRadius: what fails with an entity, walking each dependency fact `X p Y` (p in the ontology's
//   dependency_predicates) from Y back to X, hop by hop;
// - contradictions: each subject and single-valued predicate with two or more different active objects.
import type { Fact } from './hub'
import { BUNDLED_ONTOLOGY, ontologyKind, singleValued, type Ontology } from './ontology'

export const PATH_HOPS = 6
export const BLAST_HOPS = 4

const active = (f: Fact, now: number) => f.superseded_at === null && (f.valid_to === null || Date.parse(f.valid_to) > now)

export function activeFacts(facts: Fact[], now = Date.now()): Fact[] {
  return facts.filter((f) => active(f, now))
}

/** The active facts whose object is an entity, sorted by fact id. */
export function entityEdges(facts: Fact[], o: Ontology = BUNDLED_ONTOLOGY, now = Date.now()): Fact[] {
  const live = activeFacts(facts, now)
  const subjects = new Set(live.map((f) => f.subject_id))
  return live.filter((f) => subjects.has(f.object_value) || ontologyKind(f.object_value, o) !== null)
    .sort((a, b) => (a.fact_id < b.fact_id ? -1 : a.fact_id > b.fact_id ? 1 : 0))
}

type Adj = Map<string, { other: string; f: Fact; way: 'out' | 'in' }[]>
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function adjacency(edges: Fact[]): Adj {
  const adj: Adj = new Map()
  const add = (k: string, v: { other: string; f: Fact; way: 'out' | 'in' }) => { if (!adj.has(k)) adj.set(k, []); adj.get(k)!.push(v) }
  for (const f of edges) { add(f.subject_id, { other: f.object_value, f, way: 'out' }); add(f.object_value, { other: f.subject_id, f, way: 'in' }) }
  for (const items of adj.values()) items.sort((a, b) => cmp(a.other, b.other) || cmp(a.f.predicate, b.f.predicate) || cmp(a.f.fact_id, b.f.fact_id))
  return adj
}

export interface PathStep { from: string; to: string; fact: Fact; direction: 'forward' | 'backward' }
export interface PathAnswer { found: boolean; hops: number | null; path: PathStep[] }

export function shortestPath(facts: Fact[], source: string, target: string, maxHops = PATH_HOPS, o: Ontology = BUNDLED_ONTOLOGY, now = Date.now()): PathAnswer {
  const adj = adjacency(entityEdges(facts, o, now))
  if (source === target) return { found: adj.has(source), hops: adj.has(source) ? 0 : null, path: [] }
  const depth = new Map([[source, 0]])
  const came = new Map<string, { prev: string; f: Fact; way: 'out' | 'in' }>()
  const queue = [source]
  while (queue.length) {
    const at = queue.shift()!
    if (at === target || depth.get(at) === maxHops) continue
    for (const { other, f, way } of adj.get(at) ?? []) {
      if (depth.has(other)) continue
      depth.set(other, depth.get(at)! + 1)
      came.set(other, { prev: at, f, way })
      queue.push(other)
    }
  }
  if (!came.has(target)) return { found: false, hops: null, path: [] }
  const steps: PathStep[] = []
  for (let at = target; at !== source;) {
    const c = came.get(at)!
    steps.push({ from: c.prev, to: at, fact: c.f, direction: c.way === 'out' ? 'forward' : 'backward' })
    at = c.prev
  }
  steps.reverse()
  return { found: true, hops: steps.length, path: steps }
}

export interface Impacted { entity: string; kind: string | null; hops: number; via: { predicate: string; object: string; fact: Fact } }

export function blastRadius(facts: Fact[], entity: string, maxHops = BLAST_HOPS, o: Ontology = BUNDLED_ONTOLOGY, now = Date.now()): Impacted[] {
  const deps = new Set(o.dependency_predicates)
  const hitBy = new Map<string, Fact[]>()
  for (const f of entityEdges(facts, o, now)) if (deps.has(f.predicate)) { if (!hitBy.has(f.object_value)) hitBy.set(f.object_value, []); hitBy.get(f.object_value)!.push(f) }
  for (const items of hitBy.values()) items.sort((a, b) => cmp(a.subject_id, b.subject_id) || cmp(a.predicate, b.predicate) || cmp(a.fact_id, b.fact_id))
  const seen = new Map([[entity, 0]])
  const out: Impacted[] = []
  const queue = [entity]
  while (queue.length) {
    const at = queue.shift()!
    if (seen.get(at) === maxHops) continue
    for (const f of hitBy.get(at) ?? []) {
      if (seen.has(f.subject_id)) continue
      seen.set(f.subject_id, seen.get(at)! + 1)
      out.push({ entity: f.subject_id, kind: ontologyKind(f.subject_id, o), hops: seen.get(at)! + 1, via: { predicate: f.predicate, object: at, fact: f } })
      queue.push(f.subject_id)
    }
  }
  return out.sort((a, b) => a.hops - b.hops || cmp(a.entity, b.entity))
}

export interface Contradiction { subject: string; predicate: string; objects: string[]; facts: Fact[] }

export function contradictions(facts: Fact[], o: Ontology = BUNDLED_ONTOLOGY, now = Date.now()): Contradiction[] {
  const single = singleValued(o)
  const groups = new Map<string, Fact[]>()
  for (const f of activeFacts(facts, now)) {
    if (!single.has(f.predicate)) continue
    const k = `${f.subject_id}\u0000${f.predicate}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(f)
  }
  return [...groups.entries()].sort((a, b) => cmp(a[0], b[0])).flatMap(([k, items]) => {
    const objects = [...new Set(items.map((f) => f.object_value))].sort(cmp)
    if (objects.length < 2) return []
    const [subject, predicate] = k.split('\u0000')
    return [{ subject, predicate, objects, facts: [...items].sort((a, b) => cmp(a.object_value, b.object_value) || cmp(a.fact_id, b.fact_id)) }]
  })
}

/** The entities a fact list names, for a path picker: every subject and every entity object, sorted. */
export function entitiesOf(facts: Fact[], o: Ontology = BUNDLED_ONTOLOGY, now = Date.now()): string[] {
  const out = new Set<string>()
  for (const f of entityEdges(facts, o, now)) { out.add(f.subject_id); out.add(f.object_value) }
  return [...out].sort(cmp)
}
