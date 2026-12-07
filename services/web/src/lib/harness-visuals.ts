// Spec 0062 (G9: XR-M09, M10, M24, M29, M37, M38, M42): the pure maths behind /harness' loop lab and /agents/[agent]'s
// turn card. Every number comes from a real input: the loop graphs' topologies (loop-engine's own list, or the copy this
// build ships with, bundled-graphs.ts), the steps of runs that actually executed (HubActivityEvents normalized from
// loop.steps), loop-engine's scheduled triggers and one run's steps read on the server. Nothing here reads a clock (a
// caller passes `now`), a file, a database or the network, and nothing is random: the dither is an ordered Bayer matrix,
// the orbit phases come from each ring's index. An empty input gives an empty or idle answer, never a made-up one.
import { isSafeRepoPath, sanitizeDiff } from './diff-sanitize'
import type { EdgeOn, GraphTopology, NodeKind, TopologyEdge } from './loop-control'
import type { RunStep, RunSummary } from './hub'
import type { HubActivityEvent } from './hub-activity-stream'
import type { Schedule } from './schedules'

type Graph = Pick<GraphTopology, 'name' | 'id' | 'entry' | 'nodes' | 'edges' | 'panels'> & { description?: string }

/** A run's graph_id ("pr-review-loop/v1") is this graph's, by id or by its file name (graph-layout.ts' rule). */
export const runIsOf = (graphId: string, g: Pick<Graph, 'id' | 'name'>) => graphId === g.id || `${graphId.replace(/\/v[0-9]{1,3}$/, '')}.json` === g.name
/** A graph's short name: its file name without ".json". */
export const loopName = (g: Pick<Graph, 'name'>) => g.name.replace(/\.json$/, '')

// --- XR-M10: ordered dither (Bayer) ----------------------------------------------------------------------------------

/** The n x n Bayer threshold matrix (n a power of two), values 0..n*n-1, built by the standard recursion. */
export function bayer(n: number): number[][] {
  if (n < 1 || (n & (n - 1)) !== 0) throw new Error('bayer: n is a power of two')
  let m = [[0]]
  while (m.length < n) {
    const k = m.length, out: number[][] = Array.from({ length: k * 2 }, () => Array<number>(k * 2).fill(0))
    for (let y = 0; y < k; y++) for (let x = 0; x < k; x++) {
      const v = m[y][x] * 4
      out[y][x] = v; out[y][x + k] = v + 2; out[y + k][x] = v + 3; out[y + k][x + k] = v + 1
    }
    m = out
  }
  return m
}
export const BAYER_4 = bayer(4)
/** A 4 x 4 matrix has 17 levels of ink, 0 (none) to 16 (all). */
export const DITHER_LEVELS = 17
/** The cells inked at `level` (0..16): those whose threshold is below it. Each level's cells include the previous'. */
export function ditherCells(level: number, m: readonly (readonly number[])[] = BAYER_4): [number, number][] {
  const out: [number, number][] = []
  m.forEach((row, y) => row.forEach((t, x) => { if (t < level) out.push([x, y]) }))
  return out
}
/** A value out of a maximum as a dither level (0..16); a maximum of 0 is level 0. */
export const ditherLevel = (value: number, max: number, levels = DITHER_LEVELS - 1) => (max > 0 ? Math.max(0, Math.min(levels, Math.round((value / max) * levels))) : 0)

// --- graph helpers ---------------------------------------------------------------------------------------------------

/** Each node's degree: the edges in and out of it; an edge into or out of a panel counts for each of its judges. */
export function nodeDegrees(g: Graph): Map<string, number> {
  const deg = new Map(g.nodes.map((n) => [n.id, 0]))
  const members = (id: string) => g.panels.find((p) => p.id === id)?.judges ?? [id]
  for (const e of g.edges) for (const end of [e.from, e.to]) for (const id of members(end)) if (deg.has(id)) deg.set(id, deg.get(id)! + 1)
  return deg
}

