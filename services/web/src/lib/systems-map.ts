// Spec 0066: the Command Center's Systems × Agents map, its pure half (SystemsAgentsMap.tsx draws it). Six agents on the
// left, the hub's eight systems on the right, and the flows between them:
//   - an agent runs in loop-engine (every node an agent runs as lives in a loop graph);
//   - an agent calls hub-mcp (the agents' harness reads the hub through it);
//   - an agent reaches a system when a loop graph it has a node in calls a tool or delivery bound to that system
//     (TOOL_SYSTEMS below: a check, judge criteria, engine or action name, matched by its words);
//   - and the systems' own wiring (loop-engine writes facts-db, hub-mcp calls loop-engine, ...), fixed by the platform.
// Every count is read: the loop graphs (loop-engine's list or the bundled ones), hub-mcp's tool count, the fact graph's
// facts and the notebook's notes, each null (and shown as unavailable) when it could not be read. The pulses are the
// activity events of this read and the live stream (hub-activity-stream.ts): an event names the system it touched by its
// source, and the agent by its id or the node it ran. With no event the map says it is quiet; nothing is made up.
import type { HubActivityEvent } from './hub-activity-stream'

type GraphLike = { name: string; nodes: readonly { id: string; agent?: string | null; check?: string | null; criteria?: string | null; engine?: string | null; action?: string | null }[] }

export const MAP_AGENTS = ['builder', 'reviewer', 'planner', 'researcher', 'operator', 'synthesizer'] as const
export type MapAgentId = (typeof MAP_AGENTS)[number]
export const MAP_SYSTEMS = ['c1', 'facts-db', 'hub-mcp', 'loop-engine', 'notebook', 'vps', 'openbao', 'github'] as const
export type MapSystemId = (typeof MAP_SYSTEMS)[number]

export const AGENT_LABEL: Record<MapAgentId, string> = { builder: 'Builder', reviewer: 'Reviewer', planner: 'Planner', researcher: 'Researcher', operator: 'Operator', synthesizer: 'Synthesizer' }
export const SYSTEM_LABEL: Record<MapSystemId, string> = {
  c1: 'c1 Cluster', 'facts-db': 'facts-db', 'hub-mcp': 'hub-mcp', 'loop-engine': 'loop-engine', notebook: 'Notebook', vps: 'VPS / Paperclip', openbao: 'OpenBao', github: 'GitHub',
}
export const SYSTEM_HREF: Record<MapSystemId, string> = {
  c1: '/systems', 'facts-db': '/facts', 'hub-mcp': '/connect', 'loop-engine': '/runs', notebook: '/notebook', vps: '/connect/systems', openbao: '/connect/guardrails', github: '/connect/extensions',
}
/** The linked-brushing key (HomeBrush.tsx) a system lights on the page, where one exists. */
export const SYSTEM_BRUSH: Partial<Record<MapSystemId, string>> = { 'facts-db': 'facts', 'loop-engine': 'graphs', 'hub-mcp': 'tools' }

/** A tool or delivery name's words, and the system they bind it to. First match wins. */
export const TOOL_SYSTEMS: readonly [RegExp, MapSystemId][] = [
  [/pull_request|repo_gate|diff|hook_|security_scan/, 'github'],
  [/lane_health|external_gate|deliver_or_park/, 'vps'],
  [/infra|dry_run_rehearsal|live_verify|applied_change|recovery/, 'c1'],
  [/least_privilege|secret|vault/, 'openbao'],
  [/fact|contradiction|ontology|provenance|citation|grounded|evidence/, 'facts-db'],
  [/synthesis|publish_report|settled_context|source_coverage|source_fidelity/, 'notebook'],
  [/task_dag|topology|evolve|saga|eval_passk|graph/, 'loop-engine'],
]
export const toolSystem = (name: string): MapSystemId | null => TOOL_SYSTEMS.find(([re]) => re.test(name))?.[1] ?? null

/** The systems' own wiring: which calls which, and why. */
export const SYSTEM_LINKS: readonly { from: MapSystemId; to: MapSystemId; why: string }[] = [
  { from: 'hub-mcp', to: 'loop-engine', why: 'loop reads and admin-gated control' },
  { from: 'hub-mcp', to: 'facts-db', why: 'fact reads' },
  { from: 'loop-engine', to: 'facts-db', why: 'runtime facts emitter' },
]

export interface MapSystem { id: MapSystemId; label: string; href: string; brush?: string; value: number | null; unit: string; detail: string }
export interface MapAgent { id: MapAgentId; label: string; nodes: number; loops: number }
export interface MapEdge { id: string; from: string; to: string; kind: 'runs' | 'calls' | 'reaches' | 'wires'; weight: number; why: string }
export interface SystemsMapModel {
  agents: MapAgent[]; systems: MapSystem[]; edges: MapEdge[]; graphs: number; source: 'live' | 'bundled'
  /** A node id to the agent it runs as (the first graph's, where two graphs share an id), to name an event's agent. */
  nodeAgents: Record<string, MapAgentId>
}

