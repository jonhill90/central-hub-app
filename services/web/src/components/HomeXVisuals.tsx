// The Command Center's X-research visuals (spec 0051): the Project Milestone Track (a glowing "You are here" ring,
// ticks for what is done, dotted stops for what is next), the Live Track Status Grid (one progress bar a loop graph,
// hatched when it waits on a person or its newest run failed), the Needs Your Call card (pattern 1450: a deadline bar
// and the fallback written on it) and the Changed Overnight strip (pattern 747). Server-drawn from what the page read
// (home-visuals.ts); the motion is CSS only and stops under prefers-reduced-motion.
import Link from 'next/link'
import { AlarmClock, CheckCircle2, History, Milestone as MilestoneIcon, Route } from 'lucide-react'
import { waited } from '@/lib/command-center'
import type { Change, MilestoneTrack as Track, Track as LoopTrack, YourCall } from '@/lib/home-visuals'
import { RunPill, when } from './RunParts'

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

export function MilestoneTrack({ t }: { t: Track }) {
  const n = t.milestones.length
  const W = 760, H = 96, pad = 40
  const x = (i: number) => (n <= 1 ? W / 2 : pad + (i * (W - 2 * pad)) / (n - 1))
  const current = t.milestones.findIndex((m) => m.state === 'current')
  const reached = current === -1 ? (t.done === n ? n - 1 : -1) : current
  return (
    <section className="card hx-track" aria-labelledby="hx-track-h" data-source={t.source}>
      <div className="hx-head">
        <h2 id="hx-track-h"><Route size={17} aria-hidden="true" /> Project milestone track</h2>
        <span className="muted small">{t.href ? <Link href={t.href}>{t.title}</Link> : t.title}{n ? <> · <strong>{t.done}</strong> of {n} done</> : null}</span>
      </div>
      {n === 0 ? <p className="needs">{t.note}</p> : (
        <>
          <div className="hx-track-scroll">
            <svg className="hx-track-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t.milestones.map((m) => `${m.label}: ${m.state === 'current' ? 'you are here' : m.state}`).join('; ')}>
              <line x1={x(0)} y1={34} x2={x(n - 1)} y2={34} className="hx-rail" />
              {reached > 0 && <line x1={x(0)} y1={34} x2={x(reached)} y2={34} className="hx-rail done" />}
              {t.milestones.map((m, i) => (
                <g key={m.id} className={`hx-stop hx-${m.state}`} transform={`translate(${x(i)},34)`}>
                  <title>{`${m.label} · ${m.detail}`}</title>
                  {m.state === 'current' && <circle r={17} className="hx-here-glow" />}
                  {m.state === 'current' && <circle r={13} className="hx-here-ring" />}
                  <circle r={m.state === 'current' ? 8 : 9} className="hx-dot" />
                  {m.state === 'done' && <path d="M-4 0 L-1 3 L4.5 -3.5" className="hx-tick" />}
                  <text y={32} textAnchor="middle" className="hx-label">{clip(m.label, n > 6 ? 14 : 22)}</text>
                  {m.state === 'current' && <text y={-22} textAnchor="middle" className="hx-here-text">You are here</text>}
                </g>
              ))}
            </svg>
          </div>
          <ol className="sr-only">{t.milestones.map((m) => <li key={m.id}>{m.label}: {m.state === 'current' ? 'you are here' : m.state} ({m.detail})</li>)}</ol>
          <p className="muted small hx-note"><MilestoneIcon size={13} aria-hidden="true" /> {t.note}</p>
        </>
      )}
    </section>
  )
}

const STATE_LABEL = { ok: 'on track', running: 'running', gated: 'owner-gated', blocked: 'blocked' } as const

