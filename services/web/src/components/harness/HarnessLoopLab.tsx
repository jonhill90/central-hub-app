'use client'
// Spec 0062: /harness' loop lab, between the flow atlas and the catalog. The orrery (XR-M10), the picked graph's amber
// pipeline (XR-M29) and its walkthrough (XR-M37), the tools-to-loops graph with its arcs (XR-M38, M42) and the
// scheduled loops' cooldown rings (XR-M09). One state links them: the picked graph, and the brushed node (hovered in
// the orrery or the pipeline, or the walkthrough's station). The catalog's own filter and search brush the orrery.
// Every input is real: the graphs' topologies the page read, the activity events of this read, the schedules list.
import { useMemo, useState } from 'react'
import type { GraphTopology } from '@/lib/loop-control'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import type { SchedulesView } from '@/lib/schedules'
import { loopName, runIsOf, type OrreryBody } from '@/lib/harness-visuals'
import { useReducedMotion } from '../useHubActivityStream'
import { LoopOrrery } from './LoopOrrery'
import { AmberPipeline } from './AmberPipeline'
import { LoopExplorable } from './LoopExplorable'
import { ToolLoopGraph } from './ToolLoopGraph'
import { CooldownRings } from './CooldownRings'

export interface LoopLabData { graphs: GraphTopology[]; schedules: SchedulesView; now: number }

/** The catalog's filter and search as a brush on the orrery's bodies, or null when they leave every body in. */
export function labBrush(graphs: readonly GraphTopology[], filter: string, q: string): ((b: OrreryBody) => boolean) | null {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const hit = new Set(graphs.filter((g) => words.every((w) => `${g.name} ${g.id} ${g.description ?? ''}`.toLowerCase().includes(w))).map((g) => g.name))
  const kind = filter === 'agents' ? (b: OrreryBody) => b.agent !== null : filter === 'api' || filter === 'rooms' ? () => false : () => true
  if (!words.length && (filter === 'all' || filter === 'graphs')) return null
  return (b) => hit.has(b.graph) && kind(b)
}

export function HarnessLoopLab({ data, events, filter, q }: { data: LoopLabData; events: readonly HubActivityEvent[]; filter: string; q: string }) {
  const { graphs } = data
  const still = useReducedMotion()
  const [picked, setPicked] = useState<string | null>(null)
  const [brush, setBrush] = useState<string | null>(null)
  // The default graph: the one with the newest run step in this read, else the first.
  const fallback = useMemo(() => {
    const step = events.find((e) => e.source === 'loop.run_steps' && graphs.some((g) => runIsOf(e.agent, g)))
    return (step && graphs.find((g) => runIsOf(step.agent, g))?.name) ?? graphs[0]?.name ?? null
  }, [events, graphs])
  const selected = picked ?? fallback
  const graph = graphs.find((g) => g.name === selected) ?? null
  const running = useMemo(() => new Set(graphs.filter((g) => events.some((e) => e.source === 'loop.runs' && e.status === 'RUNNING' && runIsOf(e.agent, g))).map((g) => g.name)), [graphs, events])
  const stepped = useMemo(() => new Set(events.flatMap((e) => (e.source === 'loop.run_steps' && e.nodeId ? graphs.filter((g) => runIsOf(e.agent, g)).map((g) => `${g.name}:${e.nodeId}`) : []))), [graphs, events])
  const match = useMemo(() => labBrush(graphs, filter, q), [graphs, filter, q])
  const brushedNode = graph && brush?.startsWith(`${graph.name}:`) ? brush.slice(graph.name.length + 1) : null
  const brushNode = (node: string | null) => setBrush(node && graph ? `${graph.name}:${node}` : null)
  return (
    <section className="hv-lab" data-testid="harness-loop-lab" aria-label="Loop lab" data-selected={selected ?? undefined}>
      <div className="xr-head xr-deck-head">
        <h2>Loop lab</h2>
        {graphs.length > 0 && (
          <label className="hv-pick small">Graph{' '}
            <select value={selected ?? ''} onChange={(e) => { setPicked(e.target.value); setBrush(null) }} aria-label="Pick a loop graph">
              {graphs.map((g) => <option key={g.name} value={g.name}>{loopName(g)} ({g.nodes.length} nodes)</option>)}
            </select>
          </label>
        )}
      </div>
      <div className="hv-grid">
        <LoopOrrery graphs={graphs} running={running} stepped={stepped} selected={selected} brushed={brush} match={match} still={still}
          onSelect={(g) => { setPicked(g); setBrush(null) }} onBrush={setBrush} />
        <div className="hv-col">
          {graph && <AmberPipeline graph={graph} events={events} brushed={brushedNode} onBrush={brushNode} still={still} />}
          {graph && <LoopExplorable key={graph.name} graph={graph} brushed={brushedNode} onBrush={brushNode} />}
        </div>
      </div>
      <div className="xr-grid-2">
        <ToolLoopGraph graphs={graphs} selected={selected} onSelect={(g) => { setPicked(g); setBrush(null) }} still={still} />
        <CooldownRings view={data.schedules} now={data.now} />
      </div>
    </section>
  )
}
