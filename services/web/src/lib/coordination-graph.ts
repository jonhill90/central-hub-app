// The Agent Coordination & Capability Graph on /agents (spec 0043, after arXiv:2608.21156v2 section 4.3, fig. 7 and
// section 6.2): the workbench's agents, what each may use and where each runs, and the handoffs and collaborations
// between them that the /work board records. Pure and deterministic: the same input always gives the same picture.
// Nothing here reads or calls anything, so the client component imports it; the page reads the data on the server.
//
// Lanes, left to right: Agents, then Capabilities (the skills each pins, the hub-mcp and worker tools it is granted, and
// the connectors saved in the workbench), then Runtime (the models each names and the boxes it runs in, then the models'
// providers). An edge between two agents is drawn on the Agents lane's left as an arc; every other edge runs left to
// right as a cubic curve. Only workbench agents are drawn: a task naming anyone else is counted, never drawn.
// Spec 0046: an agent's bound connectors (its connector_ids) are real edges, Agent -> Connector `bound`; a connector no
// agent is bound to is drawn unlinked, and an id no longer saved is a warning node.
import type { WbAgent, WbConnector, WbModel, WbProvider, WorkbenchView } from './workbench-catalog'
import type { WorkEvent, WorkTask } from './work-board-catalog'

export type CgLane = 'agents' | 'capabilities' | 'runtime'
export type CgKind = 'agent' | 'skill' | 'tool' | 'connector' | 'model' | 'box' | 'provider'
/** Between agents: a handoff event, a dependency between their tasks, a task one is assigned and another claimed, a
 *  task one created for another. From an agent: a capability it uses, a model it names, the box it runs in. */
export type CgEdgeKind = 'handoff' | 'depends' | 'claim' | 'delegates' | 'uses' | 'bound' | 'primary' | 'fallback' | 'box' | 'served_by'
export const AGENT_EDGE_KINDS: readonly CgEdgeKind[] = ['handoff', 'depends', 'claim', 'delegates']

export interface CgNode {
  id: string; kind: CgKind; lane: CgLane; label: string; sub: string
  /** The full text a truncated label stands for. */
  title: string
  /** The agents that use it (for an agent node: itself). */
  agents: string[]
  /** A skill outside the pinned catalog, a model or provider not in the workbench or switched off. */
  warn: boolean
}
export interface CgEdge { id: string; from: string; to: string; kinds: CgEdgeKind[]; tasks: string[]; label: string }
export interface CgCounts {
  agents: number; skills: number; tools: number; connectors: number; models: number; providers: number; boxes: number
  /** Spec 0046: the Agent -> Connector bindings drawn. */
  bindings: number
  capabilities: number; runtime: number; agentEdges: number; handoffs: number
  tasksRead: number; openTasks: number
  /** Actors on a task or handoff that are not workbench agents (people, 'owner'): counted, never drawn. */
  outsideActors: string[]
}
export interface CgLaneInfo { id: CgLane; label: string; count: number }
export interface CoordinationGraph { nodes: CgNode[]; edges: CgEdge[]; lanes: CgLaneInfo[]; counts: CgCounts }

export interface CoordinationInput {
  agents: readonly WbAgent[] | null
  models?: readonly WbModel[] | null
  providers?: readonly WbProvider[] | null
  connectors?: readonly WbConnector[] | null
  tasks?: readonly WorkTask[] | null
  events?: readonly WorkEvent[] | null
  /** Whether a skill slug is in the pinned catalog (workbench-catalog's isPinnedSkill). */
  isPinned?: (slug: string) => boolean
}

/** What /agents read of the /work board on the server: the tasks (null with `note` saying why), and the handoff events
 *  of the `eventsFrom` most recently changed tasks an agent holds or is assigned. */
export interface CoordinationWork { tasks: WorkTask[] | null; events: WorkEvent[]; eventsFrom: number; note: string | null }
/** The most task timelines /agents reads for handoffs on one request. */
export const HANDOFF_READS = 12

const LANE_LABELS: Record<CgLane, string> = { agents: 'Agents', capabilities: 'Capabilities', runtime: 'Runtime' }
const KIND_LANE: Record<CgKind, CgLane> = { agent: 'agents', skill: 'capabilities', tool: 'capabilities', connector: 'capabilities', model: 'runtime', box: 'runtime', provider: 'runtime' }
const KIND_ORDER: CgKind[] = ['agent', 'skill', 'tool', 'connector', 'model', 'box', 'provider']
const EDGE_LABELS: Record<CgEdgeKind, string> = {
  handoff: 'handed off', depends: 'unblocks', claim: 'claimed for', delegates: 'created for', uses: 'uses', bound: 'bound connector', primary: 'primary model',
  fallback: 'fallback model', box: 'runs in', served_by: 'served by',
}
export const CLOSED = new Set(['done', 'cancelled'])

