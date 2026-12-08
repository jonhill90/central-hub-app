// Spec 0063: /facts' living graph in 3D (webgl-graph-3d.ts draws it). Pure: the groups the layout clusters (each
// constellation's root hub, from living-graph.ts's seeding), a node's sprite size, the layout itself (seeded from the
// node ids, so the same facts give the same picture), and where the labels go: each node projected to the stage, then
// living-graph.ts's greedy placement (never overlapping, the TOP_HUBS busiest always labelled) over those stage points.
import { TOP_HUBS, placeLabels, topHubs, type LabelOptions, type LgEdge, type LgNode, type PlacedLabel } from './living-graph'
import { Layout3D, pixelScale, project, viewProjection, type Camera, type Vec3 } from './webgl-graph-3d'

/** A node's sprite, across, in world units: a leaf small, a hub large; a value smaller still. */
export const spriteSize = (degree: number, literal = false) => (literal ? 14 : 20 + Math.sqrt(degree) * 7)
/** The lit sphere's radius inside a sprite of size `s` (the shaders draw the body to 0.42 of the sprite's half). */
export const bodyRadius = (s: number) => s * 0.21

/** Spec 0070 (XR-HILL90-PATTERNS): each node's idle drift, a slow harmonic wobble round its laid-out place, on top of the
 *  camera's orbit. Three sines a node apart in phase (the golden angle), periods of 7 to 11 s, `amp` world units at most
 *  on each axis; `amp` 0 (reduced motion) copies the layout exactly. Pure: the stage draws from `out`, the layout keeps
 *  its own positions. */
export const DRIFT_PERIODS_MS = [7300, 9100, 11300] as const
const GOLDEN = 2.399963229728653
/** The drift's reach for a cloud of radius `r`: about 1% of it, never under 0.6 or over 4 world units. */
export const driftAmplitude = (r: number) => Math.min(4, Math.max(0.6, r * 0.012))
export function idleDrift(src: { x: ArrayLike<number>; y: ArrayLike<number>; z: ArrayLike<number> }, n: number, now: number, amp: number,
  out: { x: Float32Array; y: Float32Array; z: Float32Array }): void {
  const [px, py, pz] = DRIFT_PERIODS_MS.map((p) => (Math.PI * 2) / p)
  for (let i = 0; i < n; i++) {
    const ph = i * GOLDEN
    out.x[i] = src.x[i] + (amp ? amp * Math.sin(now * px + ph) : 0)
    out.y[i] = src.y[i] + (amp ? amp * 0.8 * Math.sin(now * py + ph * 1.7) : 0)
    out.z[i] = src.z[i] + (amp ? amp * Math.cos(now * pz + ph * 0.6) : 0)
  }
}

/** Spec 0079 (XR-H12): the stage's self-turn. Once ORBIT_IDLE_MS have passed since the last input (no drag held, motion
 *  not reduced), the camera yaws ORBIT_YAW_PER_MS radians a millisecond (a turn in about 105 s); otherwise its yaw is
 *  kept. Pure: the frame loop passes its own clock, so the turn is a function of time. */
export const ORBIT_IDLE_MS = 2500
export const ORBIT_YAW_PER_MS = 0.00006
export function autoSpinYaw(yaw: number, dt: number, now: number, lastInput: number, still: boolean, dragging = false): number {
  return still || dragging || now - lastInput <= ORBIT_IDLE_MS ? yaw : yaw + Math.max(0, dt) * ORBIT_YAW_PER_MS
}

/** Each node's group: the root of the constellation it hangs in (follow `parent` up). Nodes with no parent and no member
 *  (isolated) share one group, so they gather as a loose halo rather than each taking an anchor of its own. */
export function groupsOf(nodes: readonly Pick<LgNode, 'id' | 'parent'>[]): { groupOf: Int32Array; count: number } {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const hasKids = new Set(nodes.map((n) => n.parent).filter((p): p is string => !!p))
  const rootOf = (id: string) => {
    let cur = byId.get(id)
    for (let guard = 0; cur?.parent && guard < 64; guard++) cur = byId.get(cur.parent) ?? undefined
    return cur?.id ?? id
  }
  const index = new Map<string, number>()
  const groupOf = new Int32Array(nodes.length)
  nodes.forEach((n, i) => {
    const root = rootOf(n.id)
    const key = n.parent || hasKids.has(n.id) ? root : '\u0000loose'
    if (!index.has(key)) index.set(key, index.size)
    groupOf[i] = index.get(key)!
  })
  return { groupOf, count: index.size }
}

