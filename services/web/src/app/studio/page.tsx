import { cookies } from 'next/headers'
import { LayoutDashboard } from 'lucide-react'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { configured } from '@/lib/loop-control'
import { LOCAL_ONLY } from '@/lib/studio-dashboards'
import { studioSync } from '@/lib/studio-dashboards-control'
import { hub, type FactAnswer, type FactStats, type RunList, type TaskBoardRead } from '@/lib/hub'
import type { StudioAgent, StudioFact, StudioRun, StudioTask } from '@/lib/studio'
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
// widgets draw only that; the layout itself lives in the browser. Spec 0080: and on the server, with loop control on and
// a sign-in (studioSync makes no call; the studio reads and saves through /api/v1/studio/dashboards). Spec 0076: and the rows its data widgets draw (the runs,
// the newest facts, the work board's tasks, the agents), each null when it cannot be read.
export default async function Studio() {
  const api = hub()
  const [list, asked, stats, view, graphs, notebook, factList, board, sheets] = await Promise.all([
    settle<RunList>(api.runs.list({ status: null, limit: 50 })), settle<RunList>(api.runs.list({ status: 'PAUSED_ASK', limit: 50 })),
    settle<FactStats>(api.facts.stats()), workbenchView(), settle(viewGraphs()), settle(api.notebook.state()),
    // Spec 0076: the rows the studio's data widgets draw: the newest facts, the work board's tasks and the agent sheets.
    settle<FactAnswer>(api.facts.query({ subject: null, predicate: null, valid_at: null, recorded_at: null, min_trust: null, limit: 80 })),
    settle<TaskBoardRead>(api.runs.tasks()), settle(api.getAgents()),
  ])
  // With loop control off no cookie is read: the studio keeps its pages in this browser.
  const sync = configured() ? studioSync(await cookies().then((j) => j.get(SESSION_COOKIE)?.value).catch(() => undefined)) : LOCAL_ONLY
  const root = notebook && notebook.connected ? await settle(api.notebook.folder('')) : null
  const loops = graphsOrBundled(graphs?.graphs)
  const live = list && list.available ? list : null
  const liveAsks = asked && asked.available ? asked : null
  const activity = await activityView({ runs: live ? live.runs : null, work: true })
  const facts = stats && stats.available ? stats : null
  const usage = view.state === 'on' ? view.usage : null
  const caps = (view.state === 'on' && view.agents ? view.agents : []).map((a) => (a.daily_cost_usd_limit === null ? NaN : Number(a.daily_cost_usd_limit))).filter((n) => Number.isFinite(n))
  const valid = loops.graphs.filter((g) => g.valid).length
  // Spec 0076: each list as it was read, or null when it could not be; nothing here is counted or made up.
  const runs: StudioRun[] | null = live ? live.runs.map((r) => ({ id: r.run_id, graph: r.graph_id, status: r.status, created: r.created_at, updated: r.updated_at, tokens: r.total_tokens_in + r.total_tokens_out, receipt: Boolean(r.receipt_sha256) })) : null
  const factRows: StudioFact[] | null = factList && factList.available ? factList.facts.map((f) => ({ id: f.fact_id, subject: f.subject_id, subjectLabel: null, predicate: f.predicate, object: f.object_value, grade: f.trust_grade, recorded: f.recorded_at })) : null
  const tasks: StudioTask[] | null = board && board.available ? board.board.tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, priority: t.priority, assignee: t.assignee_agent_id, updated: t.updated_at })) : null
  const agents: StudioAgent[] | null = view.state === 'on' && view.agents
    ? view.agents.map((a) => ({ id: a.agent_id, name: a.display_name, status: a.status, model: a.primary_model, box: a.box_runtime === 'none' ? null : a.box_runtime, from: 'workbench' as const }))
    : sheets ? sheets.map((a) => ({ id: a.id, name: a.name, status: 'unknown', model: null, box: null, from: 'sheet' as const })) : null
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
    runs, factRows, tasks, agents,
  }
  return (
    <>
      <div className="wb-page-head">
        <h1><LayoutDashboard size={24} aria-hidden="true" /> Studio</h1>
        <p className="muted">Build your own dashboard pages: start from a starter page or a template, add slicers, tables, charts, diagrams and live hub panels from the picker, span and reorder them, preview the result, and export the layout as JSON or as a brief an agent can build.</p>
      </div>
      <DashboardStudio data={data} sync={sync} />
    </>
  )
}
