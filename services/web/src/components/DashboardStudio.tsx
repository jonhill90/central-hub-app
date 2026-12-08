'use client'
// Spec 0066: /studio, the drag-and-drop dashboard studio (studio.ts is its pure half). A preset bar, a widget palette and
// a 12-column grid of cards. A palette item is added with its "+ Add" button or dragged onto the grid (before the card it
// is dropped on, or at the end); a card is dragged by its grip to reorder (or moved with its arrow buttons), resized with
// its width and height (S, M, L) buttons, duplicated or deleted. A live widget draws the data the page read on the server
// and the live activity stream, with the same components as the pages they come from; a prompt box is a blank wireframe
// the person titles and writes instructions in. "Export layout brief" copies or downloads it as Markdown and JSON.
// Spec 0076: a page builder. Tabs hold the workspace's pages (three starter pages, any new one blank or from a template,
// renamed or deleted), kept in this browser (localStorage, WORKSPACE_KEY; spec 0066's STUDIO_KEY layout is taken in as a
// page), checked when read back or imported. The palette is a categorized picker with a search; a card spans 1, 2 or 3
// of four columns or the full row; Edit mode shows every tool and Preview mode none. Nine data widgets (studio/
// StudioWidgets.tsx) draw the runs, facts, tasks and agents the page read, cut by the page's slicer when it has one.
// HTML5 drag and drop and CSS grid only; no library.
// Spec 0080: with loop control on and a sign-in, the workspace is the server's dashboard STUDIO_DASHBOARD_ID
// (/api/v1/studio/dashboards, kept by loop-engine): read once after the first paint and, for an admin, saved there a
// moment after each change, so it opens the same at every desk and on a phone. A chip says where it is: "Saved to c1"
// or "Local browser only". The browser's copy is always kept too, so a failed save loses nothing.
import Link from 'next/link'
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import {
  ArrowLeft, ArrowRight, BarChart3, ClipboardCopy, Copy, Download, Eye, FileJson, Filter, GripVertical, LayoutTemplate, NotebookPen, PanelsTopLeft, Pencil,
  Plus, RotateCcw, Search, Table2, Trash2, Upload, Workflow, X,
} from 'lucide-react'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import { agentScenes, escalations } from '@/lib/hub-activity-stream'
import type { GraphTopology } from '@/lib/loop-control'
import { MAP_AGENTS, type SystemsMapModel } from '@/lib/systems-map'
import {
  BAR_SOURCES, CALLOUT_TONES, CATEGORIES, CATEGORY_LABELS, DIAGRAM_PRESETS, HEIGHTS, KPI_METRICS, MAX_PAGES, PRESETS, SOURCE_LABELS, SPANS, STUDIO_KEY,
  TABLE_SOURCES, WIDGETS, WIDGET_IDS, WORKSPACE_KEY, activePage, addCard, addPage, applySlicer, configOf, defaultWorkspace, duplicateCard, exportBrief,
  exportWorkspace, importStudio, moveCard, nudgeCard, openPage, parseWorkspace, removeCard, removePage, renamePage, setPage, updateCard,
  type CardConfig, type SlicerState, type StudioAgent, type StudioCard, type StudioEvent, type StudioFact, type StudioLayout, type StudioRun, type StudioSet,
  type StudioTask, type StudioWorkspace, type WidgetCategory, type WidgetId,
} from '@/lib/studio'
import { LOCAL_ONLY, STUDIO_DASHBOARD_ID, SYNC_LABELS, afterLoad, dashboardPath, initialSync, type Dashboard, type StudioSync, type SyncState } from '@/lib/studio-dashboards'
import { send } from './workbench-api'
import { useHubActivityStream } from './useHubActivityStream'
import { SystemsAgentsMap } from './SystemsAgentsMap'
import { ChangedOvernightStrip, DefaultIfNoReplyCard, MilestoneTrack, NightShiftGrid } from './interactions/HomeInteractions'
import { FleetList } from './interactions/AgentInteractions'
import { C4ArchitectureDiagram, type C4Facts } from './harness/C4ArchitectureDiagram'
import { LoopTopologyGraph } from './harness/LoopTopologyGraph'
import { PolicyGatePictogram, SpendGauge } from './GuardrailVisuals'
import { ActivityFeed, BarChart, DataTable, DiagramView, FleetStrip, KpiSpark, MarkdownCallout, MiniFactGraph, SlicerBar } from './studio/StudioWidgets'

