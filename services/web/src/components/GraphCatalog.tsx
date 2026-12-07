'use client'
// /loops' Loop Definitions (specs 0047, 0048 and 0049): every loop definition loop-engine can start, from the GET /graphs
// the page made already (an admin's start form, or the graph view), each linking to its drawing. A loop definition is one
// bounded state machine a single controller runs, written down as a graph file; it is not the Knowledge Graph of facts
// (/facts) or the Coordination Graph of agents (/agents), and the heading says so. The seven operational loops (Central
// Hub's own, operational-graphs.ts) carry their badge, and the pills show all, the operational or the delivery loops.
// The filter is the browser's own state; no call of its own. Spec 0053: every visitor sees it, the bundled graphs when
// loop-engine's own list cannot be read, and its head says which list it is.
import { useState } from 'react'
import Link from 'next/link'
import { Workflow } from 'lucide-react'
import type { GraphEntry } from '@/lib/loop-control'
import { CATALOG_FILTERS, CATALOG_FILTER_LABELS, OPERATIONAL_GRAPHS, filterGraphs, isOperational, type CatalogFilter } from '@/lib/operational-graphs'

export function GraphCatalog({ graphs, source = 'live' }: { graphs: GraphEntry[]; source?: 'live' | 'bundled' }) {
  const [filter, setFilter] = useState<CatalogFilter>('all')
  const valid = graphs.filter((g) => g.valid)
  if (!valid.length) return null
  const shown = filterGraphs(valid, filter)
  return (
    <section className="gc-panel" aria-labelledby="gc-title">
      <div className="gc-head">
        <h2 id="gc-title"><Workflow size={18} aria-hidden="true" /> Loop Definitions ({valid.length})</h2>
        {source === 'bundled' && <span className="pill" title="loop-engine's own list cannot be read here">bundled with this build</span>}
        <div className="gc-pills" role="group" aria-label="Show loop definitions">
          {CATALOG_FILTERS.map((f) => (
            <button key={f} type="button" className="gc-pill" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {CATALOG_FILTER_LABELS[f]} <b>{filterGraphs(valid, f).length}</b>
            </button>
          ))}
        </div>
      </div>
      <p className="gc-note muted">Each is one bounded loop a run follows, drawn as a graph of steps. Not the <Link href="/facts">Knowledge Graph</Link> of facts, nor the <Link href="/agents?view=graph">Coordination Graph</Link> of agents.</p>
      <ul className="gc-list">
        {shown.map((g) => (
          <li key={g.name} className={isOperational(g.name) ? 'gc-op' : undefined}>
            {/* Spec 0064: the card's semantic hook for the real-data gate (on the link: tests/spec0048 reads the bare <li>). */}
            <Link href={`/runs?view=graph&graph=${encodeURIComponent(g.name)}`} title={g.description} data-testid="loop-definition-card" data-loop-graph={g.id ?? g.name}>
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
