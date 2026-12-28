// What bounds each loop, read from its topology and nothing else.
import type { GraphTopology } from './loop-control'
import { loopBodies } from './loop-graph-layout'

export interface LoopRule {
  graph: string
  name: string
  /** One per retry edge: where it runs, its round limit, and where the run goes when the limit is used up. */
  loops: { from: string; to: string; maxRounds: number | null; onExhausted: string | null }[]
  /** Judge and panel steps the topology declares. */
  verifiers: string[]
  /** Steps that end a run. */
  exits: string[]
}

export function loopRules(graphs: readonly GraphTopology[]): LoopRule[] {
  return graphs.flatMap((g) => {
    const bodies = loopBodies(g)
    if (!bodies.length) return []
    const retries = g.edges.filter((e) => e.max_rounds !== undefined)
    return [{
      graph: g.id,
      name: g.name,
      loops: retries.map((e) => ({ from: e.from, to: e.to, maxRounds: e.max_rounds ?? null, onExhausted: e.on_exhausted ?? null })),
      verifiers: [...g.nodes.filter((n) => n.kind === 'judge').map((n) => n.id), ...g.panels.map((p) => p.id)],
      exits: g.nodes.filter((n) => n.kind === 'deliver' || n.kind === 'abort').map((n) => n.id),
    }]
  })
}
