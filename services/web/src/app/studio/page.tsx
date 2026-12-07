import { LayoutDashboard } from 'lucide-react'
import { hub, type FactStats, type RunList } from '@/lib/hub'
import { graphsOrBundled, BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT } from '@/lib/workbench-catalog'
import { agentPulse, askMetric, factMetric, providerPulse, spendPulse, type Pulse } from '@/lib/command-center'
import { fromRuns, mergeActivity } from '@/lib/hub-activity-stream'
import { systemsMapModel } from '@/lib/systems-map'
import { DashboardStudio, type StudioData } from '@/components/DashboardStudio'
import { workbenchView } from '../workbench-view'
import { viewGraphs } from '../runs/control'
import { activityView } from '../activity-view'

export const dynamic = 'force-dynamic'

const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }
const kpi = (label: string, m: Pulse, href: string) => ({ label, known: m.known, shown: m.known ? m.shown ?? (typeof m.value === 'number' ? m.value.toLocaleString('en-US') : String(m.value ?? '')) : 'Unavailable', detail: m.detail ?? '', href })

// Spec 0066: the dashboard studio. The page reads what the Command Center reads (the runs and the asks, the fact graph's
// counts, the workbench, the loop graphs, the notebook and the agents' activity) and hands it to the studio, whose live
// widgets draw only that; the layout itself lives in the browser.
export default async function Studio() {
  const api = hub()
  const [list, asked, stats, view, graphs, notebook] = await Promise.all([
    settle<RunList>(api.runs.list({ status: null, limit: 50 })), settle<RunList>(api.runs.list({ status: 'PAUSED_ASK', limit: 50 })),
    settle<FactStats>(api.facts.stats()), workbenchView(), settle(viewGraphs()), settle(api.notebook.state()),
  ])
  const root = notebook && notebook.connected ? await settle(api.notebook.folder('')) : null
  const loops = graphsOrBundled(graphs?.graphs)
  const live = list && list.available ? list : null
  const liveAsks = asked && asked.available ? asked : null
  const activity = await activityView({ runs: live ? live.runs : null, work: true })
  const facts = stats && stats.available ? stats : null
  const usage = view.state === 'on' ? view.usage : null
  const caps = (view.state === 'on' && view.agents ? view.agents : []).map((a) => (a.daily_cost_usd_limit === null ? NaN : Number(a.daily_cost_usd_limit))).filter((n) => Number.isFinite(n))
  const valid = loops.graphs.filter((g) => g.valid).length
  const data: StudioData = {
    now: activity.now, poll: activity.poll,
    events: mergeActivity(activity.events, fromRuns(liveAsks?.runs ?? [])), asksKnown: liveAsks !== null,
    map: systemsMapModel(BUNDLED_GRAPHS, { graphs: valid, source: loops.source, tools: HUB_MCP_TOOL_COUNT, facts: facts ? facts.facts : null,
      notes: notebook && notebook.connected ? notebook.notes : null, notesReason: notebook && !notebook.connected ? 'not connected' : undefined }),
    kpis: [
      kpi('Agents', agentPulse(view, null), '/agents'), kpi('Needs input', askMetric(asked), '/runs?status=PAUSED_ASK'),
      kpi('Providers & Models', providerPulse(view), '/connect'), kpi('Verified Facts', factMetric(stats), '/facts'), kpi('Spend Today', spendPulse(view), '/connect?tab=policies'),
    ],
    graphs: valid,
    facts: facts ? { facts: facts.facts, entities: facts.entities, evidence: facts.evidence, active: facts.active_facts, byTrust: facts.by_trust } : null,
    notebook: notebook && notebook.connected ? { connected: true, notes: notebook.notes, folders: root ? root.folders.map((f) => f.name).slice(0, 8) : [] } : { connected: false, reason: notebook && !notebook.connected ? notebook.reason : 'the notebook cannot be read' },
    c4: { mcpTools: HUB_MCP_TOOL_COUNT, mcpAdminTools: HUB_MCP_ADMIN_TOOL_COUNT, loopGraphs: BUNDLED_GRAPHS.length },
    topologies: [...BUNDLED_GRAPHS],
    spend: { spent: usage?.cost_usd ?? null, cap: caps.length ? caps.reduce((a, b) => a + b, 0) : null, known: Boolean(usage) },
  }
  return (
    <>
      <div className="wb-page-head">
        <h1><LayoutDashboard size={24} aria-hidden="true" /> Studio</h1>
        <p className="muted">Lay out your own dashboard: start from a preset, drag live widgets and blank prompt boxes onto a 12-column grid, resize them, and export the layout as a brief an agent can build.</p>
      </div>
      <DashboardStudio data={data} />
    </>
  )
}
