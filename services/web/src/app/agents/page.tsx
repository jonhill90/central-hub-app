import { Bot } from 'lucide-react'
import { redirect } from 'next/navigation'
import { hub } from '@/lib/hub'
import { AgentsStudioClient, type SheetRef } from '@/components/AgentsStudioClient'
import { agentTab } from '@/lib/workbench-catalog'
import { agentsView } from '../workbench-view'
import { activityView } from '../activity-view'
import { AgentsActivityDeck } from '@/components/interactions/decks'
import { boxTtyEnabled } from '@/lib/box-tty'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// Spec 0036: the A1 Agents Studio. The workbench's agents, models and usage come from loop-engine on this request; the
// agent sheets from the catalog are listed too, read-only, so the page says something true with loop control off.
// Spec 0043: ?view=graph opens the Coordination Graph, drawn from the same read and the /work board's tasks.
// Spec 0050: the graph shows the Live Coordination Timeline, drawn from the same board read and the most recently changed
// loop runs. Spec 0067: the Box Builder & Templates moved to /systems; an old ?view=boxes link is sent on there.
// Spec 0058: HUB_ENABLE_BOX_TTY is read here, on each request, and passed down: the Box tab's terminal and watch view.
export default async function Agents({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams
  if (one(sp.view) === 'boxes') redirect('/systems#systems-box-builder')
  const [{ view, work }, sheets] = await Promise.all([
    agentsView(),
    hub().getAgents().then((a): { list: SheetRef[]; note: string | null } => ({ list: a.map((x) => ({ id: x.id, name: x.name, purpose: x.purpose })), note: null }))
      .catch(() => ({ list: [], note: 'the agent sheets cannot be read' })),
  ])
  const runs = await hub().runs.list({ status: null, limit: 20 }).then((a) => (a.available ? a.runs : null)).catch(() => null)
  // Spec 0054: every known agent (its sheet or its workbench entry) and what each is doing, from the same reads.
  const activity = await activityView({ runs, tasks: work.tasks, workEvents: work.events })
  const known = [...new Set([...(view.agents ?? []).map((a) => a.agent_id), ...sheets.list.map((s) => s.id)])]
  const asked = one(sp.view)
  return (
    <>
      <div className="wb-page-head">
        <h1><Bot size={24} aria-hidden="true" /> Agents Studio</h1>
        <p className="muted">Each workbench agent is kept in loop-engine: who it is, what it may use, its model and ceilings, and its box. Sheets are what an agent is <strong>meant to be</strong>.</p>
      </div>
      <AgentsActivityDeck initial={activity.events} poll={activity.poll} now={activity.now} agents={known} />
      <AgentsStudioClient view={view} sheets={sheets.list} sheetsNote={sheets.note} initialAgent={one(sp.agent)} initialTab={agentTab(one(sp.tab))} initialNew={one(sp.new) === '1'}
        work={work} initialView={asked === 'graph' ? 'graph' : 'studio'} initialFilter={one(sp.filter)} runs={runs} boxTty={boxTtyEnabled()} />
    </>
  )
}
