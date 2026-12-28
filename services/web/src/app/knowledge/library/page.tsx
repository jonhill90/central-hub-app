import { cookies } from 'next/headers'
import Link from 'next/link'
import { Database, Search } from 'lucide-react'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { configured } from '@/lib/loop-control'
import { LIBRARY_QUERY_MAX, loadLibraryView } from '@/lib/knowledge-control'
import { loadNavigatorView } from '@/lib/knowledge-view'
import { KnowledgeDegraded } from '@/components/KnowledgeParts'
import { KnowledgeNavigator } from '@/components/KnowledgeNavigator'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>

const MODES = [
  { id: 'vault', label: 'Vault Taxonomy Navigator', href: '/knowledge/library?mode=vault' },
  { id: 'rag', label: 'Hybrid RAG Search', href: '/knowledge/library' },
]

// IA v3 Knowledge drawer: Library & Context. Two modes, as links. Hybrid RAG Search (the default, and any ?q=) reads
// loop-engine's hybrid search over the stored corpus for one asked query; with loop control off or signed out it shows
// the not-connected state and no record. Nothing is searched on page load. The vault mode (spec 0134) reads the notebook.
export default async function LibraryPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  const raw = sp.q
  const q = Array.isArray(raw) ? raw[0] : raw
  const mode = sp.mode === 'vault' && q === undefined ? 'vault' : 'rag'
  const head = (
    <>
      <div className="wb-page-head">
        <h1><Database size={24} aria-hidden="true" /> Library &amp; Context</h1>
        <p className="muted">{mode === 'vault' ? "Browse the notebook's markdown notes by category, words and tag." : 'Search the stored corpus the agents retrieve from. Each hit names its source.'}</p>
      </div>
      <nav className="cx-views" aria-label="Library modes">
        {MODES.map((m) => (
          <Link key={m.id} href={m.href} className={`cx-view-tab no-underline${m.id === mode ? ' on' : ''}`} aria-current={m.id === mode ? 'page' : undefined}>{m.label}</Link>
        ))}
      </nav>
    </>
  )
  if (mode === 'vault') {
    const vault = await loadNavigatorView()
    return (<>{head}<div className="mt-3"><KnowledgeNavigator {...vault} /></div></>)
  }
  const jar = configured() ? await cookies() : null
  const view = await loadLibraryView(q, () => jar?.get(SESSION_COOKIE)?.value)

  return (
    <>
      {head}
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
