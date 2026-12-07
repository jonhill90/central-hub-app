// Spec 0062 (XR-LIVING-BRAIN): the Hologram · Living Brain's two pieces of maths for /facts, pure so a test can hold them.
//
// The Fibonacci ellipsoid: n points on a golden-angle Fibonacci lattice (evenly spread, no clumps at the poles) scaled
// onto an ellipsoid with semi-axes a (across), b (up) and c (deep), turned by a yaw and a tilt, and projected straight
// on to the stage; each point keeps its depth (0 far, 1 near) for shading and drawing order. The nodes are dealt onto
// the lattice by kind and then degree, so each kind is one band of the brain.
//
// The comets: one per drawn edge an activity event names, either by the fact it is (the event's factId) or as a hop an
// agent made between its two nodes (a link pulse, either way round). With no event there is no comet: none is made up.
import type { HubActivityEvent, LinkPulse } from './hub-activity-stream'
import { ENTITY_KINDS, type EntityKind } from './facts-graph-layout'

/** The golden angle, π(3 − √5), about 137.5°. */
export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

export interface LatticePoint { x: number; y: number; z: number }

/** n points of the Fibonacci lattice on the unit sphere: point i at height y = 1 − 2(i + ½)/n and longitude i × the
 *  golden angle, then scaled by (a, b, c) onto the ellipsoid x²/a² + y²/b² + z²/c² = 1. */
export function fibonacciEllipsoid(n: number, a = 1, b = 1, c = 1): LatticePoint[] {
  const out: LatticePoint[] = []
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n
    const r = Math.sqrt(Math.max(0, 1 - y * y))
    const t = i * GOLDEN_ANGLE
    out.push({ x: Math.cos(t) * r * a, y: y * b, z: Math.sin(t) * r * c })
  }
  return out
}

export interface Projected { x: number; y: number; depth: number }

/** A lattice point turned by `yaw` about the up axis and then `tilt` about the across axis, projected on to the stage
 *  (x right, y down), with its depth along the view from 0 (the far side) to 1 (the near side). `reach` is the largest
 *  semi-axis, so the depth is the same scale whatever the turn. */
export function projectPoint(p: LatticePoint, yaw: number, tilt: number, reach: number): Projected {
  const x1 = p.x * Math.cos(yaw) + p.z * Math.sin(yaw), z1 = -p.x * Math.sin(yaw) + p.z * Math.cos(yaw)
  const y2 = p.y * Math.cos(tilt) - z1 * Math.sin(tilt), z2 = p.y * Math.sin(tilt) + z1 * Math.cos(tilt)
  return { x: x1, y: -y2, depth: Math.min(1, Math.max(0, (z2 / Math.max(reach, 1e-9) + 1) / 2)) }
}

/** The brain's shape in world units: wider than it is tall, a little shallower than wide. */
export const BRAIN = { a: 340, b: 230, c: 260, tilt: 0.32 } as const
const KIND_ORDER = new Map(ENTITY_KINDS.map((k, i) => [k.id, i]))

/** Where each node sits on the brain at turn `yaw`: the nodes dealt onto the lattice by kind (legend order) then degree
 *  then id, so each kind is one band; values (no kind) last. */
export function brainLayout(nodes: readonly { id: string; ek: EntityKind | null; degree: number }[], yaw: number, shape: { a: number; b: number; c: number; tilt: number } = BRAIN): Map<string, Projected> {
  const order = [...nodes].sort((p, q) => (KIND_ORDER.get(p.ek ?? 'other') ?? 99) + (p.ek ? 0 : 100) - (KIND_ORDER.get(q.ek ?? 'other') ?? 99) - (q.ek ? 0 : 100)
    || q.degree - p.degree || (p.id < q.id ? -1 : p.id > q.id ? 1 : 0))
  const pts = fibonacciEllipsoid(order.length, shape.a, shape.b, shape.c)
  const reach = Math.max(shape.a, shape.b, shape.c)
  return new Map(order.map((n, i) => [n.id, projectPoint(pts[i], yaw, shape.tilt, reach)]))
}

export interface Comet { edgeId: string; from: string; to: string; agent: string; verb: string; phase: number }

/** The comets: each drawn edge an event names (its fact, or a hop between its two nodes, either way round), once, the
 *  event's agent and verb on it, at most `max`. No event, no comet. */
export function cometsFromEvents(edges: readonly { id: string; factId: string; from: string; to: string }[], events: readonly Pick<HubActivityEvent, 'factId' | 'agent' | 'verb'>[], pulses: readonly LinkPulse[] = [], max = 40): Comet[] {
  if (!events.length && !pulses.length) return []
  const byFact = new Map<string, (typeof edges)[number]>()
  const byPair = new Map<string, (typeof edges)[number][]>()
  for (const e of edges) {
    byFact.set(e.factId, e)
    for (const k of [`${e.from}\u0000${e.to}`, `${e.to}\u0000${e.from}`]) byPair.set(k, [...(byPair.get(k) ?? []), e])
  }
  const out: Comet[] = [], seen = new Set<string>()
  const add = (e: (typeof edges)[number], agent: string, verb: string, reverse: boolean) => {
    if (seen.has(e.id) || out.length >= max) return
    seen.add(e.id)
    let h = 2166136261
    for (let i = 0; i < e.id.length; i++) { h ^= e.id.charCodeAt(i); h = Math.imul(h, 16777619) }
    out.push({ edgeId: e.id, from: reverse ? e.to : e.from, to: reverse ? e.from : e.to, agent, verb, phase: ((h >>> 0) % 1000) / 1000 })
  }
  for (const ev of events) { const e = ev.factId ? byFact.get(ev.factId) : undefined; if (e) add(e, ev.agent, ev.verb, false) }
  for (const p of pulses) for (const e of byPair.get(`${p.from}\u0000${p.to}`) ?? []) add(e, p.agent, p.verb, e.from !== p.from)
  return out
}
