'use client'

// The remote Studio edit, from queue to diff: the job's stage and elapsed time as loop-engine reports them, then the
// unified diff and what can be done with it. It shows nothing it was not told.
import { Copy, ExternalLink, RotateCcw, X } from 'lucide-react'

export type StudioJobStatus = 'queued' | 'claimed' | 'running' | 'completed' | 'failed' | 'cancelled' | 'expired' | 'lost'

export interface StudioEditJob {
  jobId: string
  status: StudioJobStatus
  startedAt: number
  /** Set once the job stops changing, so the elapsed time stops too. */
  endedAt?: number
  workerId?: string
  diff?: string
  prUrl?: string
  truncated?: boolean
  error?: string
}

export const ACTIVE_JOB_STATUSES: readonly StudioJobStatus[] = ['queued', 'claimed', 'running']

export type DiffLineKind = 'file' | 'hunk' | 'add' | 'del' | 'context'

export function classifyDiff(diff: string): { kind: DiffLineKind; text: string }[] {
  let inHunk = false
  return diff.replace(/\n$/, '').split('\n').map((text) => {
    if (text.startsWith('diff --git')) inHunk = false
    if (text.startsWith('@@')) {
      inHunk = true
      return { kind: 'hunk' as const, text }
    }
    if (!inHunk) return { kind: /^(diff |index |--- |\+\+\+ |new file|deleted file|rename |similarity )/.test(text) ? 'file' as const : text.startsWith('+') ? 'add' as const : text.startsWith('-') ? 'del' as const : 'context' as const, text }
    if (text.startsWith('+')) return { kind: 'add' as const, text }
    if (text.startsWith('-')) return { kind: 'del' as const, text }
    return { kind: 'context' as const, text }
  })
}

export function elapsedSeconds(job: StudioEditJob, now: number): number {
  return Math.max(0, Math.floor(((job.endedAt ?? now) - job.startedAt) / 1000))
}

function stageSteps(job: StudioEditJob) {
  const rank = { queued: 0, claimed: 1, running: 2 }[job.status as 'queued' | 'claimed' | 'running'] ?? 3
  const last = job.status === 'completed' ? 'Completed'
    : job.status === 'lost' ? 'Lost contact'
    : job.status === 'failed' ? 'Failed'
    : job.status === 'cancelled' ? 'Cancelled'
    : job.status === 'expired' ? 'Expired'
    : 'Completed'
  const labels = ['Queued', job.workerId ? `Claimed by ${job.workerId}` : 'Claimed', 'Running Antigravity', last]
  return labels.map((label, i) => ({
    label,
    // A job that stopped badly says nothing about which earlier stages it reached.
    state: i === rank ? 'current' : i < rank && (rank < 3 || job.status === 'completed') ? 'done' : 'todo',
  }))
}

export interface StudioEditJobPanelProps {
  job: StudioEditJob
  now: number
  /** Antigravity workers online as last read; null when that could not be read. */
  workersOnline: number | null
  onCopyDiff: () => void
  onFollowUp: () => void
  onDismiss: () => void
}

export function StudioEditJobPanel({ job, now, workersOnline, onCopyDiff, onFollowUp, onDismiss }: StudioEditJobPanelProps) {
  const active = ACTIVE_JOB_STATUSES.includes(job.status)
  return (
    <section className="hub-dock-job" data-testid="studio-job-panel" aria-label="Remote edit job">
      <div className="hub-dock-diff-head">
        <ol className="hub-job-stages" data-testid="studio-job-stages">
          {stageSteps(job).map((step) => (
            <li key={step.label} data-state={step.state} aria-current={step.state === 'current' ? 'step' : undefined}>
              {step.label}
            </li>
          ))}
        </ol>
        <div className="hub-dock-diff-actions">
          <span className="hub-dock-diff-stat" data-testid="studio-job-elapsed">
            {elapsedSeconds(job, now)}s
          </span>
          {!active && (
            <button type="button" className="hub-icon-btn" aria-label="Dismiss remote edit job" onClick={onDismiss}>
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      <div className="hub-dock-diff-stat">{job.jobId}</div>

      {job.status === 'queued' && workersOnline === 0 && (
        <div role="alert" className="hub-job-error" data-testid="studio-job-no-worker">
          No Antigravity worker is online. The job stays queued until one connects or the queue expires it.
        </div>
      )}
      {job.status === 'queued' && workersOnline === null && (
        <div className="hub-dock-diff-empty">Worker status unknown.</div>
      )}
      {!active && job.status !== 'completed' && (
        <div role="alert" className="hub-job-error" data-testid="studio-job-error">
          {job.status === 'lost'
            ? 'Could not read the job. It may still be running.'
            : job.error || `The job ${job.status}. No error text was reported.`}
        </div>
      )}
      {job.status === 'completed' && !job.diff && <div className="hub-dock-diff-empty">The job returned no changes.</div>}

      {job.diff && (
        <pre className="hub-job-diff" data-testid="studio-job-diff">
          {classifyDiff(job.diff).map((line, i) => (
            <span key={i} data-line={line.kind}>
              {line.text || ' '}
            </span>
          ))}
        </pre>
      )}
      {job.truncated && <div className="hub-dock-diff-empty">The diff was truncated.</div>}

      {!active && (
        <div className="hub-dock-diff-actions">
          {job.prUrl && (
            <a className="hub-chip-btn" href={job.prUrl} target="_blank" rel="noreferrer" data-testid="studio-job-open-pr">
              <ExternalLink size={11} aria-hidden="true" />
              <span>Open PR</span>
            </a>
          )}
          {job.diff && (
            <button type="button" className="hub-chip-btn" data-testid="studio-job-copy-diff" onClick={onCopyDiff}>
              <Copy size={11} aria-hidden="true" />
              <span>Copy Diff</span>
            </button>
          )}
          <button type="button" className="hub-chip-btn" data-testid="studio-job-follow-up" onClick={onFollowUp}>
            <RotateCcw size={11} aria-hidden="true" />
            <span>Start Follow-up Edit</span>
          </button>
        </div>
      )}
    </section>
  )
}
