import { Bot } from 'lucide-react'
import { redirect } from 'next/navigation'
import { hub } from '@/lib/hub'
import { AgentsStudioClient, type SheetRef } from '@/components/AgentsStudioClient'
import { agentTab } from '@/lib/workbench-catalog'
import { agentsView } from '../workbench-view'
import { VpsFleetStrip } from '@/components/VpsFleetStrip'
import { activityView } from '../activity-view'
import { AgentsActivityDeck } from '@/components/interactions/decks'
import { boxTtyEnabled } from '@/lib/box-tty'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { STARTER_BLUEPRINTS } from '@/lib/starter-blueprints'
import { chipName, graphAgents, rosterCards } from '@/lib/agent-roster'
import { roleOf } from '@/components/RolePictogram'
import type { AgentView } from '@/lib/sheet'
import { AgentSheetForge } from '@/components/studio/AgentSheetForge'
import { parseAgentsRosterLayout, parseAgentsView } from '@/lib/page-views'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// Spec 0036: the A1 Agents Studio. The workbench's agents, models and usage come from loop-engine on this request; the
// agent sheets from the catalog are listed too, read-only, so the page says something true with loop control off.
// Spec 0043: ?view=graph opens the Coordination Graph, drawn from the same read and the /work board's tasks.
// Spec 0050: the graph shows the Live Coordination Timeline, drawn from the same board read and the most recently changed
// loop runs. Spec 0067: the Box Builder & Templates moved to /systems; an old ?view=boxes link is sent on there.
// Spec 0058: HUB_ENABLE_BOX_TTY is read here, on each request, and passed down: the Box tab's terminal and watch view.
// Spec 0071 (ROUTE-AGENTS): the page opens on the roster, one ghost-node card per agent (rosterCards: the workbench's
// agents, the sheets, the starter blueprints not yet taken), drawn from the same reads and woken by the same stream.

/** A sheet's field, and a list field's items as chip names (agent-character.ts' rule: items joined with '; '). */
const field = (a: AgentView, section: string, label: string) => a.sections.find((s) => s.title === section)?.fields.find((f) => f.label === label)?.value ?? 'unknown'
const listOf = (v: string) => (v === 'unknown' || v === 'none listed' || !v ? [] : v.split('; ').map(chipName).filter((x): x is string => !!x))
export default async function Agents({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams
  if (one(sp.view) === 'boxes' || one(sp.view) === 'sandboxes') redirect('/systems/sandboxes')
  const [{ view, work }, sheets] = await Promise.all([
    agentsView(),
    hub().getAgents().then((a): { list: SheetRef[]; full: AgentView[]; note: string | null } => ({ list: a.map((x) => ({ id: x.id, name: x.name, purpose: x.purpose })), full: a, note: null }))
      .catch(() => ({ list: [], full: [], note: 'the agent sheets cannot be read' })),
  ])
  const runs = await hub().runs.list({ status: null, limit: 20 }).then((a) => (a.available ? a.runs : null)).catch(() => null)
  // Spec 0054: every known agent (its sheet or its workbench entry) and what each is doing, from the same reads.
  const activity = await activityView({ runs, tasks: work.tasks, workEvents: work.events })
  const known = [...new Set([...(view.agents ?? []).map((a) => a.agent_id), ...sheets.list.map((s) => s.id)])]
  const asked = one(sp.view)
  const map = graphAgents(BUNDLED_GRAPHS)
  // Each sheet's model, skills and tools: the roster cards' and (design spec 6A) the master-detail sheet's Tools tab.
  const sheetRefs = sheets.full.map((a) => {
    const model = field(a, 'Runtime', 'model')
    return { id: a.id, name: a.name, purpose: a.purpose, model: model === 'unknown' ? null : model,
      skills: [...listOf(field(a, 'Capabilities', 'skills')), ...listOf(field(a, 'Capabilities', 'methods'))], tools: listOf(field(a, 'Equipment', 'tools')) }
  })
  const cards = rosterCards({ sheets: sheetRefs, workbench: view.agents ?? [], blueprints: STARTER_BLUEPRINTS, map, roleOf })
  const roster = <AgentsActivityDeck initial={activity.events} poll={activity.poll} now={activity.now} agents={known} roster={{ cards, map }} scenes={false} />
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><Bot size={24} aria-hidden="true" /> Agents</h1>
        <p className="muted">Who each agent is, what it may use, its model and ceilings, and its box. Sheets are what an agent is <strong>meant to be</strong>; the workbench is what loop-engine runs.</p>
      </div>
      <VpsFleetStrip section="agents" enabled={view.state === 'on'} />
      <AgentsStudioClient view={view} sheets={sheetRefs} sheetsNote={sheets.note} initialAgent={one(sp.agent)} initialTab={agentTab(one(sp.tab))} initialNew={one(sp.new) === '1'}
        work={work} initialView={parseAgentsView(asked)} initialFilter={one(sp.filter)} initialLayout={parseAgentsRosterLayout(one(sp.layout))} runs={runs} boxTty={boxTtyEnabled()}
        roster={roster} builder={<AgentSheetForge compact />} agentGraphs={map} />
    </div>
  )
}
