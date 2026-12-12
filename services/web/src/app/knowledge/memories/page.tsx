import { cookies } from 'next/headers'
import Link from 'next/link'
import { Sparkles } from 'lucide-react'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { hub, type RunSummary } from '@/lib/hub'
import { configured } from '@/lib/loop-control'
import { loadMemoriesView } from '@/lib/knowledge-control'
import { KnowledgeDegraded } from '@/components/KnowledgeParts'
import { RunPill } from '@/components/RunParts'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>

export default async function MemoriesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  const raw = sp.run
  const run = Array.isArray(raw) ? raw[0] : raw
  const jar = configured() ? await cookies() : null
  const view = await loadMemoriesView(run, () => jar?.get(SESSION_COOKIE)?.value)

  let recentRuns: RunSummary[] = []
  if (view.state !== 'off' && view.state !== 'signed_out') {
    const runList = await hub().runs.list({ status: null, limit: 12 }).catch(() => null)
    if (runList && runList.available) {
      const finished = runList.runs.filter((r) => r.status === 'DELIVERED' || r.status === 'FAILED' || r.status === 'ABORTED')
      recentRuns = (finished.length > 0 ? finished : runList.runs).slice(0, 8)
    }
  }

  const verifiedShown = view.facts ? view.facts.length : null
  const verifiedExtra = view.factsTotal ?? 0
  const verifiedTotal = verifiedShown !== null ? verifiedShown + verifiedExtra : null

  return (
    <>
      <div className="wb-page-head">
        <h1><Sparkles size={24} aria-hidden="true" /> Memories &amp; Distilled Lessons</h1>
        <p className="muted">Distilled run lessons from completed playbooks, cross-linked to verified runtime facts.</p>
      </div>
      {view.state === 'off' || view.state === 'signed_out' ? (
        <KnowledgeDegraded state={view.state} />
      ) : (
        <div className="flex flex-col gap-3.5">
          {view.state === 'error' && <KnowledgeDegraded state="error" note={view.note} />}

          <section
            aria-label="Verified facts summary"
            data-testid="memories-facts-summary"
            className="card flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[13px]"
          >
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="rounded-full border border-[var(--border)] bg-[var(--raised)] px-2.5 py-0.5 text-[12px] font-semibold text-[var(--text)]" style={{ fontVariantNumeric: 'tabular-nums' }}>
                {verifiedTotal !== null ? `${verifiedTotal} verified` : 'Unavailable'}
              </span>
              <span className="text-[var(--muted)]">
                Active <code>measured_live</code> &amp; <code>sourced</code> runtime facts live in the canonical Fact Graph.
              </span>
            </div>
            <Link href="/facts" className="font-medium text-[var(--accent)] no-underline hover:underline">
              Browse all verified facts → /facts
            </Link>
          </section>

          <section aria-label="Distilled lessons" data-testid="memories-lessons" className="card flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">Distilled Run Lessons</h2>
              {view.runId && (
                <Link href={`/runs/${encodeURIComponent(view.runId)}`} className="text-[12.5px] font-medium text-[var(--accent)] no-underline hover:underline">
                  Open run {view.runId} →
                </Link>
              )}
            </div>

            {recentRuns.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5" data-testid="memories-recent-runs" role="group" aria-label="Recent runs">
                <span className="mr-1 text-[12px] text-[var(--muted)]">Recent runs:</span>
                {recentRuns.map((r) => {
                  const selected = view.runId === r.run_id
                  return (
                    <Link
                      key={r.run_id}
                      href={`/knowledge/memories?run=${encodeURIComponent(r.run_id)}`}
                      aria-current={selected ? 'true' : undefined}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] no-underline transition-colors ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]'
                      }`}
                    >
                      <code>{r.run_id}</code>
                      <RunPill status={r.status} />
                    </Link>
                  )
                })}
              </div>
            )}

            <form method="get" action="/knowledge/memories" className="flex flex-wrap items-center gap-2" aria-label="Read a run's lessons">
              <label className="sr-only" htmlFor="mem-run">Run id</label>
              <input id="mem-run" name="run" className="hub-studio-input min-w-0 flex-1" defaultValue={view.runId ?? ''} maxLength={128} placeholder="Select a recent run or enter a finished run id…" required />
              <button type="submit" className="btn">Read lessons</button>
            </form>

            {view.lessonsNote && <p className="m-0 text-[13px] text-[var(--muted)]" role="status">{view.lessonsNote}</p>}
            {view.lessons && view.lessons.length > 0 && (
              <ol className="m-0 flex flex-col gap-2.5 pl-5" data-testid="memories-lesson-list">
                {view.lessons.map((l) => (
                  <li key={l.lesson_id} className="rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3">
                    <div>
                      <strong>{l.kind}</strong> <span className="muted">when {l.trigger}</span>
                    </div>
                    <p className="m-0 mt-1 text-[13px] text-[var(--text)]">{l.guidance}</p>
                  </li>
                ))}
              </ol>
            )}
            {view.runId === null && !view.lessonsNote && (
              <p className="m-0 text-[13px] text-[var(--muted)]">
                Pick a recent run above or enter a finished run id to inspect its distilled lessons.
              </p>
            )}
          </section>
        </div>
      )}
    </>
  )
}
