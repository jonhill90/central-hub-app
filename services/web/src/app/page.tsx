import { hub, type FactStats, type RunList } from '@/lib/hub'
import { CommandCenter } from '@/components/CommandCenter'
import { workbenchView } from './workbench-view'

export const dynamic = 'force-dynamic'

const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

// Spec 0029 and 0037: the Command Center. Every number comes from a read on this request (the data client, and the
// workbench as /agents and /connect read it), carries whether it is known, and says "Unavailable" when its source is
// closed or failing; the run board is worked out from the run statuses.
export default async function Hub() {
  const api = hub()
  const [catalog, agents, list, stats, view] = await Promise.all([
    api.getCatalog(), settle(api.getAgents()), settle<RunList>(api.runs.list({ status: null, limit: 50 })), settle<FactStats>(api.facts.stats()), workbenchView(),
  ])
  return <CommandCenter areas={catalog.areas} rooms={catalog.rooms} sheets={agents ? agents.length : null} list={list} stats={stats} view={view} now={Date.now()} />
}
