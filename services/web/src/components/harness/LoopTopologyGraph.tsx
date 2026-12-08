'use client'
// Spec 0064, XR-M42 (large force graph): every loop graph, the agents its nodes run as and the tools its nodes call
// (script checks, judge criteria, branch engines, delivery actions), as one force-directed topology from the graph
// definitions themselves (src/lib/loop-topology.ts). The layout is settled before the first paint, seeded from the ids,
// so the server's markup already holds every node in place. Drag a node to move and pin it (double-click, or Enter, lets
// it go); drag the background to pan; the wheel or a pinch zooms about the pointer; the buttons zoom for a keyboard.
// Hovering or focusing a node lights it and its 1-hop neighbours and dims the rest; arrow keys nudge a focused node.
// While a node is dragged the simulation reheats gently (requestAnimationFrame, no timer); under reduced motion nothing
// ticks: the node goes where it is put and the rest stay still.
// Spec 0068: the loops' and agents' labels are placed clear of each other and of the dots (placeLabels), and a tag hops
// across the busiest agents and loops (hopOrder), one every HOP_MS; it rests on the node hovered or focused, and under
// reduced motion it stays on that node or the busiest one and never moves by itself.
// Spec 0073 (XR-M42): a stem runs from the tag's caret to the rim of the node it names (placeHop's `stem`), so a tag
// lifted clear of the labels still points at its own node and at no other.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { GraphTopology } from '@/lib/loop-control'
import { HOP_MS, TOPO_H, TOPO_W, forceTick, hopOrder, neighbours, placeHop, placeLabels, settledSim, topologyLayout, type ForceSim, type TopoNode } from '@/lib/loop-topology'
import { useReducedMotion } from '../useHubActivityStream'
import { IdleNote } from '../interactions/parts'

const K_MIN = 0.5, K_MAX = 6
const REHEAT_FRAMES = 50
interface View { k: number; tx: number; ty: number }
const HOME: View = { k: 1, tx: 0, ty: 0 }
type Drag = { mode: 'node'; i: number; moved: boolean } | { mode: 'pan'; x: number; y: number } | { mode: 'pinch'; d: number; mx: number; my: number } | null

const zoomAt = (v: View, f: number, sx: number, sy: number): View => {
  const k = Math.max(K_MIN, Math.min(K_MAX, v.k * f)), r = k / v.k
  return { k, tx: sx - (sx - v.tx) * r, ty: sy - (sy - v.ty) * r }
}
const kindText = (n: TopoNode) => (n.kind === 'tool' ? `${n.toolKind} tool` : n.kind)

