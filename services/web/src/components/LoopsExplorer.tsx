'use client'
// Spec 0076: /loops' body, the graphs and nested loops explorer. Three filters (All Graphs, Operational Loops, Nested &
// Multi-Round Loops, each with its count, from loop-graph-layout.ts's graphClass), a search over the graphs' ids and
// descriptions, a compact quick-switcher + Prev/Next stepper in the bar, a rail of graph cards (id, steps, edges, loops,
// panels, recent-run pill and badges) and the picked graph drawn full width by LoopGraphSvg with its HUD and inspector.
// The pick starts from the page's ?graph= and is the browser's own state after that (the address follows it, so a link
// to a graph can be shared). No call of its own. Spec 0079: with the runs the page read, a graph with a live run
// (RUNNING, PAUSED_ASK or WAITING_CHILDREN) says so on its card and in its head, and its drawing perches the live agent
// sprite on the run's step; with none live nothing moves. A toggleable read-only Run Overlay highlights any recent run
// of the selected graph with static styling only, never invoking the live sprite.
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, History, Search, Workflow, X } from 'lucide-react'
import type { GraphTopology } from '@/lib/loop-control'
import { OPERATIONAL_GRAPHS } from '@/lib/operational-graphs'
import type { RunSummary } from '@/lib/hub'
import { SPRITE_LABEL, graphLive } from '@/lib/live-agents'
import { LiveAgentSprite } from './LiveAgentSprite'
import { LOOP_FILTERS, LOOP_FILTER_LABELS, filterLoops, graphClass, loopBodies, type LoopFilter } from '@/lib/loop-graph-layout'
import {
  formatRunTimestamp, graphNavState, resolveRunOverlay, runStatusTone, summarizeRunsByGraph,
} from '@/lib/loop-explorer-helpers'
import { LoopGraphSvg } from './LoopGraphSvg'

