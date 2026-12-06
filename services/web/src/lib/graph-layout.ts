// Where each step of a loop graph sits when /runs draws it (spec 0029). Pure and deterministic: the same topology
// always gives the same picture. A depth-first walk from the entry, in the order the graph file lists its edges, finds
// the edges that go back (the retries). The main lane (from the entry, each step's first PASS or plain edge, else YES,
// never to an abort) keeps the top row of every column, so its long edges cross no box. Every other step sits one
// column after its furthest predecessor; an edge from off the lane back onto it does not count. An edge to a later column is a curve; one
// back is an arc, above the main lane when both ends are on it, else below every box; one within a column is a short
// line between neighbouring boxes, else (or to itself) a bracket on the column's right. Edges with the same two ends are drawn once, their labels joined. A judge that sits in a panel
// is drawn inside that panel's box. Nothing here reads data or touches the page.
import type { EdgeOn, GraphTopology, NodeKind } from './loop-control'

export type Topology = Pick<GraphTopology, 'entry' | 'nodes' | 'panels' | 'edges'>
export type VertexKind = NodeKind | 'panel'

export interface LayoutNode {
  id: string; kind: VertexKind; x: number; y: number; w: number; h: number
  layer: number; row: number; entry: boolean; judges: string[]
}
export interface LayoutEdge {
  key: string; from: string; to: string; on: EdgeOn | null; label: string
  path: string; lx: number; ly: number; route: 'forward' | 'above' | 'below' | 'vertical' | 'side'; exhausted: boolean
}
export interface Layout { width: number; height: number; nodes: LayoutNode[]; edges: LayoutEdge[] }

export const NODE_W = 160
export const NODE_H = 56
const JUDGE_H = 22
const COL_GAP = 88
const ROW_GAP = 32
const PAD = 16
const ARC_STEP = 26
const ARC_BASE = 34
/** One line of an edge's label, as GraphTopologySvg draws it. */
export const LABEL_LINE = 13

const panelHeight = (judges: number) => 44 + judges * JUDGE_H

/** Cubic Bézier point at t, for an edge's label. */
function at(t: number, p: number[][]): [number, number] {
  const u = 1 - t
  const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return [0, 1].map((i) => p.reduce((s, q, j) => s + q[i] * k[j], 0)) as [number, number]
}
const r = (n: number) => Math.round(n * 10) / 10

