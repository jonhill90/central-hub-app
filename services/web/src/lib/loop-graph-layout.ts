// Spec 0076: where each step of a loop graph sits on /loops (LoopGraphSvg.tsx draws it). Pure and deterministic: the
// same topology, and the same loops folded, always give the same picture. A layered (Sugiyama-style) layout:
//
// - Ranks. A depth-first walk from the entry, in the graph file's edge order, finds the edges that go back (the retries);
//   every other edge points forward, and each step sits in the column of its longest path from the entry.
// - Rows. The main lane (from the entry, each step's first PASS or plain edge, else YES, never to an abort) keeps row 0;
//   the rest of a column is ordered by barycentre sweeps (down by predecessors, up by successors), aborts and deliveries
//   last. Every card in a row is top-aligned, so the gaps between rows are free stripes ("channels") the whole width.
// - Cards. A column is as wide as its widest card, and a card as wide as its full id, its kind badge and its status pill:
//   no id is ever cut short.
// - Edges. One to the next column is a cubic curve inside the gutter between them; a longer one runs right in the
//   gutter after its source, along a channel's own track, and down or up the gutter before its target (straight along
//   its row when that row is empty between them), so it never crosses a card; an edge to an abort takes the bottom
//   channel. A retry leaves through its source's top (row 0) or its gutter and arcs back over every card in a lane of
//   its own; a step's edge to itself is a small bracket on its right.
// - Labels. Each edge's pill slides along its own path to the first spot that touches no card, no other pill and no
//   loop frame's title; failing that it spirals out from the middle. So PASS, BLOCKED, FAIL and OTHERWISE never stack.
// - Nested loops. Each strongly connected set of steps (the body of a retry loop) is a frame, titled with its round cap;
//   a judge panel is a frame of its judges. A folded loop is drawn as one sub-loop card, its edges re-joined to it.
//
// Nothing here reads data or touches the page.
import type { EdgeOn, GraphTopology, TopologyNode, TopologyPanel } from './loop-control'
import { KIND_LABEL, type Topology, type VertexKind } from './graph-layout'
import { isOperational } from './operational-graphs'

export type LoopVertexKind = VertexKind | 'subloop'
export interface Rect { x: number; y: number; w: number; h: number }
export interface JudgeRect extends Rect { id: string }
export interface LoopNode extends Rect {
  id: string; kind: LoopVertexKind; col: number; row: number; entry: boolean; lane: boolean
  /** What the card reads: the full id (a folded loop: its first step and its size). */
  text: string; badge: string; pill: string | null
  judges: JudgeRect[]
  /** A folded loop's steps and round cap. */
  sub: { members: string[]; maxRounds: number | null } | null
}
export type LoopRoute = 'adjacent' | 'straight' | 'channel' | 'back' | 'self'
export interface LoopEdge {
  key: string; from: string; to: string; on: EdgeOn | null; label: string; maxRounds: number | null; exhausted: boolean
  route: LoopRoute; path: string
  /** The path as a polyline (curves sampled), for hit tests and label placement. */
  points: [number, number][]
  labelRect: Rect | null
}
export interface LoopFrame extends Rect {
  id: string; kind: 'retry-loop' | 'panel'; members: string[]; maxRounds: number | null; title: string
  /** Where the title pill sits (on a panel, the panel card's own head). */
  header: Rect
}
export interface LoopLayout {
  /** The drawing's bounds, for the viewBox. */
  x: number; y: number; width: number; height: number
  nodes: LoopNode[]; edges: LoopEdge[]; frames: LoopFrame[]
}

export const CARD_H = 64
export const MIN_W = 180
export const ID_CHAR = 7.4
const ID_PAD = 30
const SMALL_CHAR = 6.3
export const LABEL_CHAR = 6.6
export const LABEL_H = 18
const COL_GAP = 88
const ROW_GAP = 64
const PAD = 28
const TRACK = 10
const LANE_STEP = 22
const GAP0 = 40
const JUDGE_H = 26
const PANEL_HEAD = 62

