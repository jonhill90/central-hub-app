'use client'
// /connect's Subscription Harnesses card (spec 0044): the acpx workers that run Claude Max and ChatGPT Plus as their own
// CLIs off the cluster, each with its harnesses, state and last heartbeat, the job queue by harness, and a one-click
// Quick Connect for each subscription: an acpx_harness provider (acpx://<harness>, no secret_ref, no key hint) and its
// default model, through the app's own provider and model routes. Read on the server for an admin; refreshed through
// /api/v1/workbench/harness/workers. No API key exists here to be typed, sent or shown.
import { useState } from 'react'
import { Cpu, RefreshCw, TerminalSquare, Zap } from 'lucide-react'
import {
  HARNESS_WORKERS_API, QUICK_HARNESSES, WORKER_START, WORKER_STATE_LABELS, heartbeatAge, quickModelBody, quickProviderBody,
  type HarnessView, type QuickHarness, type WbHarnessWorkers,
} from '@/lib/acpx'
import { monogram, num, type WbModel, type WbProvider } from '@/lib/workbench-catalog'
import { send, sentence } from './workbench-api'

const ADMIN_ONLY = 'Quick Connect needs loop control on and an admin (lab-admins)'

export function HarnessWorkersCard({ harness, providers, models, canWrite, onProvider, onModel }: {
  harness: HarnessView; providers: WbProvider[]; models: WbModel[]; canWrite: boolean
  onProvider: (p: WbProvider) => void; onModel: (m: WbModel) => void
}) {
  const [data, setData] = useState<WbHarnessWorkers | null>(harness.workers)
  const [note, setNote] = useState<string | null>(harness.note)
  const [busy, setBusy] = useState<string | null>(null)
  const [fb, setFb] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const admin = harness.state === 'on'
  const workers = data?.workers ?? []

  async function refresh() {
    setBusy('refresh'); setFb(null)
    const r = await send<WbHarnessWorkers>('GET', HARNESS_WORKERS_API)
    setBusy(null)
    if (r.ok) { setData(r.result); setNote(null) } else setNote(r.error)
  }

  async function connect(q: QuickHarness) {
    setBusy(q.provider_id); setFb(null)
    if (!providers.some((p) => p.provider_id === q.provider_id)) {
      const r = await send<{ provider: WbProvider }>('POST', '/api/v1/workbench/providers', quickProviderBody(q))
      if (!r.ok) { setBusy(null); setFb({ kind: 'error', text: sentence(r.status === 409 ? `a provider ${q.provider_id} already exists` : r.error) }); return }
      onProvider(r.result.provider)
    }
    if (!models.some((m) => m.model_id === q.model_id)) {
      const m = await send<{ model: WbModel }>('POST', '/api/v1/workbench/models', quickModelBody(q))
      if (m.ok) onModel(m.result.model)
      else if (m.status !== 409) { setBusy(null); setFb({ kind: 'error', text: `${q.display_name} is saved, but its model ${q.model_id} is not: ${m.error}.` }); return }
    }
    setBusy(null)
    setFb({ kind: 'ok', text: `Connected ${q.display_name}: give an agent ${q.model_id} in Studio to chat through ${q.harness}.` })
  }

  const serving = (h: string) => workers.filter((w) => w.harnesses.includes(h as never) && (w.state === 'online' || w.state === 'busy')).length
  return (
    <section className="hx-card" aria-labelledby="hx-title">
      <div className="hx-head">
        <h2 id="hx-title"><TerminalSquare size={19} aria-hidden="true" />Subscription Harnesses <small className="muted">(acpx · Zero API Key)</small></h2>
        {data && <span className="wb-count" title={`A worker is stale after ${data.stale_after_seconds}s without a heartbeat`}>{data.online} / {data.count} online</span>}
        {admin && <button type="button" className="btn sm hx-refresh" disabled={busy !== null} onClick={refresh}><RefreshCw size={14} aria-hidden="true" />{busy === 'refresh' ? 'Reading…' : 'Refresh'}</button>}
      </div>
      <p className="muted small hx-lede">Claude Max and ChatGPT Plus run as their own CLIs on an acpx worker off the cluster; loop-engine queues each turn as a job a worker claims. No API key is stored, sent or shown.</p>
      {harness.state === 'off' && <p className="needs"><strong>Not connected.</strong> Loop control is off: LOOP_ENGINE_API_URL is not set, so no worker can be read.</p>}
      {harness.state === 'signed_out' && <p className="needs">Sign in to read the acpx workers.</p>}
      {harness.state === 'viewer' && <p className="needs" role="status"><strong>An admin&apos;s.</strong> The acpx workers and their jobs are shown to admins (lab-admins) only.</p>}
      {fb && <p className={`wb-note ${fb.kind}`} role={fb.kind === 'error' ? 'alert' : 'status'}>{fb.text}</p>}

      <div className="hx-quick">
        {QUICK_HARNESSES.map((q) => {
          const saved = providers.find((p) => p.provider_id === q.provider_id)
          const model = models.some((m) => m.model_id === q.model_id)
          const n = serving(q.harness)
          return (
            <article key={q.provider_id} className={`hx-q${saved ? ' on' : ''}`}>
              <span className="wb-pmono k-acpx_harness" aria-hidden="true">{monogram(q.display_name)}</span>
              <span className="hx-q-t"><b>{q.display_name}</b><small>{q.plan} · <code>acpx://{q.harness}</code></small></span>
              <span className={`hx-state ${admin ? (n ? 's-online' : 's-offline') : 's-unknown'}`}>{admin ? `${n} worker${n === 1 ? '' : 's'}` : '—'}</span>
              {saved && model ? <span className="wb-pill ps-connected"><span className="wb-dot" aria-hidden="true" />connected</span>
                : <button type="button" className="btn sm primary" disabled={!canWrite || busy !== null} title={canWrite ? `Save ${q.provider_id} and ${q.model_id}` : ADMIN_ONLY} onClick={() => connect(q)}><Zap size={14} aria-hidden="true" />{busy === q.provider_id ? 'Connecting…' : saved ? 'Add model' : 'Quick Connect'}</button>}
            </article>
          )
        })}
      </div>

      {admin && note && <p className="needs">The workers cannot be read: {note}.</p>}
      {admin && data && (
        <>
          <p className="hx-queue" aria-label="Job queue">
            <span><b>{num(data.queue.queued)}</b> queued</span><span><b>{num(data.queue.claimed)}</b> claimed</span><span><b>{num(data.queue.running)}</b> running</span>
            {Object.entries(data.queue.by_harness).map(([h, n]) => <span key={h} className="hx-chip">{h} <b>{n}</b></span>)}
          </p>
          {workers.length ? (
            <ul className="hx-workers" aria-label="acpx workers">
              {workers.map((w) => (
                <li key={w.worker_id} className="hx-w">
                  <span className="hx-w-ic" aria-hidden="true"><Cpu size={16} /></span>
                  <span className="hx-w-t"><b>{w.display_name}</b><small><code>{w.host_label}</code> · {w.worker_id}</small></span>
                  <span className="hx-chips">{w.harnesses.map((h) => <span key={h} className="hx-chip">{h}</span>)}</span>
                  <span className={`hx-state s-${w.state}`}><span className="wb-dot" aria-hidden="true" />{WORKER_STATE_LABELS[w.state]}</span>
                  <small className="hx-w-hb" title={w.last_heartbeat_at}>{heartbeatAge(w.heartbeat_age_seconds)}</small>
                  {w.active_job_id && <code className="hx-w-job" title="The job this worker is running">{w.active_job_id}</code>}
                </li>
              ))}
            </ul>
          ) : (
            <div className="hx-empty">
              <p><strong>No acpx worker has registered.</strong> Start one on a machine signed in to the subscriptions:</p>
              <pre className="hx-cmd"><code>{WORKER_START}</code></pre>
            </div>
          )}
        </>
      )}
    </section>
  )
}
