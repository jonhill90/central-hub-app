'use client'
// Spec 0062: /harness' loop lab, above the catalog (spec 0076: under the control-plane map). The picked graph's amber
// pipeline (XR-M29) and its walkthrough (XR-M37), the tools-to-loops graph with its arcs (XR-M38, M42) and the scheduled loops' cooldown rings
// (XR-M09). One state links them: the picked graph, and the brushed node (hovered in the pipeline, or the walkthrough's
// station). Spec 0066 took out the orrery (XR-M10): its rings were decoration, not a flow anyone could read.
// Every input is real: the graphs' topologies the page read, the activity events of this read, the schedules list.
import { useMemo, useState } from 'react'
import type { GraphTopology } from '@/lib/loop-control'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import type { SchedulesView } from '@/lib/schedules'
import { loopName, runIsOf } from '@/lib/harness-visuals'
import { useReducedMotion } from '../useHubActivityStream'
import { AmberPipeline } from './AmberPipeline'
import { LoopExplorable } from './LoopExplorable'
import { ToolLoopGraph } from './ToolLoopGraph'
import { CooldownRings } from './CooldownRings'

export interface LoopLabData { graphs: GraphTopology[]; schedules: SchedulesView; now: number }

export function HarnessLoopLab({ data, events }: { data: LoopLabData; events: readonly HubActivityEvent[] }) {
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
      {graph && (
        <div className="hv-grid">
          <AmberPipeline graph={graph} events={events} brushed={brushedNode} onBrush={brushNode} still={still} />
          <LoopExplorable key={graph.name} graph={graph} brushed={brushedNode} onBrush={brushNode} />
        </div>
      )}
      <div className="xr-grid-2">
        <ToolLoopGraph graphs={graphs} selected={selected} onSelect={(g) => { setPicked(g); setBrush(null) }} still={still} />
        <CooldownRings view={data.schedules} now={data.now} />
      </div>
    </section>
  )
}
