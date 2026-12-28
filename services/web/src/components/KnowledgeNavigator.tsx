'use client'
// Spec 0134: find a note by category, words or tag, then act on it. Every count and note comes from
// /api/v1/notebook/browse; with no notebook it says why and shows nothing.
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  browseParams, categoryLabel, KNOWLEDGE_CATEGORIES, type BrowseItem, type BrowseResult,
} from '@/lib/knowledge-taxonomy'

export type KnowledgeNavigatorProps =
  | { connected: false; reason: string }
  | { connected: true; initial?: BrowseResult }

interface Filters { category: string; query: string; tag: string }
const NO_FILTERS: Filters = { category: 'all', query: '', tag: '' }
const DEBOUNCE_MS = 200

export function noteActions(n: Pick<BrowseItem, 'path' | 'title'>): { open: string; study: string; ask: string } {
  return {
    open: `/notebook/${n.path.split('/').map(encodeURIComponent).join('/')}`,
    study: `/learn?topic=${encodeURIComponent(n.title)}`,
    ask: `/chat?q=${encodeURIComponent(`Summarize and connect key insights from: ${n.title} (${n.path})`)}`,
  }
}

const CROSS_LINKS = [
  { href: '/notebook', label: '3D Vault Graph' },
  { href: '/facts', label: 'Fact Graph' },
  { href: '/knowledge/memories', label: 'Memories' },
  { href: '/learn', label: 'Brain Training' },
]

function Disconnected({ reason }: { reason: string }) {
  return (
    <section className="needs" data-testid="navigator-disconnected" aria-label="Connection status">
      <strong>Not connected.</strong> {reason}. No notes are listed. <Link href="/connect">Open Connect</Link>
    </section>
  )
}

export function KnowledgeNavigator(props: KnowledgeNavigatorProps) {
  if (!props.connected) return <Disconnected reason={props.reason} />
  return <Navigator initial={props.initial} />
}

