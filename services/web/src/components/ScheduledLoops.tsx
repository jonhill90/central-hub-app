'use client'
// /loops' Scheduled Loops panel (spec 0047): loop-engine's scheduled triggers, read on the server and changed through
// /api/v1/workbench/schedules*. The head says honestly whether loop-engine's scheduler ticks (serve
// --enable-scheduler); paused, a schedule still runs with Run Now. An admin enables or pauses each, runs it now, deletes
// it and adds one with New Schedule; anyone else reads the same list.
import Link from 'next/link'
import { useState, type FormEvent } from 'react'
import { CalendarClock, Pause, Play, Plus, Trash2, X, Zap } from 'lucide-react'
import {
  BLANK_SCHEDULE, INTERVAL_CHOICES, intervalText, scheduleBody, schedulerBadge, whenText,
  type Schedule, type ScheduleForm, type ScheduleList, type ScheduleTriggered, type SchedulesView,
} from '@/lib/schedules'
import { send, sentence } from './workbench-api'

const API = '/api/v1/workbench/schedules'
const at = (id: string, action = '') => `${API}/${encodeURIComponent(id)}${action ? `/${action}` : ''}`
const READ_ONLY = 'Read-only: changes need loop control on and an admin (lab-admins)'
type Notice = { kind: 'ok' | 'error'; text: string } | null
export interface GraphOption { name: string; id?: string }

