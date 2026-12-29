'use client'

import { useState } from 'react'
import { Check, ChevronDown, ChevronRight, Loader2, RefreshCw } from 'lucide-react'
import { classifyDiff, type StudioJobStatus } from './StudioEditJobPanel'
import type { StudioOptionDirection, StudioViewport } from '@/lib/studio-sections'
import { STUDIO_VIEWPORTS } from '@/lib/studio-sections'

export interface StudioVariantState {
  optionId: StudioOptionDirection['id']
  jobId: string | null
  status: 'idle' | StudioJobStatus
  workerId?: string
  summary?: string
  diff?: string
  diffSha256?: string
  baseSha?: string
  truncated?: boolean
  error?: string
  startedAt?: number
  endedAt?: number
}

const STATUS_LABELS: Record<StudioVariantState['status'], string> = {
  idle: 'Ready for prompt',
  queued: 'Waiting for worker',
  claimed: 'Waiting for worker',
  running: 'Drafting option',
  completed: 'Ready to review',
  failed: "Couldn't build this option",
  cancelled: "Couldn't build this option",
  expired: "Couldn't build this option",
  lost: "Couldn't build this option",
}

function summarizeDiff(diff: string): { files: string[]; adds: number; dels: number } {
  const files: string[] = []
  let adds = 0
  let dels = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/ b\/(.+)$/)
      if (m && m[1]) files.push(m[1])
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      adds += 1
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      dels += 1
    }
  }
  return { files, adds, dels }
}

export function StudioVariantCard({
  direction,
  variant,
  viewport,
  selected,
  onPick,
  onRefine,
}: {
  direction: StudioOptionDirection
  variant: StudioVariantState
  viewport: StudioViewport
  selected: boolean
  onPick: () => void
  onRefine: () => void
}) {
  const [diffOpen, setDiffOpen] = useState(false)
  const vp = STUDIO_VIEWPORTS[viewport]
  const isBusy = variant.status === 'queued' || variant.status === 'claimed' || variant.status === 'running'
  const isReady = variant.status === 'completed' && Boolean(variant.diff)
  const diffStats = variant.diff ? summarizeDiff(variant.diff) : null

  return (
    <article
      className={`studio-artboard${selected ? ' is-selected' : ''}`}
      data-testid={`studio-variant-${direction.id}`}
      data-status={variant.status}
    >
      <header className="studio-artboard-head">
        <div className="min-w-0">
          <div className="studio-artboard-title">{direction.label}</div>
          <div className="studio-artboard-meta">
            {isBusy && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
            <span>{STATUS_LABELS[variant.status]}</span>
            <span aria-hidden="true">·</span>
            <span>{vp.width}×{vp.height}</span>
          </div>
        </div>
        {selected && (
          <span className="studio-artboard-badge" data-testid={`studio-variant-selected-${direction.id}`}>
            <Check size={11} aria-hidden="true" />
            Picked
          </span>
        )}
      </header>

      <div className="studio-artboard-body">
        {variant.status === 'idle' && (
          <div className="studio-artboard-empty">
            <p className="m-0 text-xs font-medium text-[var(--text)]">Ready for prompt</p>
            <p className="m-0 mt-1 text-[11px] leading-relaxed text-[var(--muted)]">
              {direction.direction}
            </p>
          </div>
        )}

        {isBusy && (
          <div className="studio-artboard-empty">
            <Loader2 size={18} className="animate-spin text-[var(--accent)]" aria-hidden="true" />
            <p className="m-0 mt-2 text-xs font-medium text-[var(--text)]">{STATUS_LABELS[variant.status]}</p>
            {variant.jobId && (
              <p className="m-0 mt-1 font-mono text-[10px] text-[var(--muted)]">{variant.jobId}</p>
            )}
            {variant.error && (
              <p className="m-0 mt-2 text-[11px] text-[var(--danger)]" role="alert">
                {variant.error}
              </p>
            )}
          </div>
        )}

        {(variant.status === 'failed' || variant.status === 'cancelled' || variant.status === 'expired' || variant.status === 'lost') && (
          <div className="studio-artboard-empty">
            <p className="m-0 text-xs font-medium text-[var(--danger)]">Couldn&apos;t build this option</p>
            <p className="m-0 mt-1 text-[11px] text-[var(--muted)]">
              {variant.error || 'The worker did not return a diff for this option.'}
            </p>
          </div>
        )}

        {variant.status === 'completed' && !variant.diff && (
          <div className="studio-artboard-empty">
            <p className="m-0 text-xs font-medium text-[var(--text)]">No code changes returned</p>
            <p className="m-0 mt-1 text-[11px] text-[var(--muted)]">
              Try a more specific section or prompt.
            </p>
          </div>
        )}

        {isReady && variant.diff && diffStats && (
          <div className="studio-variant-result">
            <div className="studio-variant-summary">
              <div className="text-xs font-medium text-[var(--text)]">
                {variant.summary || `${diffStats.files.length || 1} file(s) updated`}
              </div>
              <div className="font-mono text-[11px] text-[var(--muted)]">
                <span className="text-[var(--accent)]">+{diffStats.adds}</span>{' '}
                <span className="text-[var(--danger)]">-{diffStats.dels}</span>
                {variant.truncated ? ' · truncated' : ''}
              </div>
            </div>

            {diffStats.files.length > 0 && (
              <ul className="studio-file-list" aria-label="Changed files">
                {diffStats.files.slice(0, 6).map((f) => (
                  <li key={f}>{f}</li>
                ))}
                {diffStats.files.length > 6 && <li>+{diffStats.files.length - 6} more</li>}
              </ul>
            )}

            <button
              type="button"
              className="studio-diff-toggle"
              aria-expanded={diffOpen}
              onClick={() => setDiffOpen((v) => !v)}
            >
              {diffOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
              <span>{diffOpen ? 'Hide unified diff' : 'View unified diff'}</span>
            </button>

            {diffOpen && (
              <pre className="studio-diff-pre" data-testid={`studio-variant-diff-${direction.id}`}>
                {classifyDiff(variant.diff).map((line, i) => (
                  <span key={i} data-line={line.kind}>
                    {line.text || ' '}
                  </span>
                ))}
              </pre>
            )}
          </div>
        )}
      </div>

      <footer className="studio-artboard-foot">
        <button
          type="button"
          className={`studio-btn${selected ? ' is-primary' : ''}`}
          disabled={!isReady}
          data-testid={`studio-pick-${direction.id}`}
          onClick={onPick}
        >
          {selected ? 'Selected' : `Pick ${direction.shortLabel}`}
        </button>
        <button
          type="button"
          className="studio-btn"
          disabled={!isReady}
          data-testid={`studio-refine-${direction.id}`}
          onClick={onRefine}
        >
          <RefreshCw size={12} aria-hidden="true" />
          <span>Refine this option</span>
        </button>
      </footer>
    </article>
  )
}
