'use client'
// Interactive Plain-English Execution Graph UI for /signals?view=graph (arXiv:2608.21156v2).
// Pure React + semantic SVG using theme CSS custom properties exclusively (zero hex literals, zero added npm deps).
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitBranch,
  Layers,
  Lock,
  Play,
  RotateCcw,
  Sparkles,
  User,
  X,
} from 'lucide-react'
import type { SignalItem } from '@/lib/signals'
import {
  EXECUTION_GRAPH_FILTERS,
  MAX_ACTIVE_SIGNALS,
  canPromoteToActiveSignal,
  clipLabel,
  computeExecutionGraph,
  demoteNodeToNoise,
  filterGraphView,
  getDirectDownstream,
  getDirectUpstream,
  getSelectionHighlight,
  isNodeResolved,
  layoutExecutionGraph,
  mapSignalItemsToGraph,
  promoteNodeToActive,
  type ExecutionGraphFilter,
  type SignalExecutionStatus,
  type SignalLane,
  type SignalNode,
  type SignalNodeInput,
} from '@/lib/executionGraph'

export interface ExecutionGraphViewProps {
  signals?: readonly SignalItem[]
  isLive?: boolean
  canMutate?: boolean
  onPromoteSignal?: (signalId: string) => Promise<boolean> | boolean | void
  onDemoteSignal?: (signalId: string) => Promise<boolean> | boolean | void
  initialNodes?: readonly SignalNodeInput[]
  initialSelectedId?: string | null
  initialFilter?: ExecutionGraphFilter
}

const FILTER_LABELS: Record<ExecutionGraphFilter, string> = {
  all: 'All',
  active: 'Active',
  noise: 'Noise Queue',
  parallel_ready: 'Parallel Ready',
}

const LANE_LABELS: Record<SignalLane, string> = {
  active: 'Active Signal',
  queued: 'Queued',
  noise: 'Noise Queue',
  done: 'Done',
}

const STATUS_LABELS: Record<SignalExecutionStatus, string> = {
  running: 'Running',
  ready: 'Ready',
  blocked: 'Waiting',
  verified: 'Verified',
}

function statusStrokeVar(status: SignalExecutionStatus): string {
  if (status === 'running') return 'var(--accent)'
  if (status === 'ready') return 'var(--info)'
  if (status === 'blocked') return 'var(--warn)'
  return 'var(--live)'
}

function statusBadgeClasses(status: SignalExecutionStatus): string {
  if (status === 'running') return 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
  if (status === 'ready') return 'border-[var(--border)] bg-[var(--info-bg)] text-[var(--info)]'
  if (status === 'blocked') return 'border-[var(--warn)] bg-[var(--warn-bg)] text-[var(--warn)]'
  return 'border-[var(--border)] bg-[var(--accent-soft)] text-[var(--live)]'
}

function laneBadgeClasses(lane: SignalLane): string {
  if (lane === 'active') return 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
  if (lane === 'noise') return 'border-[var(--border)] bg-[var(--raised)] text-[var(--muted)]'
  if (lane === 'done') return 'border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--live)]'
  return 'border-[var(--border)] bg-[var(--info-bg)] text-[var(--info)]'
}

