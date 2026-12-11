'use client'
// Spec 0076: a loop graph on /loops, drawn from loop-graph-layout.ts. Each step a rounded card with its kind's accent
// bar, its kind badge (▶ on the entry), its full id and a status pill (who runs it, or how the run ends there); each
// judge panel a card holding its judges; each retry loop a titled frame around its body, which a click on the title
// folds into one sub-loop card and back. Edges are curves in the gutters and channels between cards, retries arcs over
// them, each with its verdict's pill. The toolbar zooms in and out, fits the drawing and resets it; Ctrl or Cmd with the
// wheel zooms at the pointer, a drag on the background pans. A step or an edge is picked by a click, or by Enter or Space
// on it: its edges light, the rest dim, the above-the-fold HUD summarizes the pick, and the Node & Edge Inspector beside
// or under the drawing says what the graph file holds. Colours are the theme's tokens; nothing is fetched.
// Spec 0079: edges run one gutter at a time through placeholders; a graph's live run perches the live agent sprite on
// its step's card, and the inspector names the run. Read-only Run Overlay highlights historical runs statically without
// ever invoking the live-only sprite.
import Link from 'next/link'
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Crosshair, Maximize2, Minus, Plus, RotateCcw, X } from 'lucide-react'
import { KIND_LABEL, inspectNode, type Topology } from '@/lib/graph-layout'
import { SPRITE_LABEL, type GraphLive } from '@/lib/live-agents'
import { LiveAgentBadge, LiveAgentSprite } from './LiveAgentSprite'
import { layoutLoopGraph, loopBodies, type LoopEdge, type LoopLayout, type LoopNode, type Rect } from '@/lib/loop-graph-layout'
import {
  formatRunTimestamp, isEditableTarget, overlayNodeState, panViewToNode, resolveGraphShortcut,
  type RunOverlayState,
} from '@/lib/loop-explorer-helpers'

/** The smallest scale a card's id still reads at: below it the drawing opens at this scale on its entry end, else whole. */
const READABLE = 0.5
const PAN_MS = 180
type Pick = { type: 'node' | 'edge'; id: string } | null
const ROUTE_TEXT: Record<LoopEdge['route'], string> = {
  adjacent: 'to the next column', straight: 'along its row', channel: 'through a channel between rows', back: 'a retry, arcing back over the graph', return: 'a retry, running back through the columns', self: 'back to the same step',
}

function reducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduced') return true
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }
  return false
}

