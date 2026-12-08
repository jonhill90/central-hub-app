// Spec 0054: the home page's X-research interactions, each drawn from real counts and HubActivityEvents.
//   MilestoneTrack (I7)        the hub's road to verified work: done ticks, a "you are here" ring, dotted ahead
//   ChangedOvernightDigest (747) what changed since midnight UTC: facts asserted, runs ended, tasks moved,
//                              contradictions and notes read; "Quiet overnight" when nothing did
//   DefaultIfNoReplyCard (1450) each run waiting on a person, with a deadline bar and what happens if no one answers
//   NightShiftGrid (1443)       one tile per job (run, task, box), filling as it settles, ghost tiles when free
//   ChangedOvernightStrip       spec 0064: the overnight digest as one row on the first screen, under the milestones
//   Spec 0072 (XR-H27): on /runs the night shift draws brief-to-grid threads and the hopping task pick-up sprite
// No hook; the home deck passes the live events in. Spec 0062: each item names its kind in data-brush-key (runs, tasks,
// boxes, asks, facts, graphs) so a stat pointed at on / spotlights it (HomeBrush.tsx).
import Link from 'next/link'
import { CheckCircle2 } from 'lucide-react'
import { ASK_FALLBACK, ago, askCountdowns, milestones, nightShift, overnightDigest, pickupHops, type AskQuestions, type Escalation, type HubActivityEvent } from '@/lib/hub-activity-stream'
import { PickupSprite } from './PickupSprite'
import { IdleNote } from './parts'

const MILESTONE_BRUSH: Record<string, string> = { facts: 'facts', graphs: 'graphs', run: 'runs', claim: 'tasks', handoff: 'tasks', verified: 'runs' }
/** A night-shift slot's kind, from its job id (run:, task:, box:), and a run waiting on a person is an ask too. */
export const slotBrush = (id: string, state: string) => (id.startsWith('run:') ? (state === 'waiting' ? 'runs asks' : 'runs') : id.startsWith('task:') ? 'tasks' : id.startsWith('box:') ? 'boxes' : undefined)

