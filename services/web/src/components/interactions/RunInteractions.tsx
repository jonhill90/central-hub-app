// Spec 0054: the loops' X-research interactions, each drawn from HubActivityEvents of real runs, steps and events.
//   TerminalAgentTree (1444) the runs as a box-drawn tree, each step a leaf with its badge, a dot on the active branch
//   VerifiedStamp (1445)     each judging step a check bar filling to its pass share, then VERIFIED / PASS / FAIL /
//                            PENDING stamped with the receipt's sha256
//   EscalationBar (1452)     each run paused on an ask or escalated by a judge, its pass share against the 60% line
//   VerdictSorter (1447)     every verdict streaming from its judge lane into labelled bins, pass@k when judged twice+
//   HandoffFlow (#15)        the hand-offs between agents as bands, width the tasks handed
//   SearchFanTrace (1446, 1453) the search steps as a fan with its active route, and the tokens-per-step trace with
//                            verdict flips as spikes and search fronts marked
//   EdgeBundledRunGraph (#13) every run's thread bundled from its loop into a tile per status
//   TaskPickupStrip (#27)    the newest claims, hand-offs and moves on the task board as cards
//   SwarmPlume (1449)        every event one dot in one rising cloud: across by time, up by its stage, coloured by verb
// Spec 0062:
//   AgentOrgChart (XR-H51/H52) the agents as nodes, parent -> child runs and agent messages as edges, a pulse gliding
//                            along an edge only while its newest real event is recent
//   RadarAgentPicker (XR-M22) the agents as blips on a radar (angle by name, nearer the centre the more recent) that
//                            filters the runs and the org chart; its sweep is hub-sweep, still when motion is reduced
//   BoxActivityCard (XR-STREAM) an agent box's start, terminal lines and end, from loop.box_executions and box_events
// Spec 0072 (XR-H15, XR-H39, XR-H49): the verdict sorter's trajectories into the judge, a drifting trace label and
// climbing counts; the hand-off Sankey's particles along its bands; the search fan's branches, route and front counted;
// RunStampCard, /runs' own verified stamp sequence (check bars filling one by one, the stamp flashing then landing,
// advisor moments and the session log) for the newest delivered run.
// Spec 0074: the sorter's bins and total carry the cost their steps reported (loop.steps.cost_usd), "unpriced" when none
// did (XR-H15); the tree marks a forked run with its source and step and counts the forks (XR-H39); the search fan labels
// its active route, steps the refinement stepper and draws the metric strip, each from recorded rows (XR-H49); the box
// card counts and draws its terminal lines as typed (XR-H45, XR-H47).
// Spec 0079 (XR-H49): the route label counts the re-routes a run recorded (searchReroutes), when it recorded any.
// No hook; a deck passes the live events in.
import Link from 'next/link'
import type { RunSummary } from '@/lib/hub'
import {
  REFINE, STEPPER, VERDICT_BINS, activeRoute, agentTree, ago, entropyTrace, escalations, handoffFlows, refinement, runForks, searchFan, searchMetrics, searchReroutes, sessionLog, swarmPlume, taskPickups, usd, verdictSorter, verifiedStamp, type HubActivityEvent,
  type OrgChart, type RadarBlip,
} from '@/lib/hub-activity-stream'
import { CountUp } from '../CountUp'
import { verbTone } from './GraphOverlays'
import { IdleNote, VerbPill } from './parts'

