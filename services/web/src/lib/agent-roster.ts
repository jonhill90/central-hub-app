// Spec 0071 (ROUTE-AGENTS, XR-H26, XR-T10, XR-HI1, XR-M24): the pure maths behind /agents' roster and
// /agents/[agent]'s stat sheet and sessions list. A loop run's events name its graph ("pr-review-loop/v1"), never an
// agent; a graph's node names the agent it runs as. So an event at a node is that node's agent's (attributeToAgents),
// and a run is one of an agent's sessions when a step at one of its nodes settled (agentSessions). Nothing here reads a
// clock, a file, a database or the network, and nothing is random: an empty input gives an idle answer, never a made-up
// one. Client-safe (no node: import), so the decks replay events through the same functions the page used.
import type { GraphTopology } from './loop-control'
import type { RunStatus, RunStep, RunSummary } from './hub'
import type { HubActivityEvent, AgentScene } from './hub-activity-stream'
import { SEGMENTS, segmentsOf } from './hub-activity-stream'
import type { AgentRole, StarterBlueprint } from './starter-blueprints'

type Graph = Pick<GraphTopology, 'id' | 'name' | 'nodes'>

/** One graph's id and file name and, for each node that runs as an agent, that agent (lower case). */
export interface GraphAgents { id: string; name: string; nodes: Record<string, string> }
/** The graphs' node → agent maps, only the graphs that have one (small enough to hand to a client deck). */
export function graphAgents(graphs: readonly Graph[]): GraphAgents[] {
  return graphs.map((g) => ({ id: g.id, name: g.name, nodes: Object.fromEntries(g.nodes.filter((n) => n.agent).map((n) => [n.id, n.agent!.toLowerCase()])) }))
    .filter((g) => Object.keys(g.nodes).length)
}

/** A run's graph_id is this graph's, by id or by file name (harness-visuals.ts' runIsOf, restated for the client). */
const isOf = (graphId: string, g: Pick<GraphAgents, 'id' | 'name'>) => graphId === g.id || `${graphId.replace(/\/v[0-9]{1,3}$/, '')}.json` === g.name
/** The agent a run's node runs as, or null. */
export function nodeAgent(map: readonly GraphAgents[], graphId: string, node: string | null): string | null {
  if (!node) return null
  for (const g of map) if (isOf(graphId, g) && g.nodes[node]) return g.nodes[node]
  return null
}
/** The loops (graph file names without .json) with a node that runs as `agent`, and how many such nodes. */
export function agentLoops(map: readonly GraphAgents[], agent: string): { loops: string[]; nodes: number } {
  const low = agent.toLowerCase()
  const mine = map.filter((g) => Object.values(g.nodes).includes(low))
  return { loops: mine.map((g) => g.name.replace(/\.json$/, '')), nodes: mine.reduce((n, g) => n + Object.values(g.nodes).filter((a) => a === low).length, 0) }
}

const RUN_SOURCES = new Set(['loop.run_steps', 'loop.run_events'])
/** Each loop event at a node that runs as an agent, re-attributed to that agent (its id, label and the rest kept); every
 *  other event as it was. A person's answer (agent "owner") stays the person's. */
export function attributeToAgents(events: readonly HubActivityEvent[], map: readonly GraphAgents[]): HubActivityEvent[] {
  return events.map((e) => {
    if (!RUN_SOURCES.has(e.source) || e.agent === 'owner') return e
    const who = nodeAgent(map, e.agent, e.nodeId)
    return who ? { ...e, agent: who, peer: e.peer } : e
  })
}

/** The runs `agent` took part in, as the events say: a step at one of its nodes settled. */
export function runsOfAgent(events: readonly HubActivityEvent[], agent: string, map: readonly GraphAgents[]): Set<string> {
  const low = agent.toLowerCase()
  const ids = new Set<string>()
  for (const e of events) if (e.runId && RUN_SOURCES.has(e.source) && nodeAgent(map, e.agent, e.nodeId) === low) ids.add(e.runId)
  return ids
}

