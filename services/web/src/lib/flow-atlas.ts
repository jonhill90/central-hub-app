// /harness' Flow Atlas (spec 0051, patterns #1/#20 Ray Hub, #38 and Linked Brushing 332): Harnesses → Loops → Skills →
// Connectors, from what /harness reads and nothing else. Pure: the page passes in the graph topologies it read (the same
// ENTRY_MAX reads as the catalog's entry nodes) and the workbench as /agents reads it; nothing is guessed.
//
// What each column means:
// - Harness: what runs a loop's steps. A step's `engine` (a deterministic judge, spec 0044); a step's `model`, or the
//   primary model of the workbench agent a step runs as (spec 0040), shown as that model's provider when the workbench
//   lists the model (an acpx provider is a subscription harness, spec 0044), else as the model id; loop-engine itself
//   for scripts, branches, asks, deliveries and aborts; and loop-engine's default runner for a worker or judge that
//   names none of these.
// - Loop: a valid loop graph whose topology was read.
// - Skill: the skills of the workbench agents a loop's steps run as.
// - Connector: the saved connectors bound to those agents (spec 0046). A skill → connector edge says one agent holds
//   both; an agent with connectors and no skill links its loop to its connectors directly.
// Lighting a node lights everything reachable upstream and downstream of it, so a skill two agents share lights both
// agents' connectors.
import type { GraphTopology } from './loop-control'
import type { WbAgent, WbConnector, WbModel, WbProvider } from './workbench-catalog'

export const ATLAS_COLUMNS = [
  { id: 'harness', label: 'Harnesses', note: 'what runs the steps' },
  { id: 'loop', label: 'Loops', note: 'graphs read' },
  { id: 'skill', label: 'Skills', note: 'of the agents a step runs as' },
  { id: 'connector', label: 'Connectors', note: 'bound to those agents' },
] as const
export type AtlasColumn = (typeof ATLAS_COLUMNS)[number]['id']

export interface AtlasNode { id: string; col: AtlasColumn; label: string; detail: string; href: string | null; degree: number; x: number; y: number }
export interface AtlasEdge { id: string; from: string; to: string; via: string[]; path: string }
export interface FlowAtlas {
  nodes: AtlasNode[]; edges: AtlasEdge[]; width: number; height: number
  /** Each column's empty-state reason (null when it has nodes), and how many nodes it left out past the cap. */
  empty: Record<AtlasColumn, string | null>; hidden: Record<AtlasColumn, number>
}
export interface AtlasInput {
  topologies: readonly GraphTopology[]
  /** Why no topology could be read, when none was. */
  graphsNote?: string | null
  workbench: { agents: readonly WbAgent[] | null; models: readonly WbModel[] | null; providers: readonly WbProvider[] | null; connectors: readonly WbConnector[] | null; note: string | null }
}

export const COL_W = 250
export const ROW_H = 34
export const NODE_W = 178
export const COLUMN_MAX = 18
const TOP = 30

const SCRIPTED = new Set(['script', 'diamond', 'ask', 'deliver', 'abort'])

/** The harness a topology node runs on: its id, label and detail. */
export function harnessOf(n: GraphTopology['nodes'][number], w: AtlasInput['workbench']): { id: string; label: string; detail: string } {
  if (n.engine) return { id: `h:engine:${n.engine}`, label: `${n.engine.replace('_', ' ')} engine`, detail: 'a deterministic judge engine in loop-engine' }
  const agent = n.agent ? w.agents?.find((a) => a.agent_id === n.agent) ?? null : null
  const model = n.model ?? agent?.primary_model ?? null
  if (model) {
    const m = w.models?.find((x) => x.model_id === model)
    const p = m ? w.providers?.find((x) => x.provider_id === m.provider_id) : undefined
    if (p) return { id: `h:provider:${p.provider_id}`, label: p.kind === 'acpx_harness' ? `${p.display_name} (acpx)` : p.display_name, detail: `${p.kind} provider of ${model}` }
    return { id: `h:model:${model}`, label: model, detail: n.model ? 'the model the step names' : `${n.agent}'s primary model` }
  }
  if (n.agent) return { id: `h:agent:${n.agent}`, label: `as ${n.agent}`, detail: agent ? `${n.agent} has no primary model` : `${n.agent}'s model could not be read` }
  if (SCRIPTED.has(n.kind)) return { id: 'h:loop-engine', label: 'loop-engine', detail: 'runs scripts, branches, asks, deliveries and aborts itself' }
  return { id: 'h:default', label: 'loop-engine default runner', detail: 'a worker or judge that names no model, agent or engine' }
}

