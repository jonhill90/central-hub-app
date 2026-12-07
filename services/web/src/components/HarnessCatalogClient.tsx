'use client'
// /harness' search and filter (spec 0030): one box and five filters over the items the page built on the server. With
// no script every item shows, grouped by kind. Spec 0053: the graphs' group is the page's gallery of loop graphs, each
// with its picture, until a search narrows it to cards; a kind with nothing in it says why, with a picture. Spec 0054:
// above them, the Harness Flow Atlas: the hub core and its parts, live, a click on one filtering the catalog. Spec 0062:
// between them, the loop lab (components/harness/), its orrery brushed by this filter and search.
import Link from 'next/link'
import { useMemo, useState, type ReactNode } from 'react'
import { Bot, Boxes, Cable, Network, Search, Workflow } from 'lucide-react'
import { EmptyStateVisual } from './EmptyStateVisual'
import { HARNESS_FILTERS, filterHarness, harnessCounts, type HarnessFilter, type HarnessItem, type HarnessKind } from '@/lib/harness-catalog'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import { HarnessFlowAtlas, type AtlasSpoke } from './interactions/HarnessFlowAtlas'
import { useHubActivityStream } from './useHubActivityStream'
import { HarnessLoopLab, type LoopLabData } from './harness/HarnessLoopLab'

const KIND_LABELS: Record<HarnessKind, string> = { graph: 'Loop graphs', endpoint: 'Hub API endpoints', seam: 'Runtime seams', agent: 'Agents', room: 'Areas and rooms' }
const KIND_ICONS: Record<HarnessKind, typeof Bot> = { graph: Workflow, endpoint: Network, seam: Cable, agent: Bot, room: Boxes }
const ORDER: HarnessKind[] = ['graph', 'endpoint', 'seam', 'agent', 'room']

export function HarnessCatalogClient({ items, gallery = null, atlas = null, lab = null }: {
  items: HarnessItem[]; gallery?: ReactNode
  /** Spec 0054: the flow atlas's spokes and the activity that lights them; a click on a spoke filters the catalog. */
  atlas?: { spokes: AtlasSpoke[]; initial: HubActivityEvent[]; poll: boolean } | null
  /** Spec 0062: the loop lab's graphs (each one's topology), the schedules list and the server's clock at render. */
  lab?: LoopLabData | null
}) {
  const [filter, setFilter] = useState<HarnessFilter>('all')
  const { events } = useHubActivityStream({ initial: atlas?.initial ?? [], poll: atlas?.poll ?? false })
  const [q, setQ] = useState('')
  const counts = useMemo(() => harnessCounts(items), [items])
  const shown = filterHarness(items, filter, q)
  return (
    <>
      {atlas && <HarnessFlowAtlas spokes={atlas.spokes} events={events} active={filter === 'all' ? null : filter}
        onFilter={(f) => setFilter((cur) => (cur === f ? 'all' : (HARNESS_FILTERS.some((x) => x.id === f) ? f as HarnessFilter : cur)))} />}
      {lab && <HarnessLoopLab data={lab} events={events} filter={filter} q={q} />}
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
        if (k === 'graph' && gallery && !q) return <div key={k} className="harness-group">{gallery}</div>
        if (!mine.length) return q ? null : (
          <section key={k} className="harness-group" aria-label={KIND_LABELS[k]}>
            <h2><Icon size={20} aria-hidden="true" /> {KIND_LABELS[k]}</h2>
            <EmptyStateVisual compact headingLevel={3} art={k === 'room' ? 'branch' : k === 'agent' ? 'agents' : 'graph'} title={`No ${KIND_LABELS[k].toLowerCase()} listed yet`}
              text={k === 'agent' ? 'The agent sheets list none; an agent appears here once its sheet is in the catalog.' : k === 'room' ? 'The catalog names no area or room yet.' : 'This build lists none.'} />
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
