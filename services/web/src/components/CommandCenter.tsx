// The Command Center on / (spec 0029, spec 0037): the live workbench pulse, the asks waiting on a person, the run board
// and the workspaces. Spec 0049 took out the Lab Map, whose static rooms disagreed with the live connectors. It draws only
// what the page read on the server and passes in; every tile carries whether its number is known (data-known) and says
// why when it is not. Spec 0053: the first screen opens on the hero, drawn from the real counts (spec 0066: the Systems ×
// Agents map, SystemsAgentsMap.tsx, in place of the orbital hologram), and an empty
// run board shows the night-shift grid it will fill and how to start, never a bare "No run yet.". Spec 0062: the first
// screen is one grid on one live stream (HomeActivityDeck with the hero as its lead): a compact hero, the night shift and
// the default-if-no-reply asks side by side and the milestone track under them, so all of it is above the fold at
// 1440x900; every count counts up to itself, and pointing at a stat spotlights its items (HomeBrush). While a run is
// RUNNING the page says so (data-hub-live) and the shell's logo glows. Spec 0070: the notebook's Program Backlog as one
// card under the first screen's grid (BacklogSummaryCard), Verified done of the total and what is open.
import Link from 'next/link'
import { Activity, BellRing, Play, Bot, CheckCircle2, CircleDollarSign, Cpu, Gauge, Layers, ListChecks, MessageSquare, Plug, Plus, Server, UserRound, Waypoints } from 'lucide-react'
import { HUB_MCP_TOOL_COUNT } from '@/lib/workbench-catalog'
import { systemsMapModel } from '@/lib/systems-map'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import type { GraphTopology } from '@/lib/loop-control'
import type { NotebookState } from '@/lib/hub'
import { HomeActivityDeck, NightShiftDeck } from './interactions/decks'
import { EmptyStateVisual } from './EmptyStateVisual'
import { RUN_STATUSES, type FactStats, type RunList } from '@/lib/hub'
import { BOARD, agentPulse, askMetric, deriveRunBoard, factMetric, providerPulse, pulseLine, spendPulse, waited, waitingAsks, type Pulse, type WorkbenchPulseView } from '@/lib/command-center'
import { RunPill, when } from './RunParts'
import { askQuestionMap, fromRuns, mergeActivity, type HubActivityEvent } from '@/lib/hub-activity-stream'
import { CountUp } from './CountUp'
import { HomeBrush } from './HomeBrush'
import { BacklogSummaryCard } from './BacklogSummaryCard'
import type { BacklogRead } from '@/lib/backlog'

function Kpi({ label, m, Icon, href, alert, brush }: { label: string; m: Pulse; Icon: typeof Activity; href: string; alert?: boolean; brush?: string }) {
  return (
    <Link href={href} className={`tile kpi${alert ? ' alert' : ''}${m.known ? '' : ' absent'}`} data-known={m.known ? 'true' : 'false'} data-brush-for={brush} data-brush-key={brush}>
      <div className="head"><span className="icon-box"><Icon size={20} aria-hidden="true" /></span>{label}</div>
      <div className="n">{m.known ? m.shown ?? (typeof m.value === 'number' ? <CountUp value={m.value} /> : m.value) : 'Unavailable'}</div>
      <small className="muted">{m.known ? m.detail : `Not connected: ${m.detail}`}</small>
    </Link>
  )
}

/** Spec 0073 (ROUTE-HOME): where the hero's Start a run goes: /runs' start form (RunControls' `#start`). */
export const START_RUN_HREF = '/runs#start'

export const WORKSPACES = [
  { href: '/runs', label: 'Loops', text: 'Loop cockpit: graph, tree, grid and verdicts', Icon: Activity },
  { href: '/chat', label: 'Chat', text: 'Talk to a workbench agent, behind its policy ceiling', Icon: MessageSquare },
  { href: '/facts', label: 'Facts', text: 'The fact graph as a graph, cells or a table', Icon: Waypoints },
  { href: '/agents', label: 'Agents', text: 'Agents Studio: identity, skills, tools, model and box', Icon: Bot },
  { href: '/harness', label: 'Harness', text: 'Loop graphs, API endpoints, agents and rooms', Icon: Layers },
  { href: '/connect', label: 'Connect', text: 'Model providers, models, connectors and spend', Icon: Plug },
  { href: '/systems', label: 'Systems', text: 'Hosts and their state', Icon: Server },
  { href: '/work', label: 'Work', text: 'Live task board: claims, handoffs and their history', Icon: ListChecks },
  { href: '/profile', label: 'Profile', text: 'Avatar, password link and defaults', Icon: UserRound },
]

