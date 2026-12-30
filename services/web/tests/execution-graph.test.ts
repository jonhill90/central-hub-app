import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  MAX_ACTIVE_SIGNALS,
  SAMPLE_EXECUTION_NODES,
  applyLiveGraphTransition,
  canPromoteToActiveSignal,
  computeExecutionGraph,
  createPromotionSlotGuard,
  demoteNodeToNoise,
  filterGraphView,
  getDirectDownstream,
  getDirectUpstream,
  getSelectionHighlight,
  getUpstreamBlockers,
  layoutExecutionGraph,
  mapSignalItemsToGraph,
  promoteNodeToActive,
  type SignalNodeInput,
} from '@/lib/executionGraph'
import { ExecutionGraphView } from '@/components/ExecutionGraphView'
import { SignalsRadar, parseSignalsTab } from '@/components/SignalsRadar'
import type { SignalItem, SignalsView } from '@/lib/signals'

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => undefined,
  }),
}))
const { default: SignalsPage } = await import('@/app/signals/page')

const makeNode = (overrides: Partial<SignalNodeInput> & { id: string }): SignalNodeInput => ({
  title: `Signal ${overrides.id}`,
  plainEnglishGoal: `Complete plain-English goal for ${overrides.id}.`,
  lane: 'active',
  status: 'ready',
  ownerRole: 'Builder',
  dependsOn: [],
  doneGate: `Tests and review pass for ${overrides.id}.`,
  ...overrides,
})

const makeLiveSignal = (overrides: Partial<SignalItem> & { signal_id: string }): SignalItem => ({
  source_id: 'arxiv-cs-ai',
  title: `Live Signal ${overrides.signal_id}`,
  url: 'https://arxiv.org/abs/2608.21156',
  published_at: '2026-12-10T12:00:00Z',
  summary: 'Evaluates execution graph coordination for parallel agent tasks. Second sentence omitted.',
  authors: ['A. Researcher'],
  category: 'ai-research',
  topics: ['execution_graph'],
  entities: [{ text: 'DAG', label: 'concept' }],
  relevance_score: 0.88,
  status: 'new',
  created_at: '2026-12-10T12:05:00Z',
  ...overrides,
})

