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
  links: { s: number; t: number; dist: number; strength: number }[]
}

const LINK_DIST: Record<TopoEdge['kind'], number> = { 'loop-agent': 120, 'loop-tool': 46, 'agent-tool': 70 }

/** Seeded starting positions: each node at a place drawn from its own id, the loops on a wide ring. */
export function forceSim(t: Pick<Topology, 'nodes' | 'edges'>): ForceSim {
  const n = t.nodes.length, index = new Map(t.nodes.map((v, i) => [v.id, i]))
  const sim: ForceSim = { x: new Float64Array(n), y: new Float64Array(n), vx: new Float64Array(n), vy: new Float64Array(n), r: new Float64Array(n), pinned: new Uint8Array(n), links: [] }
  const loops = t.nodes.filter((v) => v.kind === 'loop')
  t.nodes.forEach((v, i) => {
    const r = rng(seedOf(v.id)), a = r() * Math.PI * 2
    const rad = v.kind === 'agent' ? 40 + r() * 60 : v.kind === 'loop' ? 220 : 120 + r() * 200
    const la = v.kind === 'loop' ? (loops.indexOf(v) / Math.max(1, loops.length)) * Math.PI * 2 : a
    sim.x[i] = TOPO_W / 2 + Math.cos(la) * rad * 1.3
    sim.y[i] = TOPO_H / 2 + Math.sin(la) * rad
    sim.r[i] = v.r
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
  const { x, y, vx, vy, r, pinned, links } = sim, n = x.length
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
    const f = (-300 * alpha) / d2
    vx[i] += dx * f; vy[i] += dy * f; vx[j] -= dx * f; vy[j] -= dy * f
    const min = r[i] + r[j] + 4, d = Math.sqrt(d2)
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
