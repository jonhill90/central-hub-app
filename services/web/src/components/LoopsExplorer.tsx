'use client'
// Spec 0076: /loops' body, the workflow blueprints explorer. Three filters (All Workflows, Operational, Nested &
// Multi-Round Loops, each with its count, from loop-graph-layout.ts's graphClass), a search over the graphs' ids and
// descriptions, a compact quick-switcher + Prev/Next stepper in the bar, a rail of graph cards (id, steps, edges, loops,
// panels, recent-run pill and badges) and the picked graph drawn full width by LoopGraphSvg with its HUD and inspector.
// The pick starts from the page's ?graph= and is the browser's own state after that (the address follows it, so a link
// to a graph can be shared). No call of its own. Spec 0079: with the runs the page read, a graph with a live run
// (RUNNING, PAUSED_ASK or WAITING_CHILDREN) says so on its card and in its head, and its drawing perches the live agent
// sprite on the run's step; with none live nothing moves. A toggleable read-only Run Overlay highlights any recent run
// of the selected graph with static styling only, never invoking the live sprite.
// Design spec fnv1a-7e19f85e 5A (n8n / Figma feel): the drawing fills the main pane and the picked blueprint's details
// (steps, gates, input and outputs, agents, Run and Schedule links) sit in a floating inspector card pinned inside the
// canvas frame, which collapses to its title bar (and takes the node and edge inspector with it) to free the canvas.
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { CalendarClock, ChevronLeft, ChevronRight, History, PanelRightClose, PanelRightOpen, Play, Search, Workflow, X } from 'lucide-react'
import type { GraphTopology } from '@/lib/loop-control'
import { OPERATIONAL_GRAPHS } from '@/lib/operational-graphs'
import type { RunSummary } from '@/lib/hub'
import { SPRITE_LABEL, graphLive } from '@/lib/live-agents'
import { LiveAgentSprite } from './LiveAgentSprite'
import { LOOP_FILTERS, LOOP_FILTER_LABELS, filterLoops, graphClass, loopBodies, type LoopFilter } from '@/lib/loop-graph-layout'
import {
  blueprintSummary, formatRunTimestamp, graphNavState, resolveRunOverlay, runStatusTone, summarizeRunsByGraph,
} from '@/lib/loop-explorer-helpers'
import { LoopGraphSvg } from './LoopGraphSvg'
import { VisualGraphAuthor } from './VisualGraphAuthor'
import { TriggerSubscriptionsPanel } from './TriggerSubscriptionsPanel'