export function LoopGraphSvg({ topology, idPrefix, label, live = null, asOf = null, overlay = null, initialSelection = null }: {
  topology: Topology; idPrefix: string; label: string
  /** Spec 0079: this graph's newest live run (live-agents.ts's graphLive), whose agent perches on its step's card. */
  live?: GraphLive | null
  /** When the runs were read (the server's clock), for the live run's elapsed time. */
  asOf?: string | null
  /** Read-only historical run overlay (static highlight only; never triggers LiveAgentSprite). */
  overlay?: RunOverlayState | null
  /** Optional initial node/edge pick. */
  initialSelection?: Pick
}) {
  const [collapsed, setCollapsed] = useState<string[]>([])
  const l: LoopLayout = useMemo(() => layoutLoopGraph(topology, { collapsed }), [topology, collapsed])
  const bodies = useMemo(() => loopBodies(topology), [topology])
  const fit: Rect = useMemo(() => ({ x: l.x, y: l.y, w: l.width, h: l.height }), [l.x, l.y, l.width, l.height])
  const [view, setView] = useState<Rect | null>(null)
  const [autoZoomed, setAutoZoomed] = useState(false)
  const vb = view ?? fit
  const vbRef = useRef(vb); vbRef.current = vb
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<{ x: number; y: number; vb: Rect; id: number } | null>(null)
  const panRaf = useRef<number | null>(null)
  const [sel, setSel] = useState<Pick>(initialSelection)

  const cancelPan = () => {
    if (panRaf.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(panRaf.current)
    panRaf.current = null
  }
  useEffect(() => () => cancelPan(), [])

  // Pixels per drawing unit, and where a client point falls in the drawing (the SVG keeps its aspect, centred).
  const scaleOf = (r: DOMRect, v: Rect) => Math.max(v.w / Math.max(1, r.width), v.h / Math.max(1, r.height))
  const toSvg = (cx: number, cy: number, v: Rect): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect(), s = scaleOf(r, v)
    return [v.x + (cx - r.left - (r.width - v.w / s) / 2) * s, v.y + (cy - r.top - (r.height - v.h / s) / 2) * s]
  }
  const zoomAt = (f: number, cx?: number, cy?: number) => {
    cancelPan()
    setAutoZoomed(false)
    const v = vbRef.current
    const w = Math.min(fit.w * 4, Math.max(fit.w / 8, v.w / f)), h = v.h * (w / v.w)
    const [px, py] = cx !== undefined && cy !== undefined && svgRef.current ? toSvg(cx, cy, v) : [v.x + v.w / 2, v.y + v.h / 2]
    setView({ x: px - (px - v.x) * (w / v.w), y: py - (py - v.y) * (h / v.h), w, h })
  }
  const fitScreen = () => {
    cancelPan()
    setAutoZoomed(false)
    setView(null)
  }
  const resetAll = () => {
    cancelPan()
    setAutoZoomed(false)
    setView(null)
    setCollapsed([])
    setSel(null)
  }

  const panToNode = (id: string) => {
    const targetCard =
      l.nodes.find((n) => n.id === id)
      ?? l.nodes.find((n) => n.judges.some((j) => j.id === id))
      ?? l.nodes.find((n) => n.sub?.members.includes(id))
      ?? null
    if (!targetCard) return
    const start = vbRef.current
    const target = panViewToNode(targetCard, start, fit)
    if (Math.abs(target.x - start.x) < 0.5 && Math.abs(target.y - start.y) < 0.5) return
    cancelPan()
    setAutoZoomed(false)
    if (reducedMotion() || typeof requestAnimationFrame !== 'function' || typeof performance === 'undefined') {
      setView(target)
      return
    }
    const t0 = performance.now()
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / PAN_MS)
      const ease = 1 - Math.pow(1 - p, 3)
      setView({
        x: start.x + (target.x - start.x) * ease,
        y: start.y + (target.y - start.y) * ease,
        w: target.w,
        h: target.h,
      })
      if (p < 1) panRaf.current = requestAnimationFrame(step)
      else panRaf.current = null
    }
    panRaf.current = requestAnimationFrame(step)
  }

  const jump = (id: string) => {
    setSel({ type: 'node', id })
    panToNode(id)
  }

  const lRef = useRef(l); lRef.current = l

  // A graph too wide to read whole on this screen (a phone, or a long flat graph) opens at a readable scale on its entry
  // end; Fit to screen shows it whole. Keyed only on `topology` so folding/expanding nested loops preserves user pan/zoom.
  useEffect(() => {
    const cur = lRef.current
    const r = svgRef.current?.getBoundingClientRect()
    if (!r || r.width <= 0 || r.height <= 0) return
    const fitScale = Math.min(r.width / cur.width, r.height / cur.height)
    if (fitScale >= READABLE) {
      setView(null)
      setAutoZoomed(false)
      return
    }
    const w = r.width / READABLE, h = r.height / READABLE
    setView({ x: cur.x, y: cur.y + Math.min(0, (cur.height - h) / 2), w, h })
    setAutoZoomed(true)
  }, [topology])
  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const wheel = (e: WheelEvent) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY) }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  })
  // Scoped keyboard shortcuts on the graph stage: +/= zoom in, - zoom out, 0 fit, Esc clear selection.
  // Ignores editable inputs and native interactive controls (buttons/links) so outside/toolbar controls are never hijacked.
  const onStageKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isEditableTarget(e.target)) return
    const targetEl = e.target as Element | null
    const onNativeControl = Boolean(targetEl && typeof targetEl.closest === 'function' && targetEl.closest('button, a, summary'))
    const action = resolveGraphShortcut(e.key, { ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey })
    if (!action) return
    if (action === 'clear') { setSel(null); return }
    if (onNativeControl) return
    if (action === 'zoom-in') { e.preventDefault(); zoomAt(1.25) }
    else if (action === 'zoom-out') { e.preventDefault(); zoomAt(1 / 1.25) }
    else if (action === 'reset-fit') { e.preventDefault(); fitScreen() }
  }

  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest('.lg-hit')) return
    cancelPan()
    drag.current = { x: e.clientX, y: e.clientY, vb, id: e.pointerId }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    setAutoZoomed(false)
    const s = scaleOf(e.currentTarget.getBoundingClientRect(), d.vb)
    setView({ ...d.vb, x: d.vb.x - (e.clientX - d.x) * s, y: d.vb.y - (e.clientY - d.y) * s })
  }
  const onUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current
    drag.current = null
    // A click (no drag) on the background clears the pick.
    if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4 && !(e.target as Element).closest('.lg-hit')) setSel(null)
  }

  const toggle = (id: string) => { setCollapsed((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id])); setSel(null) }
  const foldAll = () => { setCollapsed(bodies.map((b) => b.id)); setSel(null) }
  const expandAll = () => { setCollapsed([]); setSel(null) }
  const pick = (p: NonNullable<Pick>) => setSel((cur) => (cur && cur.type === p.type && cur.id === p.id ? null : p))
  const keys = (p: NonNullable<Pick>, act?: () => void) => (ev: KeyboardEvent) => {
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); (act ?? (() => pick(p)))() }
    else if (ev.key === 'Escape') setSel(null)
  }

  const node = sel?.type === 'node' ? l.nodes.find((n) => n.id === sel.id) ?? null : null
  const pickedJudge = sel?.type === 'node' && !node ? inspectNode(topology, sel.id) : null
  const pickedPanelId = pickedJudge?.panel ?? null
  const edge = sel?.type === 'edge' ? l.edges.find((e) => e.key === sel.id) ?? null : null
  const activeCardId = node?.id ?? pickedPanelId
  const lit = new Set<string>(activeCardId ? l.edges.filter((e) => e.from === activeCardId || e.to === activeCardId).map((e) => e.key) : edge ? [edge.key] : [])
  const near = new Set<string>(activeCardId ? [activeCardId, ...l.edges.filter((e) => lit.has(e.key)).flatMap((e) => [e.from, e.to])] : edge ? [edge.from, edge.to] : [])
  const focus = Boolean(node || pickedJudge || edge)
  const overlayPairs = useMemo(() => new Set(overlay?.highlightedEdgePairs ?? []), [overlay])
  const edgeCls = (e: LoopEdge) => {
    const ov = overlay && overlayPairs.has(`${e.from}->${e.to}`) ? ` lg-ov-edge lg-ov-${overlay.tone}` : ''
    const f = focus ? (lit.has(e.key) ? ' lg-lit' : ' lg-dim') : ''
    return `${ov}${f}`
  }
  const arrow = `${idPrefix}-arrow`
  const zoomPct = Math.round((fit.w / vb.w) * 100)
  const counts = { loops: bodies.length, panels: topology.panels.length }
  const allFolded = bodies.length > 0 && bodies.every((b) => collapsed.includes(b.id))
  const anyFolded = collapsed.length > 0
  // Spec 0079: the card the live agent perches on (live runs only).
  const perch = live ? l.nodes.find((n) => n.id === live.perch) ?? l.nodes.find((n) => n.sub?.members.includes(live.perch)) ?? null : null
  // Read-only run overlay focus card (static styling only; never triggers live sprite).
  const overlayFocusCard = overlay ? l.nodes.find((n) => overlayNodeState(n, overlay) === 'focus') ?? null : null
  const overlayBadgeW = overlay ? Math.max(88, Math.ceil(overlay.badgeText.length * 6.5 + 18)) : 0
  const overlayOnLiveCard = Boolean(live && perch && overlayFocusCard && perch.id === overlayFocusCard.id)

  const selectedInspection = node && !node.sub ? inspectNode(topology, node.id) : pickedJudge

  return (
    <div className="lg" data-testid="loop-graph" data-graph={label}>
      <div className="lg-stage-wrap" onKeyDown={onStageKeyDown}>
        <div className="lg-toolbar" role="toolbar" aria-label="Zoom and fit">
          <button type="button" className="tool" aria-label="Zoom in" onClick={() => zoomAt(1.25)}><Plus size={15} aria-hidden="true" /></button>
          <button type="button" className="tool" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.25)}><Minus size={15} aria-hidden="true" /></button>
          <span className="lg-zoom" aria-live="polite">{zoomPct}%</span>
          <button type="button" className="btn sm" onClick={fitScreen}><Maximize2 size={14} aria-hidden="true" />Fit to screen</button>
          <button type="button" className="btn sm" onClick={resetAll}><RotateCcw size={14} aria-hidden="true" />Reset</button>
          {autoZoomed && (
            <button type="button" className="lg-autozoom" data-testid="loop-autozoom-cue" onClick={fitScreen}>
              Zoomed to entry · Fit
            </button>
          )}
          {bodies.length > 0 && (
            <span className="lg-folds" role="group" aria-label="Nested loops">
              <button type="button" className="lg-fold lg-fold-bulk" data-testid="loop-fold-all" disabled={allFolded} onClick={foldAll}>Fold all</button>
              <button type="button" className="lg-fold lg-fold-bulk" data-testid="loop-expand-all" disabled={!anyFolded} onClick={expandAll}>Expand all</button>
              {bodies.map((b) => (
                <button key={b.id} type="button" className="lg-fold" aria-pressed={collapsed.includes(b.id)} onClick={() => toggle(b.id)} title={b.members.join(' → ')}>
                  ↻ {b.members[0]}{b.maxRounds ? ` ≤${b.maxRounds}` : ''} · {collapsed.includes(b.id) ? 'folded' : 'open'}
                </button>
              ))}
            </span>
          )}
          <span className="lg-hint muted small">Ctrl/⌘ + wheel · drag · + / - / 0 · Esc</span>
        </div>
        {(node || pickedJudge || edge) && (
          <div className="lg-hud" data-testid="loop-selection-hud" role="region" aria-label="Selected step or edge">
            {node?.sub ? (
              <>
                <span className="lg-kind k-subloop">sub-loop</span>
                <code className="lg-hud-id">{node.id}</code>
                <span className="muted small">{node.sub.members.length} folded steps{node.sub.maxRounds ? ` · ≤${node.sub.maxRounds} rounds` : ''}</span>
                <span className="lg-hud-actions">
                  <button type="button" className="btn sm" onClick={() => toggle(node.id)}>Expand</button>
                  <button type="button" className="btn sm" onClick={() => panToNode(node.id)}><Crosshair size={13} aria-hidden="true" />Center</button>
                  <button type="button" className="tool" aria-label="Close selection HUD" onClick={() => setSel(null)}><X size={14} aria-hidden="true" /></button>
                </span>
              </>
            ) : selectedInspection ? (
              <>
                <span className={`lg-kind k-${selectedInspection.kind}`}>{KIND_LABEL[selectedInspection.kind]}</span>
                <code className="lg-hud-id">{selectedInspection.id}</code>
                {selectedInspection.entry && <span className="chip">entry</span>}
                <span className="lg-hud-meta small">
                  {selectedInspection.outgoing.length > 0 ? (
                    <>
                      {selectedInspection.outgoing.slice(0, 3).map((t, i) => (
                        <span key={`${t.other}-${i}`} className={`lg-hud-hop${t.on ? ` on-${t.on}` : ''}`}>
                          <span className="muted">{t.text}</span> → <button type="button" className="g-jump" onClick={() => jump(t.other)}>{t.other}</button>
                        </span>
                      ))}
                      {selectedInspection.outgoing.length > 3 && <span className="muted">+{selectedInspection.outgoing.length - 3} more</span>}
                    </>
                  ) : selectedInspection.panel ? (
                    <>in <button type="button" className="g-jump" onClick={() => jump(selectedInspection.panel!)}>{selectedInspection.panel}</button></>
                  ) : (
                    <span className="muted">{selectedInspection.kind === 'deliver' || selectedInspection.kind === 'abort' ? 'run ends here' : 'no outgoing edge'}</span>
                  )}
                </span>
                <span className="lg-hud-actions">
                  <button type="button" className="btn sm" onClick={() => panToNode(selectedInspection.id)}><Crosshair size={13} aria-hidden="true" />Center</button>
                  <button type="button" className="tool" aria-label="Close selection HUD" onClick={() => setSel(null)}><X size={14} aria-hidden="true" /></button>
                </span>
              </>
            ) : edge ? (
              <>
                <span className={`lg-kind lg-edge-kind${edge.on ? ` on-${edge.on}` : ''}`}>edge</span>
                <strong className="lg-hud-verdict">{edge.label || 'then'}</strong>
                <span className="lg-hud-meta small">
                  <button type="button" className="g-jump" onClick={() => jump(edge.from)}>{edge.from}</button>
                  <span className="muted" aria-hidden="true">→</span>
                  <button type="button" className="g-jump" onClick={() => jump(edge.to)}>{edge.to}</button>
                  {edge.exhausted && <span className="chip">retries exhausted</span>}
                </span>
                <span className="lg-hud-actions">
                  <button type="button" className="tool" aria-label="Close selection HUD" onClick={() => setSel(null)}><X size={14} aria-hidden="true" /></button>
                </span>
              </>
            ) : null}
          </div>
        )}
        <div className="lg-stage" style={{ ['--lg-ratio' as string]: (l.height / l.width).toFixed(4) }}>
          <svg ref={svgRef} className={`lg-svg${focus ? ' lg-focus' : ''}`} viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} preserveAspectRatio="xMidYMid meet"
            role="group" tabIndex={0} aria-labelledby={`${idPrefix}-title`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { drag.current = null }}>
            <title id={`${idPrefix}-title`}>{label}</title>
            <defs>
              <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" className="lg-arrow" />
              </marker>
            </defs>
            <g className="lg-frames">
              {l.frames.filter((f) => f.kind === 'retry-loop').map((f) => (
                <g key={f.id} className="lg-frame" data-frame={f.id}>
                  <rect x={f.x} y={f.y} width={f.w} height={f.h} rx={14} className="lg-frame-box" />
                  <g className="lg-hit lg-frame-head" role="button" tabIndex={0} aria-expanded="true" aria-label={`${f.title}: ${f.members.join(', ')}. Fold into one sub-loop card`}
                    onClick={(ev) => { ev.stopPropagation(); toggle(f.id) }} onKeyDown={keys({ type: 'node', id: f.id }, () => toggle(f.id))}>
                    <rect x={f.header.x} y={f.header.y} width={f.header.w} height={f.header.h} rx={10} className="lg-frame-pill" />
                    <text x={f.header.x + 10} y={f.header.y + 14} className="lg-frame-text">↻ {f.title} ▾</text>
                  </g>
                </g>
              ))}
            </g>
            <g className="lg-edges">
              {l.edges.map((e) => (
                <g key={e.key} className={`lg-edge r-${e.route}${e.exhausted ? ' lg-exhausted' : ''}${e.on ? ` on-${e.on}` : ''}${edgeCls(e)}`}>
                  <path d={e.path} className="lg-line" markerEnd={`url(#${arrow})`} />
                  <path d={e.path} className="lg-hit lg-edge-hit" onClick={(ev) => { ev.stopPropagation(); pick({ type: 'edge', id: e.key }) }} />
                </g>
              ))}
            </g>
            <g className="lg-nodes">
              {l.nodes.map((n) => (
                <Card
                  key={n.id}
                  n={n}
                  sel={activeCardId === n.id}
                  dim={focus && !near.has(n.id)}
                  sub={n.sub ? () => toggle(n.id) : null}
                  live={perch?.id === n.id}
                  overlayState={overlayNodeState(n, overlay)}
                  overlayTone={overlay?.tone ?? null}
                  onPick={() => pick({ type: 'node', id: n.id })}
                  onKeys={keys({ type: 'node', id: n.id })}
                  pickJudge={(j) => pick({ type: 'node', id: j })}
                />
              ))}
            </g>
            {live && perch && (
              <g className="lg-live-perch" data-testid="loop-live-perch" data-perch={perch.id} data-run={live.run_id} transform={`translate(${perch.x + perch.w - 150},${perch.y - 30})`}>
                <rect x={0} y={8} width={112} height={18} rx={9} className="lg-live-tag" />
                <text x={10} y={21} className="lg-live-text">● LIVE · {SPRITE_LABEL[live.state]}</text>
                <LiveAgentSprite state={live.state} label={`${live.run_id} ${SPRITE_LABEL[live.state]} at ${live.node ?? perch.id}`} size={32} inline={{ x: 116, y: 0 }} />
              </g>
            )}
            {overlay && overlayFocusCard && (
              <g
                className={`lg-overlay-badge t-${overlay.tone}`}
                data-testid="loop-overlay-badge"
                data-overlay-run={overlay.runId}
                data-overlay-node={overlayFocusCard.id}
                transform={`translate(${overlayOnLiveCard ? overlayFocusCard.x + 12 : overlayFocusCard.x + overlayFocusCard.w - overlayBadgeW},${overlayFocusCard.y - 22})`}
              >
                <rect x={0} y={0} width={overlayBadgeW} height={18} rx={9} className="lg-overlay-pill" />
                <text x={overlayBadgeW / 2} y={12.5} textAnchor="middle" className="lg-overlay-text">{overlay.badgeText}</text>
              </g>
            )}
            <g className="lg-labels">
              {l.edges.filter((e) => e.labelRect).map((e) => (
                <g key={e.key} className={`lg-hit lg-pill-g${e.on ? ` on-${e.on}` : ''}${e.exhausted ? ' lg-exhausted' : ''}${edgeCls(e)}`} role="button" tabIndex={0}
                  aria-pressed={edge?.key === e.key} aria-label={`Edge ${e.from} to ${e.to}, ${e.label}`}
                  onClick={(ev) => { ev.stopPropagation(); pick({ type: 'edge', id: e.key }) }} onKeyDown={keys({ type: 'edge', id: e.key })}>
                  <rect x={e.labelRect!.x} y={e.labelRect!.y} width={e.labelRect!.w} height={e.labelRect!.h} rx={9} className="lg-pill" />
                  <text x={e.labelRect!.x + e.labelRect!.w / 2} y={e.labelRect!.y + 12.5} textAnchor="middle" className="lg-pill-text">{e.label}</text>
                </g>
              ))}
            </g>
          </svg>
        </div>
      </div>
      <aside className="lg-inspector" aria-label="Node and edge inspector" aria-live="polite" data-testid="loop-inspector">
        <div className="lg-insp-head">
          <h3>Node &amp; Edge Inspector</h3>
          {sel && <button type="button" className="tool" aria-label="Clear the pick" onClick={() => setSel(null)}><X size={15} aria-hidden="true" /></button>}
        </div>
        {node ? <NodeInfo n={node} topology={topology} jump={jump} unfold={() => toggle(node.id)} />
          : pickedJudge ? <NodeInfo n={{ id: pickedJudge.id, sub: null }} topology={topology} jump={jump} unfold={() => undefined} />
          : edge ? <EdgeInfo e={edge} jump={jump} />
          : (
            <>
              {live && (
                <p className="small lg-live-note" data-testid="loop-live-note">
                  <LiveAgentBadge state={live.state} label={`${live.run_id} ${SPRITE_LABEL[live.state]}`} node={live.node} steps={live.steps} since={live.created_at} asOf={asOf ?? live.updated_at} />{' '}
                  <Link href={`/runs/${encodeURIComponent(live.run_id)}`}>{live.run_id}</Link>{live.count > 1 && <span className="muted"> and {live.count - 1} more live</span>}
                </p>
              )}
              {overlay && (
                <p className={`small lg-overlay-note t-${overlay.tone}`} data-testid="loop-overlay-note">
                  <strong>Run overlay:</strong> <Link href={`/runs/${encodeURIComponent(overlay.runId)}`}>{overlay.runId}</Link> · {overlay.status} · {formatRunTimestamp(overlay.timestamp)} · at <code>{overlay.reportedNodeId ?? overlay.focusNodeId}</code>
                  {overlay.stepCount != null && ` · ${overlay.stepCount} ${overlay.stepCount === 1 ? 'step' : 'steps'}`}
                </p>
              )}
              <p className="muted small">Pick a step, a judge or an edge&apos;s pill (click it, or focus it and press Enter) for what the graph file says about it.</p>
              <dl className="lg-summary">
                <div><dt>Steps</dt><dd>{topology.nodes.length}</dd></div>
                <div><dt>Edges</dt><dd>{topology.edges.length}</dd></div>
                <div><dt>Retry loops</dt><dd>{counts.loops}</dd></div>
                <div><dt>Judge panels</dt><dd>{counts.panels}</dd></div>
              </dl>
              <ul className="lg-legend small">
                {(['worker', 'judge', 'script', 'diamond', 'ask', 'deliver', 'abort', 'panel'] as const).map((k) => <li key={k} className={`k-${k}`}><span className="lg-sw" aria-hidden="true" />{KIND_LABEL[k]}</li>)}
                <li className="k-subloop"><span className="lg-sw" aria-hidden="true" />sub-loop</li>
              </ul>
            </>
          )}
      </aside>
    </div>
  )
}

