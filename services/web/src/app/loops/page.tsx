import { Workflow } from 'lucide-react'
import { hub, type RunList } from '@/lib/hub'
import { BUNDLED_GRAPHS, graphsOrBundled } from '@/lib/bundled-graphs'
import { GRAPH_FILE, type GraphTopology } from '@/lib/loop-control'
import { LoopsExplorer } from '@/components/LoopsExplorer'
import { ScheduledLoops } from '@/components/ScheduledLoops'
import { controlAllowed, startGraphs, viewGraphs, viewSchedules, viewTopology } from '../runs/control'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>
const TOPOLOGY_MAX = 40
const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

// Spec 0076: /loops is its own page, Graphs & nested loops (it served /runs' page from spec 0047 to 0075). Every loop
// definition drawn whole: the live graphs loop-engine lists (each one's topology read, at most TOPOLOGY_MAX), else the
// graphs this build ships with (src/lib/bundled-graphs.ts), and the page says which. Under them the Scheduled Loops
// panel, read as /runs reads it. A run's own drawing, with its verdicts, stays on /runs.
export default async function Loops({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  const wanted = typeof sp.graph === 'string' && GRAPH_FILE.test(sp.graph) ? sp.graph : null
  // Spec 0079: the runs, for the live agent on a graph with a run in flight; a failed read shows none live.
  const [live, runList] = await Promise.all([settle(viewGraphs()), settle<RunList>(hub().runs.list({ status: null, limit: 50 }))])
  const runs = runList && 'runs' in runList ? runList.runs : null
  const { graphs, source } = graphsOrBundled(live?.graphs)
  let topologies: GraphTopology[]
  let note: string | null = source === 'live' ? null : `${live?.note ?? 'loop-engine could not be asked for its graphs.'} These are the graphs this build ships with; a run starts only once loop control is on.`
  if (source === 'live') {
    const valid = graphs.filter((g) => g.valid).slice(0, TOPOLOGY_MAX)
    const tops = await Promise.all(valid.map((g) => settle(viewTopology(g.name))))
    topologies = tops.filter((t): t is GraphTopology => t !== null)
    const missed = graphs.filter((g) => g.valid).length - topologies.length
    if (missed > 0) note = `${missed} ${missed === 1 ? 'graph' : 'graphs'} could not be drawn: loop-engine did not answer with ${missed === 1 ? 'its' : 'their'} topology.`
  } else topologies = [...BUNDLED_GRAPHS]
  const control = await controlAllowed()
  const start = control ? await settle(startGraphs()) : null
  const schedules = await viewSchedules(control).catch(() => ({ state: 'error' as const, list: null, note: null, canWrite: false }))
  return (
    <>
      <div className="wb-page-head">
        <h1><Workflow size={24} aria-hidden="true" /> Loops</h1>
        <p className="muted">Graphs &amp; nested loops: every loop definition loop-engine can run, drawn whole. Each step is a card, each verdict an edge, each retry loop a frame you can fold into one sub-loop card; pick a step or an edge for what the graph file says. A run&apos;s own drawing, with its verdicts, is on Runs.</p>
      </div>
      <LoopsExplorer graphs={topologies} source={source} note={note} initial={wanted} runs={runs} asOf={new Date().toISOString()} />
      <ScheduledLoops view={schedules} graphs={(start?.graphs ?? []).map((g) => ({ name: g.name, id: g.id }))} />
    </>
  )
}
