// Plain-English Execution Graph model, cycle-safe topological wave layout, and <= 5 Active Signal WIP cap.
// Grounded in Execution/Coordination Graph engineering (arXiv:2608.21156v2): pure TypeScript, zero Node/DOM deps.
import type { SignalItem } from './signals'

export const MAX_ACTIVE_SIGNALS = 5

export const SIGNAL_LANES = ['active', 'queued', 'noise', 'done'] as const
export type SignalLane = (typeof SIGNAL_LANES)[number]

export const SIGNAL_EXECUTION_STATUSES = ['running', 'ready', 'blocked', 'verified'] as const
export type SignalExecutionStatus = (typeof SIGNAL_EXECUTION_STATUSES)[number]

export const EXECUTION_GRAPH_FILTERS = ['all', 'active', 'noise', 'parallel_ready'] as const
export type ExecutionGraphFilter = (typeof EXECUTION_GRAPH_FILTERS)[number]

export interface SignalNode {
  id: string
  title: string
  plainEnglishGoal: string
  lane: SignalLane
  status: SignalExecutionStatus
  ownerRole: string
  dependsOn: string[]
  unresolvedExternalDeps?: string[]
  doneGate: string
  wave: number
  hasSelfLoop?: boolean
  sourceSignalId?: string
  category?: string
}

export type SignalNodeInput = Omit<SignalNode, 'wave'> & { wave?: number }

export interface ExecutionGraphEdge {
  id: string
  from: string
  to: string
  isCycleFallback: boolean
}

export interface ExecutionWave {
  wave: number
  label: string
  nodes: SignalNode[]
  parallelCount: number
}

export interface ExecutionGraphModel {
  nodes: SignalNode[]
  edges: ExecutionGraphEdge[]
  waves: ExecutionWave[]
  hasCycle: boolean
  cycleNodeIds: string[]
  activeCount: number
  activeLimit: number
  isOverWipCap: boolean
  remainingActiveSlots: number
  noiseCount: number
  parallelReadyIds: string[]
  sourceMode: 'live' | 'sample'
  dependencySource: 'persisted' | 'inferred' | 'sample'
}

export interface PromotionGateResult {
  allowed: boolean
  reason: string
  blockers: SignalNode[]
}

export interface PromotionMutationResult {
  ok: boolean
  nodes: SignalNode[]
  reason: string
}

export interface SelectionHighlight {
  selectedId: string
  upstreamNodes: Set<string>
  downstreamNodes: Set<string>
  relatedNodes: Set<string>
  upstreamEdges: Set<string>
  downstreamEdges: Set<string>
}

export interface FilteredGraphView {
  filter: ExecutionGraphFilter
  nodes: SignalNode[]
  edges: ExecutionGraphEdge[]
  waves: ExecutionWave[]
}

export interface LayoutColumn {
  wave: number
  label: string
  parallelCount: number
  x: number
  width: number
}

export interface LayoutNode {
  node: SignalNode
  x: number
  y: number
  w: number
  h: number
}

export interface LayoutEdge {
  id: string
  from: string
  to: string
  isCycleFallback: boolean
  path: string
}

export interface ExecutionGraphLayout {
  width: number
  height: number
  columns: LayoutColumn[]
  nodes: LayoutNode[]
  edges: LayoutEdge[]
}

const LANE_SORT_ORDER: Record<SignalLane, number> = {
  active: 0,
  queued: 1,
  noise: 2,
  done: 3,
}

const NODE_W = 228
const NODE_H = 92
const COL_GAP = 72
const ROW_GAP = 22
const PAD_X = 24
const PAD_TOP = 58
const PAD_BOTTOM = 28

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export function isNodeResolved(node: Pick<SignalNode, 'lane' | 'status'>): boolean {
  return node.lane === 'done' || node.status === 'verified'
}