export const nodeId = (kind: CgKind, key: string) => `${kind}:${key}`
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The tasks an agent holds or is assigned that are not done or cancelled, most recently changed first. */
export function activeTasks(tasks: readonly WorkTask[] | null | undefined, agentId: string): WorkTask[] {
  return (tasks ?? []).filter((t) => !CLOSED.has(t.status) && (t.assignee_agent_id === agentId || t.claimed_by === agentId))
    .sort((a, b) => cmp(b.updated_at, a.updated_at) || cmp(a.id, b.id))
}

export function buildCoordinationGraph(input: CoordinationInput): CoordinationGraph {
  const agents = [...(input.agents ?? [])].sort((a, b) => cmp(a.agent_id, b.agent_id))
  const isAgent = new Set(agents.map((a) => a.agent_id))
  const pinned = input.isPinned ?? (() => true)
  const modelOf = new Map((input.models ?? []).map((m) => [m.model_id, m]))
  const providerOf = new Map((input.providers ?? []).map((p) => [p.provider_id, p]))
  const nodes = new Map<string, CgNode>()
  const edges = new Map<string, CgEdge>()
  const outside = new Set<string>()

  const node = (kind: CgKind, key: string, label: string, sub: string, warn = false, title = label): CgNode => {
    const id = nodeId(kind, key)
    let n = nodes.get(id)
    if (!n) { n = { id, kind, lane: KIND_LANE[kind], label, sub, title, agents: [], warn }; nodes.set(id, n) }
    return n
  }
  const use = (n: CgNode, agentId: string) => { if (!n.agents.includes(agentId)) n.agents.push(agentId) }
  const edge = (from: string, to: string, kind: CgEdgeKind, task?: string) => {
    if (from === to) return
    const id = `${from}>${to}`
    let e = edges.get(id)
    if (!e) { e = { id, from, to, kinds: [], tasks: [], label: '' }; edges.set(id, e) }
    if (!e.kinds.includes(kind)) e.kinds.push(kind)
    if (task && !e.tasks.includes(task)) e.tasks.push(task)
  }

  for (const a of agents) {
    const me = node('agent', a.agent_id, a.display_name || a.agent_id, `${a.handle} · ${a.status}`, false, `${a.display_name} (${a.handle}, ${a.agent_id})`)
    use(me, a.agent_id)
    for (const s of a.skills) {
      const ok = pinned(s)
      const n = node('skill', s, s, ok ? 'skill · pinned' : 'skill · unverified slug', !ok, ok ? `Skill ${s}, at the pinned commit` : `Skill ${s}: not a skill at the pinned commit (unverified)`)
      use(n, a.agent_id); edge(me.id, n.id, 'uses')
    }
    for (const t of a.tools) {
      const n = node('tool', t, t, 'tool', false, `Tool ${t}`)
      use(n, a.agent_id); edge(me.id, n.id, 'uses')
    }
    for (const [which, modelId] of [['primary', a.primary_model], ['fallback', a.fallback_model]] as const) {
      if (!modelId) continue
      const m = modelOf.get(modelId)
      const sub = !input.models ? 'model' : !m ? 'model · not in the workbench' : m.enabled ? `model · ${m.provider_id}` : 'model · switched off'
      const n = node('model', modelId, modelId, sub, Boolean(input.models) && (!m || !m.enabled), `Model ${modelId}`)
      use(n, a.agent_id); edge(me.id, n.id, which)
      if (m) {
        const p = providerOf.get(m.provider_id)
        const psub = !input.providers ? 'provider' : !p ? 'provider · not saved' : p.enabled ? `provider · ${p.kind}` : 'provider · switched off'
        const pn = node('provider', m.provider_id, p?.display_name ?? m.provider_id, psub, Boolean(input.providers) && (!p || !p.enabled), `Provider ${p?.display_name ?? m.provider_id} (${m.provider_id})`)
        use(pn, a.agent_id); edge(n.id, pn.id, 'served_by')
      }
    }
    if (a.box_runtime !== 'none') {
      const n = node('box', `${a.box_target}/${a.box_runtime}`, a.box_target, `box · ${a.box_runtime}`, false, `Box target ${a.box_target}, runtime ${a.box_runtime}`)
      use(n, a.agent_id); edge(me.id, n.id, 'box')
    }
  }
  const connectorOf = new Map((input.connectors ?? []).map((c) => [c.id, c]))
  for (const c of [...(input.connectors ?? [])].sort((x, y) => cmp(x.id, y.id))) {
    node('connector', c.id, c.name || c.id, `connector · ${c.enabled ? c.status.replace('_', ' ') : 'switched off'}`, !c.enabled, `Connector ${c.name} (${c.id}, ${c.kind})`)
  }
  // Spec 0046: the bindings, after every saved connector has its node, so an agent's edge lands on the saved one.
  for (const a of agents) {
    for (const id of a.connector_ids ?? []) {
      const c = connectorOf.get(id)
      const n = c ? node('connector', id, c.name || id, '', !c.enabled)
        : node('connector', id, id, input.connectors ? 'connector · not saved' : 'connector', Boolean(input.connectors), `Connector ${id}: bound, but not saved on /connect`)
      use(n, a.agent_id); edge(nodeId('agent', a.agent_id), n.id, 'bound')
    }
  }

  // Between agents, from the board: only workbench agents are drawn; anyone else is counted.
  const agentOrOutside = (who: string | null) => {
    if (!who) return null
    if (isAgent.has(who)) return nodeId('agent', who)
    outside.add(who)
    return null
  }
  const tasks = [...(input.tasks ?? [])].sort((a, b) => cmp(a.id, b.id))
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const holder = (t: WorkTask) => agentOrOutside(t.assignee_agent_id) ?? agentOrOutside(t.claimed_by)
  for (const t of tasks) {
    const assignee = agentOrOutside(t.assignee_agent_id)
    const claimer = agentOrOutside(t.claimed_by)
    if (assignee && claimer) edge(assignee, claimer, 'claim', t.id)
    if (assignee && isAgent.has(t.created_by)) edge(nodeId('agent', t.created_by), assignee, 'delegates', t.id)
    const mine = holder(t)
    for (const d of t.depends_on) {
      const dep = byId.get(d)
      const theirs = dep ? holder(dep) : null
      if (mine && theirs) edge(theirs, mine, 'depends', t.id)
    }
  }
  for (const e of [...(input.events ?? [])].sort((a, b) => cmp(a.task_id, b.task_id) || a.seq - b.seq)) {
    if (e.kind !== 'handoff') continue
    const from = agentOrOutside(e.from_agent)
    const to = agentOrOutside(e.to_agent)
    if (from && to) edge(from, to, 'handoff', e.task_id)
  }

  const sortedNodes = [...nodes.values()].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || cmp(a.id, b.id))
  for (const n of sortedNodes) n.agents.sort(cmp)
  const sortedEdges = [...edges.values()].sort((a, b) => cmp(a.id, b.id)).map((e) => ({ ...e, kinds: [...e.kinds].sort((x, y) => cmp(x, y)), label: [...e.kinds].sort((x, y) => cmp(x, y)).map((k) => EDGE_LABELS[k]).join(' · ') }))
  const count = (k: CgKind) => sortedNodes.filter((n) => n.kind === k).length
  const agentEdges = sortedEdges.filter((e) => e.kinds.some((k) => AGENT_EDGE_KINDS.includes(k)))
  const counts: CgCounts = {
    agents: count('agent'), skills: count('skill'), tools: count('tool'), connectors: count('connector'), models: count('model'), providers: count('provider'), boxes: count('box'),
    bindings: sortedEdges.filter((e) => e.kinds.includes('bound')).length,
    capabilities: count('skill') + count('tool') + count('connector'), runtime: count('model') + count('provider') + count('box'),
    agentEdges: agentEdges.length, handoffs: agentEdges.filter((e) => e.kinds.includes('handoff')).length,
    tasksRead: tasks.length, openTasks: tasks.filter((t) => !CLOSED.has(t.status)).length, outsideActors: [...outside].sort(cmp),
  }
  const lanes: CgLaneInfo[] = (['agents', 'capabilities', 'runtime'] as const).map((id) => ({ id, label: LANE_LABELS[id], count: id === 'agents' ? counts.agents : id === 'capabilities' ? counts.capabilities : counts.runtime }))
  return { nodes: sortedNodes, edges: sortedEdges, lanes, counts }
}