describe('executionGraph topological waves and cycle safety', () => {
  it('computes deterministic topological waves across parallel branches and diamond dependencies', () => {
    const inputs: SignalNodeInput[] = [
      makeNode({ id: 'n-final', dependsOn: ['n-left', 'n-right'], lane: 'queued', status: 'blocked' }),
      makeNode({ id: 'n-left', dependsOn: ['n-root'], lane: 'active', status: 'running' }),
      makeNode({ id: 'n-right', dependsOn: ['n-root', 'n-other-root'], lane: 'active', status: 'ready' }),
      makeNode({ id: 'n-root', dependsOn: [], lane: 'done', status: 'verified' }),
      makeNode({ id: 'n-other-root', dependsOn: [], lane: 'done', status: 'verified' }),
    ]

    const graph = computeExecutionGraph(inputs)
    const waveOf = (id: string) => graph.nodes.find((n) => n.id === id)?.wave

    expect(graph.hasCycle).toBe(false)
    expect(graph.cycleNodeIds).toEqual([])
    expect(waveOf('n-root')).toBe(1)
    expect(waveOf('n-other-root')).toBe(1)
    expect(waveOf('n-left')).toBe(2)
    expect(waveOf('n-right')).toBe(2)
    expect(waveOf('n-final')).toBe(3)
    expect(graph.waves.map((w) => w.label)).toEqual(['Wave 1', 'Wave 2', 'Wave 3'])
    expect(graph.waves[1].nodes.map((n) => n.id)).toEqual(['n-left', 'n-right'])
    expect(graph.parallelReadyIds).toEqual(['n-left', 'n-right'])
  })

  it('handles self-loops, 2-node cycles, and 3-node cycles safely without hanging and lays out finite coordinates', () => {
    const cyclic: SignalNodeInput[] = [
      makeNode({ id: 'a', dependsOn: ['c', 'a'], lane: 'active', status: 'blocked' }),
      makeNode({ id: 'b', dependsOn: ['a'], lane: 'active', status: 'blocked' }),
      makeNode({ id: 'c', dependsOn: ['b'], lane: 'queued', status: 'blocked' }),
      makeNode({ id: 'root', dependsOn: [], lane: 'done', status: 'verified' }),
      makeNode({ id: 'after-cycle', dependsOn: ['c'], lane: 'noise', status: 'blocked' }),
    ]

    const graph = computeExecutionGraph(cyclic)
    expect(graph.hasCycle).toBe(true)
    // Tarjan SCC marks ONLY true cycle members (a, b, c) as cyclic; acyclic descendant `after-cycle` is NOT cyclic
    // and is placed in the wave after the cycle.
    expect(graph.cycleNodeIds).toEqual(['a', 'b', 'c'])
    expect(graph.nodes.find((n) => n.id === 'root')?.wave).toBe(1)
    expect(graph.nodes.find((n) => n.id === 'a')?.wave).toBe(2)
    expect(graph.nodes.find((n) => n.id === 'after-cycle')?.wave).toBe(3)
    expect(graph.edges.some((e) => e.from === 'a' && e.to === 'a')).toBe(false)
    expect(graph.edges.some((e) => e.isCycleFallback)).toBe(true)

    // Acyclic descendant is blocked by its upstream blocker `c`, not flagged as a cycle member itself.
    const afterGate = canPromoteToActiveSignal(graph, 'after-cycle')
    expect(afterGate.allowed).toBe(false)
    expect(afterGate.reason).toContain('Waiting on 1 upstream blocker')

    // Selection traversal must also terminate safely on cycles.
    const highlight = getSelectionHighlight(graph, 'a')
    expect(highlight).not.toBeNull()
    expect(highlight?.upstreamNodes.has('b')).toBe(true)
    expect(highlight?.downstreamNodes.has('after-cycle')).toBe(true)

    const layout = layoutExecutionGraph(filterGraphView(graph, 'all'))
    expect(Number.isFinite(layout.width)).toBe(true)
    expect(Number.isFinite(layout.height)).toBe(true)
    expect(layout.nodes).toHaveLength(5)
    for (const edge of layout.edges) {
      expect(edge.path).toMatch(/^M \d+/)
    }
  })

  it('detects isolated self-loops as cycles, preserves them across recomputation, and blocks promotion', () => {
    const graph = computeExecutionGraph([makeNode({ id: 'self-loop', dependsOn: ['self-loop'], lane: 'noise', status: 'ready' })])
    expect(graph.hasCycle).toBe(true)
    expect(graph.cycleNodeIds).toEqual(['self-loop'])
    expect(graph.parallelReadyIds).toEqual([])
    expect(graph.nodes[0].hasSelfLoop).toBe(true)

    const gate = canPromoteToActiveSignal(graph, 'self-loop')
    expect(gate.allowed).toBe(false)
    expect(gate.reason).toContain('dependency cycle')

    // Recomputing from normalized output nodes (as ExecutionGraphView does on state updates) must remain idempotent.
    const recomputed = computeExecutionGraph(graph.nodes)
    expect(recomputed.hasCycle).toBe(true)
    expect(recomputed.cycleNodeIds).toEqual(['self-loop'])
    expect(canPromoteToActiveSignal(recomputed, 'self-loop').allowed).toBe(false)
  })

  it('routes reciprocal same-column cycle edges along distinct left/right margins instead of collapsing vertically', () => {
    const graph = computeExecutionGraph([
      makeNode({ id: 'a', dependsOn: ['b'], lane: 'active', status: 'blocked' }),
      makeNode({ id: 'b', dependsOn: ['a'], lane: 'active', status: 'blocked' }),
    ])
    expect(graph.hasCycle).toBe(true)
    const layout = layoutExecutionGraph(filterGraphView(graph, 'all'))
    expect(layout.edges).toHaveLength(2)
    const downEdge = layout.edges.find((e) => e.from === 'a' && e.to === 'b')
    const upEdge = layout.edges.find((e) => e.from === 'b' && e.to === 'a')
    expect(downEdge).toBeDefined()
    expect(upEdge).toBeDefined()
    // Downward edge bows out past the right edge (x = 24 + 228 = 252, bowX = 284); upward edge bows along left margin (x = 24, bowX = 4)
    expect(downEdge!.path).toContain('M 252 ')
    expect(downEdge!.path).toContain('C 284 ')
    expect(upEdge!.path).toContain('M 24 ')
    expect(upEdge!.path).toContain('C 4 ')
    expect(downEdge!.path).not.toBe(upEdge!.path)
  })
})

