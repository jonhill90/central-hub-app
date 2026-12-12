import { cookies } from 'next/headers'
import Link from 'next/link'
import { Sparkles } from 'lucide-react'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { configured } from '@/lib/loop-control'
import { loadMemoriesView } from '@/lib/knowledge-control'
import { KnowledgeDegraded } from '@/components/KnowledgeParts'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>

// IA v3 Knowledge drawer: Memories. Verified runtime facts (measured live or sourced, still active) and, for a run id,
// that run's distilled lessons. With loop control off or signed out it shows the not-connected state and no record.
export default async function MemoriesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  const raw = sp.run
  const run = Array.isArray(raw) ? raw[0] : raw
  const jar = configured() ? await cookies() : null
  const view = await loadMemoriesView(run, () => jar?.get(SESSION_COOKIE)?.value)

  return (
    <>
      <div className="wb-page-head">
        <h1><Sparkles size={24} aria-hidden="true" /> Memories &amp; Distilled Lessons</h1>
        <p className="muted">Verified runtime facts, and the lessons a finished run left behind.</p>
      </div>
      {view.state === 'off' || view.state === 'signed_out' ? (
        <KnowledgeDegraded state={view.state} />
      ) : (
        <>
          {view.state === 'error' && <KnowledgeDegraded state="error" note={view.note} />}
          {view.facts && (
            <section aria-label="Verified facts" data-testid="memories-facts">
              <h2>Verified facts</h2>
              {view.facts.length === 0 ? (
                <p className="muted">No verified fact is stored yet.</p>
              ) : (
                <ul className="m-0 flex flex-col gap-3 pl-5">
                  {view.facts.map((f) => (
                    <li key={f.fact_id}>
                      <strong>{f.subject}</strong> <span className="muted">{f.predicate}</span> {f.object}
                      <br />
                      <span className="muted">{f.trust_grade} · {f.evidence_ref}</span>
                    </li>
                  ))}
                </ul>
              )}
              {view.factsTotal ? <p className="muted">{view.factsTotal} more in <Link href="/facts">Fact Graph</Link>.</p> : null}
            </section>
          )}
          <section aria-label="Distilled lessons" data-testid="memories-lessons">
            <h2>Distilled lessons</h2>
            <form method="get" action="/knowledge/memories" className="my-3 flex flex-wrap items-center gap-2" aria-label="Read a run's lessons">
              <label className="sr-only" htmlFor="mem-run">Run id</label>
              <input id="mem-run" name="run" className="hub-studio-input min-w-0 flex-1" defaultValue={view.runId ?? ''} maxLength={128} placeholder="Run id" required />
              <button type="submit" className="btn">Read lessons</button>
            </form>
            {view.lessonsNote && <p className="muted" role="status">{view.lessonsNote}</p>}
            {view.lessons && view.lessons.length > 0 && (
              <ol className="m-0 flex flex-col gap-3 pl-5" data-testid="memories-lesson-list">
                {view.lessons.map((l) => (
                  <li key={l.lesson_id}>
                    <strong>{l.kind}</strong> <span className="muted">when {l.trigger}</span>
                    <br />
                    {l.guidance}
                  </li>
                ))}
              </ol>
            )}
            {view.runId === null && !view.lessonsNote && <p className="muted">Give a finished run id to read its lessons.</p>}
          </section>
        </>
      )}
    </>
  )
}