function Navigator({ initial }: { initial?: BrowseResult }) {
  const [input, setInput] = useState('')
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const [data, setData] = useState<BrowseResult | null>(initial ?? null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [closed, setClosed] = useState<string | null>(null)
  // Only the newest request may write: an older, slower answer is dropped.
  const seq = useRef(0)
  // The request in flight, aborted once it is superseded or the page is left.
  const inFlight = useRef<AbortController | null>(null)
  const shown = useRef<Filters | null>(initial ? NO_FILTERS : null)

  function supersede() {
    inFlight.current?.abort()
    inFlight.current = null
    return ++seq.current
  }

  async function load(f: Filters, offset: number) {
    const mine = supersede()
    const controller = new AbortController()
    inFlight.current = controller
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/v1/notebook/browse?' + browseParams({ ...f, offset }), { cache: 'no-store', signal: controller.signal })
      const body = await res.json().catch(() => null)
      if (mine !== seq.current) return
      if (res.status === 503) { setClosed(body?.error ?? 'the notebook is not connected'); return }
      if (!res.ok || !body) throw new Error(body?.error ?? `HTTP ${res.status}`)
      const next = body as BrowseResult
      shown.current = f
      setData((prev) => (offset && prev ? { ...next, items: [...prev.items, ...next.items] } : next))
    } catch (e) {
      if (mine !== seq.current) return
      // A failed "load more" keeps the notes; a failed filter change must not show the old filter's notes.
      if (!offset) { setData(null); shown.current = null }
      setError(e instanceof Error ? e.message : 'the notebook cannot be read')
    } finally {
      if (mine === seq.current) setLoading(false)
    }
  }

  useEffect(() => () => { supersede() }, [])

  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.query === input.trim() ? f : { ...f, query: input.trim() })), DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [input])

  useEffect(() => {
    const s = shown.current
    if (s && s.category === filters.category && s.query === filters.query && s.tag === filters.tag) {
      // Back on the filters already shown: drop whatever is still in flight.
      supersede()
      setLoading(false)
      return
    }
    void load(filters, 0)
  }, [filters])

  if (closed) return <Disconnected reason={closed} />

  const filtered = filters.category !== 'all' || filters.query !== '' || filters.tag !== '' || input !== ''
  const all = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : null
  const pills = [{ id: 'all', label: 'All', count: all }, ...KNOWLEDGE_CATEGORIES.map((c) => ({ id: c.id, label: c.label, count: data ? data.counts[c.id] : null }))]
  const clear = () => { setInput(''); setFilters(NO_FILTERS) }
  const pickTag = (tag: string) => setFilters((f) => ({ ...f, query: input.trim(), tag: f.tag === tag ? '' : tag }))
  const tagChips = data ? [...data.topTags.map((t) => t.tag)] : []
  if (filters.tag && !tagChips.includes(filters.tag)) tagChips.unshift(filters.tag)

  return (
    <div className="flex flex-col gap-3" data-testid="knowledge-navigator" aria-busy={loading}>
      <nav className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]" aria-label="Related views">
        {CROSS_LINKS.map((l) => <Link key={l.href} href={l.href} prefetch={false}>{l.label}</Link>)}
      </nav>

      <div className="flex flex-wrap items-center gap-2" role="search">
        <label className="sr-only" htmlFor="kn-q">Search notes</label>
        <input id="kn-q" type="search" className="hub-studio-input min-w-0 flex-1" value={input} maxLength={200}
          onChange={(e) => setInput(e.target.value)} placeholder="Search by title, tag, description or path" />
        {filtered && <button type="button" onClick={clear} data-testid="navigator-clear">Clear filters</button>}
      </div>

      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Categories">
        {pills.map((p) => (
          <button key={p.id} type="button" data-category={p.id} aria-pressed={filters.category === p.id}
            className={`cx-view-tab${filters.category === p.id ? ' on' : ''}`}
            onClick={() => setFilters((f) => ({ ...f, query: input.trim(), category: p.id }))}>
            <span>{p.label}</span>
            {p.count !== null && <span className="cx-view-badge">{p.count.toLocaleString('en-US')}</span>}
          </button>
        ))}
      </div>

      {tagChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Common tags">
          {tagChips.map((t) => (
            <button key={t} type="button" data-tag={t} aria-pressed={filters.tag === t}
              className={`cx-view-tab${filters.tag === t ? ' on' : ''}`} onClick={() => pickTag(t)}>#{t}</button>
          ))}
        </div>
      )}

      {error && <p className="needs" role="alert">The notes could not be read: {error}</p>}
      {!data && loading && <p className="muted" role="status">Reading the notebook…</p>}

      {data && (
        <>
          <p className="muted m-0" role="status" data-testid="navigator-count">
            Showing {data.items.length.toLocaleString('en-US')} of {data.matched.toLocaleString('en-US')} matching notes · {data.total.toLocaleString('en-US')} in the notebook
          </p>
          {data.matched === 0 && <p className="muted" data-testid="navigator-none">{data.total === 0 ? 'The notebook holds no notes.' : 'No note matches these filters.'}</p>}
          <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] items-start gap-3 p-0" data-testid="navigator-notes">
            {data.items.map((n) => {
              const a = noteActions(n)
              return (
                <li key={n.path} className="hub-card flex min-w-0 flex-col gap-2 p-3.5 [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <strong className="min-w-0 text-[14px]">{n.title}</strong>
                    <span className="chip">{categoryLabel(n.category)}</span>
                  </div>
                  {n.description && <span className="line-clamp-3 text-[13px]">{n.description}</span>}
                  {n.tags.length > 0 && <span className="muted text-[12px]">{n.tags.map((t) => `#${t}`).join(' ')}</span>}
                  <code className="muted text-[11.5px]">{n.path}</code>
                  <span className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] font-medium">
                    <Link href={a.open} prefetch={false}>Open Note</Link>
                    <Link href={a.study} prefetch={false}>Study in Brain Training</Link>
                    <Link href={a.ask} prefetch={false}>Ask in Chat</Link>
                  </span>
                </li>
              )
            })}
          </ul>
          {data.hasMore && (
            <button type="button" className="self-start" disabled={loading} data-testid="navigator-more"
              onClick={() => void load(filters, data.items.length)}>
              {loading ? 'Loading…' : 'Load more'}
            </button>
          )}
        </>
      )}
    </div>
  )
}