describe('executionGraph <= 5 Active Signal WIP cap and Noise -> Signal promotion gating', () => {
  it('enforces the 5-signal cap and blocks promotion when 5/5 slots are full', () => {
    const inputs: SignalNodeInput[] = [
      makeNode({ id: 'act-1', lane: 'active', status: 'running' }),
      makeNode({ id: 'act-2', lane: 'active', status: 'running' }),
      makeNode({ id: 'act-3', lane: 'active', status: 'running' }),
      makeNode({ id: 'act-4', lane: 'active', status: 'running' }),
      makeNode({ id: 'act-5', lane: 'active', status: 'ready' }),
      makeNode({ id: 'noise-ready', lane: 'noise', status: 'ready' }),
    ]

    const graph = computeExecutionGraph(inputs)
    expect(MAX_ACTIVE_SIGNALS).toBe(5)
    expect(graph.activeCount).toBe(5)
    expect(graph.activeLimit).toBe(5)
    expect(graph.remainingActiveSlots).toBe(0)
    expect(graph.isOverWipCap).toBe(false)

    const gate = canPromoteToActiveSignal(graph, 'noise-ready')
    expect(gate.allowed).toBe(false)
    expect(gate.reason).toContain('Active Signal cap reached (5 / 5)')

    const blockedPromotion = promoteNodeToActive(graph.nodes, 'noise-ready')
    expect(blockedPromotion.ok).toBe(false)
    expect(blockedPromotion.nodes.find((n) => n.id === 'noise-ready')?.lane).toBe('noise')

    // Demoting one active signal frees a slot and lets the Noise Queue item promote cleanly.
    const demoted = demoteNodeToNoise(graph.nodes, 'act-5')
    expect(demoted.ok).toBe(true)
    expect(demoted.nodes.find((n) => n.id === 'act-5')?.lane).toBe('noise')

    const promoted = promoteNodeToActive(demoted.nodes, 'noise-ready')
    expect(promoted.ok).toBe(true)
    const afterGraph = computeExecutionGraph(promoted.nodes)
    expect(afterGraph.activeCount).toBe(5)
    expect(afterGraph.nodes.find((n) => n.id === 'noise-ready')?.lane).toBe('active')
    expect(afterGraph.nodes.find((n) => n.id === 'noise-ready')?.status).toBe('running')
  })

  it('blocks Noise -> Signal promotion when upstream dependencies are not yet verified', () => {
    const inputs: SignalNodeInput[] = [
      makeNode({ id: 'up-running', title: 'Upstream Worker', lane: 'active', status: 'running' }),
      makeNode({ id: 'up-done', title: 'Verified Schema', lane: 'done', status: 'verified' }),
      makeNode({ id: 'noise-blocked', lane: 'noise', status: 'blocked', dependsOn: ['up-running'] }),
      makeNode({ id: 'noise-clear', lane: 'noise', status: 'ready', dependsOn: ['up-done'] }),
    ]

    const graph = computeExecutionGraph(inputs)
    expect(getUpstreamBlockers(graph, 'noise-blocked').map((b) => b.id)).toEqual(['up-running'])
    expect(getUpstreamBlockers(graph, 'noise-clear')).toEqual([])

    const blockedGate = canPromoteToActiveSignal(graph, 'noise-blocked')
    expect(blockedGate.allowed).toBe(false)
    expect(blockedGate.reason).toContain('Waiting on 1 upstream blocker: Upstream Worker')

    const clearGate = canPromoteToActiveSignal(graph, 'noise-clear')
    expect(clearGate.allowed).toBe(true)

    const promoted = promoteNodeToActive(graph.nodes, 'noise-clear')
    expect(promoted.ok).toBe(true)
    expect(promoted.nodes.find((n) => n.id === 'noise-clear')?.lane).toBe('active')
  })

  it('prevents concurrent promotion races at 4/5 and honors authoritative globalActiveCount on filtered slices', async () => {
    // Atomic synchronous reservation guard: at 4/5, first concurrent promotion reserves slot 5, second is rejected.
    const guard = createPromotionSlotGuard(5)
    expect(guard.tryReserve('sig-a', 4)).toBe(true)
    expect(guard.pendingCount()).toBe(1)
    expect(guard.tryReserve('sig-b', 4)).toBe(false)
    expect(guard.pendingCount()).toBe(1)
    guard.release('sig-a')
    expect(guard.pendingCount()).toBe(0)
    expect(guard.tryReserve('sig-b', 4)).toBe(true)
    guard.release('sig-b')

    // Filtered live slice showing only 1 noise item while backend global promoted count is 6/5:
    const filteredSlice = [makeLiveSignal({ signal_id: 'sig-only-noise', status: 'new' })]
    const graph = mapSignalItemsToGraph(filteredSlice, 5, 6)
    expect(graph.activeCount).toBe(6)
    expect(graph.isOverWipCap).toBe(true)
    expect(graph.remainingActiveSlots).toBe(0)
    expect(canPromoteToActiveSignal(graph, 'sig-only-noise').allowed).toBe(false)

    // Persisted live demotion & failed-write rollback semantics via applyLiveGraphTransition:
    const liveGraph = mapSignalItemsToGraph([
      makeLiveSignal({ signal_id: 'sig-live-1', status: 'promoted' }),
      makeLiveSignal({ signal_id: 'sig-live-2', status: 'new', topics: ['other'] }),
    ])
    const calls: string[] = []

    const failedDemote = await applyLiveGraphTransition({
      action: 'demote',
      nodes: liveGraph.nodes,
      nodeId: 'sig-live-1',
      sourceMode: 'live',
      isLive: true,
      canMutate: true,
      persist: async (id) => {
        calls.push(`fail-demote:${id}`)
        return false
      },
    })
    expect(failedDemote.ok).toBe(false)
    expect(failedDemote.persisted).toBe(false)
    expect(failedDemote.nodes.find((n) => n.id === 'sig-live-1')?.lane).toBe('active')

    const okDemote = await applyLiveGraphTransition({
      action: 'demote',
      nodes: liveGraph.nodes,
      nodeId: 'sig-live-1',
      sourceMode: 'live',
      isLive: true,
      canMutate: true,
      persist: async (id) => {
        calls.push(`ok-demote:${id}`)
        return true
      },
    })
    expect(okDemote.ok).toBe(true)
    expect(okDemote.persisted).toBe(true)
    // Live demotion persists status='saved' which maps to lane='queued', keeping local and mapped state identical.
    expect(okDemote.nodes.find((n) => n.id === 'sig-live-1')?.lane).toBe('queued')
    const remapped = mapSignalItemsToGraph([
      makeLiveSignal({ signal_id: 'sig-live-1', status: 'saved' }),
      makeLiveSignal({ signal_id: 'sig-live-2', status: 'new', topics: ['other'] }),
    ])
    expect(remapped.nodes.find((n) => n.id === 'sig-live-1')?.lane).toBe('queued')

    const blockedGlobalPromote = await applyLiveGraphTransition({
      action: 'promote',
      nodes: liveGraph.nodes,
      nodeId: 'sig-live-2',
      sourceMode: 'live',
      isLive: true,
      canMutate: true,
      globalActiveCount: 5,
      persist: async (id) => {
        calls.push(`should-not-run:${id}`)
        return true
      },
    })
    expect(blockedGlobalPromote.ok).toBe(false)
    expect(calls).toEqual(['fail-demote:sig-live-1', 'ok-demote:sig-live-1'])
  })
})

