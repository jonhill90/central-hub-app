'use client'
// Spec 0062, XR-M29 (amber pipeline path): the path a loop graph is built to take, entry to terminal along its own
// edges (harness-visuals.ts' pipelinePath), drawn as an amber pipe. When this read carries the steps of a run of the
// graph, a pulse travels each edge that run actually took, and only those; with no such run the pipe is still and says
// so. Under reduced motion the pulse is a still dot at its edge's midpoint.
import { useMemo } from 'react'
import { edgeKey, executedEdges, pipelinePath, runStepsOf } from '@/lib/harness-visuals'
import type { GraphTopology } from '@/lib/loop-control'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import { IdleNote } from '../interactions/parts'

const W = 640, H = 120, PAD = 46, Y = 58

export function AmberPipeline({ graph, events, brushed, onBrush, still }: { graph: GraphTopology; events: readonly HubActivityEvent[]; brushed: string | null; onBrush: (node: string | null) => void; still: boolean }) {
  const p = useMemo(() => pipelinePath(graph), [graph])
  const run = useMemo(() => runStepsOf(events, graph), [events, graph])
  const took = useMemo(() => (run ? executedEdges(graph, run.steps) : new Set<string>()), [graph, run])
  const steppedAt = new Set(run?.steps.map((s) => s.node) ?? [])
  const x = (i: number) => (p.stations.length > 1 ? PAD + (i * (W - PAD * 2)) / (p.stations.length - 1) : W / 2)
  const off = [...took].filter((k) => !p.edges.some((e) => edgeKey(e.from, e.to) === k))
  const members = (id: string) => graph.panels.find((q) => q.id === id)?.judges ?? [id]
  return (
    <section className="xr-card hv-pipeline" data-testid="harness-pipeline" data-graph={graph.name} data-stations={p.stations.length} data-took={took.size} data-run={run?.runId ?? undefined}>
      <div className="xr-head"><h3>Pipeline path</h3><span className="xr-sub">{graph.name}: entry {graph.entry} to {p.terminal ?? 'no terminal'}{p.reached === 'deliver' ? ' (its delivery)' : p.reached === 'terminal' ? ' (no delivery reachable; its first stop)' : ''}</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} className="xr-svg" role="img" aria-label={`Pipeline of ${graph.name}: ${p.stations.join(', then ')}`}>
        <path d={p.stations.map((_, i) => `${i ? 'L' : 'M'}${x(i)},${Y}`).join(' ')} className="hv-pipe" />
        <path d={p.stations.map((_, i) => `${i ? 'L' : 'M'}${x(i)},${Y}`).join(' ')} className="hv-pipe-core" />
        {p.edges.map((e, i) => {
          const k = edgeKey(e.from, e.to), on = took.has(k), seg = `M${x(i)},${Y} L${x(i + 1)},${Y}`
          return (
            <g key={k} data-edge={k} data-took={on || undefined}>
              <text x={(x(i) + x(i + 1)) / 2} y={Y - 14} textAnchor="middle" className="hv-edge-on">{e.on ?? 'then'}</text>
              {on && (still ? <circle cx={(x(i) + x(i + 1)) / 2} cy={Y} r={4} className="hv-pulse" /> : <circle r={4} cx={0} cy={0} className="hv-pulse hub-orb-glide" style={{ offsetPath: `path('${seg}')`, animationDuration: '1.8s' }} />)}
            </g>
          )
        })}
        {p.stations.map((id, i) => {
          const kind = graph.nodes.find((n) => n.id === id)?.kind ?? 'panel', hit = members(id).some((m) => steppedAt.has(m)), b = members(id).includes(brushed ?? '')
          return (
            <g key={id} className={`hv-station${b ? ' brushed' : ''}`} data-station={id} data-stepped={hit || undefined} onMouseEnter={() => onBrush(members(id)[0])} onMouseLeave={() => onBrush(null)}>
              <circle cx={x(i)} cy={Y} r={9} className={`hv-station-dot hv-k-${kind}${hit ? ' hit' : ''}`} />
              <text x={x(i)} y={Y + 26} textAnchor="middle" className="hv-station-t">{id.length > 16 ? `${id.slice(0, 15)}…` : id}</text>
              <title>{`${id} (${kind})${hit ? ': a run stepped here' : ''}`}</title>
            </g>
          )
        })}
      </svg>
      {run
        ? <p className="small">Run <a href={`/runs/${encodeURIComponent(run.runId)}`}><code>{run.runId}</code></a>: {run.steps.length} steps read; {took.size} edge{took.size === 1 ? '' : 's'} taken{off.length ? `, ${off.length} off this path (${off.join(', ')})` : ''}.</p>
        : <IdleNote>No run yet: this read carries no step of a run of {graph.name}, so the pipe is still.</IdleNote>}
    </section>
  )
}
