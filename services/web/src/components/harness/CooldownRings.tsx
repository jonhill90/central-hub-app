// Spec 0062, XR-M09 (radial cooldown): one ring per scheduled loop, filled by the part of its interval already gone and
// labelled with the time to its next tick, as of the page's read (`now` is the server's clock; nothing here ticks). The
// list is loop-engine's scheduled triggers, read as /loops reads them (spec 0047); when it cannot be read the card says
// why, and with no schedule it says so. The globe half of XR-M09 has no fit here; its org-chart half is on /runs.
import { cooldown, leftText, loopName } from '@/lib/harness-visuals'
import { intervalText, schedulerBadge, type SchedulesView } from '@/lib/schedules'
import { IdleNote } from '../interactions/parts'

const R = 24, C = 2 * Math.PI * R
const WHY: Record<Exclude<SchedulesView['state'], 'on'>, string> = {
  off: 'Loop control is off (LOOP_ENGINE_API_URL is not set), so loop-engine\'s scheduled triggers cannot be read here.',
  signed_out: 'Sign in to read the scheduled loops.',
  admin_only: 'The scheduled loops are read with loop control on by an admin; this view cannot read them.',
  error: 'The scheduled loops could not be read just now.',
}

export function CooldownRings({ view, now }: { view: SchedulesView; now: number }) {
  const list = view.list
  const badge = schedulerBadge(list)
  return (
    <section className="xr-card hv-cooldown" data-testid="harness-cooldown" data-state={view.state} data-schedules={list?.schedules.length ?? 0}>
      <div className="xr-head"><h3>Scheduled loops, next tick</h3><span className="xr-sub">{list ? `${badge.text}; as of this read` : 'radial cooldown per scheduled loop'}</span></div>
      {view.state !== 'on' || !list ? <IdleNote>{view.state === 'on' ? WHY.error : WHY[view.state]}{view.note ? ` ${view.note}` : ''}</IdleNote>
        : !list.schedules.length ? <IdleNote>No scheduled loop yet: none has been added on /loops.</IdleNote>
        : (
          <ul className="hv-cool-list">
            {list.schedules.map((s) => {
              const c = cooldown(s, now)
              return (
                <li key={s.schedule_id} data-schedule={s.schedule_id} data-cooldown={c.state} data-fraction={c.fraction.toFixed(3)}>
                  <svg viewBox="0 0 64 64" className="hv-cool-ring" role="img" aria-label={`${s.name}: ${c.state === 'waiting' ? `${leftText(c.secondsLeft!)} to its next tick` : c.state}`}>
                    <circle cx={32} cy={32} r={R} className="hv-cool-track" />
                    <circle cx={32} cy={32} r={R} className={`hv-cool-arc hv-c-${c.state}`} strokeDasharray={`${(c.fraction * C).toFixed(2)} ${C.toFixed(2)}`} transform="rotate(-90 32 32)" />
                    <text x={32} y={36} textAnchor="middle" className="hv-cool-t">{c.state === 'waiting' ? leftText(c.secondsLeft!).split(' ').slice(0, 2).join('') : c.state === 'due' ? 'due' : c.state === 'paused' ? 'off' : '?'}</text>
                  </svg>
                  <span><strong>{s.name}</strong> <span className="muted small">{loopName({ name: `${s.graph_id.replace(/\/v[0-9]+$/, '')}.json` })} · {intervalText(s.interval_seconds)}</span>
                    <br /><span className="small">{c.state === 'waiting' ? `next tick in ${leftText(c.secondsLeft!)}` : c.state === 'due' ? 'due now; the scheduler starts it on its next pass' : c.state === 'paused' ? 'paused' : 'no next time recorded'}</span></span>
                </li>
              )
            })}
          </ul>
        )}
    </section>
  )
}
