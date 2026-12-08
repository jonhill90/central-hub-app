// Spec 0064, XR-M42 (large force graph): every loop graph, the agents its nodes run as and the tools its nodes call, as
// one force-directed topology. Every node and edge comes from the graph definitions (bundled-graphs.ts, or loop-engine's
// own list): a loop per graph; an agent per `node.agent`; a tool per script `check`, judge `criteria`, branch `engine`
// and delivery `action` (harness-visuals.ts' TOOL_KINDS without `model`, which is a model, not a tool). Edges: loop to
// agent where one of its nodes runs as that agent; loop to tool where one of its nodes calls it; agent to tool where a
// node run as that agent calls it (a judge's criteria). The layout is a fixed number of d3-force-style ticks (links,
// all-pairs repulsion, a pull to the centre, collision) from positions seeded by each node's id (webgl-graph-3d.ts'
// FNV-1a and mulberry32), never an unseeded random, so the server, the browser and a test draw the same settled picture. Pure.
import type { GraphTopology } from './loop-control'
import { rng, seedOf } from './webgl-graph-3d'

type Graph = Pick<GraphTopology, 'name' | 'nodes'>

export const TOPOLOGY_TOOL_KINDS = ['check', 'criteria', 'engine', 'action'] as const
export type TopologyToolKind = (typeof TOPOLOGY_TOOL_KINDS)[number]
export type TopoKind = 'loop' | 'agent' | 'tool'

export interface TopoNode {
  id: string; kind: TopoKind; label: string
  /** For a tool: which field of a node names it. */
  toolKind?: TopologyToolKind
  /** Neighbour count, which sizes the node. */
  degree: number; r: number
  x: number; y: number
}
export interface TopoEdge { id: string; source: string; target: string; kind: 'loop-agent' | 'loop-tool' | 'agent-tool'; weight: number }
export interface Topology { nodes: TopoNode[]; edges: TopoEdge[]; loops: number; agents: number; tools: number }

export const TOPO_W = 1000
export const TOPO_H = 720
export const TOPO_TICKS = 320
const PAD = 28

/** The loops, agents and tools of the graphs, and the edges between them, unplaced (x and y are 0). */
export function topologyModel(graphs: readonly Graph[]): Topology {
  const nodes = new Map<string, TopoNode>(), edges = new Map<string, TopoEdge>()
  const node = (id: string, kind: TopoKind, label: string, toolKind?: TopologyToolKind) => {
    if (!nodes.has(id)) nodes.set(id, { id, kind, label, ...(toolKind ? { toolKind } : {}), degree: 0, r: 0, x: 0, y: 0 })
  }
  const edge = (source: string, target: string, kind: TopoEdge['kind']) => {
    const id = `${source}>${target}`
    const e = edges.get(id)
    if (e) e.weight++
    else edges.set(id, { id, source, target, kind, weight: 1 })
  }
  for (const g of graphs) {
    const loop = `loop:${g.name}`
    node(loop, 'loop', g.name.replace(/\.json$/, ''))
    for (const n of g.nodes) {
      const agent = n.agent ? `agent:${n.agent}` : null
      if (agent) { node(agent, 'agent', n.agent!); edge(loop, agent, 'loop-agent') }
      for (const k of TOPOLOGY_TOOL_KINDS) {
        const name = n[k]
        if (!name) continue
        const tool = `${k}:${name}`
        node(tool, 'tool', name, k)
        edge(loop, tool, 'loop-tool')
        if (agent) edge(agent, tool, 'agent-tool')
      }
    }
  }
  const list = [...nodes.values()], es = [...edges.values()]
  for (const e of es) { nodes.get(e.source)!.degree++; nodes.get(e.target)!.degree++ }
  for (const n of list) n.r = n.kind === 'loop' ? 9 + Math.min(7, n.degree * 0.35) : n.kind === 'agent' ? 11 + Math.min(9, Math.sqrt(n.degree) * 1.6) : 3.2 + Math.min(4, n.degree * 0.8)
  const count = (k: TopoKind) => list.filter((n) => n.kind === k).length
  return { nodes: list, edges: es, loops: count('loop'), agents: count('agent'), tools: count('tool') }
}

/** The simulation's state: positions and velocities in flat arrays, pins, and the edges as index pairs. */
export interface ForceSim {
  x: Float64Array; y: Float64Array; vx: Float64Array; vy: Float64Array
  r: Float64Array; pinned: Uint8Array
  /** Spec 0068: the room a node's label needs beyond its dot, kept clear by the collision force (agents most). */
  pad: Float64Array
  links: { s: number; t: number; dist: number; strength: number }[]
}

