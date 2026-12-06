import { Layers } from 'lucide-react'
import { hub } from '@/lib/hub'
import { API_SURFACE } from '@/lib/api-surface'
import { buildHarnessCatalog, type HarnessInput } from '@/lib/harness-catalog'
import { BUNDLED_GRAPHS, graphsOrBundled } from '@/lib/bundled-graphs'
import { HarnessCatalogClient } from '@/components/HarnessCatalogClient'
import { LoopGraphGallery } from '@/components/LoopGraphGallery'
import { viewGraphs, viewTopology } from '../runs/control'

export const dynamic = 'force-dynamic'

const ENTRY_MAX = 24
const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

// Spec 0030: the capability catalog. The graphs are loop-engine's own list (GET /api/v1/runs/graphs's source, read only
// while loop control is on); the API is this app's checked copy of its OpenAPI file; the agents, areas and rooms come
// from the data client. Spec 0053: when loop-engine's list cannot be read, the graphs this build ships with are drawn
// instead (src/lib/bundled-graphs.ts), each as a small picture, and the tile and the gallery say which list it is.
export default async function Harness() {
  const api = hub()
  const [live, agents, catalog] = await Promise.all([settle(viewGraphs()), settle(api.getAgents()), settle(api.getCatalog())])
  const { graphs, source } = graphsOrBundled(live?.graphs)
  const liveNote = live?.note ?? (live ? null : 'loop-engine could not be asked for its graphs.')
  // Each valid live graph's entry node comes from its topology; at most ENTRY_MAX are asked for, all at once. A bundled
  // graph's entry is in its own copy.
  const valid = source === 'live' ? graphs.filter((g) => g.valid).slice(0, ENTRY_MAX) : []
  const tops = await Promise.all(valid.map((g) => settle(viewTopology(g.name))))
  const entries = source === 'live'
    ? Object.fromEntries(tops.flatMap((t, i) => (t ? [[valid[i].name, t.entry]] : [])))
    : Object.fromEntries(BUNDLED_GRAPHS.map((g) => [g.name, g.entry]))
  const input: HarnessInput = { graphs: { graphs, note: source === 'live' ? null : liveNote }, entries, api: API_SURFACE, agents, catalog }
  const items = buildHarnessCatalog(input)
  return (
    <>
      <div className="wb-page-head">
        <h1><Layers size={24} aria-hidden="true" /> Harness</h1>
        <p className="muted">What the agents&apos; harness can do: the loop graphs, the Hub API&apos;s operations and the seams between the services, and the agents, areas and rooms in the catalog. It shows and never changes anything.</p>
      </div>
      <section className="tiles kpis" aria-label="Counts">
        <div className="tile"><div className="head">Loop graphs</div><div className="n">{graphs.length}</div><small className="muted">{source === 'live' ? `${graphs.filter((g) => g.valid).length} valid, ${Object.keys(entries).length} drawn` : `${BUNDLED_GRAPHS.length} bundled; loop control off / not connected`}</small></div>
        <div className="tile"><div className="head">API operations</div><div className="n">{API_SURFACE.length}</div><small className="muted">{API_SURFACE.filter((o) => o.tier === 'admin').length} admins only</small></div>
        <div className={`tile${agents ? '' : ' absent'}`}><div className="head">Agents</div><div className="n">{agents ? agents.length : 'Unavailable'}</div><small className="muted">from the agent sheets</small></div>
        <div className={`tile${catalog ? '' : ' absent'}`}><div className="head">Areas and rooms</div><div className="n">{catalog ? catalog.areas.length + catalog.rooms.length : 'Unavailable'}</div><small className="muted">{catalog ? `${catalog.areas.length} areas, ${catalog.rooms.length} rooms` : 'the catalog cannot be read'}</small></div>
      </section>
      <HarnessCatalogClient items={items} gallery={<LoopGraphGallery graphs={graphs} source={source} note={liveNote} />} />
    </>
  )
}