const short = (s: string, n = 28) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function TerminalAgentTree({ events, title = 'Terminal agent tree' }: { events: readonly HubActivityEvent[]; title?: string }) {
  const tree = agentTree(events)
  const forks = runForks(events)
  return (
    <section className="xr-card" aria-label={title} data-tree-branches={tree.length} data-tree-forks={forks.length}>
      <div className="xr-head"><h3>{title}</h3><span className="xr-sub">{tree.filter((b) => b.active).length} active · {tree.length} {tree.length === 1 ? 'branch' : 'branches'} · <span className="xr-fork-count" data-testid="tree-fork-count">{forks.length} {forks.length === 1 ? 'fork' : 'forks'}</span></span></div>
      {!tree.length ? <IdleNote>No agent is working: each run, task owner and box appears here as a branch, each step a leaf with its verdict.</IdleNote> : (
        <div className="xr-tree" role="tree">
          <div className="xr-tree-line"><span className="xr-tree-node">hub · loop-engine</span><span className="muted">{tree.length} {tree.length === 1 ? 'branch' : 'branches'}</span></div>
          {tree.map((b, bi) => {
            const lastB = bi === tree.length - 1
            return (
              <div key={b.id} role="treeitem" aria-expanded="true" data-branch={b.id}>
                <div className="xr-tree-line">
                  <span className="xr-tree-pre">{lastB ? '└── ' : '├── '}</span>
                  {b.active && <span className="xr-tree-dot hub-beacon" aria-hidden="true" />}
                  {b.href ? <Link className="xr-tree-node" href={b.href}>{short(b.agent, 36)}</Link> : <span className="xr-tree-node">{short(b.agent, 36)}</span>}
                  <span className="muted">{b.id.replace(/^(run|task|box):/, '')}</span>
                  {b.status && <span className={`xr-tree-badge b-${b.active ? 'running' : b.status}`}>{b.status}</span>}
                </div>
                {/* Spec 0074 (XR-H39): the lineage on its own line under the branch, so a long branch never pushes it out of view. */}
                {b.forkOf && (
                  <div className="xr-tree-line">
                    <span className="xr-tree-pre">{lastB ? '    ' : '│   '}</span>
                    <span className="xr-tree-fork" data-fork-of={b.forkOf.step} title={`forked from ${b.forkOf.run} after step ${b.forkOf.step}`}>⑂ fork of {short(b.forkOf.run, 20)} @ step {b.forkOf.step}</span>
                  </div>
                )}
                {b.leaves.map((l, li) => (
                  <div key={l.node} className="xr-tree-line" data-leaf={l.node} data-active={l.active || undefined}>
                    <span className="xr-tree-pre">{lastB ? '    ' : '│   '}{li === b.leaves.length - 1 ? '└── ' : '├── '}</span>
                    {l.active ? <span className="xr-tree-dot hub-beacon" aria-hidden="true" /> : null}
                    <span>{l.node}</span>
                    <span className={`xr-tree-badge b-${l.verdict ?? l.status}`}>{l.verdict ?? l.status}</span>
                    {l.rounds > 1 && <span className="muted">×{l.rounds}</span>}
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

export function VerifiedStamp({ run, events, still = false }: { run: Pick<RunSummary, 'status' | 'receipt_sha256'> | null; events: readonly HubActivityEvent[]; still?: boolean }) {
  const s = verifiedStamp(run, events)
  return (
    <section className="xr-card" aria-label="Verified stamp" data-stamp={s.state}>
      <div className="xr-head"><h3>Checks &amp; stamp</h3><span className="xr-sub">{s.checks.length} {s.checks.length === 1 ? 'check' : 'checks'} judged</span></div>
      <div className="xr-stamp-wrap">
        {s.checks.length ? (
          <ul className="xr-checks">
            {s.checks.map((c) => (
              <li key={c.label} className={`xr-check ${c.state}`} data-check={c.label}>
                <span className="xr-mono" title={c.label}>{short(c.label, 16)}</span>
                <span className="xr-check-bar"><i className={still ? undefined : 'hub-fill-bar'} style={{ width: `${Math.round((c.total ? c.passed / c.total : 0) * 100) || 4}%` }} /></span>
                <span aria-label={c.state}>{c.state === 'ok' ? '✓' : c.state === 'bad' ? '✗' : '…'}</span>
              </li>
            ))}
          </ul>
        ) : <IdleNote>No judging step has recorded a verdict yet; each one becomes a check bar here.</IdleNote>}
        <div className={`xr-stamp s-${s.state}${s.state === 'VERIFIED' && !still ? ' hub-stamp-in' : ''}`} role="img" aria-label={`${s.state}${s.sha256 ? `, receipt sha256 ${s.sha256.slice(0, 12)}` : ''}`}>
          <b>{s.state === 'VERIFIED' ? '✓ VERIFIED' : s.state}</b>
          <code>{s.sha256 ? `sha256 ${s.sha256.slice(0, 12)}` : 'no receipt yet'}</code>
        </div>
      </div>
    </section>
  )
}

/** Spec 0072 (XR-H39): /runs' own verified stamp, for `run` (stampRun: the newest run delivered with a receipt): its
 *  named check bars filling one after the other, the stamp flashing and then landing once they are full, the advisor
 *  moments (each judging step's verdict) and the run's session log. With no run, the honest idle note. */
export function RunStampCard({ run, events, still = false }: { run: Pick<RunSummary, 'run_id' | 'graph_id' | 'status' | 'receipt_sha256'> | null; events: readonly HubActivityEvent[]; still?: boolean }) {
  const mine = run ? events.filter((e) => e.runId === run.run_id) : []
  const s = verifiedStamp(run, mine)
  const log = run ? sessionLog(events, run.run_id) : []
  const advisor = log.filter((l) => l.advisor)
  const step = 0.6
  return (
    <section className="xr-card xr-stamp-seq" aria-label="Verified stamp sequence" data-testid="runs-stamp" data-stamp={run ? s.state : undefined}
      data-checks={s.checks.length} data-log={log.length} data-advisor={advisor.length}>
      <div className="xr-head"><h3>Verified stamp</h3><span className="xr-sub">{run ? <>newest delivered run · <Link href={`/runs/${encodeURIComponent(run.run_id)}`}>{short(run.run_id, 24)}</Link></> : 'no run read yet'}</span></div>
      {!run ? <IdleNote>No run yet: the newest run delivered with a receipt fills its check bars here, one by one, then gets its stamp.</IdleNote> : <>
        <div className="xr-stamp-wrap">
          {s.checks.length ? (
            <ul className="xr-checks">
              {s.checks.map((c, i) => (
                <li key={c.label} className={`xr-check ${c.state}`} data-check={c.label}>
                  <span className="xr-mono" title={c.label}>{short(c.label, 16)}</span>
                  <span className="xr-check-bar"><i className={still ? undefined : 'hub-fill-bar'} style={{ width: `${Math.round((c.total ? c.passed / c.total : 0) * 100) || 4}%`, animationDelay: still ? undefined : `${i * step}s` }} /></span>
                  <span aria-label={c.state}>{c.state === 'ok' ? '✓' : c.state === 'bad' ? '✗' : '…'}</span>
                </li>
              ))}
            </ul>
          ) : <IdleNote>No judging step of this run recorded a verdict.</IdleNote>}
          <div className={`xr-stamp s-${s.state}${still ? '' : ' hub-stamp-flash'}`} style={still ? undefined : { animationDelay: `${s.checks.length * step}s` }} role="img"
            aria-label={`${s.state}${s.sha256 ? `, receipt sha256 ${s.sha256.slice(0, 12)}` : ''}`}>
            <b>{s.state === 'VERIFIED' ? '✓ VERIFIED' : s.state}</b>
            <code>{s.sha256 ? `sha256 ${s.sha256.slice(0, 12)}` : 'no receipt yet'}</code>
          </div>
        </div>
        {advisor.length > 0 && <p className="xr-advisor small" data-testid="runs-stamp-advisor">{advisor.slice(-3).map((a) => <span key={`${a.at}-${a.node}`} className="xr-chip">advisor · {short(a.node ?? '', 16)} {a.verdict}</span>)}</p>}
        <ol className="xr-session-log" aria-label="Session log">
          {log.map((l, i) => <li key={`${l.at}-${i}`} data-advisor={l.advisor || undefined}><time dateTime={l.at}>{l.at.slice(11, 19)}</time> <span title={l.text}>{short(l.text, 56)}</span></li>)}
        </ol>
      </>}
    </section>
  )
}

/** The cheap layer's line: at or above it a run reads sharp; below it, the decision goes to a person. */
export const ESCALATION_LINE = 0.6
export function EscalationBar({ events, now = null }: { events: readonly HubActivityEvent[]; now?: number | null }) {
  const list = escalations(events)
  return (
    <section className={`xr-esc${list.length ? '' : ' calm'}`} aria-label="Owner escalation" data-escalations={list.length}>
      <div className="xr-head" style={{ margin: 0 }}><h3>{list.length ? `${list.length} ${list.length === 1 ? 'run needs' : 'runs need'} the owner` : 'Escalation bar'}</h3><span className="xr-sub">pass share of each run&apos;s verdicts; the line is {Math.round(ESCALATION_LINE * 100)}%</span></div>
      {!list.length ? <IdleNote>No run is paused on an ask or escalated by a judge.</IdleNote> : list.map((e) => {
        const v = e.confidence
        return (
          <div key={e.runId} className="xr-esc-row" data-escalation={e.runId} data-reason={e.reason}>
            <span className="xr-esc-name"><VerbPill verb="escalating" /> <strong title={e.agent}>{short(e.agent)}</strong>{e.node && <> at <code>{e.node}</code></>}</span>
            <span className="xr-esc-meter" role="img" aria-label={v === null ? 'no verdict yet' : `${Math.round(v * 100)}% passed`} style={{ ['--xr-line' as string]: `${ESCALATION_LINE * 100}%` }}>
              <i className={`hub-fill-bar${v !== null && v < 0.4 ? ' hi' : ''}`} style={{ width: `${v === null ? 100 : Math.max(4, Math.round(v * 100))}%`, opacity: v === null ? 0.35 : 1 }} />
            </span>
            <span className="small">{e.reason === 'paused_ask' ? 'asks the owner' : 'split → owner'} · {ago(e.since, now)} {e.href && <Link href={e.href}>Steer</Link>}</span>
          </div>
        )
      })}
    </section>
  )
}

/** Spec 0069: `compact` lays the same sorter out narrower (shorter lane names, no outcome word), for /runs' first screen.
 *  Spec 0072 (XR-H15): each judge lane sends a particle along its trajectory into the judge, the newest verdict's lane
 *  name drifts along its bin's stream as a trace label, and the bins' counts and the total climb to their values; none
 *  moves when motion is reduced. */
export function VerdictSorter({ events, still = false, compact = false }: { events: readonly HubActivityEvent[]; still?: boolean; compact?: boolean }) {
  const s = verdictSorter(events)
  const lanes = s.lanes.slice(0, 6)
  const bins = s.bins.filter((b) => b.count > 0 || (VERDICT_BINS as readonly string[]).slice(0, 4).includes(b.id))
  const { W, name, laneX, judgeX, binX } = compact ? { W: 340, name: 12, laneX: 108, judgeX: 150, binX: 210 } : { W: 560, name: 22, laneX: 170, judgeX: 250, binX: 430 }
  const H = Math.max(120, Math.max(lanes.length, bins.length) * 26 + 20)
  const laneY = (i: number) => 18 + i * ((H - 36) / Math.max(1, lanes.length - 1 || 1))
  const binY = (i: number) => 14 + i * 26
  const out = judgeX + 16, bend = (binX - out) * 0.4
  const binPath = (i: number) => `M${out},${H / 2} C${out + bend},${H / 2} ${binX - bend},${binY(i) + 9} ${binX},${binY(i) + 9}`
  // Spec 0073 (XR-H15): the drifting label's own path stops short of its bin and rides above the stream, its text ending
  // at the path's point, so it never covers the bin's "PASS 11".
  const driftPath = (i: number) => `M${out},${H / 2 - 5} C${out + bend},${H / 2 - 5} ${binX - bend},${binY(i) + 3} ${binX - 6},${binY(i) + 3}`
  const lanePath = (i: number) => `M${laneX},${laneY(i)} C${laneX + 40},${laneY(i)} ${judgeX - 30},${H / 2} ${judgeX},${H / 2}`
  // The newest verdict: its lane's name drifts along its bin's stream.
  const newest = [...events].filter((e) => e.kind === 'step_completed' && e.verdict && e.nodeId).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))[0] ?? null
  const driftBin = newest ? bins.findIndex((b) => b.id === newest.verdict) : -1
  const particles = still ? 0 : lanes.length + bins.filter((b) => b.count > 0).length
  return (
    <section className={`xr-card${compact ? ' xr-sorter-compact' : ''}`} aria-label="Verdict sorter" data-verdicts={s.total} data-sorter-particles={particles} data-sorter-lanes={lanes.length}
      data-cost-priced={s.cost.priced} data-cost-bins={bins.filter((b) => b.count > 0).length}>
      <div className="xr-head"><h3>Verdict sorter</h3><span className="xr-sub"><CountUp value={s.total} /> {s.total === 1 ? 'verdict' : 'verdicts'}{s.passAtK ? ` · pass@${s.passAtK.k}: ${s.passAtK.passed}/${s.passAtK.of} judges passed at least once` : ''}{s.total > 0 && <> · <span data-testid="sorter-cost-total">{s.cost.priced ? `${usd(s.cost.usd)} reported` : 'cost not reported'}</span></>}</span></div>
      {!s.total ? <IdleNote>No judge has ruled yet: every PASS, FAIL, BLOCKED and ESCALATE a step records streams from its judge into a bin here.</IdleNote> : (
        <svg viewBox={`0 0 ${W} ${H}`} className="xr-svg xr-sorter-svg" role="img" aria-label={bins.map((b) => `${b.id} ${b.count}`).join(', ')}>
          <rect x={judgeX} y={8} width={16} height={H - 16} rx={4} className="xr-judge" />
          <text x={judgeX + 8} y={H - 2} textAnchor="middle">judge</text>
          {lanes.map((l, i) => (
            <g key={l.node} data-lane={l.node} data-outcome={l.outcome}>
              <text x={4} y={laneY(i) + 4}>{short(l.node, name)} <tspan className="muted">{l.pass}/{l.total}{l.outcome !== 'single' && !compact ? ` ${l.outcome}` : ''}</tspan></text>
              <path d={lanePath(i)} className="xr-lane" stroke="var(--muted)" />
              {!still && <circle r={2} cx={0} cy={0} className="xr-traj-particle hub-orb-glide" data-trajectory={l.node} style={{ offsetPath: `path('${lanePath(i)}')`, animationDuration: `${1.8 + i * 0.25}s` }} />}
            </g>
          ))}
          {bins.map((b, i) => (
            <g key={b.id} data-bin={b.id}>
              <path d={binPath(i)} className={`xr-lane xr-c-${b.id}`} strokeOpacity={b.count ? 0.6 : 0.15} strokeWidth={1 + Math.min(6, b.count)} fill="none" />
              <rect x={binX} y={binY(i)} width={124} height={18} rx={4} className={`xr-bin xr-bin-fill xr-c-${b.id}`} />
              <text x={binX + 8} y={binY(i) + 13}>{b.id} <tspan fontWeight="700"><CountUp value={b.count} /></tspan>{b.count > 0 && <tspan className="xr-bin-cost" data-bin-cost={b.priced ? 'priced' : 'unpriced'}>{` · ${b.priced ? usd(b.usd) : 'unpriced'}`}</tspan>}</text>
              {!still && b.count > 0 && <circle r={2.4} cx={0} cy={0} className={`xr-particle hub-orb-glide xr-c-${b.id}`} style={{ offsetPath: `path('${binPath(i)}')`, animationDuration: `${1.6 + i * 0.3}s` }} />}
              {!still && i === driftBin && newest?.nodeId && <text className="xr-drift-label hub-orb-glide" data-drift={b.id} textAnchor="end" style={{ offsetPath: `path('${driftPath(i)}')`, animationDuration: '4.2s' }}>{short(newest.nodeId, 12)}</text>}
            </g>
          ))}
        </svg>
      )}
    </section>
  )
}

/** #15 (spec 0072, XR-H15): the hand-offs as a Sankey, one band per pair, its width the tasks handed, with particles
 *  travelling along each band (one per hand-off, at most three) from the agent that handed to the one that took it; the
 *  total climbs to its value. Still when motion is reduced. */
export function HandoffFlow({ events, still = false }: { events: readonly HubActivityEvent[]; still?: boolean }) {
  const flows = handoffFlows(events).slice(0, 8)
  const froms = [...new Set(flows.map((f) => f.from))], tos = [...new Set(flows.map((f) => f.to))]
  const H = Math.max(80, Math.max(froms.length, tos.length) * 30 + 16), W = 520
  const y = (list: string[], v: string) => 16 + list.indexOf(v) * ((H - 32) / Math.max(1, list.length - 1 || 1)) + (list.length === 1 ? (H - 32) / 2 : 0)
  const band = (f: { from: string; to: string }) => `M150,${y(froms, f.from)} C260,${y(froms, f.from)} 260,${y(tos, f.to)} 370,${y(tos, f.to)}`
  const total = flows.reduce((s, f) => s + f.count, 0)
  const particles = still ? 0 : flows.reduce((s, f) => s + Math.min(3, f.count), 0)
  return (
    <section className="xr-card" aria-label="Hand-off flow" data-handoffs={flows.length} data-handoff-particles={particles}>
      <div className="xr-head"><h3>Hand-off flow</h3><span className="xr-sub"><CountUp value={total} /> hand-offs between agents</span></div>
      {!flows.length ? <IdleNote>No agent has handed work to another yet: each hand-off draws a band from one agent to the next.</IdleNote> : (
        <svg viewBox={`0 0 ${W} ${H}`} className="xr-svg xr-flow-svg" role="img" aria-label={flows.map((f) => `${f.from} to ${f.to}: ${f.count}`).join(', ')}>
          {flows.map((f) => <path key={`${f.from}>${f.to}`} d={band(f)} className="xr-flow-band" strokeWidth={3 + f.count * 4} data-flow={`${f.from}>${f.to}`} />)}
          {!still && flows.flatMap((f, fi) => Array.from({ length: Math.min(3, f.count) }, (_, k) => (
            <circle key={`p-${f.from}>${f.to}-${k}`} r={3} cx={0} cy={0} className="xr-handoff-particle hub-orb-glide" data-handoff-particle={`${f.from}>${f.to}`}
              style={{ offsetPath: `path('${band(f)}')`, animationDuration: `${2.2 + fi * 0.2}s`, animationDelay: `${(k * 2.2) / Math.min(3, f.count)}s` }} />
          )))}
          {froms.map((a) => <g key={`f-${a}`}><rect x={6} y={y(froms, a) - 11} width={144} height={22} rx={5} className="xr-flow-node" /><text x={14} y={y(froms, a) + 4}>{short(a, 20)}</text></g>)}
          {tos.map((a) => <g key={`t-${a}`}><rect x={370} y={y(tos, a) - 11} width={144} height={22} rx={5} className="xr-flow-node" /><text x={378} y={y(tos, a) + 4}>{short(a, 20)}</text></g>)}
        </svg>
      )}
    </section>
  )
}

export function SearchFanTrace({ events }: { events: readonly HubActivityEvent[] }) {
  const fan = searchFan(events)
  const trace = entropyTrace(events)
  const route = activeRoute(fan)
  const metrics = searchMetrics(events)
  const refine = refinement(events)
  // Spec 0079 (XR-H49): a run that went back to a search node it had settled (a FAIL routed back to gather).
  const reroutes = searchReroutes(events)
  const frontNode = fan.find((n) => n.front)
  const frontBranch = frontNode ? fan.find((n) => n.id === frontNode.parent) : undefined
  const W = 260, H = 150, rx = W / 2, ry = H - 10
  const branches = fan.filter((n) => n.depth === 1)
  const pos = new Map<string, { x: number; y: number }>([['root', { x: rx, y: ry }]])
  branches.forEach((b, i) => {
    const a = -Math.PI / 2 + (i - (branches.length - 1) / 2) * Math.min(0.5, 2.4 / Math.max(1, branches.length))
    pos.set(b.id, { x: rx + Math.cos(a) * 70, y: ry + Math.sin(a) * 62 })
    const kids = fan.filter((n) => n.parent === b.id)
    kids.forEach((k, j) => { const ka = a + (j - (kids.length - 1) / 2) * Math.min(0.22, 1 / Math.max(1, kids.length)); pos.set(k.id, { x: rx + Math.cos(ka) * 124, y: ry + Math.sin(ka) * 120 }) })
  })
  const TW = 300, TH = 120, X = (i: number) => 8 + (i * (TW - 16)) / Math.max(1, trace.length - 1), Y = (v: number) => TH - 14 - v * (TH - 30)
  const line = trace.map((s, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(s.value).toFixed(1)}`).join(' ')
  return (
    <section className="xr-card" aria-label="Search fan and entropy trace" data-fan={fan.length} data-trace={trace.length} data-fan-branches={branches.length}
      data-fan-route={fan.filter((n) => n.on && n.parent).length} data-fan-front={fan.some((n) => n.front) ? 'true' : undefined}
      data-refine-at={refine.at} data-route-label={route ? 'true' : undefined} data-fan-reroutes={reroutes}>
      <div className="xr-head"><h3>Search fan &amp; entropy trace</h3><span className="xr-sub">search branches, and output tokens per step (spikes where a verdict flipped)</span></div>
      {!fan.length && !trace.length ? <IdleNote>No search or evaluation step has run: a search branch fans out here and each step adds a point to the trace.</IdleNote> : <>
        <dl className="xr-metric-strip" aria-label="Search metrics" data-testid="search-metrics" data-metrics={6}>
          {([['breadth', metrics.breadth, 'search branches'], ['depth', metrics.depth, 'hops on the active route'], ['tokens', metrics.tokens, 'output tokens over the steps read (the trace\'s measure)'],
            ['exploration', metrics.exploration, 'search steps'], ['critic', metrics.critic, 'verdicts judged'], ['diversity', metrics.diversity, 'distinct nodes that settled a step']] as const).map(([k, v, t]) => (
            <div key={k} title={t} data-metric={k}><dt>{k}</dt><dd>{v.toLocaleString('en-US')}</dd></div>
          ))}
        </dl>
        <ol className="xr-refine" aria-label="Refinement stepper" data-testid="search-refine">
          {REFINE.map((r, i) => <li key={r} className={`${refine.reached[i] ? 'on' : ''}${i === refine.at ? ' at' : ''}`} data-stage={i + 1} aria-current={i === refine.at ? 'step' : undefined}><b>{i + 1}</b> {r}</li>)}
        </ol>
        <div className="xr-grid-2" style={{ margin: 0 }}>
          <svg viewBox={`0 0 ${W} ${H}`} className="xr-svg" role="img" aria-label={`${branches.length} search branches, ${fan.length - branches.length - 1} steps`}>
            {!fan.length && <text x={rx} y={H / 2} textAnchor="middle" fill="var(--muted)" fontSize="11">no search step in this read</text>}
            {fan.filter((n) => n.parent).map((n) => { const a = pos.get(n.parent!), b = pos.get(n.id); return a && b ? <line key={n.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`xr-fan-edge${n.on ? ' on' : ''}`} /> : null })}
            {fan.map((n) => { const p = pos.get(n.id); return p ? <circle key={n.id} cx={p.x} cy={p.y} r={n.depth === 0 ? 4 : n.front ? 4.5 : 3} className={`xr-fan-node${n.on ? ' on' : ''}${n.front ? ' front hub-beacon' : ''}`} data-fan-node={n.id}><title>{n.label}</title></circle> : null })}
            {frontNode && <text x={6} y={12} fontSize="10.5" fill="var(--muted)">{`search front: ${short(`${frontBranch?.label ?? 'search'} · ${frontNode.label}`, 30)}`}</text>}
            {route && <text x={W - 6} y={H - 2} textAnchor="end" fontSize="10.5" fontWeight="700" fill="var(--text)" data-testid="search-route-label">{`route ${route.route} · depth ${route.depth} · ${route.hops} ${route.hops === 1 ? 'hop' : 'hops'}${reroutes ? ` · ↻ ${reroutes} ${reroutes === 1 ? 're-route' : 're-routes'}` : ''}`}</text>}
          </svg>
          <svg viewBox={`0 0 ${TW} ${TH}`} className="xr-svg" role="img" aria-label={`${trace.length} steps traced, ${trace.filter((s) => s.spike).length} verdict flips`}>
            <line x1={8} y1={TH - 14} x2={TW - 8} y2={TH - 14} className="xr-axis" />
            {trace.filter((s) => s.spike || s.front).map((s) => { const i = trace.indexOf(s); return <line key={`sp-${i}`} x1={X(i)} y1={TH - 14} x2={X(i)} y2={Y(s.value)} className="xr-entropy-spike" /> })}
            {trace.length > 1 && <path d={`${line} L${X(trace.length - 1)},${TH - 14} L${X(0)},${TH - 14} Z`} className="xr-entropy-area" />}
            {trace.length > 0 && <path d={line} className="xr-entropy-line" />}
            {trace.map((s, i) => <circle key={i} cx={X(i)} cy={Y(s.value)} r={s.spike || s.front ? 3 : 1.8} fill={s.spike ? 'var(--warn)' : 'var(--cat-2)'} data-sample={s.step}><title>{`step ${s.step} ${s.node}${s.spike ? ' · verdict flipped' : ''}${s.front ? ' · new search front' : ''}`}</title></circle>)}
            <text x={8} y={11} fontSize="10.5" fill="var(--muted)">tokens per step{trace.length ? ` · ${trace.length} steps` : ' · none yet'}</text>
          </svg>
        </div>
      </>}
    </section>
  )
}

const BUNDLE_TILES = [['DELIVERED', 'delivered'], ['RUNNING', 'running'], ['PAUSED_ASK', 'asks'], ['FAILED', 'failed'], ['ABORTED', 'aborted'], ['UNKNOWN', 'unknown']] as const
export function EdgeBundledRunGraph({ runs }: { runs: readonly RunSummary[] }) {
  const graphs = [...new Set(runs.map((r) => r.graph_id))].sort().slice(0, 10)
  const H = Math.max(140, graphs.length * 26 + 20), W = 560
  const gy = (i: number) => 14 + i * ((H - 28) / Math.max(1, graphs.length - 1 || 1)) + (graphs.length === 1 ? (H - 28) / 2 : 0)
  const ty = (i: number) => 10 + i * ((H - 20) / BUNDLE_TILES.length)
  return (
    <section className="xr-card" aria-label="Edge-bundled run graph" data-bundle={runs.length}>
      <div className="xr-head"><h3>Runs, bundled by loop</h3><span className="xr-sub">each thread one run, from its loop graph into its status</span></div>
      {!runs.length ? <IdleNote>No run yet: each run will draw one thread from its loop into a tile for its status.</IdleNote> : (
        <svg viewBox={`0 0 ${W} ${H}`} className="xr-svg xr-bundle-svg" role="img" aria-label={BUNDLE_TILES.map(([s, l]) => `${l} ${runs.filter((r) => r.status === s).length}`).join(', ')}>
          {runs.slice(0, 120).map((r, i) => {
            const gi = graphs.indexOf(r.graph_id), ti = BUNDLE_TILES.findIndex(([s]) => s === r.status)
            if (gi < 0) return null
            const y0 = gy(gi), y1 = ty(Math.max(0, ti)) + (H - 20) / BUNDLE_TILES.length / 2 - 4, jitter = ((i * 37) % 9) - 4
            return <path key={r.run_id} d={`M170,${y0} C280,${y0} 300,${H / 2 + jitter} 340,${H / 2 + jitter} S400,${y1} 420,${y1}`} className={`xr-thread${r.status === 'RUNNING' || r.status === 'PAUSED_ASK' ? ' on' : ''}`} data-thread={r.run_id} />
          })}
          {graphs.map((g, i) => <g key={g}><rect x={4} y={gy(i) - 10} width={166} height={20} rx={4} className="xr-src" /><text x={10} y={gy(i) + 4}>{short(g, 22)} <tspan fontWeight="700">{runs.filter((r) => r.graph_id === g).length}</tspan></text></g>)}
          {BUNDLE_TILES.map(([s, l], i) => { const n = runs.filter((r) => r.status === s).length; return <g key={s} data-tile={s}><rect x={420} y={ty(i)} width={134} height={(H - 20) / BUNDLE_TILES.length - 6} rx={5} className={`xr-tile${n && (s === 'RUNNING' || s === 'PAUSED_ASK') ? ' on' : ''}`} /><text x={428} y={ty(i) + 14}>{l} <tspan fontWeight="700">{n}</tspan></text></g> })}
        </svg>
      )}
    </section>
  )
}

export function TaskPickupStrip({ events, now = null }: { events: readonly HubActivityEvent[]; now?: number | null }) {
  const cards = taskPickups(events)
  return (
    <section className="xr-card" aria-label="Task pick-up strip" data-pickups={cards.length}>
      <div className="xr-head"><h3>Task pick-up</h3><span className="xr-sub">claims, hand-offs and moves on the task board, newest first</span></div>
      {!cards.length ? <IdleNote>No task has been claimed or handed off yet.</IdleNote> : (
        <div className="xr-pickup">
          {cards.map((e) => (
            <article key={e.id} className={`xr-pick k-${e.kind}`} data-pickup={e.kind}>
              <VerbPill verb={e.verb} />
              {e.peer ? <span className="xr-handoff-arrow">{short(e.agent, 14)} <i aria-hidden="true" /> {short(e.peer, 14)}</span> : <strong>{short(e.agent, 24)}</strong>}
              <span className="xr-pick-title" title={e.label}>{e.href ? <Link href={e.href}>{e.taskId ?? e.label}</Link> : e.taskId ?? e.label}</span>
              <span className="xr-when">{ago(e.at, now) || e.at.slice(0, 16).replace('T', ' ')}</span>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

export function SwarmPlume({ events, still = false }: { events: readonly HubActivityEvent[]; still?: boolean }) {
  const dots = swarmPlume(events)
  const W = 560, H = 150, L = 64
  return (
    <section className="xr-card" aria-label="Swarm plume" data-plume={dots.length}>
      <div className="xr-head"><h3>Swarm plume</h3><span className="xr-sub">every event one dot: across by time, up by its stage</span></div>
      {!dots.length ? <IdleNote>No agent event yet: each run step, claim, hand-off, fact and box event will rise here as one dot.</IdleNote> : (
        <svg viewBox={`0 0 ${W} ${H}`} className="xr-svg" role="img" aria-label={`${dots.length} events from ${new Set(dots.map((d) => d.agent)).size} agents`}>
          {STEPPER.map((s, i) => { const y = H - 12 - ((i + 0.5) / STEPPER.length) * (H - 24); return <g key={s}><line x1={L} y1={y} x2={W - 6} y2={y} className="xr-axis" strokeDasharray="2 4" /><text x={4} y={y + 4} fontSize="10" fill="var(--muted)" fontFamily="ui-monospace, monospace">{s}</text></g> })}
          {dots.map((d, i) => <circle key={d.id} cx={L + d.x * (W - L - 12)} cy={H - 12 - d.y * (H - 24)} r={2.6} fill={verbTone(d.verb)} fillOpacity={0.85} className={!still && i >= dots.length - 6 ? 'hub-beacon' : undefined} data-dot={d.verb}><title>{d.label}</title></circle>)}
        </svg>
      )}
    </section>
  )
}

// --- spec 0062 ----------------------------------------------------------------------------------------------------------

const ORG_W = 560, NODE_W = 150, NODE_H = 24
/** Where each org-chart node sits: a column per spawn depth (or two columns when nothing spawned anything). */
export function orgLayout(chart: OrgChart): Map<string, { x: number; y: number }> {
  const deep = Math.max(0, ...chart.nodes.map((n) => n.depth))
  const cols = deep === 0 ? Math.min(2, chart.nodes.length) : Math.min(4, deep + 1)
  const col = (i: number, n: OrgChart['nodes'][number]) => (deep === 0 ? i % Math.max(1, cols) : Math.min(cols - 1, n.depth))
  const per = new Map<number, number>()
  const at = chart.nodes.map((n, i) => { const c = col(i, n); const row = per.get(c) ?? 0; per.set(c, row + 1); return { id: n.id, c, row } })
  const gap = cols > 1 ? (ORG_W - 12 - NODE_W) / (cols - 1) : 0
  return new Map(at.map((p) => [p.id, { x: 6 + p.c * gap, y: 12 + p.row * 36 }]))
}

export function AgentOrgChart({ chart, focus = null, still = false, title = 'Agent org chart' }: { chart: OrgChart; focus?: string | null; still?: boolean; title?: string }) {
  const pos = orgLayout(chart)
  const H = Math.max(60, ...[...pos.values()].map((p) => p.y + NODE_H + 12))
  const near = new Set(focus ? [focus, ...chart.edges.flatMap((e) => (e.from === focus ? [e.to] : e.to === focus ? [e.from] : []))] : [])
  const path = (from: string, to: string) => {
    const a = pos.get(from)!, b = pos.get(to)!
    const y1 = a.y + NODE_H / 2, y2 = b.y + NODE_H / 2
    if (Math.abs(a.x - b.x) < 1) { const x = a.x + NODE_W, bend = x + 40 + Math.abs(y2 - y1) / 6; return `M${x},${y1} C${bend},${y1} ${bend},${y2} ${x},${y2}` }
    const [l, r, ly, ry] = a.x < b.x ? [a.x + NODE_W, b.x, y1, y2] : [a.x, b.x + NODE_W, y1, y2]
    const mid = (l + r) / 2
    return `M${l},${ly} C${mid},${ly} ${mid},${ry} ${r},${ry}`
  }
  const spawns = chart.edges.filter((e) => e.kind === 'spawn').length
  return (
    <section className="xr-card" aria-label={title} data-org-nodes={chart.nodes.length} data-org-edges={chart.edges.length} data-org-pulsing={chart.pulsing}>
      <div className="xr-head"><h3>{title}</h3><span className="xr-sub">{spawns} parent → child · {chart.edges.length - spawns} message {chart.edges.length - spawns === 1 ? 'link' : 'links'} · {chart.pulsing} active now</span></div>
      {!chart.nodes.length ? <IdleNote>No run read yet: each agent appears here as a node, a run it started as an edge to the child&apos;s agent, and a message between runs as a dashed edge.</IdleNote> : (
        <svg viewBox={`0 0 ${ORG_W} ${H}`} className="xr-svg xr-org-svg" role="img" aria-label={`${chart.nodes.length} agents, ${chart.edges.map((e) => `${e.from} ${e.kind === 'spawn' ? 'started' : 'messaged'} ${e.to} ${e.count}×`).join(', ') || 'no link between them'}`}>
          {chart.edges.map((e) => {
            const d = path(e.from, e.to)
            const dim = focus !== null && !(near.has(e.from) && near.has(e.to) && (e.from === focus || e.to === focus))
            return (
              <g key={`${e.kind}>${e.from}>${e.to}`} data-org-edge={`${e.from}>${e.to}`} data-kind={e.kind} data-recent={e.recent ? 'true' : undefined} className={dim ? 'xr-org-dim' : undefined}>
                <path d={d} className={`xr-org-edge k-${e.kind}${e.recent ? ' recent' : ''}`} strokeWidth={1.2 + Math.min(4, e.count)}><title>{`${e.from} ${e.kind === 'spawn' ? 'started' : 'sent'} ${e.count} ${e.kind === 'spawn' ? (e.count === 1 ? 'run' : 'runs') : (e.count === 1 ? 'message' : 'messages')} to ${e.to}, newest ${e.last.replace('T', ' ').slice(0, 16)} UTC`}</title></path>
                {e.recent && !still && <circle r={3} cx={0} cy={0} className="xr-org-pulse hub-orb-glide" data-pulse={`${e.from}>${e.to}`} style={{ offsetPath: `path('${d}')` }} />}
              </g>
            )
          })}
          {chart.nodes.map((n) => {
            const p = pos.get(n.id)!
            const dim = focus !== null && !near.has(n.id)
            return (
              <g key={n.id} data-org-node={n.id} data-active={n.active ? 'true' : undefined} className={dim ? 'xr-org-dim' : undefined}>
                <rect x={p.x} y={p.y} width={NODE_W} height={NODE_H} rx={5} className={`xr-org-node${n.active ? ' on' : ''}${n.id === focus ? ' focus' : ''}`} />
                {n.active && <circle cx={p.x + 10} cy={p.y + NODE_H / 2} r={3} className={`xr-org-live${still ? '' : ' hub-beacon'}`} />}
                <text x={p.x + (n.active ? 18 : 8)} y={p.y + 16}>{short(n.id, n.active ? 17 : 19)} <tspan className="muted">{n.runs ? `${n.runs}` : ''}</tspan><title>{`${n.id}: ${n.runs} ${n.runs === 1 ? 'run' : 'runs'} read${n.active ? ', one still going' : ''}`}</title></text>
              </g>
            )
          })}
        </svg>
      )}
    </section>
  )
}

const RADAR = 100, RADAR_R = 88
const polar = (deg: number, r: number) => { const a = (deg * Math.PI) / 180; return { x: +(RADAR + Math.cos(a) * r * RADAR_R).toFixed(1), y: +(RADAR + Math.sin(a) * r * RADAR_R).toFixed(1) } }
export function RadarAgentPicker({ blips, selected = null, onPick, hrefFor, still = false }: { blips: readonly RadarBlip[]; selected?: string | null
  /** Pick an agent (null: every agent); without it the chips are plain links. */
  onPick?: (agent: string | null) => void
  /** The address that shows one agent's runs (or every run), so a page with no script filters too. */
  hrefFor: (agent: string | null) => string
  still?: boolean }) {
  const edge = polar(-35, 1)
  const pick = (a: string | null) => (e: { preventDefault(): void; metaKey?: boolean; ctrlKey?: boolean }) => { if (!onPick || e.metaKey || e.ctrlKey) return; e.preventDefault(); onPick(a) }
  return (
    <section className="xr-card xr-radar" aria-label="Agent radar" data-radar-blips={blips.length} data-radar-selected={selected ?? undefined}>
      <div className="xr-head"><h3>Agent radar</h3><span className="xr-sub">pick an agent to filter the runs and the org chart; nearer the centre, the more recent</span></div>
      {!blips.length ? <IdleNote>No agent on the radar yet: each agent of the runs read becomes a blip here.</IdleNote> : (
        <div className="xr-radar-body">
          <svg viewBox="0 0 200 200" className="xr-svg xr-radar-svg" role="img" aria-label={`${blips.length} agents: ${blips.slice(0, 8).map((b) => b.agent).join(', ')}`}>
            {[1, 0.66, 0.33].map((r) => <circle key={r} cx={RADAR} cy={RADAR} r={r * RADAR_R} className="xr-radar-ring" />)}
            <line x1={RADAR - RADAR_R} y1={RADAR} x2={RADAR + RADAR_R} y2={RADAR} className="xr-radar-ring" />
            <line x1={RADAR} y1={RADAR - RADAR_R} x2={RADAR} y2={RADAR + RADAR_R} className="xr-radar-ring" />
            <g className={still ? 'xr-radar-sweep' : 'xr-radar-sweep hub-sweep'} aria-hidden="true">
              <circle cx={RADAR} cy={RADAR} r={RADAR_R} fill="none" stroke="none" />
              <path d={`M${RADAR},${RADAR} L${RADAR + RADAR_R},${RADAR} A${RADAR_R},${RADAR_R} 0 0,0 ${edge.x},${edge.y} Z`} className="xr-radar-wedge" />
            </g>
            {blips.map((b) => {
              const p = polar(b.angle, b.radius)
              return (
                <a key={b.agent} href={hrefFor(selected === b.agent ? null : b.agent)} onClick={pick(selected === b.agent ? null : b.agent)} data-blip={b.agent} aria-label={`${b.agent}${b.active ? ', running' : ''}`}>
                  <circle cx={p.x} cy={p.y} r={selected === b.agent ? 6 : 4.2} className={`xr-blip${b.active ? ' on' : ''}${selected === b.agent ? ' picked' : ''}${selected && selected !== b.agent ? ' xr-org-dim' : ''}`}>
                    <title>{`${b.agent}: ${b.runs} ${b.runs === 1 ? 'run' : 'runs'}${b.last ? `, last ${b.last.replace('T', ' ').slice(0, 16)} UTC` : ''}`}</title>
                  </circle>
                </a>
              )
            })}
          </svg>
          <nav className="xr-radar-chips" aria-label="Filter by agent">
            <Link href={hrefFor(null)} onClick={pick(null)} aria-current={selected === null ? 'true' : undefined} className="xr-chip">every agent</Link>
            {blips.slice(0, 12).map((b) => (
              <Link key={b.agent} href={hrefFor(b.agent)} onClick={pick(b.agent)} aria-current={selected === b.agent ? 'true' : undefined} className={`xr-chip${b.active ? ' on' : ''}`} data-radar-chip={b.agent}>
                {short(b.agent, 22)} <span className="muted">{b.runs}</span>
              </Link>
            ))}
          </nav>
        </div>
      )}
    </section>
  )
}

const BOX_KINDS = new Set(['box_started', 'box_command', 'box_stopped'])
export function BoxActivityCard({ events, now = null, title = 'Agent boxes' }: { events: readonly HubActivityEvent[]; now?: number | null; title?: string }) {
  const list = events.filter((e) => BOX_KINDS.has(e.kind)).slice(0, 10)
  const boxes = new Set(list.map((e) => e.target)).size
  return (
    <section className="xr-card" aria-label={title} data-box-events={list.length} data-box-terminal={list.filter((e) => e.line === 'terminal').length}>
      <div className="xr-head"><h3>{title}</h3><span className="xr-sub">{boxes} {boxes === 1 ? 'box' : 'boxes'} · its launches, terminal lines and ends</span></div>
      {!list.length ? <IdleNote>No agent box has run here, or the boxes can only be read by an admin with loop control on.</IdleNote> : (
        <ul className="xr-list">
          {list.map((e) => (
            <li key={e.id} data-box-event={e.kind} data-box-line={e.line}>
              <VerbPill verb={e.verb} />
              {e.line === 'terminal'
                ? <><span className="fb-role-tag" title={e.agent}>{short(e.agent, 14).toUpperCase()}</span> <code className="fb-cmd" title={e.label}>{short(e.label.startsWith(`${e.agent}: `) ? e.label.slice(e.agent.length + 2) : e.label, 64)}</code></>
                : <span className="xr-mono" title={e.label}>{short(e.label, 64)}</span>}
              <span className="xr-when">{ago(e.at, now) || e.at.slice(11, 16)}</span>
              {e.href && <Link href={e.href}>box</Link>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