/** The events that are `agent`'s: its own (by id, or a hand-off to it), its nodes' steps and events, and the run-level
 *  rows (loop.runs) of the runs it took part in. */
export function agentActivity(events: readonly HubActivityEvent[], agent: string, map: readonly GraphAgents[]): HubActivityEvent[] {
  const low = agent.toLowerCase()
  const runs = runsOfAgent(events, agent, map)
  return attributeToAgents(events, map).filter((e) => e.agent.toLowerCase() === low || e.peer?.toLowerCase() === low || (e.source === 'loop.runs' && !!e.runId && runs.has(e.runId)))
}

// --- XR-M24: the sessions list ------------------------------------------------------------------------------------------

/** One of an agent's sessions: a run whose step at one of its nodes settled. */
export interface AgentSession {
  runId: string; graphId: string; status: RunStatus | string
  /** The agent's newest node in the run, the round and its verdict (null: the node gives none, a worker's). */
  node: string; round: number; verdict: string | null; at: string
  /** Delivered with a receipt. */
  verified: boolean; href: string
}
export const SESSIONS_MAX = 8
const runHref = (id: string) => `/runs/${encodeURIComponent(id)}`
const newer = (a: string, b: string) => (a > b ? -1 : a < b ? 1 : 0)

/** From the runs read and the steps read of some of them: every run in which a step at one of the agent's nodes settled,
 *  newest first, at most `max`. A run whose steps were not read, or that never reached the agent's nodes, is no session. */
export function agentSessions(agent: string, runs: readonly RunSummary[], steps: Readonly<Record<string, readonly RunStep[] | null | undefined>>, map: readonly GraphAgents[], max = SESSIONS_MAX): AgentSession[] {
  const low = agent.toLowerCase()
  const out: AgentSession[] = []
  for (const run of runs) {
    const mine = (steps[run.run_id] ?? []).filter((s) => nodeAgent(map, run.graph_id, s.node_id) === low && s.status !== 'pending' && s.status !== 'running')
    if (!mine.length) continue
    const s = [...mine].sort((a, b) => b.step_index - a.step_index || b.round_num - a.round_num)[0]
    out.push({ runId: run.run_id, graphId: run.graph_id, status: run.status, node: s.node_id, round: s.round_num, verdict: s.verdict, at: run.updated_at,
      verified: run.status === 'DELIVERED' && !!run.receipt_sha256, href: runHref(run.run_id) })
  }
  return out.sort((a, b) => newer(a.at, b.at) || (a.runId < b.runId ? -1 : 1)).slice(0, max)
}

/** The sessions as the live events have them: the page's rows, each run's status brought up to its newest loop.runs
 *  event, and any run the events show reaching one of the agent's nodes added (newest first). */
export function liveSessions(base: readonly AgentSession[], events: readonly HubActivityEvent[], agent: string, map: readonly GraphAgents[], max = SESSIONS_MAX): AgentSession[] {
  const low = agent.toLowerCase()
  const rows = new Map(base.map((s) => [s.runId, { ...s }]))
  const byTime = [...events].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  for (const e of byTime) {
    if (!e.runId || !RUN_SOURCES.has(e.source) || e.kind !== 'step_completed' || nodeAgent(map, e.agent, e.nodeId) !== low) continue
    const prev = rows.get(e.runId)
    if (prev && prev.at > e.at && prev.node) continue
    rows.set(e.runId, { runId: e.runId, graphId: e.agent, status: prev?.status ?? e.status ?? 'RUNNING', node: e.nodeId!, round: prev?.round ?? 1, verdict: e.verdict,
      at: prev && prev.at > e.at ? prev.at : e.at, verified: prev?.verified ?? false, href: runHref(e.runId) })
  }
  for (const e of byTime) {
    const row = e.source === 'loop.runs' && e.runId ? rows.get(e.runId) : undefined
    if (!row || !e.status) continue
    row.status = e.status
    row.verified = e.status === 'DELIVERED' && !!e.sha256 ? true : row.verified && e.status === 'DELIVERED'
    if (e.at > row.at) row.at = e.at
  }
  return [...rows.values()].sort((a, b) => newer(a.at, b.at) || (a.runId < b.runId ? -1 : 1)).slice(0, max)
}

