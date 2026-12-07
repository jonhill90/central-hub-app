'use client'
// Spec 0066: /studio, the drag-and-drop dashboard studio (studio.ts is its pure half). A preset bar, a widget palette and
// a 12-column grid of cards. A palette item is added with its "+ Add" button or dragged onto the grid (before the card it
// is dropped on, or at the end); a card is dragged by its grip to reorder (or moved with its arrow buttons), resized with
// its width (3, 4, 6, 8, 12 columns) and height (S, M, L) buttons, duplicated or deleted. A live widget draws the data the
// page read on the server and the live activity stream, with the same components as the pages they come from; a prompt
// box is a blank wireframe the person titles and writes instructions in. The layout is kept in this browser
// (localStorage, STUDIO_KEY), checked when read back; "Export layout brief" copies or downloads it as Markdown and JSON.
// HTML5 drag and drop and CSS grid only; no library.
import Link from 'next/link'
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, ClipboardCopy, Copy, Download, FileJson, GripVertical, LayoutTemplate, Plus, RotateCcw, Trash2, X } from 'lucide-react'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import { agentScenes, escalations } from '@/lib/hub-activity-stream'
import type { GraphTopology } from '@/lib/loop-control'
import { MAP_AGENTS, type SystemsMapModel } from '@/lib/systems-map'
import {
  HEIGHTS, PRESETS, STUDIO_KEY, WIDGETS, WIDGET_IDS, WIDTHS, addCard, duplicateCard, exportBrief, moveCard, nudgeCard, parseLayout, presetLayout, removeCard,
  updateCard, type StudioCard, type StudioLayout, type WidgetId,
} from '@/lib/studio'
import { useHubActivityStream } from './useHubActivityStream'
import { SystemsAgentsMap } from './SystemsAgentsMap'
import { ChangedOvernightStrip, DefaultIfNoReplyCard, MilestoneTrack, NightShiftGrid } from './interactions/HomeInteractions'
import { FleetList } from './interactions/AgentInteractions'
import { C4ArchitectureDiagram, type C4Facts } from './harness/C4ArchitectureDiagram'
import { LoopTopologyGraph } from './harness/LoopTopologyGraph'
import { PolicyGatePictogram, SpendGauge } from './GuardrailVisuals'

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
}

const DEFAULT_PRESET = PRESETS[0].id
const CARD_MIME = 'application/x-studio-card'
const WIDGET_MIME = 'application/x-studio-widget'

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'dashboard'

