'use client'
// Spec 0055: /dictionary's browser side. The server sends the first page of 24 cards for the address's query; a change
// of source, category, search (debounced) or page asks GET /api/v1/dictionary for the next one, so the page never
// holds more than 24 cards and the 2,449 entries stay on the server. A search also shows the paper's own full-text
// index: every page of arXiv:2608.21156v2 each word is on.
// Spec 0098: opens entries in the shared centered <Modal>, adds a Tile <-> Animated Table View toggle with inline
// animated visuals, renders specific source citations, and keeps bottom pagination sticky and discoverable.
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { ChevronLeft, ChevronRight, FileText, LayoutGrid, Pause, Play, RotateCcw, Search, Table2 } from 'lucide-react'
import { FAMILY_LABELS, type VisualSpec } from '@/lib/dictionary-visual-engine'
import { formatSourceCitation, pageList, type DictCard, type DictResult, type DictSource } from '@/lib/dictionary-shared'
import { Modal } from '@/components/ui/Modal'
import { AnimatedTermVisual } from './AnimatedTermVisual'
import { FlowPacketBadge } from './FlowPacketBadge'

export interface DictionaryFacets { sources: Record<DictSource, number>; categories: { name: string; count: number }[] }
export interface DictionaryCounts { words: number; pdfTerms: number; vocab: number; total: number; arxiv: string; title: string; xr: number[] }
type ViewMode = 'grid' | 'table'

const fmt = (n: number) => n.toLocaleString('en-US')
const SOURCE_LABEL: Record<DictSource, string> = { all: 'All', words: 'Inbox Words', pdf: 'PDF Terms', xr: 'X-Research Motion' }

function href(r: Pick<DictResult, 'q' | 'source' | 'category' | 'page'>) {
  const p = new URLSearchParams()
  if (r.source !== 'all') p.set('source', r.source)
  if (r.category) p.set('category', r.category)
  if (r.q) p.set('q', r.q)
  if (r.page > 1) p.set('page', String(r.page))
  return p.size ? `/dictionary?${p}` : '/dictionary'
}

const specOf = (c: DictCard): VisualSpec => ({ family: c.family, seed: c.seed, term: c.term, category: c.category, num: c.num, definition: c.definition, aka: c.aka, visual: c.visual })
/** Spec 0060: whose picture a card shows: the owner's own notebook drawing (a paper term's borrowed from the word it
 *  matches), or a concept picture labelled from the entry. */
function VisualChip({ c }: { c: DictCard }) {
  if (!c.visual) return <span className="chip dv-vis dv-vis-concept" title="A concept picture labelled from this entry's meaning">concept</span>
  const from = c.visualFrom !== null ? ` · as #${c.visualFrom}` : ''
  return <span className="chip dv-vis dv-vis-bespoke" title="Drawn by the ported routine for this word">notebook{from}</span>
}