export function layoutGraph(t: Topology): Layout {
  const panelOf = new Map(t.panels.map((p) => [p.id, p]))
  const inPanel = new Set(t.panels.flatMap((p) => p.judges))
  const kindOf = new Map<string, VertexKind>(t.nodes.map((n) => [n.id, n.kind]))
  for (const p of t.panels) kindOf.set(p.id, 'panel')

  // Every edge, and every exhausted-retry target, as one link each, in file order.
  const links: { from: string; to: string; on: EdgeOn | null; label: string; exhausted: boolean }[] = []
  const add = (from: string, to: string, on: EdgeOn | null, label: string, exhausted: boolean) => {
    const same = links.find((l) => l.from === from && l.to === to)
    if (!same) return links.push({ from, to, on, label, exhausted })
    same.label = [same.label, label].filter(Boolean).join(' · ')
    same.exhausted &&= exhausted
  }
  for (const e of t.edges) {
    add(e.from, e.to, e.on, (e.on ?? '') + (e.max_rounds ? ` ≤${e.max_rounds}` : ''), false)
    if (e.on_exhausted) add(e.from, e.on_exhausted, e.on, 'exhausted', true)
  }

  // The edges that go back: to a step still on the depth-first walk's path.
  const back = new Set<number>()
  const state = new Map<string, 1 | 2>()
  const walk = (u: string) => {
    state.set(u, 1)
    links.forEach((l, i) => {
      if (l.from !== u) return
      if (state.get(l.to) === 1) back.add(i)
      else if (!state.has(l.to)) walk(l.to)
    })
    state.set(u, 2)
  }
  walk(t.entry)
  // The main lane.
  const lane = new Set<string>([t.entry])
  for (let cur = t.entry; ;) {
    const next = links.filter((l, i) => l.from === cur && !back.has(i) && !lane.has(l.to) && kindOf.get(l.to) !== 'abort' && l.from !== l.to)
    const pick = next.find((l) => l.on === 'PASS' || l.on === null) ?? next.find((l) => l.on === 'YES')
    if (!pick) break
    lane.add(pick.to)
    cur = pick.to
  }

  // Each step one column after its furthest predecessor, but an edge from a step off the lane back onto it (a person's
  // YES, say) does not push the lane right: it is drawn within the column, or back. What the walk never reaches goes
  // after the last column.
  const layer = new Map<string, number>([[t.entry, 0]])
  for (let changed = true; changed;) {
    changed = false
    links.forEach((l, i) => {
      if (back.has(i) || (lane.has(l.to) && !lane.has(l.from)) || !layer.has(l.from) || (layer.get(l.to) ?? -1) >= layer.get(l.from)! + 1) return
      layer.set(l.to, layer.get(l.from)! + 1)
      changed = true
    })
  }
  // Breadth-first order, so rows are filled in the order the file names the edges.
  const order: string[] = [t.entry]
  for (let i = 0; i < order.length; i++) for (const l of links) if (l.from === order[i] && !order.includes(l.to)) order.push(l.to)
  const last = Math.max(0, ...layer.values())
  for (const id of [...t.nodes.map((n) => n.id), ...t.panels.map((p) => p.id)]) {
    if (layer.has(id) || (inPanel.has(id) && !links.some((l) => l.from === id || l.to === id))) continue
    layer.set(id, last + 1)
    order.push(id)
  }
  const rows = new Map<number, string[]>()
  for (const id of order) rows.set(layer.get(id)!, [...(rows.get(layer.get(id)!) ?? []), id])
  const byId = new Map<string, LayoutNode>()
  for (const [col, ids] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
    const sorted = [...ids.filter((id) => lane.has(id)), ...ids.filter((id) => !lane.has(id))]
    // A column with no step of the main lane leaves its top row free for the lane's edges to pass.
    let y = lane.has(sorted[0]) ? 0 : NODE_H + ROW_GAP
    let row = lane.has(sorted[0]) ? 0 : 1
    for (const id of sorted) {
      const judges = panelOf.get(id)?.judges ?? []
      const h = kindOf.get(id) === 'panel' ? panelHeight(judges.length) : NODE_H
      byId.set(id, { id, kind: kindOf.get(id)!, x: PAD + col * (NODE_W + COL_GAP), y, w: NODE_W, h, layer: col, row: row++, entry: id === t.entry, judges })
      y += h + ROW_GAP
    }
  }
  const nodes = order.map((id) => byId.get(id)!)
  const bodyH = Math.max(NODE_H, ...nodes.map((n) => n.y + n.h))

  // Arcs first, to know how much room above and below the boxes they take.
  const routes = links.map((l, i) => {
    const a = byId.get(l.from)!, b = byId.get(l.to)!
    if (a === b) return 'side' as const
    if (b.layer > a.layer && !back.has(i)) return 'forward' as const
    if (b.layer === a.layer) return Math.abs(a.row - b.row) === 1 ? 'vertical' as const : 'side' as const
    return a.row === 0 && b.row === 0 ? 'above' as const : 'below' as const
  })
  const above = routes.filter((x) => x === 'above').length
  const below = routes.filter((x) => x === 'below').length
  const top = PAD + (above ? ARC_BASE + above * ARC_STEP : 8)
  for (const n of nodes) n.y += top
  let ka = 0, kb = 0, ks = 0
  const edges: LayoutEdge[] = links.map((l, i) => {
    const a = byId.get(l.from)!, b = byId.get(l.to)!
    const route = routes[i]
    let p: number[][]
    if (route === 'forward') {
      const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2
      const dx = Math.max(36, (x2 - x1) / 2)
      p = [[x1, y1], [x1 + dx, y1], [x2 - dx, y2], [x2, y2]]
    } else if (route === 'vertical') {
      const x = a.x + a.w / 2, down = b.row > a.row
      const y1 = down ? a.y + a.h : a.y, y2 = down ? b.y : b.y + b.h
      p = [[x, y1], [x, y1 + (y2 - y1) / 3], [x, y2 - (y2 - y1) / 3], [x, y2]]
    } else if (route === 'side') {
      const bulge = 30 + ks++ * 14
      const x1 = a.x + a.w, x2 = b.x + b.w, y1 = a.y + a.h / 2 + 6, y2 = a === b ? a.y + a.h / 2 - 6 : b.y + b.h / 2 - 6
      p = [[x1, y1], [x1 + bulge * 1.33, y1], [x2 + bulge * 1.33, y2], [x2, y2]]
    } else if (route === 'above') {
      const lift = ARC_BASE + ++ka * ARC_STEP
      const x1 = a.x + a.w / 2 + 10, x2 = b.x + b.w / 2 - 10
      p = [[x1, a.y], [x1, a.y - lift * 1.33], [x2, b.y - lift * 1.33], [x2, b.y]]
    } else {
      const base = top + bodyH + ARC_BASE + kb++ * ARC_STEP
      const x1 = a.x + a.w / 2 + 10, x2 = b.x + b.w / 2 - 10
      p = [[x1, a.y + a.h], [x1, base * 1.33 - (a.y + a.h) * 0.33], [x2, base * 1.33 - (b.y + b.h) * 0.33], [x2, b.y + b.h]]
    }
    // A curve's label sits in the gap just after its source, so it never lands on a box in a column it crosses.
    let t = 0.5
    if (route === 'forward') {
      const want = a.x + a.w + COL_GAP / 2
      let lo = 0, hi = 1
      for (let k = 0; k < 30; k++) { t = (lo + hi) / 2; if (at(t, p)[0] < want) lo = t; else hi = t }
    }
    const [lx, ly] = at(t, p)
    const path = `M${r(p[0][0])},${r(p[0][1])} C${r(p[1][0])},${r(p[1][1])} ${r(p[2][0])},${r(p[2][1])} ${r(p[3][0])},${r(p[3][1])}`
    return { key: `${l.from}>${l.to}#${i}`, from: l.from, to: l.to, on: l.on, label: l.label, path, lx: r(lx), ly: r(ly), route, exhausted: l.exhausted }
  })
  // Labels in the same gap are pushed apart, top to bottom, so none hides another.
  const gaps = new Map<number, LayoutEdge[]>()
  for (const e of edges) if (e.label && e.route === 'forward') gaps.set(e.lx, [...(gaps.get(e.lx) ?? []), e])
  const tall = (e: LayoutEdge) => e.label.split(' · ').length * LABEL_LINE + 5
  for (const list of gaps.values()) {
    list.sort((a, b) => a.ly - b.ly || a.key.localeCompare(b.key))
    for (let i = 1; i < list.length; i++) {
      const min = list[i - 1].ly + (tall(list[i - 1]) + tall(list[i])) / 2 + 2
      if (list[i].ly < min) list[i].ly = r(min)
    }
  }
  const width = PAD * 2 + (Math.max(0, ...nodes.map((n) => n.layer)) + 1) * (NODE_W + COL_GAP) - COL_GAP + (ks ? 30 + ks * 14 : 0)
  const height = Math.max(top + bodyH + (below ? ARC_BASE + below * ARC_STEP : 0) + PAD, ...edges.map((e) => e.ly + tall(e) / 2 + 4))
  return { width, height, nodes, edges }
}

