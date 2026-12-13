// Pure helpers for /loops explorer v2: per-graph recent-run summaries, read-only historical run overlay resolution
// (strictly separate from Spec 0079's live-only sprite), prev/next graph navigation, clamped pan-to-node viewport math,
// and keyboard shortcut guards. Pure and deterministic; no network or DOM side effects.
import type { RunStatus, RunSummary } from './hub'
import type { GraphTopology } from './loop-control'
import { runOfGraph } from './graph-layout'
import type { LoopNode, Rect } from './loop-graph-layout'

export type RunOutcomeTone = 'ok' | 'danger' | 'warn' | 'info' | 'muted'

export interface GraphRunSummary {
  graphName: string
  total: number
  latestStatus: RunStatus | null
  latestRunId: string | null
  latestAt: string | null
  /** Recent runs matching this graph, sorted newest first. */
  recent: RunSummary[]
}

export interface RunOverlayState {
  runId: string
  status: RunStatus
  tone: RunOutcomeTone
  /** Topology node/panel id focused by this run (panel id if a judge was reported, entry fallback if unknown). */
  focusNodeId: string
  /** Raw step node id reported by the run summary (final_node ?? current_node ?? null). */
  reportedNodeId: string | null
  /** Whether reportedNodeId matched a node or panel in the topology (false when fallen back to entry). */
  matchedTopology: boolean
  /** Shortest forward node path from entry to focusNodeId for read-only highlight cues. */
  highlightedNodes: string[]
  /** Edge pairs ("from->to") along highlightedNodes. */
  highlightedEdgePairs: string[]
  stepCount: number | null
  timestamp: string
  /** Static label rendered on the focused node (distinct from live-only sprite badges). */
  badgeText: string
}

export interface GraphNavState {
  index: number
  total: number
  prev: string | null
  next: string | null
}

export type GraphShortcutAction = 'zoom-in' | 'zoom-out' | 'reset-fit' | 'clear'

export function runStatusTone(status: RunStatus | null | undefined): RunOutcomeTone {
  switch (status) {
    case 'DELIVERED': return 'ok'
    case 'FAILED':
    case 'ABORTED': return 'danger'
    case 'PAUSED_ASK':
    case 'WAITING_CHILDREN': return 'warn'
    case 'RUNNING': return 'info'
    default: return 'muted'
  }
}

/** Deterministic UTC timestamp summary (YYYY-MM-DD HH:MM UTC) without locale drift. */
export function formatRunTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'unknown'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return 'unknown'
  const d = new Date(ms)
  const y = d.getUTCFullYear()
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  const h = String(d.getUTCHours()).padStart(2, '0')
  const mi = String(d.getUTCMinutes()).padStart(2, '0')
  return `${y}-${mo}-${day} ${h}:${mi} UTC`
}

function runTimeMs(r: RunSummary): number {
  const t = Date.parse(r.finished_at ?? r.updated_at ?? r.created_at)
  return Number.isFinite(t) ? t : -Infinity
}

function compareRunsNewestFirst(a: RunSummary, b: RunSummary): number {
  const dt = runTimeMs(b) - runTimeMs(a)
  if (dt !== 0) return dt
  const u = (b.updated_at ?? '').localeCompare(a.updated_at ?? '')
  if (u !== 0) return u
  const c = (b.created_at ?? '').localeCompare(a.created_at ?? '')
  if (c !== 0) return c
  return b.run_id.localeCompare(a.run_id)
}

/** Summarize recent runs per graph (keyed by graph.name). */
export function summarizeRunsByGraph(
  runs: readonly RunSummary[] | null | undefined,
  graphs: readonly Pick<GraphTopology, 'id' | 'name'>[],
): Map<string, GraphRunSummary> {
  const out = new Map<string, GraphRunSummary>()
  const list = runs ?? []
  for (const g of graphs) {
    const recent = list.filter((r) => runOfGraph(r.graph_id, g)).sort(compareRunsNewestFirst)
    const latest = recent[0] ?? null
    out.set(g.name, {
      graphName: g.name,
      total: recent.length,
      latestStatus: latest?.status ?? null,
      latestRunId: latest?.run_id ?? null,
      latestAt: latest ? (latest.finished_at ?? latest.updated_at ?? latest.created_at) : null,
      recent,
    })
  }
  return out
}

