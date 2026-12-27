// Client+server pure DAG authoring types and validators for /graphs Visual Graph Authoring.
// Zero Node built-ins, zero hex literals.

export type EdgeCondition = 'PASS' | 'FAIL' | 'ALWAYS'

export interface AuthorNode {
  id: string
  label: string
  role: string
  model: string
  effort: 'low' | 'medium' | 'high'
  tool_scope: string
}

export interface AuthorEdge {
  from: string
  to: string
  condition: EdgeCondition
  max_loops: number
}

export interface AuthorGraph {
  id: string
  name: string
  entry: string
  nodes: AuthorNode[]
  edges: AuthorEdge[]
}

export interface GraphValidationResult {
  valid: boolean
  hasCycle: boolean
  cycleNodes: string[]
  boundedLoops: string[]
  unreachableNodes: string[]
  errors: string[]
  warnings: string[]
}

const NODE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

export function canonicalGraphFilename(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
  if (!slug) return 'authored-graph.json'
  return slug.endsWith('.json') ? slug : `${slug}.json`
}

export function extractSavedGraphFilename(
  data: Record<string, unknown>,
  fallbackId: string,
): string {
  const nested =
    data.graph && typeof data.graph === 'object' && !Array.isArray(data.graph)
      ? (data.graph as Record<string, unknown>)
      : null
  for (const candidate of [data.filename, data.file, nested?.file, nested?.filename]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim()
    }
  }
  return canonicalGraphFilename(fallbackId)
}

export const DEFAULT_AUTHOR_GRAPH: AuthorGraph = {
  id: 'custom-review-flow',
  name: 'custom-review-flow.json',
  entry: 'plan',
  nodes: [
    {
      id: 'plan',
      label: 'Draft bounded execution plan',
      role: 'Architect',
      model: 'default',
      effort: 'low',
      tool_scope: 'read-only',
    },
    {
      id: 'build',
      label: 'Implement scoped diff',
      role: 'Builder',
      model: 'default',
      effort: 'medium',
      tool_scope: 'workspace-write',
    },
    {
      id: 'verify',
      label: 'Run tests and independent verification',
      role: 'Verifier',
      model: 'default',
      effort: 'low',
      tool_scope: 'read-only',
    },
  ],
  edges: [
    { from: 'plan', to: 'build', condition: 'PASS', max_loops: 1 },
    { from: 'build', to: 'verify', condition: 'PASS', max_loops: 1 },
  ],
}