/** The nodes in walking order: breadth first from the entry along the edges (a panel stands for its judges), then any
 *  node the walk never reached, in file order. */
export function walkOrder(g: Graph): string[] {
  const ids = new Set(g.nodes.map((n) => n.id)), seen = new Set<string>(), out: string[] = []
  const members = (id: string) => g.panels.find((p) => p.id === id)?.judges ?? [id]
  const queue = [g.entry], queued = new Set(queue)
  while (queue.length) {
    const at = queue.shift()!
    for (const id of members(at)) if (ids.has(id) && !seen.has(id)) { seen.add(id); out.push(id) }
    for (const e of g.edges) if ((e.from === at || members(e.from).includes(at)) && !queued.has(e.to)) { queued.add(e.to); queue.push(e.to) }
  }
  for (const n of g.nodes) if (!seen.has(n.id)) out.push(n.id)
  return out
}

// --- XR-M10: the orrery ---------------------------------------------------------------------------------------------

export interface OrreryRing { graph: string; id: string; ring: number; radius: number; nodes: number; phase: number }
export interface OrreryBody { key: string; graph: string; node: string; kind: NodeKind; agent: string | null; degree: number; ring: number; angle: number; x: number; y: number; r: number; level: number }
export interface Orrery { rings: OrreryRing[]; bodies: OrreryBody[]; maxDegree: number }
const GOLDEN = Math.PI * (3 - Math.sqrt(5))

/** One ring per graph, smallest graph innermost (ties by name); each graph's nodes spaced round its ring in walking
 *  order from a phase set by the ring's index (the golden angle), so rings do not line up. A body's radius and its
 *  dither level (light) grow with its degree. Positions are relative to the centre (0, 0). */
