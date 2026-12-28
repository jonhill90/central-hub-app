import { hub, type FactStats, type RunList } from '@/lib/hub'
import { graphsOrBundled } from '@/lib/bundled-graphs'
import { WORKER_LABELS } from './acpx'
import { workerOnline } from './live-status'
import { harnessWorkersView, workbenchView } from '@/app/workbench-view'
import { viewGraphs } from '@/app/runs/control'

export type InfraNodeStatus = 'live' | 'standby' | 'unverified'
export type SystemHealthStatus = 'Healthy' | 'Degraded' | 'Unverified'

export interface TinkerLiveData {
  onlineWorkers?: number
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
  loopSource?: 'live' | 'bundled'
  agents: Array<{ id: string; name: string; role: string; status: string; harnessWorker?: boolean }>
  recentRuns: Array<{ id: string; graph: string; status: string; updatedAt: string }>
  infraNodes: Array<{ name: string; kind: string; status: InfraNodeStatus; detail: string; href: string }>
}

export interface SystemHonestyInput {
  runsAvailable: boolean
  factsAvailable: boolean
  notebookConnected: boolean
  workbenchAvailable: boolean
  configuredAgentCount: number
}

export interface SystemHonestySummary {
  configuredAgents: number
  systemStatus: SystemHealthStatus
  systemDetail: string
  infraNodes: TinkerLiveData['infraNodes']
}

export function summarizeSystemHonesty(input: SystemHonestyInput): SystemHonestySummary {
  const coreReads = [
    { label: 'loop-engine', ok: input.runsAvailable },
    { label: 'facts-db', ok: input.factsAvailable },
    { label: 'notebook', ok: input.notebookConnected },
  ]
  const liveCore = coreReads.filter((r) => r.ok)
  const anyLive = liveCore.length > 0 || input.workbenchAvailable

  const systemStatus: SystemHealthStatus =
    liveCore.length === coreReads.length
      ? 'Healthy'
      : anyLive
        ? 'Degraded'
        : 'Unverified'

  const liveLabels = [
    ...liveCore.map((r) => r.label),
    ...(input.workbenchAvailable ? ['workbench'] : []),
  ]
  const systemDetail =
    liveCore.length === coreReads.length
      ? `${liveCore.length}/${coreReads.length} core reads live${input.workbenchAvailable ? ' · workbench' : ''}`
      : anyLive
        ? `${liveCore.length}/${coreReads.length} core reads live (${liveLabels.join(' · ')})`
        : '0/3 core reads verified'

  const c1Parts = [
    input.runsAvailable ? 'loop-engine live' : 'loop-engine unverified',
    input.factsAvailable ? 'facts-db live' : 'facts-db unverified',
  ]

  const infraNodes: TinkerLiveData['infraNodes'] = [
    {
      name: 'c1 Kubernetes',
      kind: 'Cluster',
      status: 'unverified',
      detail: `${c1Parts.join(' · ')} · inspect cluster probes on /systems`,
      href: '/systems',
    },
    {
      name: 'Proxmox (pve)',
      kind: 'Hypervisor',
      status: 'unverified',
      detail: 'Inspect live probes on /systems',
      href: '/systems',
    },
    {
      name: 'VPS App Host',
      kind: 'Docker',
      status: 'unverified',
      detail: 'Inspect live probes on /systems',
      href: '/systems',
    },
    {
      name: 'Edge DNS & Auth',
      kind: 'Platform',
      status: 'standby',
      detail: 'Inspect connectors on /connect',
      href: '/connect/systems',
    },
  ]

  return {
    configuredAgents: Math.max(0, input.configuredAgentCount),
    systemStatus,
    systemDetail,
    infraNodes,
  }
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
  const [agents, list, asked, stats, view, graphs, notebook, harness] = await Promise.all([
    settle(api.getAgents()),
    settle<RunList>(api.runs.list({ status: null, limit: 20 })),
    settle<RunList>(api.runs.list({ status: 'PAUSED_ASK', limit: 20 })),
    settle<FactStats>(api.facts.stats()),
    settle(workbenchView()),
    settle(viewGraphs()),
    settle(api.notebook.state()),
    settle(harnessWorkersView()),
  ])

  const loops = graphsOrBundled(graphs?.graphs)
  const runs = list && list.available ? list.runs : []
  const runningRuns = runs.filter((r) => r.status === 'RUNNING').length
  const pendingApprovals = asked && asked.available ? asked.runs.length : 0

  const wbAgents = view && 'agents' in view && Array.isArray(view.agents) ? view.agents : []
  const mappedAgents: TinkerLiveData['agents'] =
    wbAgents.length > 0
      ? wbAgents.map((a) => ({
          id: a.agent_id,
          name: a.display_name || a.handle || a.agent_id,
          role: a.role || 'Workbench agent',
          status: a.status || 'idle',
        }))
      : (agents ?? []).map((a) => ({
          id: a.id,
          name: a.name ?? a.id,
          role: a.purpose || 'Agent',
          status: 'idle',
        }))

  const configuredAgentCount = mappedAgents.length
  const online = new Map(harness?.workers.filter(workerOnline).map((w) => [w.worker_id, w]))
  for (const [id, worker] of online) {
    const existing = mappedAgents.find((a) => a.id === id)
    if (existing) {
      if (existing.status !== 'running') existing.status = 'online'
      continue
    }
    mappedAgents.push({
      id,
      name: worker.display_name,
      harnessWorker: true,
      role: ['Harness worker', ...worker.harnesses.map((h) => WORKER_LABELS[h])].join(' · '),
      status: 'online',
    })
  }

  const honesty = summarizeSystemHonesty({
    runsAvailable: Boolean(list && list.available),
    factsAvailable: Boolean(stats && stats.available),
    notebookConnected: Boolean(notebook && notebook.connected),
    workbenchAvailable: Boolean(view && view.state === 'on' && Array.isArray(view.agents)),
    configuredAgentCount,
  })

  return {
    onlineWorkers: online.size > 0 ? online.size : undefined,
    runningAgents: runningRuns,
    configuredAgents: honesty.configuredAgents,
    openTasks: runs.filter((r) => r.status === 'RUNNING' || r.status === 'PAUSED_ASK').length,
    chatThreads: 0,
    pendingApprovals,
    systemStatus: honesty.systemStatus,
    systemDetail: honesty.systemDetail,
    factCount: stats && stats.available ? stats.facts : null,
    entityCount: stats && stats.available ? stats.entities : null,
    noteCount: notebook && notebook.connected ? notebook.notes : null,
    loopCount: loops.graphs.filter((g) => g.valid).length,
    loopSource: loops.source,
    agents: mappedAgents,
    recentRuns: runs.slice(0, 6).map((r) => ({
      id: r.run_id,
      graph: r.graph_id,
      status: r.status,
      updatedAt: r.updated_at,
    })),
    infraNodes: honesty.infraNodes,
  }
}
