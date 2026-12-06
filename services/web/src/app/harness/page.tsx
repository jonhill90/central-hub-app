import { Layers } from 'lucide-react'
import { hub } from '@/lib/hub'
import { API_SURFACE } from '@/lib/api-surface'
import { buildHarnessCatalog, type HarnessInput } from '@/lib/harness-catalog'
import { HarnessCatalogClient } from '@/components/HarnessCatalogClient'
import { viewGraphs, viewTopology } from '../runs/control'
import { workbenchView } from '../workbench-view'
import { buildFlowAtlas } from '@/lib/flow-atlas'
import { FlowAtlas } from '@/components/FlowAtlas'

export const dynamic = 'force-dynamic'

const ENTRY_MAX = 24
const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

// Spec 0030: the capability catalog. The graphs are loop-engine's own list (GET /api/v1/runs/graphs's source, read only
// while loop control is on); the API is this app's checked copy of its OpenAPI file; the agents, areas and rooms come
// from the data client. Nothing here is counted from anything else.
export default async function Harness() {
  const api = hub()
  const [graphs, agents, catalog] = await Promise.all([settle(viewGraphs()), settle(api.getAgents()), settle(api.getCatalog())])
  // Each valid graph's entry node comes from its topology; at most ENTRY_MAX are asked for, all at once.
  const valid = (graphs?.graphs ?? []).filter((g) => g.valid).slice(0, ENTRY_MAX)
  const tops = await Promise.all(valid.map((g) => settle(viewTopology(g.name))))
  const entries = Object.fromEntries(tops.flatMap((t, i) => (t ? [[valid[i].name, t.entry]] : [])))
  // Spec 0051: the Flow Atlas draws the same topologies, and the workbench's agents, models and connectors (read after
  // the topologies, as /agents reads them; with loop control off nothing is called).
  const wb = await settle(workbenchView(['connectors']))
  const atlas = buildFlowAtlas({
    topologies: tops.filter((t) => t !== null),
    graphsNote: atlasGraphsNote(graphs, valid.length),
    workbench: wb ? { agents: wb.agents, models: wb.models, providers: wb.providers, connectors: wb.connectors ?? null, note: wb.notes.agents ?? (wb.state === 'off' ? 'loop control is off' : wb.state === 'signed_out' ? 'sign in to read the workbench' : null) }
      : { agents: null, models: null, providers: null, connectors: null, note: 'the workbench cannot be read' },
  })
  const input: HarnessInput = { graphs: graphs ?? { graphs: null, note: 'loop-engine could not be asked for its graphs.' }, entries, api: API_SURFACE, agents, catalog }
  const items = buildHarnessCatalog(input)
  return (
    <>
      <h1><Layers size={24} aria-hidden="true" /> Harness</h1>
      <p className="needs">What the agents&apos; harness can do, from live sources only: the loop graphs loop-engine lists, the Hub API&apos;s operations and the seams between the services, and the agents, areas and rooms in the catalog. It shows and never changes anything.</p>
      <section className="tiles kpis" aria-label="Counts">
        <div className={`tile${input.graphs.graphs ? '' : ' absent'}`}><div className="head">Loop graphs</div><div className="n">{input.graphs.graphs ? input.graphs.graphs.length : 'Unavailable'}</div><small className="muted">{input.graphs.graphs ? `${input.graphs.graphs.filter((g) => g.valid).length} valid, ${Object.keys(entries).length} drawn` : 'loop control off / not connected'}</small></div>
        <div className="tile"><div className="head">API operations</div><div className="n">{API_SURFACE.length}</div><small className="muted">{API_SURFACE.filter((o) => o.tier === 'admin').length} admins only</small></div>
        <div className={`tile${agents ? '' : ' absent'}`}><div className="head">Agents</div><div className="n">{agents ? agents.length : 'Unavailable'}</div><small className="muted">from the agent sheets</small></div>
        <div className={`tile${catalog ? '' : ' absent'}`}><div className="head">Areas and rooms</div><div className="n">{catalog ? catalog.areas.length + catalog.rooms.length : 'Unavailable'}</div><small className="muted">{catalog ? `${catalog.areas.length} areas, ${catalog.rooms.length} rooms` : 'the catalog cannot be read'}</small></div>
      </section>
      <FlowAtlas atlas={atlas} />
      <HarnessCatalogClient items={items} graphsNote={input.graphs.graphs ? null : input.graphs.note} />
    </>
  )
}

/** Why the atlas has no loop: the graphs' own note, none valid, or none of their topologies read. */
function atlasGraphsNote(graphs: { graphs: unknown[] | null; note: string | null } | null, valid: number): string {
  if (!graphs) return 'loop-engine could not be asked for its graphs'
  if (!graphs.graphs) return graphs.note ?? 'the loop graphs cannot be listed'
  return valid ? 'no valid graph\'s topology could be read' : 'loop-engine lists no valid graph'
}