/** Spec 0068: the extra collision room per kind, so the busy centre's agents and loops spread enough for their labels. */
const LABEL_PAD: Record<TopoKind, number> = { agent: 12, loop: 6, tool: 0 }
const SPREAD = 2.6
const LINK_DIST: Record<TopoEdge['kind'], number> = { 'loop-agent': 120, 'loop-tool': 46, 'agent-tool': 70 }

/** Seeded starting positions: each node at a place drawn from its own id, the loops on a wide ring. */
export function forceSim(t: Pick<Topology, 'nodes' | 'edges'>): ForceSim {
  const n = t.nodes.length, index = new Map(t.nodes.map((v, i) => [v.id, i]))
  const sim: ForceSim = { x: new Float64Array(n), y: new Float64Array(n), vx: new Float64Array(n), vy: new Float64Array(n), r: new Float64Array(n), pinned: new Uint8Array(n), pad: new Float64Array(n), links: [] }
  const loops = t.nodes.filter((v) => v.kind === 'loop')
  t.nodes.forEach((v, i) => {
    const r = rng(seedOf(v.id)), a = r() * Math.PI * 2
    const rad = v.kind === 'agent' ? 40 + r() * 60 : v.kind === 'loop' ? 220 : 120 + r() * 200
    const la = v.kind === 'loop' ? (loops.indexOf(v) / Math.max(1, loops.length)) * Math.PI * 2 : a
    sim.x[i] = TOPO_W / 2 + Math.cos(la) * rad * 1.3
    sim.y[i] = TOPO_H / 2 + Math.sin(la) * rad
    sim.r[i] = v.r
    sim.pad[i] = LABEL_PAD[v.kind]
  })
  const deg = t.nodes.map((v) => Math.max(1, v.degree))
  for (const e of t.edges) {
    const s = index.get(e.source)!, d = index.get(e.target)!
    sim.links.push({ s, t: d, dist: LINK_DIST[e.kind], strength: 1 / Math.min(deg[s], deg[d]) })
  }
  return sim
}

/** One tick at `alpha` (1 hot, 0 cold): links, all-pairs repulsion, a pull to the centre and collision. Pinned nodes
 *  hold their place. Mutates `sim`. */
export function forceTick(sim: ForceSim, alpha: number): void {
  const { x, y, vx, vy, r, pinned, links } = sim, n = x.length, pad = sim.pad ?? new Float64Array(n)
  for (const l of links) {
    let dx = x[l.t] + vx[l.t] - x[l.s] - vx[l.s], dy = y[l.t] + vy[l.t] - y[l.s] - vy[l.s]
    const d = Math.hypot(dx, dy) || 1e-6
    const k = ((d - l.dist) / d) * alpha * l.strength * 0.7
    dx *= k; dy *= k
    vx[l.t] -= dx * 0.5; vy[l.t] -= dy * 0.5; vx[l.s] += dx * 0.5; vy[l.s] += dy * 0.5
  }
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    let dx = x[j] - x[i], dy = y[j] - y[i]
    let d2 = dx * dx + dy * dy
    if (d2 < 1e-6) { dx = ((i * 7 + j * 13) % 11) / 11 - 0.5; dy = ((i * 5 + j * 3) % 7) / 7 - 0.5; d2 = dx * dx + dy * dy }
    if (d2 > 260 * 260) continue
    // Spec 0068: two labelled nodes (agents, loops) push apart harder, so the busy centre spreads for its labels.
    const f = (-300 * alpha * (pad[i] && pad[j] ? SPREAD : 1)) / d2
    vx[i] += dx * f; vy[i] += dy * f; vx[j] -= dx * f; vy[j] -= dy * f
    const min = r[i] + r[j] + 4 + pad[i] + pad[j], d = Math.sqrt(d2)
    if (d < min) {
      const push = ((min - d) / d) * 0.5
      vx[i] -= dx * push; vy[i] -= dy * push; vx[j] += dx * push; vy[j] += dy * push
    }
  }
  for (let i = 0; i < n; i++) {
    if (pinned[i]) { vx[i] = 0; vy[i] = 0; continue }
    vx[i] += (TOPO_W / 2 - x[i]) * 0.012 * alpha
    vy[i] += (TOPO_H / 2 - y[i]) * 0.016 * alpha
    vx[i] *= 0.6; vy[i] *= 0.6
    x[i] += vx[i]; y[i] += vy[i]
  }
}

