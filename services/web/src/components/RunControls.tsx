'use client'
// The loop control forms on /runs and /runs/[runId] (spec 0025). Shown only when loop control is on and the signed-in
// person is an admin; the pages decide. Each form posts JSON to the app's own /api/v1/runs routes with the
// X-Central-Hub-Action header those routes require, and shows the answer inline. No data is read here: the page passes
// the start form its graph list (spec 0026), and with none the form takes a typed file name. Spec 0031: a dry run may name
// its changed files; when loop-engine refuses the start because an open run changes one of them (409, collision), the
// form says so and offers to start again with an override reason, which loop-engine records. Spec 0040: the live-run
// choice is offered only when loop-engine says it starts live runs (`live_enabled`); off, the form says so and every
// start is a dry run. A resume sends no dry_run, so loop-engine resumes the run as it started (a live run is never
// resumed dry).
import { useState, type FormEvent } from 'react'

/** A graph the start form offers (loop-engine's GET /graphs, valid ones only). */
export interface GraphChoice { name: string; id?: string; description?: string }

type Feedback = { kind: 'busy' | 'ok' | 'error'; text: string } | null

async function post(path: string, body: object): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  try {
    const res = await fetch(path, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' },
      body: JSON.stringify(body),
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    return { ok: res.ok, status: res.status, data }
  } catch {
    return { ok: false, status: 0, data: { error: 'the app could not be reached' } }
  }
}

const errorText = (d: Record<string, unknown>) => {
  const head = typeof d.error === 'string' ? d.error : 'the action failed'
  const list = Array.isArray(d.errors) ? d.errors.filter((e) => typeof e === 'string').slice(0, 5) : []
  return list.length ? `${head}: ${list.join('; ')}` : head
}

function Note({ fb }: { fb: Feedback }) {
  if (!fb) return null
  return <p className={`run-control-note ${fb.kind}`} role={fb.kind === 'error' ? 'alert' : 'status'}>{fb.text}</p>
}

/** A picker of the graphs loop-engine lists, with the chosen one's description; a text box when there are none. */
function GraphField({ graphs }: { graphs: GraphChoice[] }) {
  const [chosen, setChosen] = useState(graphs[0]?.name ?? '')
  if (!graphs.length) return <label>Graph file <input name="graph" required placeholder="example.json" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,127}\.json" maxLength={133} /></label>
  const current = graphs.find((g) => g.name === chosen)
  return (
    <>
      <label>Graph <select name="graph" required value={chosen} onChange={(e) => setChosen(e.target.value)}>
        {graphs.map((g) => <option key={g.name} value={g.name} title={g.description}>{g.id ? `${g.name} (${g.id})` : g.name}</option>)}
      </select></label>
      {current?.description && <p className="muted run-graph-description" aria-live="polite">{current.description}</p>}
    </>
  )
}

/** The start form's body: the graph, dry run, a run id when given, and the changed files, one per line, when any. */
export function startBody(f: { graph: string; runId: string; dryRun: boolean; changedFiles: string }): Record<string, unknown> {
  const files = f.changedFiles.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const runId = f.runId.trim()
  return { graph: f.graph.trim(), dry_run: f.dryRun, ...(runId ? { run_id: runId } : {}), ...(files.length ? { changed_files: files } : {}) }
}

/** Whether a refused start is a collision the form may override: 409 with the route's collision flag, nothing else. */
export function isCollision(status: number, data: Record<string, unknown>): boolean {
  return status === 409 && data.collision === true
}

/** The same start again, with the trimmed reason; null while the reason is empty or too long. */
export function overrideBody(body: Record<string, unknown>, reason: string): Record<string, unknown> | null {
  const r = reason.trim()
  return r && r.length <= 500 ? { ...body, force_reason: r } : null
}

/** The notice shown when an open run changes one of the files: an audited reason, and a button to start anyway. */
export function CollisionOverride({ reason, busy, onReason, onStart }: { reason: string; busy: boolean; onReason: (v: string) => void; onStart: () => void }) {
  return (
    <div className="run-control-collision" role="alert">
      <p>An open run is changing one of these files, so this run was not started. To start it anyway, give a reason: it is recorded with the run.</p>
      <form className="facts-filter" onSubmit={(e) => { e.preventDefault(); onStart() }}>
        <label className="grow">Override reason (audited) <input name="force_reason" required maxLength={500} value={reason} onChange={(e) => onReason(e.target.value)} placeholder="1 to 500 characters" /></label>
        <button type="submit" disabled={busy || !reason.trim()}>Start with override reason</button>
      </form>
    </div>
  )
}

