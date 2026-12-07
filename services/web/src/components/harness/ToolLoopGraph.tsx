'use client'
// Spec 0062, XR-M38 (arc diagram and bipartite graph): what the loops call, from the graph files themselves. On the
// left the tools two or more loops share (a script's check, a judge's criteria or engine, a delivery's action, the
// model a worker or judge runs on; harness-visuals.ts' toolLoopGraph); on the right every loop; a line where a loop uses
// a tool. Below, the arc diagram: the loops on one axis, an arc between two loops for the tools they share, thicker for
// more. The bundled graphs name no skill of the skills catalog, so the tools are the graphs' own references; a tool only
// one loop uses is counted, not drawn.
// XR-M42 ("large plugin force graph with hopping label") in its ops-fit form: hovering or focusing a tool lights its
// loops and arcs, and its label hops along the arc axis from loop to loop it is used in (a CSS offset-path glide, the
// shared hub-orb-glide); under reduced motion the label stands still at each of its loops instead.
import { useMemo, useState } from 'react'
import { arcPath, hopPath, loopName, sharedArcs, sharedTools, toolLoopGraph } from '@/lib/harness-visuals'
import type { GraphTopology } from '@/lib/loop-control'
import { IdleNote } from '../interactions/parts'

const W = 660, ROW = 17, LX = 200, RX = 470, AXIS_PAD = 30

