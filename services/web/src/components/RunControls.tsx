'use client'
// The loop control forms on /runs and /runs/[runId] (spec 0025). Shown only when loop control is on and the signed-in
// person is an admin; the pages decide. Each form posts JSON to the app's own /api/v1/runs routes with the
// X-Central-Hub-Action header those routes require, and shows the answer inline. No data is read here: the page passes
// the start form its graph list (spec 0026), and with none the form takes a typed file name.
import { useState, type FormEvent } from 'react'

/** A graph the start form offers (loop-engine's GET /graphs, valid ones only). */
export interface GraphChoice { name: string; id?: string; description?: string }

type Feedback = { kind: 'busy' | 'ok' | 'error'; text: string } | null

async function post(path: string, body: object): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  try {
    const res = await fetch(path, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' },
      body: JSON.stringify(body),
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    return { ok: res.ok, data }
  } catch {
    return { ok: false, data: { error: 'the app could not be reached' } }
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

export function StartRun({ graphs = null }: { graphs?: GraphChoice[] | null }) {
  const [fb, setFb] = useState<Feedback>(null)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const runId = String(f.get('run_id') ?? '').trim()
    const body = { graph: String(f.get('graph') ?? '').trim(), dry_run: f.get('dry_run') === 'on', ...(runId ? { run_id: runId } : {}) }
    setFb({ kind: 'busy', text: 'Starting…' })
    const { ok, data } = await post('/api/v1/runs', body)
    const result = (data.result ?? {}) as { run_id?: unknown }
    if (!ok || typeof result.run_id !== 'string') return setFb({ kind: 'error', text: `Not started: ${errorText(data)}.` })
    setFb({ kind: 'ok', text: `Started ${result.run_id}.` })
    window.location.assign(`/runs/${encodeURIComponent(result.run_id)}`)
  }
  return (
    <section className="run-control" aria-label="Start a run">
      <h2>Start a run</h2>
      <form className="facts-filter" onSubmit={submit}>
        <GraphField graphs={graphs ?? []} />
        <label>Run id (optional) <input name="run_id" placeholder="generated" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,127}" maxLength={128} /></label>
        <label className="inline"><span><input name="dry_run" type="checkbox" defaultChecked /> Dry run</span></label>
        <button type="submit" disabled={fb?.kind === 'busy'}>Start</button>
      </form>
      <Note fb={fb} />
    </section>
  )
}

/** Approve and Reject while a question waits, Resume once answered or failed, Steer while the run is not final. */
export function RunActions({ runId, canAnswer, canResume, canSteer }: { runId: string; canAnswer: boolean; canResume: boolean; canSteer: boolean }) {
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
          {canResume && <button type="button" className="btn" disabled={busy} onClick={() => act(`${base}/resume`, { dry_run: true }, 'Resumed as a dry run.')}>Resume (dry run)</button>}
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
