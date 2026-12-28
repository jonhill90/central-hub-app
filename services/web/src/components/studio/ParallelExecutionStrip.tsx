'use client'
// The strip above /work's board: the live sync controls, the online worker harnesses and the active or recent runs.
import Link from 'next/link'
import { RefreshCw } from 'lucide-react'
import type { HarnessRead, RunsRead, StripRun } from '@/lib/work-live-sync'

/** The latest sync, when not every source answered. */
export interface PartialSync { at: string; failed: string[] }

export interface ParallelStripProps {
  liveSync: boolean
  onToggle: (on: boolean) => void
  onRefresh: () => void
  syncing: boolean
  lastSynced: string | null
  partialSync?: PartialSync | null
  errors: string[]
  harnesses: HarnessRead
  runs: RunsRead
  boardLive: boolean
}

const clock = (iso: string) => `${iso.slice(11, 19)} UTC`

function runLink(r: StripRun) {
  return (
    <li key={r.runId}>
      <Link href={`/runs/${encodeURIComponent(r.runId)}`} className="hub-chip-btn">
        <span className="font-mono">{r.runId}</span>
        <span className="text-[var(--muted)]">{r.graphId}, {r.status}</span>
      </Link>
    </li>
  )
}

function syncLabel(lastSynced: string | null, partial: PartialSync | null | undefined, boardLive: boolean) {
  if (partial) {
    const what = partial.failed.length === 3 ? 'Sync failed' : 'Partial sync'
    return `${what} · ${clock(partial.at)} (${partial.failed.join(', ')} unavailable)`
  }
  return lastSynced ? `Last synced ${clock(lastSynced)}` : boardLive ? 'Not synced yet' : 'Task board is not live'
}

export function ParallelExecutionStrip({ liveSync, onToggle, onRefresh, syncing, lastSynced, partialSync, errors, harnesses, runs, boardLive }: ParallelStripProps) {
  return (
    <div className="hub-card work-parallel-strip" data-testid="work-parallel-strip" aria-label="Active parallel execution">
      <div className="work-parallel-head">
        <strong>Active parallel execution</strong>
        <span className="work-parallel-controls">
          <label className="work-parallel-toggle">
            <input type="checkbox" data-testid="work-live-sync" checked={liveSync} disabled={!boardLive} onChange={(e) => onToggle(e.target.checked)} />
            Live Sync
          </label>
          <span className="text-[var(--muted)]" data-testid="work-last-synced">
            {syncLabel(lastSynced, partialSync, boardLive)}
          </span>
          <button type="button" className="hub-chip-btn" data-testid="work-refresh" onClick={onRefresh} aria-busy={syncing}>
            <RefreshCw size={12} aria-hidden="true" /> Refresh
          </button>
        </span>
      </div>

      <div className="work-parallel-row" data-testid="work-parallel-harnesses">
        <span className="work-parallel-label">Workers</span>
        {harnesses.state === 'pending' ? (
          <span className="text-[var(--muted)]">Not read yet.</span>
        ) : harnesses.state === 'unavailable' ? (
          <span className="text-[var(--muted)]">Harness status unavailable: {harnesses.reason}.</span>
        ) : harnesses.online.length === 0 ? (
          <span className="text-[var(--muted)]">No worker harness is online.</span>
        ) : (
          <ul>
            {harnesses.online.map((h) => (
              <li key={h.id} className="hub-chip-btn">
                <span className="work-parallel-dot" aria-hidden="true" />
                {h.label}: {h.workers} online
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="work-parallel-row" data-testid="work-parallel-runs">
        <span className="work-parallel-label">Runs</span>
        {runs.state === 'pending' ? (
          <span className="text-[var(--muted)]">Not read yet.</span>
        ) : runs.state === 'unavailable' ? (
          <span className="text-[var(--muted)]">Runs unavailable: {runs.reason}.</span>
        ) : (
          <>
            {runs.active.length === 0 ? <span className="text-[var(--muted)]">0 runs active.</span> : <ul>{runs.active.map(runLink)}</ul>}
            {runs.truncated && <span className="text-[var(--muted)]">More runs are active than listed.</span>}
            {runs.recent.length > 0 && (
              <>
                <span className="work-parallel-label">Recent</span>
                <ul>{runs.recent.map(runLink)}</ul>
              </>
            )}
          </>
        )}
      </div>

      {errors.length > 0 && <p role="status" className="work-parallel-errors">Last sync had failures. {errors.join('. ')}.</p>}
    </div>
  )
}