// --- XR-T10 / XR-HI1: the I1 stat sheet ---------------------------------------------------------------------------------

/** What the sheet, the loop graphs and the workbench say of an agent, for its I1 stat sheet. */
export interface SheetStats {
  skills: number; tools: number
  /** The loops with a node that runs as it, of all the loop graphs. */
  loops: number; loopsTotal: number
  /** The authority (ceiling) fields its sheet states, of those it has, and the actions that need a person first. */
  ceilingKnown: number; ceilingTotal: number; approvalGates: number
  /** Its workbench box (runtime/target), or null when no workbench agent of its id has one. */
  box: string | null
  /** The rules in one line each (the sheet's sandbox, write and approval fields), for the summary under the heading. */
  rules: string[]
}
export type I1Key = 'skills' | 'tools' | 'loops' | 'ceiling' | 'box' | 'runs'
export interface I1Row { key: I1Key; title: string; meaning: string; filled: number; known: boolean; value: string
  /** The replayed events touched this row (its loops ran, its box worked, its runs settled): it pulses. */
  lit: boolean }
export const I1_CAP = 10
/** The six rows of I1 (heading, one-line meaning, 20 squares), from the sheet and the live events: skills and tools
 *  against a cap of ten, loops of all the graphs, the ceiling's stated fields, the box (a workbench agent's) and the runs
 *  it took part in, delivered with a receipt. A row with nothing to count fills no square and says why. */
export function i1Rows(s: SheetStats, events: readonly HubActivityEvent[], agent: string, map: readonly GraphAgents[], runsKnown = true): I1Row[] {
  const low = agent.toLowerCase()
  const mine = agentActivity(events, agent, map)
  const runIds = runsOfAgent(events, agent, map)
  const verified = new Set(events.filter((e) => e.source === 'loop.runs' && e.kind === 'run_completed' && e.status === 'DELIVERED' && e.sha256 && e.runId && runIds.has(e.runId)).map((e) => e.runId)).size
  const stepped = events.some((e) => e.kind === 'step_completed' && RUN_SOURCES.has(e.source) && nodeAgent(map, e.agent, e.nodeId) === low)
  const boxed = mine.some((e) => e.source === 'loop.box_events' || e.source === 'loop.box_executions')
  const runsRow: I1Row = !runsKnown ? { key: 'runs', title: 'Runs', meaning: 'loop runs it took part in, delivered with a receipt', filled: 0, known: false, value: 'Unavailable', lit: false }
    : runIds.size === 0 ? { key: 'runs', title: 'Runs', meaning: 'loop runs it took part in, delivered with a receipt', filled: 0, known: false, value: 'no runs yet', lit: false }
    : { key: 'runs', title: 'Runs', meaning: 'loop runs it took part in, delivered with a receipt', filled: segmentsOf(verified / runIds.size), known: true, value: `${verified}/${runIds.size}`, lit: true }
  return [
    { key: 'skills', title: 'Skills', meaning: 'methods and skills its sheet lists', filled: segmentsOf(s.skills / I1_CAP), known: true, value: `${s.skills}`, lit: false },
    { key: 'tools', title: 'Tools', meaning: 'tools its sheet equips it with', filled: segmentsOf(s.tools / I1_CAP), known: true, value: `${s.tools}`, lit: false },
    { key: 'loops', title: 'Loops', meaning: 'loop graphs with a node that runs as it', filled: segmentsOf(s.loopsTotal ? s.loops / s.loopsTotal : 0), known: s.loopsTotal > 0, value: `${s.loops}/${s.loopsTotal}`, lit: stepped },
    { key: 'ceiling', title: 'Ceiling', meaning: 'authority fields its sheet states: what it may read, write and reach', filled: segmentsOf(s.ceilingTotal ? s.ceilingKnown / s.ceilingTotal : 0), known: s.ceilingTotal > 0, value: `${s.ceilingKnown}/${s.ceilingTotal}`, lit: false },
    s.box ? { key: 'box', title: 'Box', meaning: 'the container its workbench entry runs in', filled: SEGMENTS, known: true, value: s.box, lit: boxed }
      : { key: 'box', title: 'Box', meaning: 'the container its workbench entry runs in', filled: 0, known: false, value: 'no box', lit: boxed },
    runsRow,
  ]
}