// --- runs on the drawing ------------------------------------------------------------------------------------------------

/** The graph file a run was started from: a run's graph_id is the graph's own id (its `graph` field), so the entry
 *  with that id, else the file whose name is that id's stem. */
export function graphFileFor(graphId: string, entries: { name: string; id?: string }[]): string | null {
  const stem = graphId.replace(/\/v[0-9]{1,3}$/, '')
  return entries.find((e) => e.id === graphId)?.name ?? entries.find((e) => e.name === `${stem}.json`)?.name ?? null
}
export const runOfGraph = (graphId: string, t: Pick<GraphTopology, 'id' | 'name'>) => graphId === t.id || `${graphId.replace(/\/v[0-9]{1,3}$/, '')}.json` === t.name

export type MarkTone = 'pass' | 'fail' | 'blocked' | 'paused' | 'done'
export interface NodeMark { tone: MarkTone; text: string; round: number }
const TONE: Record<string, MarkTone> = { PASS: 'pass', FAIL: 'fail', BLOCKED: 'blocked', ESCALATE: 'blocked' }

/** Each node's latest settled step, as a mark on the drawing (a branch's or an ask's YES or NO is a choice, not a
 *  verdict, so it is shown plainly); the node a paused run asks at is PAUSED. */
export function nodeMarks(
  steps: { step_index: number; node_id: string; round_num: number; status: string; verdict: string | null }[],
  events: { kind: string; node_id: string | null }[], status: string,
): Record<string, NodeMark> {
  const out: Record<string, NodeMark> = {}
  for (const s of [...steps].sort((a, b) => a.step_index - b.step_index)) {
    const tone: MarkTone = s.status !== 'ok' ? 'fail' : s.verdict ? TONE[s.verdict] ?? 'done' : 'done'
    out[s.node_id] = { tone, text: s.status !== 'ok' ? s.status.toUpperCase() : s.verdict ?? 'DONE', round: s.round_num }
  }
  if (status === 'PAUSED_ASK') {
    const ask = [...events].reverse().find((e) => e.kind === 'ask' || e.kind === 'answer')
    if (ask?.kind === 'ask' && ask.node_id) out[ask.node_id] = { tone: 'paused', text: 'PAUSED', round: out[ask.node_id]?.round ?? 1 }
  }
  return out
}

