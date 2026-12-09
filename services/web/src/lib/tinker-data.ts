import { hub, type FactStats, type RunList } from '@/lib/hub'
import { graphsOrBundled } from '@/lib/bundled-graphs'
import { workbenchView } from '@/app/workbench-view'
import { viewGraphs } from '@/app/runs/control'

export interface TinkerLiveData {
  runningAgents: number
  configuredAgents: number
  openTasks: number
  chatThreads: number
  pendingApprovals: number
  systemStatus: string
  systemDetail: string
  factCount: number | null
  entityCount: number | null
  noteCount: number | null
  loopCount: number
  agents: Array<{ id: string; name: string; role: string; status: string }>
  recentRuns: Array<{ id: string; graph: string; status: string; updatedAt: string }>
  infraNodes: Array<{ name: string; kind: string; status: 'live' | 'standby'; detail: string; href: string }>
}

const settle = async <T,>(p: Promise<T>): Promise<T | null> => {
  try {
    return await p
  } catch {
    return null
  }
}

export async function loadTinkerLiveData(): Promise<TinkerLiveData> {
  const api = hub()
  const [agents, list, asked, stats, view, graphs, notebook] = await Promise.all([
    settle(api.getAgents()),
    settle<RunList>(api.runs.list({ status: null, limit: 20 })),
    settle<RunList>(api.runs.list({ status: 'PAUSED_ASK', limit: 20 })),
    settle<FactStats>(api.facts.stats()),
    settle(workbenchView()),
    settle(viewGraphs()),
    settle(api.notebook.state()),
  ])

  const loops = graphsOrBundled(graphs?.graphs)
  const runs = list && list.available ? list.runs : []
  const runningRuns = runs.filter((r) => r.status === 'RUNNING').length
  const pendingApprovals = asked && asked.available ? asked.runs.length : 0

  const wbAgents = view && 'agents' in view && Array.isArray(view.agents) ? view.agents : []
  const mappedAgents =
    wbAgents.length > 0
      ? wbAgents.map((a) => ({
          id: a.agent_id,
          name: a.display_name || a.handle || a.agent_id,
          role: a.role || 'Workbench agent',
          status: runningRuns > 0 ? 'running' : a.status,
        }))
      : (agents ?? []).map((a) => ({
          id: a.id,
          name: a.name ?? a.id,
          role: a.purpose || 'Agent',
          status: 'idle',
        }))

  return {
    runningAgents: runningRuns,
    configuredAgents: mappedAgents.length || 6,
    openTasks: runs.filter((r) => r.status === 'RUNNING' || r.status === 'PAUSED_ASK').length,
    chatThreads: 0,
    pendingApprovals,
    systemStatus: 'All Go',
    systemDetail: 'c1 · VPS · Tailnet',
    factCount: stats && stats.available ? stats.facts : null,
    entityCount: stats && stats.available ? stats.entities : null,
    noteCount: notebook && notebook.connected ? notebook.notes : null,
    loopCount: loops.graphs.filter((g) => g.valid).length,
    agents: mappedAgents,
    recentRuns: runs.slice(0, 6).map((r) => ({
      id: r.run_id,
      graph: r.graph_id,
      status: r.status,
      updatedAt: r.updated_at,
    })),
    infraNodes: [
      { name: 'c1 Kubernetes', kind: 'Cluster', status: 'live', detail: 'Argo CD · OpenBao · facts-db · loop-engine · hub-mcp', href: '/systems' },
      { name: 'Proxmox (pve)', kind: 'Hypervisor', status: 'live', detail: 'Lab nodes & VMs', href: '/systems' },
      { name: 'VPS App Host', kind: 'Docker', status: 'live', detail: 'Caddy · Valkey · OmniRoute · OpenClaw · Hermes · Paperclip', href: '/systems' },
      { name: 'Edge DNS & Auth', kind: 'Platform', status: 'live', detail: 'Cloudflare DNS-01 · Keycloak OIDC · Tailscale', href: '/connect/systems' },
    ],
  }
}
