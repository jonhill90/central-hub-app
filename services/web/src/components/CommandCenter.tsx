// The Command Center on / (spec 0029, spec 0037): the live workbench pulse, the asks waiting on a person, the run board
// and the workspaces. Spec 0049 took out the Lab Map, whose static rooms disagreed with the live connectors. It draws only
// what the page read on the server and passes in; every tile carries whether its number is known (data-known) and says
// why when it is not.
import Link from 'next/link'
import { Activity, BellRing, Bot, CheckCircle2, CircleDollarSign, Cpu, Layers, ListChecks, MessageSquare, Plug, Plus, Server, UserRound, Waypoints } from 'lucide-react'
import { RUN_STATUSES, type FactStats, type RunList } from '@/lib/hub'
import { BOARD, agentPulse, askMetric, deriveRunBoard, factMetric, providerPulse, pulseLine, spendPulse, waited, waitingAsks, type Pulse, type WorkbenchPulseView } from '@/lib/command-center'
import { RunPill, when } from './RunParts'
import type { GraphTopology } from '@/lib/loop-control'
import type { WorkTask } from '@/lib/work-board-catalog'
import { changedOvernight, milestoneTrack, needsYourCall, trackStatusGrid } from '@/lib/home-visuals'
import { ChangedOvernight, MilestoneTrack, NeedsYourCall, TrackStatusGrid } from './HomeXVisuals'

function Kpi({ label, m, Icon, href, alert }: { label: string; m: Pulse; Icon: typeof Activity; href: string; alert?: boolean }) {
  return (
    <Link href={href} className={`tile kpi${alert ? ' alert' : ''}${m.known ? '' : ' absent'}`} data-known={m.known ? 'true' : 'false'}>
      <div className="head"><span className="icon-box"><Icon size={20} aria-hidden="true" /></span>{label}</div>
      <div className="n">{m.known ? m.shown ?? m.value : 'Unavailable'}</div>
      <small className="muted">{m.known ? m.detail : `Not connected: ${m.detail}`}</small>
    </Link>
  )
}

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

export function CommandCenter({ sheets, list, asked = list, stats, view, now, work = null, askTopology = null }: {
  sheets: number | null
  /** Spec 0051: the /work board's tasks (null with why when it cannot be read), and the oldest ask's graph topology. */
  work?: { tasks: WorkTask[] | null; note: string | null } | null; askTopology?: GraphTopology | null
  /** The newest runs, for the board; and the runs paused on a question, read on their own so none is missed. */
  list: RunList | null; asked?: RunList | null
  stats: FactStats | null; view: WorkbenchPulseView; now: number
}) {
  const needs = askMetric(asked)
  const live = list && list.available ? list : null
  const liveAsks = asked && asked.available ? asked : null
  const board = deriveRunBoard(live?.runs ?? [])
  const asks = waitingAsks(liveAsks?.runs ?? [])
  const statusCount = (s: string) => live?.runs.filter((r) => r.status === s).length ?? 0
  // Spec 0051: the milestone track, the track grid, the call waiting and what changed, from the same reads.
  const runsNote = list && !list.available ? list.detail : 'the runs cannot be read'
  const tasks = work?.tasks ?? null
  const track = milestoneTrack(tasks, live?.runs ?? null, work ? work.note : 'not read on this page')
  const call = liveAsks ? needsYourCall(liveAsks.runs, askTopology, now) : null
  return (
    <>
      <div className="cc-head">
        <div>
          <h1>Command Center</h1>
          <p className="muted cc-pulse">{pulseLine(list, view, asked)}</p>
        </div>
        <nav className="cc-actions" aria-label="Quick actions">
          <Link className="btn primary sm" href="/agents?new=1"><Plus size={16} aria-hidden="true" />New Agent</Link>
          <Link className="btn sm" href="/connect?connect=1"><Plug size={16} aria-hidden="true" />Connect Provider</Link>
          <Link className="btn sm" href="/runs"><Activity size={16} aria-hidden="true" />Loops</Link>
        </nav>
      </div>
      <MilestoneTrack t={track} />
      <section className="tiles kpis cc-kpis" aria-label="Key numbers">
        <Kpi label="Agents" m={agentPulse(view, sheets)} Icon={Bot} href="/agents" />
        <Kpi label="Needs Jon" m={needs} Icon={BellRing} href="/runs?status=PAUSED_ASK" alert={needs.known && (needs.value ?? 0) > 0} />
        <Kpi label="Providers & Models" m={providerPulse(view)} Icon={Cpu} href="/connect" />
        <Kpi label="Verified Facts" m={factMetric(stats)} Icon={Waypoints} href="/facts" />
        <Kpi label="Spend Today" m={spendPulse(view)} Icon={CircleDollarSign} href="/connect?tab=policies" />
      </section>

      <div className="hx-row">
        <NeedsYourCall call={call} now={now} note={liveAsks ? null : asked && !asked.available ? asked.detail : 'the runs cannot be read'} />
        <TrackStatusGrid tracks={live ? trackStatusGrid(live.runs) : null} note={runsNote} />
      </div>
      <ChangedOvernight items={live || tasks ? changedOvernight(live?.runs ?? null, tasks, now) : null} note={runsNote} />

      <div className="cc-grid">
        <section className="card cc-panel" aria-labelledby="cc-asks">
          <h2 id="cc-asks">Asks waiting on you</h2>
          {!liveAsks ? <p className="needs"><strong>Not connected.</strong> {asked && !asked.available ? asked.detail : 'the runs cannot be read'}; asks appear here once the runs database is readable.</p>
            : asks.length === 0 ? <p className="needs calm"><CheckCircle2 size={18} aria-hidden="true" /> <strong>All clear: no runs waiting on you.</strong></p>
            : (
              <>
              <ul className="ask-list">
                {asks.map((a) => (
                  <li key={a.run_id} className="ask">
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

        <section className="card cc-panel" aria-labelledby="cc-board">
          <h2 id="cc-board">Run board</h2>
          {!live ? <p className="needs"><strong>Not connected.</strong> The board is worked out from the runs once they can be read.</p>
            : board.total === 0 ? <p className="needs">No run yet.</p>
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
                <p className="muted small">Of the newest {live.limit} runs{live.truncated ? '; more exist' : ''}.</p>
              </>
            )}
        </section>
      </div>

      <h2>Workspaces</h2>
      <div className="jump">
        {WORKSPACES.map(({ href, label, text, Icon }) => (
          <Link key={href} href={href} className="card jump-card">
            <span className="icon-box"><Icon size={20} aria-hidden="true" /></span>
            <span><strong>{label}</strong><small className="muted">{text}</small></span>
          </Link>
        ))}
      </div>
    </>
  )
}