export function LoopTopologyGraph({ graphs }: { graphs: readonly GraphTopology[] }) {
  const t = useMemo(() => topologyLayout(graphs), [graphs])
  const settled = useMemo(() => placeLabels(t.nodes), [t])
  const index = useMemo(() => new Map(t.nodes.map((n, i) => [n.id, i])), [t])
  const reduced = useReducedMotion()
  // Positions live in the simulation (made on the first drag); until then the settled layout is drawn as it is.
  const sim = useRef<ForceSim | null>(null)
  const [, setFrame] = useState(0)
  const [view, setView] = useState<View>(HOME)
  const [hover, setHover] = useState<string | null>(null)
  const [focus, setFocus] = useState<string | null>(null)
  const [pins, setPins] = useState(0)
  const svg = useRef<SVGSVGElement | null>(null)
  const drag = useRef<Drag>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const heat = useRef({ frames: 0, raf: 0 })
  useEffect(() => { sim.current = null; setPins(0); setView(HOME) }, [t])
  // Spec 0068: the hopping tag's stops and where it is; it steps only with motion allowed and nothing pointed at.
  const hops = useMemo(() => hopOrder(t), [t])
  const [hop, setHop] = useState(0)
  const resting = hover !== null || focus !== null
  useEffect(() => {
    if (reduced || resting || hops.length < 2) return
    const id = setInterval(() => setHop((h) => (h + 1) % hops.length), HOP_MS)
    return () => clearInterval(id)
  }, [reduced, resting, hops])
  useEffect(() => () => cancelAnimationFrame(heat.current.raf), [])

  const ensureSim = () => (sim.current ??= settledSim(t))
  const px = (i: number) => (sim.current ? sim.current.x[i] : t.nodes[i].x)
  const py = (i: number) => (sim.current ? sim.current.y[i] : t.nodes[i].y)
  const redraw = () => setFrame((f) => f + 1)
  const reheat = () => {
    if (reduced) { redraw(); return }
    heat.current.frames = REHEAT_FRAMES
    if (heat.current.raf) return
    const step = () => {
      const s = sim.current
      if (!s || heat.current.frames <= 0) { heat.current.raf = 0; return }
      forceTick(s, 0.03 * (heat.current.frames / REHEAT_FRAMES))
      heat.current.frames--
      redraw()
      heat.current.raf = requestAnimationFrame(step)
    }
    heat.current.raf = requestAnimationFrame(step)
  }

  // The stage's own coordinates (the viewBox's) for a client point, and the graph's beneath the pan and zoom.
  const stagePoint = (cx: number, cy: number) => {
    const m = svg.current?.getScreenCTM()
    if (!m) return { x: cx, y: cy }
    const p = new DOMPoint(cx, cy).matrixTransform(m.inverse())
    return { x: p.x, y: p.y }
  }
  const viewRef = useRef(view)
  viewRef.current = view
  const world = (cx: number, cy: number) => { const p = stagePoint(cx, cy), v = viewRef.current; return { x: (p.x - v.tx) / v.k, y: (p.y - v.ty) / v.k } }

  // The wheel zooms about the pointer; React's wheel listener is passive, so this one is added by hand.
  useEffect(() => {
    const el = svg.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const p = stagePoint(e.clientX, e.clientY)
      setView((v) => zoomAt(v, Math.exp(-e.deltaY * 0.0015), p.x, p.y))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const pin = (i: number, on: boolean) => {
    const s = ensureSim()
    if (!!s.pinned[i] !== on) { s.pinned[i] = on ? 1 : 0; setPins((n) => n + (on ? 1 : -1)) }
  }
  const moveNode = (i: number, x: number, y: number) => {
    const s = ensureSim()
    pin(i, true)
    s.x[i] = Math.max(0, Math.min(TOPO_W, x)); s.y[i] = Math.max(0, Math.min(TOPO_H, y)); s.vx[i] = 0; s.vy[i] = 0
    reheat()
  }

  const onNodeDown = (i: number) => (e: ReactPointerEvent) => {
    e.stopPropagation()
    // Captured on the node itself, so its moves still bubble to the stage and a double-click still reaches it.
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    pointers.current.set(e.pointerId, stagePoint(e.clientX, e.clientY))
    drag.current = { mode: 'node', i, moved: false }
  }
  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    svg.current?.setPointerCapture?.(e.pointerId)
    const p = stagePoint(e.clientX, e.clientY)
    pointers.current.set(e.pointerId, p)
    if (pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()]
      drag.current = { mode: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }
    } else drag.current = { mode: 'pan', x: p.x, y: p.y }
  }
  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current
    if (!d || !pointers.current.has(e.pointerId)) return
    const p = stagePoint(e.clientX, e.clientY)
    pointers.current.set(e.pointerId, p)
    if (d.mode === 'node') { d.moved = true; const w = world(e.clientX, e.clientY); moveNode(d.i, w.x, w.y) }
    else if (d.mode === 'pan') { setView((v) => ({ ...v, tx: v.tx + p.x - d.x, ty: v.ty + p.y - d.y })); d.x = p.x; d.y = p.y }
    else if (pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()]
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
      setView((v) => { const z = zoomAt(v, dist / d.d, mx, my); return { ...z, tx: z.tx + mx - d.mx, ty: z.ty + my - d.my } })
      d.d = dist; d.mx = mx; d.my = my
    }
  }
  const onUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId)
    const rest = [...pointers.current.values()]
    drag.current = rest.length === 1 && drag.current?.mode === 'pinch' ? { mode: 'pan', x: rest[0].x, y: rest[0].y } : rest.length ? drag.current : null
  }
  const onNodeKey = (i: number) => (e: ReactKeyboardEvent) => {
    const step = 12 / view.k, d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
    if (d[e.key]) { e.preventDefault(); moveNode(i, px(i) + d[e.key][0], py(i) + d[e.key][1]) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (sim.current?.pinned[i]) { pin(i, false); reheat() } }
  }
  const unpinAll = () => { if (!sim.current) return; sim.current.pinned.fill(0); setPins(0); reheat() }
  const zoomBy = (f: number) => setView((v) => zoomAt(v, f, TOPO_W / 2, TOPO_H / 2))

  if (!t.nodes.length) return <section className="xr-card topo" data-testid="harness-topology" data-loops={0} data-agents={0} data-tools={0}><IdleNote>No loop graph could be read, so no topology is drawn.</IdleNote></section>
  const active = hover ?? focus
  const lit = active ? neighbours(t, active) : null
  const activeNode = active ? t.nodes[index.get(active)!] : null
  const showTools = view.k >= 1.8
  // The labels' places: from the settled layout until a drag moves the nodes, then from where they are now.
  const labels = sim.current ? placeLabels(t.nodes.map((n, i) => ({ ...n, x: px(i), y: py(i) }))) : settled
  const hopId = active ?? (reduced ? hops[0] : hops[hop % Math.max(1, hops.length)]) ?? null
  const hopI = hopId !== null ? index.get(hopId) : undefined
  const hopNode = hopI !== undefined ? t.nodes[hopI] : null
  const hopText = hopNode ? `${kindText(hopNode)} · ${hopNode.label} · ${hopNode.degree} links` : ''
  // Spec 0070 (XR-M42): the tag takes the first place clear of every label (its own node's too) and every other dot,
  // above or below its node (placeHop); its caret still points at the node.
  const hopS = 1 / Math.sqrt(view.k)
  const hopAt = hopNode && hopI !== undefined ? placeHop({ ...hopNode, x: px(hopI), y: py(hopI) }, hopText, labels, sim.current ? t.nodes.map((n, i) => ({ ...n, x: px(i), y: py(i) })) : t.nodes, hopS) : null
  const hopW = hopAt ? hopAt.rect.w / hopS : 0
  const toolKinds = [...new Set(t.nodes.flatMap((n) => (n.toolKind ? [n.toolKind] : [])))]
  return (
    <section className="xr-card topo" data-testid="harness-topology" data-loops={t.loops} data-agents={t.agents} data-tools={t.tools} data-edges={t.edges.length} data-pins={pins} data-motion={reduced ? 'still' : 'live'}
      data-hop={hopId ?? ''} data-hop-stops={hops.length}>
      <div className="xr-head">
        <div><h3>Loop, agent and tool topology</h3><p className="xr-sub">{t.loops} loops, {t.agents} agents and {t.tools} tools from the graph definitions; {t.edges.length} links</p></div>
        <div className="topo-tools" role="group" aria-label="Zoom">
          <button type="button" onClick={() => zoomBy(1.3)} aria-label="Zoom in">+</button>
          <button type="button" onClick={() => zoomBy(1 / 1.3)} aria-label="Zoom out">−</button>
          <button type="button" onClick={() => setView(HOME)}>Reset view</button>
          <button type="button" onClick={unpinAll} disabled={!pins}>Release pins{pins ? ` (${pins})` : ''}</button>
        </div>
      </div>
      <svg ref={svg} viewBox={`0 0 ${TOPO_W} ${TOPO_H}`} className="xr-svg topo-svg" role="group" aria-label={`Force graph of ${t.loops} loops, ${t.agents} agents and ${t.tools} tools`}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <rect x={0} y={0} width={TOPO_W} height={TOPO_H} className="topo-bg" />
        <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
          {t.edges.map((e) => {
            const a = index.get(e.source)!, b = index.get(e.target)!
            const on = lit ? lit.has(e.source) && lit.has(e.target) && (e.source === active || e.target === active) : false
            return <line key={e.id} x1={px(a)} y1={py(a)} x2={px(b)} y2={py(b)} className={`topo-edge k-${e.kind}${on ? ' on' : lit ? ' dim' : ''}`} style={{ strokeWidth: (0.7 + Math.min(3, e.weight * 0.5)) / Math.sqrt(view.k) }} />
          })}
          {t.nodes.map((n, i) => {
            const x = px(i), y = py(i), state = active === n.id ? ' on' : lit ? (lit.has(n.id) ? ' near' : ' dim') : ''
            const label = n.kind !== 'tool' || showTools || (lit?.has(n.id) ?? false)
            return (
              <g key={n.id} className={`topo-node k-${n.kind}${n.toolKind ? ` t-${n.toolKind}` : ''}${state}${sim.current?.pinned[i] ? ' pinned' : ''}`} data-topo-node={n.id}
                tabIndex={0} role="button" aria-label={`${kindText(n)} ${n.label}: ${n.degree} links${sim.current?.pinned[i] ? ', pinned; Enter releases it' : ''}. Arrow keys move it.`}
                onPointerDown={onNodeDown(i)} onDoubleClick={() => { pin(i, false); reheat() }} onKeyDown={onNodeKey(i)}
                onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)} onFocus={() => setFocus(n.id)} onBlur={() => setFocus(null)}>
                {n.kind === 'loop'
                  ? <rect x={x - n.r} y={y - n.r} width={n.r * 2} height={n.r * 2} rx={3} className="topo-dot" />
                  : <circle cx={x} cy={y} r={n.r} className="topo-dot" />}
                {label && (() => { const p = labels.get(n.id) ?? { x, y: y - n.r - 4, anchor: 'middle' as const }; return <text x={p.x} y={p.y} textAnchor={p.anchor} className="topo-t">{n.label}</text> })()}
                <title>{`${kindText(n)}: ${n.label} (${n.degree} links)`}</title>
              </g>
            )
          })}
          {/* Spec 0073 (XR-M42): the tag's stem, from its caret to the rim of the node it names. */}
          {hopNode && hopAt && (
            <g className="topo-hop-pointer" aria-hidden="true" data-hop-tip={`${hopAt.tip.x.toFixed(2)} ${hopAt.tip.y.toFixed(2)}`}>
              <line x1={hopAt.stem.x1} y1={hopAt.stem.y1} x2={hopAt.stem.x2} y2={hopAt.stem.y2} className="topo-hop-stem" style={{ strokeWidth: 1.4 * hopS }} />
              <circle cx={hopAt.tip.x} cy={hopAt.tip.y} r={2.2 * hopS} className="topo-hop-tipdot" />
            </g>
          )}
          {hopNode && hopAt && (
            <g key={hopNode.id} className={`topo-hop${reduced ? ' still' : ''}`} data-topo-hop={hopNode.id} data-hop-side={hopAt.below ? 'below' : 'above'} aria-hidden="true"
              transform={`translate(${hopAt.x} ${hopAt.y}) scale(${hopS})`}>
              <g className="topo-hop-in">
                <rect x={-hopW / 2} y={hopAt.below ? -7 : -13} width={hopW} height={20} rx={10} className="topo-hop-pill" />
                <path d={hopAt.below ? `M${hopAt.caret - 5} -7 L${hopAt.caret} -13 L${hopAt.caret + 5} -7 Z` : `M${hopAt.caret - 5} 7 L${hopAt.caret} 13 L${hopAt.caret + 5} 7 Z`} className="topo-hop-pill" />
                <text x={0} y={hopAt.below ? 7 : 1} textAnchor="middle" className="topo-hop-t">{hopText}</text>
              </g>
            </g>
          )}
        </g>
      </svg>
      <div className="topo-foot">
        <ul className="topo-legend" aria-label="Legend">
          <li><i className="topo-key k-loop" />loop ({t.loops})</li>
          <li><i className="topo-key k-agent" />agent ({t.agents})</li>
          {toolKinds.map((k) => <li key={k}><i className={`topo-key k-tool t-${k}`} />{k} ({t.nodes.filter((n) => n.toolKind === k).length})</li>)}
        </ul>
        <p className="small muted" aria-live="polite" data-topo-active={active ?? ''}>
          {activeNode
            ? <><strong>{activeNode.label}</strong> ({kindText(activeNode)}): {lit!.size - 1} neighbours.</>
            : 'Drag a node to pin it, drag the background to pan, scroll or pinch to zoom; hover or focus a node to light its neighbours.'}
        </p>
      </div>
    </section>
  )
}