export function DashboardStudio({ data }: { data: StudioData }) {
  const [layout, setLayout] = useState<StudioLayout>(() => presetLayout(DEFAULT_PRESET))
  const [undo, setUndo] = useState<StudioLayout | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [over, setOver] = useState<string | null>(null)
  const [brief, setBrief] = useState<{ markdown: string; json: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const dragging = useRef<string | null>(null)
  const { events } = useHubActivityStream({ initial: data.events, poll: data.poll })

  // The layout this browser kept, read once after the first paint (the server draws the default preset).
  useEffect(() => {
    let saved: string | null = null
    try { saved = localStorage.getItem(STUDIO_KEY) } catch { /* private window */ }
    const l = parseLayout(saved)
    if (l) setLayout(l)
    setLoaded(true)
  }, [])
  useEffect(() => {
    if (!loaded) return
    try { localStorage.setItem(STUDIO_KEY, JSON.stringify(layout)) } catch { /* private window or full */ }
  }, [layout, loaded])

  const change = (next: StudioLayout, keep = false) => { if (keep) setUndo(layout); setLayout(next); setBrief(null) }
  const pick = (id: string) => change(presetLayout(id), true)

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

  const body = (c: StudioCard): ReactNode => {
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
          <textarea id={`${c.id}-prompt`} value={c.prompt} maxLength={2000} placeholder="e.g. Show live agents hitting Proxmox and OpenBao here"
            onChange={(e) => change(updateCard(layout, c.id, { prompt: e.target.value }))} />
        </div>
      )
    }
  }

  const openBrief = () => { setBrief(exportBrief(layout)); setCopied(false) }
  const copy = async () => { if (!brief) return; try { await navigator.clipboard.writeText(brief.markdown); setCopied(true) } catch { setCopied(false) } }

  return (
    <div className="studio" data-testid="studio" data-cards={layout.cards.length} data-preset={layout.preset}>
      <section className="studio-bar card" data-testid="studio-presets" aria-label="Starter presets">
        <div className="studio-name">
          <LayoutTemplate size={18} aria-hidden="true" />
          <input value={layout.name} maxLength={80} aria-label="Dashboard name" onChange={(e) => setLayout({ ...layout, name: e.target.value })} />
        </div>
        <div className="studio-presets" role="group" aria-label="Start from a preset">
          {PRESETS.map((p) => (
            <button key={p.id} type="button" className="studio-preset" aria-pressed={layout.preset === p.id} onClick={() => pick(p.id)} title={p.blurb}>
              <strong>{p.name}</strong><small>{p.inspiration}</small>
            </button>
          ))}
        </div>
        <div className="studio-actions">
          {undo && <button type="button" className="btn sm" onClick={() => { setLayout(undo); setUndo(null) }}><RotateCcw size={15} aria-hidden="true" />Undo</button>}
          <button type="button" className="btn primary sm" data-testid="studio-export" onClick={openBrief}><FileJson size={15} aria-hidden="true" />Export layout brief</button>
        </div>
      </section>

      {brief && (
        <section className="card studio-brief" aria-label="Layout brief">
          <div className="studio-brief-head">
            <h2>Layout brief</h2>
            <button type="button" className="btn sm" onClick={copy}><ClipboardCopy size={15} aria-hidden="true" />{copied ? 'Copied' : 'Copy Markdown'}</button>
            <button type="button" className="btn sm" onClick={() => download(`${slug(layout.name)}.md`, brief.markdown, 'text/markdown')}><Download size={15} aria-hidden="true" />Download .md</button>
            <button type="button" className="btn sm" onClick={() => download(`${slug(layout.name)}.json`, brief.json, 'application/json')}><Download size={15} aria-hidden="true" />Download .json</button>
            <button type="button" className="tool" aria-label="Close the brief" onClick={() => setBrief(null)}><X size={16} aria-hidden="true" /></button>
          </div>
          <textarea readOnly value={brief.markdown} aria-label="The brief, as Markdown" />
        </section>
      )}

      <div className="studio-main">
        <aside className="studio-palette card" data-testid="studio-palette" aria-label="Widgets">
          <h2>Widgets</h2>
          <p className="muted small">Drag onto the grid, or add at the end.</p>
          <ul>
            {WIDGET_IDS.map((id) => (
              <li key={id} draggable onDragStart={(e) => { e.dataTransfer.setData(WIDGET_MIME, id); e.dataTransfer.effectAllowed = 'copy' }} className={id === 'custom_box' ? 'wire' : undefined}>
                <span><strong>{WIDGETS[id].title}</strong><small className="muted">{WIDGETS[id].blurb}</small></span>
                <button type="button" className="btn sm" onClick={() => change(addCard(layout, id))} aria-label={`Add ${WIDGETS[id].title}`}><Plus size={14} aria-hidden="true" />Add</button>
              </li>
            ))}
          </ul>
        </aside>

        <section className="studio-grid" data-testid="studio-grid" aria-label="Dashboard grid" onDragOver={allow('end')} onDrop={dropOn(null)} onDragLeave={() => setOver(null)}>
          {layout.cards.map((c, i) => (
            <article key={c.id} className={`studio-card card h-${c.h}${c.widget === 'custom_box' ? ' wire' : ''}${over === c.id ? ' over' : ''}`} style={{ gridColumn: `span ${c.w}` }}
              data-card={c.id} data-widget={c.widget} data-w={c.w} data-h={c.h}
              onDragOver={(e) => { e.stopPropagation(); allow(c.id)(e) }} onDrop={(e) => { e.stopPropagation(); dropOn(c.id)(e) }}>
              <header className="studio-card-head">
                <span className="studio-grip" draggable aria-hidden="true" title="Drag to move"
                  onDragStart={(e) => { dragging.current = c.id; e.dataTransfer.setData(CARD_MIME, c.id); e.dataTransfer.effectAllowed = 'move'; const card = e.currentTarget.closest('article'); if (card) e.dataTransfer.setDragImage(card, 24, 16) }} onDragEnd={() => { dragging.current = null; setOver(null) }}>
                  <GripVertical size={15} />
                </span>
                {c.widget === 'custom_box'
                  ? <input className="studio-title" value={c.title} maxLength={80} aria-label="Box title" onChange={(e) => change(updateCard(layout, c.id, { title: e.target.value }))} />
                  : <h3 className="studio-title">{c.title}</h3>}
                <div className="studio-tools">
                  <span className="studio-seg" role="group" aria-label="Width in columns">
                    {WIDTHS.map((w) => <button key={w} type="button" aria-pressed={c.w === w} onClick={() => change(updateCard(layout, c.id, { w }))} title={`${w} of 12 columns`}>{w}</button>)}
                  </span>
                  <span className="studio-seg" role="group" aria-label="Height">
                    {HEIGHTS.map((h) => <button key={h} type="button" aria-pressed={c.h === h} onClick={() => change(updateCard(layout, c.id, { h }))}>{h[0].toUpperCase()}</button>)}
                  </span>
                  <button type="button" className="tool" aria-label={`Move ${c.title} back`} disabled={i === 0} onClick={() => change(nudgeCard(layout, c.id, -1))}><ArrowLeft size={14} aria-hidden="true" /></button>
                  <button type="button" className="tool" aria-label={`Move ${c.title} forward`} disabled={i === layout.cards.length - 1} onClick={() => change(nudgeCard(layout, c.id, 1))}><ArrowRight size={14} aria-hidden="true" /></button>
                  <button type="button" className="tool" aria-label={`Duplicate ${c.title}`} onClick={() => change(duplicateCard(layout, c.id))}><Copy size={14} aria-hidden="true" /></button>
                  <button type="button" className="tool" aria-label={`Delete ${c.title}`} onClick={() => change(removeCard(layout, c.id), true)}><Trash2 size={14} aria-hidden="true" /></button>
                </div>
              </header>
              <div className="studio-body">{body(c)}</div>
            </article>
          ))}
          <div className={`studio-drop${over === 'end' ? ' over' : ''}`} style={{ gridColumn: 'span 12' }} aria-hidden={layout.cards.length > 0}>
            {layout.cards.length ? 'Drop a widget here to add it at the end' : 'Blank canvas: drag a widget here, or press Add in the palette'}
          </div>
        </section>
      </div>
    </div>
  )
}
