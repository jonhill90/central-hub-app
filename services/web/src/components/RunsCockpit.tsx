'use client'
// /runs' four views of the same runs (spec 0029): the graph, the terminal tree, the night-shift grid, and the verdict
// sorter with the table. The page reads the runs and, for the graph view, the graph list and the first graph's topology
// on the server; another graph's topology comes from GET /api/v1/runs/graphs/<name>. Which view shows: ?view= when the
// address has one, else this browser's default from /profile, else the table. Nothing here changes a run. Spec 0053:
// with no run the view switcher stays and the view shows the illustrated empty state and the night-shift grid it will
// fill; the graph view falls back to the graphs this build ships with when loop-engine's own cannot be read. Spec 0062:
// the agent radar above (RunsActivityDeck) filters every view to one agent's runs (?agent=, or its pick on this page).
// Spec 0079: a live run's card (RUNNING, PAUSED_ASK, WAITING_CHILDREN) carries the live agent sprite with its step and
// elapsed time, as does the graph view's latest run when it is live; a finished run's card has none.
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { LayoutGrid, ListTree, Network, Table2 } from 'lucide-react'
import type { RunStatus, RunSummary } from '@/lib/hub'
import type { GraphEntry, GraphTopology } from '@/lib/loop-control'
import { RUNS_VIEWS, loadPrefs, type RunsView } from '@/lib/profile-prefs'
import { VERDICTS, deriveRunBoard, deriveVerdicts, verdictOf, type VerdictBucket } from '@/lib/command-center'
import { runOfGraph } from '@/lib/graph-layout'
import { GraphTopologySvg, ReceiptStamp } from './GraphTopologySvg'
import { RunPill, short, when } from './RunParts'
import { OPERATIONAL_GRAPHS } from '@/lib/operational-graphs'
import { BUNDLED_ENTRIES, bundledTopology } from '@/lib/bundled-graphs'
import { EmptyStateVisual } from './EmptyStateVisual'
import { SPRITE_LABEL, runSprite } from '@/lib/live-agents'
import { LiveAgentBadge } from './LiveAgentSprite'
import { NightShiftPreview } from './NightShiftPreview'
import { RUNS_AGENT_EVENT, runsAgentHref } from './interactions/decks'

const BUNDLED_NOTE = 'loop-engine\'s own list cannot be read here, so these are the graphs this build ships with.'

export const VIEW_LABELS: Record<RunsView, string> = { graph: 'Graph', tree: 'Terminal tree', grid: 'Night-shift grid', table: 'Verdict & table' }
const VIEW_ICONS = { graph: Network, tree: ListTree, grid: LayoutGrid, table: Table2 }
const GLYPH: Record<RunStatus, string> = { RUNNING: '●', PAUSED_ASK: '‖', DELIVERED: '✓', ABORTED: '⊘', FAILED: '✗', UNKNOWN: '?', WAITING_CHILDREN: '⋔' }

