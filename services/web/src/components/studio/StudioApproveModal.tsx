'use client'

import { useEffect, useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight, ExternalLink, Loader2, X } from 'lucide-react'
import { classifyDiff } from './StudioEditJobPanel'
import type { StudioVariantState } from './StudioVariantCard'
import type { StudioOptionDirection, StudioPageEntry, StudioSection } from '@/lib/studio-sections'

interface PublishJobState {
  jobId: string
  status: string
  prUrl?: string
  error?: string
}

export function StudioApproveModal({
  open,
  page,
  section,
  direction,
  variant,
  prompt,
  onClose,
}: {
  open: boolean
  page: StudioPageEntry
  section: StudioSection
  direction: StudioOptionDirection
  variant: StudioVariantState
  prompt: string
  onClose: () => void
}) {
  const [diffOpen, setDiffOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [publishJob, setPublishJob] = useState<PublishJobState | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      setDiffOpen(false)
      setSubmitting(false)
      setPublishJob(null)
      setSubmitError(null)
    }
  }, [open])

  useEffect(() => {
    if (!open || !publishJob?.jobId) return
    if (publishJob.status === 'completed' || publishJob.status === 'failed' || publishJob.status === 'cancelled' || publishJob.status === 'expired') {
      return
    }
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/v1/studio/publish/${encodeURIComponent(publishJob.jobId)}`, {
          cache: 'no-store',
          headers: { 'x-central-hub-action': '1' },
        })
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as Record<string, unknown>
          const msg = typeof errBody.error === 'string' ? errBody.error : `Publish status check failed (HTTP ${res.status})`
          setPublishJob({
            ...publishJob,
            status: res.status === 401 || res.status === 403 || res.status === 404 ? 'failed' : publishJob.status,
            error: msg,
          })
          return
        }
        const data = (await res.json()) as Record<string, unknown>
        const nextStatus = typeof data.status === 'string' ? data.status : publishJob.status
        const nextUrl = typeof data.prUrl === 'string' ? data.prUrl : typeof data.pr_url === 'string' ? data.pr_url : undefined
        const nextErr = typeof data.error === 'string' ? data.error : undefined
        setPublishJob({ jobId: publishJob.jobId, status: nextStatus, prUrl: nextUrl, error: nextErr })
      } catch {
        /* keep polling */
      }
    }, 2500)
    return () => window.clearInterval(timer)
  }, [open, publishJob])

  if (!open) return null

  const truncated = Boolean(variant.truncated)
  const canApprove = Boolean(variant.diff && variant.diffSha256 && !truncated && !submitting && !publishJob)

  const submitPublish = async () => {
    if (!canApprove) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const res = await fetch('/api/v1/studio/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Central-Hub-Action': '1' },
        body: JSON.stringify({
          sourceJobId: variant.jobId,
          pageId: page.id,
          route: page.route,
          sectionId: section.id,
          optionLabel: direction.label,
          summary: prompt.trim() || `${page.label} (${section.label}) — ${direction.label}`,
          baseSha: variant.baseSha ?? null,
          diffSha256: variant.diffSha256,
          diff: variant.diff,
          truncated,
        }),
      })
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) {
        setSubmitError(typeof body.error === 'string' ? body.error : `Publish request failed (HTTP ${res.status})`)
      } else {
        const jobId = typeof body.jobId === 'string' ? body.jobId : typeof body.job_id === 'string' ? body.job_id : ''
        const prUrl = typeof body.prUrl === 'string' ? body.prUrl : typeof body.pr_url === 'string' ? body.pr_url : undefined
        setPublishJob({
          jobId: jobId || 'publish-pending',
          status: typeof body.status === 'string' ? body.status : prUrl ? 'completed' : 'queued',
          prUrl,
        })
      }
    } catch {
      setSubmitError('Could not reach the publish endpoint.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="studio-modal-backdrop" onMouseDown={onClose}>
      <div
        className="studio-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Approve and open PR"
        data-testid="studio-approve-modal"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="studio-modal-head">
          <div>
            <h2 className="m-0 text-sm font-semibold text-[var(--text)]">Approve &amp; Open PR</h2>
            <p className="m-0 mt-0.5 text-xs text-[var(--muted)]">
              {direction.label} · {page.label} ({section.label})
            </p>
          </div>
          <button type="button" className="studio-icon-btn" aria-label="Close modal" onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="studio-modal-body">
          <div className="studio-warning" role="alert">
            <AlertTriangle size={14} aria-hidden="true" className="shrink-0" />
            <span>Public repository — review before opening</span>
          </div>

          {truncated && (
            <div className="studio-warning is-error" role="alert" data-testid="studio-approve-truncated-block">
              <AlertTriangle size={14} aria-hidden="true" className="shrink-0" />
              <span>This diff is truncated and cannot be approved for a pull request. Refine the edit to produce a complete diff.</span>
            </div>
          )}

          <dl className="studio-meta-grid">
            <div>
              <dt>Summary</dt>
              <dd>{prompt.trim() || `${page.label} · ${section.label} (${direction.label})`}</dd>
            </div>
            <div>
              <dt>baseSha</dt>
              <dd className="font-mono">{variant.baseSha || 'unavailable'}</dd>
            </div>
            <div>
              <dt>diffSha256</dt>
              <dd className="font-mono break-all">{variant.diffSha256 || 'unavailable'}</dd>
            </div>
          </dl>

          {variant.diff && (
            <div>
              <button
                type="button"
                className="studio-diff-toggle"
                aria-expanded={diffOpen}
                onClick={() => setDiffOpen((v) => !v)}
              >
                {diffOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                <span>{diffOpen ? 'Hide unified diff' : 'Review unified diff'}</span>
              </button>
              {diffOpen && (
                <pre className="studio-diff-pre mt-2">
                  {classifyDiff(variant.diff).map((line, i) => (
                    <span key={i} data-line={line.kind}>
                      {line.text || ' '}
                    </span>
                  ))}
                </pre>
              )}
            </div>
          )}

          {submitError && (
            <div className="studio-warning is-error" role="alert">
              <span>{submitError}</span>
            </div>
          )}

          {publishJob && (
            <div className="studio-publish-status" data-testid="studio-publish-status">
              <div className="flex items-center gap-2 text-xs font-medium text-[var(--text)]">
                {!publishJob.prUrl && publishJob.status !== 'failed' && (
                  <Loader2 size={13} className="animate-spin text-[var(--accent)]" aria-hidden="true" />
                )}
                <span>Status: {publishJob.status}</span>
                <span className="font-mono text-[10px] text-[var(--muted)]">{publishJob.jobId}</span>
              </div>
              {publishJob.error && <p className="m-0 mt-1 text-xs text-[var(--danger)]">{publishJob.error}</p>}
              {publishJob.prUrl && (
                <a
                  href={publishJob.prUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="studio-btn is-primary mt-2 inline-flex"
                  data-testid="studio-publish-pr-link"
                >
                  <ExternalLink size={12} aria-hidden="true" />
                  <span>Open Pull Request</span>
                </a>
              )}
            </div>
          )}
        </div>

        <footer className="studio-modal-foot">
          <button type="button" className="studio-btn" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="studio-btn is-primary"
            disabled={!canApprove}
            data-testid="studio-approve-submit"
            onClick={() => void submitPublish()}
          >
            {submitting ? 'Opening PR…' : 'Confirm & Open PR'}
          </button>
        </footer>
      </div>
    </div>
  )
}