// --- ROUTE-AGENTS: the roster ---------------------------------------------------------------------------------------

export type RosterKind = 'sheet' | 'workbench' | 'blueprint'
/** One card of /agents' roster: an agent sheet, a workbench agent, or a starter blueprint not yet activated (a ghost). */
export interface RosterCard {
  id: string; name: string; handle: string; role: AgentRole; kind: RosterKind; purpose: string
  model: string | null; box: string | null; skills: string[]; tools: string[]
  /** The loops with a node that runs as it. */
  loops: number
  /** Its own page: the sheet's /agents/[agent], the studio's entry, or the new-agent form for a blueprint. */
  href: string
}
/** What the roster is built from, each already read on the server. */
export interface RosterInput {
  sheets: readonly { id: string; name: string; purpose: string; model: string | null; skills: string[]; tools: string[] }[]
  workbench: readonly { agent_id: string; display_name: string; handle: string; role: string; primary_model: string | null; box_runtime: string; box_target: string; skills: string[]; tools: string[] }[]
  blueprints: readonly StarterBlueprint[]
  map: readonly GraphAgents[]
  roleOf: (...words: string[]) => AgentRole
}
/** A sheet's list item as a short chip name: `name: git, version: 2` is `git`; the rest as it is, if short. */
export function chipName(item: string): string | null {
  const m = /(?:^|,\s*)(?:name|ref|id):\s*([^,]+)/.exec(item)
  const v = (m ? m[1] : item).trim()
  return v && v !== 'unknown' && v.length <= 28 ? v : null
}
/** The roster: every workbench agent (with its sheet's page when one has its id), every sheet with no workbench entry,
 *  then each starter blueprint no agent has taken yet, as a ghost node. */
export function rosterCards(i: RosterInput): RosterCard[] {
  const sheetIds = new Set(i.sheets.map((s) => s.id.toLowerCase()))
  const loops = (id: string) => agentLoops(i.map, id).loops.length
  const cards: RosterCard[] = i.workbench.map((a) => ({
    id: a.agent_id, name: a.display_name || a.agent_id, handle: a.handle || `@${a.agent_id}`, role: i.roleOf(a.role, a.agent_id), kind: 'workbench' as const, purpose: '',
    model: a.primary_model, box: `${a.box_runtime}/${a.box_target}`, skills: a.skills, tools: a.tools, loops: loops(a.agent_id),
    href: sheetIds.has(a.agent_id.toLowerCase()) ? `/agents/${encodeURIComponent(a.agent_id)}` : `/agents?agent=${encodeURIComponent(a.agent_id)}`,
  }))
  const taken = new Set(cards.map((c) => c.id.toLowerCase()))
  for (const s of i.sheets) {
    const wb = cards.find((c) => c.id.toLowerCase() === s.id.toLowerCase())
    if (wb) { if (!wb.purpose) wb.purpose = s.purpose; continue }
    cards.push({ id: s.id, name: s.name, handle: `@${s.id}`, role: i.roleOf(s.id, s.name), kind: 'sheet', purpose: s.purpose, model: s.model, box: null,
      skills: s.skills, tools: s.tools, loops: loops(s.id), href: `/agents/${encodeURIComponent(s.id)}` })
    taken.add(s.id.toLowerCase())
  }
  for (const b of i.blueprints) {
    if (taken.has(b.id)) continue
    cards.push({ id: b.id, name: b.name, handle: b.handle, role: b.role, kind: 'blueprint', purpose: b.summary, model: null, box: null, skills: b.skills, tools: b.tools,
      loops: loops(b.id), href: '/agents?new=1' })
  }
  return cards
}

