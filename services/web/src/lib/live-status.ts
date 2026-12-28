// The one rule for a status badge: it is computed from the harness workers' last heartbeat, never assumed.
import type { WbHarnessWorker, WbHarnessWorkers } from './acpx'

export const workerOnline = (worker: WbHarnessWorker) => worker.state === 'online' || worker.state === 'busy'
export const connected = (status: LiveStatus) => status.tone === 'live' || status.tone === 'idle'

export type LiveTone = 'live' | 'idle' | 'offline' | 'unknown'
export interface LiveStatus { label: string; tone: LiveTone }

/** `undefined`: the first read has not returned. `null`: the read failed or live control is off. */
export function computeLiveStatus(workers: WbHarnessWorkers | null | undefined, jobActive = false): LiveStatus {
  if (workers === undefined) return { label: 'Checking…', tone: 'unknown' }
  if (!workers || workers.workers.length === 0) return { label: 'Not connected', tone: 'unknown' }
  const up = workers.workers.filter(workerOnline)
  if (up.length === 0) return { label: 'Offline', tone: 'offline' }
  const busy = jobActive || up.some((w) => w.state === 'busy' || w.active_job_id !== null)
  const ages = up.map((w) => w.heartbeat_age_seconds).filter((n): n is number => n !== null)
  if (!busy || ages.length === 0) return { label: 'Idle', tone: 'idle' }
  return { label: `Live · ${Math.min(...ages)}s`, tone: 'live' }
}
