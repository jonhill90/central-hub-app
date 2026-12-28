// The ONE client pages use for data. Two implementations behind one interface:
//   local: reads through catalog.ts, agents.ts and the other readers in src/lib/ (the default)
//   http:  calls a backend described by the OpenAPI file in openapi/, at HUB_API_URL
// Swapping the backend means setting HUB_API_MODE=http and HUB_API_URL; the
// backend must pass `npm run contract`.
import { getCatalog as readCatalog, loadPackWidgets as readPackWidgets } from './catalog'
import { getAgents as readAgents } from './agents'
import type { Catalog } from './types'
import type { AgentView } from './sheet'
import * as nb from './notebook'
import { getProxmox, type ProxmoxSnapshot, type SnapshotState } from './systems'
import { getWork, type WorkGraph } from './work'
import type { FolderView, NoteMeta, NoteView, NotebookState } from './notebook'
import * as factGraph from './facts'
import { FactsError, LIMIT_MAX, type FactAnswer, type FactQuery, type FactStats, type GraphAnswer } from './facts'
import * as loopRuns from './runs'
import { RunsError, type RunDetail, type RunList, type RunQuery, type RunsUnavailable } from './runs'
import type { WorkTaskList } from './work-board-catalog'
import { buildNotebookGraph, type NotebookGraphRead } from './notebook-graph'
import { parseBacklog, type BacklogRead } from './backlog'
import { browseNotes, browseParams, type BrowseOptions, type BrowseResult } from './knowledge-taxonomy'

/** Spec 0039: the task board read straight from schema loop (read-only), or why not. */
export type TaskBoardRead = RunsUnavailable | { available: true; board: WorkTaskList }

export type { FolderView, NoteMeta, NoteView, NotebookState }
export type { NotebookGraph, NotebookGraphEdge, NotebookGraphFolder, NotebookGraphNode, NotebookGraphRead } from './notebook-graph'
export { NotebookError } from './notebook'
export const taskNotes = (folder: string): { path: string; props: Record<string, string> }[] => nb.folderProperties(folder)
export const loadPackWidgets = () => readPackWidgets()
export type { ProxmoxResource, ProxmoxSnapshot, SnapshotState } from './systems'
export type { WorkGraph, WorkItem, WorkFinding, WorkThread, WorkTask } from './work'
export { FactsError, GRAPH_LIMIT, parseFactQuery, TRUST_GRADES } from './facts'
export type { EntityMeta, Evidence, Fact, FactAnswer, FactQuery, FactStats, GraphAnswer, TrustGrade } from './facts'
export { RunsError, RUN_STATUSES, checkRunId, parseRunQuery } from './runs'
export type { RunDetail, RunEvent, RunLease, RunList, RunMessage, RunQuery, RunStatus, RunStep, RunSummary, RunsUnavailable } from './runs'

export interface HubApi {
  getCatalog(): Promise<Catalog>
  getAgents(): Promise<AgentView[]>
  systems: { proxmox(): Promise<SnapshotState<{ snapshot: ProxmoxSnapshot }>> }
  work(): Promise<SnapshotState<{ graph: WorkGraph }>>
  facts: {
    query(q: FactQuery): Promise<FactAnswer>; stats(): Promise<FactStats>
    /** Spec 0052: the graph view's facts (up to GRAPH_LIMIT, relationships first) with each named entity's kind and label. */
    queryGraph(q: Omit<FactQuery, 'limit'> & { limit?: number | null }): Promise<GraphAnswer>
  }
  runs: { list(q: RunQuery): Promise<RunList>; get(runId: string): Promise<RunDetail>; tasks(): Promise<TaskBoardRead> }
  notebook: {
    state(): Promise<NotebookState>
    folder(path: string): Promise<FolderView>
    note(path: string): Promise<NoteView>
    search(q: string): Promise<NoteMeta[]>
    browse(opts: BrowseOptions): Promise<BrowseResult>
    /** Spec 0066: every note and the links between them (notebook-graph.ts), or why the notebook cannot be read. */
    graph(): Promise<NotebookGraphRead>
    /** Spec 0067: the program backlog (backlog.ts) from the notebook's JSON file, or why there is none. */
    backlog(): Promise<BacklogRead>
  }
}

export const localHub: HubApi = {
  getCatalog: async () => readCatalog(),
  getAgents: async () => readAgents(),
  systems: { proxmox: async () => getProxmox() },
  work: async () => getWork(),
  facts: { query: (q) => factGraph.query(q), stats: () => factGraph.stats(), queryGraph: (q) => factGraph.queryGraph(q) },
  runs: { list: (q) => loopRuns.list(q), get: (id) => loopRuns.get(id), tasks: () => loopRuns.workBoard() },
  notebook: {
    state: async () => nb.state(),
    folder: async (p) => nb.getFolder(p),
    note: async (p) => nb.getNote(p),
    search: async (q) => nb.search(q),
    browse: async (opts) => browseNotes(nb.index().notes, opts),
    graph: async () => {
      try { const v = nb.vaultFiles(); return { connected: true, ...buildNotebookGraph(v.files, v.truncated) } } catch (e) {
        if (e instanceof nb.NotebookError) return { connected: false, reason: e.message }
        throw e
      }
    },
    backlog: async () => { const r = nb.readNotebookBacklog(); return r.ok ? parseBacklog(r.text) : { connected: false, reason: r.reason } },
  },
}

