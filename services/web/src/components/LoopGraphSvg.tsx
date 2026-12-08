'use client'
// Spec 0076: a loop graph on /loops, drawn from loop-graph-layout.ts. Each step a rounded card with its kind's accent
// bar, its kind badge (▶ on the entry), its full id and a status pill (who runs it, or how the run ends there); each
// judge panel a card holding its judges; each retry loop a titled frame around its body, which a click on the title
// folds into one sub-loop card and back. Edges are curves in the gutters and channels between cards, retries arcs over
// them, each with its verdict's pill. The toolbar zooms in and out, fits the drawing and resets it; Ctrl or Cmd with the
// wheel zooms at the pointer, a drag on the background pans. A step or an edge is picked by a click, or by Enter or Space
// on it: its edges light, the rest dim, and the Node & Edge Inspector beside the drawing says what the graph file holds.
// Colours are the theme's tokens; nothing is fetched. Spec 0079: edges run one gutter at a time through placeholders (no
// two edges that share no step cross where a drawing without crossings exists); a graph's live run perches the live
// agent sprite on its step's card, and the inspector names the run.
import Link from 'next/link'
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Maximize2, Minus, Plus, RotateCcw, X } from 'lucide-react'
import { KIND_LABEL, inspectNode, type Topology } from '@/lib/graph-layout'
import { SPRITE_LABEL, type GraphLive } from '@/lib/live-agents'
import { LiveAgentBadge, LiveAgentSprite } from './LiveAgentSprite'
import { layoutLoopGraph, loopBodies, type LoopEdge, type LoopLayout, type LoopNode, type Rect } from '@/lib/loop-graph-layout'

/** The smallest scale a card's id still reads at: below it the drawing opens at this scale on its entry end, else whole. */
const READABLE = 0.5
type Pick = { type: 'node' | 'edge'; id: string } | null
const ROUTE_TEXT: Record<LoopEdge['route'], string> = {
  adjacent: 'to the next column', straight: 'along its row', channel: 'through a channel between rows', back: 'a retry, arcing back over the graph', return: 'a retry, running back through the columns', self: 'back to the same step',
}