export function TrackStatusGrid({ tracks, note }: { tracks: LoopTrack[] | null; note: string }) {
  return (
    <section className="card hx-grid-card" aria-labelledby="hx-grid-h">
      <div className="hx-head"><h2 id="hx-grid-h">Live track status</h2><span className="muted small">one track a loop graph · delivered of all runs</span></div>
      {!tracks ? <p className="needs"><strong>Not connected.</strong> {note}</p>
        : !tracks.length ? <p className="needs">No run yet, so no track.</p>
        : (
          <ul className="hx-tracks">
            {tracks.map((t) => (
              <li key={t.graph} className={`hx-trk hx-st-${t.state}`} data-state={t.state}>
                <div className="hx-trk-top">
                  <Link href={`/runs/${encodeURIComponent(t.latest.run_id)}`} className="hx-trk-name">{t.graph}</Link>
                  <span className={`hx-badge hx-b-${t.state}`}>{STATE_LABEL[t.state]}</span>
                </div>
                <div className="hx-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={t.pct} aria-label={`${t.graph}: ${t.delivered} of ${t.total} delivered`}>
                  <span className="hx-fill" style={{ width: `${t.pct}%` }} />
                  {(t.state === 'gated' || t.state === 'blocked') && <span className="hx-hatch" style={{ left: `${t.pct}%` }} aria-hidden="true" />}
                </div>
                <small className="muted">{t.delivered}/{t.total} delivered · {t.note}</small>
              </li>
            ))}
          </ul>
        )}
    </section>
  )
}

export function NeedsYourCall({ call, note, now }: { call: YourCall | null; note: string | null; now: number }) {
  return (
    <section className="card hx-call" aria-labelledby="hx-call-h" data-state={call ? (call.overdue ? 'overdue' : 'waiting') : note ? 'absent' : 'clear'}>
      <div className="hx-head"><h2 id="hx-call-h"><AlarmClock size={17} aria-hidden="true" /> Needs your call</h2></div>
      {!call ? (note ? <p className="needs"><strong>Not connected.</strong> {note}</p> : <p className="needs calm"><CheckCircle2 size={18} aria-hidden="true" /> <strong>No call waiting on you.</strong></p>) : (
        <>
          <div className="hx-call-main">
            <RunPill status={call.run.status} /> <strong>{call.run.graph_id}</strong> <code>{call.run.run_id}</code>
          </div>
          {call.question && <p className="hx-q">{call.question}</p>}
          {call.deadlineDays !== null && call.elapsed !== null ? (
            <>
              <div className={`hx-deadline${call.overdue ? ' over' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(call.elapsed * 100))}
                aria-label={`Deadline: ${Math.min(100, Math.round(call.elapsed * 100))}% of ${call.deadlineDays} days used`}>
                <span style={{ width: `${Math.min(100, call.elapsed * 100)}%` }} />
              </div>
              <p className="small">{call.overdue ? <strong>Past its deadline</strong> : <>Due {when(call.dueAt, '')}</>} · deadline {call.deadlineDays} {call.deadlineDays === 1 ? 'day' : 'days'} (the graph&apos;s ask node <code>{call.node}</code>) · waiting {waited(call.run.updated_at, now)}</p>
            </>
          ) : (
            <p className="small hx-nodeadline"><span className="hx-deadline none" aria-hidden="true"><span /></span>No deadline set{call.node ? <> on the ask node <code>{call.node}</code></> : ' (the graph\'s ask node could not be read)'} · waiting {waited(call.run.updated_at, now)}</p>
          )}
          <p className="hx-fallback">{call.fallback}</p>
          <Link className="btn primary sm" href={`/runs/${encodeURIComponent(call.run.run_id)}`}>Review &amp; answer</Link>
        </>
      )}
    </section>
  )
}

export function ChangedOvernight({ items, note }: { items: Change[] | null; note: string }) {
  return (
    <section className="card hx-over" aria-labelledby="hx-over-h">
      <div className="hx-head"><h2 id="hx-over-h"><History size={17} aria-hidden="true" /> Changed overnight</h2><span className="muted small">runs and /work tasks, last 24 h</span></div>
      {!items ? <p className="needs"><strong>Not connected.</strong> {note}</p>
        : !items.length ? <p className="needs">Nothing changed in the last 24 hours.</p>
        : (
          <ol className="hx-strip">
            {items.map((c, i) => (
              <li key={`${c.kind}-${c.href}-${c.at}`} className={`hx-chg hx-t-${c.tone}`} style={{ animationDelay: `${i * 70}ms` }}>
                <span className="hx-chg-dot" aria-hidden="true" />
                <time dateTime={c.at} className="muted small">{when(c.at, '').slice(11, 16)} UTC</time>
                <Link href={c.href}><strong>{clip(c.title, 40)}</strong></Link>
                <small className="muted">{c.kind} · {c.detail}</small>
              </li>
            ))}
          </ol>
        )}
    </section>
  )
}