/** The edges as index pairs into `nodes` (an edge to a node not drawn, or a self-loop, left out). */
export function linkPairs(nodes: readonly Pick<LgNode, 'id'>[], edges: readonly Pick<LgEdge, 'from' | 'to'>[]): Int32Array {
  const at = new Map(nodes.map((n, i) => [n.id, i]))
  const out: number[] = []
  for (const e of edges) {
    const a = at.get(e.from), b = at.get(e.to)
    if (a !== undefined && b !== undefined && a !== b) out.push(a, b)
  }
  return Int32Array.from(out)
}

/** The 3D layout of a living graph, seeded from its node ids. `prev` keeps where a node was drawn before (after a filter),
 *  so the picture changes rather than jumps. */
export function layoutFacts3D(g: { nodes: readonly LgNode[]; edges: readonly LgEdge[] }, prev?: ReadonlyMap<string, Vec3>): Layout3D {
  const { groupOf, count } = groupsOf(g.nodes)
  return new Layout3D(g.nodes.length, linkPairs(g.nodes, g.edges), groupOf, count, {
    seed: g.nodes.map((n) => n.id).join('|'),
    start: prev?.size ? (i) => prev.get(g.nodes[i].id) ?? null : undefined,
  })
}

export interface Placed3D {
  labels: PlacedLabel[]
  /** Each labelled node's depth on the stage, 0 nearest to 1 farthest, for its label's opacity. */
  depth: Map<string, number>
}

/** Where the labels go in this camera's frame: every node in front of the camera projected to the stage (its disc the
 *  sprite's lit body at its depth), then placed by living-graph.ts's placeLabels over those stage points. Candidates are
 *  the TOP_HUBS busiest, the `near` set (the spotlit node, its neighbours, search hits), and the `extra` nodes largest on
 *  the stage; `hidden` leaves a node out unless it is near. */
export function placeLabels3D(nodes: readonly LgNode[], pos: { x: ArrayLike<number>; y: ArrayLike<number>; z: ArrayLike<number> }, cam: Camera, w: number, h: number,
  o: Pick<LabelOptions, 'near' | 'hidden' | 'measure'> & { extra?: number } = {}): Placed3D {
  const vp = viewProjection(cam, w, h), k = pixelScale(h)
  const near = o.near ?? new Set<string>()
  const top = new Set(topHubs(nodes, TOP_HUBS).map((n) => n.id))
  const proxies: LgNode[] = []
  const ws: number[] = []
  const wOf = new Map<string, number>()
  nodes.forEach((n, i) => {
    const p = project(vp, pos.x[i], pos.y[i], pos.z[i], w, h)
    if (!p) return
    const r = Math.max(2, (bodyRadius(spriteSize(n.degree, n.kind === 'literal')) * k) / p.w)
    proxies.push({ ...n, x: p.x, y: p.y, r })
    ws.push(p.w); wOf.set(n.id, p.w)
  })
  const onStage = (n: LgNode) => n.x >= 0 && n.x <= w && n.y >= 0 && n.y <= h
  const extra = new Set(proxies.filter((n) => !top.has(n.id) && !near.has(n.id) && onStage(n)).sort((a, b) => b.r - a.r || (a.id < b.id ? -1 : 1)).slice(0, o.extra ?? 14).map((n) => n.id))
  const hidden = o.hidden ?? (() => false)
  const labels = placeLabels(proxies, { x: 0, y: 0, k: 1 }, w, h, { near, measure: o.measure, hidden: (id) => !(top.has(id) || extra.has(id)) || hidden(id) })
  const lo = Math.min(...ws), hi = Math.max(...ws)
  const depth = new Map(labels.map((l) => [l.id, hi > lo ? ((wOf.get(l.id) ?? lo) - lo) / (hi - lo) : 0]))
  return { labels, depth }
}