describe('executionGraph selection highlighting, filters, and live /signals mapping', () => {
  it('highlights direct & transitive upstream dependencies and downstream unlocks accurately', () => {
    const graph = computeExecutionGraph(SAMPLE_EXECUTION_NODES, { sourceMode: 'sample' })
    const hl = getSelectionHighlight(graph, 'sig-relevance-rank')
    expect(hl).not.toBeNull()
    expect([...hl!.upstreamNodes]).toEqual(['sig-feed-ingest'])
    expect([...hl!.downstreamNodes].sort()).toEqual(['sig-triage-wire', 'sig-weekly-digest'])
    expect([...hl!.upstreamEdges]).toEqual(['sig-feed-ingest->sig-relevance-rank'])
    expect([...hl!.downstreamEdges].sort()).toEqual([
      'sig-relevance-rank->sig-triage-wire',
      'sig-relevance-rank->sig-weekly-digest',
    ])

    expect(getDirectUpstream(graph, 'sig-triage-wire').map((n) => n.id)).toEqual([
      'sig-dag-view',
      'sig-relevance-rank',
    ])
    expect(getDirectDownstream(graph, 'sig-schema-lock').map((n) => n.id).sort()).toEqual([
      'sig-dag-view',
      'sig-keyboard-nav',
    ])
  })

  it('filters visible waves without hiding global WIP capacity and avoids overlapping layout boxes', () => {
    const graph = computeExecutionGraph(SAMPLE_EXECUTION_NODES, { sourceMode: 'sample' })
    expect(graph.activeCount).toBe(3)
    expect(graph.noiseCount).toBe(2)

    const noiseOnly = filterGraphView(graph, 'noise')
    expect(noiseOnly.nodes.every((n) => n.lane === 'noise')).toBe(true)
    expect(noiseOnly.nodes).toHaveLength(2)

    const activeOnly = filterGraphView(graph, 'active')
    expect(activeOnly.nodes.every((n) => n.lane === 'active')).toBe(true)
    expect(activeOnly.nodes).toHaveLength(3)

    const fullLayout = layoutExecutionGraph(filterGraphView(graph, 'all'))
    for (let i = 0; i < fullLayout.nodes.length; i++) {
      for (let j = i + 1; j < fullLayout.nodes.length; j++) {
        const a = fullLayout.nodes[i]
        const b = fullLayout.nodes[j]
        const overlapX = a.x < b.x + b.w && a.x + a.w > b.x
        const overlapY = a.y < b.y + b.h && a.y + a.h > b.y
        expect(overlapX && overlapY, `overlap between ${a.node.id} and ${b.node.id}`).toBe(false)
      }
    }
  })

  it('maps live /signals items into multi-wave execution nodes and surfaces >5 promoted WIP violations honestly', () => {
    const emptyGraph = mapSignalItemsToGraph([])
    expect(emptyGraph.sourceMode).toBe('sample')
    expect(emptyGraph.nodes.length).toBe(SAMPLE_EXECUTION_NODES.length)

    const liveItems: SignalItem[] = [
      makeLiveSignal({ signal_id: 'sig-done-1', status: 'dismissed', topics: ['rag'] }),
      makeLiveSignal({ signal_id: 'sig-prom-1', status: 'promoted', relevance_score: 0.99, topics: ['rag'] }),
      makeLiveSignal({ signal_id: 'sig-prom-2', status: 'promoted', relevance_score: 0.95, topics: ['rag'] }),
      makeLiveSignal({ signal_id: 'sig-prom-3', status: 'promoted', relevance_score: 0.93, topics: ['agents'] }),
      makeLiveSignal({ signal_id: 'sig-prom-4', status: 'promoted', relevance_score: 0.92, topics: ['agents'] }),
      makeLiveSignal({ signal_id: 'sig-prom-5', status: 'promoted', relevance_score: 0.91, topics: ['infra'] }),
      makeLiveSignal({ signal_id: 'sig-prom-6', status: 'promoted', relevance_score: 0.9, topics: ['infra'] }),
      makeLiveSignal({ signal_id: 'sig-saved-1', status: 'saved', topics: ['rag'] }),
      makeLiveSignal({ signal_id: 'sig-new-1', status: 'new', topics: ['rag'] }),
    ]

    const liveGraph = mapSignalItemsToGraph(liveItems)
    expect(liveGraph.sourceMode).toBe('live')
    expect(liveGraph.activeCount).toBe(6)
    expect(liveGraph.isOverWipCap).toBe(true)
    expect(liveGraph.remainingActiveSlots).toBe(0)
    expect(liveGraph.nodes.find((n) => n.id === 'sig-prom-6')?.lane).toBe('active')
    expect(liveGraph.nodes.find((n) => n.id === 'sig-new-1')?.lane).toBe('noise')
    expect(liveGraph.waves.length).toBeGreaterThanOrEqual(3)
    expect(liveGraph.hasCycle).toBe(false)
    expect(liveGraph.dependencySource).toBe('inferred')
    expect(canPromoteToActiveSignal(liveGraph, 'sig-new-1').allowed).toBe(false)
  })

  it('uses real persisted depends_on and done_gate verbatim when present on live signals without injecting synthetic edges', () => {
    const persistedItems: SignalItem[] = [
      makeLiveSignal({
        signal_id: 'sig-persisted-root',
        title: 'Verified Root Signal',
        status: 'dismissed',
        topics: ['dag'],
        depends_on: [],
        done_gate: 'Root migration checked in SQLite and Postgres.',
      }),
      makeLiveSignal({
        signal_id: 'sig-persisted-mid',
        title: 'Active Mid Signal',
        status: 'promoted',
        topics: ['dag'],
        depends_on: ['sig-persisted-root'],
        done_gate: 'API PATCH round-trip verified.',
      }),
      makeLiveSignal({
        signal_id: 'sig-persisted-leaf',
        title: 'Blocked Leaf Signal',
        status: 'new',
        topics: ['dag'],
        depends_on: ['sig-persisted-mid'],
        done_gate: 'Execution graph UI displays real edges.',
      }),
      makeLiveSignal({
        signal_id: 'sig-persisted-independent',
        title: 'Independent Root Candidate',
        status: 'new',
        topics: ['dag'],
        depends_on: [],
        done_gate: 'Ready immediately with zero blockers.',
      }),
    ]

    const graph = mapSignalItemsToGraph(persistedItems)
    expect(graph.sourceMode).toBe('live')
    expect(graph.dependencySource).toBe('persisted')
    expect(graph.edges.map((e) => e.id)).toEqual([
      'sig-persisted-mid->sig-persisted-leaf',
      'sig-persisted-root->sig-persisted-mid',
    ])
    expect(graph.nodes.find((n) => n.id === 'sig-persisted-root')?.wave).toBe(1)
    expect(graph.nodes.find((n) => n.id === 'sig-persisted-independent')?.wave).toBe(1)
    expect(graph.nodes.find((n) => n.id === 'sig-persisted-mid')?.wave).toBe(2)
    expect(graph.nodes.find((n) => n.id === 'sig-persisted-leaf')?.wave).toBe(3)
    expect(graph.nodes.find((n) => n.id === 'sig-persisted-leaf')?.status).toBe('blocked')
    expect(graph.nodes.find((n) => n.id === 'sig-persisted-leaf')?.doneGate).toBe(
      'Execution graph UI displays real edges.',
    )
    expect(canPromoteToActiveSignal(graph, 'sig-persisted-leaf').allowed).toBe(false)
    expect(canPromoteToActiveSignal(graph, 'sig-persisted-independent').allowed).toBe(true)

    const htmlPersisted = renderToStaticMarkup(
      createElement(ExecutionGraphView, {
        signals: persistedItems,
        isLive: true,
        canMutate: true,
        onUpdateSignalDag: async () => true,
        initialSelectedId: 'sig-persisted-leaf',
      }),
    )
    expect(htmlPersisted).toContain('Live signals mapped · persisted DAG')
    expect(htmlPersisted).toContain('Execution graph UI displays real edges.')
    expect(htmlPersisted).toContain('data-testid="eg-dag-editor"')
    expect(htmlPersisted).toContain('data-testid="eg-edit-done-gate"')
    expect(htmlPersisted).toContain('data-testid="eg-save-dag-btn"')

    // Read-only live graph omits the DAG editor
    const htmlReadOnly = renderToStaticMarkup(
      createElement(ExecutionGraphView, {
        signals: persistedItems,
        isLive: true,
        canMutate: false,
        onUpdateSignalDag: async () => true,
        initialSelectedId: 'sig-persisted-leaf',
      }),
    )
    expect(htmlReadOnly).not.toContain('data-testid="eg-dag-editor"')

    // Clearing the last persisted dependency keeps dependencySource='persisted' and NEVER re-injects inferred edges
    const clearedItems: SignalItem[] = [
      makeLiveSignal({
        signal_id: 'sig-clear-a',
        title: 'Previously Dependent',
        status: 'saved',
        topics: ['dag'],
        depends_on: [],
        done_gate: '',
      }),
      makeLiveSignal({
        signal_id: 'sig-clear-b',
        title: 'Active Sibling',
        status: 'promoted',
        topics: ['dag'],
        depends_on: [],
        done_gate: '',
      }),
    ]
    const clearedGraph = mapSignalItemsToGraph(clearedItems)
    expect(clearedGraph.dependencySource).toBe('persisted')
    expect(clearedGraph.edges).toEqual([])
    expect(clearedGraph.nodes.find((n) => n.id === 'sig-clear-a')?.dependsOn).toEqual([])
    expect(canPromoteToActiveSignal(clearedGraph, 'sig-clear-a').allowed).toBe(true)

    // Filtered-out external dependency remains a promotion blocker and is removable in the DAG editor
    const filteredExternalSlice: SignalItem[] = [
      makeLiveSignal({
        signal_id: 'sig-filtered-child',
        title: 'Filtered Child',
        status: 'saved',
        topics: ['dag'],
        depends_on: ['sig-outside-slice-01'],
        done_gate: 'Upstream verified.',
      }),
    ]
    const extGraph = mapSignalItemsToGraph(filteredExternalSlice)
    expect(extGraph.dependencySource).toBe('persisted')
    expect(extGraph.nodes[0].unresolvedExternalDeps).toEqual(['sig-outside-slice-01'])
    expect(extGraph.nodes[0].status).toBe('blocked')
    expect(extGraph.parallelReadyIds).toEqual([])
    const extGate = canPromoteToActiveSignal(extGraph, 'sig-filtered-child')
    expect(extGate.allowed).toBe(false)
    expect(extGate.reason).toContain('sig-outside-slice-01 (outside view)')

    const htmlExternal = renderToStaticMarkup(
      createElement(ExecutionGraphView, {
        signals: filteredExternalSlice,
        isLive: true,
        canMutate: true,
        onUpdateSignalDag: async () => true,
        initialSelectedId: 'sig-filtered-child',
      }),
    )
    expect(htmlExternal).toContain('data-testid="eg-external-blocker-sig-outside-slice-01"')
    expect(htmlExternal).toContain('data-testid="eg-edit-ext-dep-sig-outside-slice-01"')

    // List-view Promote button in SignalsRadar also blocks signals with unresolved external dependencies
    const blockedFeedView: SignalsView = {
      state: 'on',
      list: {
        signals: filteredExternalSlice,
        count: 1,
        total: 1,
        limit: 50,
        filters: { category: null, status: null, q: null, source_id: null },
        counts_by_status: { new: 0, saved: 1, dismissed: 0, promoted: 0 },
      },
      sources: { sources: [], count: 0, enabled_count: 0 },
      note: null,
      canWrite: true,
    }
    const blockedFeedHtml = renderToStaticMarkup(
      createElement(SignalsRadar, { initialView: blockedFeedView, initialTab: 'feed' }),
    )
    expect(blockedFeedHtml).toMatch(/disabled=""[^>]*data-testid="triage-btn-promote-sig-filtered-child"/)
  })
})