export interface SystemsMapCounts {
  graphs: number; source: 'live' | 'bundled'; tools: number
  facts: number | null; notes: number | null; notesReason?: string
}

/** The map from the loop graphs and the counts the page read. */
export function systemsMapModel(graphs: readonly GraphLike[], c: SystemsMapCounts): SystemsMapModel {
  const nodes = new Map<MapAgentId, number>(), loops = new Map<MapAgentId, Set<string>>()
  const reach = new Map<string, { weight: number; tools: Set<string> }>()
  const nodeAgents: Record<string, MapAgentId> = {}
  const isAgent = (a: string | null | undefined): a is MapAgentId => !!a && (MAP_AGENTS as readonly string[]).includes(a)
  for (const g of graphs) {
    const inGraph = new Set<MapAgentId>()
    const tools: string[] = []
    for (const n of g.nodes) {
      if (isAgent(n.agent)) { inGraph.add(n.agent); nodes.set(n.agent, (nodes.get(n.agent) ?? 0) + 1); if (!(n.id in nodeAgents)) nodeAgents[n.id] = n.agent }
      for (const t of [n.check, n.criteria, n.engine, n.action]) if (t) tools.push(t)
    }
    for (const a of inGraph) {
      let s = loops.get(a); if (!s) loops.set(a, (s = new Set())); s.add(g.name)
      for (const t of tools) {
        const sys = toolSystem(t)
        if (!sys || sys === 'loop-engine') continue
        const key = `${a}>${sys}`
        const r = reach.get(key) ?? { weight: 0, tools: new Set<string>() }
        r.weight++; r.tools.add(t); reach.set(key, r)
      }
    }
  }
  const agents: MapAgent[] = MAP_AGENTS.map((id) => ({ id, label: AGENT_LABEL[id], nodes: nodes.get(id) ?? 0, loops: loops.get(id)?.size ?? 0 }))
  const edges: MapEdge[] = []
  for (const a of agents) {
    if (!a.loops) continue
    edges.push({ id: `loop-engine>${a.id}`, from: 'loop-engine', to: a.id, kind: 'runs', weight: a.nodes, why: `runs ${a.label}'s ${a.nodes} node${a.nodes === 1 ? '' : 's'} in ${a.loops} loop${a.loops === 1 ? '' : 's'}` })
    edges.push({ id: `${a.id}>hub-mcp`, from: a.id, to: 'hub-mcp', kind: 'calls', weight: 1, why: `${a.label} reads the hub through hub-mcp` })
  }
  for (const [key, r] of [...reach].sort((p, q) => p[0].localeCompare(q[0]))) {
    const [a, sys] = key.split('>')
    edges.push({ id: key, from: a, to: sys, kind: 'reaches', weight: r.weight, why: `via ${[...r.tools].slice(0, 3).join(', ')}${r.tools.size > 3 ? ` and ${r.tools.size - 3} more` : ''}` })
  }
  for (const l of SYSTEM_LINKS) edges.push({ id: `${l.from}>${l.to}`, from: l.from, to: l.to, kind: 'wires', weight: 1, why: l.why })
  const touching = (s: MapSystemId) => new Set(edges.filter((e) => e.to === s && e.kind === 'reaches').map((e) => e.from)).size
  const sys = (id: MapSystemId, value: number | null, unit: string, detail: string): MapSystem => ({ id, label: SYSTEM_LABEL[id], href: SYSTEM_HREF[id], ...(SYSTEM_BRUSH[id] ? { brush: SYSTEM_BRUSH[id] } : {}), value, unit, detail })
  const systems: MapSystem[] = [
    sys('loop-engine', c.graphs, 'loops', c.source === 'live' ? 'loop graphs, live from loop-engine' : 'loop graphs bundled with this build'),
    sys('hub-mcp', c.tools, 'tools', 'what an agent harness can call'),
    sys('facts-db', c.facts, 'facts', c.facts === null ? 'the fact graph cannot be read' : 'in the bi-temporal fact graph'),
    sys('notebook', c.notes, 'notes', c.notes === null ? c.notesReason ?? 'not connected' : 'markdown notes in the vault'),
    sys('github', touching('github'), 'agents', 'open and gate pull requests'),
    sys('c1', touching('c1'), 'agents', 'run infra checks on the cluster'),
    sys('vps', touching('vps'), 'agents', 'use the gated VPS lane'),
    sys('openbao', touching('openbao'), 'agents', 'judge secrets and privilege'),
  ]
  return { agents, systems, edges, graphs: c.graphs, source: c.source, nodeAgents }
}

