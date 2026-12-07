// Spec 0069: what /facts' first-screen dock shows, beside the 3D graph. Pure, so the server, the browser and the tests
// agree:
//   waffleShares  the evidence-grade waffle (XR-T03) as 100 squares, each 1% of the facts drawn, shared by largest
//                 remainder so the squares always add up; with no fact every square is empty and every count 0.
//   dockFocus     the node the dock and the 3D stage spotlight (XR-T02): the hovered node, else the picked one, else the
//                 node of the newest agent event drawn, else the busiest hub; with no node, none.
//   dockFact      the fact whose proof trail the dock shows (XR-T04): the newest event's fact when it touches the
//                 focus, else the focus's own first relationship, else its first value.
//   dockGraph     the nodes, hubs and 1-hop neighbours the dock reads, from the living graph in the browser or the static
//                 graph the server draws, so the dock is on the first paint either way.
import type { Fact, TrustGrade } from '@/lib/hub'
import { GRADE_ORDER, type HubActivityEvent } from '@/lib/hub-activity-stream'

export interface DockGraph { nodes: { id: string; kind: 'entity' | 'literal'; name: string }[]; hubs: string[]; near: Map<string, Set<string>> }
const HUBS = 12

/** The living graph's own hubs; a static graph's busiest entities stand in for them. */
export function dockGraph(g: { nodes: readonly { id: string; kind: 'entity' | 'literal'; degree: number; name?: string; label: string }[]; edges: readonly { from: string; to: string }[]; hubs?: readonly string[] }): DockGraph {
  const near = new Map<string, Set<string>>()
  const add = (a: string, b: string) => { if (!near.has(a)) near.set(a, new Set()); near.get(a)!.add(b) }
  for (const e of g.edges) { add(e.from, e.to); add(e.to, e.from) }
  const hubs = g.hubs ? [...g.hubs] : g.nodes.filter((n) => n.kind === 'entity').sort((a, b) => b.degree - a.degree || (a.id < b.id ? -1 : 1)).slice(0, HUBS).map((n) => n.id)
  return { nodes: g.nodes.map((n) => ({ id: n.id, kind: n.kind, name: n.name ?? n.label })), hubs, near }
}

export const WAFFLE_SQUARES = 100

export interface WaffleShare { grade: TrustGrade; count: number; squares: number }
export interface DockWaffle { total: number; shares: WaffleShare[]; squares: (TrustGrade | null)[] }

export function waffleShares(facts: readonly Pick<Fact, 'trust_grade'>[], n = WAFFLE_SQUARES): DockWaffle {
  const counts = new Map<TrustGrade, number>(GRADE_ORDER.map((g) => [g, 0]))
  for (const f of facts) counts.set(f.trust_grade, (counts.get(f.trust_grade) ?? 0) + 1)
  const total = facts.length
  const raw = GRADE_ORDER.map((g) => ({ grade: g, count: counts.get(g)!, exact: total ? (counts.get(g)! * n) / total : 0 }))
  const shares = raw.map((r) => ({ grade: r.grade, count: r.count, squares: Math.floor(r.exact) }))
  let left = total ? n - shares.reduce((s, x) => s + x.squares, 0) : 0
  // The squares left go to the largest remainders, ties to the better grade.
  for (const i of raw.map((r, i) => ({ i, rem: r.exact - Math.floor(r.exact) })).sort((a, b) => b.rem - a.rem || a.i - b.i).map((x) => x.i)) {
    if (left <= 0) break
    if (raw[i].count) { shares[i].squares++; left-- }
  }
  const squares: (TrustGrade | null)[] = shares.flatMap((s) => Array<TrustGrade | null>(s.squares).fill(s.grade))
  while (squares.length < n) squares.push(null)
  return { total, shares, squares }
}

export type DockFocusSource = 'hover' | 'selected' | 'event' | 'hub' | 'none'

