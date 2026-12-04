'use client'
// /harness' search and filter (spec 0030): one box and five filters over the items the page built on the server. With
// no script every item shows, grouped by kind.
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { Bot, Boxes, Cable, Network, Search, Workflow } from 'lucide-react'
import { HARNESS_FILTERS, filterHarness, harnessCounts, type HarnessFilter, type HarnessItem, type HarnessKind } from '@/lib/harness-catalog'

const KIND_LABELS: Record<HarnessKind, string> = { graph: 'Loop graphs', endpoint: 'Hub API endpoints', seam: 'Runtime seams', agent: 'Agents', room: 'Areas and rooms' }
const KIND_ICONS: Record<HarnessKind, typeof Bot> = { graph: Workflow, endpoint: Network, seam: Cable, agent: Bot, room: Boxes }
const ORDER: HarnessKind[] = ['graph', 'endpoint', 'seam', 'agent', 'room']

export function HarnessCatalogClient({ items, graphsNote }: { items: HarnessItem[]; graphsNote: string | null }) {
  const [filter, setFilter] = useState<HarnessFilter>('all')
  const [q, setQ] = useState('')
  const counts = useMemo(() => harnessCounts(items), [items])
  const shown = filterHarness(items, filter, q)
  return (
    <>
      <div className="harness-bar">
        <label className="harness-search"><Search size={16} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search graphs, endpoints, agents, rooms…" aria-label="Search the harness" /></label>
        <div className="sorter-buttons" role="group" aria-label="Show one kind">
          {HARNESS_FILTERS.map((f) => <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label} <strong>{counts[f.id]}</strong></button>)}
        </div>
      </div>
      {ORDER.map((k) => {
        const mine = shown.filter((x) => x.kind === k)
        const Icon = KIND_ICONS[k]
        const inFilter = (HARNESS_FILTERS.find((f) => f.id === filter)!.kinds as readonly HarnessKind[]).includes(k)
        if (!inFilter) return null
        if (k === 'graph' && graphsNote && !q) return (
          <section key={k} className="harness-group" aria-label={KIND_LABELS[k]}>
            <h2><Icon size={20} aria-hidden="true" /> {KIND_LABELS[k]}</h2>
            <p className="needs"><strong>Loop control off / not connected.</strong> {graphsNote}</p>
          </section>
        )
        if (!mine.length) return q ? null : (
          <section key={k} className="harness-group" aria-label={KIND_LABELS[k]}>
            <h2><Icon size={20} aria-hidden="true" /> {KIND_LABELS[k]}</h2>
            <p className="muted">None to show.</p>
          </section>
        )
        return (
          <section key={k} className="harness-group" aria-label={KIND_LABELS[k]}>
            <h2><Icon size={20} aria-hidden="true" /> {KIND_LABELS[k]} <span className="muted small">{mine.length}</span></h2>
            <div className={k === 'endpoint' ? 'harness-list' : 'harness-grid'}>
              {mine.map((x) => (
                <article key={x.id} className={`card harness-item h-${x.kind}`}>
                  <div className="h-top">
                    {x.kind === 'endpoint' ? <code className="h-title">{x.title}</code> : <strong className="h-title">{x.title}</strong>}
                    <span className="h-badges">{x.badges.map((b, i) => <span key={i} className={`badge h-${b.tone}`}>{b.text}</span>)}</span>
                  </div>
                  <p className="small">{x.summary}</p>
                  {x.href && <Link className="h-link" href={x.href}>{x.hrefLabel}</Link>}
                </article>
              ))}
            </div>
          </section>
        )
      })}
      {q && !shown.length && <p className="needs">Nothing matches “{q}”.</p>}
    </>
  )
}
