'use client'
// /dictionary's cards (spec 0050): search and the category pills filter the entries in the browser; each card draws its
// picture (VisualDiagramSvg), its plain definition, a "Not to be confused with" box and a link to where it lives in the
// hub. The filter is kept in the address (?category=, ?q=) so a link opens the same cards.
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { ArrowRight, Search } from 'lucide-react'
import { DICTIONARY_CATEGORIES, filterDictionary, type DictionaryCategory, type DictionaryEntry } from '@/lib/visual-dictionary'
import { VisualDiagramSvg } from './VisualDiagramSvg'

const CAT_LABEL = Object.fromEntries(DICTIONARY_CATEGORIES.map((c) => [c.id, c.label])) as Record<DictionaryCategory | 'all', string>

function keep(category: string, q: string) {
  if (typeof window === 'undefined') return
  const p = new URLSearchParams()
  if (category !== 'all') p.set('category', category)
  if (q.trim()) p.set('q', q.trim())
  window.history.replaceState(null, '', p.size ? `/dictionary?${p}` : '/dictionary')
}

export function DictionaryCard({ e }: { e: DictionaryEntry }) {
  return (
    <article className={`card vd-card vd-cat-${e.category}`} id={e.id} aria-labelledby={`${e.id}-h`}>
      <div className="vd-pic"><VisualDiagramSvg kind={e.diagram} label={`Diagram: ${e.term}`} /></div>
      <div className="vd-body">
        <div className="vd-tags">
          <span className="chip">{CAT_LABEL[e.category]}</span>
          {e.sixGraphs && <span className="chip vd-six">Six graph types</span>}
          <span className={`chip vd-status vd-s-${e.status.replace(' ', '-')}`} title={e.statusNote}>{e.status}</span>
        </div>
        <h2 id={`${e.id}-h`}>{e.term}</h2>
        <p className="vd-formula"><code>{e.formula}</code></p>
        <p>{e.definition}</p>
        <aside className="vd-contrast" aria-label={`Not to be confused with ${e.notToBeConfusedWith.term}`}>
          <strong>Not to be confused with {e.notToBeConfusedWith.term}.</strong> {e.notToBeConfusedWith.why}
        </aside>
        <p className="small muted vd-status-note">In the hub: {e.statusNote}{e.paper ? <> · <span className="vd-paper">{e.paper}</span></> : null}</p>
        <Link className="btn sm vd-open" href={e.hub.href}>Open in Hub <ArrowRight size={14} aria-hidden="true" /><span className="sr-only">: {e.hub.label}</span></Link>
        <span className="muted small vd-where">{e.hub.label}</span>
      </div>
    </article>
  )
}

export function VisualDictionaryClient({ entries, initialCategory = 'all', initialQuery = '' }: { entries: readonly DictionaryEntry[]; initialCategory?: DictionaryCategory | 'all'; initialQuery?: string }) {
  const [category, setCategory] = useState<DictionaryCategory | 'all'>(initialCategory)
  const [q, setQ] = useState(initialQuery)
  const shown = useMemo(() => filterDictionary(entries, category, q), [entries, category, q])
  const count = (c: DictionaryCategory | 'all') => (c === 'all' ? entries.length : entries.filter((e) => e.category === c).length)
  return (
    <section className="vd" aria-label="Visual dictionary">
      <div className="vd-bar">
        <label className="lkg-search vd-search"><Search size={14} aria-hidden="true" /><span className="sr-only">Search the dictionary</span>
          <input type="search" value={q} maxLength={80} placeholder="Search terms: loop, graph, box, vault…" onChange={(ev) => { setQ(ev.target.value); keep(category, ev.target.value) }} /></label>
        <div className="sorter-buttons vd-cats" role="group" aria-label="Category">
          {DICTIONARY_CATEGORIES.map((c) => (
            <button key={c.id} type="button" aria-pressed={category === c.id} onClick={() => { setCategory(c.id); keep(c.id, q) }}>{c.label} <strong>{count(c.id)}</strong></button>
          ))}
        </div>
      </div>
      <p className="muted small vd-rule"><span aria-hidden="true">↻</span> always means a Loop or a Run · a network of circles always means a Graph of many things · a DAG of cards always means the Task Graph.</p>
      {shown.length ? <div className="vd-grid">{shown.map((e) => <DictionaryCard key={e.id} e={e} />)}</div>
        : <p className="needs">No term matches {q ? <>&ldquo;{q}&rdquo;</> : 'this filter'}{category !== 'all' ? ` in ${CAT_LABEL[category]}` : ''}.</p>}
    </section>
  )
}