/** The width a full id needs at the card's 13px monospace. */
export const idWidth = (s: string) => Math.ceil(s.length * ID_CHAR)
const pillWidth = (s: string) => Math.ceil(s.length * SMALL_CHAR + 14)
export const labelWidth = (s: string) => Math.ceil(s.length * LABEL_CHAR + 16)
const r1 = (n: number) => Math.round(n * 10) / 10

/** Whether two rectangles share any area (touching edges do not count). */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}
const grow = (a: Rect, d: number): Rect => ({ x: a.x - d, y: a.y - d, w: a.w + 2 * d, h: a.h + 2 * d })
export const contains = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

// --- the graph as vertices and links ------------------------------------------------------------------------------------

interface Vertex { id: string; kind: LoopVertexKind; node?: TopologyNode; panel?: TopologyPanel; sub?: { members: string[]; maxRounds: number | null } }
interface Link { from: string; to: string; on: EdgeOn | null; label: string; maxRounds: number | null; exhausted: boolean }

function addLink(links: Link[], l: Link) {
  const same = links.find((x) => x.from === l.from && x.to === l.to)
  if (!same) { links.push({ ...l }); return }
  const parts = new Set(same.label.split(' · ').filter(Boolean))
  for (const p of l.label.split(' · ').filter(Boolean)) parts.add(p)
  same.label = [...parts].join(' · ')
  same.exhausted &&= l.exhausted
  same.maxRounds = Math.max(same.maxRounds ?? 0, l.maxRounds ?? 0) || null
}

function baseGraph(t: Topology): { vertices: Vertex[]; links: Link[] } {
  const links: Link[] = []
  for (const e of t.edges) {
    addLink(links, { from: e.from, to: e.to, on: e.on, label: (e.on ?? '') + (e.max_rounds ? ` ≤${e.max_rounds}` : ''), maxRounds: e.max_rounds ?? null, exhausted: false })
    if (e.on_exhausted) addLink(links, { from: e.from, to: e.on_exhausted, on: e.on, label: 'EXHAUSTED', maxRounds: null, exhausted: true })
  }
  const linked = new Set(links.flatMap((l) => [l.from, l.to]))
  const inPanel = new Set(t.panels.flatMap((p) => p.judges))
  const vertices: Vertex[] = [
    ...t.nodes.filter((n) => !inPanel.has(n.id) || linked.has(n.id)).map((n) => ({ id: n.id, kind: n.kind as LoopVertexKind, node: n })),
    ...t.panels.map((p) => ({ id: p.id, kind: 'panel' as const, panel: p })),
  ]
  const known = new Set(vertices.map((v) => v.id))
  return { vertices, links: links.filter((l) => known.has(l.from) && known.has(l.to)) }
}

/** Tarjan's strongly connected components, in vertex order; each component's members in vertex order too. */
function components(ids: string[], links: Link[]): string[][] {
  const index = new Map<string, number>(), low = new Map<string, number>(), on = new Set<string>(), stack: string[] = []
  const out: string[][] = []
  let n = 0
  const pos = new Map(ids.map((id, i) => [id, i]))
  const visit = (v: string) => {
    index.set(v, n); low.set(v, n); n++; stack.push(v); on.add(v)
    for (const l of links) {
      if (l.from !== v) continue
      if (!index.has(l.to)) { visit(l.to); low.set(v, Math.min(low.get(v)!, low.get(l.to)!)) }
      else if (on.has(l.to)) low.set(v, Math.min(low.get(v)!, index.get(l.to)!))
    }
    if (low.get(v) === index.get(v)) {
      const c: string[] = []
      for (let w = ''; w !== v;) { w = stack.pop()!; on.delete(w); c.push(w) }
      out.push(c.sort((a, b) => pos.get(a)! - pos.get(b)!))
    }
  }
  for (const id of ids) if (!index.has(id)) visit(id)
  return out.sort((a, b) => pos.get(a[0])! - pos.get(b[0])!)
}