describe('ExecutionGraphView & /signals?view=graph SSR rendering and hygiene invariants', () => {
  it('parses ?view=graph aliases while preserving default feed and sources tabs', () => {
    expect(parseSignalsTab('graph')).toBe('graph')
    expect(parseSignalsTab('dag')).toBe('graph')
    expect(parseSignalsTab('execution-graph')).toBe('graph')
    expect(parseSignalsTab('sources')).toBe('sources')
    expect(parseSignalsTab('')).toBe('feed')
  })

  it('renders top capacity meter, filters, SVG waves/edges, and Plain-English Inspector for selected nodes', async () => {
    const htmlSelected = renderToStaticMarkup(
      createElement(ExecutionGraphView, {
        initialSelectedId: 'sig-keyboard-nav',
      }),
    )
    expect(htmlSelected).toContain('Active Signals: 3 / 5')
    expect(htmlSelected).toContain('Sample preview · 0 live signals')
    expect(htmlSelected).toContain('data-testid="eg-filter-all"')
    expect(htmlSelected).toContain('data-testid="eg-filter-active"')
    expect(htmlSelected).toContain('data-testid="eg-filter-noise"')
    expect(htmlSelected).toContain('data-testid="eg-filter-parallel_ready"')
    expect(htmlSelected).toContain('Wave 1')
    expect(htmlSelected).toContain('Wave 2')
    expect(htmlSelected).toContain('Wave 3')
    expect(htmlSelected).toContain('marker-end="url(#eg-arrow-')
    expect(htmlSelected).toContain('data-testid="eg-inspector-title">Verify keyboard graph navigation</h2>')
    expect(htmlSelected).toContain('data-testid="eg-inspector-goal"')
    expect(htmlSelected).toContain('data-testid="eg-inspector-role"')
    expect(htmlSelected).toContain('data-testid="eg-inspector-waiting-on"')
    expect(htmlSelected).toContain('data-testid="eg-inspector-unlocks"')
    expect(htmlSelected).toContain('data-testid="eg-inspector-done-gate"')
    expect(htmlSelected).toContain('Promote Noise → Active Signal')
    expect(htmlSelected).not.toMatch(/character sheet|dungeon|guild|\brpg\b|\bquest\b/i)

    // Selected blocked Noise Queue node shows disabled promotion button with blocker explanation
    const htmlBlocked = renderToStaticMarkup(
      createElement(ExecutionGraphView, {
        initialSelectedId: 'sig-weekly-digest',
      }),
    )
    expect(htmlBlocked).toContain('data-testid="eg-promote-btn"')
    expect(htmlBlocked).toContain('disabled=""')
    expect(htmlBlocked).toContain('Waiting on 1 upstream blocker: Score signal relevance')

    // /signals?view=graph mounts the Execution Graph tab cleanly from SignalsPage
    const pageHtml = renderToStaticMarkup(await SignalsPage({ searchParams: Promise.resolve({ view: 'graph' }) }))
    expect(pageHtml).toContain('data-testid="signals-graph-panel"')
    expect(pageHtml).toContain('data-testid="execution-graph-view"')
    expect(pageHtml).toContain('Execution Graph')

    // Live view in SignalsRadar passes live items into Execution Graph
    const liveSignal = makeLiveSignal({
      signal_id: 'sig-live-dag-001',
      title: 'Live Parallel Execution Signal',
      status: 'promoted',
    })
    const liveView: SignalsView = {
      state: 'on',
      list: {
        signals: [liveSignal],
        count: 1,
        total: 1,
        limit: 50,
        filters: { category: null, status: null, q: null, source_id: null },
        counts_by_status: { new: 0, saved: 0, dismissed: 0, promoted: 1 },
      },
      sources: { sources: [], count: 0, enabled_count: 0 },
      note: null,
      canWrite: true,
    }
    const liveGraphHtml = renderToStaticMarkup(
      createElement(SignalsRadar, { initialView: liveView, initialTab: 'graph' }),
    )
    expect(liveGraphHtml).toContain('Live signals mapped')
    expect(liveGraphHtml).toContain('Active Signals: 1 / 5')
    expect(liveGraphHtml).toContain('Live Parallel Execution Signal')

    // Live over-cap view surfaces the over-cap warning and gates Feed Promote button at 5/5
    const overCapSignals: SignalItem[] = [
      ...Array.from({ length: 6 }, (_, i) =>
        makeLiveSignal({ signal_id: `sig-cap-${i + 1}`, title: `Active ${i + 1}`, status: 'promoted' }),
      ),
      makeLiveSignal({ signal_id: 'sig-cap-noise', title: 'Noise Candidate', status: 'new' }),
    ]
    const overCapView: SignalsView = {
      state: 'on',
      list: {
        signals: overCapSignals,
        count: overCapSignals.length,
        total: overCapSignals.length,
        limit: 50,
        filters: { category: null, status: null, q: null, source_id: null },
        counts_by_status: { new: 1, saved: 0, dismissed: 0, promoted: 6 },
      },
      sources: { sources: [], count: 0, enabled_count: 0 },
      note: null,
      canWrite: true,
    }
    const overCapGraphHtml = renderToStaticMarkup(
      createElement(SignalsRadar, { initialView: overCapView, initialTab: 'graph' }),
    )
    expect(overCapGraphHtml).toContain('Active Signals: 6 / 5')
    expect(overCapGraphHtml).toContain('data-testid="eg-over-cap-warning"')

    const overCapFeedHtml = renderToStaticMarkup(
      createElement(SignalsRadar, { initialView: overCapView, initialTab: 'feed' }),
    )
    expect(overCapFeedHtml).toMatch(/disabled=""[^>]*data-testid="triage-btn-promote-sig-cap-noise"/)

    // Read-only live graph disables promotion/demotion rather than diverging local state from live store
    const readOnlyLiveHtml = renderToStaticMarkup(
      createElement(ExecutionGraphView, {
        signals: [liveSignal],
        isLive: true,
        canMutate: false,
        initialSelectedId: 'sig-live-dag-001',
      }),
    )
    expect(readOnlyLiveHtml).toContain('data-testid="eg-demote-btn"')
    expect(readOnlyLiveHtml).toContain('disabled=""')

    // Filtered live view with 0 promoted rows in current slice still surfaces global 6/5 over-cap truthfully
    const filteredOverCapView: SignalsView = {
      state: 'on',
      list: {
        signals: [makeLiveSignal({ signal_id: 'sig-filtered-noise', title: 'Filtered Noise', status: 'new' })],
        count: 1,
        total: 7,
        limit: 50,
        filters: { category: null, status: 'new', q: null, source_id: null },
        counts_by_status: { new: 1, saved: 0, dismissed: 0, promoted: 6 },
      },
      sources: { sources: [], count: 0, enabled_count: 0 },
      note: null,
      canWrite: true,
    }
    const filteredOverCapHtml = renderToStaticMarkup(
      createElement(SignalsRadar, { initialView: filteredOverCapView, initialTab: 'graph' }),
    )
    expect(filteredOverCapHtml).toContain('Active Signals: 6 / 5')
    expect(filteredOverCapHtml).toContain('data-testid="eg-over-cap-warning"')

    // Responsive overflow + visible keyboard focus + CSS cascade isolation invariants (VIS-01..VIS-04)
    const viewCode = readFileSync('src/components/ExecutionGraphView.tsx', 'utf8')
    const radarCode = readFileSync('src/components/SignalsRadar.tsx', 'utf8')
    const appCss = readFileSync('src/styles/app.css', 'utf8')
    expect(viewCode).toContain('overflow-x-auto')
    expect(viewCode).toContain('focus-visible:outline-2')
    expect(viewCode).not.toContain('outline-none')
    expect(viewCode).toContain('onDemoteSignal')
    expect(viewCode).toContain('className="eg-split"')
    expect(viewCode).toContain('eg-canvas-pane')
    expect(viewCode).toContain('eg-inspector-pane')
    expect(viewCode).toContain('className="eg-filter-pill"')
    expect(viewCode).toContain('className="eg-card-heading"')
    expect(viewCode).toContain('className="eg-inspector-title"')
    expect(viewCode).toContain('className="eg-inspector-dl"')
    expect(viewCode).toContain('<Layers size={15} className="shrink-0 text-[var(--accent)]"')
    expect(viewCode).not.toContain('lg:grid-cols-12')
    expect(appCss).toContain('.eg-split { display: grid; grid-template-columns: minmax(0, 1fr);')
    expect(appCss).toMatch(
      /@media \(min-width: 1024px\) \{\s*\.eg-split \{ grid-template-columns: repeat\(12, minmax\(0, 1fr\)\); \}\s*\.eg-canvas-pane \{ grid-column: span 8 \/ span 8; \}\s*\.eg-inspector-pane \{ grid-column: span 4 \/ span 4; \}\s*\}/,
    )
    expect(appCss).toMatch(
      /\.eg-filter-pill \{[^}]*border-radius: 999px;[^}]*border: 1px solid var\(--border\);[^}]*background: var\(--surface-subtle\);[^}]*color: var\(--muted\);[^}]*font-size: 12px;/,
    )
    expect(appCss).toMatch(
      /\.eg-filter-pill\[aria-pressed="true"\] \{[^}]*background: var\(--accent-soft\);[^}]*border-color: var\(--text\);[^}]*color: var\(--text\);[^}]*font-weight: 600;/,
    )
    expect(appCss).toMatch(/\.eg-card-head \{[^}]*flex-wrap: wrap;/)
    expect(appCss).toMatch(/\.eg-card-head-main \{[^}]*flex-wrap: wrap;/)
    expect(appCss).toMatch(/\.eg-card-heading \{[^}]*margin: 0;[^}]*font-size: 14px;/)
    expect(appCss).toMatch(/\.eg-inspector-title \{[^}]*margin: 0;[^}]*font-size: 15px;/)
    expect(appCss).toMatch(/\.eg-inspector-dl \{[^}]*display: flex;[^}]*flex-direction: column;/)
    expect(htmlSelected).toContain('class="eg-split"')
    expect(htmlSelected).toContain('class="eg-filter-pill"')
    expect(htmlSelected).toMatch(/aria-pressed="true"[^>]*data-testid="eg-filter-all"/)
    expect(htmlSelected).toMatch(/aria-pressed="false"[^>]*data-testid="eg-filter-active"/)
    expect(htmlSelected).toMatch(/aria-pressed="false"[^>]*data-testid="eg-filter-noise"/)
    expect(htmlSelected).toMatch(/aria-pressed="false"[^>]*data-testid="eg-filter-parallel_ready"/)
    const htmlNoiseFilter = renderToStaticMarkup(createElement(ExecutionGraphView, { initialFilter: 'noise' }))
    expect(htmlNoiseFilter).toMatch(/aria-pressed="true"[^>]*data-testid="eg-filter-noise"/)
    expect(htmlNoiseFilter).toMatch(/aria-pressed="false"[^>]*data-testid="eg-filter-all"/)
    expect(htmlSelected).toContain('class="eg-card-heading"')
    expect(htmlSelected).toContain('class="eg-inspector-title"')
    expect(htmlSelected).toContain('class="eg-inspector-dl"')
    expect(radarCode).toContain("onDemoteSignal={(signalId) => handleTriage(signalId, 'saved')}")
    expect(radarCode).toContain('createPromotionSlotGuard')
    expect(radarCode).toContain('globalActiveCount={isLive ? countsByStatus.promoted : undefined}')
    expect(radarCode).toContain('signalsEpochRef')
  })

  it('keeps zero hex color literals, zero private leaks, and exact 9 locked runtime dependencies', () => {
    const files = [
      'src/lib/executionGraph.ts',
      'src/components/ExecutionGraphView.tsx',
      'src/components/SignalsRadar.tsx',
      'src/lib/page-views.ts',
      'src/styles/app.css',
    ]
    const leak = new RegExp(
      ['/' + 'Users/', 'agent-' + 'notebook', 'hill90\\.com', 'ts\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\bJon\\b'].join('|'),
    )
    for (const f of files) {
      const content = readFileSync(f, 'utf8')
      expect(content, `${f} hex literal`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(leak.test(content), `${f} private leak`).toBe(false)
    }
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      '@xterm/addon-fit',
      '@xterm/xterm',
      'lucide-react',
      'marked',
      'next',
      'openid-client',
      'pg',
      'react',
      'react-dom',
      'react-grid-layout',
      'yaml',
    ])
  })
})