export interface StudioData {
  now: number; poll: boolean; events: HubActivityEvent[]; asksKnown: boolean
  map: SystemsMapModel
  kpis: { label: string; known: boolean; shown: string; detail: string; href: string }[]
  graphs: number
  facts: { facts: number; entities: number; evidence: number; active: number; byTrust: Record<string, number> } | null
  notebook: { connected: true; notes: number; folders: string[] } | { connected: false; reason: string }
  c4: C4Facts
  topologies: GraphTopology[]
  spend: { spent: string | null; cap: number | null; known: boolean }
  /** Spec 0076: the rows the data widgets draw, each null when the page could not read it (left out: not read). */
  runs?: StudioRun[] | null; factRows?: StudioFact[] | null; tasks?: StudioTask[] | null; agents?: StudioAgent[] | null
}

const CARD_MIME = 'application/x-studio-card'
const SAVE_DELAY_MS = 800
const DASHBOARD_NAME = 'Studio workspace'
const WIDGET_MIME = 'application/x-studio-widget'
const CATEGORY_ICONS: Record<WidgetCategory, typeof Filter> = { filters: Filter, charts: BarChart3, tables: Table2, diagrams: Workflow, panels: PanelsTopLeft, notes: NotebookPen }
/** The widgets the slicer cuts. */
const SLICED = new Set<WidgetId>(['data_table', 'bar_chart', 'kpi_spark', 'activity_feed', 'fleet_strip', 'mini_graph'])

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'dashboard'
const toEvent = (e: HubActivityEvent): StudioEvent => ({ id: e.id, at: e.at, agent: e.agent, verb: e.verb, target: e.target, status: e.status, verdict: e.verdict, runId: e.runId })