/** The atlas: nodes per column (busiest first, at most COLUMN_MAX), the edges between them, laid out left to right. */
export function buildFlowAtlas(input: AtlasInput): FlowAtlas {
  const w = input.workbench
  const nodes = new Map<string, Omit<AtlasNode, 'x' | 'y'>>()
  const edges = new Map<string, { from: string; to: string; via: Set<string> }>()
  const node = (id: string, col: AtlasColumn, label: string, detail: string, href: string | null) => { if (!nodes.has(id)) nodes.set(id, { id, col, label, detail, href, degree: 0 }) }
  const edge = (from: string, to: string, via: string) => {
    const k = `${from}>${to}`
    if (!edges.has(k)) edges.set(k, { from, to, via: new Set() })
    edges.get(k)!.via.add(via)
  }
  for (const t of input.topologies) {
    const loop = `l:${t.name}`
    node(loop, 'loop', t.id, `${t.nodes.length} steps · entry ${t.entry}`, `/runs?view=graph&graph=${encodeURIComponent(t.name)}`)
    for (const n of t.nodes) {
      const h = harnessOf(n, w)
      node(h.id, 'harness', h.label, h.detail, null)
      edge(h.id, loop, n.id)
      const agent = n.agent ? w.agents?.find((a) => a.agent_id === n.agent) : undefined
      if (!agent) continue
      const conns = (agent.connector_ids ?? []).map((id) => ({ id, c: w.connectors?.find((x) => x.id === id) }))
      for (const c of conns) node(`c:${c.id}`, 'connector', c.c?.name ?? c.id, c.c ? `${c.c.kind} · ${c.c.access_mode.replace(/_/g, ' ')}` : 'bound, not in the connector list read', '/connect')
      for (const s of agent.skills) {
        node(`s:${s}`, 'skill', s, `a skill of ${agent.agent_id}`, `/agents?agent=${encodeURIComponent(agent.agent_id)}&tab=skills`)
        edge(loop, `s:${s}`, agent.agent_id)
        for (const c of conns) edge(`s:${s}`, `c:${c.id}`, agent.agent_id)
      }
      if (!agent.skills.length) for (const c of conns) edge(loop, `c:${c.id}`, agent.agent_id)
    }
  }
  for (const e of edges.values()) { nodes.get(e.from)!.degree++; nodes.get(e.to)!.degree++ }

  const placed: AtlasNode[] = []
  const hidden = { harness: 0, loop: 0, skill: 0, connector: 0 } as Record<AtlasColumn, number>
  let rows = 1
  ATLAS_COLUMNS.forEach((c, ci) => {
    const mine = [...nodes.values()].filter((n) => n.col === c.id).sort((a, b) => b.degree - a.degree || a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
    hidden[c.id] = Math.max(0, mine.length - COLUMN_MAX)
    const kept = mine.slice(0, COLUMN_MAX)
    rows = Math.max(rows, kept.length)
    kept.forEach((n, i) => placed.push({ ...n, x: 12 + ci * COL_W, y: TOP + i * ROW_H }))
  })
  // Centre each column on the tallest one.
  const height = TOP + rows * ROW_H + 8
  for (const c of ATLAS_COLUMNS) {
    const mine = placed.filter((n) => n.col === c.id)
    const shift = ((rows - mine.length) * ROW_H) / 2
    for (const n of mine) n.y += shift
  }
  const at = new Map(placed.map((n) => [n.id, n]))
  const out: AtlasEdge[] = []
  for (const [k, e] of edges) {
    const a = at.get(e.from), b = at.get(e.to)
    if (!a || !b) continue
    const x1 = a.x + NODE_W, y1 = a.y + ROW_H / 2 - 4, x2 = b.x, y2 = b.y + ROW_H / 2 - 4
    const mx = (x1 + x2) / 2
    out.push({ id: k, from: e.from, to: e.to, via: [...e.via].sort(), path: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}` })
  }
  out.sort((a, b) => a.id.localeCompare(b.id))

  const agentsRead = w.agents !== null
  const named = input.topologies.some((t) => t.nodes.some((n) => n.agent))
  const has = (c: AtlasColumn) => placed.some((n) => n.col === c)
  const noTopo = input.graphsNote ?? 'no loop graph topology could be read'
  const empty: Record<AtlasColumn, string | null> = {
    harness: has('harness') ? null : noTopo,
    loop: has('loop') ? null : noTopo,
    skill: has('skill') ? null : !input.topologies.length ? noTopo : !named ? 'no step of these loops runs as a workbench agent' : !agentsRead ? `the workbench agents cannot be read${w.note ? `: ${w.note}` : ''}` : 'the agents these steps run as hold no skill',
    connector: has('connector') ? null : !input.topologies.length ? noTopo : !named ? 'no step of these loops runs as a workbench agent' : !agentsRead ? `the workbench agents cannot be read${w.note ? `: ${w.note}` : ''}` : 'no connector is bound to those agents',
  }
  return { nodes: placed, edges: out, width: 12 + 3 * COL_W + NODE_W + 12, height, empty, hidden }
}

/** Linked brushing: the node, every node upstream and downstream of it, and the edges on the way. */
export function atlasPath(a: Pick<FlowAtlas, 'edges'>, id: string): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set([id]), lit = new Set<string>()
  const walk = (dir: 'down' | 'up') => {
    let frontier = [id]
    const seen = new Set([id])
    while (frontier.length) {
      const next: string[] = []
      for (const at of frontier) for (const e of a.edges) {
        const [from, to] = dir === 'down' ? [e.from, e.to] : [e.to, e.from]
        if (from !== at) continue
        lit.add(e.id); nodes.add(to)
        if (!seen.has(to)) { seen.add(to); next.push(to) }
      }
      frontier = next
    }
  }
  walk('down'); walk('up')
  return { nodes, edges: lit }
}
