'use client'
// Spec 0076: /loops' body, the graphs and nested loops explorer. Three filters (All Graphs, Operational Loops, Nested &
// Multi-Round Loops, each with its count, from loop-graph-layout.ts's graphClass), a search over the graphs' ids and
// descriptions, a rail of graph cards (id, steps, edges, loops, panels and badges) and the picked graph drawn full width
// by LoopGraphSvg with its inspector. The pick starts from the page's ?graph= and is the browser's own state after that
// (the address follows it, so a link to a graph can be shared). No call of its own. Spec 0079: with the runs the page read,
// a graph with a live run (RUNNING, PAUSED_ASK or WAITING_CHILDREN) says so on its card and in its head, and its drawing
// perches the live agent sprite on the run's step; with none live nothing moves.
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { Search, Workflow } from 'lucide-react'
import type { GraphTopology } from '@/lib/loop-control'
import { OPERATIONAL_GRAPHS } from '@/lib/operational-graphs'
import type { RunSummary } from '@/lib/hub'
import { SPRITE_LABEL, graphLive } from '@/lib/live-agents'
import { LiveAgentSprite } from './LiveAgentSprite'
import { LOOP_FILTERS, LOOP_FILTER_LABELS, filterLoops, graphClass, loopBodies, type LoopFilter } from '@/lib/loop-graph-layout'
import { LoopGraphSvg } from './LoopGraphSvg'

export function LoopsExplorer({ graphs, source, note = null, initial = null, runs = null, asOf = null }: {
  graphs: GraphTopology[]; source: 'live' | 'bundled'; note?: string | null; initial?: string | null
  /** Spec 0079: the runs the page read (null: none read), and when. */
  runs?: RunSummary[] | null; asOf?: string | null
}) {
  const [filter, setFilter] = useState<LoopFilter>('all')
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<string | null>(graphs.some((g) => g.name === initial) ? initial : graphs[0]?.name ?? null)
  const counts = useMemo(() => Object.fromEntries(LOOP_FILTERS.map((f) => [f, filterLoops(graphs, f).length])) as Record<LoopFilter, number>, [graphs])
  const needle = q.trim().toLowerCase()
  const shown = filterLoops(graphs, filter).filter((g) => !needle || `${g.id} ${g.name} ${g.description ?? ''}`.toLowerCase().includes(needle))
  const current = graphs.find((g) => g.name === picked) ?? null
  const liveOf = useMemo(() => new Map(graphs.map((g) => [g.name, graphLive(runs, g)])), [graphs, runs])
  const live = current ? liveOf.get(current.name) ?? null : null
  const choose = (name: string) => {
    setPicked(name)
    try { const u = new URL(window.location.href); u.searchParams.set('graph', name); window.history.replaceState(null, '', u) } catch { /* no window */ }
  }
  if (!graphs.length) return <p className="needs"><strong>No loop graph can be drawn.</strong> {note ?? 'loop-engine listed none.'}</p>
  return (
    <section className="lx" data-testid="loops-explorer" data-graph-source={source} aria-label="Graphs and nested loops">
      <div className="lx-bar">
        <div className="lx-filters" role="group" aria-label="Show graphs">
          {LOOP_FILTERS.map((f) => (
            <button key={f} type="button" className="lx-filter" aria-pressed={filter === f} onClick={() => setFilter(f)}>{LOOP_FILTER_LABELS[f]} <b>{counts[f]}</b></button>
          ))}
        </div>
        <label className="lx-search"><Search size={15} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search graphs…" aria-label="Search the loop graphs" /></label>
        <span className={`pill${source === 'live' ? ' ok' : ''}`}>{source === 'live' ? 'live from loop-engine' : 'bundled with this build'}</span>
      </div>
      {note && <p className="muted small lx-note">{note}</p>}
      <div className="lx-body">
        <nav className="lx-rail" aria-label="Loop graphs">
          {shown.length ? (
            <ul>
              {shown.map((g) => {
                const c = graphClass(g), loops = loopBodies(g).length, on = liveOf.get(g.name)
                return (
                  <li key={g.name}>
                    <button type="button" className="lx-card" aria-current={g.name === picked ? 'true' : undefined} onClick={() => choose(g.name)} data-loop-graph={g.id} title={g.description}>
                      <strong>{g.id}{on && <span className="lx-live" data-live-graph={g.name}><LiveAgentSprite state={on.state} label={`${on.count} live ${on.count === 1 ? 'run' : 'runs'}`} size={18} /> live</span>}</strong>
                      <small className="muted">{g.nodes.length} steps · {g.edges.length} edges{loops ? ` · ${loops} loop${loops === 1 ? '' : 's'}` : ''}{g.panels.length ? ` · ${g.panels.length} panel${g.panels.length === 1 ? '' : 's'}` : ''}</small>
                      <span className="lx-tags">
                        {c.operational && <span className="lx-tag op">{OPERATIONAL_GRAPHS[g.name]}</span>}
                        {c.nested && <span className="lx-tag">nested</span>}
                        {g.max_rounds > 1 && <span className="lx-tag">≤{g.max_rounds} rounds</span>}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : <p className="muted small">No graph matches.</p>}
        </nav>
        <div className="lx-main">
          {current && (
            <>
              <div className="lx-head">
                <h2><Workflow size={18} aria-hidden="true" /> {current.id}</h2>
                <span className="muted small">{current.nodes.length} steps · {current.edges.length} edges · entry <code>{current.entry}</code> · ≤{current.max_rounds} rounds</span>
                <Link className="btn sm lx-runs" href={`/runs?view=graph&graph=${encodeURIComponent(current.name)}`}>Open runs of this graph</Link>
              </div>
              {current.description && <p className="lx-desc small">{current.description}</p>}
              {live && <p className="small lx-live-line" data-testid="loops-live-run">Live now: <Link href={`/runs/${encodeURIComponent(live.run_id)}`}>{live.run_id}</Link> {SPRITE_LABEL[live.state]} at <code>{live.node ?? live.perch}</code>{live.steps != null && ` · step ${live.steps}`}</p>}
              <LoopGraphSvg key={current.name} topology={current} idPrefix={`lx-${current.name.replace(/[^a-z0-9]/gi, '-')}`} label={`${current.id}: ${current.nodes.length} steps`} live={live} asOf={asOf} />
            </>
          )}
        </div>
      </div>
    </section>
  )
}
