// Spec 0076: where each step of a loop graph sits on /loops (LoopGraphSvg.tsx draws it). Pure and deterministic: the
// same topology, and the same loops folded, always give the same picture. A layered (Sugiyama-style) layout:
//
// - Ranks. A depth-first walk from the entry, in the graph file's edge order, finds the edges that go back (the retries);
//   every other edge points forward, and each step sits in the column of its longest path from the entry.
// - Rows. Spec 0079: every forward edge longer than one column leaves a placeholder in each column it passes, so each
//   edge crosses one gutter at a time; two such segments in a gutter whose edges share no step cross exactly when their
//   ends swap order. Each column is ordered by barycentre sweeps, then by swaps and moves (from the sweeps' order and from
//   seeded shuffles of it, within a fixed budget) that lower that count, then keep the main lane (from the entry, each
//   step's first PASS or plain edge, else YES, never to an abort) on one row, an abort's placeholders under every card
//   (the bottom lane), aborts and deliveries last and the edges short. A step that ends the run may move to a later
//   column where that untangles more. Every card in a row is top-aligned.
// - Cards. A column is as wide as its widest card, and a card as wide as its full id, its kind badge and its status pill:
//   no id is ever cut short.
// - Edges. A curve across each gutter (horizontal at both ends, so two curves cross only where their ends swap), a
//   straight run through each column a placeholder holds; none crosses a card. A retry leaves through its card's top
//   and arcs back over every card in a lane of its own when its card tops its column (else it runs up a gutter track);
//   where an arc would leave a crossing, the retry is drawn back through the columns instead ('return'). A step's edge
//   to itself is a small bracket on its right. countEdgeCrossings checks the result exactly (tests/spec0079.test.ts).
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
export type LoopRoute = 'adjacent' | 'straight' | 'channel' | 'back' | 'return' | 'self'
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
const DUMMY_H = 16
const DUMMY_GAP = 26
const RESTARTS = 40
/** How many column orderings one drawing may try in all: a graph that cannot be untangled stops there. */
const BUDGET = 200
const JUDGE_H = 26
const PANEL_HEAD = 62

/** The width a full id needs at the card's 13px monospace. */
export const idWidth = (s: string) => Math.ceil(s.length * ID_CHAR)
const pillWidth = (s: string) => Math.ceil(s.length * SMALL_CHAR + 14)
export const labelWidth = (s: string) => Math.ceil(s.length * LABEL_CHAR + 16)
const r1 = (n: number) => Math.round(n * 10) / 10
const bits = (m: number) => { let n = 0; for (; m; m &= m - 1) n++; return n }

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
  return components(vertices.map((v) => v.id), links).filter((c) => c.length > 1 || links.some((l) => l.from === c[0] && l.to === c[0])).map((members) => {
    const inside = new Set(members)
    const caps = links.filter((l) => inside.has(l.from) && inside.has(l.to) && l.maxRounds).map((l) => l.maxRounds!)
    return { id: `loop-${members[0]}`, members, maxRounds: caps.length ? Math.max(...caps) : null }
  })
}

/** The retry loops of a graph: each strongly connected set of two or more steps, or one step with an edge to itself,
 * with its round cap. */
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
export const LOOP_FILTER_LABELS: Readonly<Record<LoopFilter, string>> = { all: 'All', operational: 'Operational', nested: 'Nested & multi-round' }
export function filterLoops<T extends Pick<GraphTopology, 'name' | 'entry' | 'nodes' | 'panels' | 'edges' | 'max_rounds'>>(graphs: readonly T[], f: LoopFilter): T[] {
  if (f === 'all') return [...graphs]
  return graphs.filter((g) => { const c = graphClass(g); return f === 'operational' ? c.operational : c.nested || c.multiRound })
}

// --- the layout ---------------------------------------------------------------------------------------------------------

const clipPill = (s: string) => (s.length > 24 ? s.slice(0, 23) + '…' : s)
function pillOf(v: Vertex, entry: boolean): string | null {
  if (v.sub) return v.sub.maxRounds ? `≤${v.sub.maxRounds} rounds` : `${v.sub.members.length} step${v.sub.members.length === 1 ? '' : 's'}`
  if (v.panel) return v.panel.join === 'quorum' ? `quorum ${v.panel.quorum ?? '?'}/${v.panel.judges.length}` : `all ${v.panel.judges.length} pass`
  const n = v.node!
  if (n.kind === 'deliver') return 'delivers'
  if (n.kind === 'abort') return 'stops run'
  const who = n.agent ?? n.engine ?? n.model
  return who ? clipPill(who) : entry ? 'entry' : null
}