/** Scales and centres the positions into the TOPO_W x TOPO_H stage with a margin (pins excepted, they stay put). */
export function fitSim(sim: ForceSim): void {
  const n = sim.x.length
  if (!n) return
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let i = 0; i < n; i++) {
    x0 = Math.min(x0, sim.x[i] - sim.r[i]); x1 = Math.max(x1, sim.x[i] + sim.r[i])
    y0 = Math.min(y0, sim.y[i] - sim.r[i]); y1 = Math.max(y1, sim.y[i] + sim.r[i])
  }
  const s = Math.min((TOPO_W - PAD * 2) / Math.max(1, x1 - x0), (TOPO_H - PAD * 2) / Math.max(1, y1 - y0), 1.6)
  const ox = (TOPO_W - (x1 - x0) * s) / 2, oy = (TOPO_H - (y1 - y0) * s) / 2
  for (let i = 0; i < n; i++) { sim.x[i] = ox + (sim.x[i] - x0) * s; sim.y[i] = oy + (sim.y[i] - y0) * s }
  // The links keep their rest lengths at the new scale, so a reheat (a drag) relaxes locally instead of resizing all.
  for (const l of sim.links) l.dist *= s
}

/** A simulation resting at the topology's settled positions, for a browser to reheat while a node is dragged. */
export function settledSim(t: Pick<Topology, 'nodes' | 'edges'>): ForceSim {
  const sim = forceSim(t)
  for (let i = 0; i < TOPO_TICKS; i++) forceTick(sim, alphaAt(i))
  fitSim(sim)
  t.nodes.forEach((v, i) => { sim.x[i] = v.x; sim.y[i] = v.y })
  sim.vx.fill(0); sim.vy.fill(0)
  return sim
}

/** The alpha at tick `i` of `ticks`, cooling geometrically from 1 to about 0.001. */
export const alphaAt = (i: number, ticks = TOPO_TICKS) => Math.pow(0.001, i / ticks)

/** The settled topology: the model, its seeded simulation run for TOPO_TICKS and fitted to the stage, positions rounded
 *  to a hundredth so the server's and the browser's markup agree. */
export function topologyLayout(graphs: readonly Graph[], ticks = TOPO_TICKS): Topology {
  const t = topologyModel(graphs), sim = forceSim(t)
  for (let i = 0; i < ticks; i++) forceTick(sim, alphaAt(i, ticks))
  fitSim(sim)
  for (let i = 0; i < sim.x.length; i++) if (!Number.isFinite(sim.x[i]) || !Number.isFinite(sim.y[i])) { sim.x[i] = TOPO_W / 2; sim.y[i] = TOPO_H / 2 }
  t.nodes.forEach((v, i) => { v.x = Math.round(sim.x[i] * 100) / 100; v.y = Math.round(sim.y[i] * 100) / 100 })
  return t
}

/** A node's 1-hop neighbourhood, itself included. */
export function neighbours(t: Pick<Topology, 'edges'>, id: string): Set<string> {
  const out = new Set([id])
  for (const e of t.edges) { if (e.source === id) out.add(e.target); if (e.target === id) out.add(e.source) }
  return out
}

// --- Spec 0068 (XR-M42): uncluttered labels and the hopping tag -------------------------------------------------------

/** Where a node's label is drawn: its baseline point and its anchor, chosen so no two shown labels overlap. */
export interface TopoLabel { x: number; y: number; anchor: 'start' | 'middle' | 'end' }
export interface TopoRect { x: number; y: number; w: number; h: number }
/** Each kind's label size in px (app.css' .topo-t) and the share of it a character is wide, a little generous. */
export const LABEL_PX: Record<TopoKind, number> = { loop: 11, agent: 13, tool: 10 }
const CHAR_EM = 0.62
const GAP = 3

/** The box a label covers when drawn at `p` (its baseline point and anchor). */
export function labelRect(n: Pick<TopoNode, 'kind' | 'label'>, p: TopoLabel): TopoRect {
  const h = LABEL_PX[n.kind] + 2, w = n.label.length * LABEL_PX[n.kind] * CHAR_EM + 4
  const x = p.anchor === 'middle' ? p.x - w / 2 : p.anchor === 'end' ? p.x - w : p.x
  return { x, y: p.y - h * 0.82, w, h }
}
const area = (a: TopoRect, b: TopoRect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))