export function StartRun({ graphs = null, liveEnabled = false }: { graphs?: GraphChoice[] | null; liveEnabled?: boolean }) {
  const [fb, setFb] = useState<Feedback>(null)
  const [collided, setCollided] = useState<Record<string, unknown> | null>(null)
  const [reason, setReason] = useState('')
  async function send(body: Record<string, unknown>) {
    setFb({ kind: 'busy', text: 'Starting…' })
    const { ok, status, data } = await post('/api/v1/runs', body)
    const result = (data.result ?? {}) as { run_id?: unknown }
    if (!ok || typeof result.run_id !== 'string') {
      // A collision opens the notice for this start; a refused override keeps it open, to try again.
      if (isCollision(status, data)) setCollided(body)
      else if (!('force_reason' in body)) setCollided(null)
      return setFb({ kind: 'error', text: `Not started: ${errorText(data)}.` })
    }
    setCollided(null)
    setFb({ kind: 'ok', text: `Started ${result.run_id}.` })
    window.location.assign(`/runs/${encodeURIComponent(result.run_id)}`)
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    setReason('')
    await send(startBody({ graph: String(f.get('graph') ?? ''), runId: String(f.get('run_id') ?? ''), dryRun: !liveEnabled || f.get('dry_run') === 'on', changedFiles: String(f.get('changed_files') ?? '') }))
  }
  function override() {
    const body = collided && overrideBody(collided, reason)
    if (body) void send(body)
  }
  return (
    <section className="run-control" id="start" aria-label="Start a run">
      <h2>Start a run <span className={`live-mode${liveEnabled ? ' on' : ''}`} title={liveEnabled ? 'loop-engine runs live workers and judges as their workbench agents, behind the policy gate' : 'loop-engine was started without --allow-live-workbench: dry runs only'}>{liveEnabled ? 'Live runs: on (gated)' : 'Live runs: off'}</span></h2>
      <form className="facts-filter" onSubmit={submit}>
        <GraphField graphs={graphs ?? []} />
        <label>Run id (optional) <input name="run_id" placeholder="generated" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,127}" maxLength={128} /></label>
        <label className="inline" title={liveEnabled ? undefined : 'Live runs are off on this loop-engine'}><span><input name="dry_run" type="checkbox" defaultChecked disabled={!liveEnabled} /> Dry run{liveEnabled ? '' : ' (only: live is off)'}</span></label>
        <label className="grow">Changed files (optional, a dry run's, one per line) <textarea name="changed_files" rows={2} placeholder="docs/guide.md" /></label>
        <button type="submit" disabled={fb?.kind === 'busy'}>Start</button>
      </form>
      <Note fb={fb} />
      {collided && <CollisionOverride reason={reason} busy={fb?.kind === 'busy'} onReason={setReason} onStart={override} />}
    </section>
  )
}

/** Approve and Reject while a question waits, Resume once answered or failed, Steer while the run is not final. */
export function RunActions({ runId, canAnswer, canResume, canSteer, dryRun = null }: { runId: string; canAnswer: boolean; canResume: boolean; canSteer: boolean; dryRun?: boolean | null }) {
  const [fb, setFb] = useState<Feedback>(null)
  const [message, setMessage] = useState('')
  const base = `/api/v1/runs/${encodeURIComponent(runId)}`
  const busy = fb?.kind === 'busy'
  async function act(path: string, body: object, done: string) {
    setFb({ kind: 'busy', text: 'Sending…' })
    const { ok, data } = await post(path, body)
    if (!ok) return setFb({ kind: 'error', text: `Refused: ${errorText(data)}.` })
    setFb({ kind: 'ok', text: done })
    window.location.reload()
  }
  if (!canAnswer && !canResume && !canSteer) return null
  return (
    <section className="run-control" aria-label="Control this run">
      <h2>Control</h2>
      {(canAnswer || canResume) && (
        <div className="run-control-row">
          {canAnswer && <button type="button" className="btn primary" disabled={busy} onClick={() => act(`${base}/approve`, { answer: 'YES' }, 'Answered YES.')}>Approve (YES)</button>}
          {canAnswer && <button type="button" className="btn" disabled={busy} onClick={() => act(`${base}/approve`, { answer: 'NO' }, 'Answered NO.')}>Reject (NO)</button>}
          {canResume && <button type="button" className="btn" disabled={busy} onClick={() => act(`${base}/resume`, {}, 'Resumed as it started.')}>{dryRun === false ? 'Resume (live)' : dryRun ? 'Resume (dry run)' : 'Resume (as it started)'}</button>}
        </div>
      )}
      {canSteer && (
        <form className="facts-filter" onSubmit={(e) => { e.preventDefault(); if (message.trim()) act(`${base}/steer`, { message }, 'Steer note queued.') }}>
          <label className="grow">Steer note for the next worker <input name="message" required maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="1 to 2000 characters" /></label>
          <button type="submit" disabled={busy || !message.trim()}>Send steer</button>
        </form>
      )}
      <Note fb={fb} />
    </section>
  )
}