/** Shortest forward path from entry to target along topology edges (including on_exhausted). */
function shortestPath(
  t: Pick<GraphTopology, 'entry' | 'edges'>,
  target: string,
): string[] {
  if (target === t.entry) return [t.entry]
  const adj = new Map<string, string[]>()
  for (const e of t.edges) {
    const arr = adj.get(e.from) ?? []
    if (!arr.includes(e.to)) arr.push(e.to)
    if (e.on_exhausted && !arr.includes(e.on_exhausted)) arr.push(e.on_exhausted)
    adj.set(e.from, arr)
  }
  const prev = new Map<string, string | null>([[t.entry, null]])
  const queue: string[] = [t.entry]
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i]
    if (cur === target) break
    for (const nxt of adj.get(cur) ?? []) {
      if (prev.has(nxt)) continue
      prev.set(nxt, cur)
      queue.push(nxt)
    }
  }
  if (!prev.has(target)) return [target]
  const path: string[] = []
  for (let cur: string | null = target; cur !== null; cur = prev.get(cur) ?? null) path.push(cur)
  return path.reverse()
}

/** Resolve read-only overlay state for a selected run on a graph topology. Never triggers live sprite state. */
export function resolveRunOverlay(
  run: RunSummary | null | undefined,
  topology: Pick<GraphTopology, 'id' | 'name' | 'entry' | 'nodes' | 'panels' | 'edges'>,
): RunOverlayState | null {
  if (!run || !runOfGraph(run.graph_id, topology)) return null
  const reportedNodeId = run.final_node ?? run.current_node ?? null
  const panelOfReported = reportedNodeId ? topology.panels.find((p) => p.judges.includes(reportedNodeId))?.id ?? null : null
  const known = reportedNodeId !== null && (topology.nodes.some((n) => n.id === reportedNodeId) || topology.panels.some((p) => p.id === reportedNodeId))
  const focusNodeId = panelOfReported ?? (known ? reportedNodeId! : topology.entry)
  const matchedTopology = Boolean(panelOfReported || known)
  const highlightedNodes = shortestPath(topology, focusNodeId)
  const highlightedEdgePairs: string[] = []
  for (let i = 1; i < highlightedNodes.length; i++) highlightedEdgePairs.push(`${highlightedNodes[i - 1]}->${highlightedNodes[i]}`)
  return {
    runId: run.run_id,
    status: run.status,
    tone: runStatusTone(run.status),
    focusNodeId,
    reportedNodeId,
    matchedTopology,
    highlightedNodes,
    highlightedEdgePairs,
    stepCount: run.step_count ?? null,
    timestamp: run.finished_at ?? run.updated_at ?? run.created_at,
    badgeText: `RUN · ${run.status}`,
  }
}

/** Whether a rendered layout card (including folded sub-loops) is the overlay's focus node or on its path. */
export function overlayNodeState(
  node: Pick<LoopNode, 'id' | 'sub'>,
  overlay: RunOverlayState | null | undefined,
): 'focus' | 'path' | null {
  if (!overlay) return null
  if (node.id === overlay.focusNodeId || Boolean(node.sub?.members.includes(overlay.focusNodeId))) return 'focus'
  if (overlay.highlightedNodes.includes(node.id) || Boolean(node.sub?.members.some((m) => overlay.highlightedNodes.includes(m)))) return 'path'
  return null
}

/** Prev/next graph navigation state over the currently visible list. */
export function graphNavState(
  graphs: readonly Pick<GraphTopology, 'name'>[],
  currentName: string | null,
): GraphNavState {
  const total = graphs.length
  if (total === 0) return { index: -1, total: 0, prev: null, next: null }
  const index = currentName ? graphs.findIndex((g) => g.name === currentName) : -1
  if (index === -1) return { index: -1, total, prev: graphs[total - 1].name, next: graphs[0].name }
  return {
    index,
    total,
    prev: index > 0 ? graphs[index - 1].name : null,
    next: index < total - 1 ? graphs[index + 1].name : null,
  }
}

/** Step forward (+1) or backward (-1) across a graph list, optionally wrapping. */
export function stepGraph(
  graphs: readonly Pick<GraphTopology, 'name'>[],
  currentName: string | null,
  delta: -1 | 1,
  wrap = false,
): string | null {
  if (!graphs.length) return null
  const idx = currentName ? graphs.findIndex((g) => g.name === currentName) : -1
  if (idx === -1) return delta > 0 ? graphs[0].name : graphs[graphs.length - 1].name
  const next = idx + delta
  if (next < 0) return wrap ? graphs[graphs.length - 1].name : null
  if (next >= graphs.length) return wrap ? graphs[0].name : null
  return graphs[next].name
}

