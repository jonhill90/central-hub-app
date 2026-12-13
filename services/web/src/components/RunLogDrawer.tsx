'use client'
// Design spec fnv1a-7e19f85e 4A: /runs' slide-over log drawer (GitHub Actions feel). A click on a RunsBoard row opens it
// on the right: the run's metadata from the row the page already read, then its steps, verdicts and event trace read once
// from the app's own GET /api/v1/runs/<id> (spec 0022) when it opens, and again only on Refresh. Nothing is invented: a
// refused or empty read says so, and a run with no step or event shows no log. Escape, the close button or a click on the
// backdrop shuts it. It changes nothing.
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ExternalLink, RefreshCw, X } from 'lucide-react'
import type { RunDetail, RunEvent, RunStep, RunSummary } from '@/lib/hub'
import { RunPill, short, when } from './RunParts'

/** The detail read: still loading, refused (with the app's sentence), unavailable (sign-in off, no loop schema) or read. */
export type RunLogRead =
  | { state: 'loading' }
  | { state: 'error'; status: number; error: string }
  | { state: 'unavailable'; detail: string }
  | { state: 'ok'; steps: RunStep[]; steps_total: number; events: RunEvent[]; events_total: number }

export const runDetailPath = (runId: string) => `/api/v1/runs/${encodeURIComponent(runId)}`

/** A RunDetail answer (or a refusal body) as the drawer shows it. */
export function runLogRead(status: number, body: unknown): RunLogRead {
  const b = (body ?? {}) as Partial<RunDetail> & { error?: unknown }
  if (status < 200 || status >= 300) return { state: 'error', status, error: typeof b.error === 'string' ? b.error : 'the run could not be read' }
  if (b.available === false) return { state: 'unavailable', detail: typeof (b as { detail?: unknown }).detail === 'string' ? (b as { detail: string }).detail : 'run detail is not available' }
  if (b.available === true && Array.isArray(b.steps) && Array.isArray(b.events)) {
    return { state: 'ok', steps: b.steps, steps_total: b.steps_total ?? b.steps.length, events: b.events, events_total: b.events_total ?? b.events.length }
  }
  return { state: 'error', status, error: 'the answer was not a run detail' }
}

/** Each verdict the steps reported and how many reported it, in first-seen order; steps without one are left out. */
export function verdictCounts(steps: readonly Pick<RunStep, 'verdict'>[]): [string, number][] {
  const m = new Map<string, number>()
  for (const s of steps) if (s.verdict) m.set(s.verdict, (m.get(s.verdict) ?? 0) + 1)
  return [...m]
}

/** One trace line for an event: its time, kind, node and step, and an agent message's summary when it carries one. */
export function traceLine(e: RunEvent): string {
  const at = [e.node_id && `node ${e.node_id}`, e.step_index != null && `step ${e.step_index}`].filter(Boolean).join(' · ')
  const msg = e.message ? ` — ${e.message.direction} ${e.message.channel}${e.message.summary ? `: ${e.message.summary}` : ''}` : ''
  return `${when(e.created_at, '')}  ${e.kind}${at ? `  (${at})` : ''}${msg}`
}

