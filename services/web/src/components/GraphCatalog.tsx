'use client'
// /loops' graph catalog (specs 0047 and 0048): every graph loop-engine can start, from the GET /graphs the page made
// already (an admin's start form, or the graph view), each linking to its drawing. The seven operational graphs of
// arXiv:2608.21156v2 carry their badge, and the pills above the list show all, the operational or the delivery graphs.
// The filter is the browser's own state; no call of its own.
import { useState } from 'react'
import Link from 'next/link'
import { Workflow } from 'lucide-react'
import type { GraphEntry } from '@/lib/loop-control'
import { CATALOG_FILTERS, CATALOG_FILTER_LABELS, OPERATIONAL_GRAPHS, filterGraphs, isOperational, type CatalogFilter } from '@/lib/operational-graphs'

export function GraphCatalog({ graphs }: { graphs: GraphEntry[] }) {
  const [filter, setFilter] = useState<CatalogFilter>('all')
  const valid = graphs.filter((g) => g.valid)
  if (!valid.length) return null
  const shown = filterGraphs(valid, filter)
  return (
    <section className="gc-panel" aria-labelledby="gc-title">
      <div className="gc-head">
        <h2 id="gc-title"><Workflow size={18} aria-hidden="true" /> Graph catalog <span className="wb-count">{valid.length}</span></h2>
        <div className="gc-pills" role="group" aria-label="Show graphs">
          {CATALOG_FILTERS.map((f) => (
            <button key={f} type="button" className="gc-pill" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {CATALOG_FILTER_LABELS[f]} <b>{filterGraphs(valid, f).length}</b>
            </button>
          ))}
        </div>
      </div>
      <ul className="gc-list">
        {shown.map((g) => (
          <li key={g.name} className={isOperational(g.name) ? 'gc-op' : undefined}>
            <Link href={`/runs?view=graph&graph=${encodeURIComponent(g.name)}`} title={g.description}>
              <b>{g.id ?? g.name}</b>
              <small className="muted">{g.node_count ?? '?'} nodes{g.max_rounds ? ` · ≤${g.max_rounds} rounds` : ''}</small>
              {isOperational(g.name) && <span className="gc-tag">{OPERATIONAL_GRAPHS[g.name]}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
