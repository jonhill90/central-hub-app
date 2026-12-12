import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Activity, Workflow } from 'lucide-react'
import { RUN_STATUSES, RunsError, hub, parseRunQuery } from '@/lib/hub'
import { RUNS_VIEWS, type RunsView } from '@/lib/profile-prefs'
import { graphFileFor } from '@/lib/graph-layout'
import { GRAPH_FILE } from '@/lib/loop-control'
import { RunsCockpit } from '@/components/RunsCockpit'
import { StartRun } from '@/components/RunControls'
import { bundledTopology, graphsOrBundled } from '@/lib/bundled-graphs'
import { controlAllowed, startGraphs, viewGraphs, viewTopology } from './control'
import { activityView } from '../activity-view'
import { RunsActivityDeck } from '@/components/interactions/decks'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>
type Failed = { failed: true; status: 400 | 404 | 500; error: string }

const failed = (x: object): x is Failed => 'failed' in x
// Spec 0029: the page's own parameters, which choose the view and the graph drawn; the rest is the runs query. Spec 0062:
// and the agent the radar picked, whose runs alone the views show.
const OWN = ['view', 'graph', 'agent']

export default async function Runs({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  // A plain GET form (no script) submits its empty fields too; the page sends the browser to the same query without
  // them, so the API itself stays strict (as /facts does, spec 0014).
  const all = Object.entries(sp).flatMap(([k, v]) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x): [string, string] => [k, x]))
  const pairs = all.filter(([, x]) => x !== '')
  if (pairs.length < all.length) redirect(pairs.length ? `/runs?${new URLSearchParams(pairs)}` : '/runs')
  const value = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v) ?? '' }
  const asked = value('view')
  const view: RunsView = (RUNS_VIEWS as readonly string[]).includes(asked) ? (asked as RunsView) : 'table'
  const runQuery = pairs.filter(([k]) => !OWN.includes(k))
  let answer
  try { answer = await hub().runs.list(parseRunQuery(runQuery)) } catch (e) {
    if (!(e instanceof RunsError)) throw e
    answer = { failed: true, status: e.status, error: e.message } as Failed
  }
  const control = await controlAllowed()
  const start = control ? await startGraphs() : null
  // The graph view's list and first drawing are read only when the address asks for it, so the other views call nothing.
  // Spec 0053: when loop-engine's list cannot be read, the graph view shows the bundled graphs to any visitor.
  const live = view === 'graph' && asked === 'graph' ? await viewGraphs() : null
  const fallback = graphsOrBundled(live?.graphs)
  const cockpit = live ? (fallback.source === 'live' ? live : { graphs: fallback.graphs, note: live.note }) : null
  const catalog = graphsOrBundled(start?.graphs ?? cockpit?.graphs)
  const playbookCount = catalog.graphs.filter((g) => g.valid).length
  const listed = cockpit?.graphs?.filter((g) => g.valid) ?? []
  const runs = !failed(answer) && answer.available ? answer.runs : []
  const wanted = value('graph')
  const selected = listed.find((g) => g.name === wanted && GRAPH_FILE.test(wanted))?.name
    ?? runs.map((r) => graphFileFor(r.graph_id, listed)).find((n) => n !== null) ?? listed[0]?.name ?? null
  const topology = selected ? (fallback.source === 'live' ? await viewTopology(selected) : bundledTopology(selected)) : null
  const query = Object.fromEntries(runQuery)
  const agent = value('agent').slice(0, 128) || null
  // Spec 0054: the agents' live loop activity, from the same runs read, the newest runs' steps and the /work board.
  // Spec 0074 (XR-H45, XR-H47): and the agent boxes with their terminal lines (an admin's, loop control on).
  const activity = await activityView({ runs: !failed(answer) && answer.available ? answer.runs : null, work: true, boxRead: { limit: 10, details: 3 } })
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><Activity size={24} aria-hidden="true" /> Runs</h1>
        <p className="muted">Live and historical loop-engine executions with status, terminal node, token usage, and sha256 receipts.{control ? ' As an admin you can start a run here, or steer, answer, or resume one from its page.' : ' It shows and never changes anything.'}</p>
      </div>
      <div className="hub-sf-scroll" data-testid="runs-screenfit-body">
        <div className="card my-2.5 flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[13px]" data-testid="runs-loops-banner">
          <span className="inline-flex items-center gap-1.5 text-[var(--muted)]">
            <Workflow size={14} className="text-[var(--accent)]" aria-hidden="true" />
            <span>Playbook topologies and interval schedules live in Loops.</span>
          </span>
          <Link href="/loops" className="font-medium text-[var(--accent)] no-underline hover:underline">
            {playbookCount} playbooks &amp; scheduled triggers live on /loops →
          </Link>
        </div>
        <RunsActivityDeck initial={activity.events} poll={activity.poll} now={activity.now} runs={runs} agent={agent} query={{ ...query, ...(asked ? { view } : {}) }} />
        {control && <StartRun graphs={start?.graphs ?? null} liveEnabled={start?.liveEnabled ?? false} />}
        <form method="get" action="/runs" className="facts-filter">
          {asked && view === asked && <input type="hidden" name="view" value={view} />}
          <label>Status <select name="status" defaultValue={value('status')}><option value="">any</option>{RUN_STATUSES.map((s) => (<option key={s} value={s}>{s}</option>))}</select></label>
          <label>Limit <input name="limit" type="number" min={1} max={200} defaultValue={value('limit')} placeholder="50" /></label>
          <button type="submit">Show</button>
        </form>
        {failed(answer) ? (answer.status === 400 ? <p className="needs"><strong>This filter is not allowed.</strong> {answer.error}.</p> : <p className="needs"><strong>The runs cannot be read.</strong> {answer.error}.</p>)
          : !answer.available ? <p className="needs"><strong>Not connected.</strong> {answer.detail}{answer.reason === 'loop_schema_unavailable' ? '; the runs appear here once loop-engine’s schema loop is migrated and readable' : ''}.</p>
          : (
            <>
              {answer.count > 0 && <p>{answer.count} {answer.count === 1 ? 'run' : 'runs'}{answer.filters.status ? ` with status ${answer.filters.status}` : ''}.{answer.truncated && <strong> More runs match than the limit of {answer.limit}.</strong>}</p>}
              {/* Spec 0053: always the cockpit, its own empty state inside, so the view switcher never vanishes. */}
              <RunsCockpit runs={answer.runs} view={view} explicit={view === asked} query={query} graphs={cockpit} selected={selected} topology={topology}
                filtered={Boolean(answer.filters.status)} canStart={control} agent={agent} asOf={new Date().toISOString()} />
            </>
          )}
      </div>
    </div>
  )
}