export function LoopsExplorer({ graphs, source, note = null, initial = null, runs = null, asOf = null, initialOverlayRunId = null }: {
  graphs: GraphTopology[]; source: 'live' | 'bundled'; note?: string | null; initial?: string | null
  /** Spec 0079: the runs the page read (null: none read), and when. */
  runs?: RunSummary[] | null; asOf?: string | null
  /** Optional initial read-only run overlay id (for tests or deep links). */
  initialOverlayRunId?: string | null
}) {
  const [filter, setFilter] = useState<LoopFilter>('all')
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<string | null>(graphs.some((g) => g.name === initial) ? initial : graphs[0]?.name ?? null)
  const [overlayRunId, setOverlayRunId] = useState<string>(initialOverlayRunId ?? '')
  const counts = useMemo(() => Object.fromEntries(LOOP_FILTERS.map((f) => [f, filterLoops(graphs, f).length])) as Record<LoopFilter, number>, [graphs])
  const needle = q.trim().toLowerCase()
  const shown = filterLoops(graphs, filter).filter((g) => !needle || `${g.id} ${g.name} ${g.description ?? ''}`.toLowerCase().includes(needle))
  const current = graphs.find((g) => g.name === picked) ?? null
  const liveOf = useMemo(() => new Map(graphs.map((g) => [g.name, graphLive(runs, g)])), [graphs, runs])
  const runSummaries = useMemo(() => summarizeRunsByGraph(runs, graphs), [runs, graphs])
  const live = current ? liveOf.get(current.name) ?? null : null
  const currentSummary = current ? runSummaries.get(current.name) ?? null : null
  const nav = useMemo(() => graphNavState(shown, current?.name ?? null), [shown, current])
  const selectOptions = useMemo(() => {
    if (!current || shown.some((g) => g.name === current.name)) return shown
    return [current, ...shown]
  }, [shown, current])
  const selectedOverlayRun = useMemo(() => {
    if (!overlayRunId || !currentSummary) return null
    return currentSummary.recent.find((r) => r.run_id === overlayRunId) ?? null
  }, [overlayRunId, currentSummary])
  const overlay = useMemo(() => (current ? resolveRunOverlay(selectedOverlayRun, current) : null), [selectedOverlayRun, current])

  const choose = (name: string) => {
    setPicked(name)
    setOverlayRunId('')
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
        <div className="lx-switcher" role="group" aria-label="Quick switch graph" data-testid="loops-quick-switcher">
          <button type="button" className="tool" aria-label="Previous graph" disabled={!nav.prev} onClick={() => nav.prev && choose(nav.prev)}><ChevronLeft size={15} aria-hidden="true" /></button>
          <select className="lx-select" aria-label="Jump to loop graph" value={current?.name ?? ''} onChange={(e) => e.target.value && choose(e.target.value)}>
            {selectOptions.map((g) => {
              const rs = runSummaries.get(g.name)
              return (
                <option key={g.name} value={g.name}>
                  {g.id}{rs && rs.total > 0 ? ` (${rs.total} ${rs.total === 1 ? 'run' : 'runs'})` : ''}
                </option>
              )
            })}
          </select>
          <span className="lx-pos muted small" aria-live="polite">{nav.index >= 0 ? `${nav.index + 1}/${nav.total}` : `0/${nav.total}`}</span>
          <button type="button" className="tool" aria-label="Next graph" disabled={!nav.next} onClick={() => nav.next && choose(nav.next)}><ChevronRight size={15} aria-hidden="true" /></button>
        </div>
        <span className={`pill${source === 'live' ? ' ok' : ''}`}>{source === 'live' ? 'live from loop-engine' : 'bundled with this build'}</span>
      </div>
      {note && <p className="muted small lx-note">{note}</p>}
      <div className="lx-body">
        <nav className="lx-rail" aria-label="Loop graphs">
          {shown.length ? (
            <ul>
              {shown.map((g) => {
                const c = graphClass(g), loops = loopBodies(g).length, on = liveOf.get(g.name), rs = runSummaries.get(g.name)
                return (
                  <li key={g.name}>
                    <button type="button" className="lx-card" aria-current={g.name === picked ? 'true' : undefined} onClick={() => choose(g.name)} data-loop-graph={g.id} title={g.description}>
                      <strong>{g.id}{on && <span className="lx-live" data-live-graph={g.name}><LiveAgentSprite state={on.state} label={`${on.count} live ${on.count === 1 ? 'run' : 'runs'}`} size={18} /> live</span>}</strong>
                      <small className="muted">{g.nodes.length} steps · {g.edges.length} edges{loops ? ` · ${loops} loop${loops === 1 ? '' : 's'}` : ''}{g.panels.length ? ` · ${g.panels.length} panel${g.panels.length === 1 ? '' : 's'}` : ''}</small>
                      <span className="lx-tags">
                        {c.operational && <span className="lx-tag op">{OPERATIONAL_GRAPHS[g.name]}</span>}
                        {c.nested && <span className="lx-tag">nested</span>}
                        {g.max_rounds > 1 && <span className="lx-tag">≤{g.max_rounds} rounds</span>}
                        {rs && rs.total > 0 && (
                          <span className={`lx-tag lx-run-tag t-${runStatusTone(rs.latestStatus)}`} data-graph-runs={rs.total}>
                            {rs.total} {rs.total === 1 ? 'run' : 'runs'}{rs.latestStatus ? ` · ${rs.latestStatus}` : ''}
                          </span>
                        )}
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
                {currentSummary && currentSummary.total > 0 && (
                  <span className={`lx-run-pill t-${runStatusTone(currentSummary.latestStatus)}`} data-testid="loops-run-summary">
                    {currentSummary.total} recent {currentSummary.total === 1 ? 'run' : 'runs'}{currentSummary.latestStatus ? ` · latest ${currentSummary.latestStatus}` : ''}
                  </span>
                )}
                <Link className="btn sm lx-runs" href={`/runs?view=graph&graph=${encodeURIComponent(current.name)}`}>Open runs of this graph</Link>
              </div>
              {current.description && <p className="lx-desc small">{current.description}</p>}
              {live && <p className="small lx-live-line" data-testid="loops-live-run">Live now: <Link href={`/runs/${encodeURIComponent(live.run_id)}`}>{live.run_id}</Link> {SPRITE_LABEL[live.state]} at <code>{live.node ?? live.perch}</code>{live.steps != null && ` · step ${live.steps}`}</p>}
              {currentSummary && currentSummary.recent.length > 0 && (
                <div className="lx-overlay-bar" data-testid="loops-run-overlay-bar">
                  <label className="lx-overlay-picker small">
                    <History size={14} aria-hidden="true" />
                    <span>Run overlay</span>
                    <select
                      className="lx-select"
                      aria-label="Read-only run overlay"
                      value={selectedOverlayRun?.run_id ?? ''}
                      onChange={(e) => setOverlayRunId(e.target.value)}
                    >
                      <option value="">None (topology only)</option>
                      {currentSummary.recent.map((r) => (
                        <option key={r.run_id} value={r.run_id}>
                          {r.run_id} · {r.status} · {formatRunTimestamp(r.finished_at ?? r.updated_at)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {overlay && (
                    <span className={`lx-overlay-meta small t-${overlay.tone}`} data-testid="loops-run-overlay-cue">
                      <span className="lx-overlay-status">{overlay.status}</span>
                      <span className="muted">{formatRunTimestamp(overlay.timestamp)}</span>
                      <span>
                        {overlay.matchedTopology ? 'node' : 'entry'} <code>{overlay.reportedNodeId ?? overlay.focusNodeId}</code>
                        {overlay.highlightedNodes.length > 1 && ` · ${overlay.highlightedNodes.length}-node path`}
                        {overlay.stepCount != null && ` · ${overlay.stepCount} ${overlay.stepCount === 1 ? 'step' : 'steps'}`}
                      </span>
                      <Link href={`/runs/${encodeURIComponent(overlay.runId)}`}>Inspect run</Link>
                      <button type="button" className="tool" aria-label="Clear run overlay" onClick={() => setOverlayRunId('')}><X size={13} aria-hidden="true" /></button>
                    </span>
                  )}
                </div>
              )}
              <LoopGraphSvg key={current.name} topology={current} idPrefix={`lx-${current.name.replace(/[^a-z0-9]/gi, '-')}`} label={`${current.id}: ${current.nodes.length} steps`} live={live} asOf={asOf} overlay={overlay} />
            </>
          )}
        </div>
      </div>
    </section>
  )
}