export function CommandCenter({ sheets, list, asked = list, stats, view, now, loops = null, activity = null, graphs = BUNDLED_GRAPHS, notebook = null, backlog = null }: {
  /** Spec 0070: the notebook's program backlog, for its summary card; null when not read. */
  backlog?: BacklogRead | null
  sheets: number | null
  /** Spec 0066: the loop graphs' topologies the Systems × Agents map derives its flows from (the bundled ones by default). */
  graphs?: readonly GraphTopology[]
  /** Spec 0066: the notebook's state, for the map's note count; null when not read. */
  notebook?: NotebookState | null
  /** Spec 0053: the loop graphs, loop-engine's live list or the ones this build ships with. */
  loops?: { count: number; source: 'live' | 'bundled' } | null
  /** The newest runs, for the board; and the runs paused on a question, read on their own so none is missed. */
  list: RunList | null; asked?: RunList | null
  stats: FactStats | null; view: WorkbenchPulseView; now: number
  /** Spec 0054: the agents' activity the page read, for the X-research deck and the live night shift. */
  activity?: { events: HubActivityEvent[]; poll: boolean } | null
}) {
  const needs = askMetric(asked)
  const live = list && list.available ? list : null
  const liveAsks = asked && asked.available ? asked : null
  const board = deriveRunBoard(live?.runs ?? [])
  const asks = waitingAsks(liveAsks?.runs ?? [])
  const statusCount = (s: string) => live?.runs.filter((r) => r.status === s).length ?? 0
  // Spec 0054: the deck's events, with the asks read on their own laid in, so an ask older than the newest runs counts.
  const initial = mergeActivity(activity?.events ?? [], fromRuns(liveAsks?.runs ?? []))
  const running = (live?.runs ?? []).some((r) => r.status === 'RUNNING')
  // Spec 0066: the Systems × Agents map in place of the orbital hologram, its counts read on this request.
  const map = systemsMapModel(graphs, { graphs: loops?.count ?? graphs.length, source: loops?.source ?? 'bundled', tools: HUB_MCP_TOOL_COUNT,
    facts: stats && stats.available ? stats.facts : null, notes: notebook && notebook.connected ? notebook.notes : null, notesReason: notebook && !notebook.connected ? 'not connected' : undefined })
  const mapStats = [
    { label: 'runs read', value: live ? live.runs.length : null, href: '/runs', brush: 'runs', detail: live ? `${statusCount('RUNNING')} running, of the newest ${live.limit}` : 'the runs cannot be read' },
    { label: 'asks waiting', value: liveAsks ? asks.length : null, href: '/runs?status=PAUSED_ASK', brush: 'asks', detail: liveAsks ? 'runs paused on a question' : 'the runs cannot be read' },
  ]
  return (
    <HomeBrush live={running}>
      <div className="cc-head wb-page-head" data-testid="home-hero">
        <div>
          <h1><Gauge size={24} aria-hidden="true" /> Command Center</h1>
          <p className="muted cc-pulse">{pulseLine(list, view, asked)}</p>
        </div>
        {/* Spec 0073 (ROUTE-HOME): Start a run first, on every first screen; it jumps to /runs' own start form. On a phone
            the other actions keep their icons and lose their words (app.css), so the row stays one line. */}
        <nav className="cc-actions" aria-label="Quick actions">
          <Link className="btn primary sm cc-start-run" href={START_RUN_HREF} data-testid="home-start-run"><Play size={16} aria-hidden="true" />Start a run</Link>
          <Link className="btn sm" href="/agents?new=1" aria-label="New Agent"><Plus size={16} aria-hidden="true" /><span className="cc-act-text">New Agent</span></Link>
          <Link className="btn sm" href="/connect?connect=1" aria-label="Connect Provider"><Plug size={16} aria-hidden="true" /><span className="cc-act-text">Connect Provider</span></Link>
          <Link className="btn sm" href="/runs" aria-label="Loops"><Activity size={16} aria-hidden="true" /><span className="cc-act-text">Loops</span></Link>
        </nav>
      </div>
      <HomeActivityDeck initial={initial} poll={activity?.poll ?? false} now={now} facts={stats && stats.available ? stats.facts : null} graphs={loops?.count ?? null}
        asksKnown={liveAsks !== null} map={{ model: map, stats: mapStats }} questions={askQuestionMap(graphs)} />
      <BacklogSummaryCard read={backlog} />
      <section className="tiles kpis cc-kpis" aria-label="Key numbers">
        <Kpi label="Agents" m={agentPulse(view, sheets)} Icon={Bot} href="/agents" brush="agents" />
        <Kpi label="Needs input" m={needs} Icon={BellRing} href="/runs?status=PAUSED_ASK" alert={needs.known && (needs.value ?? 0) > 0} brush="asks" />
        <Kpi label="Providers & Models" m={providerPulse(view)} Icon={Cpu} href="/connect" brush="providers" />
        <Kpi label="Verified Facts" m={factMetric(stats)} Icon={Waypoints} href="/facts" brush="facts" />
        <Kpi label="Spend Today" m={spendPulse(view)} Icon={CircleDollarSign} href="/connect?tab=policies" brush="spend" />
      </section>

      <div className="cc-grid">
        <section className="card cc-panel" aria-labelledby="cc-asks">
          <h2 id="cc-asks">Asks waiting on you</h2>
          {!liveAsks ? <p className="needs"><strong>Not connected.</strong> {asked && !asked.available ? asked.detail : 'the runs cannot be read'}; asks appear here once the runs database is readable.</p>
            : asks.length === 0 ? <p className="needs calm"><CheckCircle2 size={18} aria-hidden="true" /> <strong>All clear: no runs waiting on you.</strong></p>
            : (
              <>
              <ul className="ask-list">
                {asks.map((a) => (
                  <li key={a.run_id} className="ask" data-brush-key="asks runs">
                    <div className="ask-main">
                      <RunPill status={a.status} />
                      <strong>{a.graph_id}</strong>
                      <code>{a.run_id}</code>
                      <span className="muted">waiting {waited(a.updated_at, now)} (since {when(a.updated_at, '')})</span>
                    </div>
                    <p className="ask-default">Default if no reply: stays paused (fail-closed). Nothing runs until a person answers.</p>
                    <Link className="btn primary" href={`/runs/${encodeURIComponent(a.run_id)}`}>Review &amp; answer</Link>
                  </li>
                ))}
              </ul>
              {liveAsks.truncated && <p className="muted small">{liveAsks.limit} shown of more, the most recently paused; <Link href="/runs?status=PAUSED_ASK&amp;limit=200">see up to 200 on Loops</Link>.</p>}
              </>
            )}
        </section>

        <section className="card cc-panel" aria-labelledby="cc-board" data-brush-key="runs">
          <h2 id="cc-board">Run board</h2>
          {!live ? <p className="needs"><strong>Not connected.</strong> The board is worked out from the runs once they can be read.</p>
            : board.total === 0 ? (
              <EmptyStateVisual compact headingLevel={3} art="runs" title="No run yet: the night shift is idle"
                text={`Nothing has run on this hub yet. Start a loop from ${loops ? `the ${loops.count} definitions` : 'a loop definition'} and its jobs fill this grid.`}
                action={{ href: '/runs', label: 'Start a run' }}>
                {/* Spec 0062: the live night shift is the first screen's; this one is the board's as read, never polled twice. */}
                <NightShiftDeck initial={activity?.events ?? []} poll={false} now={now} />
              </EmptyStateVisual>
            )
            : (
              <>
                <div className="dist" role="img" aria-label={BOARD.map((b) => `${b.label} ${board.counts[b.id]}`).join(', ')}>
                  {BOARD.filter((b) => board.counts[b.id]).map((b) => <span key={b.id} className={`seg b-${b.id}`} style={{ flexGrow: board.counts[b.id] }} title={`${b.label}: ${board.counts[b.id]}`} />)}
                </div>
                <ul className="legend">
                  {BOARD.map((b) => <li key={b.id}><span className={`dot b-${b.id}`} aria-hidden="true" />{b.label} <strong>{board.counts[b.id]}</strong> <span className="muted">{board.share[b.id]}%</span></li>)}
                </ul>
                <nav className="filter-pills" aria-label="Open runs by status">
                  {RUN_STATUSES.map((s) => <Link key={s} href={`/runs?status=${s}`} className={`pill run run-${s}`}>{s} {statusCount(s)}</Link>)}
                </nav>
                <p className="muted small">Of the newest {live.limit} runs{live.truncated ? '; more exist' : ''}; their night shift is at the top of the page.</p>
              </>
            )}
        </section>
      </div>

      <HomeActivityDeck initial={initial} poll={activity?.poll ?? false} now={now} facts={stats && stats.available ? stats.facts : null} graphs={loops?.count ?? null}
        asksKnown={liveAsks !== null} parts={['overnight']} />

      <h2>Workspaces</h2>
      <div className="jump">
        {WORKSPACES.map(({ href, label, text, Icon }) => (
          <Link key={href} href={href} className="card jump-card">
            <span className="icon-box"><Icon size={20} aria-hidden="true" /></span>
            <span><strong>{label}</strong><small className="muted">{text}</small></span>
          </Link>
        ))}
      </div>
    </HomeBrush>
  )
}
