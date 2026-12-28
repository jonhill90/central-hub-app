'use client'
import Link from 'next/link'
import { useMemo, useState } from 'react'
import type { RunSummary } from '@/lib/hub'
import type { GraphTopology } from '@/lib/loop-control'
import { loopBodies } from '@/lib/loop-graph-layout'
import { parseGraphsView, type GraphsView } from '@/lib/page-views'
import { LoopsExplorer } from './LoopsExplorer'
import { PageViewSwitcher, usePageView, type PageViewTab } from './PageViewSwitcher'
import { SpeedPipelineGraph } from './SpeedPipelineGraph'

export type DagFilter = 'all' | 'pure' | 'loops'
const DAG_FILTERS: readonly { id: DagFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'pure', label: 'Pure DAGs' },
  { id: 'loops', label: 'DAGs with bounded loops' },
]

/** A pure DAG has no retry loop; /loops lists the others by the same rule. */
export function filterDags<T extends GraphTopology>(graphs: readonly T[], filter: DagFilter): T[] {
  return graphs.filter((g) => filter === 'all' || (loopBodies(g).length > 0) === (filter === 'loops'))
}

/** A knowledge graph's size as the server read it, or why it could not. */
export type KnowledgeCount = { ok: true; text: string } | { ok: false; reason: string }

export function GraphsWorkspaceClient({ initialView = 'dags', initialDagFilter = 'all', graphs, source, note, initialGraph, runs, asOf, factGraph, vaultGraph }: {
  initialView?: GraphsView
  initialDagFilter?: DagFilter
  graphs: GraphTopology[]
  source: 'live' | 'bundled'
  note?: string | null
  initialGraph?: string | null
  runs?: RunSummary[] | null
  asOf?: string | null
  factGraph: KnowledgeCount
  vaultGraph: KnowledgeCount
}) {
  const [active, select] = usePageView<GraphsView>(initialView, parseGraphsView, 'dags')
  const [dagFilter, setDagFilter] = useState<DagFilter>(initialDagFilter)
  const shown = useMemo(() => filterDags(graphs, dagFilter), [graphs, dagFilter])
  const tabs: readonly PageViewTab<GraphsView>[] = useMemo(() => [
    { id: 'dags', label: 'Execution DAGs', badge: graphs.length },
    { id: 'speed', label: 'Pipeline Speed Graph' },
    { id: 'knowledge', label: 'Knowledge Graphs' },
  ], [graphs.length])
  const cards = [
    { href: '/facts', title: 'Fact Graph', about: 'Entities and facts with their trust grade and evidence.', count: factGraph },
    { href: '/notebook', title: '3D Vault Graph', about: "The notebook's notes and the links between them.", count: vaultGraph },
  ]

  return (
    <div className="hub-sf-fill" data-testid="graphs-workspace-views">
      <PageViewSwitcher tabs={tabs} active={active} onSelect={select} ariaLabel="Graphs views" idPrefix="graphs" testId="graphs-view-switcher" />
      {active === 'dags' ? (
        <div role="tabpanel" id="graphs-panel-dags" aria-labelledby="graphs-tab-dags" className="hub-sf-fill hub-sf-panel">
          <div className="lx-bar">
            <div className="lx-filters" role="group" aria-label="Filter by loops" data-testid="graphs-dag-filter">
              {DAG_FILTERS.map((f) => (
                <button key={f.id} type="button" className="lx-filter" data-dag-filter={f.id} aria-pressed={dagFilter === f.id} onClick={() => setDagFilter(f.id)}>{f.label} <b>{filterDags(graphs, f.id).length}</b></button>
              ))}
            </div>
            <p className="muted small">A pure DAG is acyclic. A retry edge is a bounded loop inside its graph; <Link href="/loops">Loops</Link> lists their limits.</p>
          </div>
          {shown.length === 0 && graphs.length > 0 ? (
            <p className="muted small">No topology matches this filter.</p>
          ) : (
            // Remounted per filter, so the picked graph is always one the filter lists.
            <LoopsExplorer key={dagFilter} graphs={shown} source={source} note={note} initial={initialGraph} runs={runs} asOf={asOf} />
          )}
        </div>
      ) : active === 'speed' ? (
        <div role="tabpanel" id="graphs-panel-speed" aria-labelledby="graphs-tab-speed" className="hub-sf-scroll">
          <SpeedPipelineGraph />
        </div>
      ) : (
        <div role="tabpanel" id="graphs-panel-knowledge" aria-labelledby="graphs-tab-knowledge" className="hub-sf-scroll">
          <div className="graphs-knowledge">
            {cards.map((c) => (
              <Link key={c.href} href={c.href} className="hub-card graphs-knowledge-card">
                <h3>{c.title}</h3>
                <p className="muted">{c.about}</p>
                <p data-testid={`graphs-count-${c.href.slice(1)}`}>{c.count.ok ? c.count.text : `Count unavailable: ${c.count.reason}`}</p>
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