function Card({ n, sel, dim, sub, live = false, overlayState = null, overlayTone = null, onPick, onKeys, pickJudge }: {
  n: LoopNode; sel: boolean; dim: boolean; sub: (() => void) | null; live?: boolean
  overlayState?: 'focus' | 'path' | null; overlayTone?: RunOverlayState['tone'] | null
  onPick: () => void; onKeys: (e: KeyboardEvent) => void; pickJudge: (id: string) => void
}) {
  const badgeW = Math.ceil(n.badge.length * 6.3 + 14), pillW = n.pill ? Math.ceil(n.pill.length * 6.3 + 14) : 0
  const ovCls = overlayState && overlayTone ? ` lg-ov-${overlayState} lg-ov-${overlayTone}` : ''
  return (
    <g className={`lg-hit lg-node k-${n.kind}${n.entry ? ' lg-entry' : ''}${n.lane ? ' lg-lane' : ''}${sel ? ' lg-sel' : ''}${dim ? ' lg-dim' : ''}${live ? ' lg-live' : ''}${ovCls}`} transform={`translate(${n.x},${n.y})`}
      role="button" tabIndex={0} aria-pressed={sel} aria-label={`${n.text}, ${n.kind === 'subloop' ? 'folded sub-loop' : KIND_LABEL[n.kind]}${n.pill ? `, ${n.pill}` : ''}`} data-node={n.id}
      onClick={(ev) => { ev.stopPropagation(); onPick() }} onDoubleClick={sub ? (ev) => { ev.stopPropagation(); sub() } : undefined} onKeyDown={onKeys}>
      <title>{n.text}</title>
      {n.kind === 'subloop' && <rect x={6} y={6} width={n.w} height={n.h} rx={10} className="lg-card lg-stack" />}
      <rect width={n.w} height={n.h} rx={10} className="lg-card" />
      <rect x={0} y={8} width={4} height={n.h - 16} rx={2} className="lg-rail" />
      <rect x={12} y={10} width={badgeW} height={18} rx={5} className="lg-badge" />
      <text x={19} y={23} className="lg-badge-text">{n.badge}</text>
      {n.pill && (
        <>
          <rect x={n.w - 12 - pillW} y={10} width={pillW} height={18} rx={9} className="lg-status" />
          <text x={n.w - 12 - pillW / 2} y={23} textAnchor="middle" className="lg-status-text">{n.pill}</text>
        </>
      )}
      <text x={15} y={50} className="lg-id">{n.text}</text>
      {n.judges.map((j) => (
        <g key={j.id} className="lg-judge" transform={`translate(${j.x - n.x},${j.y - n.y})`} role="button" tabIndex={0} aria-label={`${j.id}, judge`}
          onClick={(ev) => { ev.stopPropagation(); pickJudge(j.id) }} onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); pickJudge(j.id) } }}>
          <rect width={j.w} height={j.h} rx={10} className="lg-judge-box" />
          <text x={10} y={14} className="lg-judge-text">⚖ {j.id}</text>
        </g>
      ))}
    </g>
  )
}