export function orreryLayout(graphs: readonly Graph[], { inner = 46, outer = 300 }: { inner?: number; outer?: number } = {}): Orrery {
  const sorted = [...graphs].sort((a, b) => a.nodes.length - b.nodes.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const degrees = sorted.map((g) => nodeDegrees(g))
  const maxDegree = Math.max(0, ...degrees.flatMap((d) => [...d.values()]))
  const step = sorted.length > 1 ? (outer - inner) / (sorted.length - 1) : 0
  const rings: OrreryRing[] = [], bodies: OrreryBody[] = []
  sorted.forEach((g, i) => {
    const radius = inner + step * i, phase = (i * GOLDEN) % (Math.PI * 2), order = walkOrder(g)
    rings.push({ graph: g.name, id: g.id, ring: i, radius, nodes: g.nodes.length, phase })
    order.forEach((id, k) => {
      const n = g.nodes.find((x) => x.id === id)!, degree = degrees[i].get(id) ?? 0, angle = phase + (k / order.length) * Math.PI * 2
      bodies.push({ key: `${g.name}:${id}`, graph: g.name, node: id, kind: n.kind, agent: n.agent ?? null, degree, ring: i, angle,
        x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, r: 2.5 + Math.sqrt(degree) * 1.4, level: ditherLevel(degree, maxDegree) })
    })
  })
  return { rings, bodies, maxDegree }
}

// --- XR-M29: the amber pipeline ---------------------------------------------------------------------------------------

export interface PipeEdge { from: string; to: string; on: EdgeOn | null }
export interface Pipeline { stations: string[]; edges: PipeEdge[]; terminal: string | null; reached: 'deliver' | 'terminal' | 'none' }
const FORWARD = new Set<EdgeOn | null>([null, 'PASS', 'YES'])
const isTerminal = (g: Graph, id: string) => { const n = g.nodes.find((x) => x.id === id); return !!n && (n.kind === 'deliver' || n.kind === 'abort' || !g.edges.some((e) => e.from === id)) }

function bfs(g: Graph, ok: (e: TopologyEdge) => boolean, goal: (id: string) => boolean): PipeEdge[] | null {
  const prev = new Map<string, TopologyEdge | null>([[g.entry, null]]), queue = [g.entry]
  while (queue.length) {
    const at = queue.shift()!
    if (goal(at)) { const path: PipeEdge[] = []; for (let e = prev.get(at); e; e = prev.get(e.from)) path.unshift({ from: e.from, to: e.to, on: e.on }); return path }
    for (const e of g.edges) if (e.from === at && ok(e) && !prev.has(e.to)) { prev.set(e.to, e); queue.push(e.to) }
  }
  return null
}

/** The path a graph is built to take, entry to terminal: the shortest along forward edges (PASS, YES or unconditional)
 *  to a deliver node; else the shortest along any edge to a deliver node; else to any terminal node. */
export function pipelinePath(g: Graph): Pipeline {
  const deliver = (id: string) => g.nodes.find((n) => n.id === id)?.kind === 'deliver'
  const tries: [(e: TopologyEdge) => boolean, (id: string) => boolean, Pipeline['reached']][] = [[(e) => FORWARD.has(e.on), deliver, 'deliver'], [() => true, deliver, 'deliver'], [() => true, (id) => isTerminal(g, id), 'terminal']]
  for (const [ok, goal, reached] of tries) {
    const edges = bfs(g, ok, goal)
    if (edges) return { stations: [g.entry, ...edges.map((e) => e.to)], edges, terminal: edges.length ? edges[edges.length - 1].to : g.entry, reached }
  }
  return { stations: [g.entry], edges: [], terminal: null, reached: 'none' }
}

export const edgeKey = (from: string, to: string) => `${from}>${to}`

/** The newest run of this graph whose steps the read carries: its id and its steps in order (node and verdict). */
export function runStepsOf(events: readonly HubActivityEvent[], g: Pick<Graph, 'id' | 'name'>): { runId: string; steps: { node: string; stepIndex: number; verdict: string | null; at: string }[] } | null {
  const byRun = new Map<string, HubActivityEvent[]>()
  for (const e of events) if (e.source === 'loop.run_steps' && e.kind === 'step_completed' && e.runId && e.nodeId && runIsOf(e.agent, g)) byRun.set(e.runId, [...(byRun.get(e.runId) ?? []), e])
  if (!byRun.size) return null
  const newest = (l: HubActivityEvent[]) => l.reduce((m, e) => (e.at > m ? e.at : m), '')
  const [runId, list] = [...byRun.entries()].sort((a, b) => (newest(b[1]) > newest(a[1]) ? 1 : newest(b[1]) < newest(a[1]) ? -1 : a[0] < b[0] ? -1 : 1))[0]
  const steps = [...list].sort((a, b) => (a.stepIndex ?? 0) - (b.stepIndex ?? 0)).map((e) => ({ node: e.nodeId!, stepIndex: e.stepIndex ?? 0, verdict: e.verdict, at: e.at }))
  return { runId, steps }
}

/** The edges a run actually took: consecutive steps, a judge standing for its panel when the graph routes through the
 *  panel, kept only where the graph has that edge. */
export function executedEdges(g: Graph, steps: readonly { node: string }[]): Set<string> {
  const panelOf = (id: string) => g.panels.find((p) => p.judges.includes(id) && g.edges.some((e) => e.to === p.id || e.from === p.id))?.id ?? id
  const stations: string[] = []
  for (const s of steps) { const at = panelOf(s.node); if (stations[stations.length - 1] !== at) stations.push(at) }
  const out = new Set<string>()
  for (let i = 1; i < stations.length; i++) if (g.edges.some((e) => e.from === stations[i - 1] && e.to === stations[i])) out.add(edgeKey(stations[i - 1], stations[i]))
  return out
}

// --- XR-M37: how a loop runs, node by node ------------------------------------------------------------------------------

export interface WalkStep { id: string; kind: NodeKind | 'panel'; title: string; lines: string[]; verdicts: { on: string; to: string; rounds: number | null; exhausted: string | null }[] }
const KIND_TEXT: Record<NodeKind | 'panel', string> = {
  worker: 'A worker: an agent does the work with a model.', judge: 'A judge: grades the work and returns a verdict.', script: 'A script: a deterministic check, no model.',
  diamond: 'A diamond: routes on a condition over earlier verdicts.', ask: 'An ask: the run pauses until a person answers.', deliver: 'A deliver: the run hands over its result and ends.',
  abort: 'An abort: the run stops here, and says why.', panel: 'A panel: several judges at once, joined into one verdict.',
}

/** The graph's stations in walking order (a panel where the edges route through it), each with what the graph file
 *  says it does and where each verdict leads. Only fields the file has are said. */
export function walkthrough(g: Graph): WalkStep[] {
  const order = walkOrder(g), done = new Set<string>(), out: WalkStep[] = []
  const verdicts = (id: string) => g.edges.filter((e) => e.from === id).map((e) => ({ on: e.on ?? 'then', to: e.to, rounds: e.max_rounds ?? null, exhausted: e.on_exhausted ?? null }))
  for (const id of order) {
    const panel = g.panels.find((p) => p.judges.includes(id) && g.edges.some((e) => e.to === p.id))
    if (panel && !done.has(panel.id)) {
      done.add(panel.id)
      out.push({ id: panel.id, kind: 'panel', title: panel.id, lines: [KIND_TEXT.panel, ...(panel.description ? [panel.description] : []), `Judges: ${panel.judges.join(', ')}; join: ${panel.join}${panel.quorum ? ` (quorum ${panel.quorum})` : ''}.`], verdicts: verdicts(panel.id) })
    }
    const n = g.nodes.find((x) => x.id === id)!
    const lines = [KIND_TEXT[n.kind], ...(n.description ? [n.description] : [])]
    if (n.agent) lines.push(`Runs as agent ${n.agent}${n.model ? ` on model ${n.model}` : ''}.`)
    else if (n.model) lines.push(`Model: ${n.model}.`)
    if (n.check) lines.push(`Check: ${n.check}.`)
    if (n.criteria) lines.push(`Criteria: ${n.criteria}.`)
    if (n.engine) lines.push(`Decided by the ${n.engine} engine, not a model.`)
    if (n.action) lines.push(`Action: ${n.action}.`)
    if (n.question) lines.push(`Asks: “${n.question}”${n.deadline_days ? ` (deadline ${n.deadline_days} days)` : ''}`)
    if (n.reason) lines.push(`Reason: ${n.reason}.`)
    if (id === g.entry) lines.unshift('The entry: every run starts here.')
    out.push({ id, kind: n.kind, title: id, lines, verdicts: verdicts(id) })
  }
  return out
}

// --- XR-M38 / M42: tools to loops ----------------------------------------------------------------------------------------

export const TOOL_KINDS = ['check', 'criteria', 'engine', 'action', 'model'] as const
export type ToolKind = (typeof TOOL_KINDS)[number]
export interface ToolRef { id: string; kind: ToolKind; name: string; loops: string[] }
export interface ToolLoopGraph { tools: ToolRef[]; loops: { name: string; tools: string[] }[]; edges: { tool: string; loop: string }[] }

/** What each loop's nodes call: its scripts' checks, its judges' criteria and engines, its delivers' actions and the
 *  models its workers and judges run on, straight from the graph files. A tool's loops are in the graphs' order. */
export function toolLoopGraph(graphs: readonly Graph[]): ToolLoopGraph {
  const tools = new Map<string, ToolRef>(), loops: ToolLoopGraph['loops'] = []
  for (const g of graphs) {
    const mine = new Set<string>()
    for (const n of g.nodes) for (const kind of TOOL_KINDS) {
      const name = n[kind]
      if (!name) continue
      const id = `${kind}:${name}`
      mine.add(id)
      const t = tools.get(id) ?? { id, kind, name, loops: [] }
      if (!t.loops.includes(g.name)) t.loops.push(g.name)
      tools.set(id, t)
    }
    loops.push({ name: g.name, tools: [...mine].sort() })
  }
  const list = [...tools.values()].sort((a, b) => b.loops.length - a.loops.length || (a.id < b.id ? -1 : 1))
  return { tools: list, loops, edges: list.flatMap((t) => t.loops.map((loop) => ({ tool: t.id, loop }))) }
}
/** The tools two or more loops share, most shared first. */
export const sharedTools = (t: ToolLoopGraph) => t.tools.filter((x) => x.loops.length > 1)

export interface ToolArc { a: string; b: string; tools: string[] }
/** The arc diagram: each pair of loops (in the graphs' order) that share a tool, with the tools they share. */
export function sharedArcs(t: ToolLoopGraph): ToolArc[] {
  const index = new Map(t.loops.map((l, i) => [l.name, i])), arcs = new Map<string, ToolArc>()
  for (const tool of sharedTools(t)) {
    const ls = [...tool.loops].sort((x, y) => index.get(x)! - index.get(y)!)
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) {
      const k = `${ls[i]}|${ls[j]}`
      const arc = arcs.get(k) ?? { a: ls[i], b: ls[j], tools: [] }
      arc.tools.push(tool.id); arcs.set(k, arc)
    }
  }
  return [...arcs.values()].sort((x, y) => index.get(x.a)! - index.get(y.a)! || index.get(x.b)! - index.get(y.b)!)
}
/** XR-M42's hopping label: the loops a tool's label hops along, left to right on the arc axis. */
export const hopPath = (t: ToolLoopGraph, tool: string) => { const index = new Map(t.loops.map((l, i) => [l.name, i])); return [...(t.tools.find((x) => x.id === tool)?.loops ?? [])].sort((a, b) => index.get(a)! - index.get(b)!) }

