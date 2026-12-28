'use client'
// /connect's acpx harness workers (spec 0044): the workers that run Claude Max and ChatGPT Plus as their own CLIs off the
// cluster, each with its harnesses, state and last heartbeat, and the job queue by harness. Read on the server for an
// admin; refreshed through /api/v1/workbench/harness/workers. No API key exists here to be typed, sent or shown. Spec
// 0049: each subscription's Quick Connect is a card of the Providers & Harnesses grid (ConnectClient.tsx), so this panel
// is the fleet only.
import { useState } from 'react'
import { Cpu, RefreshCw, TerminalSquare } from 'lucide-react'
import { WORKER_LABELS, type WorkerHarness, HARNESS_WORKERS_API, WORKER_START, WORKER_STATE_LABELS, heartbeatAge, type HarnessView, type WbHarnessWorkers } from '@/lib/acpx'
import { num } from '@/lib/workbench-catalog'
import { send } from './workbench-api'

export function HarnessWorkersCard({ harness }: { harness: HarnessView }) {
  const [data, setData] = useState<WbHarnessWorkers | null>(harness.workers)
  const [note, setNote] = useState<string | null>(harness.note)
  const [busy, setBusy] = useState(false)
  const admin = harness.state === 'on'
  const workers = data?.workers ?? []

  async function refresh() {
    setBusy(true)
    const r = await send<WbHarnessWorkers>('GET', HARNESS_WORKERS_API)
    setBusy(false)
    if (r.ok) { setData(r.result); setNote(null) } else setNote(r.error)
  }

  return (
    <section className="hx-card" aria-labelledby="hx-title">
      <div className="hx-head">
        <h2 id="hx-title"><TerminalSquare size={19} aria-hidden="true" />Harness workers</h2>
        {data && <span className="wb-count" title={`A worker is stale after ${data.stale_after_seconds}s without a heartbeat`}>{data.online} / {data.count} online</span>}
        {admin && <button type="button" className="btn sm hx-refresh" disabled={busy} onClick={refresh}><RefreshCw size={14} aria-hidden="true" />{busy ? 'Reading…' : 'Refresh'}</button>}
      </div>
      <p className="muted small hx-lede">A subscription harness runs as its own CLI on an acpx worker off the cluster; loop-engine queues each turn as a job a worker claims. No API key is stored, sent or shown.</p>
      {harness.state === 'off' && <p className="needs"><strong>Not connected.</strong> Loop control is off: LOOP_ENGINE_API_URL is not set, so no worker can be read.</p>}
      {harness.state === 'signed_out' && <p className="needs">Sign in to read the acpx workers.</p>}
      {harness.state === 'viewer' && <p className="needs" role="status"><strong>An admin&apos;s.</strong> The acpx workers and their jobs are shown to admins (lab-admins) only.</p>}

      {admin && note && <p className="needs">The workers cannot be read: {note}.</p>}
      {admin && data && (
        <>
          <p className="hx-queue" aria-label="Job queue">
            <span><b>{num(data.queue.queued)}</b> queued</span><span><b>{num(data.queue.claimed)}</b> claimed</span><span><b>{num(data.queue.running)}</b> running</span>
            {Object.entries(data.queue.by_harness).map(([h, n]) => <span key={h} className="hx-chip">{WORKER_LABELS[h as WorkerHarness]} <b>{n}</b></span>)}
          </p>
          {workers.length ? (
            <ul className="hx-workers" aria-label="Harness workers">
              {workers.map((w) => (
                <li key={w.worker_id} className="hx-w">
                  <span className="hx-w-ic" aria-hidden="true"><Cpu size={16} /></span>
                  <span className="hx-w-t"><b>{w.display_name}</b><small><code>{w.host_label}</code> · {w.worker_id}</small></span>
                  <span className="hx-chips">{w.harnesses.map((h) => <span key={h} className="hx-chip">{WORKER_LABELS[h]}</span>)}</span>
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