export function DictionaryCardView({ c, onOpen }: { c: DictCard; onOpen?: (c: DictCard) => void }) {
  const id = `dv-${c.key}`
  return (
    <article className={`card dv-card dv-src-${c.source}`} id={id} aria-labelledby={`${id}-h`}>
      <button type="button" className="dv-open" onClick={() => onOpen?.(c)} aria-label={`Open ${c.term}`}>
        <div className="dv-pic"><AnimatedTermVisual spec={specOf(c)} /></div>
        <div className="dv-body">
          <div className="dv-tags">
            {c.num !== null ? <span className="chip dv-num">#{c.num}</span> : <span className="chip dv-pdf">PDF</span>}
            <VisualChip c={c} />
            {!c.visual && <span className={`chip dv-fam dv-fam-${c.family}`}>{FAMILY_LABELS[c.family]}</span>}
          </div>
          <h2 id={`${id}-h`}>{c.term}</h2>
          {c.aka && <p className="small muted dv-aka">{c.aka}</p>}
          <p className="dv-def">{c.definition}</p>
          <p className="small muted dv-meta">{c.category}{c.pages.length ? <> · <span className="dv-pages">{pageList(c.pages, 6)}</span></> : null}</p>
        </div>
      </button>
    </article>
  )
}

function DictionaryTableView({ cards, onOpen }: { cards: readonly DictCard[]; onOpen: (c: DictCard) => void }) {
  return (
    <div className="dv-table-wrap card" role="region" aria-label="Dictionary table view">
      <table className="dv-table">
        <thead>
          <tr>
            <th scope="col">Visual</th>
            <th scope="col">Term &amp; Alias</th>
            <th scope="col">Domain Context</th>
            <th scope="col">Definition</th>
            <th scope="col">Source / Pages</th>
            <th scope="col"><span className="sr-only">Inspect</span></th>
          </tr>
        </thead>
        <tbody>
          {cards.map((c) => (
              <tr key={c.key} className={`dv-row dv-src-${c.source}`}>
                <td className="dv-td-vis">
                  <div className="dv-inline-vis">
                    <FlowPacketBadge family={c.family} label={FAMILY_LABELS[c.family]} />
                    <span className="small muted">{FAMILY_LABELS[c.family]}</span>
                  </div>
                </td>
                <td className="dv-td-term">
                  <div className="dv-row-title">
                    <button type="button" className="dv-row-link" onClick={() => onOpen(c)}>{c.term}</button>
                    {c.multiContext && <span className="chip dv-poly" title="Multiple meanings across domain contexts">multi-context</span>}
                  </div>
                  {c.aka && <div className="small muted">{c.aka}</div>}
                </td>
                <td className="dv-td-ctx">
                  <span className="chip">{c.category}</span>
                </td>
                <td className="dv-td-def"><p className="dv-row-def">{c.definition}</p></td>
                <td className="dv-td-src">
                  <div className="dv-tags">
                    {c.num !== null ? <span className="chip dv-num">#{c.num}</span> : <span className="chip dv-pdf">PDF</span>}
                    <VisualChip c={c} />
                  </div>
                  {c.pages.length > 0 && <div className="small muted dv-pages">{pageList(c.pages, 5)}</div>}
                </td>
                <td className="dv-td-act">
                  <button type="button" className="btn sm" onClick={() => onOpen(c)}>Open</button>
                </td>
              </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function DetailModal({ c, arxiv, onClose }: { c: DictCard; arxiv: string; onClose: () => void }) {
  const [paused, setPaused] = useState(false)
  const [scrub, setScrub] = useState(0.5)
  const scrubRef = useRef<number | null>(null)
  scrubRef.current = paused ? scrub : null
  const clock = useCallback(() => scrubRef.current, [])
  const hid = `dv-detail-${c.key}`
  return (
    <Modal
      titleId={hid}
      title={c.term}
      subtitle={`${c.num !== null ? `Inbox word #${c.num}` : `arXiv:${arxiv} term`} · ${c.category}`}
      onClose={onClose}
      size="lg"
      className="dv-modal"
      bodyClassName="dv-detail"
    >
      <div className="dv-preview"><AnimatedTermVisual spec={specOf(c)} clock={clock} frameKey={paused ? scrub : -1} /></div>
      <div className="dv-controls">
        <button type="button" className="btn sm" onClick={() => setPaused((p) => !p)} aria-pressed={paused}>
          {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />} {paused ? 'Play' : 'Pause'}
        </button>
        <label className="small muted">Scrub <input type="range" min={0} max={2} step={0.01} value={scrub} aria-label="Scrub the animation"
          onChange={(e) => { setScrub(Number(e.target.value)); setPaused(true) }} /></label>
        <FlowPacketBadge family={c.family} label={FAMILY_LABELS[c.family]} />
      </div>
      <div className="dv-tags">
        <VisualChip c={c} />
        <span className={`chip dv-fam dv-fam-${c.family}`}>{FAMILY_LABELS[c.family]}</span>
        {(c.visual || c.drawKey) && <span className="chip">draw {c.visual || c.drawKey}</span>}
        {c.frequency > 0 && <span className="chip">{c.frequency}× in the paper</span>}
      </div>
      {c.aka && <p className="muted"><strong>Also called:</strong> {c.aka}</p>}
      <h3>Definition</h3>
      <p>{c.definition}</p>
      {c.when && <><h3>When to use</h3><p>{c.when}</p></>}
      {c.context && <><h3>In the paper</h3><blockquote className="dv-quote">{c.context}</blockquote></>}
      {c.pages.length > 0 && <><h3>Pages in arXiv:{arxiv}</h3><p className="dv-cite">{pageList(c.pages, 64)}</p></>}
      <p className="small muted dv-source-cite">{formatSourceCitation(c, arxiv)}</p>
    </Modal>
  )
}

export function DictionaryExplorer({ initial, facets, counts }: { initial: DictResult; facets: DictionaryFacets; counts: DictionaryCounts }) {
  const [res, setRes] = useState<DictResult>(initial)
  const [cats, setCats] = useState(facets.categories)
  const [q, setQ] = useState(initial.q)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [open, setOpen] = useState<DictCard | null>(null)
  const [jump, setJump] = useState('')
  const [view, setView] = useState<ViewMode>('grid')
  const [fit, setFit] = useState<{ cols: number; rows: number; pageSize: number } | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const fitSizeRef = useRef<number>(initial.pageSize)
  const seq = useRef(0)
  const first = useRef(true)
  const skipDebounce = useRef(false)

  const load = useCallback(async (next: { q: string; source: DictSource; category: string; page: number; pageSize?: number }) => {
    const n = ++seq.current
    setBusy(true); setErr('')
    const ps = next.pageSize ?? fitSizeRef.current
    const p = new URLSearchParams({ q: next.q, source: next.source, category: next.category, page: String(next.page), pageSize: String(ps), facets: '1' })
    try {
      const r = await fetch(`/api/v1/dictionary?${p}`, { headers: { accept: 'application/json' } })
      if (!r.ok) throw new Error(`the dictionary answered ${r.status}`)
      const body = (await r.json()) as DictResult & { facets?: DictionaryFacets }
      if (n !== seq.current) return
      setRes(body)
      if (body.facets) setCats(body.facets.categories)
      window.history.replaceState(null, '', href(body))
    } catch (e) {
      if (n === seq.current) setErr(e instanceof Error ? e.message : 'the dictionary did not answer')
    } finally {
      if (n === seq.current) setBusy(false)
    }
  }, [])

  // Screenfit: measure the live stage viewport and size the page to fill it cleanly with zero scrollbar on desktop.
  useEffect(() => {
    const el = stageRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout> | null = null
    const measure = () => {
      if (window.innerWidth < 900 || window.innerHeight < 640) {
        setFit(null)
        return
      }
      const rect = el.getBoundingClientRect()
      if (rect.width < 200 || rect.height < 180) return
      const next = view === 'grid'
        ? (() => {
            const cols = Math.max(1, Math.floor((rect.width + 10) / 300))
            const rows = Math.max(1, Math.floor((rect.height + 10) / 255))
            return { cols, rows, pageSize: Math.min(48, Math.max(4, cols * rows)) }
          })()
        : (() => {
            const rows = Math.max(4, Math.floor((rect.height - 42) / 74))
            return { cols: 1, rows, pageSize: Math.min(48, rows) }
          })()
      setFit((prev) => (prev && prev.cols === next.cols && prev.rows === next.rows && prev.pageSize === next.pageSize ? prev : next))
      if (fitSizeRef.current !== next.pageSize) {
        fitSizeRef.current = next.pageSize
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          void load({ q: q.trim(), source: res.source, category: res.category, page: 1, pageSize: next.pageSize })
        }, 80)
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      if (timer) clearTimeout(timer)
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [view]) // eslint-disable-line react-hooks/exhaustive-deps

  // The search box, debounced: 180 ms after the last key.
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (skipDebounce.current) { skipDebounce.current = false; return }
    const t = setTimeout(() => { void load({ q: q.trim(), source: res.source, category: res.category, page: 1 }) }, 180)
    return () => clearTimeout(t)
  }, [q]) // eslint-disable-line react-hooks/exhaustive-deps

  const go = (patch: Partial<{ source: DictSource; category: string; page: number }>) =>
    void load({ q: q.trim(), source: patch.source ?? res.source, category: patch.category ?? res.category, page: patch.page ?? 1 })

  const hasFilters = Boolean(q.trim() || res.source !== 'all' || res.category)
  const resetFilters = () => {
    if (q !== '') skipDebounce.current = true
    setQ('')
    void load({ q: '', source: 'all', category: '', page: 1 })
  }

  const sources: DictSource[] = ['all', 'words', 'pdf', 'xr']
  const pill = (s: DictSource) => s === 'xr' ? `X-Research Motion (${counts.xr.length} · #${counts.xr[0]}–${counts.xr[counts.xr.length - 1]})` : `${SOURCE_LABEL[s]} (${fmt(facets.sources[s])})`
  const from = res.total ? (res.page - 1) * res.pageSize + 1 : 0, to = Math.min(res.total, res.page * res.pageSize)

  return (
    <div className="dv">
      <section className="dv-strip card" aria-label="Coverage">
        <div><strong className="dv-big">{fmt(counts.total)}</strong> <span>animated cards</span></div>
        <div><strong>{fmt(counts.words)}</strong> <span className="muted">inbox 00w-words</span></div>
        <div><strong>{fmt(counts.pdfTerms)}</strong> <span className="muted">arXiv:{counts.arxiv} PDF terms</span></div>
        <div><strong>{fmt(counts.vocab)}</strong> <span className="muted">searchable PDF vocabulary words with page locators</span></div>
      </section>

      <div className="dv-bar">
        <nav className="filter-pills dv-sources" aria-label="Source">
          {sources.map((s) => (
            <a key={s} className={`pill${res.source === s ? ' on' : ''}`} href={href({ q: res.q, source: s, category: '', page: 1 })} aria-current={res.source === s ? 'true' : undefined}
              onClick={(e) => { e.preventDefault(); go({ source: s, category: '' }) }}>{pill(s)}</a>
          ))}
        </nav>
        <form className="dv-find" role="search" action="/dictionary" onSubmit={(e) => { e.preventDefault(); void load({ q: q.trim(), source: res.source, category: res.category, page: 1 }) }}>
          <label className="dv-search">
            <Search size={14} aria-hidden="true" />
            <input type="search" name="q" value={q} maxLength={80} placeholder="Search terms, tags, categories, and visuals…" aria-label="Search the dictionary" onChange={(e) => setQ(e.target.value)} />
          </label>
          {res.source !== 'all' && <input type="hidden" name="source" value={res.source} />}
          <select name="category" aria-label="Category" value={res.category} onChange={(e) => go({ category: e.target.value })}>
            <option value="">All categories ({cats.length})</option>
            {cats.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.count})</option>)}
          </select>
          <div className="dv-view-toggle" role="group" aria-label="View mode">
            <button type="button" className={`btn sm${view === 'grid' ? ' on' : ''}`} aria-pressed={view === 'grid'} onClick={() => setView('grid')}>
              <LayoutGrid size={14} aria-hidden="true" /> Tiles
            </button>
            <button type="button" className={`btn sm${view === 'table' ? ' on' : ''}`} aria-pressed={view === 'table'} onClick={() => setView('table')}>
              <Table2 size={14} aria-hidden="true" /> Table
            </button>
          </div>
          {hasFilters && (
            <button type="button" className="btn sm" onClick={resetFilters}>
              <RotateCcw size={13} aria-hidden="true" /> Reset
            </button>
          )}
        </form>
      </div>

      {res.q && (
        <section className="dv-vocab card" aria-label="PDF full-text word index">
          <h2><FileText size={16} aria-hidden="true" /> PDF full-text word index · arXiv:{counts.arxiv}</h2>
          {res.vocab.hits.length ? (
            <ul className="dv-vocab-list">
              {res.vocab.hits.map((h) => (
                <li key={h.word}><code>{h.word}</code>{h.exact ? '' : <span className="muted small"> (starts with)</span>} <span className="muted">· {h.pages.length} page{h.pages.length === 1 ? '' : 's'}:</span> <span className="dv-pages">{pageList(h.pages, 40)}</span></li>
              ))}
            </ul>
          ) : <p className="muted">No word of “{res.q}” is in the paper’s {fmt(counts.vocab)}-word index.</p>}
          {res.vocab.together.length > 0 && <p className="small">All of these words together: <span className="dv-pages">{pageList(res.vocab.together, 40)}</span></p>}
        </section>
      )}

      <p className="small muted dv-count" aria-live="polite">
        {busy ? 'Loading… ' : ''}{res.total ? `${fmt(from)}–${fmt(to)} of ${fmt(res.total)} cards` : 'No card matches.'}{res.category ? ` in “${res.category}”` : ''}{err ? ` · ${err}` : ''}
      </p>

      <div className="dv-stage" ref={stageRef}>
        {res.cards.length > 0 ? (
          view === 'grid'
            ? (
              <div
                className="dv-grid"
                style={fit ? ({ '--dv-cols': fit.cols, '--dv-rows': fit.rows } as CSSProperties) : undefined}
              >
                {(fit ? res.cards.slice(0, fit.pageSize) : res.cards).map((c) => <DictionaryCardView key={c.key} c={c} onOpen={setOpen} />)}
              </div>
            )
            : <DictionaryTableView cards={fit ? res.cards.slice(0, fit.pageSize) : res.cards} onOpen={setOpen} />
        ) : (
          <div className="card dv-empty"><p>No card matches “{res.q}”{res.category ? ` in ${res.category}` : ''}. Try another word, or All.</p></div>
        )}
      </div>

      <nav className="dv-pager" aria-label="Pages">
        <a className={`btn sm${res.page <= 1 ? ' disabled' : ''}`} aria-disabled={res.page <= 1} href={href({ ...res, page: Math.max(1, res.page - 1) })}
          onClick={(e) => { e.preventDefault(); if (res.page > 1) go({ page: res.page - 1 }) }}><ChevronLeft size={14} aria-hidden="true" /> Previous</a>
        <span className="small">Page {res.page} of {res.pages}</span>
        <a className={`btn sm${res.page >= res.pages ? ' disabled' : ''}`} aria-disabled={res.page >= res.pages} href={href({ ...res, page: Math.min(res.pages, res.page + 1) })}
          onClick={(e) => { e.preventDefault(); if (res.page < res.pages) go({ page: res.page + 1 }) }}>Next <ChevronRight size={14} aria-hidden="true" /></a>
        <form className="dv-jump" onSubmit={(e) => { e.preventDefault(); const n = Math.floor(Number(jump)); if (n >= 1) go({ page: Math.min(res.pages, n) }) }}>
          <label className="small muted">Jump to page <input type="number" min={1} max={res.pages} value={jump} onChange={(e) => setJump(e.target.value)} aria-label="Page number" /></label>
          <button type="submit" className="btn sm">Go</button>
        </form>
      </nav>

      {open && <DetailModal c={open} arxiv={counts.arxiv} onClose={() => setOpen(null)} />}
    </div>
  )
}