export function ToolLoopGraph({ graphs, selected, onSelect, still }: { graphs: readonly GraphTopology[]; selected: string | null; onSelect: (graph: string) => void; still: boolean }) {
  const t = useMemo(() => toolLoopGraph(graphs), [graphs])
  const shared = useMemo(() => sharedTools(t), [t])
  const arcs = useMemo(() => sharedArcs(t), [t])
  const [tool, setTool] = useState<string | null>(null)
  const [loop, setLoop] = useState<string | null>(null)
  if (!graphs.length) return <section className="xr-card hv-tools" data-testid="harness-tool-graph" data-tools={0}><IdleNote>No loop graph could be read, so no tool is drawn.</IdleNote></section>
  const rows = Math.max(shared.length, t.loops.length), H = rows * ROW + 20
  const ty = (i: number) => 14 + i * ROW * (rows / Math.max(1, shared.length)), ly = (i: number) => 14 + i * ROW * (rows / Math.max(1, t.loops.length))
  const li = new Map(t.loops.map((l, i) => [l.name, i]))
  const hops = tool ? hopPath(t, tool) : []
  const litLoop = (name: string) => (tool ? hops.includes(name) : loop === name || selected === name)
  const litTool = (id: string) => tool === id || (loop ? shared.find((s) => s.id === id)!.loops.includes(loop) : false)
  // The arc axis.
  const AW = W, AH = 190, AY = 150, ax = (i: number) => AXIS_PAD + (i * (AW - AXIS_PAD * 2)) / Math.max(1, t.loops.length - 1)
  const hopD = hops.length > 1 ? hops.slice(1).map((l, k) => arcPath(ax(li.get(hops[k])!), ax(li.get(l)!), AY).replace(/^M[^A]+/, k ? '' : `M${ax(li.get(hops[0])!)},${AY} `)).join(' ') : null
  return (
    <section className="xr-card hv-tools" data-testid="harness-tool-graph" data-tools={t.tools.length} data-shared={shared.length} data-arcs={arcs.length} data-tool={tool ?? undefined}>
      <div className="xr-head"><h3>Tools and loops</h3><span className="xr-sub">{t.tools.length} tools named by {t.loops.length} loops; {shared.length} shared, drawn; {t.tools.length - shared.length} used by one loop only</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} className="xr-svg hv-bipartite" role="group" aria-label="Shared tools and the loops that use them">
        {t.edges.filter((e) => shared.some((s) => s.id === e.tool)).map((e) => {
          const i = shared.findIndex((s) => s.id === e.tool), j = li.get(e.loop)!, on = litTool(e.tool) && litLoop(e.loop)
          return <path key={`${e.tool}|${e.loop}`} d={`M${LX},${ty(i)} C${(LX + RX) / 2},${ty(i)} ${(LX + RX) / 2},${ly(j)} ${RX},${ly(j)}`} className={`hv-bi-edge${on ? ' on' : ''}`} data-bi={`${e.tool}|${e.loop}`} />
        })}
        {shared.map((s, i) => (
          <g key={s.id} className={`hv-bi-tool${litTool(s.id) ? ' on' : ''}`} tabIndex={0} role="button" aria-label={`${s.kind} ${s.name}: used by ${s.loops.length} loops`} data-tool-node={s.id}
            onMouseEnter={() => setTool(s.id)} onMouseLeave={() => setTool(null)} onFocus={() => setTool(s.id)} onBlur={() => setTool(null)}>
            <circle cx={LX} cy={ty(i)} r={3 + s.loops.length} className={`hv-tool-dot hv-t-${s.kind}`} />
            <text x={LX - 10 - s.loops.length} y={ty(i) + 4} textAnchor="end" className="hv-bi-t">{s.kind}: {s.name} <tspan className="muted">×{s.loops.length}</tspan></text>
          </g>
        ))}
        {t.loops.map((l, j) => (
          <g key={l.name} className={`hv-bi-loop${litLoop(l.name) ? ' on' : ''}`} tabIndex={0} role="button" aria-label={`${loopName(l)}: ${l.tools.length} tools; pick it`} data-loop-node={l.name}
            onMouseEnter={() => setLoop(l.name)} onMouseLeave={() => setLoop(null)} onFocus={() => setLoop(l.name)} onBlur={() => setLoop(null)} onClick={() => onSelect(l.name)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(l.name) } }}>
            <rect x={RX} y={ly(j) - 6} width={12} height={12} rx={2} className="hv-loop-dot" />
            <text x={RX + 18} y={ly(j) + 4} className="hv-bi-t">{loopName(l)} <tspan className="muted">{l.tools.length}</tspan></text>
          </g>
        ))}
      </svg>
      <h4 className="small muted hv-arc-h">Shared tools between loops, as arcs</h4>
      <svg viewBox={`0 0 ${AW} ${AH}`} className="xr-svg hv-arcs" role="img" aria-label={`${arcs.length} pairs of loops share a tool`}>
        {arcs.map((a) => {
          const on = tool ? a.tools.includes(tool) : loop ? a.a === loop || a.b === loop : false
          return <path key={`${a.a}|${a.b}`} d={arcPath(ax(li.get(a.a)!), ax(li.get(a.b)!), AY)} className={`hv-arc${on ? ' on' : ''}`} style={{ strokeWidth: 0.8 + a.tools.length * 0.9 }} data-arc={`${a.a}|${a.b}`}><title>{`${loopName({ name: a.a })} and ${loopName({ name: a.b })} share ${a.tools.join(', ')}`}</title></path>
        })}
        {t.loops.map((l, i) => (
          <g key={l.name} className={litLoop(l.name) ? 'hv-axis-on' : undefined}>
            <circle cx={ax(i)} cy={AY} r={3.2} className="hv-axis-dot" />
            <text x={ax(i)} y={AY + 10} transform={`rotate(38 ${ax(i)} ${AY + 10})`} className="hv-axis-t">{loopName(l).replace(/-loop$/, '')}</text>
          </g>
        ))}
        {tool && hops.map((l) => <text key={l} x={ax(li.get(l)!)} y={AY - 8} textAnchor="middle" className="hv-hop-still" data-hop={l}>●</text>)}
        {tool && hopD && !still && (
          <g className="hv-hop hub-orb-glide" style={{ offsetPath: `path('${hopD}')`, offsetRotate: '0deg', animationDuration: `${1.2 * hops.length}s` }} data-hopping={tool}>
            <rect x={-4} y={-22} width={Math.min(220, 8 + tool.length * 6.2)} height={16} rx={8} className="hv-hop-pill" />
            <text x={4} y={-10} className="hv-hop-t">{tool}</text>
          </g>
        )}
      </svg>
      {!arcs.length && <IdleNote>No two loops share a tool in these graphs.</IdleNote>}
      <p className="small muted">Hover or focus a tool to see its label hop along the loops that use it; pick a loop to walk it above.</p>
    </section>
  )
}