function NodeInfo({ n, topology, jump, unfold }: { n: { id: string; sub: LoopNode['sub'] }; topology: Topology; jump: (id: string) => void; unfold: () => void }) {
  if (n.sub) return (
    <div className="lg-insp-body">
      <p className="lg-insp-title"><span className="lg-kind k-subloop">sub-loop</span> <code>{n.id}</code></p>
      <p className="small">{n.sub.members.length} steps folded into one card{n.sub.maxRounds ? `, retried at most ${n.sub.maxRounds} ${n.sub.maxRounds === 1 ? 'round' : 'rounds'}` : ''}.</p>
      <ol className="lg-members small">{n.sub.members.map((m) => <li key={m}><code>{m}</code></li>)}</ol>
      <button type="button" className="btn sm" onClick={unfold}>Expand loop</button>
    </div>
  )
  const ins = inspectNode(topology, n.id)
  if (!ins) return <p className="muted small">The graph file says nothing more about {n.id}.</p>
  return (
    <div className="lg-insp-body">
      <p className="lg-insp-title"><span className={`lg-kind k-${ins.kind}`}>{KIND_LABEL[ins.kind]}</span> <code>{ins.id}</code>{ins.entry && <span className="chip">entry</span>}</p>
      {ins.panel && <p className="small muted">In panel <button type="button" className="g-jump" onClick={() => jump(ins.panel!)}>{ins.panel}</button></p>}
      {ins.facts.length ? <dl className="kv small">{ins.facts.map((f) => <Fragment key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></Fragment>)}</dl>
        : <p className="muted small">The graph file gives no description for this step.</p>}
      {ins.join && <><p className="small"><strong>{ins.join}</strong></p><ul className="lg-members small">{ins.members.map((j) => <li key={j}><button type="button" className="g-jump" onClick={() => jump(j)}>{j}</button></li>)}</ul></>}
      <h4>Goes to</h4>
      {ins.outgoing.length ? <ul className="g-trans small">{ins.outgoing.map((t, i) => <li key={i} className={t.on ? `on-${t.on}` : undefined}><span className="g-on">{t.text}</span> → <button type="button" className="g-jump" onClick={() => jump(t.other)}>{t.other}</button></li>)}</ul>
        : <p className="muted small">{ins.kind === 'deliver' || ins.kind === 'abort' ? 'None: the run ends here.' : ins.panel ? 'Its panel decides where the run goes next.' : 'None.'}</p>}
      {ins.incoming.length > 0 && <><h4>Comes from</h4><ul className="g-trans small">{ins.incoming.map((t, i) => <li key={i} className={t.on ? `on-${t.on}` : undefined}><button type="button" className="g-jump" onClick={() => jump(t.other)}>{t.other}</button> <span className="g-on">{t.text}</span></li>)}</ul></>}
    </div>
  )
}

function EdgeInfo({ e, jump }: { e: LoopEdge; jump: (id: string) => void }) {
  return (
    <div className="lg-insp-body">
      <p className="lg-insp-title"><span className={`lg-kind lg-edge-kind${e.on ? ` on-${e.on}` : ''}`}>edge</span> {e.label || 'then'}</p>
      <dl className="kv small">
        <dt>From</dt><dd><button type="button" className="g-jump" onClick={() => jump(e.from)}>{e.from}</button></dd>
        <dt>To</dt><dd><button type="button" className="g-jump" onClick={() => jump(e.to)}>{e.to}</button></dd>
        <dt>On</dt><dd>{e.on ?? 'always (no verdict)'}</dd>
        <dt>Max rounds</dt><dd>{e.maxRounds ?? 'not capped on this edge'}</dd>
        <dt>Exhausted</dt><dd>{e.exhausted ? 'yes: taken once the retries run out' : 'no'}</dd>
        <dt>Drawn</dt><dd>{ROUTE_TEXT[e.route]}</dd>
      </dl>
    </div>
  )
}