export function httpHub(baseUrl: string, fetchFn: typeof fetch = fetch): HubApi {
  const base = baseUrl.replace(/\/$/, '')
  async function get<T>(path: string): Promise<T> {
    const res = await fetchFn(base + path, { cache: 'no-store' })
    if (!res.ok) throw new Error(`Hub API ${path} answered ${res.status}`)
    return (await res.json()) as T
  }
  // A refused parameter (400) or an unreadable graph (500) comes back as the same FactsError the local reader throws.
  async function getFacts<T>(path: string): Promise<T> {
    const res = await fetchFn(base + path, { cache: 'no-store' })
    if (res.status === 400 || res.status === 500) {
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null
      throw new FactsError(res.status, typeof body?.error === 'string' ? body.error : `Hub API ${path} answered ${res.status}`)
    }
    if (!res.ok) throw new Error(`Hub API ${path} answered ${res.status}`)
    return (await res.json()) as T
  }
  // A refused parameter (400), no such run (404) or an unreadable database (500) comes back as the local RunsError.
  async function getRuns<T>(path: string): Promise<T> {
    const res = await fetchFn(base + path, { cache: 'no-store' })
    if (res.status === 400 || res.status === 404 || res.status === 500) {
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null
      throw new RunsError(res.status, typeof body?.error === 'string' ? body.error : `Hub API ${path} answered ${res.status}`)
    }
    if (!res.ok) throw new Error(`Hub API ${path} answered ${res.status}`)
    return (await res.json()) as T
  }
  return {
    getCatalog: () => get<Catalog>('/api/v1/catalog'),
    getAgents: async () => (await get<{ agents: AgentView[] }>('/api/v1/agents')).agents,
    systems: { proxmox: () => get<SnapshotState<{ snapshot: ProxmoxSnapshot }>>('/api/v1/systems/proxmox') },
    work: () => get<SnapshotState<{ graph: WorkGraph }>>('/api/v1/work'),
    facts: {
      query: (q) => {
        const p = new URLSearchParams()
        for (const [k, v] of Object.entries(q)) if (v !== null) p.set(k, String(v))
        return getFacts<FactAnswer>('/api/v1/facts?' + p.toString())
      },
      stats: () => getFacts<FactStats>('/api/v1/facts/stats'),
      // The contract has no graph read: a remote backend gives the API's own bounded answer and no entity labels.
      queryGraph: async (q) => {
        const p = new URLSearchParams()
        for (const [k, v] of Object.entries({ ...q, limit: Math.min(q.limit ?? LIMIT_MAX, LIMIT_MAX) })) if (v !== null) p.set(k, String(v))
        const a = await getFacts<FactAnswer>('/api/v1/facts?' + p.toString())
        return a.available ? { ...a, entities: {} } : a
      },
    },
    runs: {
      list: (q) => {
        const p = new URLSearchParams()
        for (const [k, v] of Object.entries(q)) if (v !== null) p.set(k, String(v))
        return getRuns<RunList>('/api/v1/runs?' + p.toString())
      },
      get: (id) => getRuns<RunDetail>('/api/v1/runs/' + encodeURIComponent(id)),
      // The contract serves the board only through loop-engine (/api/v1/workbench/tasks), so a remote backend has no copy.
      tasks: async () => ({ available: false, reason: 'loop_schema_unavailable', detail: 'the task board is read through loop-engine only' }),
    },
    notebook: {
      state: () => get<NotebookState>('/api/v1/notebook'),
      folder: (p) => get<FolderView>('/api/v1/notebook/folder?path=' + encodeURIComponent(p)),
      note: (p) => get<NoteView>('/api/v1/notebook/note?path=' + encodeURIComponent(p)),
      search: async (q) => (await get<{ notes: NoteMeta[] }>('/api/v1/notebook/search?q=' + encodeURIComponent(q))).notes,
      browse: (opts) => get<BrowseResult>('/api/v1/notebook/browse?' + browseParams(opts)),
      // A closed or unconnected notebook answers 503 with its reason, as the local reader says it.
      graph: async () => {
        const res = await fetchFn(base + '/api/v1/notebook/graph', { cache: 'no-store' })
        if (res.status === 503) {
          const body = (await res.json().catch(() => null)) as { error?: unknown } | null
          return { connected: false, reason: typeof body?.error === 'string' ? body.error : 'the notebook is not connected' }
        }
        if (!res.ok) throw new Error(`Hub API /api/v1/notebook/graph answered ${res.status}`)
        return { connected: true, ...((await res.json()) as Omit<Extract<NotebookGraphRead, { connected: true }>, 'connected'>) }
      },
      // The contract has no backlog read: a remote backend says so rather than guess.
      backlog: async () => ({ connected: false, reason: 'the program backlog is read from a notebook mounted in this app only' }),
    },
  }
}

export function hub(): HubApi {
  if (process.env.HUB_API_MODE === 'http') {
    const url = process.env.HUB_API_URL
    if (!url) throw new Error('HUB_API_MODE=http needs HUB_API_URL')
    return httpHub(url)
  }
  return localHub
}