/** A roster card's state, from its scene: working, waiting on the owner, asleep, or a ghost (a blueprint). */
export type RosterState = 'working' | 'waiting' | 'asleep' | 'ghost'
export const rosterState = (card: Pick<RosterCard, 'kind'>, scene: Pick<AgentScene, 'active' | 'scene'> | null | undefined): RosterState =>
  card.kind === 'blueprint' && !scene?.active ? 'ghost' : !scene?.active ? 'asleep' : scene.scene === 'escalation' ? 'waiting' : 'working'

/** XR-H26: where the agent cursor lands: the freshest active scene among `ids`, else null (parked). */
export function cursorTarget(scenes: readonly AgentScene[], ids: readonly string[]): AgentScene | null {
  const set = new Set(ids.map((x) => x.toLowerCase()))
  return scenes.filter((s) => s.active && set.has(s.agent.toLowerCase())).sort((a, b) => newer(a.at ?? '', b.at ?? ''))[0] ?? null
}

// --- design spec fnv1a-7e19f85e 6A: /agents' master-detail roster -------------------------------------------------------

/** One row of the compact roster: a workbench agent, an agent sheet, or both under one id. */
export interface RosterEntry {
  id: string; name: string; purpose: string; status: string | null; model: string | null
  tools: string[]; skills: string[]; connectors: string[]
  /** It has a catalog sheet, so /agents/<id> opens. */
  sheet: boolean
  /** It is a row in loop-engine's workbench. */
  workbench: boolean
}
export interface SheetEntryInput { id: string; name: string; purpose: string; model?: string | null; skills?: string[]; tools?: string[] }
export interface WorkbenchEntryInput {
  agent_id: string; display_name: string; role: string; status: string; primary_model: string | null
  tools: string[]; skills: string[]; connector_ids?: string[]
}

/** The workbench agents (what loop-engine runs) and the sheets (what each is meant to be), one entry per id, sorted by
 *  name; the workbench's values win where both name one, and a sheet fills what the workbench leaves empty. */
export function rosterEntries(workbench: readonly WorkbenchEntryInput[] | null, sheets: readonly SheetEntryInput[]): RosterEntry[] {
  const out = new Map<string, RosterEntry>()
  for (const s of sheets) {
    out.set(s.id.toLowerCase(), { id: s.id, name: s.name, purpose: s.purpose, status: null, model: s.model ?? null, tools: s.tools ?? [], skills: s.skills ?? [], connectors: [], sheet: true, workbench: false })
  }
  for (const a of workbench ?? []) {
    const k = a.agent_id.toLowerCase(), had = out.get(k)
    out.set(k, {
      id: a.agent_id, name: a.display_name || had?.name || a.agent_id, purpose: a.role || had?.purpose || '', status: a.status,
      model: a.primary_model ?? had?.model ?? null, tools: a.tools.length ? a.tools : had?.tools ?? [], skills: a.skills.length ? a.skills : had?.skills ?? [],
      connectors: a.connector_ids ?? [], sheet: Boolean(had?.sheet), workbench: true,
    })
  }
  return [...out.values()].sort((x, y) => x.name.localeCompare(y.name) || x.id.localeCompare(y.id))
}

/** The runs of the loops with a step that runs as `agent` (a graph's node map), newest first as they were read. */
export function agentRuns<R extends Pick<RunSummary, 'graph_id'>>(runs: readonly R[] | null, map: readonly GraphAgents[], agent: string): R[] {
  const low = agent.toLowerCase()
  const mine = map.filter((g) => Object.values(g.nodes).includes(low))
  if (!mine.length || !runs) return []
  return runs.filter((r) => mine.some((g) => isOf(r.graph_id, g)))
}