export function ScheduledLoops({ view, graphs }: { view: SchedulesView; graphs: GraphOption[] }) {
  const [list, setList] = useState<ScheduleList | null>(view.list)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [adding, setAdding] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)
  const canWrite = view.canWrite && view.state === 'on'
  const badge = schedulerBadge(list)
  const replace = (s: Schedule) => setList((l) => (l ? { ...l, schedules: l.schedules.map((x) => (x.schedule_id === s.schedule_id ? s : x)) } : l))

  async function toggle(s: Schedule) {
    setBusy(s.schedule_id); setNotice(null)
    const r = await send<{ schedule: Schedule }>('PATCH', at(s.schedule_id), { enabled: !s.enabled })
    setBusy(null)
    if (!r.ok) return setNotice({ kind: 'error', text: sentence(r.error) })
    replace(r.result.schedule)
    setNotice({ kind: 'ok', text: `${r.result.schedule.name} ${r.result.schedule.enabled ? 'enabled' : 'paused'}.` })
  }
  async function runNow(s: Schedule) {
    setBusy(s.schedule_id); setNotice(null)
    const r = await send<ScheduleTriggered>('POST', at(s.schedule_id, 'trigger'), {})
    setBusy(null)
    if (!r.ok) return setNotice({ kind: 'error', text: `Not started: ${sentence(r.error)}` })
    replace(r.result.schedule)
    setNotice({ kind: 'ok', text: `Started ${r.result.run_id}.` })
  }
  async function remove(s: Schedule) {
    setBusy(s.schedule_id); setNotice(null)
    const r = await send('DELETE', at(s.schedule_id))
    setBusy(null); setConfirm(null)
    if (!r.ok) return setNotice({ kind: 'error', text: sentence(r.error) })
    setList((l) => (l ? { ...l, schedules: l.schedules.filter((x) => x.schedule_id !== s.schedule_id), count: l.count - 1 } : l))
    setNotice({ kind: 'ok', text: `Deleted ${s.name}.` })
  }

  const schedules = list?.schedules ?? []
  return (
    <section className="sch-panel" aria-labelledby="sch-title">
      <div className="sch-head">
        <h2 id="sch-title"><CalendarClock size={18} aria-hidden="true" /> Scheduled Workflows {list && <span className="wb-count">{schedules.length}</span>}</h2>
        <span className={`sch-badge${badge.on ? ' on' : ''}`} role="status"><span className="wb-dot" aria-hidden="true" />{badge.text}</span>
        <button type="button" className="btn primary sm" disabled={!canWrite} title={canWrite ? 'Schedule a graph to run on an interval' : READ_ONLY} onClick={() => setAdding(!adding)}>
          <Plus size={15} aria-hidden="true" />New Schedule
        </button>
      </div>
      {view.state === 'off' && <p className="needs"><strong>Not connected.</strong> Loop control is off (LOOP_ENGINE_API_URL is not set), so no schedule can be read.</p>}
      {view.state === 'signed_out' && <p className="needs"><strong>Sign in</strong> to read the schedules.</p>}
      {view.state === 'admin_only' && <p className="needs"><strong>Admins only.</strong> Scheduled loops are read and changed by an admin (lab-admins).</p>}
      {view.state === 'error' && <p className="needs"><strong>The schedules cannot be read.</strong> {view.note}.</p>}
      {list && !list.scheduler_enabled && <p className="wb-hint">loop-engine&apos;s scheduler is off (serve --enable-scheduler or LOOP_ENGINE_ENABLE_SCHEDULER=1 turns it on): no schedule fires by itself, and Run Now starts one at once.</p>}
      {list && !list.dispatch_enabled && <p className="wb-hint">loop-engine was started without --graphs-dir, so no schedule can start a run.</p>}
      {view.state === 'on' && !canWrite && <p className="wb-hint">{READ_ONLY}.</p>}
      {notice && <p className={`wb-note ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}</p>}
      {adding && canWrite && <NewSchedule graphs={graphs} onClose={() => setAdding(false)} onMade={(s) => { setList((l) => (l ? { ...l, schedules: [...l.schedules, s], count: l.count + 1 } : l)); setAdding(false); setNotice({ kind: 'ok', text: `Scheduled ${s.name}.` }) }} />}
      {list && (schedules.length ? (
        <ul className="sch-list">
          {schedules.map((s) => (
            <li key={s.schedule_id} className={`sch-row${s.enabled ? ' on' : ''}`} data-schedule={s.schedule_id}>
              <div className="sch-main">
                <b>{s.name}</b>
                <small className="muted"><code>{s.graph_id}</code> · {intervalText(s.interval_seconds)}{s.payload.dry_run ? ' · dry run' : ' · live'}{s.agent_id ? ` · ${s.agent_id}` : ''}</small>
                {Object.keys(s.payload.inputs).length > 0 && <small className="sch-inputs">{Object.entries(s.payload.inputs).map(([k, v]) => <code key={k}>{k}={v.length > 40 ? `${v.slice(0, 40)}…` : v}</code>)}</small>}
              </div>
              <dl className="sch-meta">
                <div><dt>Next run</dt><dd>{s.enabled ? whenText(s.next_run_at) : 'paused'}</dd></div>
                <div><dt>Last run</dt><dd>{s.last_run_id ? <Link href={`/runs/${encodeURIComponent(s.last_run_id)}`}>{s.last_run_id}</Link> : 'never'}{s.last_run_at && <small className="muted"> {whenText(s.last_run_at)}</small>}</dd></div>
                {s.last_error && <div className="sch-err"><dt>Last error</dt><dd>{s.last_error}</dd></div>}
              </dl>
              <div className="sch-acts">
                <button type="button" role="switch" aria-checked={s.enabled} className="wb-switch" aria-label={`${s.enabled ? 'Pause' : 'Enable'} ${s.name}`} disabled={!canWrite || busy !== null} title={canWrite ? (s.enabled ? 'Pause' : 'Enable') : READ_ONLY} onClick={() => toggle(s)} />
                <span className="sch-state">{s.enabled ? <><Play size={12} aria-hidden="true" />Enabled</> : <><Pause size={12} aria-hidden="true" />Paused</>}</span>
                <button type="button" className="btn sm" disabled={!canWrite || busy !== null || (list ? !list.dispatch_enabled : true)} title={canWrite ? 'Start the graph once now' : READ_ONLY} onClick={() => runNow(s)}><Zap size={13} aria-hidden="true" />{busy === s.schedule_id ? 'Starting…' : 'Run Now'}</button>
                {confirm === s.schedule_id ? (
                  <>
                    <button type="button" className="btn sm danger" disabled={busy !== null} onClick={() => remove(s)}>Delete</button>
                    <button type="button" className="btn sm" onClick={() => setConfirm(null)}>Keep</button>
                  </>
                ) : <button type="button" className="wb-ibtn x" aria-label={`Delete ${s.name}`} disabled={!canWrite} title={canWrite ? 'Delete' : READ_ONLY} onClick={() => setConfirm(s.schedule_id)}><Trash2 size={14} aria-hidden="true" /></button>}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="wb-empty-s">No schedule yet.{canWrite ? ' New Schedule runs a graph on an interval.' : ''}</p>)}
    </section>
  )
}

function NewSchedule({ graphs, onClose, onMade }: { graphs: GraphOption[]; onClose: () => void; onMade: (s: Schedule) => void }) {
  const [f, setF] = useState<ScheduleForm>({ ...BLANK_SCHEDULE, graph_id: graphs[0]?.name ?? '' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof ScheduleForm>(k: K, v: ScheduleForm[K]) => { setF((x) => ({ ...x, [k]: v })); setErr(null) }
  async function submit(e: FormEvent) {
    e.preventDefault()
    const b = scheduleBody(f)
    if ('error' in b) return setErr(b.error)
    setBusy(true)
    const r = await send<{ schedule: Schedule }>('POST', API, b.body)
    setBusy(false)
    if (!r.ok) return setErr(sentence(r.error))
    onMade(r.result.schedule)
  }
  const preset = INTERVAL_CHOICES.some((c) => String(c.seconds) === f.interval_seconds)
  return (
    <form className="sch-form" onSubmit={submit} aria-label="New schedule">
      <div className="sch-form-head"><b>New schedule</b><button type="button" className="wb-ibtn" aria-label="Close" onClick={onClose}><X size={15} aria-hidden="true" /></button></div>
      <label className="wb-fld"><span>Name</span><input value={f.name} maxLength={128} placeholder="Nightly contradiction sweep" onChange={(e) => set('name', e.target.value)} required /></label>
      <label className="wb-fld"><span>Graph</span>
        {graphs.length ? (
          <select value={f.graph_id} onChange={(e) => set('graph_id', e.target.value)}>{graphs.map((g) => <option key={g.name} value={g.name}>{g.name}{g.id ? ` (${g.id})` : ''}</option>)}</select>
        ) : <input value={f.graph_id} placeholder="contradiction-resolve.json" onChange={(e) => set('graph_id', e.target.value)} />}
      </label>
      <label className="wb-fld"><span>Interval</span>
        <select value={preset ? f.interval_seconds : 'custom'} onChange={(e) => set('interval_seconds', e.target.value === 'custom' ? '' : e.target.value)}>
          {INTERVAL_CHOICES.map((c) => <option key={c.seconds} value={String(c.seconds)}>{c.label}</option>)}
          <option value="custom">custom (seconds)</option>
        </select>
      </label>
      {!preset && <label className="wb-fld"><span>Seconds (60 to 604800)</span><input inputMode="numeric" value={f.interval_seconds} onChange={(e) => set('interval_seconds', e.target.value)} /></label>}
      <label className="wb-fld wide"><span>Inputs (key=value, one a line)</span><textarea rows={2} value={f.inputs} placeholder={'subject=svc:loop-engine'} onChange={(e) => set('inputs', e.target.value)} /></label>
      <label className="inline"><input type="checkbox" checked={f.dry_run} onChange={(e) => set('dry_run', e.target.checked)} /> Dry run (no model call; nothing changed)</label>
      <label className="inline"><input type="checkbox" checked={f.enabled} onChange={(e) => set('enabled', e.target.checked)} /> Enabled now</label>
      {err && <p className="wb-note error" role="alert">{err}</p>}
      <div className="sch-form-foot"><button type="button" className="btn sm" onClick={onClose}>Cancel</button><button type="submit" className="btn primary sm" disabled={busy}>{busy ? 'Saving…' : 'Create schedule'}</button></div>
    </form>
  )
}
