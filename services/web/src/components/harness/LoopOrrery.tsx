'use client'
// Spec 0062, XR-M10 (dithered orrery): every node of every loop graph the page read, as a body on its graph's ring,
// smallest graph innermost. A body's size and its ordered-dither shade (a 4 x 4 Bayer matrix, harness-visuals.ts) come
// from its degree in its graph; its colour from its kind; the side facing away from the hub core is dithered darker. A
// ring turns only while a run of its graph is RUNNING in this read; idle, or under reduced motion, it is a still frame.
// Linked brushing: the catalog's filter and search below dim the bodies they leave out; hovering a body brushes it in
// the pipeline and the walkthrough; clicking one picks its graph.
import { useId, useMemo } from 'react'
import { BAYER_4, DITHER_LEVELS, ditherCells, loopName, orreryLayout, type OrreryBody } from '@/lib/harness-visuals'
import type { GraphTopology } from '@/lib/loop-control'
import { IdleNote } from '../interactions/parts'

const TILT = 0.58, OUTER = 300

function halfDisc(b: OrreryBody): string {
  const p = (a: number) => `${(b.x + Math.cos(a) * b.r).toFixed(2)},${(b.y + Math.sin(a) * b.r).toFixed(2)}`
  return `M${p(b.angle - Math.PI / 2)} A${b.r},${b.r} 0 0 1 ${p(b.angle + Math.PI / 2)} Z`
}

export function LoopOrrery({ graphs, running, stepped, selected, brushed, match, onSelect, onBrush, still }: {
  graphs: readonly GraphTopology[]
  /** Graphs with a RUNNING run in this read: only their rings turn. */
  running: ReadonlySet<string>
  /** Bodies (graph:node) some run in this read stepped through. */
  stepped: ReadonlySet<string>
  selected: string | null; brushed: string | null
  /** Linked brushing: a body this leaves out is dimmed; null brushes nothing. */
  match: ((b: OrreryBody) => boolean) | null
  onSelect: (graph: string) => void; onBrush: (key: string | null) => void; still: boolean
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const o = useMemo(() => orreryLayout(graphs, { outer: OUTER }), [graphs])
  if (!graphs.length) return <section className="xr-card hv-orrery" data-testid="harness-orrery" data-bodies={0}><IdleNote>No loop graph could be read, so the orrery has no body.</IdleNote></section>
  const shade = (l: number) => `url(#${uid}d${Math.max(0, Math.min(DITHER_LEVELS - 1, l))})`
  const matched = match ? o.bodies.filter(match).length : o.bodies.length
  return (
    <section className="xr-card hv-orrery" data-testid="harness-orrery" data-bodies={o.bodies.length} data-rings={o.rings.length} data-turning={running.size} aria-labelledby={`${uid}t`}>
      <div className="xr-head"><h3 id={`${uid}t`}>Loop orrery</h3><span className="xr-sub">{o.rings.length} graphs as rings, {o.bodies.length} nodes as bodies; size and dither by degree (max {o.maxDegree})</span></div>
      <svg viewBox={`${-OUTER - 16} ${-(OUTER * TILT) - 16} ${(OUTER + 16) * 2} ${(OUTER * TILT + 16) * 2}`} className="xr-svg hv-orrery-svg" role="group" aria-label={`Loop orrery: ${o.rings.map((r) => `${loopName({ name: r.graph })} ${r.nodes} nodes`).join(', ')}`}>
        <defs>
          {Array.from({ length: DITHER_LEVELS }, (_, l) => (
            <pattern key={l} id={`${uid}d${l}`} width={BAYER_4.length} height={BAYER_4.length} patternUnits="userSpaceOnUse">
              {ditherCells(l).map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} className="hv-dither-px" />)}
            </pattern>
          ))}
        </defs>
        <g transform={`scale(1 ${TILT})`}>
          <circle r={22} className="hv-sun" />
          {o.rings.map((ring) => {
            const turning = !still && running.has(ring.graph), on = selected === ring.graph
            return (
              <g key={ring.graph} className={`hv-ring${turning ? ' hub-sweep' : ''}${on ? ' on' : ''}`} style={turning ? { animationDuration: `${60 + ring.ring * 8}s` } : undefined} data-ring={ring.graph} data-turning={turning || undefined}>
                <circle r={ring.radius} className="hv-orbit" onClick={() => onSelect(ring.graph)}><title>{`${loopName({ name: ring.graph })}: ${ring.nodes} nodes`}</title></circle>
                {o.bodies.filter((b) => b.ring === ring.ring).map((b) => {
                  const dim = match ? !match(b) : false
                  return (
                    <g key={b.key} className={`hv-body-g${dim ? ' xr-dim' : ''}${brushed === b.key ? ' brushed' : ''}`} data-body={b.key} data-kind={b.kind} data-level={b.level} data-stepped={stepped.has(b.key) || undefined}
                      onMouseEnter={() => onBrush(b.key)} onMouseLeave={() => onBrush(null)} onClick={() => onSelect(b.graph)}>
                      <title>{`${b.node} (${b.kind}) in ${loopName({ name: b.graph })}: degree ${b.degree}${b.agent ? `, runs as ${b.agent}` : ''}${stepped.has(b.key) ? '; a run in this read stepped here' : ''}`}</title>
                      <circle cx={b.x} cy={b.y} r={b.r} className={`hv-body hv-k-${b.kind}`} />
                      <circle cx={b.x} cy={b.y} r={b.r} fill={shade(DITHER_LEVELS - 1 - b.level)} className="hv-shade" />
                      <path d={halfDisc(b)} fill={shade(DITHER_LEVELS - 1 - Math.floor(b.level / 2))} className="hv-shade" />
                      {stepped.has(b.key) && <circle cx={b.x} cy={b.y} r={b.r + 2.2} className="hv-stepped" />}
                    </g>
                  )
                })}
              </g>
            )
          })}
        </g>
      </svg>
      <ul className="hv-legend" aria-label="Node kinds">
        {(['worker', 'judge', 'script', 'diamond', 'ask', 'deliver', 'abort'] as const).map((k) => <li key={k}><i className={`hv-k-${k}`} />{k} <span className="muted">{o.bodies.filter((b) => b.kind === k).length}</span></li>)}
      </ul>
      {match && <p className="small muted" data-brush-match={matched}>{matched} of {o.bodies.length} nodes match the catalog&apos;s filter and search.</p>}
      {!running.size && <IdleNote>Every ring is still: no run of these graphs is RUNNING in this read.</IdleNote>}
    </section>
  )
}