/** Why the graph has no live agents, or what of the board could not be read: honest notes, never sample data. */
export function graphNotes(view: WorkbenchView, agents: readonly WbAgent[], work: CoordinationWork | undefined, g: CoordinationGraph): string[] {
  const notes: string[] = []
  const live = view.state === 'on' && view.agents !== null
  if (view.state === 'off') notes.push('Workbench agents unavailable: loop control is off (LOOP_ENGINE_API_URL is not set).')
  else if (view.state === 'signed_out') notes.push('Sign in to read the workbench agents.')
  else if (!live) notes.push(`The workbench agents cannot be read: ${view.notes.agents ?? 'loop-engine could not be reached'}.`)
  else if (agents.length === 0) notes.push('No workbench agents yet: create one in Roster & Studio.')
  if (live && view.models === null) notes.push(`Models cannot be read: ${view.notes.models ?? 'unknown reason'}; providers are not drawn.`)
  if (live && view.connectors === null) notes.push(`Connectors cannot be read: ${view.notes.connectors ?? 'unknown reason'}.`)
  if (!work || work.tasks === null) notes.push(`Tasks unavailable: ${work?.note ?? 'the board was not read'}. Handoffs are not drawn.`)
  else if (agents.length > 0 && g.counts.agentEdges === 0) notes.push(`No handoffs on /work yet: ${work.tasks.length ? `none of ${work.tasks.length} task${work.tasks.length === 1 ? '' : 's'} links two workbench agents` : 'the board has no task'}.`)
  if (g.counts.outsideActors.length) notes.push(`On /work but not workbench agents, so not drawn: ${g.counts.outsideActors.join(', ')}.`)
  return notes
}

