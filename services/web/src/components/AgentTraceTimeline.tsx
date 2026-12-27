'use client'

import { useState } from 'react'
import {
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react'
import type { RunEvent, RunStep } from '@/lib/hub'
import type { StepOrigin } from '@/lib/run-diagnostics'
import { originOf } from '@/lib/acpx'

export type TraceSpanStatus = 'running' | 'completed' | 'failed' | 'sanitized' | 'paused'

export interface AgentTraceNode {
  id: string
  label: string
  role?: string
  status: TraceSpanStatus
  timestamp?: string
  durationLabel?: string
  toolName?: string
  toolArgs?: string
  handoffTo?: string
  approval?: {
    state: 'required' | 'approved' | 'rejected'
    label?: string
  }
  sanitizedCount?: number
  meta?: string
  children?: AgentTraceNode[]
}

const STATUS_META: Record<TraceSpanStatus, { label: string; className: string }> = {
  running: {
    label: 'running',
    className:
      'border-[color-mix(in_srgb,var(--info)_45%,transparent)] bg-[color-mix(in_srgb,var(--info)_12%,transparent)] text-[var(--info)]',
  },
  completed: {
    label: 'completed',
    className:
      'border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] text-[var(--accent)]',
  },
  failed: {
    label: 'failed',
    className:
      'border-[color-mix(in_srgb,var(--danger)_50%,transparent)] bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] text-[var(--danger)]',
  },
  paused: {
    label: 'paused',
    className:
      'border-[color-mix(in_srgb,var(--warn)_45%,transparent)] bg-[color-mix(in_srgb,var(--warn)_12%,transparent)] text-[var(--warn)]',
  },
  sanitized: {
    label: 'sanitized',
    className: 'border-[var(--warn)] bg-[var(--warn-bg)] text-[var(--warn)]',
  },
}

function StatusIcon({ status }: { status: TraceSpanStatus }) {
  if (status === 'completed') return <CheckCircle2 size={11} aria-hidden="true" />
  if (status === 'failed') return <XCircle size={11} aria-hidden="true" />
  if (status === 'sanitized') return <ShieldAlert size={11} aria-hidden="true" />
  return <Clock size={11} aria-hidden="true" />
}

export function buildTraceNodesFromRun(
  steps: readonly RunStep[],
  events: readonly RunEvent[],
  origins: readonly StepOrigin[] = [],
): AgentTraceNode[] {
  const eventsByStep = new Map<number, RunEvent[]>()
  const looseEvents: RunEvent[] = []
  for (const ev of events) {
    if (ev.step_index !== null && Number.isFinite(ev.step_index)) {
      const list = eventsByStep.get(ev.step_index) ?? []
      list.push(ev)
      eventsByStep.set(ev.step_index, list)
    } else {
      looseEvents.push(ev)
    }
  }

  const out: AgentTraceNode[] = []
  for (const s of steps) {
    const origin = originOf([...origins], s)
    const lowerVerdict = String(s.verdict ?? '').toUpperCase()
    const failed = s.status !== 'ok' || lowerVerdict === 'FAIL'
    const needsApproval = lowerVerdict === 'BLOCKED' || lowerVerdict === 'ESCALATE'
    const status: TraceSpanStatus = failed ? 'failed' : s.status === 'ok' ? 'completed' : 'running'
    const childEvents = eventsByStep.get(s.step_index) ?? []
    const children: AgentTraceNode[] = childEvents.map((ev, idx) => {
      const kind = ev.kind.toLowerCase()
      const evStatus: TraceSpanStatus = kind.includes('fail') || kind.includes('error')
        ? 'failed'
        : kind.includes('sanitiz')
          ? 'sanitized'
          : 'completed'
      return {
        id: `ev-${s.step_index}-${idx}`,
        label: ev.kind,
        status: evStatus,
        timestamp: ev.created_at,
        meta: ev.node_id ? `node ${ev.node_id}` : undefined,
      }
    })

    out.push({
      id: `step-${s.step_index}-${s.node_id}`,
      label: `#${s.step_index} ${s.node_id}`,
      role: origin?.harness ? `via ${origin.harness}` : origin?.engine ? `engine · ${origin.engine}` : `round ${s.round_num}`,
      status,
      timestamp: s.created_at,
      toolName: origin?.harness ?? origin?.engine ?? undefined,
      toolArgs: `tokens=${s.tokens_in}/${s.tokens_out} verdict=${s.verdict ?? 'none'}`,
      approval: needsApproval
        ? { state: 'required', label: s.verdict ?? 'approval' }
        : undefined,
      meta: s.receipt_sha256 ? `receipt ${s.receipt_sha256.slice(0, 12)}` : undefined,
      children,
    })
  }

  for (let idx = 0; idx < looseEvents.length; idx += 1) {
    const ev = looseEvents[idx]
    const kind = ev.kind.toLowerCase()
    const status: TraceSpanStatus = kind.includes('fail') || kind.includes('error')
      ? 'failed'
      : kind.includes('sanitiz')
        ? 'sanitized'
        : 'completed'
    out.push({
      id: `loose-${idx}-${ev.kind}`,
      label: ev.kind,
      status,
      timestamp: ev.created_at,
      handoffTo: kind.includes('handoff') && ev.node_id ? ev.node_id : undefined,
      meta: ev.node_id ? `at ${ev.node_id}` : undefined,
    })
  }

  return out
}

function TraceNodeRow({ node, depth }: { node: AgentTraceNode; depth: number }) {
  const hasChildren = Boolean(node.children && node.children.length > 0)
  const [expanded, setExpanded] = useState(depth < 1)
  const statusMeta = STATUS_META[node.status]

  return (
    <li
      data-testid={`trace-node-${node.id}`}
      className="list-none"
      style={{ paddingLeft: depth > 0 ? `${Math.min(depth, 4) * 16}px` : undefined }}
    >
      <div className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {hasChildren ? (
              <button
                type="button"
                aria-expanded={expanded}
                aria-label={expanded ? `Collapse ${node.label}` : `Expand ${node.label}`}
                onClick={() => setExpanded((prev) => !prev)}
                data-testid={`trace-toggle-${node.id}`}
                className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-[var(--muted)] hover:text-[var(--text)]"
              >
                {expanded ? (
                  <ChevronDown size={13} aria-hidden="true" />
                ) : (
                  <ChevronRight size={13} aria-hidden="true" />
                )}
              </button>
            ) : (
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--border)]" aria-hidden="true" />
            )}

            <span className="text-xs font-semibold text-[var(--text)]">{node.label}</span>

            {node.role && (
              <span className="rounded border border-[var(--border)] bg-[var(--raised)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted)]">
                {node.role}
              </span>
            )}

            <span
              data-testid={`trace-status-${node.status}`}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${statusMeta.className}`}
            >
              <StatusIcon status={node.status} />
              <span>{statusMeta.label}</span>
            </span>

            {node.handoffTo && (
              <span
                data-testid="trace-handoff-badge"
                className="inline-flex items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--info)_45%,transparent)] bg-[color-mix(in_srgb,var(--info)_10%,transparent)] px-2 py-0.5 text-[10px] text-[var(--info)]"
              >
                <ArrowRightLeft size={10} aria-hidden="true" />
                <span>handoff → {node.handoffTo}</span>
              </span>
            )}

            {node.approval && (
              <span
                data-testid="trace-approval-badge"
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  node.approval.state === 'approved'
                    ? 'border-[color-mix(in_srgb,var(--accent)_45%,transparent)] text-[var(--accent)]'
                    : node.approval.state === 'rejected'
                      ? 'border-[color-mix(in_srgb,var(--danger)_50%,transparent)] text-[var(--danger)]'
                      : 'border-[var(--warn)] bg-[var(--warn-bg)] text-[var(--warn)]'
                }`}
              >
                <ShieldCheck size={10} aria-hidden="true" />
                <span>approval: {node.approval.label || node.approval.state}</span>
              </span>
            )}

            {typeof node.sanitizedCount === 'number' && node.sanitizedCount > 0 && (
              <span
                data-testid="trace-sanitized-badge"
                className="inline-flex items-center gap-1 rounded-full border border-[var(--warn)] bg-[var(--warn-bg)] px-2 py-0.5 text-[10px] text-[var(--warn)]"
              >
                <ShieldAlert size={10} aria-hidden="true" />
                <span>{node.sanitizedCount} sanitized</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 font-mono text-[10px] text-[var(--muted)]">
            {node.durationLabel && <span>{node.durationLabel}</span>}
            {node.timestamp && <span>{node.timestamp}</span>}
          </div>
        </div>

        {(node.toolName || node.toolArgs || node.meta) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--muted)]">
            {(node.toolName || node.toolArgs) && (
              <span className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--raised)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text)]">
                <Terminal size={10} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
                {node.toolName ? <strong>{node.toolName}</strong> : null}
                {node.toolArgs ? <span>{node.toolArgs}</span> : null}
              </span>
            )}
            {node.meta && <span className="font-mono text-[10px]">{node.meta}</span>}
          </div>
        )}
      </div>

      {hasChildren && expanded && (
        <ol className="m-0 mt-1.5 flex flex-col gap-1.5 border-l border-[var(--border)] p-0 pl-2">
          {node.children!.map((child) => (
            <TraceNodeRow key={child.id} node={child} depth={depth + 1} />
          ))}
        </ol>
      )}
    </li>
  )
}

export function AgentTraceTimeline({
  nodes,
  title = 'Agent Trace Timeline',
}: {
  nodes: readonly AgentTraceNode[]
  title?: string
}) {
  return (
    <section
      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3"
      data-testid="agent-trace-timeline"
      aria-label={title}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="m-0 text-sm font-semibold text-[var(--text)]">{title}</h3>
        <span className="font-mono text-[10px] text-[var(--muted)]">
          {nodes.length} span{nodes.length === 1 ? '' : 's'}
        </span>
      </div>
      {nodes.length === 0 ? (
        <p className="m-0 text-xs text-[var(--muted)]">No trace spans recorded yet.</p>
      ) : (
        <ol className="m-0 flex flex-col gap-2 p-0">
          {nodes.map((node) => (
            <TraceNodeRow key={node.id} node={node} depth={0} />
          ))}
        </ol>
      )}
    </section>
  )
}
