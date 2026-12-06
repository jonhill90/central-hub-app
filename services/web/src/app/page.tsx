import { hub, type FactStats, type RunList } from '@/lib/hub'
import { CommandCenter } from '@/components/CommandCenter'
import { waitingAsks } from '@/lib/command-center'
import type { GraphTopology } from '@/lib/loop-control'
import { workbenchView } from './workbench-view'
import { workBoardView } from './work-board-view'
import { runTopology } from './runs/control'

export const dynamic = 'force-dynamic'

const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

// Spec 0029 and 0037: the Command Center. Every number comes from a read on this request (the data client, and the
// workbench as /agents and /connect read it), carries whether it is known, and says "Unavailable" when its source is
// closed or failing; the run board is worked out from the run statuses.
// Spec 0051: and the /work board (its epics feed the milestone track; with loop control off it is read from facts-db, as
// /work reads it) and the topology of the oldest ask's graph (its ask node's deadline), each settled on its own.
export default async function Hub() {
  const api = hub()
  // The asks are read on their own (spec 0037), so a paused run older than the newest 50 is never missed.
  const [agents, list, asked, stats, view, work] = await Promise.all([
    settle(api.getAgents()), settle<RunList>(api.runs.list({ status: null, limit: 50 })), settle<RunList>(api.runs.list({ status: 'PAUSED_ASK', limit: 50 })),
    settle<FactStats>(api.facts.stats()), workbenchView(), settle(workBoardView()),
  ])
  const oldest = asked && asked.available ? waitingAsks(asked.runs)[0] : undefined
  const topo = oldest ? await settle(runTopology(oldest.graph_id)) : null
  const askTopology: GraphTopology | null = topo?.topology ?? null
  const tasks = work ? (work.board ?? work.fallback?.board ?? null) : null
  const boardNote = !work ? 'the /work board cannot be read' : tasks ? null : work.notes.tasks ?? work.fallback?.note ?? (work.state === 'signed_out' ? 'sign in to read the /work board' : 'the /work board cannot be read')
  return <CommandCenter sheets={agents ? agents.length : null} list={list} asked={asked} stats={stats} view={view} now={Date.now()}
    work={{ tasks: tasks?.tasks ?? null, note: boardNote }} askTopology={askTopology} />
}