export function LoopsExplorer({ graphs, source, note = null, initial = null, runs = null, asOf = null, initialOverlayRunId = null }: {
  graphs: GraphTopology[]; source: 'live' | 'bundled'; note?: string | null; initial?: string | null
  /** Spec 0079: the runs the page read (null: none read), and when. */
  runs?: RunSummary[] | null; asOf?: string | null
  /** Optional initial read-only run overlay id (for tests or deep links). */
  initialOverlayRunId?: string | null
}) {
  const [workspaceMode, setWorkspaceMode] = useState<'explore' | 'author'>('explore')
  const [filter, setFilter] = useState<LoopFilter>('all')
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<string | null>(graphs.some((g) => g.name === initial) ? initial : graphs[0]?.name ?? null)
  const [overlayRunId, setOverlayRunId] = useState<string>(initialOverlayRunId ?? '')
  const [inspOpen, setInspOpen] = useState(true)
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
  const bp = useMemo(() => (current ? blueprintSummary(current) : null), [current])

  const choose = (name: string) => {
    setPicked(name)
    setOverlayRunId('')
    try { const u = new URL(window.location.href); u.searchParams.set('graph', name); window.history.replaceState(null, '', u) } catch { /* no window */ }
  }
  if (!graphs.length) return <p className="needs"><strong>No workflow blueprint can be drawn.</strong> {note ?? 'loop-engine listed none.'}</p>
  return (
    <section className="lx" data-testid="loops-explorer" data-graph-source={source} aria-label="Workflow blueprints">
      <div className="lx-bar" style={{ justifyContent: 'space-between' }}>
        <div role="tablist" aria-label="Graph workspace mode" className="lx-filters" data-testid="loops-mode-tabs">
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === 'explore'}
            aria-pressed={workspaceMode === 'explore'}
            data-testid="loops-mode-explore"
            className="lx-filter"
            onClick={() => setWorkspaceMode('explore')}
          >
            Explore
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === 'author'}
            aria-pressed={workspaceMode === 'author'}
            data-testid="loops-mode-author"
            className="lx-filter"
            onClick={() => setWorkspaceMode('author')}
          >
            Author Graph
          </button>
        </div>
        <span className={`pill${source === 'live' ? ' ok' : ''}`}>{source === 'live' ? 'live from loop-engine' : 'bundled with this build'}</span>
      </div>

      {workspaceMode === 'author' ? (
        <VisualGraphAuthor />
      ) : (
        <>
          <div className="lx-bar">
            <div className="lx-filters" role="group" aria-label="Show workflows">
              {LOOP_FILTERS.map((f) => (
                <button key={f} type="button" className="lx-filter" aria-pressed={filter === f} onClick={() => setFilter(f)}>{LOOP_FILTER_LABELS[f]} <b>{counts[f]}</b></button>
              ))}
            </div>
            <label className="lx-search"><Search size={15} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search blueprints…" aria-label="Search workflow blueprints" /></label>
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
          </div>
      {note && <p className="muted small lx-note">{note}</p>}
      <div className="lx-body">
        <nav className="lx-rail" aria-label="Blueprint list">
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
          ) : <p className="muted small">No blueprint matches.</p>}
        </nav>
        <div className="lx-main">
          {current && (
            <>
              <div className="lx-head">
                <h2><Workflow size={18} aria-hidden="true" /> {current.id}</h2>
                {currentSummary && currentSummary.total > 0 && (
                  <span className={`lx-run-pill t-${runStatusTone(currentSummary.latestStatus)}`} data-testid="loops-run-summary">
                    {currentSummary.total} recent {currentSummary.total === 1 ? 'run' : 'runs'}{currentSummary.latestStatus ? ` · latest ${currentSummary.latestStatus}` : ''}
                  </span>
                )}
                <Link className="btn sm lx-runs" href={`/runs?view=graph&graph=${encodeURIComponent(current.name)}`}>Open runs of this blueprint</Link>
              </div>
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
              <div className={`lx-canvas${inspOpen ? '' : ' insp-collapsed'}`} data-testid="loops-canvas">
                <LoopGraphSvg key={current.name} topology={current} idPrefix={`lx-${current.name.replace(/[^a-z0-9]/gi, '-')}`} label={`${current.id}: ${current.nodes.length} steps`} live={live} asOf={asOf} overlay={overlay} />
                {bp && (
                  <aside className="lx-insp" aria-label="Blueprint inspector" data-testid="loops-floating-inspector" data-open={inspOpen ? 'true' : 'false'}>
                    <header className="lx-insp-head">
                      <Workflow size={14} aria-hidden="true" />
                      <strong title={current.name}>{current.id}</strong>
                      <button type="button" className="tool" aria-expanded={inspOpen} aria-controls="lx-insp-body" data-testid="loops-inspector-toggle"
                        aria-label={inspOpen ? 'Collapse the blueprint inspector' : 'Expand the blueprint inspector'} onClick={() => setInspOpen((o) => !o)}>
                        {inspOpen ? <PanelRightClose size={15} aria-hidden="true" /> : <PanelRightOpen size={15} aria-hidden="true" />}
                      </button>
                    </header>
                    {inspOpen && (
                      <div className="lx-insp-body" id="lx-insp-body">
                        {current.description && <p className="lx-desc small">{current.description}</p>}
                        <dl className="lx-insp-kv">
                          <div><dt>Steps</dt><dd>{bp.steps}</dd></div>
                          <div><dt>Edges</dt><dd>{bp.edges}</dd></div>
                          <div><dt>Rounds</dt><dd>≤{bp.maxRounds}</dd></div>
                          <div><dt>Gates</dt><dd>{bp.gates.length + bp.panels.length}</dd></div>
                        </dl>
                        <h4>Input</h4>
                        <p className="small">Enters at <code>{bp.input}</code></p>
                        <h4>Gates</h4>
                        {bp.gates.length + bp.panels.length === 0 ? <p className="muted small">No judge, diamond, ask or panel in this blueprint.</p> : (
                          <ul className="lx-insp-list small">
                            {bp.gates.map((g) => <li key={g.id}><span className="lx-tag">{g.kind}</span> <code>{g.id}</code></li>)}
                            {bp.panels.map((p) => <li key={p.id}><span className="lx-tag">panel · {p.join}</span> <code>{p.id}</code> <span className="muted">{p.judges} judges</span></li>)}
                          </ul>
                        )}
                        <h4>Outputs</h4>
                        {bp.outputs.length === 0 ? <p className="muted small">No deliver or abort step.</p> : (
                          <ul className="lx-insp-list small">{bp.outputs.map((o) => <li key={o.id}><span className={`lx-tag${o.kind === 'abort' ? ' warn' : ''}`}>{o.kind}</span> <code>{o.id}</code></li>)}</ul>
                        )}
                        {bp.agents.length > 0 && <><h4>Agents</h4><p className="small">{bp.agents.map((a, i) => <span key={a}>{i ? ', ' : ''}<Link href={`/agents?agent=${encodeURIComponent(a)}`}>{a}</Link></span>)}</p></>}
                        <div className="lx-insp-actions">
                          <Link className="btn primary sm" href={`/runs?view=graph&graph=${encodeURIComponent(current.name)}`} data-testid="loops-inspector-run"><Play size={14} aria-hidden="true" />Run · open on Runs</Link>
                          <Link className="btn sm" href="/loops?view=schedules"><CalendarClock size={14} aria-hidden="true" />Schedule</Link>
                        </div>
                        <p className="muted small lx-insp-note">{source === 'live' ? 'Read live from loop-engine.' : 'Bundled with this build; a run starts only once loop control is on.'}</p>
                      </div>
                    )}
                  </aside>
                )}
              </div>
            </>
          )}
        </div>
      </div>
        </>
      )}

      <TriggerSubscriptionsPanel />
    </section>
  )
}