export function validateAuthorGraph(graph: AuthorGraph): GraphValidationResult {
  const errors: string[] = []
  const warnings: string[] = []
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const edges = Array.isArray(graph?.edges) ? graph.edges : []

  if (!graph?.id?.trim()) {
    errors.push('Graph ID is required.')
  } else if (!NODE_ID_RE.test(graph.id.trim())) {
    errors.push('Graph ID must contain only letters, numbers, hyphens, or underscores.')
  }

  if (nodes.length === 0) {
    errors.push('At least one node is required.')
    return {
      valid: false,
      hasCycle: false,
      cycleNodes: [],
      boundedLoops: [],
      unreachableNodes: [],
      errors,
      warnings,
    }
  }

  const seenIds = new Set<string>()
  const duplicates = new Set<string>()
  for (const node of nodes) {
    const id = (node.id ?? '').trim()
    if (!id || !NODE_ID_RE.test(id)) {
      errors.push(`Invalid node ID: "${node.id ?? ''}".`)
    } else if (seenIds.has(id)) {
      duplicates.add(id)
    } else {
      seenIds.add(id)
    }
  }
  if (duplicates.size > 0) {
    errors.push(`Duplicate node IDs: ${[...duplicates].join(', ')}.`)
  }

  const entry = (graph.entry ?? '').trim()
  if (!entry || !seenIds.has(entry)) {
    errors.push(`Entry node "${entry || '(empty)'}" does not match any node in the graph.`)
  }

  // Build adjacency lists. Bounded FAIL retry edges are tracked separately from strict DAG edges.
  const strictAdj = new Map<string, string[]>()
  const allAdj = new Map<string, string[]>()
  const boundedLoops: string[] = []
  for (const id of seenIds) {
    strictAdj.set(id, [])
    allAdj.set(id, [])
  }

  for (const edge of edges) {
    const from = (edge.from ?? '').trim()
    const to = (edge.to ?? '').trim()
    if (!seenIds.has(from) || !seenIds.has(to)) {
      errors.push(`Edge "${from} -> ${to}" references a missing node.`)
      continue
    }
    const maxLoops = Number.isFinite(edge.max_loops) ? edge.max_loops : 0
    if (maxLoops < 1) {
      errors.push(`Edge "${from} -> ${to}" must have max_loops >= 1.`)
    }
    allAdj.get(from)!.push(to)
    if (edge.condition === 'FAIL' && maxLoops >= 1) {
      boundedLoops.push(`${from}->${to} (max ${maxLoops})`)
    } else {
      strictAdj.get(from)!.push(to)
    }
  }

  // DFS cycle detection on strict edges (PASS / ALWAYS) to prevent unbounded cycles.
  const WHITE = 0
  const GRAY = 1
  const BLACK = 2
  const color = new Map<string, number>()
  const cycleSet = new Set<string>()
  const stack: string[] = []

  for (const id of seenIds) color.set(id, WHITE)

  function dfs(u: string) {
    color.set(u, GRAY)
    stack.push(u)
    for (const v of strictAdj.get(u) ?? []) {
      const c = color.get(v) ?? WHITE
      if (c === GRAY) {
        const startIdx = stack.indexOf(v)
        const slice = startIdx >= 0 ? stack.slice(startIdx) : [v]
        for (const member of slice) cycleSet.add(member)
      } else if (c === WHITE) {
        dfs(v)
      }
    }
    stack.pop()
    color.set(u, BLACK)
  }

  for (const id of seenIds) {
    if ((color.get(id) ?? WHITE) === WHITE) dfs(id)
  }

  const cycleNodes = [...cycleSet]
  const hasCycle = cycleNodes.length > 0
  if (hasCycle) {
    errors.push(`Cycle detected involving nodes: ${cycleNodes.join(', ')}.`)
  }

  // Reachability BFS from entry node across all valid edges.
  const unreachableNodes: string[] = []
  if (entry && seenIds.has(entry)) {
    const visited = new Set<string>([entry])
    const queue: string[] = [entry]
    while (queue.length > 0) {
      const curr = queue.shift()!
      for (const next of allAdj.get(curr) ?? []) {
        if (!visited.has(next)) {
          visited.add(next)
          queue.push(next)
        }
      }
    }
    for (const id of seenIds) {
      if (!visited.has(id)) unreachableNodes.push(id)
    }
    if (unreachableNodes.length > 0) {
      warnings.push(`Unreachable nodes from entry "${entry}": ${unreachableNodes.join(', ')}.`)
    }
  }

  return {
    valid: errors.length === 0,
    hasCycle,
    cycleNodes,
    boundedLoops,
    unreachableNodes,
    errors,
    warnings,
  }
}

/**
 * Compile a Visual Graph Authoring payload into a canonical `loop-engine-graph/v1`
 * JSON graph accepted by `loop_engine.validator.validate_graph` (V01-V08).
 */
