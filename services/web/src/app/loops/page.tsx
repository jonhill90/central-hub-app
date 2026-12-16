import { Workflow } from 'lucide-react'
import { hub, type RunList } from '@/lib/hub'
import { BUNDLED_GRAPHS, graphsOrBundled } from '@/lib/bundled-graphs'
import { GRAPH_FILE, type GraphTopology } from '@/lib/loop-control'
import { LoopsWorkspaceClient } from '@/components/LoopsWorkspaceClient'
import { VpsFleetStrip } from '@/components/VpsFleetStrip'
import { parseLoopsView } from '@/lib/page-views'
import { controlAllowed, startGraphs, viewGraphs, viewSchedules, viewTopology } from '../runs/control'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>
const TOPOLOGY_MAX = 40
const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

export default async function Loops({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  const rawView = Array.isArray(sp.view) ? sp.view[0] : sp.view
  const initialView = parseLoopsView(rawView)
  const wanted = typeof sp.graph === 'string' && GRAPH_FILE.test(sp.graph) ? sp.graph : null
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
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><Workflow size={24} aria-hidden="true" /> Workflows</h1>
        <p className="muted">Reusable step-by-step automation workflows and scheduled triggers. Live executions appear on Runs.</p>
      </div>
      <VpsFleetStrip section="loops" enabled={source === 'live'} />
      <LoopsWorkspaceClient
        initialView={initialView}
        graphs={topologies}
        source={source}
        note={note}
        initialGraph={wanted}
        runs={runs}
        asOf={new Date().toISOString()}
        schedules={schedules}
        scheduleGraphs={(start?.graphs ?? []).map((g) => ({ name: g.name, id: g.id }))}
      />
    </div>
  )
}
