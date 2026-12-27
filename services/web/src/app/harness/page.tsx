import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Layers } from 'lucide-react'
import { hub } from '@/lib/hub'
import { API_SURFACE } from '@/lib/api-surface'
import { BUNDLED_GRAPHS, graphsOrBundled } from '@/lib/bundled-graphs'
import { controlAllowed, viewGraphs } from '../runs/control'
import { HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT } from '@/lib/workbench-catalog'
import { SystemArchitectureClient } from '@/components/harness/SystemArchitectureClient'
import { isLegacyApiView, parseArchitectureView } from '@/lib/page-views'
import type { CpFacts } from '@/lib/control-plane'
import { workbenchView } from '../workbench-view'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>
const settle = async <T,>(p: Promise<T>): Promise<T | null> => {
  try {
    return await p
  } catch {
    return null
  }
}

export default async function Harness({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = (await searchParams) ?? {}
  const rawView = Array.isArray(sp.view) ? sp.view[0] : sp.view
  // The Hub API contract moved to its own page; an old `?view=api` link goes there.
  if (isLegacyApiView(rawView)) redirect('/developer/api')
  const initialView = parseArchitectureView(rawView)

  const api = hub()
  const [live, agents, stats, nb, wb, control] = await Promise.all([
    settle(viewGraphs()),
    settle(api.getAgents()),
    settle(api.facts.stats()),
    settle(api.notebook.state()),
    workbenchView(),
    controlAllowed().catch(() => false),
  ])
  const { graphs, source } = graphsOrBundled(live?.graphs)
  const validGraphCount = graphs.filter((g) => g.valid).length
  const boxes = wb.state === 'on' && wb.agents ? wb.agents.filter((a) => a.box_runtime !== 'none').length : null
  const plane: CpFacts = {
    mcpTools: HUB_MCP_TOOL_COUNT,
    mcpAdminTools: HUB_MCP_ADMIN_TOOL_COUNT,
    apiOps: API_SURFACE.length,
    apiAdminOps: API_SURFACE.filter((o) => o.tier === 'admin').length,
    loopGraphs: validGraphCount,
    graphSource: source,
    loopControl: control,
    facts: stats && stats.available ? stats.facts : null,
    notes: nb && nb.connected ? nb.notes : null,
    boxes,
    agents: agents ? agents.length : null,
  }

  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><Layers size={24} aria-hidden="true" /> System Architecture</h1>
        <p className="muted">
          Control-plane topology and C4 model. Open the interactive{' '}
          <Link href="/architecture">LikeC4 Architecture Map</Link>; REST API and hub-mcp tools live on{' '}
          <Link href="/developer/api">API &amp; Developer</Link>; agent harnesses live on{' '}
          <Link href="/connect/harnesses">/connect/harnesses</Link>; workflows live on{' '}
          <Link href="/loops">Workflows</Link>.
        </p>
      </div>
      <SystemArchitectureClient
        initialView={initialView}
        plane={plane}
        c4Facts={{
          mcpTools: HUB_MCP_TOOL_COUNT,
          mcpAdminTools: HUB_MCP_ADMIN_TOOL_COUNT,
          loopGraphs: BUNDLED_GRAPHS.length,
        }}
      />
    </div>
  )
}