// --- the filter --------------------------------------------------------------------------------------------------------------

export const CG_FILTERS = [
  { id: 'all', label: 'All' }, { id: 'handoffs', label: 'Agents & Handoffs' }, { id: 'capabilities', label: 'Capabilities' }, { id: 'runtime', label: 'Runtime' },
] as const
export type CgFilter = (typeof CG_FILTERS)[number]['id']
export const cgFilter = (v: unknown): CgFilter => (CG_FILTERS.some((f) => f.id === v) ? v as CgFilter : 'all')

/** The graph a filter shows: the Agents lane always; Capabilities or Runtime alone with the agents' edges into it; the
 *  handoffs only under All and Agents & Handoffs. */
export function filterGraph(g: CoordinationGraph, f: CgFilter): CoordinationGraph {
  const lanes: Record<CgFilter, CgLane[]> = { all: ['agents', 'capabilities', 'runtime'], handoffs: ['agents'], capabilities: ['agents', 'capabilities'], runtime: ['agents', 'runtime'] }
  const keep = new Set(lanes[f])
  const nodes = g.nodes.filter((n) => keep.has(n.lane))
  const ids = new Set(nodes.map((n) => n.id))
  const between = f === 'all' || f === 'handoffs'
  const edges = g.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && (between || !e.kinds.some((k) => AGENT_EDGE_KINDS.includes(k))))
  return { ...g, nodes, edges, lanes: g.lanes.filter((l) => keep.has(l.id)) }
}

/** What a filter's chip counts: its nodes beyond the agents, or for Agents & Handoffs the links between agents. */
export function filterCount(g: CoordinationGraph, f: CgFilter): number {
  return f === 'all' ? g.nodes.length : f === 'handoffs' ? g.counts.agentEdges : f === 'capabilities' ? g.counts.capabilities : g.counts.runtime
}

/** A node and the nodes one edge from it, and those edges: what a selection keeps lit. */
export function neighborhood(g: Pick<CoordinationGraph, 'edges'>, id: string): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set([id])
  const edges = new Set<string>()
  for (const e of g.edges) if (e.from === id || e.to === id) { edges.add(e.id); nodes.add(e.from); nodes.add(e.to) }
  return { nodes, edges }
}

// --- the layout -----------------------------------------------------------------------------------------------------------------

export const CG_NODE_W = 176
export const CG_AGENT_H = 54
export const CG_NODE_H = 40
const COL_GAP = 72
const ROW_GAP = 12
const PAD = 16
const HEAD = 34
const ARC_BASE = 20
const ARC_STEP = 9
const ARC_MAX = 72

export interface CgColumn { lane: CgLane; label: string; x: number; w: number }
export interface CgPlacedNode extends CgNode { x: number; y: number; w: number; h: number; col: number }
export interface CgPlacedEdge extends CgEdge { path: string; between: boolean }
export interface CgLayout { width: number; height: number; columns: CgColumn[]; nodes: CgPlacedNode[]; edges: CgPlacedEdge[] }

const COLUMN_OF: Record<CgKind, number> = { agent: 0, skill: 1, tool: 1, connector: 1, model: 2, box: 2, provider: 3 }
const COLUMN_LABELS = ['Agents', 'Capabilities', 'Runtime · models & boxes', 'Runtime · providers']
const r1 = (n: number) => Math.round(n * 10) / 10