export function DashboardStudio({ data, initialMode = 'edit', initialWorkspace, sync = LOCAL_ONLY }: {
  data: StudioData; initialMode?: 'edit' | 'preview'
  /** A workspace to open instead of the one this browser kept (a test's, say). */
  initialWorkspace?: StudioWorkspace
  /** Spec 0080: whether the server keeps this caller's dashboard, and whether they may save it. */
  sync?: StudioSync
}) {
  const [ws, setWs] = useState<StudioWorkspace>(() => initialWorkspace ?? defaultWorkspace())
  const [undo, setUndo] = useState<StudioWorkspace | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [mode, setMode] = useState<'edit' | 'preview'>(initialMode)
  const [picker, setPicker] = useState(true)
  const [pq, setPq] = useState('')
  const [over, setOver] = useState<string | null>(null)
  const [brief, setBrief] = useState<{ markdown: string; json: string } | null>(null)
  const [json, setJson] = useState<string | null>(null)
  const [imp, setImp] = useState<{ text: string; msg: string | null; ok: boolean } | null>(null)
  const [copied, setCopied] = useState(false)
  const [template, setTemplate] = useState('blank')
  const dragging = useRef<string | null>(null)
  const server = sync.server && !initialWorkspace
  const [syncState, setSyncState] = useState<SyncState>(() => (server ? initialSync(sync) : 'local'))
  const lastSaved = useRef<string | null>(null)
  // Saved to the server only once its copy was read (or it has none): a failed read never lets this browser's older
  // copy overwrite the server's.
  const serverRead = useRef(false)
  const { events } = useHubActivityStream({ initial: data.events, poll: data.poll })

  // The workspace this browser kept (else spec 0066's single layout, as a page), read once after the first paint (the
  // server draws the starter pages).
  useEffect(() => {
    if (initialWorkspace) return setLoaded(true)
    let saved: string | null = null, old: string | null = null
    try { saved = localStorage.getItem(WORKSPACE_KEY); old = saved ? null : localStorage.getItem(STUDIO_KEY) } catch { /* private window */ }
    const w = parseWorkspace(saved) ?? parseWorkspace(old)
    if (w) setWs(w)
    if (!server) return setLoaded(true)
    // Spec 0080: the server's copy wins over this browser's, once read; until then the browser's is shown.
    let gone = false
    send<{ dashboard: Dashboard }>('GET', dashboardPath(STUDIO_DASHBOARD_ID)).then((r) => {
      if (gone) return
      const kept = r.ok ? parseWorkspace(JSON.stringify(r.result.dashboard.payload)) : null
      if (kept) { setWs(kept); lastSaved.current = JSON.stringify(kept) }
      const state = afterLoad(r, sync.canWrite)
      serverRead.current = state === 'saved'
      setSyncState(state)
      setLoaded(true)
    })
    return () => { gone = true }
  }, [initialWorkspace, server, sync.canWrite])
  useEffect(() => {
    if (!loaded) return
    try { localStorage.setItem(WORKSPACE_KEY, JSON.stringify(ws)) } catch { /* private window or full */ }
    if (!server || !sync.canWrite || !serverRead.current) return
    const text = JSON.stringify(ws)
    if (text === lastSaved.current) return
    setSyncState('saving')
    const t = setTimeout(() => {
      send<{ dashboard: Dashboard }>('PUT', dashboardPath(STUDIO_DASHBOARD_ID), { name: DASHBOARD_NAME, payload: ws }).then((r) => {
        if (r.ok) lastSaved.current = text
        setSyncState(r.ok ? 'saved' : 'error')
      })
    }, SAVE_DELAY_MS)
    return () => clearTimeout(t)
  }, [ws, loaded, server, sync.canWrite])

  const page = activePage(ws)
  const layout: StudioLayout = page
  const edit = mode === 'edit'
  const swap = (next: StudioWorkspace, keep = false) => { if (keep) setUndo(ws); setWs(next); setBrief(null); setJson(null) }
  const change = (next: StudioLayout, keep = false) => swap(setPage(ws, page.id, { cards: next.cards, name: next.name, preset: next.preset }), keep)
  const slice = (s: SlicerState) => setWs(setPage(ws, page.id, { slicer: s }))

  const dropOn = (before: string | null) => (e: DragEvent) => {
    e.preventDefault(); setOver(null)
    const widget = e.dataTransfer.getData(WIDGET_MIME) as WidgetId
    const card = e.dataTransfer.getData(CARD_MIME) || dragging.current
    dragging.current = null
    if (widget && (WIDGET_IDS as readonly string[]).includes(widget)) {
      const at = before === null ? layout.cards.length : layout.cards.findIndex((c) => c.id === before)
      change(addCard(layout, widget, at < 0 ? layout.cards.length : at))
    } else if (card) change(moveCard(layout, card, before))
  }
  const allow = (key: string) => (e: DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = e.dataTransfer.types.includes(WIDGET_MIME) ? 'copy' : 'move'; if (over !== key) setOver(key) }

  const scenes = useMemo(() => agentScenes(events, MAP_AGENTS, data.now), [events, data.now])
  const asks = useMemo(() => escalations(events), [events])
  const counts = useMemo(() => ({
    facts: data.facts?.facts ?? null, graphs: data.graphs, runs: new Set(events.filter((e) => e.runId).map((e) => e.runId)).size,
    claims: events.filter((e) => e.kind === 'task_claimed').length, handoffs: events.filter((e) => e.kind === 'task_handoff').length,
    verified: events.filter((e) => e.kind === 'run_completed' && e.source === 'loop.runs' && e.status === 'DELIVERED' && e.sha256).length,
  }), [events, data.facts, data.graphs])
  const base: StudioSet = useMemo(() => ({ runs: data.runs ?? null, facts: data.factRows ?? null, tasks: data.tasks ?? null, agents: data.agents ?? null, events: events.map(toEvent) }), [data.runs, data.factRows, data.tasks, data.agents, events])
  const sliced = useMemo(() => (layout.cards.some((c) => c.widget === 'slicer') ? applySlicer(base, page.slicer, data.now) : base), [base, layout.cards, page.slicer, data.now])

  const setConfig = (c: StudioCard, patch: CardConfig) => change(updateCard(layout, c.id, { config: patch }))
  const choose = (c: StudioCard, k: 'source' | 'metric' | 'tone', list: readonly string[], name: string) => (
    <label className="studio-config-field">{name}
      <select value={configOf(c, k)} onChange={(e) => setConfig(c, { [k]: e.target.value })}>{list.map((s) => <option key={s} value={s}>{SOURCE_LABELS[s] ?? s}</option>)}</select>
    </label>
  )
  const config = (c: StudioCard): ReactNode => {
    if (!edit) return null
    switch (c.widget) {
      case 'data_table': return choose(c, 'source', TABLE_SOURCES, 'Source')
      case 'bar_chart': return choose(c, 'source', BAR_SOURCES, 'Source')
      case 'kpi_spark': return choose(c, 'metric', KPI_METRICS, 'Metric')
      case 'markdown': return choose(c, 'tone', CALLOUT_TONES, 'Tone')
      case 'diagram': return (
        <label className="studio-config-field">Preset
          <select value={configOf(c, 'text').startsWith('preset:') ? configOf(c, 'text') : ''} onChange={(e) => e.target.value && setConfig(c, { text: e.target.value })}>
            <option value="">Custom source</option>
            {Object.entries(DIAGRAM_PRESETS).map(([k, p]) => <option key={k} value={`preset:${k}`}>{p.label}</option>)}
          </select>
        </label>
      )
      default: return null
    }
  }
  const sourceBox = (c: StudioCard, label: string) => {
    const v = configOf(c, 'text')
    const shown = c.widget === 'diagram' && v.startsWith('preset:') ? DIAGRAM_PRESETS[v.slice(7)]?.source ?? '' : v
    return edit ? <textarea className="st-source" aria-label={label} value={shown} maxLength={2000} spellCheck={false} onChange={(e) => setConfig(c, { text: e.target.value })} /> : null
  }

  const body = (c: StudioCard): ReactNode => {
    const d = SLICED.has(c.widget) ? sliced : base
    switch (c.widget) {
      case 'systems_map': return <SystemsAgentsMap model={data.map} events={events} now={data.now} />
      case 'live_runs': return <NightShiftGrid events={events} now={data.now} action={{ href: '/runs', label: 'Loops' }} />
      case 'asks': return <DefaultIfNoReplyCard asks={asks} now={data.now} known={data.asksKnown} />
      case 'key_metrics': return (
        <div className="st-kpis">
          {data.kpis.map((k) => <Link key={k.label} href={k.href} className={`st-kpi${k.known ? '' : ' absent'}`} title={k.detail}><small>{k.label}</small><strong>{k.shown}</strong></Link>)}
        </div>
      )
      case 'milestones': return <div className="st-stack"><MilestoneTrack counts={counts} /><ChangedOvernightStrip events={events} now={data.now} /></div>
      case 'fact_summary': {
        const f = data.facts
        if (!f) return <p className="needs"><strong>The fact graph cannot be read.</strong> Its counts appear here once it can.</p>
        const total = Object.values(f.byTrust).reduce((a, b) => a + b, 0) || 1
        return (
          <div className="st-facts">
            <p className="st-big"><Link href="/facts"><strong>{f.facts.toLocaleString('en-US')}</strong> facts</Link></p>
            <p className="muted small">{f.entities.toLocaleString('en-US')} entities · {f.evidence.toLocaleString('en-US')} evidence · {f.active.toLocaleString('en-US')} active</p>
            <div className="st-bar" role="img" aria-label={Object.entries(f.byTrust).map(([k, v]) => `${k} ${v}`).join(', ')}>
              {Object.entries(f.byTrust).map(([k, v], i) => <span key={k} className={`st-seg t${i}`} style={{ flexGrow: v / total }} title={`${k.replace(/_/g, ' ')}: ${v}`} />)}
            </div>
            <ul className="st-legend small">{Object.entries(f.byTrust).map(([k, v], i) => <li key={k}><span className={`st-sw t${i}`} aria-hidden="true" />{k.replace(/_/g, ' ')} <strong>{v}</strong></li>)}</ul>
          </div>
        )
      }
      case 'notebook_summary': {
        const n = data.notebook
        if (!n.connected) return <p className="needs"><strong>No notebook is connected.</strong> {n.reason}.</p>
        return (
          <div className="st-facts">
            <p className="st-big"><Link href="/notebook"><strong>{n.notes.toLocaleString('en-US')}</strong> notes</Link></p>
            {n.folders.length > 0 && <ul className="st-folders small">{n.folders.map((f) => <li key={f}><Link href={`/notebook/${encodeURIComponent(f)}`}>{f}</Link></li>)}</ul>}
            <Link className="btn sm" href="/notebook">Open the 3D graph</Link>
          </div>
        )
      }
      case 'agent_fleet': return <FleetList scenes={scenes} now={data.now} />
      case 'c4': return <C4ArchitectureDiagram facts={data.c4} />
      case 'loop_topology': return <LoopTopologyGraph graphs={data.topologies} />
      case 'guardrails': return (
        <div className="st-guard">
          <SpendGauge spent={data.spend.spent} cap={data.spend.cap} known={data.spend.known} />
          <div><PolicyGatePictogram /><p className="muted small">Deny-all policy gate: an agent spends only inside its own daily cap. <Link href="/connect/guardrails">Guardrails</Link></p></div>
        </div>
      )
      case 'custom_box': return (
        <div className="st-wire">
          <label className="small muted" htmlFor={`${c.id}-prompt`}>What should go here?</label>
          <textarea id={`${c.id}-prompt`} value={c.prompt} maxLength={2000} placeholder="e.g. Show live agents hitting Proxmox and OpenBao here" readOnly={!edit}
            onChange={(e) => change(updateCard(layout, c.id, { prompt: e.target.value }))} />
        </div>
      )
      case 'slicer': return <SlicerBar data={base} value={page.slicer} onChange={slice} />
      case 'kpi_spark': return <KpiSpark metric={configOf(c, 'metric')} data={d} now={data.now} />
      case 'bar_chart': return <BarChart source={configOf(c, 'source')} data={d} />
      case 'data_table': return <DataTable source={configOf(c, 'source')} data={d} />
      case 'fleet_strip': return <FleetStrip data={d} now={data.now} />
      case 'mini_graph': return <MiniFactGraph data={d} />
      case 'activity_feed': return <ActivityFeed data={d} now={data.now} />
      case 'diagram': return <div className={`st-split${edit ? ' editing' : ''}`}>{sourceBox(c, 'Diagram source')}<DiagramView source={configOf(c, 'text')} /></div>
      case 'markdown': return <div className={`st-split${edit ? ' editing' : ''}`}>{sourceBox(c, 'Markdown')}<MarkdownCallout text={configOf(c, 'text')} tone={configOf(c, 'tone')} /></div>
    }
  }

  const openBrief = () => { setBrief(exportBrief(layout)); setJson(null); setCopied(false) }
  const openJson = () => { setJson(exportWorkspace(ws)); setBrief(null); setCopied(false) }
  const copy = async (s: string) => { try { await navigator.clipboard.writeText(s); setCopied(true) } catch { setCopied(false) } }
  const runImport = (text: string) => {
    const r = importStudio(ws, text)
    if (!r.ok) return setImp({ text, msg: r.error, ok: false })
    swap(r.workspace, true)
    setImp({ text: '', msg: `Imported ${r.added} ${r.added === 1 ? 'page' : 'pages'}.`, ok: true })
  }
  const q = pq.trim().toLowerCase()
  const shelf = (cat: WidgetCategory) => WIDGET_IDS.filter((id) => WIDGETS[id].category === cat && (!q || `${WIDGETS[id].title} ${WIDGETS[id].blurb}`.toLowerCase().includes(q)))

  return (
    <div className={`studio ${edit ? 'editing' : 'preview'}`} data-testid="studio" data-cards={layout.cards.length} data-preset={layout.preset} data-mode={mode} data-page={page.id} data-sync={syncState}>
      <section className="studio-bar card" data-testid="studio-presets" aria-label="Pages and tools">
        <div className="studio-tabs" role="tablist" aria-label="Dashboard pages" data-testid="studio-tabs">
          {ws.pages.map((p) => (
            <span key={p.id} className="studio-tab-wrap">
              <button type="button" role="tab" className="studio-tab" aria-selected={p.id === page.id} data-page={p.id} onClick={() => setWs(openPage(ws, p.id))}>
                <LayoutTemplate size={14} aria-hidden="true" />{p.name || 'Untitled page'} <small>{p.cards.length}</small>
              </button>
              {edit && p.id === page.id && ws.pages.length > 1 && (
                <button type="button" className="tool studio-tab-x" aria-label={`Delete the page ${p.name}`} onClick={() => swap(removePage(ws, p.id), true)}><X size={13} aria-hidden="true" /></button>
              )}
            </span>
          ))}
          {edit && ws.pages.length < MAX_PAGES && (
            <span className="studio-newpage">
              <select value={template} onChange={(e) => setTemplate(e.target.value)} aria-label="New page from">
                <option value="blank">Blank page</option>
                {PRESETS.filter((p) => p.id !== 'blank').map((p) => <option key={p.id} value={p.id}>{p.name} ({p.inspiration})</option>)}
              </select>
              <button type="button" className="btn sm" onClick={() => swap(addPage(ws, template))}><Plus size={14} aria-hidden="true" />New page</button>
            </span>
          )}
        </div>
        <div className="studio-row">
          <div className="studio-name">
            <Pencil size={15} aria-hidden="true" />
            <input value={page.name} maxLength={80} aria-label="Page name" readOnly={!edit} onChange={(e) => setWs(renamePage(ws, page.id, e.target.value))} />
          </div>
          <span className={`studio-sync ${syncState}`} role="status" data-testid="studio-sync" title={server ? 'Kept by loop-engine on c1, so every desk and phone opens the same pages' : 'Kept in this browser\'s storage only'}>{SYNC_LABELS[syncState]}</span>
          <div className="studio-seg studio-mode" role="group" aria-label="Mode" data-testid="studio-mode">
            <button type="button" aria-pressed={edit} onClick={() => setMode('edit')}><Pencil size={13} aria-hidden="true" />Edit</button>
            <button type="button" aria-pressed={!edit} onClick={() => setMode('preview')}><Eye size={13} aria-hidden="true" />Preview</button>
          </div>
          <div className="studio-actions">
            {edit && <button type="button" className="btn sm" aria-expanded={picker} onClick={() => setPicker(!picker)}><Plus size={15} aria-hidden="true" />Add widget</button>}
            {undo && <button type="button" className="btn sm" onClick={() => { setWs(undo); setUndo(null) }}><RotateCcw size={15} aria-hidden="true" />Undo</button>}
            <button type="button" className="btn sm" data-testid="studio-import" aria-expanded={imp !== null} onClick={() => setImp(imp ? null : { text: '', msg: null, ok: false })}><Upload size={15} aria-hidden="true" />Import JSON</button>
            <button type="button" className="btn sm" onClick={openJson}><FileJson size={15} aria-hidden="true" />Export JSON</button>
            <button type="button" className="btn primary sm" data-testid="studio-export" onClick={openBrief}><FileJson size={15} aria-hidden="true" />Export layout brief</button>
          </div>
        </div>
      </section>

      {imp && (
        <section className="card studio-brief" aria-label="Import a layout" data-testid="studio-import-panel">
          <div className="studio-brief-head">
            <h2>Import a layout or workspace</h2>
            <label className="btn sm"><Upload size={15} aria-hidden="true" />Choose a .json file
              <input type="file" accept="application/json,.json" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f && f.size < 512_000) runImport(await f.text()); else if (f) setImp({ text: '', msg: 'That file is too large for a layout.', ok: false }) }} />
            </label>
            <button type="button" className="btn primary sm" disabled={!imp.text.trim()} onClick={() => runImport(imp.text)}>Import</button>
            <button type="button" className="tool" aria-label="Close the import" onClick={() => setImp(null)}><X size={16} aria-hidden="true" /></button>
          </div>
          <textarea value={imp.text} aria-label="Paste layout JSON" placeholder='Paste an exported workspace ({"version": 2, ...}) or one layout ({"version": 1, ...})' onChange={(e) => setImp({ ...imp, text: e.target.value, msg: null })} />
          {imp.msg && <p className={`small ${imp.ok ? 'st-ok' : 'st-err'}`} role="status">{imp.msg}</p>}
        </section>
      )}

      {json && (
        <section className="card studio-brief" aria-label="Workspace JSON">
          <div className="studio-brief-head">
            <h2>Workspace JSON <small className="muted">{ws.pages.length} pages</small></h2>
            <button type="button" className="btn sm" onClick={() => copy(json)}><ClipboardCopy size={15} aria-hidden="true" />{copied ? 'Copied' : 'Copy JSON'}</button>
            <button type="button" className="btn sm" onClick={() => download('studio-workspace.json', json, 'application/json')}><Download size={15} aria-hidden="true" />Download .json</button>
            <button type="button" className="tool" aria-label="Close the JSON" onClick={() => setJson(null)}><X size={16} aria-hidden="true" /></button>
          </div>
          <textarea readOnly value={json} aria-label="The workspace, as JSON" />
        </section>
      )}

      {brief && (
        <section className="card studio-brief" aria-label="Layout brief">
          <div className="studio-brief-head">
            <h2>Layout brief</h2>
            <button type="button" className="btn sm" onClick={() => copy(brief.markdown)}><ClipboardCopy size={15} aria-hidden="true" />{copied ? 'Copied' : 'Copy Markdown'}</button>
            <button type="button" className="btn sm" onClick={() => download(`${slug(layout.name)}.md`, brief.markdown, 'text/markdown')}><Download size={15} aria-hidden="true" />Download .md</button>
            <button type="button" className="btn sm" onClick={() => download(`${slug(layout.name)}.json`, brief.json, 'application/json')}><Download size={15} aria-hidden="true" />Download .json</button>
            <button type="button" className="tool" aria-label="Close the brief" onClick={() => setBrief(null)}><X size={16} aria-hidden="true" /></button>
          </div>
          <textarea readOnly value={brief.markdown} aria-label="The brief, as Markdown" />
        </section>
      )}

      <div className={`studio-main${edit && picker ? '' : ' no-palette'}`}>
        {edit && picker && (
          <aside className="studio-palette card" data-testid="studio-palette" aria-label="Widgets">
            <div className="studio-picker-head">
              <h2>Add a widget</h2>
              <button type="button" className="tool" aria-label="Close the widget picker" onClick={() => setPicker(false)}><X size={15} aria-hidden="true" /></button>
            </div>
            <label className="st-table-search"><Search size={14} aria-hidden="true" /><input type="search" value={pq} onChange={(e) => setPq(e.target.value)} placeholder={`Search ${WIDGET_IDS.length} widgets`} aria-label="Search widgets" /></label>
            <p className="muted small">Drag onto the grid, or add at the end.</p>
            <div className="studio-picker-body" data-testid="studio-picker">
              {CATEGORIES.map((cat) => {
                const list = shelf(cat)
                if (!list.length) return null
                const Icon = CATEGORY_ICONS[cat]
                return (
                  <section key={cat} className="studio-shelf" aria-label={CATEGORY_LABELS[cat]} data-category={cat}>
                    <h3><Icon size={14} aria-hidden="true" />{CATEGORY_LABELS[cat]} <small>{list.length}</small></h3>
                    <ul>
                      {list.map((id) => (
                        <li key={id} draggable onDragStart={(e) => { e.dataTransfer.setData(WIDGET_MIME, id); e.dataTransfer.effectAllowed = 'copy' }} className={id === 'custom_box' ? 'wire' : undefined}>
                          <span><strong>{WIDGETS[id].title}</strong><small className="muted">{WIDGETS[id].blurb}</small></span>
                          <button type="button" className="btn sm" onClick={() => change(addCard(layout, id))} aria-label={`Add ${WIDGETS[id].title}`}><Plus size={14} aria-hidden="true" />Add</button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )
              })}
              {CATEGORIES.every((cat) => !shelf(cat).length) && <p className="muted small">No widget matches “{pq}”.</p>}
            </div>
          </aside>
        )}

        <section className="studio-grid" data-testid="studio-grid" aria-label="Dashboard grid" onDragOver={edit ? allow('end') : undefined} onDrop={edit ? dropOn(null) : undefined} onDragLeave={() => setOver(null)}>
          {layout.cards.map((c, i) => (
            <article key={c.id} className={`studio-card card h-${c.h} w-${c.w}${c.widget === 'custom_box' ? ' wire' : ''}${over === c.id ? ' over' : ''}`} style={{ gridColumn: `span ${c.w}` }}
              data-card={c.id} data-widget={c.widget} data-w={c.w} data-h={c.h}
              onDragOver={edit ? (e) => { e.stopPropagation(); allow(c.id)(e) } : undefined} onDrop={edit ? (e) => { e.stopPropagation(); dropOn(c.id)(e) } : undefined}>
              <header className="studio-card-head">
                {edit && (
                  <span className="studio-grip" draggable aria-hidden="true" title="Drag to move"
                    onDragStart={(e) => { dragging.current = c.id; e.dataTransfer.setData(CARD_MIME, c.id); e.dataTransfer.effectAllowed = 'move'; const card = e.currentTarget.closest('article'); if (card) e.dataTransfer.setDragImage(card, 24, 16) }} onDragEnd={() => { dragging.current = null; setOver(null) }}>
                    <GripVertical size={15} />
                  </span>
                )}
                {edit && c.widget !== 'slicer'
                  ? <input className="studio-title" value={c.title} maxLength={80} aria-label="Card title" onChange={(e) => change(updateCard(layout, c.id, { title: e.target.value }))} />
                  : <h3 className="studio-title">{c.title}</h3>}
                {edit && (
                  <div className="studio-tools">
                    <span className="studio-seg" role="group" aria-label="Span">
                      {SPANS.map((s) => <button key={s.w} type="button" aria-pressed={c.w === s.w} onClick={() => change(updateCard(layout, c.id, { w: s.w }))} title={`${s.label}: ${s.w} of 12 columns`}>{s.label}</button>)}
                    </span>
                    <span className="studio-seg" role="group" aria-label="Height">
                      {HEIGHTS.map((h) => <button key={h} type="button" aria-pressed={c.h === h} onClick={() => change(updateCard(layout, c.id, { h }))}>{h[0].toUpperCase()}</button>)}
                    </span>
                    <button type="button" className="tool" aria-label={`Move ${c.title} left`} disabled={i === 0} onClick={() => change(nudgeCard(layout, c.id, -1))}><ArrowLeft size={14} aria-hidden="true" /></button>
                    <button type="button" className="tool" aria-label={`Move ${c.title} right`} disabled={i === layout.cards.length - 1} onClick={() => change(nudgeCard(layout, c.id, 1))}><ArrowRight size={14} aria-hidden="true" /></button>
                    <button type="button" className="tool" aria-label={`Duplicate ${c.title}`} onClick={() => change(duplicateCard(layout, c.id))}><Copy size={14} aria-hidden="true" /></button>
                    <button type="button" className="tool" aria-label={`Delete ${c.title}`} onClick={() => change(removeCard(layout, c.id), true)}><Trash2 size={14} aria-hidden="true" /></button>
                  </div>
                )}
              </header>
              {edit && config(c) && <div className="studio-config">{config(c)}</div>}
              <div className="studio-body">{body(c)}</div>
            </article>
          ))}
          {edit && (
            <div className={`studio-drop${over === 'end' ? ' over' : ''}`} style={{ gridColumn: 'span 12' }} aria-hidden={layout.cards.length > 0}>
              {layout.cards.length ? 'Drop a widget here to add it at the end' : 'Blank page: drag a widget here, or press Add in the picker'}
            </div>
          )}
          {!edit && !layout.cards.length && <p className="muted studio-empty" style={{ gridColumn: 'span 12' }}>This page has no card yet. Switch to Edit to add one.</p>}
        </section>
      </div>
    </div>
  )
}