export function toLoopEngineGraphV1(graph: AuthorGraph): Record<string, unknown> {
  const safeId = (graph.id || 'authored-graph').trim().replace(/[^a-zA-Z0-9_-]/g, '-')
  const entry = (graph.entry || graph.nodes[0]?.id || 'step-1').trim()

  const outEdgesByFrom = new Map<string, AuthorEdge[]>()
  for (const e of graph.edges) {
    const list = outEdgesByFrom.get(e.from) ?? []
    list.push(e)
    outEdgesByFrom.set(e.from, list)
  }

  // Only emit nodes reachable from entry (plus entry itself) so V03 reachability passes.
  const reachable = new Set<string>([entry])
  const queue = [entry]
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const e of outEdgesByFrom.get(cur) ?? []) {
      if (!reachable.has(e.to)) {
        reachable.add(e.to)
        queue.push(e.to)
      }
    }
  }

  const v1Nodes: Array<Record<string, unknown>> = []
  const v1Edges: Array<Record<string, unknown>> = []

  const gateId = 'verify_gate'
  const deliverId = 'deliver_result'
  const abortId = 'abort_run'

  // Helper: check whether `target` can reach `source` across reachable edges (cycle detection for V05).
  function closesCycle(source: string, target: string): boolean {
    if (source === target) return true
    const seen = new Set<string>([target])
    const stack = [target]
    while (stack.length > 0) {
      const cur = stack.pop()!
      for (const e of outEdgesByFrom.get(cur) ?? []) {
        if (!reachable.has(e.to)) continue
        if (e.to === source) return true
        if (!seen.has(e.to)) {
          seen.add(e.to)
          stack.push(e.to)
        }
      }
    }
    return false
  }

  for (const node of graph.nodes) {
    if (!reachable.has(node.id)) continue
    const outgoing = (outEdgesByFrom.get(node.id) ?? []).filter((e) => reachable.has(e.to))
    const isVerifierRole = /verif|judge|gate|check|audit/i.test(node.role || '')
    const hasBranching = outgoing.length > 1 || outgoing.some((e) => e.condition === 'FAIL')

    if (isVerifierRole || hasBranching) {
      v1Nodes.push({
        id: node.id,
        kind: 'script',
        check: 'done_gate',
      })
      const passEdge = outgoing.find((e) => e.condition === 'PASS' || e.condition === 'ALWAYS')
      const failEdge = outgoing.find((e) => e.condition === 'FAIL')
      v1Edges.push({ from: node.id, to: passEdge ? passEdge.to : deliverId, on: 'PASS' })
      if (failEdge && closesCycle(node.id, failEdge.to)) {
        const maxRounds = Math.min(10, Math.max(1, Math.round(Number(failEdge.max_loops) || 1)))
        v1Edges.push({
          from: node.id,
          to: failEdge.to,
          on: 'FAIL',
          max_rounds: maxRounds,
          on_exhausted: abortId,
        })
      } else {
        v1Edges.push({ from: node.id, to: failEdge ? failEdge.to : abortId, on: 'FAIL' })
      }
      v1Edges.push({ from: node.id, to: abortId, on: 'BLOCKED' })
    } else {
      v1Nodes.push({
        id: node.id,
        kind: 'worker',
        runner: {
          connection: 'default',
          model: (node.model || 'default').trim() || 'default',
        },
      })
      const nextTarget = outgoing[0]?.to ?? gateId
      v1Edges.push({ from: node.id, to: nextTarget })
    }
  }

  // Only emit verify_gate if at least one edge points to it (avoids V03 unreachable node).
  if (v1Edges.some((e) => e.to === gateId)) {
    v1Nodes.push({ id: gateId, kind: 'script', check: 'done_gate' })
    v1Edges.push({ from: gateId, to: deliverId, on: 'PASS' })
    v1Edges.push({ from: gateId, to: abortId, on: 'FAIL' })
    v1Edges.push({ from: gateId, to: abortId, on: 'BLOCKED' })
  }

  v1Nodes.push({ id: deliverId, kind: 'deliver', action: 'record' })
  if (v1Edges.some((e) => e.to === abortId)) {
    v1Nodes.push({ id: abortId, kind: 'abort', reason: 'step_failed' })
  }

  return {
    format: 'loop-engine-graph/v1',
    graph: `${safeId}/v1`,
    description: `Authored via /graphs Visual Graph Author (${graph.name || safeId}).`,
    entry,
    connections: {
      default: { adapter: 'openai-compatible', description: 'Default authored runner connection.' },
    },
    nodes: v1Nodes,
    edges: v1Edges,
  }
}