export function RunLogDrawer({ run, duration, onClose, initial = null }: {
  run: RunSummary; duration: string | null; onClose: () => void
  /** A read to start from (tests); null reads GET /api/v1/runs/<id> on open. */
  initial?: RunLogRead | null
}) {
  const [read, setRead] = useState<RunLogRead>(initial ?? { state: 'loading' })
  const closeRef = useRef<HTMLButtonElement>(null)
  const drawerRef = useRef<HTMLElement>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const load = useCallback(async () => {
    controllerRef.current?.abort()
    const ctl = new AbortController()
    controllerRef.current = ctl
    const { signal } = ctl
    setRead({ state: 'loading' })
    try {
      const res = await fetch(runDetailPath(run.run_id), { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal })
      const body = await res.json().catch(() => null)
      if (!signal.aborted) setRead(runLogRead(res.status, body))
    } catch {
      if (!signal.aborted) setRead({ state: 'error', status: 0, error: 'the app could not be reached' })
    }
  }, [run.run_id])
  useEffect(() => {
    if (!initial) void load()
    return () => {
      controllerRef.current?.abort()
      controllerRef.current = null
    }
  }, [load, initial])
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'Tab' && drawerRef.current) {
        const focusable = Array.from(
          drawerRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'),
        )
        if (focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (e.shiftKey && (document.activeElement === first || !drawerRef.current.contains(document.activeElement))) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && (document.activeElement === last || !drawerRef.current.contains(document.activeElement))) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      prev?.focus()
    }
  }, [onClose])

  const node = run.current_node ?? run.final_node
  const verdicts = read.state === 'ok' ? verdictCounts(read.steps) : []
  return (
    <>
      <button type="button" className="rl-scrim" aria-label="Close run log drawer" tabIndex={-1} onClick={onClose} />
      <aside ref={drawerRef} className="rl-drawer" role="dialog" aria-modal="true" aria-label="Run log drawer" data-testid="run-log-drawer" data-run-id={run.run_id}>
        <header className="rl-head">
          <div className="rl-title">
            <RunPill status={run.status} />
            <strong title={run.graph_id}>{run.graph_id}</strong>
            <code className="muted small">{run.run_id}</code>
          </div>
          <button ref={closeRef} type="button" className="tool" aria-label="Close" data-testid="run-log-close" onClick={onClose}><X size={16} aria-hidden="true" /></button>
        </header>
        <dl className="rl-meta" data-testid="run-log-meta">
          <div><dt>Status</dt><dd>{run.status}</dd></div>
          <div><dt>Workflow</dt><dd><code>{run.graph_id}</code></dd></div>
          <div><dt>Agent</dt><dd>{node ? <code title="Node of the run's newest step">{node}</code> : '—'}</dd></div>
          <div><dt>Started</dt><dd>{when(run.created_at, '—')}</dd></div>
          <div><dt>Duration</dt><dd>{duration ?? '—'}</dd></div>
          <div><dt>Tokens / Cost</dt><dd>{run.total_tokens_in} in · {run.total_tokens_out} out · {run.cost_usd ? `$${run.cost_usd}` : 'no cost reported'}</dd></div>
          {run.receipt_sha256 && <div><dt>Receipt</dt><dd><code title={run.receipt_sha256}>sha256 {short(run.receipt_sha256)}</code></dd></div>}
        </dl>
        <div className="rl-actions">
          <Link className="btn sm" href={`/runs/${encodeURIComponent(run.run_id)}`} data-testid="run-log-open"><ExternalLink size={14} aria-hidden="true" />Open full run</Link>
          <button type="button" className="btn sm" disabled={read.state === 'loading'} onClick={() => void load()}><RefreshCw size={14} aria-hidden="true" />Refresh</button>
          <span className="muted small">Read from <code>GET {runDetailPath(run.run_id)}</code></span>
        </div>
        <div className="rl-body" data-testid="run-log-body" data-read={read.state}>
          {read.state === 'loading' ? <p className="muted small">Reading the run&apos;s steps and events…</p>
            : read.state === 'error' ? <p className="rl-note" role="alert">The run detail cannot be read{read.status ? ` (${read.status})` : ''}: {read.error}.</p>
            : read.state === 'unavailable' ? <p className="rl-note">Run detail is not available here: {read.detail}.</p>
            : (
              <>
                <section aria-label="Steps and verdicts">
                  <h3>Steps <span className="muted small">{read.steps.length === read.steps_total ? read.steps_total : `${read.steps.length} of ${read.steps_total}`}</span></h3>
                  {verdicts.length > 0 && <p className="rl-verdicts small">{verdicts.map(([v, n]) => <span key={v} className="pill">{v} × {n}</span>)}</p>}
                  {read.steps.length === 0 ? <p className="muted small" data-testid="run-log-no-steps">No step recorded for this run.</p> : (
                    <ol className="rl-steps">
                      {read.steps.map((s) => (
                        <li key={s.step_index}>
                          <code>#{s.step_index}</code> <b>{s.node_id}</b> <span className="muted">r{s.round_num} · {s.status}{s.verdict ? ` · ${s.verdict}` : ''} · {s.tokens_in}/{s.tokens_out} tok{s.cost_usd ? ` · $${s.cost_usd}` : ''}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
                <section aria-label="Trace log">
                  <h3>Trace log <span className="muted small">{read.events.length === read.events_total ? read.events_total : `${read.events.length} of ${read.events_total}`} events</span></h3>
                  {read.events.length === 0 ? <p className="muted small" data-testid="run-log-no-events">No event recorded for this run.</p>
                    : <pre className="rl-log" tabIndex={0} aria-label="Run trace log" data-testid="run-log-trace">{read.events.map(traceLine).join('\n')}</pre>}
                </section>
              </>
            )}
        </div>
      </aside>
    </>
  )
}