/** The places a node's label may take, nearest first: above, below, right, left, then the four corners, then the
 *  same a line further out. */
function candidates(n: TopoNode): TopoLabel[] {
  const h = LABEL_PX[n.kind], r = n.r, out: TopoLabel[] = []
  for (const far of [0, h + GAP]) {
    out.push(
      { x: n.x, y: n.y - r - GAP - far, anchor: 'middle' },
      { x: n.x, y: n.y + r + h + far, anchor: 'middle' },
      { x: n.x + r + GAP + far, y: n.y + h * 0.35, anchor: 'start' },
      { x: n.x - r - GAP - far, y: n.y + h * 0.35, anchor: 'end' },
      { x: n.x + r * 0.7 + far, y: n.y - r * 0.7 - GAP - far, anchor: 'start' },
      { x: n.x - r * 0.7 - far, y: n.y - r * 0.7 - GAP - far, anchor: 'end' },
      { x: n.x + r * 0.7 + far, y: n.y + r * 0.7 + h + far, anchor: 'start' },
      { x: n.x - r * 0.7 - far, y: n.y + r * 0.7 + h + far, anchor: 'end' },
    )
  }
  return out
}

/** Places the labels of the nodes `shown` picks (the loops and agents by default): the busiest first, each at the
 *  first candidate that covers no label placed before it and no other node's dot and stays on the stage, or else at
 *  the candidate that covers least. Deterministic and pure. */
export function placeLabels(nodes: readonly TopoNode[], shown: (n: TopoNode) => boolean = (n) => n.kind !== 'tool'): Map<string, TopoLabel> {
  const rank: Record<TopoKind, number> = { agent: 0, loop: 1, tool: 2 }
  const order = nodes.filter(shown).sort((a, b) => rank[a.kind] - rank[b.kind] || b.degree - a.degree || a.id.localeCompare(b.id))
  const dots = nodes.map((n) => ({ id: n.id, box: { x: n.x - n.r, y: n.y - n.r, w: n.r * 2, h: n.r * 2 } }))
  const placed: TopoRect[] = [], out = new Map<string, TopoLabel>()
  for (const n of order) {
    let best: TopoLabel | null = null, bestCost = Infinity
    for (const c of candidates(n)) {
      const box = labelRect(n, c)
      const off = Math.max(0, -box.x) + Math.max(0, box.x + box.w - TOPO_W) + Math.max(0, -box.y) + Math.max(0, box.y + box.h - TOPO_H)
      let cost = off * 40
      for (const p of placed) cost += area(box, p) * 4
      for (const d of dots) if (d.id !== n.id) cost += area(box, d.box)
      if (cost < bestCost) { best = c; bestCost = cost }
      if (cost === 0) break
    }
    out.set(n.id, best!)
    placed.push(labelRect(n, best!))
  }
  return out
}

/** The nodes the hopping tag steps across: the agents and loops with the most links, busiest first (at most `max`). */
export function hopOrder(t: Pick<Topology, 'nodes'>, max = 8): string[] {
  return t.nodes.filter((n) => n.kind !== 'tool').sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id)).slice(0, max).map((n) => n.id)
}
/** Milliseconds the hopping tag rests on each node. */
export const HOP_MS = 2600

// --- Spec 0070 (XR-M42): the hopping tag never covers a label ---------------------------------------------------------

/** The tag's width for its text, at scale 1 (app.css' .topo-hop-t): 6.3 a character and 8 each side. */
export const hopTagWidth = (text: string) => text.length * 6.3 + 16
/** Where the hopping tag sits: its centre (`x`, `y`, the transform's translate), whether it hangs below its node (its
 *  caret then points up), the caret's x in the tag's own units, and the box it covers in graph units. Spec 0073
 *  (XR-M42): and its pointer, a stem from the caret's tip (`stem.x1`, `stem.y1`) to `tip`, the point on its own node's
 *  rim facing the caret, so the tag always ends on the node it names, however far it is lifted. */
export interface HopPlace { x: number; y: number; below: boolean; caret: number; rect: TopoRect
  stem: { x1: number; y1: number; x2: number; y2: number }; tip: { x: number; y: number } }