/** An arc between two x positions on an axis at height y, as an SVG path; its height grows with its span. */
export const arcPath = (x1: number, x2: number, y: number) => { const r = Math.abs(x2 - x1) / 2; return `M${x1},${y} A${r},${Math.min(r, y - 6)} 0 0 1 ${x2},${y}` }

// --- XR-M09: the radial cooldown --------------------------------------------------------------------------------------

export interface Cooldown { state: 'waiting' | 'due' | 'paused' | 'unknown'; fraction: number; secondsLeft: number | null }
/** How far a schedule is through its interval at `now`: the part elapsed (0..1) and the seconds to its next tick. A
 *  paused schedule, or one with no next time, is said to be so, with nothing filled. */
export function cooldown(s: Pick<Schedule, 'enabled' | 'interval_seconds' | 'next_run_at'>, now: number): Cooldown {
  if (!s.enabled) return { state: 'paused', fraction: 0, secondsLeft: null }
  const next = s.next_run_at ? Date.parse(s.next_run_at) : NaN
  if (!Number.isFinite(next) || !(s.interval_seconds > 0)) return { state: 'unknown', fraction: 0, secondsLeft: null }
  const left = Math.ceil((next - now) / 1000)
  if (left <= 0) return { state: 'due', fraction: 1, secondsLeft: 0 }
  return { state: 'waiting', fraction: Math.max(0, Math.min(1, 1 - left / s.interval_seconds)), secondsLeft: left }
}
/** Seconds as "4 h 12 min", "12 min", "45 s". */
export function leftText(s: number): string {
  if (s >= 86_400) return `${Math.floor(s / 86_400)} d ${Math.floor((s % 86_400) / 3600)} h`
  if (s >= 3600) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
  if (s >= 60) return `${Math.floor(s / 60)} min`
  return `${s} s`
}

