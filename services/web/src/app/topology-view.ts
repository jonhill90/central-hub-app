// The loop graph topologies /loops and /graphs draw: loop-engine's own when it answers, else the copy this build ships
// with, and a note saying which and why.
import { BUNDLED_GRAPHS, graphsOrBundled } from '@/lib/bundled-graphs'
import type { GraphTopology } from '@/lib/loop-control'
import { viewGraphs, viewTopology } from './runs/control'

const TOPOLOGY_MAX = 40
const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

export async function topologyView(): Promise<{ topologies: GraphTopology[]; source: 'live' | 'bundled'; note: string | null }> {
  const live = await settle(viewGraphs())
  const { graphs, source } = graphsOrBundled(live?.graphs)
  if (source !== 'live') {
    const note = `${live?.note ?? 'loop-engine could not be asked for its graphs.'} These are the graphs this build ships with; a run starts only once loop control is on.`
    return { topologies: [...BUNDLED_GRAPHS], source, note }
  }
  const valid = graphs.filter((g) => g.valid).slice(0, TOPOLOGY_MAX)
  const tops = await Promise.all(valid.map((g) => settle(viewTopology(g.name))))
  const topologies = tops.filter((t): t is GraphTopology => t !== null)
  const missed = graphs.filter((g) => g.valid).length - topologies.length
  const note = missed > 0 ? `${missed} ${missed === 1 ? 'graph' : 'graphs'} could not be drawn: loop-engine did not answer with ${missed === 1 ? 'its' : 'their'} topology.` : null
  return { topologies, source, note }
}