export function LoopGraphSvg({ topology, idPrefix, label, live = null, asOf = null }: {
  topology: Topology; idPrefix: string; label: string
  /** Spec 0079: this graph's newest live run (live-agents.ts's graphLive), whose agent perches on its step's card. */
  live?: GraphLive | null
  /** When the runs were read (the server's clock), for the live run's elapsed time. */
  asOf?: string | null
}) {
  const [collapsed, setCollapsed] = useState<string[]>([])
  const l: LoopLayout = useMemo(() => layoutLoopGraph(topology, { collapsed }), [topology, collapsed])
  const bodies = useMemo(() => loopBodies(topology), [topology])
  const fit: Rect = { x: l.x, y: l.y, w: l.width, h: l.height }
  const [view, setView] = useState<Rect | null>(null)
  const vb = view ?? fit
  const vbRef = useRef(vb); vbRef.current = vb
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<{ x: number; y: number; vb: Rect; id: number } | null>(null)
  const [sel, setSel] = useState<Pick>(null)

  // Pixels per drawing unit, and where a client point falls in the drawing (the SVG keeps its aspect, centred).
  const scaleOf = (r: DOMRect, v: Rect) => Math.max(v.w / Math.max(1, r.width), v.h / Math.max(1, r.height))
  const toSvg = (cx: number, cy: number, v: Rect): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect(), s = scaleOf(r, v)
    return [v.x + (cx - r.left - (r.width - v.w / s) / 2) * s, v.y + (cy - r.top - (r.height - v.h / s) / 2) * s]
  }
  const zoomAt = (f: number, cx?: number, cy?: number) => {
    const v = vbRef.current
    const w = Math.min(fit.w * 4, Math.max(fit.w / 8, v.w / f)), h = v.h * (w / v.w)
    const [px, py] = cx !== undefined && cy !== undefined && svgRef.current ? toSvg(cx, cy, v) : [v.x + v.w / 2, v.y + v.h / 2]
    setView({ x: px - (px - v.x) * (w / v.w), y: py - (py - v.y) * (h / v.h), w, h })
  }
  // A graph too wide to read whole on this screen (a phone, or a long flat graph) opens at a readable scale on its entry
  // end; Fit to screen shows it whole.
  useEffect(() => {
    const r = svgRef.current?.getBoundingClientRect()
    if (!r || r.width <= 0 || r.height <= 0) return
    const fitScale = Math.min(r.width / l.width, r.height / l.height)
    if (fitScale >= READABLE) return
    const w = r.width / READABLE, h = r.height / READABLE
    setView({ x: l.x, y: l.y + Math.min(0, (l.height - h) / 2), w, h })
  }, [l])
  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const wheel = (e: WheelEvent) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY) }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  })
  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest('.lg-hit')) return
    drag.current = { x: e.clientX, y: e.clientY, vb, id: e.pointerId }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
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
  const pick = (p: NonNullable<Pick>) => setSel((cur) => (cur && cur.type === p.type && cur.id === p.id ? null : p))
  const keys = (p: NonNullable<Pick>, act?: () => void) => (ev: KeyboardEvent) => {
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); (act ?? (() => pick(p)))() }
    else if (ev.key === 'Escape') setSel(null)
  }

  const node = sel?.type === 'node' ? l.nodes.find((n) => n.id === sel.id) ?? null : null
  const edge = sel?.type === 'edge' ? l.edges.find((e) => e.key === sel.id) ?? null : null
  const lit = new Set<string>(node ? l.edges.filter((e) => e.from === node.id || e.to === node.id).map((e) => e.key) : edge ? [edge.key] : [])
  const near = new Set<string>(node ? [node.id, ...l.edges.filter((e) => lit.has(e.key)).flatMap((e) => [e.from, e.to])] : edge ? [edge.from, edge.to] : [])
  const focus = Boolean(node || edge)
  const edgeCls = (key: string) => (focus ? (lit.has(key) ? ' lg-lit' : ' lg-dim') : '')
  const arrow = `${idPrefix}-arrow`
  const zoomPct = Math.round((fit.w / vb.w) * 100)
  const counts = { loops: bodies.length, panels: topology.panels.length }
  // The card the live agent perches on: its step's, or the folded sub-loop holding it.
  const perch = live ? l.nodes.find((n) => n.id === live.perch) ?? l.nodes.find((n) => n.sub?.members.includes(live.perch)) ?? null : null

  return (
    <div className="lg" data-testid="loop-graph" data-graph={label}>
      <div className="lg-stage-wrap">
        <div className="lg-toolbar" role="toolbar" aria-label="Zoom and fit">
          <button type="button" className="tool" aria-label="Zoom in" onClick={() => zoomAt(1.25)}><Plus size={15} aria-hidden="true" /></button>
          <button type="button" className="tool" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.25)}><Minus size={15} aria-hidden="true" /></button>
          <span className="lg-zoom" aria-live="polite">{zoomPct}%</span>
          <button type="button" className="btn sm" onClick={() => setView(null)}><Maximize2 size={14} aria-hidden="true" />Fit to screen</button>
          <button type="button" className="btn sm" onClick={() => { setView(null); setCollapsed([]); setSel(null) }}><RotateCcw size={14} aria-hidden="true" />Reset</button>
          {bodies.length > 0 && (
            <span className="lg-folds" role="group" aria-label="Nested loops">
              {bodies.map((b) => (
                <button key={b.id} type="button" className="lg-fold" aria-pressed={collapsed.includes(b.id)} onClick={() => toggle(b.id)} title={b.members.join(' → ')}>
                  ↻ {b.members[0]}{b.maxRounds ? ` ≤${b.maxRounds}` : ''} · {collapsed.includes(b.id) ? 'folded' : 'open'}
                </button>
              ))}
            </span>
          )}
          <span className="lg-hint muted small">Ctrl/⌘ + wheel zooms · drag pans</span>
        </div>
        <div className="lg-stage" style={{ ['--lg-ratio' as string]: (l.height / l.width).toFixed(4) }}>
          <svg ref={svgRef} className={`lg-svg${focus ? ' lg-focus' : ''}`} viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} preserveAspectRatio="xMidYMid meet"
            role="group" aria-labelledby={`${idPrefix}-title`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { drag.current = null }}>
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
                <g key={e.key} className={`lg-edge r-${e.route}${e.exhausted ? ' lg-exhausted' : ''}${e.on ? ` on-${e.on}` : ''}${edgeCls(e.key)}`}>
                  <path d={e.path} className="lg-line" markerEnd={`url(#${arrow})`} />
                  <path d={e.path} className="lg-hit lg-edge-hit" onClick={(ev) => { ev.stopPropagation(); pick({ type: 'edge', id: e.key }) }} />
                </g>
              ))}
            </g>
            <g className="lg-nodes">
              {l.nodes.map((n) => <Card key={n.id} n={n} sel={node?.id === n.id} dim={focus && !near.has(n.id)} sub={n.sub ? () => toggle(n.id) : null} live={perch?.id === n.id}
                onPick={() => pick({ type: 'node', id: n.id })} onKeys={keys({ type: 'node', id: n.id })} pickJudge={(j) => pick({ type: 'node', id: j })} />)}
            </g>
            {live && perch && (
              <g className="lg-live-perch" data-testid="loop-live-perch" data-perch={perch.id} data-run={live.run_id} transform={`translate(${perch.x + perch.w - 150},${perch.y - 30})`}>
                <rect x={0} y={8} width={112} height={18} rx={9} className="lg-live-tag" />
                <text x={10} y={21} className="lg-live-text">● LIVE · {SPRITE_LABEL[live.state]}</text>
                <LiveAgentSprite state={live.state} label={`${live.run_id} ${SPRITE_LABEL[live.state]} at ${live.node ?? perch.id}`} size={32} inline={{ x: 116, y: 0 }} />
              </g>
            )}
            <g className="lg-labels">
              {l.edges.filter((e) => e.labelRect).map((e) => (
                <g key={e.key} className={`lg-hit lg-pill-g${e.on ? ` on-${e.on}` : ''}${e.exhausted ? ' lg-exhausted' : ''}${edgeCls(e.key)}`} role="button" tabIndex={0}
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
        {node ? <NodeInfo n={node} topology={topology} jump={(id) => setSel({ type: 'node', id })} unfold={() => toggle(node.id)} />
          : edge ? <EdgeInfo e={edge} jump={(id) => setSel({ type: 'node', id })} />
          : (
            <>
              {live && (
                <p className="small lg-live-note" data-testid="loop-live-note">
                  <LiveAgentBadge state={live.state} label={`${live.run_id} ${SPRITE_LABEL[live.state]}`} node={live.node} steps={live.steps} since={live.created_at} asOf={asOf ?? live.updated_at} />{' '}
                  <Link href={`/runs/${encodeURIComponent(live.run_id)}`}>{live.run_id}</Link>{live.count > 1 && <span className="muted"> and {live.count - 1} more live</span>}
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
              </ul>
            </>
          )}
      </aside>
    </div>
  )
}

function Card({ n, sel, dim, sub, live = false, onPick, onKeys, pickJudge }: {
  n: LoopNode; sel: boolean; dim: boolean; sub: (() => void) | null; live?: boolean; onPick: () => void; onKeys: (e: KeyboardEvent) => void; pickJudge: (id: string) => void
}) {
  const badgeW = Math.ceil(n.badge.length * 6.3 + 14), pillW = n.pill ? Math.ceil(n.pill.length * 6.3 + 14) : 0
  return (
    <g className={`lg-hit lg-node k-${n.kind}${n.entry ? ' lg-entry' : ''}${n.lane ? ' lg-lane' : ''}${sel ? ' lg-sel' : ''}${dim ? ' lg-dim' : ''}${live ? ' lg-live' : ''}`} transform={`translate(${n.x},${n.y})`}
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

function NodeInfo({ n, topology, jump, unfold }: { n: LoopNode; topology: Topology; jump: (id: string) => void; unfold: () => void }) {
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
