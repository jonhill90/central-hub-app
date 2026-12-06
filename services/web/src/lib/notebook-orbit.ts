// Spec 0053: the /notebook orbit card's numbers, from the fact graph's own answer (the graph view's read: facts with
// relationships first, and each entity's kind and label from the entities table). Counts entities by kind and facts by
// predicate, and places one dot per entity on a golden-angle sphere for the card's picture. Pure: the page reads, this
// counts and places, so the same answer always gives the same picture.
import { ENTITY_KINDS, entityKind, type EntityKind } from './facts-graph-layout'
import type { EntityMeta, Fact } from './hub'

export interface OrbitKind { id: EntityKind; label: string; glyph: string; count: number }
export interface OrbitDot { x: number; y: number; r: number; kind: EntityKind; front: boolean }
export interface NotebookOrbit { entities: number; facts: number; kinds: OrbitKind[]; predicates: { predicate: string; count: number }[]; dots: OrbitDot[]; truncated: boolean }

export const ORBIT_DOTS_MAX = 400
const GOLDEN = Math.PI * (3 - Math.sqrt(5))

export function buildNotebookOrbit(facts: Fact[], entities: Record<string, EntityMeta>, truncated = false): NotebookOrbit {
  // An entity is any id the entities table names, or a fact's subject.
  const ids = new Set<string>([...Object.keys(entities), ...facts.map((f) => f.subject_id)])
  const kindCount = new Map<EntityKind, number>()
  const kindOfId = new Map<string, EntityKind>()
  for (const id of [...ids].sort()) {
    const k = entityKind(id, entities[id]?.kind)
    kindOfId.set(id, k)
    kindCount.set(k, (kindCount.get(k) ?? 0) + 1)
  }
  const kinds = ENTITY_KINDS.filter((k) => kindCount.get(k.id)).map((k) => ({ id: k.id, label: k.label, glyph: k.glyph, count: kindCount.get(k.id)! }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  const predCount = new Map<string, number>()
  for (const f of facts) predCount.set(f.predicate, (predCount.get(f.predicate) ?? 0) + 1)
  const predicates = [...predCount.entries()].map(([predicate, count]) => ({ predicate, count })).sort((a, b) => b.count - a.count || a.predicate.localeCompare(b.predicate))
  // A Fibonacci sphere: point i of n at height y, turned by the golden angle, tilted a little toward the viewer; kinds
  // are laid out together (largest first) so each forms a band.
  const order = kinds.flatMap((k) => [...kindOfId.entries()].filter(([, v]) => v === k.id).map(([id]) => ({ id, kind: k.id })))
  const n = Math.min(order.length, ORBIT_DOTS_MAX)
  const tilt = 0.35
  const dots: OrbitDot[] = order.slice(0, n).map((e, i) => {
    const y = n === 1 ? 0 : 1 - (i / (n - 1)) * 2
    const rad = Math.sqrt(Math.max(0, 1 - y * y))
    const a = i * GOLDEN
    const x = Math.cos(a) * rad, z = Math.sin(a) * rad
    const y2 = y * Math.cos(tilt) - z * Math.sin(tilt), z2 = y * Math.sin(tilt) + z * Math.cos(tilt)
    return { x: +x.toFixed(4), y: +y2.toFixed(4), r: +(1.6 + (z2 + 1) * 1.1).toFixed(2), kind: e.kind, front: z2 >= 0 }
  })
  return { entities: ids.size, facts: facts.length, kinds, predicates: predicates.slice(0, 6), dots, truncated }
}
