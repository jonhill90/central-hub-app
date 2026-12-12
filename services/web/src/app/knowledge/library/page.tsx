import { cookies } from 'next/headers'
import { Database, Search } from 'lucide-react'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { configured } from '@/lib/loop-control'
import { LIBRARY_QUERY_MAX, loadLibraryView } from '@/lib/knowledge-control'
import { KnowledgeDegraded } from '@/components/KnowledgeParts'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>

// IA v3 Knowledge drawer: Library & Context. Reads loop-engine's hybrid search over the stored corpus for one asked query;
// with loop control off or signed out it shows the not-connected state and no record. Nothing is searched on page load.
export default async function LibraryPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  const raw = sp.q
  const q = Array.isArray(raw) ? raw[0] : raw
  const jar = configured() ? await cookies() : null
  const view = await loadLibraryView(q, () => jar?.get(SESSION_COOKIE)?.value)

  return (
    <>
      <div className="wb-page-head">
        <h1><Database size={24} aria-hidden="true" /> Library &amp; Context</h1>
        <p className="muted">Search the stored corpus the agents retrieve from. Each hit names its source.</p>
      </div>
      {view.state !== 'on' ? (
        <KnowledgeDegraded state={view.state} note={view.note} />
      ) : (
        <>
          <form method="get" action="/knowledge/library" role="search" className="my-3 flex flex-wrap items-center gap-2" aria-label="Search the library">
            <label className="sr-only" htmlFor="lib-q">Query</label>
            <input id="lib-q" name="q" type="search" className="hub-studio-input min-w-0 flex-1" defaultValue={view.query ?? ''} maxLength={LIBRARY_QUERY_MAX} placeholder="Search the corpus" required />
            <button type="submit" className="btn primary"><Search size={14} aria-hidden="true" /> Search</button>
          </form>
          {view.note && <p className="needs" role="status">{view.note}</p>}
          {view.query === null && !view.note && <p className="muted" data-testid="library-idle">No search yet. The corpus size is not reported by loop-engine, so none is shown.</p>}
          {view.hits && view.hits.length === 0 && <p className="muted" data-testid="library-none">No hit for this query.</p>}
          {view.hits && view.hits.length > 0 && (
            <>
              <p className="muted" data-testid="library-count">
                {view.hits.length} {view.hits.length === 1 ? 'hit' : 'hits'} · {view.vectorSearchOk ? 'vector and keyword search' : 'keyword search only'}
              </p>
              <ol className="m-0 flex flex-col gap-3 pl-5" data-testid="library-hits">
                {view.hits.map((h) => (
                  <li key={`${h.source_ref}#${h.chunk_index}`}>
                    <strong>{h.source_ref}</strong> <span className="muted">chunk {h.chunk_index} · score {h.score.toFixed(3)}</span>
                    <br />
                    <span>{h.snippet}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </>
      )}
    </>
  )
}