/** The newest event whose node (or target) is drawn, and that node. */
export function latestEventNode(events: readonly HubActivityEvent[], drawn: ReadonlySet<string>): { event: HubActivityEvent; node: string } | null {
  let best: { event: HubActivityEvent; node: string } | null = null
  for (const e of events) {
    const node = [e.nodeId, e.target].find((x): x is string => !!x && drawn.has(x))
    if (node && (!best || e.at > best.event.at)) best = { event: e, node }
  }
  return best
}

export function dockFocus(o: { hover: string | null; selected: string | null; eventNode: string | null; hubs: readonly string[]; drawn: ReadonlySet<string> }): { id: string | null; source: DockFocusSource } {
  if (o.hover && o.drawn.has(o.hover)) return { id: o.hover, source: 'hover' }
  if (o.selected && o.drawn.has(o.selected)) return { id: o.selected, source: 'selected' }
  if (o.eventNode && o.drawn.has(o.eventNode)) return { id: o.eventNode, source: 'event' }
  const hub = o.hubs.find((h) => o.drawn.has(h))
  return hub ? { id: hub, source: 'hub' } : { id: null, source: 'none' }
}

export function dockFact(focus: string | null, facts: readonly Fact[], event: HubActivityEvent | null): Fact | null {
  if (!focus) return null
  const touches = (f: Fact) => f.subject_id === focus || f.object_value === focus
  const fromEvent = event?.factId ? facts.find((f) => f.fact_id === event.factId && touches(f)) : undefined
  if (fromEvent) return fromEvent
  const mine = facts.filter(touches)
  const subjects = new Set(facts.map((f) => f.subject_id))
  // A relationship (its object another entity) before a plain value; the active before the superseded.
  const rank = (f: Fact) => (f.superseded_at ? 2 : 0) + (subjects.has(f.object_value) || f.subject_id !== focus ? 0 : 1)
  return [...mine].sort((a, b) => rank(a) - rank(b) || (a.fact_id < b.fact_id ? -1 : a.fact_id > b.fact_id ? 1 : 0))[0] ?? null
}

/** Spec 0070 (XR-T03, live): the waffle's squares the agents' events touched. A fact is touched when an event names it
 *  (its fact id) or acts on its subject (the event's node or target). Each grade lights as many of its own squares as its
 *  touched share of that grade, at least one when any fact of it was touched; so as the stream replays or brings events
 *  the grade cells light and count up, and with no event none is lit. */
export interface WaffleLive { total: number; byGrade: Record<TrustGrade, number>; cells: boolean[] }
export function waffleLive(facts: readonly Pick<Fact, 'fact_id' | 'subject_id' | 'trust_grade'>[], w: DockWaffle, events: readonly Pick<HubActivityEvent, 'factId' | 'nodeId' | 'target'>[]): WaffleLive {
  const byGrade = Object.fromEntries(GRADE_ORDER.map((g) => [g, 0])) as Record<TrustGrade, number>
  const cells = w.squares.map(() => false)
  if (!events.length || !facts.length) return { total: 0, byGrade, cells }
  const ids = new Set<string>(), nodes = new Set<string>()
  for (const e of events) { if (e.factId) ids.add(e.factId); if (e.nodeId) nodes.add(e.nodeId); if (e.target) nodes.add(e.target) }
  let total = 0
  for (const f of facts) if (ids.has(f.fact_id) || nodes.has(f.subject_id)) { byGrade[f.trust_grade] = (byGrade[f.trust_grade] ?? 0) + 1; total++ }
  for (const s of w.shares) {
    const t = byGrade[s.grade]
    if (!t || !s.squares) continue
    const lit = Math.min(s.squares, Math.max(1, Math.round((t / s.count) * s.squares)))
    const first = w.squares.indexOf(s.grade)
    for (let i = 0; i < lit; i++) cells[first + i] = true
  }
  return { total, byGrade, cells }
}