// --- XR-M24: the agent's turn ---------------------------------------------------------------------------------------

/** The nodes of each graph that run as this agent (a worker's or judge's `agent`). */
export function agentNodes(agent: string, graphs: readonly Graph[]): { graph: Graph; nodes: Set<string> }[] {
  const low = agent.toLowerCase()
  return graphs.map((graph) => ({ graph, nodes: new Set(graph.nodes.filter((n) => n.agent?.toLowerCase() === low).map((n) => n.id)) })).filter((x) => x.nodes.size)
}
/** The newest run (by its last update) of a graph that has a node this agent runs as. */
export function turnRun(agent: string, runs: readonly RunSummary[], graphs: readonly Graph[]): RunSummary | null {
  return turnRuns(agent, runs, graphs, 1)[0] ?? null
}
/** Spec 0064: the newest `max` such runs, newest first. The newest may not have reached the agent's node (a run that
 *  ended or paused before it), so the page reads these in turn until one holds the agent's turn. */
export const TURN_RUNS = 4
export function turnRuns(agent: string, runs: readonly RunSummary[], graphs: readonly Graph[], max = TURN_RUNS): RunSummary[] {
  const mine = agentNodes(agent, graphs)
  return [...runs].filter((r) => mine.some((m) => runIsOf(r.graph_id, m.graph))).sort((a, b) => (b.updated_at > a.updated_at ? 1 : b.updated_at < a.updated_at ? -1 : 0)).slice(0, max)
}