// --- the node inspector (spec 0037) ---------------------------------------------------------------------------------

export const KIND_LABEL: Record<VertexKind, string> = { worker: 'worker', judge: 'judge', script: 'script', diamond: 'branch', ask: 'ask', deliver: 'deliver', abort: 'abort', panel: 'judge panel' }

export interface Transition { on: EdgeOn | null; text: string; other: string }
export interface NodeInspection {
  id: string; kind: VertexKind; entry: boolean
  /** What the graph file says about the step: its description, then its kind's own fields, each as a label and value. */
  facts: { label: string; value: string }[]
  /** A panel's judges and how they join; a judge's panel. */
  members: string[]; join: string | null; panel: string | null
  outgoing: Transition[]; incoming: Transition[]
}

const onText = (on: EdgeOn | null, max?: number) => (on ? `on ${on}${max ? ` (≤${max})` : ''}` : 'then')

/** Everything the graph file says about one step or panel, and the edges into and out of it; null for an unknown id. */
export function inspectNode(t: Topology, id: string): NodeInspection | null {
  const node = t.nodes.find((n) => n.id === id)
  const panel = t.panels.find((p) => p.id === id)
  if (!node && !panel) return null
  const facts: { label: string; value: string }[] = []
  const desc = node?.description ?? panel?.description
  if (desc) facts.push({ label: 'Description', value: desc })
  if (node) {
    // Spec 0040's agent and spec 0044's deterministic engine.
    if (node.engine) facts.push({ label: 'Engine', value: `${node.engine} (deterministic, no model)` })
    const fields: [keyof typeof node, string][] = [['agent', 'Agent'], ['model', 'Model'], ['criteria', 'Criteria'], ['check', 'Check'], ['question', 'Question'], ['action', 'Action'], ['reason', 'Reason']]
    for (const [k, label] of fields) if (typeof node[k] === 'string') facts.push({ label, value: node[k] as string })
    if (node.deadline_days !== undefined) facts.push({ label: 'Deadline', value: `${node.deadline_days} ${node.deadline_days === 1 ? 'day' : 'days'}` })
    if (node.condition?.any) facts.push({ label: 'When any', value: node.condition.any.join(', ') })
    if (node.condition?.all) facts.push({ label: 'When all', value: node.condition.all.join(', ') })
  }
  const outgoing: Transition[] = [], incoming: Transition[] = []
  for (const e of t.edges) {
    if (e.from === id) {
      outgoing.push({ on: e.on, text: onText(e.on, e.max_rounds), other: e.to })
      if (e.on_exhausted) outgoing.push({ on: e.on, text: `on ${e.on ?? 'it'}, retries exhausted`, other: e.on_exhausted })
    }
    if (e.to === id) incoming.push({ on: e.on, text: onText(e.on, e.max_rounds), other: e.from })
    if (e.on_exhausted === id) incoming.push({ on: e.on, text: `on ${e.on ?? 'it'}, retries exhausted`, other: e.from })
  }
  const join = panel ? (panel.join === 'quorum' ? `Quorum: ${panel.quorum ?? '?'} of ${panel.judges.length} judges must PASS` : `All ${panel.judges.length} judges must PASS`) : null
  return {
    id, kind: panel ? 'panel' : node!.kind, entry: id === t.entry, facts,
    members: panel?.judges ?? [], join, panel: panel ? null : t.panels.find((p) => p.judges.includes(id))?.id ?? null,
    outgoing, incoming,
  }
}

/** The edges a picked step touches, by layout key: in or out of it, or of the panel it sits in. */
export function touchingEdges(l: Pick<Layout, 'edges'>, t: Pick<Topology, 'panels'>, id: string): Set<string> {
  const ends = new Set([id, ...t.panels.filter((p) => p.judges.includes(id)).map((p) => p.id)])
  return new Set(l.edges.filter((e) => ends.has(e.from) || ends.has(e.to)).map((e) => e.key))
}

/** A run's recorded steps at one step, or at any judge of a panel, in order. */
export function stepsAt<S extends { step_index: number; node_id: string }>(steps: S[], t: Pick<Topology, 'panels'>, id: string): S[] {
  const ids = new Set([id, ...(t.panels.find((p) => p.id === id)?.judges ?? [])])
  return steps.filter((s) => ids.has(s.node_id)).sort((a, b) => a.step_index - b.step_index)
}