/** Which system an event touched, by where it was read, or null. */
export function eventSystem(e: Pick<HubActivityEvent, 'source' | 'kind'>): MapSystemId | null {
  if (e.kind === 'notebook_read') return 'notebook'
  if (e.source === 'facts' || e.source === 'loop.runtime_facts') return 'facts-db'
  if (e.source === 'loop.box_executions' || e.source === 'loop.box_events') return 'c1'
  if (e.source.startsWith('loop.')) return 'loop-engine'
  return null
}

/** Which of the six agents acted: its id in the event's agent or peer, else the agent its node runs as in a graph. */
export function eventAgent(e: Pick<HubActivityEvent, 'agent' | 'peer' | 'nodeId'>, nodeAgents: Readonly<Record<string, MapAgentId>> = {}): MapAgentId | null {
  for (const who of [e.agent, e.peer]) {
    const w = (who ?? '').toLowerCase()
    const hit = MAP_AGENTS.find((a) => w === a || w.startsWith(`${a}-`) || w.endsWith(`-${a}`) || w.includes(`:${a}`))
    if (hit) return hit
  }
  return (e.nodeId && Object.hasOwn(nodeAgents, e.nodeId) ? nodeAgents[e.nodeId] : null) ?? null
}

export interface MapPulse { systems: Map<MapSystemId, number>; agents: Map<MapAgentId, number>; edges: Map<string, number>; recent: number; total: number; latest: HubActivityEvent | null }
/** Spec 0066: how long after an event the map still pulses its system (and the agent's edge to it). */
export const PULSE_WINDOW_MS = 15 * 60_000

/** The events of this read, counted onto the map: per system, per agent and per edge (agent to the system it touched).
 *  `recent` counts the ones inside PULSE_WINDOW_MS of `now`; the counts are of every event. */
export function mapPulse(events: readonly HubActivityEvent[], now: number, nodeAgents: Readonly<Record<string, MapAgentId>> = {}): MapPulse {
  const systems = new Map<MapSystemId, number>(), agents = new Map<MapAgentId, number>(), edges = new Map<string, number>()
  let recent = 0, total = 0, latest: HubActivityEvent | null = null
  for (const e of events) {
    const s = eventSystem(e)
    if (!s) continue
    total++
    const t = Date.parse(e.at)
    if (Number.isFinite(t) && now - t <= PULSE_WINDOW_MS && now - t >= -60_000) recent++
    if (!latest || e.at > latest.at) latest = e
    systems.set(s, (systems.get(s) ?? 0) + 1)
    const a = eventAgent(e, nodeAgents)
    if (a) {
      agents.set(a, (agents.get(a) ?? 0) + 1)
      const key = s === 'loop-engine' ? `loop-engine>${a}` : `${a}>${s}`
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  }
  return { systems, agents, edges, recent, total, latest }
}

// --- the drawing's fixed layout (a 660 by 330 viewBox) ------------------------------------------------------------------

export const MAP_W = 660
export const MAP_H = 330
export const NODE_W = 132
export const NODE_H = 34
/** The core services, in the left column; the outside world, in the right; the agents between them. */
export const CORE_SYSTEMS: readonly MapSystemId[] = ['hub-mcp', 'loop-engine', 'facts-db', 'notebook']
export const OUTER_SYSTEMS: readonly MapSystemId[] = ['github', 'c1', 'vps', 'openbao']
/** Each node's box centre. */
export function mapLayout(): Record<string, { x: number; y: number }> {
  const at: Record<string, { x: number; y: number }> = {}
  MAP_AGENTS.forEach((a, i) => { at[a] = { x: 330, y: 30 + i * 54 } })
  CORE_SYSTEMS.forEach((s, i) => { at[s] = { x: 98, y: 45 + i * 80 } })
  OUTER_SYSTEMS.forEach((s, i) => { at[s] = { x: 562, y: 45 + i * 80 } })
  return at
}

/** An edge's path: a cubic curve from the side of its source box facing its target to the facing side of the target's
 *  (4 units short, for the arrowhead); between two boxes in one column it bows out past the column's outer side. */
export function edgePath(a: { x: number; y: number }, b: { x: number; y: number }): string {
  const hw = NODE_W / 2
  if (Math.abs(a.x - b.x) < 1) {
    const left = a.x < MAP_W / 2, x = a.x + (left ? -hw : hw), bow = left ? -Math.min(30, x - 4) : Math.min(30, MAP_W - 4 - x)
    const dir = b.y > a.y ? 1 : -1
    return `M${x} ${a.y + dir * 6} C${x + bow} ${a.y + dir * 6} ${x + bow} ${b.y - dir * 6} ${x + (left ? -4 : 4)} ${b.y - dir * 6}`
  }
  const fwd = b.x > a.x
  const x0 = a.x + (fwd ? hw : -hw), x1 = b.x + (fwd ? -hw - 4 : hw + 4)
  const mid = (x0 + x1) / 2
  return `M${x0} ${a.y} C${mid} ${a.y} ${mid} ${b.y} ${x1} ${b.y}`
}