/** Spec 0073 (XR-M42): the stem from a caret tip at (`cx`, `cy`) to the rim of `n` facing it. */
export function hopStem(n: Pick<TopoNode, 'x' | 'y' | 'r'>, cx: number, cy: number): HopPlace['stem'] {
  const dx = cx - n.x, dy = cy - n.y, d = Math.hypot(dx, dy) || 1
  return { x1: cx, y1: cy, x2: n.x + (dx / d) * n.r, y2: n.y + (dy / d) * n.r }
}
/** How near the segment (a)-(b) comes to the point (p). */
const segDist = (ax: number, ay: number, bx: number, by: number, px: number, py: number) => {
  const vx = bx - ax, vy = by - ay, l = vx * vx + vy * vy
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l)) : 0
  return Math.hypot(ax + t * vx - px, ay + t * vy - py)
}
/** Spec 0073 (XR-M42): the node a placed tag's pointer lands on: the one whose dot its tip is nearest (by distance to the
 *  rim), with that distance. The tag names the right node when this is its own and the distance is about 0. */
export function hopTarget(p: Pick<HopPlace, 'tip'>, nodes: readonly TopoNode[]): { id: string; gap: number } | null {
  let best: { id: string; gap: number } | null = null
  for (const m of nodes) {
    const gap = Math.max(0, Math.hypot(p.tip.x - m.x, p.tip.y - m.y) - m.r)
    if (!best || gap < best.gap - 1e-9) best = { id: m.id, gap }
  }
  return best
}

/** Places the hopping tag for node `n`: the first of its candidate places (above its node, then below, each one to four
 *  lines further out, each centred, then shifted left and right) whose box covers no label in `labels` (its own node's
 *  included), no other node's dot and stays on the stage, and (spec 0073) whose stem to its node crosses no other dot;
 *  else the one that covers least. `s` is the tag's scale in graph units (1 at the home view). Pure, so the unit test and
 *  the browser check the same box. */
export function placeHop(n: TopoNode, text: string, labels: ReadonlyMap<string, TopoLabel>, nodes: readonly TopoNode[], s = 1): HopPlace {
  const W = hopTagWidth(text) * s, H = 20 * s
  const boxes = nodes.flatMap((m) => { const l = labels.get(m.id); return l ? [labelRect(m, l)] : [] })
  const dots = nodes.filter((m) => m.id !== n.id).map((m) => ({ x: m.x - m.r, y: m.y - m.r, w: m.r * 2, h: m.r * 2 }))
  let best: HopPlace | null = null, bestCost = Infinity
  for (const below of [false, true]) for (const lift of [0, 1, 2, 3, 4]) for (const shift of [0, -1 / 3, 1 / 3, -0.45, 0.45]) {
    const x = Math.min(TOPO_W - W / 2 - 4, Math.max(W / 2 + 4, n.x + shift * W))
    const gap = (20 + lift * 14) * s
    const y = below ? n.y + n.r + gap : n.y - n.r - gap
    // The pill spans -13..7 above its node (caret down to 13) and -7..13 below it (caret up to -13), in its own units.
    const rect: TopoRect = { x: x - W / 2, y: below ? y - 7 * s : y - 13 * s, w: W, h: H }
    const off = Math.max(0, -rect.x) + Math.max(0, rect.x + rect.w - TOPO_W) + Math.max(0, -rect.y) + Math.max(0, rect.y + rect.h - TOPO_H)
    let cost = off * 40
    for (const b of boxes) cost += area(rect, b) * 4
    for (const d of dots) cost += area(rect, d)
    const caret = Math.max(-W / 2 + 10 * s, Math.min(W / 2 - 10 * s, n.x - x)) / s
    // Spec 0073 (XR-M42): the stem from the caret's tip to the node must pass no other node's dot, or the tag would seem
    // to point at that one.
    const stem = hopStem(n, x + caret * s, below ? y - 13 * s : y + 13 * s)
    for (const m of nodes) if (m.id !== n.id && segDist(stem.x1, stem.y1, stem.x2, stem.y2, m.x, m.y) < m.r + 3) cost += 400
    if (cost < bestCost) {
      bestCost = cost
      best = { x, y, below, caret, rect, stem, tip: { x: stem.x2, y: stem.y2 } }
    }
    if (cost === 0) return best!
  }
  return best!
}

/** How many label boxes a placed tag covers (its overlap count), for the tests and the real-data check. */
export function hopOverlaps(p: Pick<HopPlace, 'rect'>, nodes: readonly TopoNode[], labels: ReadonlyMap<string, TopoLabel>): string[] {
  return nodes.filter((m) => { const l = labels.get(m.id); return !!l && area(p.rect, labelRect(m, l)) > 0 }).map((m) => m.id)
}