export function ExecutionGraphView({
  signals = [],
  isLive = false,
  canMutate = false,
  onPromoteSignal,
  onDemoteSignal,
  initialNodes,
  initialSelectedId = null,
  initialFilter = 'all',
}: ExecutionGraphViewProps) {
  const baseGraph = useMemo(() => {
    if (initialNodes) {
      return computeExecutionGraph(initialNodes, { sourceMode: isLive ? 'live' : 'sample' })
    }
    return mapSignalItemsToGraph(signals)
  }, [initialNodes, isLive, signals])

  const [nodes, setNodes] = useState<SignalNode[]>(() => baseGraph.nodes)
  const [filter, setFilter] = useState<ExecutionGraphFilter>(initialFilter)
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    initialSelectedId && baseGraph.nodes.some((n) => n.id === initialSelectedId) ? initialSelectedId : null,
  )
  const [actionNote, setActionNote] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null)
  const [busyNodeId, setBusyNodeId] = useState<string | null>(null)
  const nodeButtonRefs = useRef<Map<string, SVGGElement>>(new Map())

  useEffect(() => {
    setNodes(baseGraph.nodes)
    setSelectedId((prev) => (prev && baseGraph.nodes.some((n) => n.id === prev) ? prev : null))
  }, [baseGraph])

  const graph = useMemo(
    () => computeExecutionGraph(nodes, { sourceMode: baseGraph.sourceMode, activeLimit: MAX_ACTIVE_SIGNALS }),
    [nodes, baseGraph.sourceMode],
  )

  const filtered = useMemo(() => filterGraphView(graph, filter), [graph, filter])
  const layout = useMemo(() => layoutExecutionGraph(filtered), [filtered])
  const effectiveSelectedId = selectedId && graph.nodes.some((n) => n.id === selectedId) ? selectedId : null
  const highlight = useMemo(() => getSelectionHighlight(graph, effectiveSelectedId), [graph, effectiveSelectedId])
  const selectedNode = useMemo(
    () => (effectiveSelectedId ? graph.nodes.find((n) => n.id === effectiveSelectedId) ?? null : null),
    [graph.nodes, effectiveSelectedId],
  )

  const directUpstream = useMemo(
    () => (selectedNode ? getDirectUpstream(graph, selectedNode.id) : []),
    [graph, selectedNode],
  )
  const directDownstream = useMemo(
    () => (selectedNode ? getDirectDownstream(graph, selectedNode.id) : []),
    [graph, selectedNode],
  )
  const promotionGate = useMemo(
    () => (selectedNode ? canPromoteToActiveSignal(graph, selectedNode.id) : null),
    [graph, selectedNode],
  )

  const filterCounts = useMemo<Record<ExecutionGraphFilter, number>>(
    () => ({
      all: graph.nodes.length,
      active: graph.activeCount,
      noise: graph.noiseCount,
      parallel_ready: graph.parallelReadyIds.length,
    }),
    [graph],
  )

  const handleSelectNode = (id: string) => {
    setSelectedId((cur) => (cur === id ? null : id))
    setActionNote(null)
  }

  const handleNodeKeyDown = (ev: KeyboardEvent<SVGGElement>, nodeId: string, index: number) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault()
      ev.stopPropagation()
      handleSelectNode(nodeId)
      return
    }
    if (ev.key === 'Escape') {
      ev.preventDefault()
      setSelectedId(null)
      return
    }
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown' || ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      const orderedIds = layout.nodes.map((ln) => ln.node.id)
      if (orderedIds.length === 0) return
      const delta = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : -1
      const nextId = orderedIds[(index + delta + orderedIds.length) % orderedIds.length]
      if (nextId) {
        setSelectedId(nextId)
        nodeButtonRefs.current.get(nextId)?.focus()
      }
    }
  }

  const canMutateGraph = graph.sourceMode === 'sample' || (isLive && canMutate)

  const handlePromote = async (node: SignalNode) => {
    if (busyNodeId) return
    const result = promoteNodeToActive(nodes, node.id, graph.activeLimit)
    if (!result.ok) {
      setActionNote({ tone: 'warn', text: result.reason })
      return
    }

    if (graph.sourceMode === 'live') {
      if (!isLive || !canMutate || !node.sourceSignalId || !onPromoteSignal) {
        setActionNote({ tone: 'warn', text: 'Write permission required to promote live signals.' })
        return
      }
      setBusyNodeId(node.id)
      try {
        const persisted = await onPromoteSignal(node.sourceSignalId)
        if (persisted === false) {
          setActionNote({ tone: 'warn', text: 'Could not persist promotion to live signal store.' })
          return
        }
        setNodes(result.nodes)
        setActionNote({ tone: 'ok', text: `Promoted "${node.title}" into Active Signals and saved to store.` })
      } finally {
        setBusyNodeId(null)
      }
      return
    }

    setNodes(result.nodes)
    setActionNote({
      tone: 'ok',
      text: `Promoted "${node.title}" into Active Signals (preview mode).`,
    })
  }

  const handleDemote = async (node: SignalNode) => {
    if (busyNodeId) return
    const result = demoteNodeToNoise(nodes, node.id)
    if (!result.ok) {
      setActionNote({ tone: 'warn', text: result.reason })
      return
    }

    if (graph.sourceMode === 'live') {
      if (!isLive || !canMutate || !node.sourceSignalId || !onDemoteSignal) {
        setActionNote({ tone: 'warn', text: 'Write permission required to move live signals out of Active Signals.' })
        return
      }
      setBusyNodeId(node.id)
      try {
        const persisted = await onDemoteSignal(node.sourceSignalId)
        if (persisted === false) {
          setActionNote({ tone: 'warn', text: 'Could not persist status change to live signal store.' })
          return
        }
        setNodes(result.nodes)
        setActionNote({ tone: 'ok', text: `Returned "${node.title}" to Triaged queue and freed 1 Active Signal slot.` })
      } finally {
        setBusyNodeId(null)
      }
      return
    }

    setNodes(result.nodes)
    setActionNote({ tone: 'ok', text: `Moved "${node.title}" to Noise Queue to free an Active Signal slot (preview mode).` })
  }

  const capacitySlots = Array.from({ length: graph.activeLimit }, (_, idx) => idx < graph.activeCount)
  const promotableNoiseNodes = useMemo(
    () => graph.nodes.filter((n) => n.lane === 'noise' && canPromoteToActiveSignal(graph, n.id).allowed),
    [graph],
  )

  return (
    <section
      className="flex min-w-0 flex-col gap-3.5"
      aria-label="Plain-English Execution Graph"
      data-testid="execution-graph-view"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setSelectedId(null)
      }}
    >
      {/* Top Strip: Active Signals N / 5 capacity meter, wave summary, and filters */}
      <div className="card flex flex-col gap-3 p-4" data-testid="execution-graph-top-strip">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2.5" data-testid="active-signals-capacity">
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
                <GitBranch size={15} className="text-[var(--accent)]" aria-hidden="true" />
                Active Signals: {graph.activeCount} / {graph.activeLimit}
              </span>
              <div
                className="flex items-center gap-1"
                role="progressbar"
                aria-label="Active Signals capacity"
                aria-valuemin={0}
                aria-valuemax={graph.activeLimit}
                aria-valuenow={graph.activeCount}
                aria-valuetext={`${graph.activeCount} of ${graph.activeLimit} active signal slots used`}
              >
                {capacitySlots.map((filled, idx) => (
                  <span
                    key={idx}
                    className={`h-2.5 w-4 rounded-sm border transition-colors ${
                      filled
                        ? graph.activeCount >= graph.activeLimit
                          ? 'border-[var(--warn)] bg-[var(--warn)]'
                          : 'border-[var(--accent)] bg-[var(--accent)]'
                        : 'border-[var(--border)] bg-[var(--raised)]'
                    }`}
                  />
                ))}
              </div>
            </div>

            <span
              data-testid="execution-graph-source-badge"
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium ${
                graph.sourceMode === 'live'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                  : 'border-[var(--warn)] bg-[var(--warn-bg)] text-[var(--text)]'
              }`}
            >
              {graph.sourceMode === 'live' ? 'Live signals mapped' : 'Sample preview · 0 live signals'}
            </span>

            {graph.isOverWipCap && (
              <span
                role="status"
                data-testid="eg-over-cap-warning"
                className="inline-flex items-center gap-1 rounded-full border border-[var(--danger)] bg-[var(--danger-bg)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--text)]"
              >
                <AlertTriangle size={12} className="text-[var(--danger)]" aria-hidden="true" />
                Over WIP cap ({graph.activeCount} / {graph.activeLimit}) — demote or finish active signals
              </span>
            )}
          </div>

          <div
            className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]"
            style={{ fontVariantNumeric: 'tabular-nums' }}
            data-testid="execution-graph-wave-summary"
          >
            <span>
              <strong className="text-[var(--text)]">{graph.waves.length}</strong> parallel wave
              {graph.waves.length === 1 ? '' : 's'}
            </span>
            <span>·</span>
            <span>
              <strong className="text-[var(--text)]">{graph.parallelReadyIds.length}</strong> parallel ready
            </span>
            <span>·</span>
            <span>
              <strong className="text-[var(--text)]">{graph.noiseCount}</strong> in Noise Queue
            </span>
            <span>·</span>
            <span>
              <strong className="text-[var(--text)]">{graph.remainingActiveSlots}</strong> open slot
              {graph.remainingActiveSlots === 1 ? '' : 's'}
            </span>
          </div>
        </div>

        {/* Filter bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter execution graph">
            {EXECUTION_GRAPH_FILTERS.map((f) => {
              const active = filter === f
              return (
                <button
                  key={f}
                  type="button"
                  aria-pressed={active}
                  data-testid={`eg-filter-${f}`}
                  onClick={() => setFilter(f)}
                  className={`cursor-pointer rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                      : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]'
                  }`}
                >
                  {FILTER_LABELS[f]} <span className="ml-1 opacity-80">({filterCounts[f]})</span>
                </button>
              )
            })}
          </div>

          {graph.hasCycle && (
            <span
              role="status"
              data-testid="eg-cycle-notice"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--warn)] bg-[var(--warn-bg)] px-2.5 py-0.5 text-[11.5px] text-[var(--text)]"
            >
              <AlertTriangle size={12} className="text-[var(--warn)]" aria-hidden="true" />
              Dependency cycle detected ({graph.cycleNodeIds.length} node{graph.cycleNodeIds.length === 1 ? '' : 's'}) — placed safely
            </span>
          )}
        </div>
      </div>

      {/* Main Split: Interactive SVG DAG Canvas + Compact Plain-English Inspector */}
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-12">
        {/* SVG DAG Canvas */}
        <div className="card flex min-w-0 flex-col gap-3 p-4 lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers size={15} className="text-[var(--accent)]" aria-hidden="true" />
              <h2 className="m-0 text-[14px] font-semibold text-[var(--text)]">Execution Graph</h2>
              <span className="text-[12px] text-[var(--muted)]">
                Left-to-right waves show what can run in parallel and what is waiting on upstream gates.
              </span>
            </div>
            {effectiveSelectedId && (
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="tkr-edit-btn h-7 text-[11.5px]"
                data-testid="eg-clear-selection"
              >
                <X size={12} aria-hidden="true" />
                Clear selection
              </button>
            )}
          </div>

          {filtered.nodes.length === 0 ? (
            <div
              className="flex flex-col items-start gap-2 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-5"
              data-testid="eg-empty-filter"
            >
              <strong className="text-[13.5px] text-[var(--text)]">No signals match the &ldquo;{FILTER_LABELS[filter]}&rdquo; filter</strong>
              <p className="m-0 text-[12.5px] text-[var(--muted)]">
                Switch back to All to inspect every wave, active signal, and Noise Queue candidate.
              </p>
              <button type="button" onClick={() => setFilter('all')} className="tkr-edit-btn h-7 text-[12px]">
                Show All Signals
              </button>
            </div>
          ) : (
            <div
              className="w-full max-w-full overflow-x-auto rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2"
              data-testid="eg-svg-scroll"
              onClick={(e) => {
                if (e.target === e.currentTarget) setSelectedId(null)
              }}
            >
              <svg
                data-testid="execution-graph-svg"
                viewBox={`0 0 ${layout.width} ${layout.height}`}
                width="100%"
                className="block h-auto"
                style={{
                  minWidth: Math.min(layout.width, 520),
                  maxWidth: layout.width,
                  aspectRatio: `${layout.width} / ${layout.height}`,
                }}
                role="group"
                aria-labelledby="eg-svg-title"
                onClick={(e) => {
                  if ((e.target as Element).tagName.toLowerCase() === 'svg') setSelectedId(null)
                }}
              >
                <title id="eg-svg-title">
                  {`Execution Graph: ${filtered.nodes.length} signals across ${filtered.waves.length} parallel waves, ${graph.activeCount} of ${graph.activeLimit} active`}
                </title>
                <defs>
                  <marker
                    id="eg-arrow-default"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto-start-reverse"
                  >
                    <path d="M0,1 L10,5 L0,9 z" style={{ fill: 'var(--border)' }} />
                  </marker>
                  <marker
                    id="eg-arrow-upstream"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto-start-reverse"
                  >
                    <path d="M0,1 L10,5 L0,9 z" style={{ fill: 'var(--warn)' }} />
                  </marker>
                  <marker
                    id="eg-arrow-downstream"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto-start-reverse"
                  >
                    <path d="M0,1 L10,5 L0,9 z" style={{ fill: 'var(--accent)' }} />
                  </marker>
                </defs>

                {/* Wave column headers */}
                <g aria-hidden="true">
                  {layout.columns.map((col) => (
                    <g key={col.wave} transform={`translate(${col.x}, 10)`}>
                      <rect
                        width={col.width}
                        height={30}
                        rx={6}
                        style={{ fill: 'var(--raised)', stroke: 'var(--border-subtle)', strokeWidth: 1 }}
                      />
                      <text
                        x={12}
                        y={19.5}
                        style={{ fill: 'var(--text)', fontSize: 12, fontWeight: 600 }}
                      >
                        {col.label}
                      </text>
                      <text
                        x={col.width - 12}
                        y={19.5}
                        textAnchor="end"
                        style={{ fill: 'var(--muted)', fontSize: 11 }}
                      >
                        {col.parallelCount} {col.parallelCount === 1 ? 'item' : 'parallel'}
                      </text>
                    </g>
                  ))}
                </g>

                {/* Curved dependency edges */}
                <g data-testid="eg-edges">
                  {layout.edges.map((edge) => {
                    const isUp = highlight?.upstreamEdges.has(edge.id) ?? false
                    const isDown = highlight?.downstreamEdges.has(edge.id) ?? false
                    const isDim = Boolean(highlight) && !isUp && !isDown
                    const stroke = isUp
                      ? 'var(--warn)'
                      : isDown
                        ? 'var(--accent)'
                        : edge.isCycleFallback
                          ? 'var(--danger)'
                          : 'var(--border)'
                    const marker = isUp
                      ? 'url(#eg-arrow-upstream)'
                      : isDown
                        ? 'url(#eg-arrow-downstream)'
                        : 'url(#eg-arrow-default)'
                    return (
                      <path
                        key={edge.id}
                        data-testid={`eg-edge-${edge.id}`}
                        data-edge-state={isUp ? 'upstream' : isDown ? 'downstream' : isDim ? 'dim' : 'idle'}
                        d={edge.path}
                        fill="none"
                        markerEnd={marker}
                        style={{
                          stroke,
                          strokeWidth: isUp || isDown ? 2.4 : 1.5,
                          strokeDasharray: edge.isCycleFallback ? '5 4' : undefined,
                          opacity: isDim ? 0.22 : 0.95,
                        }}
                      />
                    )
                  })}
                </g>

                {/* Interactive signal nodes */}
                <g data-testid="eg-nodes">
                  {layout.nodes.map((ln, idx) => {
                    const { node } = ln
                    const isSelected = effectiveSelectedId === node.id
                    const isUpstream = highlight?.upstreamNodes.has(node.id) ?? false
                    const isDownstream = highlight?.downstreamNodes.has(node.id) ?? false
                    const isDim = highlight !== null && !highlight.relatedNodes.has(node.id)
                    const railColor = statusStrokeVar(node.status)
                    const borderColor = isSelected
                      ? 'var(--accent)'
                      : isUpstream
                        ? 'var(--warn)'
                        : isDownstream
                          ? 'var(--info)'
                          : 'var(--border)'
                    const fillColor = isSelected
                      ? 'var(--raised)'
                      : node.lane === 'noise'
                        ? 'var(--bg)'
                        : 'var(--surface)'

                    return (
                      <g
                        key={node.id}
                        ref={(el) => {
                          if (el) nodeButtonRefs.current.set(node.id, el)
                          else nodeButtonRefs.current.delete(node.id)
                        }}
                        transform={`translate(${ln.x}, ${ln.y})`}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        aria-label={`${node.title}, ${LANE_LABELS[node.lane]}, ${STATUS_LABELS[node.status]}, Wave ${node.wave}, assigned to ${node.ownerRole}`}
                        data-testid={`eg-node-${node.id}`}
                        data-node-lane={node.lane}
                        data-node-status={node.status}
                        data-node-relation={
                          isSelected
                            ? 'selected'
                            : isUpstream
                              ? 'upstream'
                              : isDownstream
                                ? 'downstream'
                                : isDim
                                  ? 'dim'
                                  : 'idle'
                        }
                        className="cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--text)]"
                        style={{ opacity: isDim ? 0.35 : 1 }}
                        onClick={(ev) => {
                          ev.stopPropagation()
                          handleSelectNode(node.id)
                        }}
                        onKeyDown={(ev) => handleNodeKeyDown(ev, node.id, idx)}
                      >
                        <title>{`${node.title} — ${node.plainEnglishGoal}`}</title>
                        <rect
                          width={ln.w}
                          height={ln.h}
                          rx={8}
                          style={{
                            fill: fillColor,
                            stroke: borderColor,
                            strokeWidth: isSelected ? 2.2 : isUpstream || isDownstream ? 1.8 : 1.1,
                            strokeDasharray: node.lane === 'noise' && !isSelected ? '4 3' : undefined,
                          }}
                        />
                        {/* Status left accent rail */}
                        <rect x={0} y={8} width={4} height={ln.h - 16} rx={2} style={{ fill: railColor }} />

                        {/* Lane + Status top line */}
                        <text x={14} y={20} style={{ fill: 'var(--muted)', fontSize: 10.5, fontWeight: 600 }}>
                          {LANE_LABELS[node.lane].toUpperCase()}
                        </text>
                        <text
                          x={ln.w - 12}
                          y={20}
                          textAnchor="end"
                          style={{ fill: railColor, fontSize: 10.5, fontWeight: 600 }}
                        >
                          {STATUS_LABELS[node.status]}
                        </text>

                        {/* Plain-English Title */}
                        <text x={14} y={44} style={{ fill: 'var(--text)', fontSize: 12.5, fontWeight: 600 }}>
                          {clipLabel(node.title, 26)}
                        </text>

                        {/* Owner role + dependency count footer */}
                        <text x={14} y={66} style={{ fill: 'var(--muted)', fontSize: 11 }}>
                          {clipLabel(node.ownerRole, 18)}
                        </text>
                        <text x={ln.w - 12} y={66} textAnchor="end" style={{ fill: 'var(--muted)', fontSize: 10.5 }}>
                          {node.dependsOn.length === 0
                            ? 'Wave start'
                            : `Waits on ${node.dependsOn.length}`}
                        </text>

                        {/* Relation badge when highlighted */}
                        {(isUpstream || isDownstream) && (
                          <text
                            x={14}
                            y={82}
                            style={{
                              fill: isUpstream ? 'var(--warn)' : 'var(--info)',
                              fontSize: 10,
                              fontWeight: 600,
                            }}
                          >
                            {isUpstream ? 'Waiting On' : 'Unlocks'}
                          </text>
                        )}
                      </g>
                    )
                  })}
                </g>
              </svg>
            </div>
          )}

          {/* Compact Legend */}
          <ul
            className="m-0 flex list-none flex-wrap items-center gap-x-4 gap-y-1.5 p-0 text-[11.5px] text-[var(--muted)]"
            aria-label="Execution graph legend"
          >
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" aria-hidden="true" /> Running
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--info)]" aria-hidden="true" /> Ready
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--warn)]" aria-hidden="true" /> Waiting / Upstream Blocker
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--live)]" aria-hidden="true" /> Verified / Done
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-4 rounded-sm border border-dashed border-[var(--border)] bg-[var(--bg)]" aria-hidden="true" />{' '}
              Noise Queue
            </li>
          </ul>
        </div>

        {/* Plain-English Inspector Card */}
        <aside
          className="card flex min-w-0 flex-col gap-3 p-4 lg:col-span-4"
          aria-label="Execution node inspector"
          aria-live="polite"
          data-testid="execution-graph-inspector"
        >
          {!selectedNode ? (
            <>
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                <h2 className="m-0 text-[14px] font-semibold text-[var(--text)]">Plain-English Inspector</h2>
                <span className="text-[11.5px] text-[var(--muted)]">Select a node</span>
              </div>
              <p className="m-0 text-[12.5px] leading-relaxed text-[var(--muted)]">
                Click any node in the Execution Graph (or Tab and press Enter) to highlight what it is waiting on, what it
                unlocks, and its Done Gate. Press Escape to clear.
              </p>

              <div className="flex flex-col gap-2">
                <span className="text-[11.5px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                  Ready to Promote from Noise Queue ({promotableNoiseNodes.length})
                </span>
                {promotableNoiseNodes.length === 0 ? (
                  <p className="m-0 text-[12px] text-[var(--muted)]">
                    {graph.activeCount >= graph.activeLimit
                      ? `Active Signal cap reached (${graph.activeCount} / ${graph.activeLimit}).`
                      : 'No unblocked Noise Queue items ready right now.'}
                  </p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {promotableNoiseNodes.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => setSelectedId(n.id)}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-left text-[12.5px] text-[var(--text)] hover:bg-[var(--raised)]"
                      >
                        <span className="truncate font-medium">{n.title}</span>
                        <span className="shrink-0 text-[11px] text-[var(--accent)]">Inspect →</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <header className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="rounded border border-[var(--border)] bg-[var(--raised)] px-1.5 py-0.5 font-medium text-[var(--text)]">
                      Wave {selectedNode.wave}
                    </span>
                    <span className={`rounded-full border px-2 py-0.5 font-medium ${laneBadgeClasses(selectedNode.lane)}`}>
                      {LANE_LABELS[selectedNode.lane]}
                    </span>
                    <span className={`rounded-full border px-2 py-0.5 font-medium ${statusBadgeClasses(selectedNode.status)}`}>
                      {STATUS_LABELS[selectedNode.status]}
                    </span>
                  </div>
                  <h2 className="m-0 text-[15px] font-semibold leading-snug text-[var(--text)]" data-testid="eg-inspector-title">
                    {selectedNode.title}
                  </h2>
                </div>
                <button
                  type="button"
                  aria-label="Close inspector selection"
                  onClick={() => setSelectedId(null)}
                  className="cursor-pointer rounded border border-transparent bg-transparent p-1 text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]"
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </header>

              <dl className="m-0 flex flex-col gap-3 text-[12.5px]">
                <div className="flex flex-col gap-1">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">Goal</dt>
                  <dd className="m-0 leading-relaxed text-[var(--text)]" data-testid="eg-inspector-goal">
                    {selectedNode.plainEnglishGoal}
                  </dd>
                </div>

                <div className="flex flex-col gap-1">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">Assigned Role</dt>
                  <dd className="m-0 inline-flex items-center gap-1.5 font-medium text-[var(--text)]" data-testid="eg-inspector-role">
                    <User size={13} className="text-[var(--accent)]" aria-hidden="true" />
                    {selectedNode.ownerRole}
                  </dd>
                </div>

                <div className="flex flex-col gap-1">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                    Waiting On ({directUpstream.length})
                  </dt>
                  <dd className="m-0" data-testid="eg-inspector-waiting-on">
                    {directUpstream.length === 0 ? (
                      <span className="text-[var(--muted)]">Nothing — ready to start in Wave {selectedNode.wave}.</span>
                    ) : (
                      <ul className="m-0 flex list-none flex-col gap-1 p-0">
                        {directUpstream.map((dep) => {
                          const resolved = isNodeResolved(dep)
                          return (
                            <li key={dep.id}>
                              <button
                                type="button"
                                onClick={() => setSelectedId(dep.id)}
                                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-left text-[12px] text-[var(--text)] hover:bg-[var(--raised)]"
                              >
                                <span className="truncate">{dep.title}</span>
                                <span
                                  className={`shrink-0 text-[11px] font-medium ${
                                    resolved ? 'text-[var(--live)]' : 'text-[var(--warn)]'
                                  }`}
                                >
                                  {resolved ? 'Verified' : STATUS_LABELS[dep.status]}
                                </span>
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </dd>
                </div>

                <div className="flex flex-col gap-1">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                    Unlocks ({directDownstream.length})
                  </dt>
                  <dd className="m-0" data-testid="eg-inspector-unlocks">
                    {directDownstream.length === 0 ? (
                      <span className="text-[var(--muted)]">Final step in this execution chain.</span>
                    ) : (
                      <ul className="m-0 flex list-none flex-col gap-1 p-0">
                        {directDownstream.map((next) => (
                          <li key={next.id}>
                            <button
                              type="button"
                              onClick={() => setSelectedId(next.id)}
                              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-left text-[12px] text-[var(--text)] hover:bg-[var(--raised)]"
                            >
                              <span className="truncate">{next.title}</span>
                              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[var(--info)]">
                                Wave {next.wave}
                                <ArrowRight size={11} aria-hidden="true" />
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </dd>
                </div>

                <div className="flex flex-col gap-1 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5">
                  <dt className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                    <CheckCircle2 size={12} className="text-[var(--accent)]" aria-hidden="true" />
                    Done Gate
                  </dt>
                  <dd className="m-0 leading-relaxed text-[var(--text)]" data-testid="eg-inspector-done-gate">
                    {selectedNode.doneGate}
                  </dd>
                </div>
              </dl>

              {/* Noise -> Active Signal Promote / Demote Controls */}
              <div className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-3">
                {selectedNode.lane === 'noise' || selectedNode.lane === 'queued' ? (
                  <>
                    <button
                      type="button"
                      data-testid="eg-promote-btn"
                      disabled={!canMutateGraph || !promotionGate?.allowed || busyNodeId === selectedNode.id}
                      onClick={() => void handlePromote(selectedNode)}
                      className="btn primary sm inline-flex w-full items-center justify-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      {canMutateGraph && promotionGate?.allowed ? (
                        <Sparkles size={14} aria-hidden="true" />
                      ) : (
                        <Lock size={14} aria-hidden="true" />
                      )}
                      {busyNodeId === selectedNode.id
                        ? 'Promoting…'
                        : selectedNode.lane === 'noise'
                          ? 'Promote Noise → Active Signal'
                          : 'Move to Active Signal'}
                    </button>
                    {promotionGate && (
                      <p
                        className={`m-0 text-[11.5px] leading-snug ${
                          canMutateGraph && promotionGate.allowed ? 'text-[var(--muted)]' : 'text-[var(--warn)]'
                        }`}
                        data-testid="eg-promote-reason"
                      >
                        {!canMutateGraph ? 'Write permission required to promote live signals.' : promotionGate.reason}
                      </p>
                    )}
                  </>
                ) : selectedNode.lane === 'active' ? (
                  <button
                    type="button"
                    data-testid="eg-demote-btn"
                    disabled={!canMutateGraph || busyNodeId === selectedNode.id}
                    onClick={() => void handleDemote(selectedNode)}
                    className="tkr-edit-btn inline-flex w-full items-center justify-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-55"
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    {busyNodeId === selectedNode.id
                      ? 'Updating…'
                      : graph.sourceMode === 'live'
                        ? 'Return to Triaged queue (free 1 slot)'
                        : 'Return to Noise Queue (free 1 slot)'}
                  </button>
                ) : (
                  <p className="m-0 inline-flex items-center gap-1.5 text-[12px] text-[var(--live)]">
                    <Play size={12} aria-hidden="true" />
                    Done Gate verified — downstream unlocks are clear.
                  </p>
                )}

                {actionNote && (
                  <p
                    role="status"
                    data-testid="eg-action-note"
                    className={`m-0 rounded border px-2.5 py-1.5 text-[12px] ${
                      actionNote.tone === 'ok'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                        : 'border-[var(--warn)] bg-[var(--warn-bg)] text-[var(--text)]'
                    }`}
                  >
                    {actionNote.text}
                  </p>
                )}
              </div>
            </>
          )}
        </aside>
      </div>
    </section>
  )
}
