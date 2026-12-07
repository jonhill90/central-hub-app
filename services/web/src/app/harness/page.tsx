import { Layers } from 'lucide-react'
import { hub } from '@/lib/hub'
import { API_SURFACE } from '@/lib/api-surface'
import { buildHarnessCatalog, type HarnessInput } from '@/lib/harness-catalog'
import { BUNDLED_GRAPHS, graphsOrBundled } from '@/lib/bundled-graphs'
import { HarnessCatalogClient } from '@/components/HarnessCatalogClient'
import { LoopGraphGallery } from '@/components/LoopGraphGallery'
import { controlAllowed, viewGraphs, viewSchedules, viewTopology } from '../runs/control'
import { HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT } from '@/lib/workbench-catalog'
import { C4ArchitectureDiagram } from '@/components/harness/C4ArchitectureDiagram'
import { LoopTopologyGraph } from '@/components/harness/LoopTopologyGraph'
import type { AtlasSpoke } from '@/components/interactions/HarnessFlowAtlas'
import { activityView } from '../activity-view'
import { workbenchView } from '../workbench-view'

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
  // Spec 0062: the loop lab draws each graph's whole topology (the live ones read above, else the bundled copies) and
  // the scheduled loops' cooldowns, read as /loops reads them (with loop control off nothing is read or called).
  const topologies = source === 'live' ? tops.filter((t): t is NonNullable<typeof t> => t !== null) : [...BUNDLED_GRAPHS]
  const schedules = await viewSchedules(await controlAllowed()).catch(() => ({ state: 'error' as const, list: null, note: null, canWrite: false }))
  // Spec 0054: the flow atlas's live counts round the hub core, and the activity that lights its spokes (spec 0062: the
  // newest agent boxes and their events too, an admin's).
  const [stats, nb, wb, activity] = await Promise.all([settle(api.facts.stats()), settle(api.notebook.state()), workbenchView(), activityView({ work: true, boxRead: { limit: 20, details: 3 } })])
  const boxes = wb.state === 'on' && wb.agents ? wb.agents.filter((a) => a.box_runtime !== 'none').length : null
  const spokes: AtlasSpoke[] = [
    { id: 'graphs', label: 'Loop graphs', count: graphs.length, detail: source === 'live' ? 'live from loop-engine' : 'bundled with this build', filter: 'graphs' },
    { id: 'mcp', label: 'MCP tools', count: HUB_MCP_TOOL_COUNT, detail: 'hub-mcp, read-only', href: '/connect' },
    { id: 'api', label: 'API operations', count: API_SURFACE.length, detail: `${API_SURFACE.filter((o) => o.tier === 'admin').length} admins only`, filter: 'api' },
    { id: 'facts', label: 'Facts graph', count: stats && stats.available ? stats.facts : null, detail: stats && stats.available ? `${stats.entities} entities` : 'cannot be read', href: '/facts' },
    { id: 'notebook', label: 'Notebook', count: nb && nb.connected ? nb.notes : null, detail: nb && nb.connected ? 'notes' : 'not connected', href: '/notebook' },
    { id: 'boxes', label: 'Agent boxes', count: boxes, detail: boxes === null ? 'loop control off or signed out' : 'agents with a box', href: '/systems#systems-box-builder' },
    { id: 'agents', label: 'Agents', count: agents ? agents.length : null, detail: 'agent sheets', filter: 'agents' },
    { id: 'rooms', label: 'Areas & rooms', count: catalog ? catalog.areas.length + catalog.rooms.length : null, detail: 'the catalog', filter: 'rooms' },
  ]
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
      <HarnessCatalogClient items={items} gallery={<LoopGraphGallery graphs={graphs} source={source} note={liveNote} />} atlas={{ spokes, initial: activity.events, poll: activity.poll }}
        lab={{ graphs: topologies, schedules, now: activity.now }} />
      {/* Spec 0064: the hub's architecture at three C4 levels (XR-MI6), its counts from the code that owns them, and every
          drawn loop with the agents and tools its nodes name, as one force graph (XR-M42). */}
      <section className="harness-maps" aria-label="Architecture and loop topology">
        <C4ArchitectureDiagram facts={{ mcpTools: HUB_MCP_TOOL_COUNT, mcpAdminTools: HUB_MCP_ADMIN_TOOL_COUNT, loopGraphs: BUNDLED_GRAPHS.length }} />
        <LoopTopologyGraph graphs={topologies} />
      </section>
    </>
  )
}