export function MilestoneTrack({ counts }: { counts: Parameters<typeof milestones>[0] }) {
  const stops = milestones(counts)
  const here = stops.find((s) => s.state === 'here')
  return (
    <section className="xr-card xr-milestones" aria-labelledby="xr-ms-title">
      <div className="xr-head"><h2 id="xr-ms-title">Milestone track</h2><span className="xr-sub">{here ? <>You are here: <strong>{here.label}</strong></> : 'Every milestone reached'}</span></div>
      <ol className="xr-track">
        {stops.map((s) => (
          <li key={s.id} className={s.state} data-milestone={s.id} data-state={s.state} aria-current={s.state === 'here' ? 'step' : undefined} data-brush-key={MILESTONE_BRUSH[s.id]}>
            <span className={`xr-ms${s.state === 'here' ? ' hub-beacon' : ''}`} aria-hidden="true">{s.state === 'done' ? '✓' : ''}</span>
            <b>{s.label}</b><span>{s.detail}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}

export function ChangedOvernightDigest({ events, now }: { events: readonly HubActivityEvent[]; now: number }) {
  const d = overnightDigest(events, now)
  const items: [string, number, string][] = [['facts', d.newFacts, 'new facts asserted'], ['runs', d.runsCompleted, 'runs completed'], ['tasks', d.tasksMoved, 'tasks moved'], ['contradictions', d.contradictions, 'contradictions flagged'], ['notes', d.notebookReads, 'notes read']]
  const newest = events.filter((e) => e.at >= d.since).slice(0, 4)
  return (
    <section className="xr-card xr-overnight" aria-labelledby="xr-on-title" data-overnight-total={d.total}>
      <div className="xr-head"><h2 id="xr-on-title">Changed overnight</h2><span className="xr-sub">since {d.since.slice(0, 10)} 00:00 UTC</span></div>
      {d.total === 0 ? <IdleNote>Quiet overnight — no new runs or facts since midnight UTC.</IdleNote> : (
        <>
          <ul className="xr-digest">{items.map(([id, n, label]) => <li key={id} className={n ? 'hub-count-up' : 'zero'} data-digest={id}><b>{n}</b><small>{label}</small></li>)}</ul>
          <ul className="xr-list" style={{ marginTop: 10 }}>{newest.map((e) => <li key={e.id}><span className="xr-when">{e.at.slice(11, 16)} UTC</span>{e.href ? <Link href={e.href}>{e.label}</Link> : e.label}</li>)}</ul>
        </>
      )}
    </section>
  )
}

/** Spec 0064 (XR-MILESTONE-OVERNIGHT): the overnight digest as one row for the first screen, beside the milestone track:
 *  the same counts as ChangedOvernightDigest (each a link to its page) and the newest change, or "quiet overnight". */
const STRIP_HREF: Record<string, string> = { facts: '/facts', runs: '/runs', tasks: '/work', contradictions: '/facts', notes: '/notebook' }
export function ChangedOvernightStrip({ events, now }: { events: readonly HubActivityEvent[]; now: number }) {
  const d = overnightDigest(events, now)
  const items: [string, number, string][] = [['facts', d.newFacts, 'facts'], ['runs', d.runsCompleted, 'runs done'], ['tasks', d.tasksMoved, 'tasks moved'], ['contradictions', d.contradictions, 'contradictions'], ['notes', d.notebookReads, 'notes read']]
  const newest = events.find((e) => e.at >= d.since)
  return (
    <section className="xr-card xr-overnight-strip" aria-labelledby="xr-ons-title" data-overnight-total={d.total}>
      <h2 id="xr-ons-title">Changed overnight</h2>
      <span className="xr-sub">since {d.since.slice(0, 10)} 00:00 UTC</span>
      <ul className="xr-ons-counts">
        {items.map(([id, n, label]) => <li key={id} className={n ? 'on' : 'zero'} data-digest={id}><Link href={STRIP_HREF[id]}><b>{n}</b> {label}</Link></li>)}
      </ul>
      <span className="xr-ons-newest">{newest
        ? <><span className="xr-when">{newest.at.slice(11, 16)} UTC</span> {newest.href ? <Link href={newest.href}>{newest.label}</Link> : newest.label}</>
        : <span className="muted" title="No new run or fact since midnight UTC">Quiet overnight</span>}</span>
    </section>
  )
}

/** Spec 0071 (XR-T09, XR-HI7): the empty card's words, the same on every screen. */
export const ASK_ALL_CLEAR = 'All clear — no pending escalation; asks show their 24h default here.'
/** An ask's deadline as the clock reads it: HH:MM UTC, `timeoutMs` after it began waiting. */
export const askDeadline = (now: number, waitedMs: number, timeoutMs: number) => new Date(now - waitedMs + timeoutMs).toISOString().slice(11, 16)
/** Time left before the deadline, in whole hours (or minutes under one), or "overdue". */
export const askLeft = (waitedMs: number, timeoutMs: number) => {
  const left = timeoutMs - waitedMs
  return left <= 0 ? 'overdue' : left >= 3_600_000 ? `${Math.floor(left / 3_600_000)}h left` : `${Math.max(1, Math.floor(left / 60_000))}m left`
}

/** 1450 / I7: each run waiting on a person as I7's NEEDS YOUR CALL card: its question (spec 0073), who is waiting and where, the deadline bar of
 *  its 24h, "No reply by HH:MM UTC → <default>" and the link to answer it; the border pulses while any is open. Spec
 *  0071: compact, so it is on a phone's first screen too (at most `max`, then how many more); with none, the honest
 *  all-clear and the default an ask would take (an empty 24h track), never a made-up ask. */
export function DefaultIfNoReplyCard({ asks, now, timeoutMs = 24 * 3_600_000, known = true, max = 3, questions = {} }: { asks: readonly Escalation[]; now: number; timeoutMs?: number
  /** Whether the runs (and so the asks) could be read at all. */
  known?: boolean; max?: number
  /** Spec 0073 (XR-HI7): each ask node's question (askQuestionMap), so the card draws what the run asks. */
  questions?: AskQuestions }) {
  const list = askCountdowns(asks, now, timeoutMs, questions)
  const hours = Math.round(timeoutMs / 3_600_000)
  const state = !known ? 'unknown' : !list.length ? 'idle' : list.some((a) => a.overdue) ? 'overdue' : 'waiting'
  return (
    <section className={`xr-card xr-askcard${list.length ? ' xr-ask' : ''}`} aria-labelledby="xr-ask-title" data-asks={list.length} data-ask-state={state}>
      <div className="xr-head"><h2 id="xr-ask-title">Default if no reply</h2><span className="xr-sub">a {hours}h deadline per ask</span></div>
      {!known ? <IdleNote>The runs cannot be read here, so no ask can be shown; asks appear once they can.</IdleNote>
        : list.length === 0 ? (
          <>
            <p className="needs calm xr-ask-clear"><CheckCircle2 size={18} aria-hidden="true" /> <strong>{ASK_ALL_CLEAR}</strong></p>
            <div className="xr-ask-preview" data-testid="ask-default-preview" data-idle="true">
              <span className="xr-ask-label muted">Default action preview</span>
              <div className="xr-deadline ghost" role="img" aria-label={`No ask waiting: 0 of ${hours}h gone`}><span style={{ width: 0 }} /></div>
              <p className="xr-fallback">No reply in {hours}h → <strong>{ASK_FALLBACK}</strong>.</p>
            </div>
          </>
        ) : (
        <ul className="xr-list xr-ask-list">
          {list.slice(0, max).map((a) => (
            <li key={a.runId} className={`xr-ask-item hub-ask-pulse${a.overdue ? ' late' : ''}`} data-ask={a.runId} data-brush-key="asks runs">
              <p className="xr-ask-label">Needs your call <span className="xr-when">{askLeft(a.waitedMs, timeoutMs)}</span></p>
              {/* Spec 0073 (XR-HI7): I7's question line, above the deadline bar: the ask's own words, or where it waits. */}
              <p className="xr-ask-question" data-testid="ask-question" data-known={a.question ? 'true' : 'false'}>{a.question ?? <>A question waits{a.node ? <> at <code>{a.node}</code></> : null}: open the run to read it.</>}</p>
              <p className="xr-ask-q">{a.agent}{a.node ? <> at <code>{a.node}</code></> : null} <span className="xr-when">waiting {ago(new Date(now - a.waitedMs).toISOString(), now).replace(' ago', '')}</span></p>
              <div className="xr-deadline" role="img" aria-label={`${Math.round(a.share * 100)}% of the deadline gone`}><span className={`hub-fill-bar${a.overdue ? ' late' : ''}`} style={{ width: `${Math.max(3, Math.round(a.share * 100))}%` }} /></div>
              <p className="xr-fallback">{a.overdue ? 'Past the deadline: ' : <>No reply by <strong>{askDeadline(now, a.waitedMs, timeoutMs)} UTC</strong> → </>}<strong>{a.fallback}</strong>. {a.href && <Link href={a.href}>Review &amp; answer</Link>}</p>
            </li>
          ))}
          {list.length > max && <li className="muted small"><Link href="/runs?status=PAUSED_ASK">{list.length - max} more waiting</Link></li>}
        </ul>
      )}
    </section>
  )
}

/** Spec 0073 (XR-H27): the night shift's footer: the newest job picked up (its place in pick-up order and its name), the
 *  jobs on hold (waiting on a person), and whether the shift is ready (jobs taken and none going or held). */
export function nightFooter(ns: ReturnType<typeof nightShift>, hops: readonly number[]): { job: number; name: string; hold: number; ready: boolean } {
  const last = hops.length ? ns.slots[hops[hops.length - 1]] : null
  const hold = ns.slots.filter((s) => s.state === 'waiting').length
  return { job: hops.length, name: last?.label ?? '', hold, ready: ns.taken > 0 && ns.active === 0 && hold === 0 }
}

/** Spec 0072 (XR-H27): with `beats` (/runs), a thread runs from the brief to each job's tile and the task pick-up sprite
 *  hops from tile to tile in pick-up order (PickupSprite); the static mascot is then left out. */
export function NightShiftGrid({ events, size = 9, title = 'Night shift', action = null, now = null, beats = null }: { events: readonly HubActivityEvent[]; size?: number; title?: string; action?: { href: string; label: string } | null; now?: number | null
  beats?: { still: boolean } | null }) {
  const ns = nightShift(events, size)
  const cur = ns.slots.findIndex((s) => s.state === 'active' || s.state === 'waiting')
  const cols = size <= 9 ? 3 : size <= 12 ? 4 : 6
  const hops = beats ? pickupHops(ns) : []
  const rows = Math.max(1, Math.ceil(size / cols))
  const threads = beats ? ns.slots.flatMap((s, i) => (s.state === 'idle' ? [] : [{ i, x: (((i % cols) + 0.5) / cols) * 100, y: (Math.floor(i / cols) / rows) * 100 + 2, state: s.state }])) : []
  return (
    <section className="xr-card xr-nightshift" aria-labelledby={`xr-ns-${size}`} data-night-shift={ns.taken ? 'live' : 'idle'} data-taken={ns.taken}
      data-night-filled={beats ? ns.taken : undefined} data-threads={beats ? threads.length : undefined}>
      <div className="xr-head"><h2 id={`xr-ns-${size}`}>{title}</h2>{action && <Link className="btn sm" href={action.href}>{action.label}</Link>}</div>
      <div className="xr-ns">
        <div className="xr-ns-brief"><span>jobs</span><b>{ns.done}/{ns.taken || size}</b><span>{ns.taken ? `${ns.active} going now` : 'idle · ready'}</span>{now !== null && <span>{new Date(now).toISOString().slice(11, 16)} UTC</span>}</div>
        <div className={`xr-ns-grid${beats ? ' xr-ns-beats' : ''}`} style={{ ['--xr-ns-cols' as string]: cols }}>
          {ns.slots.map((s, i) => {
            const body = <>
              <span className="xr-ns-label" title={s.detail}>{s.label}</span>
              <span className="xr-ns-bar"><i className={s.state === 'idle' ? undefined : 'hub-fill-bar'} style={{ width: `${Math.round(s.progress * 100)}%` }} /></span>
              <span className="muted small">{s.state === 'idle' ? 'free' : s.state}</span>
              {i === cur && !beats && <span className="xr-ns-mascot hub-orbit-float" aria-hidden="true" />}
            </>
            const cls = `xr-ns-tile s-${s.state}${s.state === 'active' ? ' hub-shimmer' : ''}`
            return s.href ? <Link key={s.id} href={s.href} className={cls} data-slot={s.state} data-brush-key={slotBrush(s.id, s.state)}>{body}</Link>
              : <span key={s.id} className={cls} data-slot={s.state} data-brush-key={slotBrush(s.id, s.state)} aria-hidden={s.state === 'idle' ? 'true' : undefined}>{body}</span>
          })}
          {beats && threads.length > 0 && (
            <svg className="xr-ns-threads" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <circle cx={0} cy={0} r={1.6} className="xr-ns-thread-root" vectorEffect="non-scaling-stroke" />
              {threads.map((t) => <path key={t.i} d={`M0,0 C${(t.x * 0.4).toFixed(2)},0 ${t.x.toFixed(2)},${Math.max(0, t.y - 12).toFixed(2)} ${t.x.toFixed(2)},${t.y.toFixed(2)}`}
                className={`xr-brief-thread s-${t.state}${beats.still ? '' : ' hub-thread-flow'}`} vectorEffect="non-scaling-stroke" data-thread={t.i} />)}
            </svg>
          )}
          {beats && <PickupSprite hops={hops} cols={cols} size={size} still={beats.still} />}
        </div>
      </div>
      {beats && ns.taken > 0 && (() => {
        // Spec 0073 (XR-H27): the beat sheet's footer from the real jobs: the newest job picked up as JOB n · its name, how
        // many are on hold (waiting on a person), and, once none is going or held, READY at the read's time.
        const f = nightFooter(ns, hops)
        return (
          <p className="xr-ns-foot" data-testid="night-shift-foot" data-ns-job={f.job} data-ns-hold={f.hold} data-ns-ready={f.ready ? 'true' : 'false'}>
            <span className="xr-mono">JOB {f.job} · {f.name}</span>
            <span className={`xr-ns-hold${f.hold ? ' on' : ''}`}>{f.hold} on hold</span>
            {f.ready && <span className="xr-ns-ready">READY{now !== null ? ` · ${new Date(now).toISOString().slice(11, 16)} UTC` : ''} · {ns.done} {ns.done === 1 ? 'job' : 'jobs'} settled</span>}
          </p>
        )
      })()}
      {!ns.taken && <IdleNote>No job has run yet: each run, claimed task or agent box takes a tile here and fills it as it settles.</IdleNote>}
    </section>
  )
}