/** The label as it fits in `n` characters, with an ellipsis when cut. */
export const clip = (s: string, n: number) => ([...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s)

/** Where each node and edge of a (filtered) graph is drawn. Columns hold agents, capabilities, models and boxes, then
 *  providers; an empty column is dropped. Agents keep their id order; every other column is ordered by the mean row of
 *  the nodes it is linked from (fewer crossings), then by kind and id, so the picture is stable. */
export function layoutCoordinationGraph(g: Pick<CoordinationGraph, 'nodes' | 'edges'>): CgLayout {
  const cols: CgNode[][] = [[], [], [], []]
  for (const n of g.nodes) cols[COLUMN_OF[n.kind]].push(n)
  const row = new Map<string, number>()
  cols[0].sort((a, b) => cmp(a.id, b.id)).forEach((n, i) => row.set(n.id, i))
  for (let c = 1; c < cols.length; c++) {
    const mean = (n: CgNode) => {
      const from = g.edges.filter((e) => e.to === n.id && row.has(e.from)).map((e) => row.get(e.from)!)
      return from.length ? from.reduce((s, x) => s + x, 0) / from.length : Number.POSITIVE_INFINITY
    }
    const m = new Map(cols[c].map((n) => [n.id, mean(n)]))
    // Unlinked nodes (a connector no agent is bound to) go last, ordered by kind and id.
    cols[c].sort((a, b) => {
      const x = m.get(a.id)!, y = m.get(b.id)!
      if (x !== y && !(x === Infinity && y === Infinity)) return x === Infinity ? 1 : y === Infinity ? -1 : x - y
      return KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || cmp(a.id, b.id)
    })
    cols[c].forEach((n, i) => row.set(n.id, i))
  }
  const used = cols.map((c, i) => ({ c, i })).filter(({ c, i }) => c.length || i === 0)
  const heightOf = (n: CgNode) => (n.kind === 'agent' ? CG_AGENT_H : CG_NODE_H)
  const colH = used.map(({ c }) => c.reduce((s, n) => s + heightOf(n), 0) + Math.max(0, c.length - 1) * ROW_GAP)
  const tallest = Math.max(0, ...colH)

  // Arcs between agents bulge left of the Agents column, by how many rows they span.
  const agentRow = new Map(cols[0].map((n, i) => [n.id, i]))
  const arcs = g.edges.filter((e) => agentRow.has(e.from) && agentRow.has(e.to))
  const bulge = (e: CgEdge) => Math.min(ARC_MAX, ARC_BASE + ARC_STEP * Math.abs(agentRow.get(e.to)! - agentRow.get(e.from)!) + (agentRow.get(e.from)! > agentRow.get(e.to)! ? 6 : 0))
  const left = PAD + (arcs.length ? Math.max(...arcs.map(bulge)) + 6 : 0)

  const columns: CgColumn[] = []
  const placed = new Map<string, CgPlacedNode>()
  used.forEach(({ c, i }, k) => {
    const x = left + k * (CG_NODE_W + COL_GAP)
    columns.push({ lane: i === 0 ? 'agents' : i === 1 ? 'capabilities' : 'runtime', label: COLUMN_LABELS[i], x, w: CG_NODE_W })
    let y = PAD + HEAD + (tallest - colH[k]) / 2
    for (const n of c) {
      const h = heightOf(n)
      placed.set(n.id, { ...n, x, y: r1(y), w: CG_NODE_W, h, col: k })
      y += h + ROW_GAP
    }
  })
  const edges: CgPlacedEdge[] = []
  for (const e of g.edges) {
    const a = placed.get(e.from)
    const b = placed.get(e.to)
    if (!a || !b) continue
    if (a.col === b.col) {
      // Out of an agent a little above its middle, into one a little below, so two opposite arcs never coincide.
      const bx = r1(a.x - bulge(e))
      const y1 = r1(a.y + a.h / 2 - 7)
      const y2 = r1(b.y + b.h / 2 + 7)
      edges.push({ ...e, between: true, path: `M${a.x},${y1} C${bx},${y1} ${bx},${y2} ${r1(b.x - 2)},${y2}` })
    } else {
      const x1 = a.x + a.w
      const x2 = b.x - 2
      const y1 = r1(a.y + a.h / 2)
      const y2 = r1(b.y + b.h / 2)
      const mid = r1((x1 + x2) / 2)
      edges.push({ ...e, between: false, path: `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}` })
    }
  }
  const width = used.length ? left + used.length * CG_NODE_W + (used.length - 1) * COL_GAP + PAD : PAD * 2
  const height = PAD * 2 + HEAD + tallest
  return { width, height, columns, nodes: [...placed.values()], edges }
}