const drawn = new Map<string, LoopLayout>()
/** Lays out a graph; `collapsed` names the loop bodies (by LoopBody id) drawn folded into one sub-loop card. The same
 *  graph and folds give the same drawing, so the last few are kept rather than untangled again. */
export function layoutLoopGraph(t: Topology, o: { collapsed?: readonly string[] } = {}): LoopLayout {
  const key = JSON.stringify([t.entry, t.nodes, t.edges, t.panels, o.collapsed ?? []])
  const hit = drawn.get(key)
  if (hit) return hit
  const l = untangle(t, o)
  if (drawn.size >= 64) drawn.delete(drawn.keys().next().value!)
  drawn.set(key, l)
  return l
}

function untangle(t: Topology, o: { collapsed?: readonly string[] }): LoopLayout {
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

  // Columns. A forward edge longer than one column leaves a placeholder ("dummy") in each column it passes, so every
  // forward edge is drawn one gutter at a time; so does a retry drawn back through the columns (`ret`) rather than over
  // them. An edge to an abort keeps its placeholders under every card (the bottom lane); the main lane's step keeps the
  // top of its column. Each column is then ordered to untangle them.
  let budget = BUDGET
  const arrange = (rank: Map<string, number>, ret: ReadonlySet<number>) => {
    budget--
    const cols: string[][] = []
    for (const v of vertices) (cols[rank.get(v.id)!] ??= []).push(v.id)
    for (let c = 0; c < cols.length; c++) cols[c] ??= []
    const toAbort = links.map((l, i) => forward[i] && byId.get(l.to)!.kind === 'abort' && rank.get(l.to)! - rank.get(l.from)! > 1)
    const dummyOf = new Map<string, { i: number; c: number; bottom: boolean }>()
    // Each chain runs left to right: a forward edge from its source, a retry drawn back from its target.
    const chain = links.map((l, i) => {
      if (!forward[i] && !ret.has(i)) return [] as string[]
      const [a, b] = ret.has(i) ? [l.to, l.from] : [l.from, l.to]
      const ids = [a]
      for (let c = rank.get(a)! + 1; c < rank.get(b)!; c++) {
        const d = `\u0000${i}@${c}`
        dummyOf.set(d, { i, c, bottom: toAbort[i] }); cols[c].push(d); ids.push(d)
      }
      return [...ids, b]
    })
    // The segments in each gutter (gutter g lies between column g and g + 1).
    const segs: { p: string; q: string; i: number }[][] = cols.map(() => [])
    const colOf = (id: string) => dummyOf.get(id)?.c ?? rank.get(id)!
    chain.forEach((ids, i) => { for (let k = 1; k < ids.length; k++) segs[colOf(ids[k - 1])].push({ p: ids[k - 1], q: ids[k], i }) })
    const l0 = (id: string) => (dummyOf.has(id) ? links[dummyOf.get(id)!.i].from : id)
    const ends = (i: number) => [links[i].from, links[i].to]
    const sharesEnd = (i: number, j: number) => { const [a, b] = ends(i), [c, d] = ends(j); return a === c || a === d || b === c || b === d }
    const isBottom = (id: string) => dummyOf.get(id)?.bottom ?? false
    const sink = (id: string) => { if (dummyOf.has(id)) return 0; const k = byId.get(id)!.kind; return k === 'abort' ? 2 : k === 'deliver' && !lane.has(id) ? 1 : 0 }
    const backEnds = links.flatMap((l, i) => (back.has(i) && !ret.has(i) ? [l.from, l.to] : []))

    const posIn = new Map<string, number>()
    const index = () => { for (const col of cols) col.forEach((id, i) => posIn.set(id, i)) }
    // Barycentre sweeps first: the lane on top, the bottom lane under the rest, aborts and deliveries last.
    const group = (id: string) => (lane.has(id) ? 0 : isBottom(id) ? 2 : 1)
    const sortCol = (c: number, near: (id: string) => number[]) => {
      const key = new Map(cols[c].map((id) => {
        const ns = near(id)
        return [id, group(id) * 1e7 + sink(id) * 1e4 + (ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : posIn.get(id)!) + (order.get(l0(id)) ?? 0) * 1e-4]
      }))
      cols[c].sort((a, b) => key.get(a)! - key.get(b)!)
    }
    index()
    for (let sweep = 0; sweep < 4; sweep++) {
      for (let c = 1; c < cols.length; c++) { sortCol(c, (id) => segs[c - 1].filter((s) => s.q === id).map((s) => posIn.get(s.p)!)); index() }
      for (let c = cols.length - 2; c >= 0; c--) { sortCol(c, (id) => segs[c].filter((s) => s.p === id).map((s) => posIn.get(s.q)!)); index() }
    }
    // Then the crossings themselves: two segments in a gutter whose edges share no step cross exactly when their ends
    // swap order; a retry arcs over the cards only from the top of its column. Swaps and moves inside a column that lower
    // that count (then lift deliveries and aborts down, then shorten the edges) are kept, until none does.
    const gutterCost = (g: number) => {
      const { x, near, span } = gutterKnots(g)
      return x * 1000 + near * 40 + span
    }
    const gutterKnots = (g: number) => {
      let x = 0, near = 0, span = 0
      const s = segs[g] ?? []
      for (let a = 0; a < s.length; a++) {
        span += Math.abs(posIn.get(s[a].p)! - posIn.get(s[a].q)!)
        for (let b = a + 1; b < s.length; b++) {
          if (s[a].i === s[b].i) continue
          // Two edges to (or from) one step may cross without counting, but they had better not.
          if ((posIn.get(s[a].p)! - posIn.get(s[b].p)!) * (posIn.get(s[a].q)! - posIn.get(s[b].q)!) < 0) { if (sharesEnd(s[a].i, s[b].i)) near++; else x++ }
        }
      }
      return { x, near, span }
    }
    // What is left to untangle: crossings, and retries that cannot leave from the top of their column.
    const knots = () => cols.reduce((n, _, c) => n + gutterKnots(c).x, 0) + backEnds.filter((id) => posIn.get(id) !== 0).length
    const colCost = (c: number) => {
      let cost = 0
      for (const id of backEnds) if (rank.get(id) === c && posIn.get(id) !== 0) cost += 1000
      cols[c].forEach((id, k) => {
        if (lane.has(id)) cost += k * 300
        for (let j = k + 1; j < cols[c].length; j++) {
          if (sink(id) > sink(cols[c][j])) cost += 5
          if (isBottom(id) && !isBottom(cols[c][j])) cost += 300
        }
      })
      return cost
    }
    const around = (c: number) => gutterCost(c - 1) + gutterCost(c) + colCost(c)
    const reindex = (c: number) => cols[c].forEach((id, i) => posIn.set(id, i))
    const descend = () => {
      for (let pass = 0; pass < 24; pass++) {
        let better = false
        for (let c = 0; c < cols.length; c++) {
          const col = cols[c]
          for (let a = 0; a < col.length; a++) for (let b = 0; b < col.length; b++) {
            if (a === b) continue
            const before = around(c), saved = [...col]
            if (a < b) { const t = col[a]; col[a] = col[b]; col[b] = t } else { const [m] = col.splice(a, 1); col.splice(b, 0, m) }
            reindex(c)
            if (around(c) < before) better = true
            else { col.splice(0, col.length, ...saved); reindex(c) }
          }
        }
        if (!better) break
      }
      return cols.reduce((sum, _, c) => sum + gutterCost(c) + colCost(c), 0)
    }
    // From the sweeps' order, then (while any crossing is left) from seeded shuffles of it: the cheapest order wins, and the
    // same graph always gets the same one.
    let best = descend(), bestCols = cols.map((col) => [...col])
    const seed = [...cols.map((col) => [...col])]
    let rand = 0x9e3779b9
    const next = () => { rand ^= rand << 13; rand ^= rand >>> 17; rand ^= rand << 5; return (rand >>> 0) / 2 ** 32 }
    for (let k = 0; k < RESTARTS && knots() > 0 && budget > 0; k++, budget--) {
      seed.forEach((col, c) => {
        const s = [...col]
        for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [s[i], s[j]] = [s[j], s[i]] }
        cols[c] = s; reindex(c)
      })
      const cost = descend()
      if (cost < best) { best = cost; bestCols = cols.map((col) => [...col]) }
      bestCols.forEach((col, c) => { cols[c] = col; reindex(c) })
    }
    bestCols.forEach((col, c) => { cols[c] = col; reindex(c) })
    return { cols, dummyOf, chain, segs, ret, rank, knots: knots() }
  }
  // A step that ends the run (no edge out) may sit further right, which can free a step two edges both reach: each is
  // tried in each later column, kept where it untangles more.
  const pushSinks = (rk: Map<string, number>, ret: ReadonlySet<number>) => {
    let got = arrange(rk, ret)
    const lastCol = got.cols.length
    for (const v of vertices) {
      if (!got.knots) break
      if (v.id === entry) continue
      for (let c = got.rank.get(v.id)! + 1; c <= lastCol; c++) {
        const rk2 = new Map(got.rank).set(v.id, c)
        if (links.some((l, i) => forward[i] && rk2.get(l.to)! <= rk2.get(l.from)!)) break
        const tried = arrange(rk2, ret)
        if (tried.knots < got.knots) got = tried
      }
    }
    return got
  }
  // Retries arc over the cards; only where that leaves a crossing is one (then two...) drawn back through the columns.
  const backList = links.map((_, i) => i).filter((i) => back.has(i))
  const masks = Array.from({ length: backList.length <= 4 ? 2 ** backList.length : 1 }, (_, m) => m)
    .sort((a, b) => bits(a) - bits(b) || a - b)
  let arranged = pushSinks(new Map(rank), new Set())
  for (const m of masks.slice(1)) {
    if (!arranged.knots) break
    const tried = pushSinks(new Map(rank), new Set(backList.filter((_, k) => m & (1 << k))))
    if (tried.knots < arranged.knots) arranged = tried
  }
  const { cols, dummyOf, chain, segs, ret } = arranged
  for (const [id, c] of arranged.rank) rank.set(id, c)
  const isBottom = (id: string) => dummyOf.get(id)?.bottom ?? false

  // Rows: the lane's steps share a row (an edge may pass over it, so it need not be the top one); a column off the lane
  // starts a row below it; the placeholders closing a column on the way to an abort run under every card (the bottom lane).
  const onLane = (id: string) => lane.has(id) || (dummyOf.has(id) && !ret.has(dummyOf.get(id)!.i) && lane.has(links[dummyOf.get(id)!.i].from) && lane.has(links[dummyOf.get(id)!.i].to))
  const laneAt = cols.map((col) => col.findIndex(onLane))
  const laneRow = Math.max(0, ...laneAt)
  const tail = cols.map((col) => { let k = col.length; while (k > 0 && isBottom(col[k - 1])) k--; return k })
  const rowOf = new Map<string, number>()
  cols.forEach((col, c) => col.slice(0, tail[c]).forEach((id, k) => rowOf.set(id, (laneAt[c] >= 0 ? laneRow - laneAt[c] : laneRow + 1) + k)))
  const cardRows = Math.max(1, ...[...rowOf.values()].map((r) => r + 1))
  cols.forEach((col, c) => col.slice(tail[c]).forEach((id, k) => rowOf.set(id, cardRows + k)))
  const rows = Math.max(1, ...[...rowOf.values()].map((r) => r + 1))
  const top0 = new Set(cols.map((col) => col[0]).filter(Boolean))

  // Each edge's route.
  const routes: LoopRoute[] = links.map((l, i) => {
    if (l.from === l.to) return 'self'
    if (ret.has(i)) return 'return'
    if (back.has(i)) return 'back'
    if (chain[i].length === 2) return 'adjacent'
    return chain[i].every((id) => rowOf.get(id) === rowOf.get(l.from)) ? 'straight' : 'channel'
  })
  const exitsRight = (i: number) => routes[i] === 'back' && !top0.has(links[i].from)
  const entersLeft = (i: number) => routes[i] === 'back' && !top0.has(links[i].to)
  // Which card a chain leaves by its right side, and which it reaches by its left.
  const rightOf = (i: number) => (chain[i].length ? chain[i][0] : exitsRight(i) || routes[i] === 'self' ? links[i].from : null)
  const leftOf = (i: number) => (chain[i].length ? chain[i][chain[i].length - 1] : entersLeft(i) ? links[i].to : null)
  // Card sizes.
  const size = new Map<string, { w: number; h: number; text: string; badge: string; pill: string | null }>()
  for (const v of vertices) {
    const isEntry = v.id === entry
    const text = v.sub ? `${v.sub.members[0]} ↻ ${v.sub.members.length} step${v.sub.members.length === 1 ? '' : 's'}` : v.id
    const badge = (isEntry ? '▶ ' : '') + (v.kind === 'subloop' ? 'SUB-LOOP' : KIND_LABEL[v.kind as VertexKind].toUpperCase())
    const pill = pillOf(v, isEntry)
    let w = Math.max(MIN_W, idWidth(text) + ID_PAD, 12 + pillWidth(badge) + 10 + (pill ? pillWidth(pill) : 0) + 12)
    // A card with many edges in or out grows, so its ports keep apart.
    const out = links.filter((_, i) => rightOf(i) === v.id).length
    const into = links.filter((_, i) => leftOf(i) === v.id).length
    let h = Math.max(CARD_H, 30 + Math.max(out, into) * 11)
    if (v.panel) {
      w = Math.max(w, ...v.panel.judges.map((j) => idWidth(j) + 56))
      h = PANEL_HEAD + v.panel.judges.length * JUDGE_H + 8
    }
    size.set(v.id, { w, h, text, badge, pill })
  }
  const colW = cols.map((col) => Math.max(MIN_W, ...col.filter((id) => byId.has(id)).map((id) => size.get(id)!.w)))
  const hasCard = (r: number) => vertices.some((v) => rowOf.get(v.id) === r)
  const rowH = Array.from({ length: rows }, (_, r) => (hasCard(r) ? Math.max(CARD_H, ...vertices.filter((v) => rowOf.get(v.id) === r).map((v) => size.get(v.id)!.h)) : DUMMY_H))

  // Retries: the shorter span flies lower.
  const backIdx = links.map((_, i) => i).filter((i) => routes[i] === 'back')
    .sort((i, j) => (rank.get(links[i].from)! - rank.get(links[i].to)!) - (rank.get(links[j].from)! - rank.get(links[j].to)!) || i - j)
  const laneOf = new Map(backIdx.map((i, k) => [i, k]))
  // A retry that cannot leave (or reach) its card's top runs up (or down) a track in a gutter (g = -1: the left margin).
  const gutterUse = new Map<number, number[]>()
  const use = (g: number, i: number) => { gutterUse.set(g, [...(gutterUse.get(g) ?? []), i]) }
  links.forEach((l, i) => {
    if (exitsRight(i)) use(rank.get(l.from)!, i)
    if (entersLeft(i)) use(rank.get(l.to)! - 1, i)
  })
  const gutterW = (g: number) => {
    const n = gutterUse.get(g)?.length ?? 0
    const labels = links.filter((l, i) => routes[i] === 'adjacent' && rank.get(l.from) === g && l.label).map((l) => labelWidth(l.label) + 28)
    const self = links.some((l, i) => routes[i] === 'self' && rank.get(l.from) === g) ? 64 : 0
    // A busy gutter (many curves to the next column) widens, so its pills and curves keep apart.
    const busy = segs[g]?.length ?? 0
    return Math.max(g < 0 ? (n ? 24 : 0) : COL_GAP + Math.max(0, busy - 3) * 14, (n + 1) * TRACK + 24, self, ...labels)
  }

  // Coordinates.
  const overheadH = backIdx.length ? backIdx.length * LANE_STEP + 14 : 0
  const left = PAD + gutterW(-1)
  const colX: number[] = []
  for (let c = 0, x = left; c < cols.length; c++) { colX.push(x); x += colW[c] + gutterW(c) }
  const top = PAD + overheadH + GAP0
  const rowY: number[] = []
  for (let r = 0, y = top; r < rows; r++) { rowY.push(y); y += rowH[r] + (r + 1 < rows && hasCard(r) && hasCard(r + 1) ? ROW_GAP : DUMMY_GAP) }
  const dummyY = (id: string) => { const r = rowOf.get(id)!; return rowY[r] + Math.min(rowH[r], CARD_H) / 2 }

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

  // Ports: outgoing on a card's right, incoming on its left, retries from a column's top on its top; each side's ports
  // in the order of the next step (or placeholder) along each edge, so edges leaving one card never cross by its side.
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
    spread(n.id, 'R', links.flatMap((_, i) => (rightOf(i) !== n.id ? [] : [{ i, key: routes[i] === 'self' ? 1e9 : routes[i] === 'back' ? -1e9 : rowOf.get(chain[i][1])! }])))
    spread(n.id, 'L', links.flatMap((_, i) => (leftOf(i) !== n.id ? [] : [{ i, key: routes[i] === 'back' ? -1e9 : rowOf.get(chain[i][chain[i].length - 2])! }])))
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
    if (route === 'self') {
      const x = a.x + a.w, y = portY.get(`R${i}`)!
      pts = [[x, y - 9], [x + 30, y - 9], [x + 30, y + 9], [x, y + 9]]
      path = rounded(pts, 7)
    } else if (route !== 'back') {
      // Card or placeholder to the next, one gutter at a time: a curve across each gutter, a straight run through each
      // column a placeholder holds. A retry drawn back runs the same chain right to left.
      const lc = nodeOf.get(chain[i][0])!, rc = nodeOf.get(chain[i][chain[i].length - 1])!
      let stops: [number, number][] = [[lc.x + lc.w, portY.get(`R${i}`)!]], curve: boolean[] = []
      for (const d of chain[i].slice(1, -1)) { const c = dummyOf.get(d)!.c, y = dummyY(d); stops.push([colX[c], y], [colX[c] + colW[c], y]); curve.push(true, false) }
      stops.push([rc.x, portY.get(`L${i}`)!]); curve.push(true)
      if (route === 'return') { stops = stops.reverse(); curve = curve.reverse() }
      pts = [[stops[0][0], stops[0][1]]]
      path = `M${r1(stops[0][0])},${r1(stops[0][1])}`
      for (let k = 1; k < stops.length; k++) {
        const [x1, y1] = stops[k - 1], [x2, y2] = stops[k]
        if (curve[k - 1]) {
          const dx = (x2 - x1) / 2, p = [[x1, y1], [x1 + dx, y1], [x2 - dx, y2], [x2, y2]]
          for (let s = 1; s <= 24; s++) pts.push(bez(s / 24, p))
          path += ` C${r1(x1 + dx)},${r1(y1)} ${r1(x2 - dx)},${r1(y2)} ${r1(x2)},${r1(y2)}`
        } else { pts.push([x2, y2]); path += ` L${r1(x2)},${r1(y2)}` }
      }
    } else {
      const start: [number, number][] = [], end: [number, number][] = []
      const midY = PAD + overheadH - 10 - laneOf.get(i)! * LANE_STEP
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

// --- crossings (spec 0079) ----------------------------------------------------------------------------------------------

/** Where two segments cross inside both (an end touching the other segment does not count), else null. */
export function segmentCrossing(p: [number, number], q: [number, number], r: [number, number], s: [number, number]): [number, number] | null {
  const dx1 = q[0] - p[0], dy1 = q[1] - p[1], dx2 = s[0] - r[0], dy2 = s[1] - r[1]
  const den = dx1 * dy2 - dy1 * dx2
  if (Math.abs(den) < 1e-9) return null
  const t = ((r[0] - p[0]) * dy2 - (r[1] - p[1]) * dx2) / den
  const u = ((r[0] - p[0]) * dy1 - (r[1] - p[1]) * dx1) / den
  const eps = 1e-6
  return t > eps && t < 1 - eps && u > eps && u < 1 - eps ? [p[0] + t * dx1, p[1] + t * dy1] : null
}

export interface EdgeCrossing { a: string; b: string; at: [number, number] }
/** Every point where two edges that share no step cross, by exact segment intersection of their polylines. */
export function edgeCrossings(l: Pick<LoopLayout, 'edges'>): EdgeCrossing[] {
  const out: EdgeCrossing[] = []
  for (let i = 0; i < l.edges.length; i++) for (let j = i + 1; j < l.edges.length; j++) {
    const e = l.edges[i], f = l.edges[j]
    if (e.from === f.from || e.from === f.to || e.to === f.from || e.to === f.to) continue
    const seen: [number, number][] = []
    for (let a = 1; a < e.points.length; a++) for (let b = 1; b < f.points.length; b++) {
      const at = segmentCrossing(e.points[a - 1], e.points[a], f.points[b - 1], f.points[b])
      if (at && !seen.some((s) => Math.hypot(s[0] - at[0], s[1] - at[1]) < 0.5)) { seen.push(at); out.push({ a: e.key, b: f.key, at }) }
    }
  }
  return out
}
/** How many times edges that share no step cross each other: 0 is a planar drawing. */
export const countEdgeCrossings = (l: Pick<LoopLayout, 'edges'>) => edgeCrossings(l).length
