'use client'
// /runs' default view (a GitHub Actions-style table): one row per run with Status, Workflow, Agent, Started, Duration,
// Tokens/Cost and Actions, and filter pills (All, Running, Needs Input, Passed, Failed). Everything is read from the
// runs the page already fetched; nothing here starts, steers or changes a run. With no run it says so and links to where
// a run starts (Workflows, Chat). Design spec fnv1a-7e19f85e 4A: a click (or Enter) on a row opens RunLogDrawer, the
// slide-over log drawer that reads that one run's steps and events; the table keeps the full height (13Y).
import Link from 'next/link'
import { useCallback, useMemo, useState } from 'react'
import { Workflow } from 'lucide-react'
import type { RunStatus, RunSummary } from '@/lib/hub'
import { RunPill, short, when } from './RunParts'
import { RunLogDrawer } from './RunLogDrawer'

export type RunFilter = 'all' | 'running' | 'needs' | 'passed' | 'failed'

export const RUN_FILTERS: readonly { id: RunFilter; label: string; statuses: readonly RunStatus[] | null }[] = [
  { id: 'all', label: 'All', statuses: null },
  { id: 'running', label: 'Running', statuses: ['RUNNING', 'WAITING_CHILDREN'] },
  { id: 'needs', label: 'Needs Input', statuses: ['PAUSED_ASK'] },
  { id: 'passed', label: 'Passed', statuses: ['DELIVERED'] },
  { id: 'failed', label: 'Failed', statuses: ['FAILED', 'ABORTED'] },
]

export const runMatches = (r: Pick<RunSummary, 'status'>, f: RunFilter): boolean => {
  const set = RUN_FILTERS.find((x) => x.id === f)?.statuses
  return !set || set.includes(r.status)
}

/** `1h 02m`, `3m 05s` or `12s`; null when a time is missing or runs backwards. */
export function runDuration(r: Pick<RunSummary, 'created_at' | 'finished_at' | 'updated_at' | 'status'>, asOf: string | null): string | null {
  const start = Date.parse(r.created_at)
  const live = r.status === 'RUNNING' || r.status === 'PAUSED_ASK' || r.status === 'WAITING_CHILDREN'
  const end = Date.parse(r.finished_at ?? (live ? asOf ?? r.updated_at : r.updated_at))
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  const s = Math.round((end - start) / 1000)
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
  if (s >= 60) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
  return `${s}s`
}

export function RunsBoard({ runs, asOf, filtered = false, canStart = false }: { runs: readonly RunSummary[]; asOf: string | null; filtered?: boolean; canStart?: boolean }) {
  const [filter, setFilter] = useState<RunFilter>('all')
  const counts = useMemo(() => Object.fromEntries(RUN_FILTERS.map((f) => [f.id, runs.filter((r) => runMatches(r, f.id)).length])) as Record<RunFilter, number>, [runs])
  const rows = useMemo(() => runs.filter((r) => runMatches(r, filter)), [runs, filter])
  const [openId, setOpenId] = useState<string | null>(null)
  const opened = openId ? runs.find((r) => r.run_id === openId) ?? null : null
  const close = useCallback(() => setOpenId(null), [])
  return (
    <section className="runs-board" data-testid="runs-board" aria-label="Runs">
      <div className="runs-board-bar">
        <div className="runs-pills" role="group" aria-label="Filter runs by status">
          {RUN_FILTERS.map((f) => (
            <button key={f.id} type="button" className={`runs-pill${filter === f.id ? ' on' : ''}`} aria-pressed={filter === f.id} data-run-filter={f.id} onClick={() => setFilter(f.id)}>
              {f.label} <span className="runs-pill-n">{counts[f.id]}</span>
            </button>
          ))}
        </div>
        <Link href="/loops" className="runs-board-link" data-testid="runs-workflows-link"><Workflow size={14} aria-hidden="true" />Workflows →</Link>
      </div>
      {runs.length === 0 ? (
        <div className="runs-empty" data-testid="runs-empty">
          <p><strong>{filtered ? 'No run matches this filter.' : 'No runs yet — start a workflow from Workflows or Chat'}</strong></p>
          <p className="muted small">
            {filtered ? <Link href="/runs">Show every run</Link> : <>
              <Link href="/loops">Workflows</Link> hold the reusable automations{canStart ? ' (start one with Start a run above)' : ''}; <Link href="/chat">Chat</Link> sends an agent a task.
            </>}
          </p>
        </div>
      ) : rows.length === 0 ? (
        <p className="runs-empty muted" data-testid="runs-empty-filter">No {RUN_FILTERS.find((f) => f.id === filter)?.label.toLowerCase()} runs among the {runs.length} read.</p>
      ) : (
        <div className="runs-table-wrap">
          <table className="sys-table runs-table" data-testid="runs-table">
            <thead>
              <tr><th scope="col">Status</th><th scope="col">Workflow</th><th scope="col">Agent</th><th scope="col">Started</th><th scope="col">Duration</th><th scope="col">Tokens / Cost</th><th scope="col">Actions</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const node = r.current_node ?? r.final_node
                const dur = runDuration(r, asOf)
                return (
                  <tr key={r.run_id} data-run-id={r.run_id} data-run-status={r.status} className={`runs-row${openId === r.run_id ? ' on' : ''}`} tabIndex={0}
                    title="Open the run log drawer" onClick={() => setOpenId(r.run_id)} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) setOpenId(r.run_id) }}>
                    <td><RunPill status={r.status} /></td>
                    <td><Link href={`/runs/${encodeURIComponent(r.run_id)}`} onClick={(e) => e.stopPropagation()}>{r.graph_id}</Link><br /><small className="muted"><code>{r.run_id}</code></small></td>
                    <td>{node ? <code title="Node of the run's newest step">{node}</code> : <span className="muted">—</span>}</td>
                    <td>{when(r.created_at, '')}</td>
                    <td>{dur ?? <span className="muted">—</span>}</td>
                    <td>{r.total_tokens_in} in · {r.total_tokens_out} out<br /><small className="muted">{r.cost_usd ? `$${r.cost_usd}` : 'no cost reported'}</small></td>
                    <td>
                      <Link className="btn" href={`/runs/${encodeURIComponent(r.run_id)}`} onClick={(e) => e.stopPropagation()}>Open</Link>
                      {r.receipt_sha256 ? <small className="muted"> <code title={r.receipt_sha256}>sha256 {short(r.receipt_sha256)}</code></small> : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {opened && <RunLogDrawer key={opened.run_id} run={opened} duration={runDuration(opened, asOf)} onClose={close} />}
    </section>
  )
}