export interface LoopBody { id: string; members: string[]; maxRounds: number | null }
function bodiesOf(vertices: Vertex[], links: Link[]): LoopBody[] {
  return components(vertices.map((v) => v.id), links).filter((c) => c.length > 1).map((members) => {
    const inside = new Set(members)
    const caps = links.filter((l) => inside.has(l.from) && inside.has(l.to) && l.maxRounds).map((l) => l.maxRounds!)
    return { id: `loop-${members[0]}`, members, maxRounds: caps.length ? Math.max(...caps) : null }
  })
}

/** The retry loops of a graph: each strongly connected set of two or more steps, with its round cap. */
export function loopBodies(t: Topology): LoopBody[] {
  const g = baseGraph(t)
  return bodiesOf(g.vertices, g.links)
}

export interface GraphClass { operational: boolean; nested: boolean; multiRound: boolean }
/** What /loops' filters ask of a graph: one of Central Hub's own loops, one with a loop body or a judge panel nested in
 *  it, one that runs more than one round. */
export function graphClass(t: Pick<GraphTopology, 'name' | 'entry' | 'nodes' | 'panels' | 'edges' | 'max_rounds'>): GraphClass {
  return {
    operational: isOperational(t.name),
    nested: loopBodies(t).length > 0 || t.panels.length > 0,
    multiRound: t.max_rounds > 1 || t.edges.some((e) => (e.max_rounds ?? 0) > 0),
  }
}

export type LoopFilter = 'all' | 'operational' | 'nested'
export const LOOP_FILTERS: readonly LoopFilter[] = ['all', 'operational', 'nested']
export const LOOP_FILTER_LABELS: Readonly<Record<LoopFilter, string>> = { all: 'All Graphs', operational: 'Operational Loops', nested: 'Nested & Multi-Round Loops' }
export function filterLoops<T extends Pick<GraphTopology, 'name' | 'entry' | 'nodes' | 'panels' | 'edges' | 'max_rounds'>>(graphs: readonly T[], f: LoopFilter): T[] {
  if (f === 'all') return [...graphs]
  return graphs.filter((g) => { const c = graphClass(g); return f === 'operational' ? c.operational : c.nested || c.multiRound })
}

// --- the layout ---------------------------------------------------------------------------------------------------------

const clipPill = (s: string) => (s.length > 24 ? s.slice(0, 23) + '…' : s)
function pillOf(v: Vertex, entry: boolean): string | null {
  if (v.sub) return v.sub.maxRounds ? `≤${v.sub.maxRounds} rounds` : `${v.sub.members.length} steps`
  if (v.panel) return v.panel.join === 'quorum' ? `quorum ${v.panel.quorum ?? '?'}/${v.panel.judges.length}` : `all ${v.panel.judges.length} pass`
  const n = v.node!
  if (n.kind === 'deliver') return 'delivers'
  if (n.kind === 'abort') return 'stops run'
  const who = n.agent ?? n.engine ?? n.model
  return who ? clipPill(who) : entry ? 'entry' : null
}

