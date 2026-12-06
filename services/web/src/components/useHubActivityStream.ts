'use client'
// Spec 0054 (XR-STREAM): the live Hub activity stream for a page. It starts from the events the server read on this
// request (or recorded events a test passes in), so the first paint is the real state with no script, and, when the
// page says its runs source can be read (`poll`), asks the app's own read-only routes again every `intervalMs`:
// GET /api/v1/runs for the newest runs and GET /api/v1/runs/{runId} for the steps and events of the few still going.
// Those are the routes /runs itself reads, behind the same sign-in and open-data guards; nothing here writes. A read
// that fails keeps the last good events and says so in `status`; the poll pauses while the tab is hidden and stops on
// unmount (its timer cleared, its request aborted). Events of other sources (tasks, facts, boxes) stay as the server
// read them, and so do the steps of a run this read did not open again. An empty stream is an empty list: the components then draw their idle state.
import { useEffect, useState } from 'react'
import type { RunDetail, RunList, RunSummary } from '@/lib/hub'
import { fromRunDetail, fromRuns, mergeActivity, type HubActivityEvent } from '@/lib/hub-activity-stream'

export type StreamStatus = 'recorded' | 'live' | 'paused' | 'error'
export interface StreamState { events: HubActivityEvent[]; status: StreamStatus; readAt: string | null; reads: number }
export interface StreamOptions {
  /** What the server read for this page, or recorded events. */
  initial?: readonly HubActivityEvent[]
  /** Whether to ask the routes again; only when the page's runs read answered (so a closed source is never polled). */
  poll?: boolean
  intervalMs?: number
  /** How many runs to list, and how many of those still going to read the steps and events of. */
  runLimit?: number; details?: number
  /** For tests: the fetch to use. */
  fetchFn?: typeof fetch
}

export const STREAM_INTERVAL_MS = 20_000
const ACTIVE = new Set(['RUNNING', 'PAUSED_ASK', 'WAITING_CHILDREN'])

/** One read of the runs routes as events; null when the routes do not answer a readable list. */
export interface RunRead { events: HubActivityEvent[]; listed: Set<string>; detailed: Set<string> }
export async function readRunActivity(fetchFn: typeof fetch, runLimit: number, details: number, signal?: AbortSignal): Promise<RunRead | null> {
  const get = async <T,>(path: string): Promise<T | null> => {
    const res = await fetchFn(path, { credentials: 'same-origin', cache: 'no-store', signal })
    if (!res.ok) return null
    return (await res.json().catch(() => null)) as T | null
  }
  const list = await get<RunList>(`/api/v1/runs?limit=${runLimit}`)
  if (!list || !('available' in list) || !list.available) return null
  const runs: RunSummary[] = list.runs
  const going = runs.filter((r) => ACTIVE.has(r.status)).slice(0, details)
  const reads = await Promise.all(going.map((r) => get<RunDetail>(`/api/v1/runs/${encodeURIComponent(r.run_id)}`).catch(() => null)))
  const read = reads.filter((d): d is Extract<RunDetail, { available: true }> => !!d && d.available)
  const detailEvents = read.flatMap((d) => fromRunDetail({ run: d.run, steps: d.steps, events: d.events }))
  return { events: [...fromRuns(runs), ...detailEvents], listed: new Set(runs.map((r) => r.run_id)), detailed: new Set(read.map((d) => d.run.run_id)) }
}

/** The server's events with one read of the runs laid over them: a listed run's status is the read's, a run whose
 *  steps were read again has the read's steps and events; every other event (another run's steps, tasks, facts,
 *  boxes) stays as it was. */
export function overlayRunRead(base: readonly HubActivityEvent[], r: RunRead): HubActivityEvent[] {
  const keep = base.filter((e) => !(e.runId && ((e.source === 'loop.runs' && r.listed.has(e.runId)) || ((e.source === 'loop.run_steps' || e.source === 'loop.run_events') && r.detailed.has(e.runId)))))
  return mergeActivity(keep, r.events)
}

export function useHubActivityStream({ initial = [], poll = false, intervalMs = STREAM_INTERVAL_MS, runLimit = 40, details = 3, fetchFn }: StreamOptions = {}): StreamState {
  const [state, setState] = useState<StreamState>(() => ({ events: [...initial], status: poll ? 'live' : 'recorded', readAt: null, reads: 0 }))
  useEffect(() => {
    if (!poll || typeof window === 'undefined') return
    const f = fetchFn ?? window.fetch.bind(window)
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    let ctrl: AbortController | null = null
    const tick = async () => {
      if (!alive) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') { setState((s) => ({ ...s, status: 'paused' })); timer = setTimeout(tick, intervalMs); return }
      ctrl = new AbortController()
      try {
        const read = await readRunActivity(f, runLimit, details, ctrl.signal)
        if (!alive) return
        if (read === null) setState((s) => ({ ...s, status: 'error' }))
        else setState((s) => ({ events: overlayRunRead(s.events, read), status: 'live', readAt: new Date().toISOString(), reads: s.reads + 1 }))
      } catch {
        if (alive) setState((s) => ({ ...s, status: 'error' }))
      }
      if (alive) timer = setTimeout(tick, intervalMs)
    }
    timer = setTimeout(tick, intervalMs)
    const wake = () => { if (document.visibilityState === 'visible' && timer) { clearTimeout(timer); timer = setTimeout(tick, 0) } }
    document.addEventListener('visibilitychange', wake)
    return () => { alive = false; if (timer) clearTimeout(timer); ctrl?.abort(); document.removeEventListener('visibilitychange', wake) }
  }, [poll, intervalMs, runLimit, details, fetchFn])
  return state
}

/** Whether motion is reduced: the system's setting or "Reduce motion" on /profile (html[data-motion="reduced"]). */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const read = () => setReduced(!!mq?.matches || document.documentElement.dataset.motion === 'reduced')
    read()
    mq?.addEventListener?.('change', read)
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(read)
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] })
    return () => { mq?.removeEventListener?.('change', read); mo?.disconnect() }
  }, [])
  return reduced
}
