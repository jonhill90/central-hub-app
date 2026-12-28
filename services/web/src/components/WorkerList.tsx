import { heartbeatAge, WORKER_LABELS, type WbHarnessWorker } from '@/lib/acpx'
import { workerOnline } from '@/lib/live-status'

export function WorkerList({ workers }: { workers: WbHarnessWorker[] }) {
  return (
    <ul className="m-0 list-none p-0">
      {workers.map((w) => (
        <li key={w.worker_id} className="flex flex-wrap items-center gap-1 py-1">
          <span className={`h-2 w-2 rounded-full ${workerOnline(w) ? 'bg-[var(--live)]' : 'bg-[var(--muted)]'}`} />
          <strong>{w.display_name}</strong>
          <span>{w.state} · heartbeat {heartbeatAge(w.heartbeat_age_seconds)}</span>
          {w.harnesses.map((h) => <span key={h} className="hub-count-badge">{WORKER_LABELS[h]}</span>)}
        </li>
      ))}
    </ul>
  )
}