const r1 = (n: number) => Math.round(n * 10) / 10
const finitePos = (n: number) => Number.isFinite(n) && n > 0
const finiteRect = (r: Rect) => Number.isFinite(r.x) && Number.isFinite(r.y) && finitePos(r.w) && finitePos(r.h)

/** Center the current SVG viewport on a target node, clamped within finite bounds so the canvas never flies off-screen. */
export function panViewToNode(
  node: Pick<Rect, 'x' | 'y' | 'w' | 'h'>,
  currentView: Rect,
  bounds: Rect,
): Rect {
  const safeBounds: Rect = finiteRect(bounds) ? bounds : { x: 0, y: 0, w: 1, h: 1 }
  const view: Rect = finiteRect(currentView) ? currentView : safeBounds
  if (!finiteRect(node)) return { x: r1(view.x), y: r1(view.y), w: r1(view.w), h: r1(view.h) }

  const cx = node.x + node.w / 2
  const cy = node.y + node.h / 2
  let x: number
  let y: number

  if (view.w >= safeBounds.w) {
    x = safeBounds.x - (view.w - safeBounds.w) / 2
  } else {
    const padX = Math.min(48, view.w * 0.15)
    const minX = safeBounds.x - padX
    const maxX = safeBounds.x + safeBounds.w - view.w + padX
    x = Math.min(maxX, Math.max(minX, cx - view.w / 2))
  }

  if (view.h >= safeBounds.h) {
    y = safeBounds.y - (view.h - safeBounds.h) / 2
  } else {
    const padY = Math.min(48, view.h * 0.15)
    const minY = safeBounds.y - padY
    const maxY = safeBounds.y + safeBounds.h - view.h + padY
    y = Math.min(maxY, Math.max(minY, cy - view.h / 2))
  }

  return {
    x: Number.isFinite(x) ? r1(x) : r1(safeBounds.x),
    y: Number.isFinite(y) ? r1(y) : r1(safeBounds.y),
    w: r1(view.w),
    h: r1(view.h),
  }
}

/** True when a keyboard event originated inside an editable input/select/textarea/contenteditable element. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: unknown; isContentEditable?: unknown; closest?: (sel: string) => unknown }
  if (el.isContentEditable === true) return true
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return true
  if (typeof el.closest === 'function' && el.closest('input, select, textarea, [contenteditable="true"]')) return true
  return false
}

/** Map a bare keyboard key to a loop-graph viewport action; ignores modified shortcuts so browser hotkeys still work. */
export function resolveGraphShortcut(
  key: string,
  mods?: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
): GraphShortcutAction | null {
  if (key === 'Escape') return 'clear'
  if (mods?.ctrlKey || mods?.metaKey || mods?.altKey) return null
  if (key === '+' || key === '=') return 'zoom-in'
  if (key === '-' || key === '_') return 'zoom-out'
  if (key === '0') return 'reset-fit'
  return null
}

/** Design spec fnv1a-7e19f85e 5A: what /loops' floating blueprint inspector says about the picked graph, every value read
 *  from its topology. Gates are the steps that decide (judges, diamonds) or wait on a person (asks), plus judge panels;
 *  the input is the entry step and the outputs are the steps a run ends on (deliver, abort). */
export interface BlueprintSummary {
  steps: number; edges: number; maxRounds: number
  input: string
  gates: { id: string; kind: 'judge' | 'diamond' | 'ask' }[]
  panels: { id: string; join: 'all' | 'quorum'; judges: number }[]
  outputs: { id: string; kind: 'deliver' | 'abort' }[]
  agents: string[]
}

export function blueprintSummary(g: GraphTopology): BlueprintSummary {
  const gates: BlueprintSummary['gates'] = []
  const outputs: BlueprintSummary['outputs'] = []
  for (const n of g.nodes) {
    if (n.kind === 'judge' || n.kind === 'diamond' || n.kind === 'ask') gates.push({ id: n.id, kind: n.kind })
    else if (n.kind === 'deliver' || n.kind === 'abort') outputs.push({ id: n.id, kind: n.kind })
  }
  const agents = [...new Set(g.nodes.map((n) => n.agent).filter((a): a is string => Boolean(a)))].sort()
  return {
    steps: g.nodes.length, edges: g.edges.length, maxRounds: g.max_rounds, input: g.entry,
    gates, panels: g.panels.map((p) => ({ id: p.id, join: p.join, judges: p.judges.length })), outputs, agents,
  }
}