/** Lays out a graph; `collapsed` names the loop bodies (by LoopBody id) drawn folded into one sub-loop card. */
export function layoutLoopGraph(t: Topology, o: { collapsed?: readonly string[] } = {}): LoopLayout {
  const base = baseGraph(t)
  let vertices = base.vertices, links = base.links, entry = t.entry
  // Fold the loops asked for.
  const fold = bodiesOf(vertices, links).filter((b) => o.collapsed?.includes(b.id))
  if (fold.length) {
    const into = new Map<string, string>()
    for (const b of fold) for (const m of b.members) into.set(m, b.id)
    const kept: Vertex[] = []
    for (const v of vertices) {
      const b = into.get(v.id)
      if (!b) kept.push(v)
      else if (!kept.some((k) => k.id === b)) { const body = fold.find((f) => f.id === b)!; kept.push({ id: b, kind: 'subloop', sub: { members: body.members, maxRounds: body.maxRounds } }) }
    }
    const merged: Link[] = []
    for (const l of links) {
      const from = into.get(l.from) ?? l.from, to = into.get(l.to) ?? l.to
      if (from === to && into.has(l.from) && into.has(l.to)) continue
      addLink(merged, { ...l, from, to })
    }
    vertices = kept; links = merged; entry = into.get(entry) ?? entry
  }
  const byId = new Map(vertices.map((v) => [v.id, v]))
  const order = new Map(vertices.map((v, i) => [v.id, i]))

  // The edges that go back: to a step still on the depth-first walk's path.
  const back = new Set<number>()
  const state = new Map<string, 1 | 2>()
  const walk = (u: string) => {
    state.set(u, 1)
    links.forEach((l, i) => {
      if (l.from !== u || l.from === l.to) return
      if (state.get(l.to) === 1) back.add(i)
      else if (!state.has(l.to)) walk(l.to)
    })
    state.set(u, 2)
  }
  if (byId.has(entry)) walk(entry)
  for (const v of vertices) if (!state.has(v.id)) walk(v.id)
  const forward = links.map((l, i) => !back.has(i) && l.from !== l.to)

  // Longest path from the entry.
  const rank = new Map(vertices.map((v) => [v.id, 0]))
  for (let k = 0, changed = true; changed && k <= vertices.length; k++) {
    changed = false
    links.forEach((l, i) => {
      if (!forward[i] || rank.get(l.to)! >= rank.get(l.from)! + 1) return
      rank.set(l.to, rank.get(l.from)! + 1); changed = true
    })
  }
  // The main lane.
  const lane = new Set<string>([entry])
  for (let cur = entry; ;) {
    const next = links.filter((l, i) => forward[i] && l.from === cur && !lane.has(l.to) && byId.get(l.to)?.kind !== 'abort')
    const pick = next.find((l) => l.on === 'PASS' || l.on === null) ?? next.find((l) => l.on === 'YES')
    if (!pick) break
    lane.add(pick.to); cur = pick.to
  }

  // Columns, ordered by barycentre sweeps.
  const cols: string[][] = []
  for (const v of vertices) (cols[rank.get(v.id)!] ??= []).push(v.id)
  for (let c = 0; c < cols.length; c++) cols[c] ??= []
  const posIn = new Map<string, number>()
  const index = () => { for (const col of cols) col.forEach((id, i) => posIn.set(id, i)) }
  const sink = (id: string) => { const k = byId.get(id)!.kind; return k === 'abort' ? 2 : k === 'deliver' && !lane.has(id) ? 1 : 0 }
  const sortCol = (c: number, near: (id: string) => number[]) => {
    const key = new Map(cols[c].map((id) => {
      const ns = near(id)
      return [id, lane.has(id) ? -1e6 : sink(id) * 1e4 + (ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : posIn.get(id)!) + order.get(id)! * 1e-4]
    }))
    cols[c].sort((a, b) => key.get(a)! - key.get(b)!)
  }
  index()
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let c = 1; c < cols.length; c++) { sortCol(c, (id) => links.filter((l, i) => forward[i] && l.to === id).map((l) => posIn.get(l.from)!)); index() }
    for (let c = cols.length - 2; c >= 0; c--) { sortCol(c, (id) => links.filter((l, i) => forward[i] && l.from === id).map((l) => posIn.get(l.to)!)); index() }
  }
  const rowOf = new Map<string, number>()
  for (const col of cols) {
    const start = col.some((id) => lane.has(id)) ? 0 : 1
    col.forEach((id, i) => rowOf.set(id, start + i))
  }
  const rows = Math.max(1, ...[...rowOf.values()].map((r) => r + 1))
  const at = (c: number, r: number) => cols[c]?.some((id) => rowOf.get(id) === r) ?? false

  // Each edge's route and the channel, lane and gutter tracks it takes.
  const routes: LoopRoute[] = links.map((l, i) => {
    if (l.from === l.to) return 'self'
    if (back.has(i)) return 'back'
    const a = rank.get(l.from)!, b = rank.get(l.to)!, ra = rowOf.get(l.from)!, rb = rowOf.get(l.to)!
    if (b === a + 1) return 'adjacent'
    if (ra === rb && Array.from({ length: b - a - 1 }, (_, k) => a + 1 + k).every((c) => !at(c, ra))) return 'straight'
    return 'channel'
  })
  // Card sizes.
  const size = new Map<string, { w: number; h: number; text: string; badge: string; pill: string | null }>()
  for (const v of vertices) {
    const isEntry = v.id === entry
    const text = v.sub ? `${v.sub.members[0]} ↻ ${v.sub.members.length} steps` : v.id
    const badge = (isEntry ? '▶ ' : '') + (v.kind === 'subloop' ? 'SUB-LOOP' : KIND_LABEL[v.kind as VertexKind].toUpperCase())
    const pill = pillOf(v, isEntry)
    let w = Math.max(MIN_W, idWidth(text) + ID_PAD, 12 + pillWidth(badge) + 10 + (pill ? pillWidth(pill) : 0) + 12)
    // A card with many edges in or out grows, so its ports keep apart.
    const out = links.filter((l, i) => l.from === v.id && (routes[i] !== 'back' || rowOf.get(l.from) !== 0)).length
    const into = links.filter((l, i) => l.to === v.id && routes[i] !== 'self' && (routes[i] !== 'back' || rowOf.get(l.to) !== 0)).length
    let h = Math.max(CARD_H, 30 + Math.max(out, into) * 11)
    if (v.panel) {
      w = Math.max(w, ...v.panel.judges.map((j) => idWidth(j) + 56))
      h = PANEL_HEAD + v.panel.judges.length * JUDGE_H + 8
    }
    size.set(v.id, { w, h, text, badge, pill })
  }
  const colW = cols.map((col) => Math.max(MIN_W, ...col.map((id) => size.get(id)!.w)))
  const rowH = Array.from({ length: rows }, (_, r) => Math.max(CARD_H, ...vertices.filter((v) => rowOf.get(v.id) === r).map((v) => size.get(v.id)!.h)))

  const channel = links.map((l, i) => {
    if (routes[i] !== 'channel') return -1
    if (byId.get(l.to)!.kind === 'abort') return rows
    const ra = rowOf.get(l.from)!, rb = rowOf.get(l.to)!
    return Math.min(rows, Math.min(ra, rb) + 1)
  })
  const chanCount = new Array(rows + 1).fill(0)
  const chanTrack = links.map((_, i) => (channel[i] >= 0 ? chanCount[channel[i]]++ : -1))
  const straightCount = new Map<number, number>()
  const straightTrack = links.map((l, i) => {
    if (routes[i] !== 'straight') return -1
    const r = rowOf.get(l.from)!; const k = straightCount.get(r) ?? 0; straightCount.set(r, k + 1); return k
  })
  // Retries: the shorter span flies lower.
  const backIdx = links.map((_, i) => i).filter((i) => routes[i] === 'back')
    .sort((i, j) => (rank.get(links[i].from)! - rank.get(links[i].to)!) - (rank.get(links[j].from)! - rank.get(links[j].to)!) || i - j)
  const laneOf = new Map(backIdx.map((i, k) => [i, k]))
  // Gutter g lies after column g (g = -1: the left margin).
  const gutterUse = new Map<number, number[]>()
  const use = (g: number, i: number) => { gutterUse.set(g, [...(gutterUse.get(g) ?? []), i]) }
  const exitsRight = (i: number) => routes[i] === 'channel' || routes[i] === 'straight' || (routes[i] === 'back' && rowOf.get(links[i].from)! !== 0)
  const entersLeft = (i: number) => routes[i] === 'channel' || routes[i] === 'straight' || (routes[i] === 'back' && rowOf.get(links[i].to)! !== 0)
  links.forEach((l, i) => {
    if (exitsRight(i)) use(rank.get(l.from)!, i)
    if (entersLeft(i)) use(rank.get(l.to)! - 1, i)
  })
  const gutterW = (g: number) => {
    const n = gutterUse.get(g)?.length ?? 0
    const labels = links.filter((l, i) => routes[i] === 'adjacent' && rank.get(l.from) === g && l.label).map((l) => labelWidth(l.label) + 28)
    const self = links.some((l, i) => routes[i] === 'self' && rank.get(l.from) === g) ? 64 : 0
    // A busy gutter (many curves to the next column) widens, so its pills and curves keep apart.
    const busy = links.filter((l, i) => routes[i] === 'adjacent' && rank.get(l.from) === g).length
    return Math.max(g < 0 ? (n ? 24 : 0) : COL_GAP + Math.max(0, busy - 3) * 14, (n + 1) * TRACK + 24, self, ...labels)
  }

  // Coordinates.
  const overheadH = backIdx.length ? backIdx.length * LANE_STEP + 14 : 0
  const left = PAD + gutterW(-1)
  const colX: number[] = []
  for (let c = 0, x = left; c < cols.length; c++) { colX.push(x); x += colW[c] + gutterW(c) }
  const chanH = (k: number) => (k === rows ? (chanCount[k] ? 16 + chanCount[k] * TRACK : 0) : Math.max(ROW_GAP, 50 + chanCount[k] * TRACK))
  const top = PAD + overheadH + GAP0
  const rowY: number[] = []
  for (let r = 0, y = top; r < rows; r++) { rowY.push(y); y += rowH[r] + chanH(r + 1) }
  const chanTop = (k: number) => rowY[k - 1] + rowH[k - 1]

  const nodes: LoopNode[] = vertices.map((v) => {
    const s = size.get(v.id)!, c = rank.get(v.id)!, r = rowOf.get(v.id)!
    const x = colX[c], y = rowY[r], w = colW[c]
    return {
      id: v.id, kind: v.kind, col: c, row: r, entry: v.id === entry, lane: lane.has(v.id), text: s.text, badge: s.badge, pill: s.pill,
      x, y, w, h: s.h, sub: v.sub ?? null,
      judges: (v.panel?.judges ?? []).map((j, i) => ({ id: j, x: x + 12, y: y + PANEL_HEAD + i * JUDGE_H, w: w - 24, h: 20 })),
    }
  })
  const nodeOf = new Map(nodes.map((n) => [n.id, n]))

  // Ports: outgoing on a card's right, incoming on its left, retries of row 0 on its top; each side's ports spread by
  // where the other end sits.
  const portY = new Map<string, number>(), portX = new Map<string, number>()
  const spread = (id: string, side: 'R' | 'L' | 'T', items: { i: number; key: number }[]) => {
    const n = nodeOf.get(id)!
    items.sort((a, b) => a.key - b.key || a.i - b.i).forEach((it, k) => {
      if (side === 'T') portX.set(`${side}${it.i}`, n.x + n.w * (k + 1) / (items.length + 1))
      else {
        const span = n.judges.length ? Math.min(n.h - 16, 40) : n.h - 20
        portY.set(`${side}${it.i}`, n.y + (n.judges.length ? 12 : 10) + span * (k + 1) / (items.length + 1))
      }
    })
  }
  for (const n of nodes) {
    const keyOf = (other: string) => { const o = nodeOf.get(other)!; return o.y + o.h / 2 + o.x * 1e-3 }
    spread(n.id, 'R', links.flatMap((l, i) => (l.from === n.id && (routes[i] !== 'back' || exitsRight(i)) ? [{ i, key: routes[i] === 'self' ? 1e9 : routes[i] === 'back' ? -1e9 : keyOf(l.to) }] : [])))
    spread(n.id, 'L', links.flatMap((l, i) => (l.to === n.id && routes[i] !== 'self' && (routes[i] !== 'back' || entersLeft(i)) ? [{ i, key: routes[i] === 'back' ? -1e9 : keyOf(l.from) }] : [])))
    spread(n.id, 'T', links.flatMap((l, i) => (routes[i] === 'back' && ((l.from === n.id && !exitsRight(i)) || (l.to === n.id && !entersLeft(i))) ? [{ i: l.from === n.id ? i : i + 1e5, key: l.from === n.id ? 1 : 0 }] : [])))
  }
  const trackX = (g: number, i: number) => {
    const list = gutterUse.get(g) ?? []
    const gx = g < 0 ? PAD : colX[g] + colW[g]
    return gx + gutterW(g) * (list.indexOf(i) + 1) / (list.length + 1)
  }

  // Paths.
  const edges: LoopEdge[] = links.map((l, i) => {
    const a = nodeOf.get(l.from)!, b = nodeOf.get(l.to)!
    const route = routes[i]
    let pts: [number, number][]
    let path: string
    if (route === 'adjacent') {
      const x1 = a.x + a.w, y1 = portY.get(`R${i}`)!, x2 = b.x, y2 = portY.get(`L${i}`)!
      const dx = (x2 - x1) / 2
      const p = [[x1, y1], [x1 + dx, y1], [x2 - dx, y2], [x2, y2]]
      pts = Array.from({ length: 25 }, (_, k) => bez(k / 24, p))
      path = `M${r1(x1)},${r1(y1)} C${r1(x1 + dx)},${r1(y1)} ${r1(x2 - dx)},${r1(y2)} ${r1(x2)},${r1(y2)}`
    } else if (route === 'self') {
      const x = a.x + a.w, y = portY.get(`R${i}`)!
      pts = [[x, y - 9], [x + 30, y - 9], [x + 30, y + 9], [x, y + 9]]
      path = rounded(pts, 7)
    } else {
      const start: [number, number][] = [], end: [number, number][] = []
      let midY: number
      if (route === 'back') midY = PAD + overheadH - 10 - laneOf.get(i)! * LANE_STEP
      else if (route === 'straight') {
        const r = rowOf.get(l.from)!, n = straightCount.get(r)!
        midY = rowY[r] + rowH[r] / 2 + (straightTrack[i] - (n - 1) / 2) * TRACK
      } else midY = chanTop(channel[i]) + 38 + chanTrack[i] * TRACK
      if (exitsRight(i)) { const y1 = portY.get(`R${i}`)!, gx = trackX(rank.get(l.from)!, i); start.push([a.x + a.w, y1], [gx, y1], [gx, midY]) }
      else { const x1 = portX.get(`T${i}`)!; start.push([x1, a.y], [x1, midY]) }
      if (entersLeft(i)) { const y2 = portY.get(`L${i}`)!, gx = trackX(rank.get(l.to)! - 1, i); end.push([gx, midY], [gx, y2], [b.x, y2]) }
      else { const x2 = portX.get(`T${i + 1e5}`)!; end.push([x2, midY], [x2, b.y]) }
      pts = dedupe([...start, ...end])
      path = rounded(pts, 10)
    }
    return {
      key: `${l.from}>${l.to}#${i}`, from: l.from, to: l.to, on: l.on, label: l.label, maxRounds: l.maxRounds, exhausted: l.exhausted,
      route, path, points: pts.map(([x, y]) => [r1(x), r1(y)] as [number, number]), labelRect: null,
    }
  })

  // Frames: each loop body, and each judge panel.
  const frames: LoopFrame[] = []
  for (const body of bodiesOf(vertices, links)) {
    const ms = body.members.map((m) => nodeOf.get(m)!)
    const x0 = Math.min(...ms.map((m) => m.x)) - 16, y0 = Math.min(...ms.map((m) => m.y)) - 14
    const x1 = Math.max(...ms.map((m) => m.x + m.w)) + 16, y1 = Math.max(...ms.map((m) => m.y + m.h)) + 32
    const title = `Retry loop · ${body.maxRounds ? `≤${body.maxRounds} rounds` : 'unbounded by edge'}`
    // The title hangs in the frame's foot, under its first column, clear of the retry arcs that enter its cards' tops.
    let header: Rect = { x: x0 + 20, y: y1 - 24, w: labelWidth(title) + 22, h: LABEL_H + 2 }
    while (frames.some((f) => f.kind === 'retry-loop' && rectsOverlap(grow(f.header, 3), header))) header = { ...header, x: header.x + 24 }
    frames.push({ id: body.id, kind: 'retry-loop', members: body.members, maxRounds: body.maxRounds, title, x: x0, y: y0, w: x1 - x0, h: y1 - y0, header })
  }
  for (const n of nodes) if (n.kind === 'panel') {
    const p = byId.get(n.id)!.panel!
    frames.push({ id: `panel-${n.id}`, kind: 'panel', members: [...p.judges], maxRounds: null, title: `Judge panel · ${n.pill ?? ''}`, x: n.x, y: n.y, w: n.w, h: n.h, header: { x: n.x, y: n.y, w: n.w, h: PANEL_HEAD - 6 } })
  }

  // Labels: slide along the path to the first free spot, else spiral out from the middle.
  const cards = nodes.map((n) => grow(n, 6))
  const placed: Rect[] = frames.filter((f) => f.kind === 'retry-loop').map((f) => grow(f.header, 2))
  const FRACTIONS = [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78, 0.15, 0.85, 0.35, 0.65, 0.45, 0.55, 0.1, 0.9]
  for (const e of edges) {
    if (!e.label) continue
    const w = labelWidth(e.label), h = LABEL_H
    const free = (c: [number, number]) => { const r = { x: c[0] - w / 2, y: c[1] - h / 2, w, h }; return cards.every((k) => !rectsOverlap(k, r)) && placed.every((k) => !rectsOverlap(k, r)) ? r : null }
    let rect: Rect | null = null
    for (const f of FRACTIONS) { rect = free(along(e.points, f)); if (rect) break }
    const mid = along(e.points, 0.5)
    for (let rad = 12; !rect && rad < 2000; rad += 12) {
      for (const [dx, dy] of [[0, -1], [0, 1], [1, 0], [-1, 0], [1, -1], [-1, -1], [1, 1], [-1, 1]]) {
        rect = free([mid[0] + dx * rad, mid[1] + dy * rad * 0.6]); if (rect) break
      }
    }
    e.labelRect = { x: r1(rect!.x), y: r1(rect!.y), w, h }
    placed.push(grow(e.labelRect, 3))
  }

  // Bounds.
  const xs: number[] = [], ys: number[] = []
  const take = (r: Rect) => { xs.push(r.x, r.x + r.w); ys.push(r.y, r.y + r.h) }
  nodes.forEach(take); frames.forEach(take)
  for (const e of edges) { if (e.labelRect) take(e.labelRect); for (const [x, y] of e.points) { xs.push(x); ys.push(y) } }
  const x = Math.min(...xs) - PAD, y = Math.min(...ys) - PAD
  return { x: r1(x), y: r1(y), width: r1(Math.max(...xs) + PAD - x), height: r1(Math.max(...ys) + PAD - y), nodes, edges, frames }
}