export interface AgentTurn {
  runId: string; graphId: string; node: string; kind: NodeKind | null; round: number; stepIndex: number; status: string; verdict: string | null
  tokensIn: number; tokensOut: number; at: string; receipt: string; changedFiles: string[] | null
  /** Spec 0064 (XR-M24): the unified diff the run's steps recorded (this turn's own step first, else the run's newest
   *  step that carries one), parsed; null when no step carries one. `diffNode` is the node whose step it came from. */
  diff: DiffFile[] | null; diffNode: string | null
}
/** A run's changed files, when its record carries them (loop.runs keeps `changed_files_json`; a reader that passes it
 *  on as `changed_files` is shown), else null: no diff is ever guessed. */
export function changedFilesOf(run: object): string[] | null {
  const v = (run as { changed_files?: unknown }).changed_files
  if (!Array.isArray(v)) return null
  const safe = v.filter((x): x is string => typeof x === 'string' && isSafeRepoPath(x)).slice(0, 50)
  return safe.length ? safe : null
}

// Spec 0064 (XR-M24): a unified diff (git diff's or diff -u's text) as files, hunks and lines, each line tinted by its
// sign. The text is the record's, never made up; sensitive paths and inline credentials are dropped/redacted first, and
// the preview keeps DIFF_FILES files and DIFF_LINES lines in all, and says how many it left out.
export interface DiffLine { sign: '+' | '-' | ' '; text: string }
export interface DiffHunk { header: string; lines: DiffLine[] }
export interface DiffFile { path: string; added: number; removed: number; hunks: DiffHunk[]; omitted: number }
export const DIFF_FILES = 8
export const DIFF_LINES = 120
export function parseUnifiedDiff(text: string): DiffFile[] {
  const clean = sanitizeDiff(text)
  if (!clean) return []
  const files: DiffFile[] = []
  let file: DiffFile | null = null
  let hunk: DiffHunk | null = null
  let left = { old: 0, new: 0 }  // the lines the open hunk's header says are still to come, so a "--- " line in it is content
  let kept = 0
  const path = (p: string) => p.replace(/\t.*$/, '').replace(/^"|"$/g, '').replace(/^[ab]\//, '')
  const open = (p: string) => { file = { path: p, added: 0, removed: 0, hunks: [], omitted: 0 }; files.push(file); hunk = null }
  for (const line of clean.split('\n')) {
    if (hunk && (left.old > 0 || left.new > 0)) {
      const sign = line[0] ?? ' '
      if (sign !== '+' && sign !== '-' && sign !== ' ' && sign !== '\\') { hunk = null } else {
        if (sign === '\\') continue  // "\ No newline at end of file"
        if (sign !== '+') left.old--
        if (sign !== '-') left.new--
        const f = file as unknown as DiffFile
        if (sign === '+') f.added++
        if (sign === '-') f.removed++
        if (kept < DIFF_LINES) { (hunk as DiffHunk).lines.push({ sign, text: line.slice(1, 241) }); kept++ } else f.omitted++
        continue
      }
    }
    const git = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
    if (git) { open(git[2]); continue }
    const cur = file as DiffFile | null
    if (line.startsWith('--- ')) { if (!cur || cur.hunks.length) open(path(line.slice(4))); continue }
    if (line.startsWith('+++ ')) { const p = path(line.slice(4)); if (cur && !cur.hunks.length && p !== '/dev/null') cur.path = p; continue }
    const at = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
    if (at && cur) {
      hunk = { header: line.slice(0, 160), lines: [] }
      cur.hunks.push(hunk)
      left = { old: at[1] === undefined ? 1 : Number(at[1]), new: at[2] === undefined ? 1 : Number(at[2]) }
    }
  }
  return files.filter((f) => f.hunks.length).slice(0, DIFF_FILES)
}
/** The agent's newest turn in a run it took part in: its newest step at a node that runs as it. */
export function agentTurn(agent: string, run: RunSummary, steps: readonly RunStep[], graphs: readonly Graph[]): AgentTurn | null {
  const m = agentNodes(agent, graphs).find((x) => runIsOf(run.graph_id, x.graph))
  if (!m) return null
  const s = [...steps].filter((x) => m.nodes.has(x.node_id)).sort((a, b) => b.step_index - a.step_index || b.round_num - a.round_num)[0]
  if (!s) return null
  // Spec 0064: the diff of this turn's own step, else of the run's newest step that left one (the builder's, as a rule).
  const newest = [...steps].sort((a, b) => b.step_index - a.step_index || b.round_num - a.round_num)
  const from = s.diff ? s : newest.find((x) => x.diff) ?? null
  const diff = from?.diff ? parseUnifiedDiff(from.diff) : []
  const rawStepFiles = s.changed_files ?? newest.find((x) => x.changed_files?.length)?.changed_files ?? null
  const stepFiles = rawStepFiles ? rawStepFiles.filter((p) => isSafeRepoPath(p)).slice(0, 50) : null
  return { runId: run.run_id, graphId: run.graph_id, node: s.node_id, kind: m.graph.nodes.find((n) => n.id === s.node_id)?.kind ?? null, round: s.round_num, stepIndex: s.step_index,
    status: s.status, verdict: s.verdict, tokensIn: Number(s.tokens_in) || 0, tokensOut: Number(s.tokens_out) || 0, at: s.created_at, receipt: s.receipt_sha256,
    changedFiles: changedFilesOf(run) ?? (stepFiles && stepFiles.length ? stepFiles : null), diff: diff.length ? diff : null, diffNode: diff.length && from ? from.node_id : null }
}

/** What /agents/[agent]'s turn card shows: the turn, or the honest reason there is none. */
export interface TurnView { turn: AgentTurn | null; note: string; nodes: number }
export function turnView(agent: string, runs: readonly RunSummary[] | null, run: RunSummary | null, steps: readonly RunStep[] | null, graphs: readonly Graph[]): TurnView {
  const nodes = agentNodes(agent, graphs).reduce((n, m) => n + m.nodes.size, 0)
  if (!nodes) return { turn: null, note: `No loop graph has a node that runs as ${agent}, so it takes no turn in a loop.`, nodes }
  if (runs === null) return { turn: null, note: 'The runs cannot be read here (sign-in or the loop schema is off), so no turn is shown.', nodes }
  if (!run) return { turn: null, note: `No turn yet: no run of a graph with a node that runs as ${agent} is recorded.`, nodes }
  if (steps === null) return { turn: null, note: `The steps of run ${run.run_id} could not be read.`, nodes }
  const turn = agentTurn(agent, run, steps, graphs)
  return turn ? { turn, note: '', nodes } : { turn: null, note: `No turn yet: run ${run.run_id} has not reached a node that runs as ${agent}.`, nodes }
}