export function clipLabel(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  return `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

/** Deterministic Tarjan SCC finder to identify exact nodes participating in dependency cycles. */
function findExactCycleNodeIds(
  allIds: readonly string[],
  dependentsById: ReadonlyMap<string, readonly string[]>,
  selfLoopIds: ReadonlySet<string>,
): Set<string> {
  let index = 0
  const indices = new Map<string, number>()
  const lowlink = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const cycleIds = new Set<string>(selfLoopIds)

  const strongConnect = (v: string) => {
    indices.set(v, index)
    lowlink.set(v, index)
    index += 1
    stack.push(v)
    onStack.add(v)

    for (const w of dependentsById.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w)
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!))
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!))
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component: string[] = []
      while (stack.length > 0) {
        const w = stack.pop()!
        onStack.delete(w)
        component.push(w)
        if (w === v) break
      }
      if (component.length > 1) {
        for (const id of component) cycleIds.add(id)
      }
    }
  }

  for (const id of allIds) {
    if (!indices.has(id)) strongConnect(id)
  }
  return cycleIds
}

/** Synchronous promotion slot reservation guard preventing concurrent promotions from breaching the WIP cap. */
export interface PromotionSlotGuard {
  tryReserve(signalId: string, currentActiveCount: number): boolean
  release(signalId: string): void
  pendingCount(): number
}

export function createPromotionSlotGuard(activeLimit = MAX_ACTIVE_SIGNALS): PromotionSlotGuard {
  const pending = new Set<string>()
  return {
    tryReserve(signalId: string, currentActiveCount: number): boolean {
      if (pending.has(signalId)) return false
      if (currentActiveCount + pending.size >= activeLimit) return false
      pending.add(signalId)
      return true
    },
    release(signalId: string): void {
      pending.delete(signalId)
    },
    pendingCount(): number {
      return pending.size
    },
  }
}

/** Deterministic, cycle-safe topological wave computation (Kahn's algorithm + Tarjan SCC + longest-path wave assignment). */
export function computeExecutionGraph(
  inputs: readonly SignalNodeInput[],
  options: {
    sourceMode?: 'live' | 'sample'
    dependencySource?: 'persisted' | 'inferred' | 'sample'
    activeLimit?: number
    globalActiveCount?: number
  } = {},
): ExecutionGraphModel {
  const activeLimit = Math.max(1, options.activeLimit ?? MAX_ACTIVE_SIGNALS)
  const sourceMode = options.sourceMode ?? 'live'
  const dependencySource = options.dependencySource ?? (sourceMode === 'sample' ? 'sample' : 'persisted')

  // Deduplicate by id deterministically (first wins if duplicate ids appear).
  const byId = new Map<string, SignalNodeInput>()
  for (const raw of inputs) {
    const id = raw.id.trim()
    if (!id || byId.has(id)) continue
    byId.set(id, { ...raw, id })
  }

  const allIds = [...byId.keys()].sort(cmp)

  // Sanitize dependsOn: keep in-slice valid existing IDs for graph edges, and preserve outside-slice
  // unresolved dependency IDs in `unresolvedExternalDeps` so filtered views never bypass promotion gates.
  const depsById = new Map<string, string[]>()
  const externalDepsById = new Map<string, string[]>()
  const dependentsById = new Map<string, string[]>()
  const inDegree = new Map<string, number>()
  const selfLoopIds = new Set<string>()

  for (const id of allIds) {
    depsById.set(id, [])
    externalDepsById.set(id, [])
    dependentsById.set(id, [])
    inDegree.set(id, 0)
  }

  for (const id of allIds) {
    const raw = byId.get(id)!
    if (raw.hasSelfLoop) selfLoopIds.add(id)
    const seen = new Set<string>()
    const seenExt = new Set<string>()
    const validDeps: string[] = []
    const extDeps: string[] = []
    for (const dep of raw.dependsOn) {
      const cleanDep = dep.trim()
      if (!cleanDep) continue
      if (cleanDep === id) {
        selfLoopIds.add(id)
        continue
      }
      if (!byId.has(cleanDep)) {
        if (!seenExt.has(cleanDep)) {
          seenExt.add(cleanDep)
          extDeps.push(cleanDep)
        }
        continue
      }
      if (seen.has(cleanDep)) continue
      seen.add(cleanDep)
      validDeps.push(cleanDep)
    }
    for (const ext of raw.unresolvedExternalDeps ?? []) {
      const cleanExt = ext.trim()
      if (!cleanExt || cleanExt === id || byId.has(cleanExt) || seenExt.has(cleanExt)) continue
      seenExt.add(cleanExt)
      extDeps.push(cleanExt)
    }
    validDeps.sort(cmp)
    extDeps.sort(cmp)
    depsById.set(id, validDeps)
    externalDepsById.set(id, extDeps)
    inDegree.set(id, validDeps.length)
    for (const dep of validDeps) {
      dependentsById.get(dep)!.push(id)
    }
  }

  for (const id of allIds) {
    dependentsById.get(id)!.sort(cmp)
  }

  // Kahn's topological traversal with deterministic lexicographic ready queue.
  const ready: string[] = allIds.filter((id) => (inDegree.get(id) ?? 0) === 0)
  const waveById = new Map<string, number>()
  const visited = new Set<string>()

  for (const id of ready) {
    waveById.set(id, 1)
  }

  while (ready.length > 0) {
    ready.sort(cmp)
    const current = ready.shift()!
    visited.add(current)
    const currentWave = waveById.get(current) ?? 1

    for (const next of dependentsById.get(current) ?? []) {
      const candidateWave = currentWave + 1
      waveById.set(next, Math.max(waveById.get(next) ?? 1, candidateWave))
      const nextDegree = (inDegree.get(next) ?? 0) - 1
      inDegree.set(next, nextDegree)
      if (nextDegree === 0) {
        ready.push(next)
      }
    }
  }

  // Cycle safety: use Tarjan SCC so ONLY actual cyclic nodes (SCC size >= 2 or self-loop) are marked cyclic,
  // while acyclic descendants of cycles remain non-cyclic and are placed cleanly in a subsequent wave.
  const unvisitedIds = allIds.filter((id) => !visited.has(id))
  const cycleSet = findExactCycleNodeIds(allIds, dependentsById, selfLoopIds)
  const cycleNodeIds = [...cycleSet].sort(cmp)
  const hasCycle = cycleNodeIds.length > 0

  if (unvisitedIds.length > 0) {
    let maxVisitedWave = 0
    for (const w of waveById.values()) {
      if (w > maxVisitedWave) maxVisitedWave = w
    }
    const baseCycleWave = maxVisitedWave + 1
    // Place true cyclic nodes first at baseCycleWave (or after any visited upstream node).
    const unvisitedCyclic = unvisitedIds.filter((id) => cycleSet.has(id))
    for (const id of unvisitedCyclic) {
      let maxUpstreamVisited = 0
      for (const dep of depsById.get(id) ?? []) {
        if (visited.has(dep)) {
          maxUpstreamVisited = Math.max(maxUpstreamVisited, waveById.get(dep) ?? 1)
        }
      }
      waveById.set(id, Math.max(baseCycleWave, maxUpstreamVisited + 1))
    }

    // Place acyclic descendants of cycles in topological order after their upstream dependencies.
    const postCycle = unvisitedIds.filter((id) => !cycleSet.has(id))
    const postSet = new Set(postCycle)
    const postInDegree = new Map<string, number>()
    for (const id of postCycle) {
      const deg = (depsById.get(id) ?? []).filter((d) => postSet.has(d)).length
      postInDegree.set(id, deg)
      let maxUp = baseCycleWave
      for (const dep of depsById.get(id) ?? []) {
        if (!postSet.has(dep)) {
          maxUp = Math.max(maxUp, waveById.get(dep) ?? baseCycleWave)
        }
      }
      waveById.set(id, maxUp + 1)
    }
    const postReady = postCycle.filter((id) => (postInDegree.get(id) ?? 0) === 0).sort(cmp)
    while (postReady.length > 0) {
      postReady.sort(cmp)
      const cur = postReady.shift()!
      const curWave = waveById.get(cur) ?? baseCycleWave + 1
      for (const next of dependentsById.get(cur) ?? []) {
        if (!postSet.has(next)) continue
        waveById.set(next, Math.max(waveById.get(next) ?? curWave + 1, curWave + 1))
        const nd = (postInDegree.get(next) ?? 0) - 1
        postInDegree.set(next, nd)
        if (nd === 0) postReady.push(next)
      }
    }
  }

  const nodes: SignalNode[] = allIds
    .map((id) => {
      const raw = byId.get(id)!
      const extDeps = externalDepsById.get(id) ?? []
      return {
        id,
        title: raw.title,
        plainEnglishGoal: raw.plainEnglishGoal,
        lane: raw.lane,
        status: raw.status,
        ownerRole: raw.ownerRole,
        dependsOn: depsById.get(id) ?? [],
        ...(extDeps.length > 0 ? { unresolvedExternalDeps: extDeps } : {}),
        doneGate: raw.doneGate,
        wave: waveById.get(id) ?? 1,
        ...(selfLoopIds.has(id) ? { hasSelfLoop: true } : {}),
        ...(raw.sourceSignalId ? { sourceSignalId: raw.sourceSignalId } : {}),
        ...(raw.category ? { category: raw.category } : {}),
      }
    })
    .sort((a, b) => a.wave - b.wave || LANE_SORT_ORDER[a.lane] - LANE_SORT_ORDER[b.lane] || cmp(a.id, b.id))

  const nodeMap = new Map(nodes.map((n) => [n.id, n]))

  const edges: ExecutionGraphEdge[] = []
  for (const node of nodes) {
    for (const dep of node.dependsOn) {
      const fromNode = nodeMap.get(dep)
      if (!fromNode) continue
      const isCycleFallback = fromNode.wave >= node.wave
      edges.push({
        id: `${dep}->${node.id}`,
        from: dep,
        to: node.id,
        isCycleFallback,
      })
    }
  }
  edges.sort((a, b) => cmp(a.id, b.id))

  const waveGroups = new Map<number, SignalNode[]>()
  for (const node of nodes) {
    const bucket = waveGroups.get(node.wave)
    if (bucket) bucket.push(node)
    else waveGroups.set(node.wave, [node])
  }

  const waves: ExecutionWave[] = [...waveGroups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([wave, waveNodes]) => ({
      wave,
      label: `Wave ${wave}`,
      nodes: waveNodes,
      parallelCount: waveNodes.filter((n) => !isNodeResolved(n)).length,
    }))

  const localActiveCount = nodes.filter((n) => n.lane === 'active').length
  const activeCount =
    typeof options.globalActiveCount === 'number' && Number.isFinite(options.globalActiveCount)
      ? Math.max(localActiveCount, Math.max(0, Math.floor(options.globalActiveCount)))
      : localActiveCount
  const noiseCount = nodes.filter((n) => n.lane === 'noise').length
  const parallelReadyIds = nodes
    .filter((n) => {
      if (isNodeResolved(n) || n.lane === 'noise' || n.status === 'blocked' || cycleSet.has(n.id)) return false
      if (n.unresolvedExternalDeps && n.unresolvedExternalDeps.length > 0) return false
      return n.dependsOn.every((depId) => {
        const dep = nodeMap.get(depId)
        return !dep || isNodeResolved(dep)
      })
    })
    .map((n) => n.id)

  return {
    nodes,
    edges,
    waves,
    hasCycle,
    cycleNodeIds,
    activeCount,
    activeLimit,
    isOverWipCap: activeCount > activeLimit,
    remainingActiveSlots: Math.max(0, activeLimit - activeCount),
    noiseCount,
    parallelReadyIds,
    sourceMode,
    dependencySource,
  }
}

/** Direct upstream nodes that are not yet verified/done. */
export function getUpstreamBlockers(graph: ExecutionGraphModel, nodeId: string): SignalNode[] {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]))
  const target = nodeMap.get(nodeId)
  if (!target) return []
  return target.dependsOn
    .map((depId) => nodeMap.get(depId))
    .filter((dep): dep is SignalNode => dep !== undefined && !isNodeResolved(dep))
}

export function getDirectUpstream(graph: ExecutionGraphModel, nodeId: string): SignalNode[] {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]))
  const target = nodeMap.get(nodeId)
  if (!target) return []
  return target.dependsOn.map((depId) => nodeMap.get(depId)).filter((dep): dep is SignalNode => Boolean(dep))
}

export function getDirectDownstream(graph: ExecutionGraphModel, nodeId: string): SignalNode[] {
  return graph.nodes.filter((n) => n.dependsOn.includes(nodeId))
}

/** Cycle-safe selection highlight for transitive upstream dependencies and downstream unlocks. */
export function getSelectionHighlight(graph: ExecutionGraphModel, selectedId: string | null): SelectionHighlight | null {
  if (!selectedId) return null
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]))
  if (!nodeMap.has(selectedId)) return null

  const upstreamNodes = new Set<string>()
  const downstreamNodes = new Set<string>()
  const upstreamEdges = new Set<string>()
  const downstreamEdges = new Set<string>()

  // BFS upstream (dependencies)
  const upQueue: string[] = [selectedId]
  const upSeen = new Set<string>([selectedId])
  while (upQueue.length > 0) {
    const cur = upQueue.shift()!
    for (const edge of graph.edges) {
      if (edge.to === cur) {
        upstreamEdges.add(edge.id)
        if (!upSeen.has(edge.from)) {
          upSeen.add(edge.from)
          upstreamNodes.add(edge.from)
          upQueue.push(edge.from)
        }
      }
    }
  }

  // BFS downstream (unlocks)
  const downQueue: string[] = [selectedId]
  const downSeen = new Set<string>([selectedId])
  while (downQueue.length > 0) {
    const cur = downQueue.shift()!
    for (const edge of graph.edges) {
      if (edge.from === cur) {
        downstreamEdges.add(edge.id)
        if (!downSeen.has(edge.to)) {
          downSeen.add(edge.to)
          downstreamNodes.add(edge.to)
          downQueue.push(edge.to)
        }
      }
    }
  }

  const relatedNodes = new Set<string>([selectedId, ...upstreamNodes, ...downstreamNodes])
  return { selectedId, upstreamNodes, downstreamNodes, relatedNodes, upstreamEdges, downstreamEdges }
}

/** Check whether a Noise Queue or Queued node can be promoted into Active Signals (<= 5 WIP cap + clear blockers). */
export function canPromoteToActiveSignal(graph: ExecutionGraphModel, nodeId: string): PromotionGateResult {
  const node = graph.nodes.find((n) => n.id === nodeId)
  if (!node) {
    return { allowed: false, reason: 'Signal node not found in graph.', blockers: [] }
  }
  if (node.lane === 'active') {
    return { allowed: false, reason: 'Already in Active Signals.', blockers: [] }
  }
  if (node.lane === 'done' || node.status === 'verified') {
    return { allowed: false, reason: 'Already verified and complete.', blockers: [] }
  }
  if (graph.cycleNodeIds.includes(nodeId)) {
    return {
      allowed: false,
      reason: 'Blocked by a dependency cycle involving this signal. Break the cycle first.',
      blockers: getUpstreamBlockers(graph, nodeId),
    }
  }
  const blockers = getUpstreamBlockers(graph, nodeId)
  const externalBlockers = node.unresolvedExternalDeps ?? []
  if (blockers.length > 0 || externalBlockers.length > 0) {
    const names = [...blockers.map((b) => b.title), ...externalBlockers.map((id) => `${id} (outside view)`)].join(', ')
    const totalBlockers = blockers.length + externalBlockers.length
    return {
      allowed: false,
      reason: `Waiting on ${totalBlockers} upstream blocker${totalBlockers === 1 ? '' : 's'}: ${names}.`,
      blockers,
    }
  }
  if (graph.activeCount >= graph.activeLimit) {
    return {
      allowed: false,
      reason: `Active Signal cap reached (${graph.activeCount} / ${graph.activeLimit}). Move or finish an active signal first.`,
      blockers: [],
    }
  }
  return {
    allowed: true,
    reason: 'Ready to promote into Active Signals.',
    blockers: [],
  }
}

/** Immutably promote a Noise/Queued node into Active Signals if WIP cap and blocker gates pass. */
export function promoteNodeToActive(
  nodes: readonly SignalNode[],
  nodeId: string,
  activeLimit = MAX_ACTIVE_SIGNALS,
  globalActiveCount?: number,
): PromotionMutationResult {
  const graph = computeExecutionGraph(nodes, { activeLimit, globalActiveCount })
  const gate = canPromoteToActiveSignal(graph, nodeId)
  if (!gate.allowed) {
    return { ok: false, nodes: [...graph.nodes], reason: gate.reason }
  }
  const next = graph.nodes.map((n) =>
    n.id === nodeId
      ? {
          ...n,
          lane: 'active' as const,
          status: 'running' as const,
        }
      : n,
  )
  return {
    ok: true,
    nodes: next,
    reason: 'Promoted to Active Signals.',
  }
}

/** Immutably move an Active or Queued node out of Active Signals (to `noise` in preview or `queued` for live saved status). */
export function demoteNodeToNoise(
  nodes: readonly SignalNode[],
  nodeId: string,
  targetLane: 'noise' | 'queued' = 'noise',
): PromotionMutationResult {
  const graph = computeExecutionGraph(nodes)
  const target = graph.nodes.find((n) => n.id === nodeId)
  if (!target) {
    return { ok: false, nodes: [...graph.nodes], reason: 'Signal node not found in graph.' }
  }
  if (target.lane === 'done' || target.status === 'verified') {
    return { ok: false, nodes: [...graph.nodes], reason: 'Verified signals stay in Done.' }
  }
  if (target.lane === targetLane) {
    return {
      ok: false,
      nodes: [...graph.nodes],
      reason: targetLane === 'queued' ? 'Already in Triaged queue.' : 'Already in Noise Queue.',
    }
  }
  const blockers = getUpstreamBlockers(graph, nodeId)
  const hasExternalBlockers = (target.unresolvedExternalDeps?.length ?? 0) > 0
  const nextStatus: SignalExecutionStatus = blockers.length > 0 || hasExternalBlockers ? 'blocked' : 'ready'
  const next = graph.nodes.map((n) =>
    n.id === nodeId
      ? {
          ...n,
          lane: targetLane,
          status: nextStatus,
        }
      : n,
  )
  return {
    ok: true,
    nodes: next,
    reason: targetLane === 'queued' ? 'Moved back to Triaged queue.' : 'Moved back to Noise Queue.',
  }
}

export interface LiveTransitionResult {
  ok: boolean
  nodes: SignalNode[]
  reason: string
  persisted: boolean
}

/** Execute a promotion or demotion with strict live-persistence ordering (never mutates local state if live write fails). */
export async function applyLiveGraphTransition(params: {
  action: 'promote' | 'demote'
  nodes: readonly SignalNode[]
  nodeId: string
  sourceMode: 'live' | 'sample'
  isLive: boolean
  canMutate: boolean
  activeLimit?: number
  globalActiveCount?: number
  persist?: (signalId: string) => Promise<boolean> | boolean | void
}): Promise<LiveTransitionResult> {
  const {
    action,
    nodes,
    nodeId,
    sourceMode,
    isLive,
    canMutate,
    activeLimit = MAX_ACTIVE_SIGNALS,
    globalActiveCount,
    persist,
  } = params

  const mutation =
    action === 'promote'
      ? promoteNodeToActive(nodes, nodeId, activeLimit, sourceMode === 'live' ? globalActiveCount : undefined)
      : demoteNodeToNoise(nodes, nodeId, sourceMode === 'live' ? 'queued' : 'noise')

  if (!mutation.ok) {
    return { ok: false, nodes: [...nodes], reason: mutation.reason, persisted: false }
  }

  const target = nodes.find((n) => n.id === nodeId)
  if (sourceMode === 'live') {
    if (!isLive || !canMutate || !target?.sourceSignalId || !persist) {
      return {
        ok: false,
        nodes: [...nodes],
        reason:
          action === 'promote'
            ? 'Write permission required to promote live signals.'
            : 'Write permission required to move live signals out of Active Signals.',
        persisted: false,
      }
    }
    const ok = await persist(target.sourceSignalId)
    if (ok === false) {
      return {
        ok: false,
        nodes: [...nodes],
        reason:
          action === 'promote'
            ? 'Could not persist promotion to live signal store.'
            : 'Could not persist status change to live signal store.',
        persisted: false,
      }
    }
    return {
      ok: true,
      nodes: mutation.nodes,
      reason:
        action === 'promote'
          ? `Promoted "${target.title}" into Active Signals and saved to store.`
          : `Returned "${target.title}" to Triaged queue and freed 1 Active Signal slot.`,
      persisted: true,
    }
  }

  return {
    ok: true,
    nodes: mutation.nodes,
    reason:
      action === 'promote'
        ? `Promoted "${target?.title ?? nodeId}" into Active Signals (preview mode).`
        : `Moved "${target?.title ?? nodeId}" to Noise Queue to free an Active Signal slot (preview mode).`,
    persisted: false,
  }
}

/** Filter visible nodes/edges/waves while preserving original wave indices and truthful global WIP cap counts. */
export function filterGraphView(graph: ExecutionGraphModel, filter: ExecutionGraphFilter): FilteredGraphView {
  if (filter === 'all') {
    return { filter, nodes: graph.nodes, edges: graph.edges, waves: graph.waves }
  }
  const readySet = new Set(graph.parallelReadyIds)
  const visibleNodes = graph.nodes.filter((n) => {
    if (filter === 'active') return n.lane === 'active'
    if (filter === 'noise') return n.lane === 'noise'
    return readySet.has(n.id)
  })
  const visibleIds = new Set(visibleNodes.map((n) => n.id))
  const visibleEdges = graph.edges.filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to))
  const visibleWaves = graph.waves
    .map((w) => ({
      ...w,
      nodes: w.nodes.filter((n) => visibleIds.has(n.id)),
    }))
    .filter((w) => w.nodes.length > 0)
  return { filter, nodes: visibleNodes, edges: visibleEdges, waves: visibleWaves }
}

/** Deterministic left-to-right SVG layout grouped by topological Wave columns. */
export function layoutExecutionGraph(view: Pick<FilteredGraphView, 'waves' | 'edges'>): ExecutionGraphLayout {
  if (view.waves.length === 0) {
    return { width: 520, height: 180, columns: [], nodes: [], edges: [] }
  }

  const columns: LayoutColumn[] = []
  const layoutNodes: LayoutNode[] = []
  const posById = new Map<string, LayoutNode>()
  let maxRows = 1

  view.waves.forEach((waveGroup, colIdx) => {
    const x = PAD_X + colIdx * (NODE_W + COL_GAP)
    columns.push({
      wave: waveGroup.wave,
      label: waveGroup.label,
      parallelCount: waveGroup.nodes.length,
      x,
      width: NODE_W,
    })
    maxRows = Math.max(maxRows, waveGroup.nodes.length)
    waveGroup.nodes.forEach((node, rowIdx) => {
      const y = PAD_TOP + rowIdx * (NODE_H + ROW_GAP)
      const placed: LayoutNode = { node, x, y, w: NODE_W, h: NODE_H }
      layoutNodes.push(placed)
      posById.set(node.id, placed)
    })
  })

  const width = Math.max(520, PAD_X * 2 + columns.length * NODE_W + Math.max(0, columns.length - 1) * COL_GAP)
  const height = Math.max(220, PAD_TOP + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP + PAD_BOTTOM)

  const layoutEdges: LayoutEdge[] = []
  for (const edge of view.edges) {
    const from = posById.get(edge.from)
    const to = posById.get(edge.to)
    if (!from || !to) continue

    let path: string
    if (from.x < to.x && !edge.isCycleFallback) {
      const x1 = from.x + from.w
      const y1 = from.y + from.h / 2
      const x2 = to.x
      const y2 = to.y + to.h / 2
      const dx = Math.max(28, (x2 - x1) * 0.48)
      path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
    } else if (from.x === to.x) {
      // Same-wave / reciprocal cycle link: route along distinct left/right margins so edges never overlap node boxes.
      if (from.y < to.y) {
        const x1 = from.x + from.w
        const y1 = from.y + from.h * 0.68
        const x2 = to.x + to.w
        const y2 = to.y + to.h * 0.32
        const bowX = x1 + 32
        path = `M ${x1} ${y1} C ${bowX} ${y1}, ${bowX} ${y2}, ${x2} ${y2}`
      } else {
        const x1 = from.x
        const y1 = from.y + from.h * 0.32
        const x2 = to.x
        const y2 = to.y + to.h * 0.68
        const bowX = Math.max(4, x1 - 20)
        path = `M ${x1} ${y1} C ${bowX} ${y1}, ${bowX} ${y2}, ${x2} ${y2}`
      }
    } else {
      // Backward cross-wave cycle fallback: route cleanly above the nodes.
      const x1 = from.x + from.w / 2
      const y1 = from.y
      const x2 = to.x + to.w / 2
      const y2 = to.y
      const lift = Math.max(12, Math.min(y1, y2) - 26)
      path = `M ${x1} ${y1} C ${x1} ${lift}, ${x2} ${lift}, ${x2} ${y2}`
    }

    layoutEdges.push({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      isCycleFallback: edge.isCycleFallback,
      path,
    })
  }

  return { width, height, columns, nodes: layoutNodes, edges: layoutEdges }
}

/** Clearly-labelled plain-English sample DAG used only when the live /signals store returns zero items. */
export const SAMPLE_EXECUTION_NODES: readonly SignalNodeInput[] = [
  {
    id: 'sig-schema-lock',
    title: 'Lock API contract schema',
    plainEnglishGoal: 'Freeze the typed signal payload contract so UI and worker checks agree.',
    lane: 'done',
    status: 'verified',
    ownerRole: 'Verifier',
    dependsOn: [],
    doneGate: 'Contract test suite passes with zero schema drift.',
    category: 'systems-infra',
  },
  {
    id: 'sig-feed-ingest',
    title: 'Ingest public research feeds',
    plainEnglishGoal: 'Pull curated public RSS, arXiv, and release feeds and remove duplicates.',
    lane: 'active',
    status: 'running',
    ownerRole: 'Researcher',
    dependsOn: [],
    doneGate: 'Feed parser deduplicates entries and validates public HTTPS URLs.',
    category: 'ai-research',
  },
  {
    id: 'sig-dag-view',
    title: 'Render interactive execution DAG',
    plainEnglishGoal: 'Display parallel waves, upstream blockers, and downstream unlocks in plain English.',
    lane: 'active',
    status: 'running',
    ownerRole: 'Builder',
    dependsOn: ['sig-schema-lock'],
    doneGate: 'TypeScript check, unit tests, production build, and zero hex color gate pass.',
    category: 'agent-frameworks',
  },
  {
    id: 'sig-relevance-rank',
    title: 'Score signal relevance',
    plainEnglishGoal: 'Rank newly fetched items by topic match so only high-value work enters the queue.',
    lane: 'active',
    status: 'ready',
    ownerRole: 'Knowledge Steward',
    dependsOn: ['sig-feed-ingest'],
    doneGate: 'Scored items include topics, entities, and a concise plain-English summary.',
    category: 'ai-research',
  },
  {
    id: 'sig-keyboard-nav',
    title: 'Verify keyboard graph navigation',
    plainEnglishGoal: 'Confirm Tab, Enter, Arrow keys, and Escape inspect every node without a mouse.',
    lane: 'noise',
    status: 'ready',
    ownerRole: 'Builder',
    dependsOn: ['sig-schema-lock'],
    doneGate: 'All graph nodes expose ARIA labels and keyboard selection controls.',
    category: 'agent-frameworks',
  },
  {
    id: 'sig-triage-wire',
    title: 'Enforce 5-signal active cap',
    plainEnglishGoal: 'Gate Noise-to-Signal promotion so active work never exceeds five concurrent items.',
    lane: 'queued',
    status: 'blocked',
    ownerRole: 'Verifier',
    dependsOn: ['sig-dag-view', 'sig-relevance-rank'],
    doneGate: 'Promotion helper blocks a sixth active signal and explains which blockers remain.',
    category: 'security',
  },
  {
    id: 'sig-weekly-digest',
    title: 'Publish plain-English signal digest',
    plainEnglishGoal: 'Summarize verified weekly signals and open dependencies into one clean brief.',
    lane: 'noise',
    status: 'blocked',
    ownerRole: 'Knowledge Steward',
    dependsOn: ['sig-relevance-rank'],
    doneGate: 'Digest includes only verified signals with validated public links.',
    category: 'community-pulse',
  },
]

function inferOwnerRole(category: string): string {
  const c = category.toLowerCase()
  if (c.includes('research') || c.includes('ai')) return 'Researcher'
  if (c.includes('security') || c.includes('infra') || c.includes('system')) return 'Verifier'
  if (c.includes('release') || c.includes('framework') || c.includes('engineering')) return 'Builder'
  return 'Knowledge Steward'
}

function firstPlainSentence(summary: string, sourceId: string): string {
  const trimmed = summary.trim().replace(/\s+/g, ' ')
  if (!trimmed) return `Review and verify signal from ${sourceId}.`
  const match = trimmed.match(/^[^.!?]{12,180}[.!?]/)
  if (match) return match[0]
  return clipLabel(trimmed, 150)
}

/** Map live `/api/v1/workbench/signals` items into an ExecutionGraphModel (or honest sample fallback if empty). */
export function mapSignalItemsToGraph(
  items: readonly SignalItem[],
  activeLimit = MAX_ACTIVE_SIGNALS,
  globalActiveCount?: number,
): ExecutionGraphModel {
  if (items.length === 0) {
    return computeExecutionGraph(SAMPLE_EXECUTION_NODES, {
      sourceMode: 'sample',
      dependencySource: 'sample',
      activeLimit,
    })
  }

  // Deterministic ordering: promoted first (highest relevance first), then saved, then new, then dismissed.
  const statusRank: Record<SignalItem['status'], number> = {
    dismissed: 0,
    promoted: 1,
    saved: 2,
    new: 3,
  }
  const ordered = [...items].sort(
    (a, b) =>
      statusRank[a.status] - statusRank[b.status] ||
      (b.relevance_score ?? -1) - (a.relevance_score ?? -1) ||
      cmp(a.signal_id, b.signal_id),
  )

  const stageBucketByGroup = new Map<string, { done: string[]; active: string[]; queued: string[] }>()

  const groupKeyFor = (item: SignalItem): string => item.topics[0] || item.category || item.source_id

  const hasPersistedDagField = ordered.some((it) => Array.isArray(it.depends_on))

  const draft: SignalNodeInput[] = ordered.map((item) => {
    const group = groupKeyFor(item)
    if (!stageBucketByGroup.has(group)) {
      stageBucketByGroup.set(group, { done: [], active: [], queued: [] })
    }
    const bucket = stageBucketByGroup.get(group)!

    let lane: SignalLane
    let status: SignalExecutionStatus
    let defaultDoneGate: string

    if (item.status === 'dismissed') {
      lane = 'done'
      status = 'verified'
      defaultDoneGate = 'Reviewed and closed in signal triage.'
      bucket.done.push(item.signal_id)
    } else if (item.status === 'promoted') {
      // Preserve every promoted signal in the active lane so >5 WIP violations are surfaced honestly rather than masked.
      lane = 'active'
      status = 'running'
      defaultDoneGate = 'Active signal verified against target checks and merged.'
      bucket.active.push(item.signal_id)
    } else if (item.status === 'saved') {
      lane = 'queued'
      status = 'ready'
      defaultDoneGate = 'Triaged and ready for an open Active Signal slot.'
      bucket.queued.push(item.signal_id)
    } else {
      lane = 'noise'
      status = 'ready'
      defaultDoneGate = 'Review relevance and promote from Noise Queue into Active Signals.'
    }

    const persistedGate = typeof item.done_gate === 'string' ? item.done_gate.trim() : ''

    return {
      id: item.signal_id,
      sourceSignalId: item.signal_id,
      title: item.title,
      plainEnglishGoal: firstPlainSentence(item.summary, item.source_id),
      lane,
      status,
      ownerRole: inferOwnerRole(item.category),
      dependsOn: Array.isArray(item.depends_on) ? [...item.depends_on] : [],
      doneGate: persistedGate || defaultDoneGate,
      category: item.category,
    }
  })

  const draftById = new Map(draft.map((d) => [d.id, d]))
  const itemById = new Map(ordered.map((it) => [it.signal_id, it]))

  const withDeps: SignalNodeInput[] = draft.map((node) => {
    const src = itemById.get(node.id)
    if (!src) return node

    let deps: string[]
    if (hasPersistedDagField) {
      // Use real persisted cross-signal DAG dependencies exclusively when the backend provides `depends_on`
      // (including explicit empty arrays `[]`, so clearing a signal's last dependency never re-injects inferred edges).
      deps = Array.isArray(src.depends_on) ? [...src.depends_on] : []
    } else {
      // Fallback for legacy callers without a `depends_on` field:
      // wire strictly acyclic stage dependencies within matching topic/category groups (done -> active -> queued -> noise).
      const bucket = stageBucketByGroup.get(groupKeyFor(src))
      deps = []
      if (bucket) {
        if (node.lane === 'active' && bucket.done.length > 0) {
          deps.push(bucket.done[0])
        } else if (node.lane === 'queued') {
          if (bucket.active.length > 0) deps.push(bucket.active[0])
          else if (bucket.done.length > 0) deps.push(bucket.done[0])
        } else if (node.lane === 'noise') {
          if (bucket.queued.length > 0) deps.push(bucket.queued[0])
          else if (bucket.active.length > 0) deps.push(bucket.active[0])
        }
      }
    }

    const hasUnresolvedDep = deps.some((depId) => {
      const cleanDep = depId.trim()
      if (!cleanDep || cleanDep === node.id) return false
      const depNode = draftById.get(cleanDep)
      // Dependencies outside the loaded/filtered slice are treated fail-closed as unresolved until visible/verified.
      return depNode ? !isNodeResolved(depNode) : true
    })

    return {
      ...node,
      dependsOn: deps,
      status: hasUnresolvedDep && node.lane !== 'active' && node.lane !== 'done' ? 'blocked' : node.status,
    }
  })

  return computeExecutionGraph(withDeps, {
    sourceMode: 'live',
    dependencySource: hasPersistedDagField ? 'persisted' : 'inferred',
    activeLimit,
    globalActiveCount,
  })
}