function bez(t: number, p: number[][]): [number, number] {
  const u = 1 - t, k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return [p.reduce((s, q, j) => s + q[0] * k[j], 0), p.reduce((s, q, j) => s + q[1] * k[j], 0)]
}
function dedupe(pts: [number, number][]): [number, number][] {
  return pts.filter((p, i) => i === 0 || Math.abs(p[0] - pts[i - 1][0]) > 0.01 || Math.abs(p[1] - pts[i - 1][1]) > 0.01)
}
/** A polyline drawn with rounded corners. */
function rounded(pts: [number, number][], radius: number): string {
  let d = `M${r1(pts[0][0])},${r1(pts[0][1])}`
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1], [cx, cy] = pts[i], [nx, ny] = pts[i + 1]
    const l1 = Math.hypot(cx - px, cy - py), l2 = Math.hypot(nx - cx, ny - cy)
    const rr = Math.min(radius, l1 / 2, l2 / 2)
    const ax = cx - ((cx - px) / (l1 || 1)) * rr, ay = cy - ((cy - py) / (l1 || 1)) * rr
    const bx = cx + ((nx - cx) / (l2 || 1)) * rr, by = cy + ((ny - cy) / (l2 || 1)) * rr
    d += ` L${r1(ax)},${r1(ay)} Q${r1(cx)},${r1(cy)} ${r1(bx)},${r1(by)}`
  }
  const last = pts[pts.length - 1]
  return `${d} L${r1(last[0])},${r1(last[1])}`
}
/** The point a fraction of the way along a polyline. */
export function along(pts: [number, number][], f: number): [number, number] {
  const seg = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]))
  let want = seg.reduce((a, b) => a + b, 0) * f
  for (let i = 0; i < seg.length; i++) {
    if (want <= seg[i] || i === seg.length - 1) {
      const t = seg[i] ? Math.min(1, want / seg[i]) : 0
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t]
    }
    want -= seg[i]
  }
  return pts[0]
}
