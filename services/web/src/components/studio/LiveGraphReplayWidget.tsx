'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ChevronLeft, ChevronRight, GitBranch, RefreshCw } from 'lucide-react'

export type ReplayEvent = {
  [key: string]: unknown
  message?: string
  summary?: string
  event?: string
  ts?: string
}

export type ReplayNode = {
  index: number
  step_id: string
  node_id: string
  status: string
  started_at: string | null
  ended_at: string | null
  duration_ms: number | null
  checkpoint_summary: string
  scrubbed_events: ReplayEvent[]
}

export type RunReplayPayload = {
  available?: boolean
  reason?: string
  run_id: string
  graph_id: string
  status: string
  total_duration_ms: number | null
  measured: boolean
  active_node_id: string | null
  nodes: ReplayNode[]
}

type RunListItem = {
  run_id?: string
  id?: string
  graph_id?: string
  status?: string
}

const CANONICAL_STAGES = [
  'intake',
  'brief',
  'parallel_build',
  'static_gate',
  'browser_gate',
  'cross_family_review',
  'release_sync',
] as const

function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return 'unmeasured'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(ms >= 10000 ? 1 : 2)}s`
}

function normalizeStatusStyle(status: string): {
  borderColor: string
  color: string
  background: string
} {
  const s = status.toLowerCase()
  if (s === 'completed' || s === 'delivered' || s === 'pass' || s === 'passed') {
    return {
      borderColor: 'var(--accent)',
      color: 'var(--text)',
      background: 'var(--raised)',
    }
  }
  if (s === 'running' || s === 'in_progress' || s === 'active') {
    return {
      borderColor: 'var(--accent)',
      color: 'var(--accent)',
      background: 'var(--surface)',
    }
  }
  if (s === 'failed' || s === 'fail' || s === 'error' || s === 'aborted') {
    return {
      borderColor: 'var(--border)',
      color: 'var(--text)',
      background: 'var(--raised)',
    }
  }
  return {
    borderColor: 'var(--border)',
    color: 'var(--muted)',
    background: 'var(--surface)',
  }
}

export function LiveGraphReplayWidget({
  runId: initialRunId,
  title: _title = 'Live Graph Execution & Replay',
}: {
  runId?: string
  title?: string
}) {
  const [selectedRunId, setSelectedRunId] = useState<string>(initialRunId ?? '')
  const [runs, setRuns] = useState<RunListItem[]>([])
  const [replay, setReplay] = useState<RunReplayPayload | null>(null)
  const [selectedIndex, setSelectedIndex] = useState<number>(0)
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState<number>(0)

  useEffect(() => {
    if (initialRunId) {
      setSelectedRunId(initialRunId)
      return
    }
    let active = true
    fetch('/api/v1/runs?limit=10', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) return null
        return (await res.json().catch(() => null)) as { runs?: RunListItem[] } | null
      })
      .then((json) => {
        if (!active) return
        const list = Array.isArray(json?.runs) ? json.runs : []
        setRuns(list)
        if (list.length > 0) {
          const firstId = String(list[0].run_id ?? list[0].id ?? '')
          if (firstId) {
            setSelectedRunId((prev) => prev || firstId)
          }
        } else {
          setLoading(false)
        }
      })
      .catch(() => {
        if (!active) return
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [initialRunId, reloadTick])

  useEffect(() => {
    if (!selectedRunId) return
    let active = true
    setLoading(true)
    setError(null)
    fetch(`/api/v1/runs/${encodeURIComponent(selectedRunId)}/replay`, { cache: 'no-store' })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as RunReplayPayload | null
        if (!active) return
        if (!res.ok || !json) {
          setError(`HTTP ${res.status}`)
          setReplay(null)
          setLoading(false)
          return
        }
        setReplay(json)
        if (json.nodes.length > 0) {
          const activeIdx = json.active_node_id
            ? json.nodes.findIndex((n) => n.node_id === json.active_node_id)
            : -1
          setSelectedIndex(activeIdx >= 0 ? activeIdx : 0)
        } else {
          setSelectedIndex(0)
        }
        setLoading(false)
      })
      .catch(() => {
        if (!active) return
        setError('Replay endpoint unavailable')
        setReplay(null)
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [selectedRunId, reloadTick])

  const nodes: ReplayNode[] =
    replay && replay.nodes.length > 0
      ? replay.nodes
      : CANONICAL_STAGES.map((nodeId, idx) => ({
          index: idx,
          step_id: `${selectedRunId || 'template'}:${nodeId}`,
          node_id: nodeId,
          status: 'unmeasured',
          started_at: null,
          ended_at: null,
          duration_ms: null,
          checkpoint_summary: 'No recorded checkpoint span yet',
          scrubbed_events: [],
        }))

  const safeIndex = Math.max(0, Math.min(selectedIndex, nodes.length - 1))
  const currentNode = nodes[safeIndex]
  const totalLabel = replay?.measured ? formatDurationMs(replay.total_duration_ms) : 'unmeasured'
  const runStatus = replay?.status ?? 'unmeasured'

  return (
    <section
      data-testid="live-graph-replay-widget"
      className="flex flex-col gap-3 rounded-lg border p-3"
      style={{
        background: 'var(--surface)',
        borderColor: 'var(--border)',
        color: 'var(--text)',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <GitBranch size={15} aria-hidden="true" style={{ color: 'var(--accent)' }} />
          <span className="text-sm font-semibold truncate">Live Graph Execution &amp; Replay</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            className="rounded border p-1"
            style={{
              background: 'var(--raised)',
              borderColor: 'var(--border)',
              color: 'var(--muted)',
            }}
            aria-label="Refresh graph replay"
            onClick={() => setReloadTick((n) => n + 1)}
          >
            <RefreshCw size={12} aria-hidden="true" />
          </button>
          <Link
            href="/graphs"
            className="text-xs font-medium no-underline hover:underline"
            style={{ color: 'var(--accent)' }}
          >
            Open /graphs
          </Link>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          {runs.length > 0 && !initialRunId ? (
            <select
              aria-label="Select run"
              value={selectedRunId}
              onChange={(e) => setSelectedRunId(e.target.value)}
              className="rounded border px-2 py-1 text-xs"
              style={{
                background: 'var(--bg)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
            >
              {runs.map((r, i) => {
                const id = String(r.run_id ?? r.id ?? `run-${i}`)
                return (
                  <option key={id} value={id}>
                    {id}
                  </option>
                )
              })}
            </select>
          ) : (
            <span className="font-mono truncate" style={{ color: 'var(--muted)' }}>
              {selectedRunId || 'wave-intake-parallel/v1'}
            </span>
          )}
          <span
            className="rounded-full border px-2 py-0.5 font-medium"
            style={normalizeStatusStyle(runStatus)}
          >
            {runStatus}
          </span>
        </div>
        <span className="font-mono" style={{ color: 'var(--muted)' }}>
          Total: <strong style={{ color: 'var(--text)' }}>{totalLabel}</strong>
        </span>
      </div>

      {error && (
        <div
          className="rounded border px-2 py-1 text-xs"
          style={{
            background: 'var(--raised)',
            borderColor: 'var(--border)',
            color: 'var(--muted)',
          }}
        >
          {error}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-1.5" role="list" aria-label="Graph execution nodes">
        {nodes.map((node, idx) => {
          const isSelected = idx === safeIndex
          const isActive = replay?.active_node_id === node.node_id
          const badgeStyle = normalizeStatusStyle(node.status)
          return (
            <button
              key={node.step_id}
              type="button"
              role="listitem"
              onClick={() => setSelectedIndex(idx)}
              className="flex flex-col items-start gap-0.5 rounded border px-2 py-1.5 text-left text-xs"
              style={{
                background: isSelected ? 'var(--raised)' : 'var(--bg)',
                borderColor: isSelected || isActive ? 'var(--accent)' : badgeStyle.borderColor,
                color: 'var(--text)',
              }}
            >
              <span className="font-medium truncate w-full">{node.node_id}</span>
              <span className="text-[11px]" style={{ color: isActive ? 'var(--accent)' : 'var(--muted)' }}>
                {node.status}
              </span>
              <span className="font-mono text-[11px]" style={{ color: 'var(--muted)' }}>
                {formatDurationMs(node.duration_ms)}
              </span>
            </button>
          )
        })}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="graph-replay-prev"
          disabled={safeIndex <= 0}
          onClick={() => setSelectedIndex((idx) => Math.max(0, idx - 1))}
          className="flex items-center gap-1 rounded border px-2 py-1 text-xs disabled:opacity-40"
          style={{
            background: 'var(--raised)',
            borderColor: 'var(--border)',
            color: 'var(--text)',
          }}
        >
          <ChevronLeft size={12} aria-hidden="true" />
          Prev
        </button>
        <input
          type="range"
          data-testid="graph-replay-scrubber"
          aria-label="Replay checkpoint step"
          min={0}
          max={Math.max(0, nodes.length - 1)}
          step={1}
          value={safeIndex}
          onChange={(e) => setSelectedIndex(Number(e.target.value))}
          className="flex-1"
          style={{ accentColor: 'var(--accent)' }}
        />
        <button
          type="button"
          data-testid="graph-replay-next"
          disabled={safeIndex >= nodes.length - 1}
          onClick={() => setSelectedIndex((idx) => Math.min(nodes.length - 1, idx + 1))}
          className="flex items-center gap-1 rounded border px-2 py-1 text-xs disabled:opacity-40"
          style={{
            background: 'var(--raised)',
            borderColor: 'var(--border)',
            color: 'var(--text)',
          }}
        >
          Next
          <ChevronRight size={12} aria-hidden="true" />
        </button>
      </div>

      {currentNode && (
        <div
          className="flex flex-col gap-1.5 rounded border p-2.5 text-xs"
          style={{
            background: 'var(--bg)',
            borderColor: 'var(--border)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono font-semibold">{currentNode.node_id}</span>
            <span className="font-mono" style={{ color: 'var(--muted)' }}>
              {formatDurationMs(currentNode.duration_ms)}
              {currentNode.started_at ? ` · ${currentNode.started_at}` : ''}
              {currentNode.ended_at ? ` → ${currentNode.ended_at}` : ''}
            </span>
          </div>
          <p className="m-0" style={{ color: 'var(--muted)' }}>
            {loading ? 'Loading checkpoint replay...' : currentNode.checkpoint_summary || 'No checkpoint summary'}
          </p>
          {currentNode.scrubbed_events.length > 0 && (
            <ul className="m-0 list-disc pl-4 flex flex-col gap-0.5" style={{ color: 'var(--text)' }}>
              {currentNode.scrubbed_events.map((ev, i) => (
                <li key={i} className="font-mono text-[11px] break-words">
                  {String(ev.message ?? ev.summary ?? JSON.stringify(ev))}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
