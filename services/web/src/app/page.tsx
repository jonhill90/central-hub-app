import { hub, type FactStats, type RunList } from '@/lib/hub'
import { CommandCenter } from '@/components/CommandCenter'
import { graphsOrBundled } from '@/lib/bundled-graphs'
import { workbenchView } from './workbench-view'
import { viewGraphs } from './runs/control'
import { activityView } from './activity-view'

export const dynamic = 'force-dynamic'

const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

// Spec 0029 and 0037: the Command Center. Every number comes from a read on this request (the data client, and the
// workbench as /agents and /connect read it), carries whether it is known, and says "Unavailable" when its source is
// closed or failing; the run board is worked out from the run statuses.
export default async function Hub() {
  const api = hub()
  // The asks are read on their own (spec 0037), so a paused run older than the newest 50 is never missed.
  // Spec 0053: the loop graphs for the hero, loop-engine's list or else the ones this build ships with.
  // Spec 0066: and the notebook's state, for the Systems × Agents map's note count. Spec 0070: and its program backlog,
  // for the Program Backlog card.
  const [agents, list, asked, stats, view, graphs, notebook, backlog] = await Promise.all([
    settle(api.getAgents()), settle<RunList>(api.runs.list({ status: null, limit: 50 })), settle<RunList>(api.runs.list({ status: 'PAUSED_ASK', limit: 50 })),
    settle<FactStats>(api.facts.stats()), workbenchView(), settle(viewGraphs()), settle(api.notebook.state()), settle(api.notebook.backlog()),
  ])
  const loops = graphsOrBundled(graphs?.graphs)
  // Spec 0054: what the agents are doing, from the same runs read (and the /work board with loop control on).
  const activity = await activityView({ runs: list && list.available ? list.runs : null, work: true })
  return <CommandCenter sheets={agents ? agents.length : null} list={list} asked={asked} stats={stats} view={view} now={activity.now}
    loops={{ count: loops.graphs.filter((g) => g.valid).length, source: loops.source }} activity={activity} notebook={notebook} backlog={backlog} />
}