export function RunsTable({ rows }: { rows: RunSummary[] }) {
  return (
    <table className="sys-table">
      <thead><tr><th>Status</th><th>Run</th><th>Final node</th><th>Tokens</th><th>Started</th><th>Receipt</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.run_id}>
            <td><RunPill status={r.status} /></td>
            <td><Link href={`/runs/${encodeURIComponent(r.run_id)}`}>{r.run_id}</Link><br /><small>{r.graph_id}</small></td>
            <td>{r.final_node ?? <span className="muted">none yet</span>}</td>
            <td>{r.total_tokens_in} in<br /><small>{r.total_tokens_out} out</small></td>
            <td>{when(r.created_at, '')}<br /><small>{r.finished_at ? `finished ${when(r.finished_at, '')}` : `updated ${when(r.updated_at, '')}`}</small></td>
            <td>{r.receipt_sha256 ? <code title={r.receipt_sha256}>sha256 {short(r.receipt_sha256)}</code> : <span className="muted">none yet</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** The verdict sorter: four buckets, each a share of the bar and a filter button. */
function VerdictSorter({ runs, active, pick }: { runs: RunSummary[]; active: VerdictBucket | null; pick: (b: VerdictBucket | null) => void }) {
  const v = deriveVerdicts(runs)
  return (
    <div className="sorter" role="group" aria-label="Sort by verdict">
      <div className="dist" aria-hidden="true">
        {VERDICTS.filter((b) => v.counts[b.id]).map((b) => <span key={b.id} className={`seg v-${b.id}`} style={{ flexGrow: v.counts[b.id] }} />)}
      </div>
      <div className="sorter-buttons">
        <button type="button" aria-pressed={active === null} onClick={() => pick(null)}>All <strong>{v.total}</strong></button>
        {VERDICTS.map((b) => (
          <button key={b.id} type="button" className={`v-btn v-${b.id}`} aria-pressed={active === b.id} onClick={() => pick(active === b.id ? null : b.id)}>
            <span className={`dot v-${b.id}`} aria-hidden="true" />{b.label} <strong>{v.counts[b.id]}</strong> <span className="muted">{v.share[b.id]}%</span>
          </button>
        ))}
      </div>
    </div>
  )
}

/** The share of runs that need a person (paused, unknown, failed or aborted) against those delivered or running. */
function EscalationBar({ runs }: { runs: RunSummary[] }) {
  const b = deriveRunBoard(runs)
  const attention = b.counts.needs + b.counts.unknown + b.counts.blocked
  const parts = [['needs', 'Paused on an ask'], ['unknown', 'Unknown'], ['blocked', 'Blocked / failed'], ['running', 'Running'], ['delivered', 'Delivered']] as const
  return (
    <div className="escalation">
      <p><strong>{attention}</strong> of {b.total} {b.total === 1 ? 'run needs' : 'runs need'} a person{attention ? '' : ': nothing to escalate'}.</p>
      <div className="dist" role="img" aria-label={parts.map(([id, l]) => `${l} ${b.counts[id]}`).join(', ')}>
        {parts.filter(([id]) => b.counts[id]).map(([id, l]) => <span key={id} className={`seg b-${id}`} style={{ flexGrow: b.counts[id] }} title={`${l}: ${b.counts[id]}`} />)}
      </div>
      <ul className="legend">{parts.map(([id, l]) => <li key={id}><span className={`dot b-${id}`} aria-hidden="true" />{l} <strong>{b.counts[id]}</strong></li>)}</ul>
    </div>
  )
}

function TreeView({ runs }: { runs: RunSummary[] }) {
  const groups = useMemo(() => {
    const m = new Map<string, RunSummary[]>()
    for (const r of runs) m.set(r.graph_id, [...(m.get(r.graph_id) ?? []), r])
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [runs])
  return (
    <>
      <EscalationBar runs={runs} />
      <div className="term" role="region" aria-label="Runs by graph">
        <div className="term-line muted">loop-engine · {runs.length} {runs.length === 1 ? 'run' : 'runs'} · {groups.length} {groups.length === 1 ? 'graph' : 'graphs'}</div>
        {groups.map(([graph, list], gi) => {
          const lastG = gi === groups.length - 1
          return (
            <div key={graph}>
              <div className="term-line"><span className="term-pre">{lastG ? '└── ' : '├── '}</span><strong>{graph}</strong> <span className="muted">({list.length})</span></div>
              <div>
                {list.map((r, i) => (
                  <div key={r.run_id} className="term-line">
                    <span className="term-pre">{lastG ? '    ' : '│   '}{i === list.length - 1 ? '└── ' : '├── '}</span>
                    <span className={`term-glyph t-${r.status}`} aria-hidden="true">{GLYPH[r.status] ?? '?'}</span>{' '}
                    <span className={`term-status t-${r.status}`}>{r.status.padEnd(10, ' ')}</span>{' '}
                    <Link href={`/runs/${encodeURIComponent(r.run_id)}`}>{r.run_id}</Link>
                    <span className="muted"> · {r.final_node ?? 'no final node'} · tok {r.total_tokens_in}/{r.total_tokens_out}{r.receipt_sha256 ? ` · rcpt ${short(r.receipt_sha256).slice(0, 8)}` : ''}</span>
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </>
  )
}

/** Spec 0079: the live agent on a live run, at its step, with how long it has run; nothing on any other run. */
function RunLive({ r, asOf }: { r: RunSummary; asOf: string | null }) {
  const state = runSprite(r.status)
  if (!state) return null
  return <LiveAgentBadge state={state} label={`${r.run_id} ${SPRITE_LABEL[state]}`} node={r.current_node ?? r.final_node} steps={r.step_count ?? null} since={r.created_at} asOf={asOf ?? r.updated_at} />
}

function GridView({ runs, asOf }: { runs: RunSummary[]; asOf: string | null }) {
  return (
    <div className="night-grid">
      {runs.map((r) => (
        <article key={r.run_id} className={`night-card t-${r.status}`} data-live={runSprite(r.status) ? 'true' : undefined}>
          <div className="night-top"><RunPill status={r.status} /><span className="badge">{r.graph_id}</span></div>
          <h3><Link href={`/runs/${encodeURIComponent(r.run_id)}`}>{r.run_id}</Link></h3>
          <RunLive r={r} asOf={asOf} />
          <dl className="kv small">
            <dt>Final node</dt><dd>{r.final_node ?? <span className="muted">none yet</span>}</dd>
            <dt>Tokens</dt><dd>{r.total_tokens_in} in · {r.total_tokens_out} out</dd>
            <dt>{r.finished_at ? 'Finished' : 'Updated'}</dt><dd>{when(r.finished_at ?? r.updated_at, '')}</dd>
          </dl>
          <div className="night-foot">
            {r.receipt_sha256 ? <code className="chip" title={r.receipt_sha256}>sha256 {short(r.receipt_sha256)}</code> : <span className="muted small">no receipt yet</span>}
            <Link className="btn" href={`/runs/${encodeURIComponent(r.run_id)}`}>Open</Link>
          </div>
        </article>
      ))}
    </div>
  )
}

type Loaded = { graphs: GraphEntry[] | null; note: string | null }

function GraphView({ runs, initial, selected, topology, asOf }: { runs: RunSummary[]; initial: Loaded | null; selected: string | null; topology: GraphTopology | null; asOf: string | null }) {
  const [list, setList] = useState<Loaded | null>(initial)
  const [name, setName] = useState<string | null>(selected)
  const [topo, setTopo] = useState<GraphTopology | null>(topology)
  const [error, setError] = useState<string | null>(null)
  // Shown without the server's list (a default from /profile): ask the app's own route for it.
  useEffect(() => {
    if (list) return
    let live = true
    fetch('/api/v1/runs/graphs', { credentials: 'same-origin', cache: 'no-store' })
      .then(async (res) => ({ ok: res.ok, data: (await res.json().catch(() => ({}))) as { result?: { graphs?: GraphEntry[] }; error?: string } }))
      .then(({ ok, data }) => { if (live) setList(ok && data.result?.graphs ? { graphs: data.result.graphs, note: null } : { graphs: [...BUNDLED_ENTRIES], note: BUNDLED_NOTE }) })
      .catch(() => { if (live) setList({ graphs: [...BUNDLED_ENTRIES], note: BUNDLED_NOTE }) })
    return () => { live = false }
  }, [list])
  const valid = list?.graphs?.filter((g) => g.valid) ?? []
  const chosen = name ?? valid[0]?.name ?? null
  useEffect(() => {
    if (!chosen || topo?.name === chosen) return
    let live = true
    setError(null)
    fetch(`/api/v1/runs/graphs/${encodeURIComponent(chosen)}`, { credentials: 'same-origin', cache: 'no-store' })
      .then(async (res) => ({ ok: res.ok, data: (await res.json().catch(() => ({}))) as { result?: GraphTopology | { valid: false; error_codes: string[] }; error?: string } }))
      .then(({ ok, data }) => {
        if (!live) return
        const bundled = bundledTopology(chosen)
        if (ok && data.result?.valid) setTopo(data.result as GraphTopology)
        else if (!ok && bundled) setTopo(bundled)
        else setError(ok ? `${chosen} is not a valid graph (${(data.result as { error_codes?: string[] })?.error_codes?.join(', ') || 'no codes'}).` : `${chosen} cannot be read: ${data.error ?? 'no answer'}.`)
      })
      .catch(() => { if (!live) return; const bundled = bundledTopology(chosen); if (bundled) setTopo(bundled); else setError('The app could not be reached.') })
    return () => { live = false }
  }, [chosen, topo])

  if (!list) return <p className="needs">Listing the graphs…</p>
  if (!list.graphs) return <p className="needs"><strong>Read-only mode.</strong> {list.note}</p>
  if (!valid.length) return <p className="needs"><strong>No valid graph.</strong> loop-engine lists {list.graphs.length} graph {list.graphs.length === 1 ? 'file' : 'files'}, none valid.</p>
  const shown = topo && topo.name === chosen ? topo : null
  const mine = shown ? runs.filter((r) => runOfGraph(r.graph_id, shown)) : []
  const latest = mine[0] ?? null
  return (
    <section className="graph-view" aria-label="Graph">
      <div className="graph-bar">
        <label>Graph <select value={chosen ?? ''} onChange={(e) => {
          setName(e.target.value)
          const q = new URLSearchParams(window.location.search); q.set('view', 'graph'); q.set('graph', e.target.value)
          window.history.replaceState(null, '', `/runs?${q}`)
        }}>
          {list.graphs.map((g) => <option key={g.name} value={g.name} disabled={!g.valid}>{g.id ? `${g.id} (${g.name})` : `${g.name}${g.valid ? '' : ' (invalid)'}`}{OPERATIONAL_GRAPHS[g.name] ? ` · ${OPERATIONAL_GRAPHS[g.name].split(' · ')[0]}` : ''}</option>)}
        </select></label>
        {list.note && <span className="pill">bundled with this build</span>}
        <ul className="kind-legend" aria-label="Step kinds">
          {([['script', 'script'], ['worker', 'worker'], ['panel', 'judge panel'], ['diamond', 'branch'], ['ask', 'ask'], ['deliver', 'deliver'], ['abort', 'abort']] as const).map(([k, l]) => <li key={k} className={`k-${k}`}><span className="k-swatch" aria-hidden="true" />{l}</li>)}
        </ul>
      </div>
      {error ? <p className="needs"><strong>Cannot draw it.</strong> {error}</p>
        : !shown ? <p className="needs">Drawing {chosen}…</p>
        : (
          <>
            {shown.description && <p className="muted">{shown.description}</p>}
            <div className="graph-latest">
              {latest ? <>
                <span>Latest run: <Link href={`/runs/${encodeURIComponent(latest.run_id)}`}>{latest.run_id}</Link></span> <RunPill status={latest.status} />
                {latest.final_node && <span className="muted">at <code>{latest.final_node}</code></span>}
                {latest.status === 'DELIVERED' && latest.receipt_sha256 && <ReceiptStamp sha={latest.receipt_sha256} />}
                <RunLive r={latest} asOf={asOf} />
              </> : <span className="muted">No run of this graph in the list.</span>}
              <span className="muted">· entry <code>{shown.entry}</code> · up to {shown.max_rounds} {shown.max_rounds === 1 ? 'retry' : 'retries'} on an edge</span>
            </div>
            <GraphTopologySvg key={shown.name} topology={shown} idPrefix="runs-graph" highlight={latest?.final_node ?? null} status={latest?.status ?? null} label={`${shown.id}: ${shown.nodes.length} steps, ${shown.edges.length} edges`} />
            {mine.length > 1 && (
              <p className="small">Other runs of it: {mine.slice(1, 9).map((r) => <span key={r.run_id}><Link href={`/runs/${encodeURIComponent(r.run_id)}`}>{r.run_id}</Link> <RunPill status={r.status} />{' '}</span>)}</p>
            )}
          </>
        )}
    </section>
  )
}

export function RunsCockpit({ runs: all, view, explicit, query, graphs, selected, topology, filtered = false, canStart = false, agent = null, asOf = null }: {
  /** Spec 0079: when the runs were read (the server's clock), for a live run's elapsed time. */
  asOf?: string | null
  runs: RunSummary[]; view: RunsView; explicit: boolean
  /** Spec 0062: show only this agent's runs (its loop graph), as the address or the agent radar picked. */
  agent?: string | null
  /** Spec 0053: whether a status filter narrowed the list, so an empty list says "none matches", not "none yet". */
  filtered?: boolean
  /** Whether the person may start a run here (the start form is on the page). */
  canStart?: boolean
  /** The status and limit the page shows, kept in each view's link. */
  query: Record<string, string>
  graphs: Loaded | null; selected: string | null; topology: GraphTopology | null
}) {
  const [shown, setShown] = useState<RunsView>(view)
  const [verdict, setVerdict] = useState<VerdictBucket | null>(null)
  const [who, setWho] = useState<string | null>(agent)
  useEffect(() => {
    const on = (e: Event) => setWho(typeof (e as CustomEvent).detail === 'string' ? (e as CustomEvent<string>).detail : null)
    window.addEventListener(RUNS_AGENT_EVENT, on)
    return () => window.removeEventListener(RUNS_AGENT_EVENT, on)
  }, [])
  const runs = who ? all.filter((r) => r.graph_id === who) : all
  useEffect(() => {
    if (explicit) return setShown(view)
    const d = loadPrefs().defaultRunsView
    setShown((RUNS_VIEWS as readonly string[]).includes(d) ? d : view)
  }, [view, explicit])
  const href = (v: RunsView) => `/runs?${new URLSearchParams({ ...query, view: v, ...(v === 'graph' && selected ? { graph: selected } : {}), ...(who ? { agent: who } : {}) })}`
  const rows = verdict ? runs.filter((r) => verdictOf(r.status) === verdict) : runs
  return (
    <>
      <nav className="view-switch" aria-label="Views">
        {RUNS_VIEWS.map((v) => {
          const Icon = VIEW_ICONS[v]
          return <Link key={v} href={href(v)} aria-current={v === shown ? 'page' : undefined} onClick={(e) => { if (!e.metaKey && !e.ctrlKey) { e.preventDefault(); setShown(v); window.history.replaceState(null, '', href(v)) } }}><Icon size={16} aria-hidden="true" />{VIEW_LABELS[v]}</Link>
        })}
      </nav>
      {who && <p className="small xr-agent-filter" data-agent-filter={who}>Showing the {runs.length} {runs.length === 1 ? 'run' : 'runs'} of <strong>{who}</strong>, of {all.length} read. <Link href={runsAgentHref(null, query)} onClick={(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); setWho(null); window.history.replaceState(null, '', runsAgentHref(null, Object.fromEntries(new URLSearchParams(window.location.search)))); window.dispatchEvent(new CustomEvent(RUNS_AGENT_EVENT, { detail: null })) }}>Show every agent</Link></p>}
      {shown === 'graph' ? <GraphView runs={runs} initial={graphs} selected={selected} topology={topology} asOf={asOf} />
        : !runs.length ? (
          <EmptyStateVisual art="runs" title={filtered || who ? 'No run matches this filter' : 'No run yet: the night shift is idle'}
            text={filtered ? 'Clear the status filter to see every run.' : canStart ? 'Pick a loop definition in Start a run above; its jobs fill this grid and every view here.' : 'Nothing has run on this hub. An admin starts a loop here; meanwhile every loop definition is drawn below and in the graph view.'}
            action={filtered ? { href: '/runs', label: 'Show every run' } : { href: href('graph'), label: 'See the loop graphs' }}>
            {!filtered && <NightShiftPreview caption="A preview: nine slots, none taken." />}
          </EmptyStateVisual>
        )
        : shown === 'tree' ? <TreeView runs={runs} />
        : shown === 'grid' ? <GridView runs={runs} asOf={asOf} />
        : (
          <>
            <VerdictSorter runs={runs} active={verdict} pick={setVerdict} />
            {rows.length ? <RunsTable rows={rows} /> : <p>No run in this bucket.</p>}
          </>
        )}
    </>
  )
}
