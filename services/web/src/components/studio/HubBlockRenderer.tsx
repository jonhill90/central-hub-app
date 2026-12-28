'use client'
import Link from 'next/link'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  BarChart3,
  Bot,
  CheckCircle2,
  Copy,
  Download,
  Eraser,
  Filter,
  GripVertical,
  Layers,
  ListChecks,
  MessageSquare,
  Minus,
  MoveUpRight,
  PenTool,
  Plus,
  Redo2,
  Search,
  Server,
  ShieldCheck,
  Square,
  Table2,
  Terminal,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react'
import { BLOCK_CATALOG, type HubBlock, type HubBlockType } from '@/lib/hub-workspace-doc'
import type { TinkerLiveData } from '@/lib/tinker-data'
import {
  DEFAULT_DRAW_COLORS,
  STROKE_WIDTHS,
  canRedoDraw,
  canUndoDraw,
  computeArrowGeometry,
  createDrawHistory,
  exportDataTableToCsv,
  exportDrawingToSvg,
  getColumnAddableBlocks,
  hasActiveFilters,
  isSlicerOptionSelected,
  matchesHubFilters,
  nextSortState,
  normalizeDrawStrokes,
  normalizeFilterValues,
  pushDrawState,
  redoDrawHistory,
  slugifyFilename,
  sortDataTableRows,
  strokeWidthToFontSize,
  undoDrawHistory,
  type DataTableSortKey,
  type DataTableSortState,
  type DrawHistory,
  type DrawPoint,
  type DrawStroke,
  type DrawTool,
  type StrokeSize,
} from '@/lib/studio-widget-helpers'
import { WorkerList } from '@/components/WorkerList'
import { computeLiveStatus, connected } from '@/lib/live-status'
import { useHarnessWorkers } from '../useHarnessWorkers'
import { useHubWorkspace } from './HubWorkspaceProvider'
import { AgentSheetForge } from './AgentSheetForge'
import { PackWidgetBlock } from './PackWidgetBlock'
import {
  AgentAboutWidget,
  AgentActivityWidget,
  AgentConfigWidget,
  AgentContextRotWidget,
  AgentNowWidget,
  AgentOrgChartWidget,
  AgentProfileHeaderWidget,
  AgentReachabilityWidget,
  AgentRoleKpisWidget,
  AgentSkillsWidget,
  AgentTasksWidget,
} from '../agent-profiles/AgentProfileWidgets'
import {
  DecisionCardsWidget,
  DictionaryWidget,
  NowStripWidget,
  OpsBriefWidget,
  ScreensWallWidget,
  SpeedrunWidget,
  SubagentChatWidget,
  TasteConstraintDeckWidget,
  TechTreeWidget,
} from './LiveFeatureWidgets'
import { LiveGraphReplayWidget } from './LiveGraphReplayWidget'
import { AckInboxWidget } from './AckInboxWidget'
import { TrustLedgerCard } from '../TrustLedgerCard'
import { HubBrainWidget } from './HubBrainWidget'
import { XSignalRadarWidget, type XRadarItem } from '../XSignalRadarWidget'
import { AgentTraceTimeline, type AgentTraceNode } from '../AgentTraceTimeline'

interface LiveRunSummary {
  id?: string
  run_id?: string
  graph?: string
  graph_id?: string
  status?: string
  started_at?: string
  updated_at?: string
  created_at?: string
  dry_run?: boolean
}

function mapRunStatus(status?: string): AgentTraceNode['status'] {
  const s = (status || '').toLowerCase()
  if (
    s === 'delivered' ||
    s === 'done' ||
    s === 'succeeded' ||
    s === 'completed' ||
    s === 'passed' ||
    s === 'pass' ||
    s === 'ok'
  ) {
    return 'completed'
  }
  if (s === 'failed' || s === 'error' || s === 'aborted' || s === 'cancelled' || s === 'canceled') return 'failed'
  if (s === 'running' || s === 'in_progress' || s === 'active') return 'running'
  return 'paused'
}

function LiveAgentTraceWidget({ title }: { title: string }) {
  const [nodes, setNodes] = useState<AgentTraceNode[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    let active = true
    fetch('/api/v1/runs?limit=10', { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) {
          if (active) setError(true)
          return null
        }
        return res.json()
      })
      .then((data: { runs?: LiveRunSummary[]; items?: LiveRunSummary[] } | LiveRunSummary[] | null) => {
        if (!active) return
        const items = Array.isArray(data)
          ? data
          : Array.isArray(data?.runs)
            ? data.runs
            : Array.isArray(data?.items)
              ? data.items
              : []
        const mapped: AgentTraceNode[] = items.map((run, idx) => {
          const runId = run.run_id || run.id || `run-${idx + 1}`
          const graphLabel = run.graph_id || run.graph
          const role =
            run.dry_run === true ? 'dry-run' : run.dry_run === false ? 'live-run' : 'unknown'
          return {
            id: runId,
            label: graphLabel ? `${graphLabel} (${runId})` : runId,
            role,
            status: mapRunStatus(run.status),
            timestamp: run.updated_at || run.started_at || run.created_at,
            toolName: 'loop_run',
            toolArgs: JSON.stringify({ status: run.status || 'unknown', dry_run: run.dry_run ?? null }),
          }
        })
        setNodes(mapped)
        setLoaded(true)
      })
      .catch(() => {
        if (active) {
          setError(true)
          setLoaded(true)
        }
      })
    return () => {
      active = false
    }
  }, [])

  if (loaded && nodes.length === 0) {
    return (
      <div
        className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-4 text-xs text-[var(--muted)]"
        data-testid="live-agent-trace-empty"
      >
        <div className="font-semibold text-[var(--text)]">{title}</div>
        <p className="mb-0 mt-1">
          {error ? 'Live runs unavailable (/api/v1/runs offline).' : 'No live runs yet.'}
        </p>
      </div>
    )
  }

  return (
    <AgentTraceTimeline
      title={title}
      nodes={nodes}
    />
  )
}

export const STUDIO_BLOCK_DRAG_MIME = 'application/x-central-hub-studio-item'

export type StudioDragPayload =
  | { kind: 'palette'; blockType: HubBlockType }
  | { kind: 'block'; blockId: string }

export type StudioDropIndicator =
  | {
      kind: 'edge'
      blockId: string
      place: 'before' | 'after'
      parentId: string | null
      colIndex: number | null
      targetIndex: number
    }
  | {
      kind: 'slot'
      parentId: string
      colIndex: number
      targetIndex: number
    }
  | null

const VALID_BLOCK_TYPES = new Set<string>(BLOCK_CATALOG.map((b) => b.type))

export function parseStudioDragPayload(
  dt: DataTransfer | null | undefined,
  fallback?: StudioDragPayload | null,
): StudioDragPayload | null {
  if (dt && typeof dt.getData === 'function') {
    const raw = dt.getData(STUDIO_BLOCK_DRAG_MIME) || dt.getData('text/plain')
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw)
        if (parsed && typeof parsed === 'object') {
          const rec = parsed as Record<string, unknown>
          if (rec.kind === 'palette' && typeof rec.blockType === 'string' && VALID_BLOCK_TYPES.has(rec.blockType)) {
            return { kind: 'palette', blockType: rec.blockType as HubBlockType }
          }
          if (rec.kind === 'block' && typeof rec.blockId === 'string' && rec.blockId.length > 0) {
            return { kind: 'block', blockId: rec.blockId }
          }
        }
      } catch {
        /* fall back to activeDrag */
      }
    }
  }
  return fallback ?? null
}

export function hasStudioDragType(
  dt: DataTransfer | null | undefined,
  fallback?: StudioDragPayload | null,
): boolean {
  if (fallback) return true
  if (!dt || !dt.types) return false
  return Array.from(dt.types).includes(STUDIO_BLOCK_DRAG_MIME)
}

export interface BlockEditCallbacks {
  selectedId: string | null
  onSelect: (id: string) => void
  onMove: (id: string, delta: -1 | 1) => void
  onDuplicate: (id: string) => void
  onDelete: (id: string) => void
  onUpdateProps?: (id: string, patch: Record<string, string | number>) => void
  onAddInColumn: (parentId: string, colIndex: number, type: HubBlockType) => void
  activeDrag?: StudioDragPayload | null
  dropIndicator?: StudioDropIndicator
  onDragStartBlock?: (blockId: string) => void
  onDragEnd?: () => void
  onHoverTarget?: (indicator: StudioDropIndicator) => void
  onDropAtTarget?: (
    payload: StudioDragPayload,
    targetParentId: string | null,
    targetColIndex: number | null,
    targetIndex: number,
  ) => void
  onTouchDragStart?: (payload: StudioDragPayload, e: React.PointerEvent) => void
}

const DRAW_TOOLS: Array<{ id: DrawTool; label: string; Icon: typeof PenTool }> = [
  { id: 'pen', label: 'Pen', Icon: PenTool },
  { id: 'line', label: 'Line', Icon: Minus },
  { id: 'arrow', label: 'Arrow', Icon: MoveUpRight },
  { id: 'rect', label: 'Box', Icon: Square },
  { id: 'text', label: 'Text', Icon: Type },
]

const STROKE_SIZES: StrokeSize[] = ['S', 'M', 'L']

const COLOR_LABELS: Record<string, string> = {
  'var(--accent)': 'Accent',
  'var(--info)': 'Info',
  'var(--warn)': 'Warning',
  'var(--danger)': 'Danger',
  'var(--owner-accent)': 'Owner',
  'var(--text)': 'Ink',
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function DrawingPadWidget({ title, height, padId }: { title: string; height: number; padId: string }) {
  const storageKey = `hub_native_draw_${padId}`
  const svgRef = useRef<SVGSVGElement>(null)
  const textInputRef = useRef<HTMLInputElement>(null)
  const [tool, setTool] = useState<DrawTool>('pen')
  const [strokeSize, setStrokeSize] = useState<StrokeSize>('S')
  const [color, setColor] = useState<string>(DEFAULT_DRAW_COLORS[0])
  const [history, setHistory] = useState<DrawHistory>(() => createDrawHistory([]))
  const [draft, setDraft] = useState<DrawStroke | null>(null)
  const [pendingText, setPendingText] = useState<{ point: DrawPoint; value: string } | null>(null)

  const strokes = history.present
  const strokeWidth = STROKE_WIDTHS[strokeSize]

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey)
      if (saved) {
        const parsed = normalizeDrawStrokes(JSON.parse(saved))
        setHistory(createDrawHistory(parsed))
      }
    } catch {
      /* ignore */
    }
  }, [storageKey])

  useEffect(() => {
    if (pendingText) {
      textInputRef.current?.focus()
    }
  }, [pendingText])

  const writeStorage = (next: DrawStroke[]) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      /* ignore */
    }
  }

  const commitStrokes = (next: DrawStroke[]) => {
    setHistory((prev) => pushDrawState(prev, next))
    writeStorage(next)
  }

  const handleUndo = () => {
    setHistory((prev) => {
      const next = undoDrawHistory(prev)
      if (next !== prev) writeStorage(next.present)
      return next
    })
  }

  const handleRedo = () => {
    setHistory((prev) => {
      const next = redoDrawHistory(prev)
      if (next !== prev) writeStorage(next.present)
      return next
    })
  }

  const handleClear = () => {
    setPendingText(null)
    if (strokes.length === 0) return
    commitStrokes([])
  }

  const handleExportSvg = () => {
    const svgEl = svgRef.current
    const rect = svgEl?.getBoundingClientRect()
    const computed = svgEl ? window.getComputedStyle(svgEl) : null
    const resolveColor = (cssVarName: string) => computed?.getPropertyValue(cssVarName).trim() || ''
    const svgMarkup = exportDrawingToSvg(strokes, {
      width: rect && rect.width > 0 ? rect.width : 800,
      height: rect && rect.height > 0 ? rect.height : height,
      title,
      background: 'var(--bg-subtle)',
      resolveColor,
    })
    const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' })
    triggerBlobDownload(blob, `${slugifyFilename(title, 'sketchpad')}.svg`)
  }

  const commitPendingText = () => {
    if (!pendingText) return
    const trimmed = pendingText.value.trim()
    if (trimmed) {
      commitStrokes([
        ...strokes,
        {
          kind: 'text',
          color,
          strokeWidth,
          points: [pendingText.point],
          text: trimmed,
        },
      ])
    }
    setPendingText(null)
  }

  const getPoint = (e: React.PointerEvent<SVGSVGElement>): DrawPoint => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return { x: Math.round(e.clientX - rect.left), y: Math.round(e.clientY - rect.top) }
  }

  const all = draft ? [...strokes, draft] : strokes

  return (
    <div className="hub-card overflow-hidden">
      <div className="hub-card-head flex-wrap gap-2">
        <span className="hub-card-title">
          <PenTool size={14} className="text-[var(--accent)]" />
          {title}
        </span>
        <div
          className="flex flex-wrap items-center gap-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Drawing tools">
            {DRAW_TOOLS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={tool === id}
                onClick={() => {
                  setTool(id)
                  if (id !== 'text') setPendingText(null)
                }}
                className={`hub-chip-btn ${tool === id ? 'active' : ''}`}
              >
                <Icon size={12} /> {label}
              </button>
            ))}
          </div>

          <span className="hub-vsep" />

          <div className="flex items-center gap-1" role="group" aria-label="Stroke width">
            {STROKE_SIZES.map((sz) => (
              <button
                key={sz}
                type="button"
                aria-label={`Stroke width ${sz}`}
                aria-pressed={strokeSize === sz}
                onClick={() => setStrokeSize(sz)}
                className={`hub-chip-btn ${strokeSize === sz ? 'active' : ''}`}
              >
                {sz}
              </button>
            ))}
          </div>

          <span className="hub-vsep" />

          <div className="flex items-center gap-1" role="group" aria-label="Stroke color">
            {DEFAULT_DRAW_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Color ${COLOR_LABELS[c] || c}`}
                aria-pressed={color === c}
                onClick={() => setColor(c)}
                className={`puck-swatch-btn ${color === c ? 'ring-1 ring-white scale-110' : 'opacity-75'}`}
                style={{ background: c }}
              />
            ))}
          </div>

          <span className="hub-vsep" />

          <button
            type="button"
            title="Undo"
            aria-label="Undo drawing action"
            disabled={!canUndoDraw(history)}
            onClick={handleUndo}
            className="hub-icon-btn disabled:opacity-35"
          >
            <Undo2 size={13} />
          </button>
          <button
            type="button"
            title="Redo"
            aria-label="Redo drawing action"
            disabled={!canRedoDraw(history)}
            onClick={handleRedo}
            className="hub-icon-btn disabled:opacity-35"
          >
            <Redo2 size={13} />
          </button>
          <button
            type="button"
            title="Export SVG"
            aria-label="Export SVG"
            onClick={handleExportSvg}
            className="hub-chip-btn"
          >
            <Download size={12} /> SVG
          </button>
          <button
            type="button"
            title="Clear canvas"
            aria-label="Clear canvas"
            disabled={strokes.length === 0}
            onClick={handleClear}
            className="hub-icon-btn hover:text-[var(--danger)] disabled:opacity-35"
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      <div className="relative" onClick={(e) => e.stopPropagation()}>
        <svg
          ref={svgRef}
          onPointerDown={(e) => {
            const pt = getPoint(e)
            if (tool === 'text') {
              setPendingText({ point: pt, value: '' })
              return
            }
            setPendingText(null)
            e.currentTarget.setPointerCapture(e.pointerId)
            setDraft({ kind: tool, color, strokeWidth, points: [pt] })
          }}
          onPointerMove={(e) => {
            if (!draft) return
            const pt = getPoint(e)
            setDraft((prev) => {
              if (!prev) return null
              const twoPoint = prev.kind === 'rect' || prev.kind === 'line' || prev.kind === 'arrow'
              return { ...prev, points: twoPoint ? [prev.points[0], pt] : [...prev.points, pt] }
            })
          }}
          onPointerUp={() => {
            if (draft && draft.points.length >= 2) {
              commitStrokes([...strokes, draft])
            }
            setDraft(null)
          }}
          style={{ height, touchAction: 'none', width: '100%', display: 'block' }}
          className={`${tool === 'text' ? 'cursor-text' : 'cursor-crosshair'} bg-[var(--bg-subtle)]`}
        >
          <defs>
            <pattern id={`grid-${padId}`} width="24" height="24" patternUnits="userSpaceOnUse">
              <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(148,163,184,0.07)" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill={`url(#grid-${padId})`} />
          {all.map((s, idx) => {
            const sw = s.strokeWidth ?? STROKE_WIDTHS.S
            if (s.kind === 'rect' && s.points.length >= 2) {
              const [a, b] = s.points
              return (
                <rect
                  key={idx}
                  x={Math.min(a.x, b.x)}
                  y={Math.min(a.y, b.y)}
                  width={Math.abs(b.x - a.x)}
                  height={Math.abs(b.y - a.y)}
                  rx={6}
                  fill={s.color}
                  fillOpacity={0.14}
                  stroke={s.color}
                  strokeWidth={sw}
                />
              )
            }
            if (s.kind === 'line' && s.points.length >= 2) {
              const a = s.points[0]
              const b = s.points[s.points.length - 1]
              return (
                <line
                  key={idx}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={s.color}
                  strokeWidth={sw}
                  strokeLinecap="round"
                />
              )
            }
            if (s.kind === 'arrow' && s.points.length >= 2) {
              const a = s.points[0]
              const b = s.points[s.points.length - 1]
              const geo = computeArrowGeometry(a, b, sw)
              if (!geo) return null
              return (
                <g key={idx}>
                  <line
                    x1={a.x}
                    y1={a.y}
                    x2={geo.shaftEnd.x}
                    y2={geo.shaftEnd.y}
                    stroke={s.color}
                    strokeWidth={sw}
                    strokeLinecap="round"
                  />
                  <polygon points={geo.headPoints} fill={s.color} />
                </g>
              )
            }
            if (s.kind === 'text' && s.points.length >= 1 && s.text) {
              const pt = s.points[0]
              return (
                <text
                  key={idx}
                  x={pt.x}
                  y={pt.y}
                  fill={s.color}
                  fontSize={strokeWidthToFontSize(sw)}
                  fontWeight={500}
                >
                  {s.text}
                </text>
              )
            }
            const d = s.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
            return (
              <path
                key={idx}
                d={d}
                fill="none"
                stroke={s.color}
                strokeWidth={sw}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )
          })}
          {all.length === 0 && !pendingText && (
            <text x="50%" y="50%" textAnchor="middle" fill="var(--muted)" fontSize="12">
              Sketch with Pen, Line, Arrow, Box, or Text — strokes persist automatically
            </text>
          )}
        </svg>

        {pendingText && (
          <div
            className="hub-draw-text-popover"
            style={{
              left: `${Math.max(8, pendingText.point.x)}px`,
              top: `${Math.max(8, pendingText.point.y - 14)}px`,
            }}
          >
            <input
              ref={textInputRef}
              type="text"
              value={pendingText.value}
              aria-label="Canvas text label"
              placeholder="Label text…"
              onChange={(e) => setPendingText((prev) => (prev ? { ...prev, value: e.target.value } : null))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commitPendingText()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  setPendingText(null)
                }
              }}
              className="hub-studio-input w-40"
            />
            <button type="button" onClick={commitPendingText} className="hub-btn-primary text-[11px]">
              Add
            </button>
            <button
              type="button"
              aria-label="Cancel text label"
              onClick={() => setPendingText(null)}
              className="hub-icon-btn"
            >
              <X size={12} />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/* Night-Shift Grid with honest run slots and live running-only indicator */
function NightShiftGridWidget({
  title,
  subtitle,
  liveData,
}: {
  title: string
  subtitle: string
  liveData: TinkerLiveData
}) {
  const slots = useMemo(() => {
    const activeJobs = liveData.recentRuns.slice(0, 9).map((r) => {
      const norm = r.status.trim().toLowerCase()
      const done = norm === 'delivered' || norm === 'done' || norm === 'succeeded' || norm === 'completed'
      const running = norm === 'running' || norm === 'in_progress'
      const failed = norm === 'failed' || norm === 'error'
      return {
        name: r.graph,
        status: r.status,
        done,
        running,
        failed,
      }
    })
    const padded = [...activeJobs]
    while (padded.length < 9) {
      padded.push({ name: 'free slot', status: 'free', done: false, running: false, failed: false })
    }
    return padded.slice(0, 9)
  }, [liveData.recentRuns])

  const occupiedCount = slots.filter((s) => s.status !== 'free').length
  const doneCount = slots.filter((s) => s.done).length
  const runningIndices = useMemo(
    () => slots.reduce<number[]>((acc, slot, idx) => (slot.running ? [...acc, idx] : acc), []),
    [slots],
  )
  const hasRunning = runningIndices.length > 0

  const [hopStep, setHopStep] = useState(0)
  const [clock, setClock] = useState('')

  useEffect(() => {
    const tickClock = () => {
      const d = new Date()
      setClock(`${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`)
    }
    tickClock()
    if (!hasRunning) {
      setHopStep(0)
      const clockId = setInterval(tickClock, 30_000)
      return () => clearInterval(clockId)
    }
    const id = setInterval(() => {
      tickClock()
      setHopStep((prev) => (prev + 1) % runningIndices.length)
    }, 2400)
    return () => clearInterval(id)
  }, [hasRunning, runningIndices.length])

  const activeRunningIdx = hasRunning ? runningIndices[hopStep % runningIndices.length] : -1
  const activeRunningJob = activeRunningIdx >= 0 ? slots[activeRunningIdx] : null
  const shiftState = hasRunning ? 'running' : occupiedCount > 0 ? 'settled' : 'idle'

  return (
    <div className="hub-card" data-night-shift={shiftState}>
      <div className="hub-card-head">
        <div>
          <div className="hub-card-title">
            <span
              className={`h-2 w-2 rounded-full ${
                hasRunning ? 'bg-[var(--info)]' : occupiedCount > 0 ? 'bg-[var(--accent)]' : 'bg-[var(--muted)]'
              }`}
            />
            {title}
          </div>
          {subtitle && <div className="mt-0.5 text-[11px] text-[var(--muted)]">{subtitle}</div>}
        </div>
        <div className="flex items-center gap-3 text-[11px] font-mono text-[var(--muted)]">
          <span>
            <strong className="text-[var(--text)]">{occupiedCount}/9</strong> slots
          </span>
          <span>{clock || 'UTC'}</span>
        </div>
      </div>

      <div className="p-3 sm:p-3.5">
        <div className="hub-night-grid">
          {slots.map((slot, idx) => {
            const isMascotHere = hasRunning && idx === activeRunningIdx
            return (
              <div
                key={`${slot.name}-${idx}`}
                className={`relative rounded-lg border px-2.5 py-2 transition-all duration-300 ${
                  slot.done
                    ? 'border-[color:color-mix(in_srgb,var(--accent)_42%,transparent)] bg-[color:color-mix(in_srgb,var(--accent)_8%,var(--surface-subtle))]'
                    : slot.running
                      ? 'border-[var(--info)] bg-[var(--info-bg)]'
                      : slot.failed
                        ? 'border-[var(--danger)] bg-[var(--bg-subtle)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] opacity-60'
                }`}
              >
                {isMascotHere && (
                  <span
                    className="hub-mascot-hop"
                    title="Active agent worker running in slot"
                    aria-hidden="true"
                  >
                    <svg width="18" height="14" viewBox="0 0 18 14" fill="none">
                      <rect x="4" y="2" width="10" height="7" rx="2.5" fill="var(--brand-claude)" />
                      <rect x="2" y="4" width="2" height="3" rx="1" fill="var(--brand-claude)" />
                      <rect x="14" y="4" width="2" height="3" rx="1" fill="var(--brand-claude)" />
                      <rect x="6" y="4.5" width="1.6" height="1.6" rx="0.5" fill="var(--bg)" />
                      <rect x="10.4" y="4.5" width="1.6" height="1.6" rx="0.5" fill="var(--bg)" />
                      <rect x="5" y="9" width="2" height="3" rx="0.8" fill="var(--cat-2)" />
                      <rect x="11" y="9" width="2" height="3" rx="0.8" fill="var(--cat-2)" />
                    </svg>
                  </span>
                )}
                <div className="truncate font-mono text-[11px] font-medium text-[var(--text)]">{slot.name}</div>
                <div className="mt-1 text-[10px] font-mono text-[var(--muted)]">{slot.status}</div>
              </div>
            )
          })}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-[11px] text-[var(--muted)]">
          {occupiedCount === 0 ? (
            <>
              <span className="truncate">Idle — 0 recent runs recorded</span>
              <span>READY · 0 settled</span>
            </>
          ) : activeRunningJob ? (
            <>
              <span className="truncate">
                SLOT {activeRunningIdx + 1} · <strong className="text-[var(--text)]">{activeRunningJob.name}</strong>
              </span>
              <span className="text-[var(--info)]">
                RUNNING · {runningIndices.length} active · {doneCount} settled
              </span>
            </>
          ) : (
            <>
              <span className="truncate">
                Latest · <strong className="text-[var(--text)]">{slots[0].name}</strong>
              </span>
              <span className="text-[var(--accent)]">READY · {doneCount} settled</span>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/* Terminal Agent Tree — live hub telemetry with zero fabricated harness claims */
function AgentTeamTreeWidget({ title, liveData }: { title: string; liveData: TinkerLiveData }) {
  const isRunning = liveData.runningAgents > 0
  const loopsBundled = liveData.loopSource === 'bundled'
  const loopsLive = !loopsBundled && liveData.loopCount > 0
  const nodes = [
    {
      name: 'loop-engine',
      role: `${liveData.loopCount} ${loopsBundled ? 'bundled ' : ''}graphs · ${liveData.recentRuns.length} recent runs`,
      state: isRunning ? `${liveData.runningAgents} running` : loopsBundled ? 'bundled' : loopsLive ? 'idle' : 'unverified',
      live: loopsLive,
      pulsing: isRunning,
      href: '/loops',
    },
    {
      name: 'facts-db',
      role:
        liveData.factCount !== null
          ? `${liveData.factCount.toLocaleString()} facts · ${(liveData.entityCount ?? 0).toLocaleString()} entities`
          : 'Fact stats unavailable',
      state: liveData.factCount !== null ? 'live' : 'unverified',
      live: liveData.factCount !== null,
      pulsing: false,
      href: '/facts',
    },
    {
      name: 'notebook',
      role: liveData.noteCount !== null ? `${liveData.noteCount.toLocaleString()} notes indexed` : 'Vault state unavailable',
      state: liveData.noteCount !== null ? 'connected' : 'unverified',
      live: liveData.noteCount !== null,
      pulsing: false,
      href: '/notebook',
    },
    {
      name: 'agents',
      role: `${liveData.configuredAgents} configured · ${liveData.runningAgents} running`,
      state: isRunning ? 'active' : liveData.configuredAgents > 0 ? 'standby' : '0 configured',
      live: liveData.configuredAgents > 0,
      pulsing: isRunning,
      href: '/agents',
    },
  ]

  return (
    <div className="hub-card">
      <div className="hub-card-head">
        <span className="hub-card-title">
          <Terminal size={14} className="text-[var(--accent)]" />
          {title}
        </span>
        <span className="font-mono text-[11px] text-[var(--muted)]">
          {isRunning ? `${liveData.runningAgents} active` : 'Idle · Measured reads'}
        </span>
      </div>
      <div className="p-4 font-mono text-xs">
        <div className="flex justify-center">
          <div className="rounded-lg border border-[color:color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)] px-4 py-2 text-center">
            <div className="font-semibold text-[var(--text)]">Central Hub · {liveData.systemStatus}</div>
            <div className="text-[10px] text-[var(--accent)]">{liveData.systemDetail}</div>
          </div>
        </div>

        <div className="my-2 flex justify-center">
          <div className="h-4 w-px border-l border-dashed border-[var(--border-strong)]" />
        </div>

        <div className="hub-team-grid">
          {nodes.map((node) => (
            <Link
              key={node.name}
              href={node.href}
              className={`block rounded-lg border p-2.5 no-underline transition-all duration-300 ${
                node.pulsing
                  ? 'border-[var(--accent)] bg-[var(--raised)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--border-strong)]'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="truncate font-semibold text-[var(--text)]">{node.name}</span>
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    node.pulsing
                      ? 'bg-[var(--live)] animate-pulse'
                      : node.live
                        ? 'bg-[var(--live)]'
                        : 'bg-[var(--muted)]'
                  }`}
                />
              </div>
              <div className="mt-1 truncate text-[10px] text-[var(--muted)]">{node.role}</div>
              <div
                className={`mt-1.5 inline-block rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px] ${
                  node.live ? 'text-[var(--accent)]' : 'text-[var(--muted)]'
                }`}
              >
                {node.state}
              </div>
            </Link>
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[10.5px] text-[var(--muted)]">
          <span>External harnesses &amp; host probes:</span>
          <div className="flex items-center gap-3">
            <Link href="/systems" className="text-[var(--accent)] no-underline hover:underline">
              Host probes (/systems)
            </Link>
            <Link href="/connect" className="text-[var(--accent)] no-underline hover:underline">
              Harnesses (/connect)
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}

/* Verified Stamp — derived strictly from measured liveData telemetry */
function VerifiedStampWidget({ title, liveData }: { title: string; liveData: TinkerLiveData }) {
  const loopsBundled = liveData.loopSource === 'bundled'
  const loopsLive = !loopsBundled && liveData.loopCount > 0
  const checks = [
    {
      name: 'loop-engine graphs',
      detail: loopsBundled
        ? `${liveData.loopCount} bundled (live read unavailable)`
        : liveData.loopCount > 0
          ? `${liveData.loopCount} live graphs`
          : '0 graphs',
      ok: loopsLive,
    },
    {
      name: 'facts-db telemetry',
      detail: liveData.factCount !== null ? `${liveData.factCount.toLocaleString()} facts` : 'unavailable',
      ok: liveData.factCount !== null,
    },
    {
      name: 'notebook vault',
      detail: liveData.noteCount !== null ? `${liveData.noteCount.toLocaleString()} notes` : 'unavailable',
      ok: liveData.noteCount !== null,
    },
    {
      name: 'agents configured',
      detail: liveData.configuredAgents > 0 ? `${liveData.configuredAgents} configured` : '0 configured',
      ok: liveData.configuredAgents > 0,
    },
  ]
  const passed = checks.filter((c) => c.ok).length
  const badgeLabel = passed === checks.length ? 'VERIFIED' : passed > 0 ? `${passed}/${checks.length} LIVE` : 'UNVERIFIED'
  const badgeTone =
    passed === checks.length
      ? 'border-[color:color-mix(in_srgb,var(--accent)_50%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]'
      : passed > 0
        ? 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--warn)]'
        : 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--muted)]'

  return (
    <div className="hub-card">
      <div className="hub-card-head">
        <span className="hub-card-title">
          <ShieldCheck size={14} className="text-[var(--accent)]" />
          {title}
        </span>
        <span className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wider ${badgeTone}`}>
          {badgeLabel}
        </span>
      </div>
      <div className="flex flex-col gap-2.5 p-4">
        {checks.map((c) => {
          const pct = c.ok ? 100 : 0
          const status = c.ok ? 'pass' : 'unverified'
          return (
            <div key={c.name} className="flex items-center gap-3 text-xs">
              {c.ok ? (
                <CheckCircle2 size={13} className="shrink-0 text-[var(--accent)]" />
              ) : (
                <Minus size={13} className="shrink-0 text-[var(--muted)]" />
              )}
              <span className="w-36 shrink-0 truncate text-[var(--text)] sm:w-44" title={c.detail}>
                {c.name}
              </span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                <div
                  className={`h-full rounded-full ${c.ok ? 'bg-[var(--accent)]' : 'bg-[var(--muted)]'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className={`font-mono text-[10px] uppercase ${c.ok ? 'text-[var(--accent)]' : 'text-[var(--muted)]'}`}>
                {status}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/* Escalation Meter */
function EscalationMeterWidget({ title }: { title: string }) {
  const lanes = [
    { name: 'Deterministic Code / Scripts', route: 'LOCAL CODE' },
    { name: 'Schema / CI / Org Check', route: 'LOCAL CODE' },
    { name: 'Architecture & Code Build', route: 'BUILDER' },
    { name: 'Final Security / Diff Audit', route: 'ESCALATE · VERIFIER' },
  ]
  return (
    <div className="hub-card">
      <div className="hub-card-head">
        <span className="hub-card-title">
          <Activity size={14} className="text-[var(--accent)]" />
          {title}
        </span>
        <span className="font-mono text-[11px] text-[var(--muted)]">Unmeasured</span>
      </div>
      <div className="flex flex-col gap-2.5 p-4">
        {lanes.map((lane) => (
          <div key={lane.name} className="flex items-center justify-between text-[11.5px]">
            <span className="text-[var(--text)]">{lane.name}</span>
            <span className="font-mono text-[10px] text-[var(--muted)]">
              {lane.route} · Unmeasured
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function SlicerWidget({ label, filterKey, optionsCsv }: { label: string; filterKey: string; optionsCsv: string }) {
  const { filters, toggleFilter, clearFilterKey, clearFilters } = useHubWorkspace()
  const options = useMemo(
    () =>
      optionsCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    [optionsCsv],
  )
  const selectedValues = normalizeFilterValues(filters[filterKey])
  const isKeyActive = selectedValues.length > 0
  const otherKeysActive = Object.entries(filters).some(
    ([k, v]) => k !== filterKey && normalizeFilterValues(v).length > 0,
  )

  return (
    <div className="hub-card flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted)]">
          <Filter size={13} className="text-[var(--accent)]" />
          {label}
          {selectedValues.length > 1 && <span className="hub-count-badge">{selectedValues.length}</span>}
        </span>
        <div
          className="flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0"
          role="group"
          aria-label={`${label} multi-select filter`}
        >
          {options.map((opt) => {
            const selected = isSlicerOptionSelected(filters[filterKey], opt)
            return (
              <button
                key={opt}
                type="button"
                aria-pressed={selected}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleFilter(filterKey, opt)
                }}
                className={`hub-pill-btn shrink-0 whitespace-nowrap ${selected ? 'active' : ''}`}
              >
                {opt}
              </button>
            )
          })}
          {isKeyActive && (
            <button
              type="button"
              data-testid={`slicer-clear-${filterKey}`}
              aria-label={`Clear ${label} filter`}
              onClick={(e) => {
                e.stopPropagation()
                clearFilterKey(filterKey)
              }}
              className="hub-chip-btn shrink-0"
            >
              <X size={11} /> Clear
            </button>
          )}
        </div>
      </div>
      {otherKeysActive && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            clearFilters()
          }}
          className="hub-chip-btn"
        >
          <Eraser size={12} /> Reset all
        </button>
      )}
    </div>
  )
}

const DATA_TABLE_COLUMNS: Array<{ key: DataTableSortKey; label: string; headerClass: string }> = [
  { key: 'name', label: 'Name', headerClass: 'min-w-[140px]' },
  { key: 'col2', label: 'Type', headerClass: 'min-w-[96px]' },
  { key: 'status', label: 'Status', headerClass: 'min-w-[96px]' },
  { key: 'detail', label: 'Details', headerClass: 'min-w-[200px]' },
]

function DataTableWidget({
  title,
  source,
  showSearch,
  liveData,
}: {
  title: string
  source: string
  showSearch: string
  liveData: TinkerLiveData
}) {
  const { filters } = useHubWorkspace()
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<DataTableSortState>({ key: 'name', dir: 'asc' })

  const rows = useMemo(() => {
    const base =
      source === 'agents'
        ? liveData.agents.map((a) => ({ name: a.name, col2: 'Agent', status: a.status, detail: a.role, href: '/agents' }))
        : source === 'runs'
          ? liveData.recentRuns.map((r) => ({ name: r.graph, col2: 'Loop Run', status: r.status, detail: r.updatedAt, href: `/runs/${r.id}` }))
          : liveData.infraNodes.map((n) => ({ name: n.name, col2: n.kind, status: n.status, detail: n.detail, href: n.href }))

    const trimmedQuery = query.trim().toLowerCase()
    const filtered = base.filter((row) => {
      const hay = `${row.name} ${row.col2} ${row.status} ${row.detail}`
      return matchesHubFilters(hay, filters) && (!trimmedQuery || hay.toLowerCase().includes(trimmedQuery))
    })
    return sortDataTableRows(filtered, sort.key, sort.dir)
  }, [liveData, source, filters, query, sort])

  const handleExportCsv = () => {
    const csv = exportDataTableToCsv(rows)
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    triggerBlobDownload(blob, `${slugifyFilename(title, 'table')}.csv`)
  }

  return (
    <div className="hub-card overflow-hidden">
      <div className="hub-card-head flex-wrap gap-2">
        <span className="hub-card-title">
          <Table2 size={14} className="text-[var(--accent)]" />
          {title}
          <span className="hub-count-badge">{rows.length}</span>
        </span>
        <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
          {showSearch === 'yes' && (
            <div className="flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1">
              <Search size={12} className="text-[var(--muted)]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter…"
                aria-label={`Filter ${title}`}
                className="w-28 border-0 bg-transparent text-xs text-[var(--text)] outline-none placeholder:text-[var(--muted)] sm:w-32"
              />
            </div>
          )}
          <button
            type="button"
            title="Export CSV"
            aria-label={`Export ${title} CSV`}
            onClick={handleExportCsv}
            className="hub-chip-btn shrink-0"
          >
            <Download size={12} /> CSV
          </button>
        </div>
      </div>

      <div className="hub-table-scroll overflow-x-auto">
        <table className="hub-data-table w-full min-w-[560px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
              {DATA_TABLE_COLUMNS.map((col) => {
                const isActive = sort.key === col.key
                const ariaSort = isActive ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'
                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={ariaSort}
                    className={`${col.headerClass} px-3.5 py-2 font-medium`}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setSort((prev) => nextSortState(prev, col.key))
                      }}
                      className="hub-table-sort-btn"
                    >
                      <span>{col.label}</span>
                      {isActive ? (
                        <span aria-hidden="true" className="text-[var(--accent)]">
                          {sort.dir === 'asc' ? '↑' : '↓'}
                        </span>
                      ) : (
                        <ArrowUpDown size={11} aria-hidden="true" className="opacity-45" />
                      )}
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-5 text-center text-[var(--muted)]">
                  No matching rows for the current filter.
                </td>
              </tr>
            ) : (
              rows.map((r, i) => (
                <tr key={`${r.name}-${i}`} className="transition-colors hover:bg-[var(--surface-subtle)]">
                  <td className="min-w-[140px] whitespace-nowrap px-3.5 py-2.5 font-medium">
                    <Link href={r.href} className="text-[var(--text)] no-underline hover:text-[var(--accent)]">
                      {r.name}
                    </Link>
                  </td>
                  <td className="min-w-[96px] whitespace-nowrap px-3.5 py-2.5 text-[var(--muted)]">{r.col2}</td>
                  <td className="min-w-[96px] whitespace-nowrap px-3.5 py-2.5">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text)]">
                      <span className={`h-1.5 w-1.5 rounded-full ${r.status === 'online' ? 'bg-[var(--live)]' : r.status === 'live' || r.status === 'running' ? 'bg-[var(--accent)]' : 'bg-[var(--muted)]'}`} />
                      {r.status}
                    </span>
                  </td>
                  <td className="min-w-[200px] px-3.5 py-2.5 text-[var(--muted)]">{r.detail}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** The typed series old workspaces shipped with. It was never measured, so it is read as "no series". */
const LEGACY_FAKE_SERIES = 'c1:14, VPS:7, Proxmox:5, Edge:3'
const normalizeSeries = (csv: string) => csv.trim().replace(/\s*([,:])\s*/g, '$1')

function MetricChartWidget({ title: rawTitle, chartType, seriesCsv: rawCsv, liveData }: { title: string; chartType: string; seriesCsv: string; liveData: TinkerLiveData }) {
  const { filters } = useHubWorkspace()
  const active = useMemo(() => hasActiveFilters(filters), [filters])

  const isLegacy = normalizeSeries(rawCsv) === normalizeSeries(LEGACY_FAKE_SERIES)
  const fromRuns = !rawCsv.trim() || isLegacy
  const title = isLegacy && rawTitle === 'Active Services by Platform' ? 'Recent Runs by Status' : rawTitle
  const seriesCsv = useMemo(() => {
    if (!fromRuns) return rawCsv
    const counts = new Map<string, number>()
    for (const run of liveData.recentRuns) {
      const key = run.status.replace(/[,:]/g, ' ')
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return [...counts].map(([label, n]) => `${label}:${n}`).join(',')
  }, [fromRuns, rawCsv, liveData.recentRuns])

  const items = useMemo(() => {
    const parsed = seriesCsv
      .split(',')
      .map((pair) => {
        const [label, rawVal] = pair.split(':').map((x) => x.trim())
        if (!label) return null
        return { label, value: Math.max(0, Number(rawVal) || 0) }
      })
      .filter((x): x is { label: string; value: number } => x !== null)
    if (!active) return parsed
    return parsed.filter((item) => matchesHubFilters(item.label, filters))
  }, [seriesCsv, active, filters])

  const max = Math.max(...items.map((x) => x.value), 1)

  return (
    <div className="hub-card">
      <div className="hub-card-head">
        <span className="hub-card-title">
          <BarChart3 size={14} className="text-[var(--accent)]" />
          {title}
        </span>
        <span className="text-[11px] text-[var(--muted)]">{fromRuns ? 'From recent runs' : 'Typed values'}</span>
      </div>
      <div className="p-4">
        {items.length === 0 ? (
          <div className="text-xs text-[var(--muted)]">
            {active ? (
              'No series match active slicer filters.'
            ) : (
              <>
                Waiting for live probe. No recent runs.{' '}
                <Link href="/connect/systems" className="text-[var(--accent)]">Connect a system</Link>
              </>
            )}
          </div>
        ) : chartType === 'progress' ? (
          <div className="flex flex-col gap-3">
            {items.map((item) => (
              <div key={item.label} className="flex flex-col gap-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[var(--text)]">{item.label}</span>
                  <span className="font-mono text-[var(--muted)]">{item.value}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                  <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.round((item.value / max) * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex h-36 items-end gap-3">
            {items.map((item) => (
              <div key={item.label} className="flex flex-1 flex-col items-center gap-1.5">
                <span className="font-mono text-[11px] text-[var(--text)]">{item.value}</span>
                <div className="flex h-24 w-full items-end rounded-md bg-[var(--bg-subtle)] p-1">
                  <div
                    className="w-full rounded bg-[var(--accent)] transition-all duration-300"
                    style={{ height: `${Math.max(8, Math.round((item.value / max) * 100))}%` }}
                  />
                </div>
                <span className="truncate text-[11px] text-[var(--muted)]">{item.label}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function LiveStageWidget({ title, agentName }: { title: string; agentName: string }) {
  const workers = useHarnessWorkers(true)
  const status = computeLiveStatus(workers)
  return (
    <div className="hub-card overflow-hidden">
      <div className="hub-card-head">
        <span className="hub-card-title">
          <span className={`h-2 w-2 rounded-full ${connected(status) ? 'bg-[var(--live)]' : 'bg-[var(--muted)]'}`} />
          {title}
          {agentName && <span className="hub-count-badge">{agentName}</span>}
        </span>
        <span className="font-mono text-[11px] text-[var(--muted)]" data-testid="live-stage-status">{status.label}</span>
      </div>
      <div className="flex flex-col gap-2 p-4 text-xs text-[var(--muted)]">
        {workers && workers.workers.length > 0 ? (
          <WorkerList workers={workers.workers} />
        ) : (
          <div>{workers === undefined ? 'Waiting for live probe…' : 'Not connected. No worker has reported.'}</div>
        )}
        <div className="flex flex-wrap gap-3">
          <Link href="/connect/systems" className="text-[var(--accent)] no-underline hover:underline">Connect an Agent</Link>
          <Link href="/screens" className="text-[var(--accent)] no-underline hover:underline">Open Live Screens</Link>
        </div>
      </div>
    </div>
  )
}

function ColumnBlockPicker({
  colIndex,
  onPick,
}: {
  colIndex: number
  onPick: (type: HubBlockType) => void
}) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const blocks = useMemo(() => getColumnAddableBlocks(), [])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={containerRef} className="relative" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="hub-slot-add"
      >
        <Plus size={12} /> Add widget to Col {colIndex + 1}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={`Choose widget for column ${colIndex + 1}`}
          data-testid={`col-block-picker-${colIndex}`}
          className="hub-col-picker"
        >
          <div className="mb-1 flex items-center justify-between border-b border-[var(--border-subtle)] px-2 pb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--muted)]">
            <span>Add to Col {colIndex + 1}</span>
            <button
              type="button"
              aria-label="Close widget picker"
              onClick={() => setOpen(false)}
              className="hub-icon-btn"
            >
              <X size={11} />
            </button>
          </div>
          <div className="flex max-h-60 flex-col gap-0.5 overflow-y-auto">
            {blocks.map((entry) => (
              <button
                key={entry.type}
                type="button"
                role="menuitem"
                onClick={() => {
                  onPick(entry.type)
                  setOpen(false)
                }}
                className="hub-col-picker-item"
              >
                <span className="truncate font-medium text-[var(--text)]">{entry.label}</span>
                <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">{entry.category}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function HubBlockRenderer({
  block,
  liveData,
  edit,
  parentId = null,
  colIndex = null,
  blockIndex = 0,
}: {
  block: HubBlock
  liveData: TinkerLiveData
  edit?: BlockEditCallbacks
  parentId?: string | null
  colIndex?: number | null
  blockIndex?: number
}) {
  const { filters } = useHubWorkspace()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const p = block.props
  const isSelected = edit?.selectedId === block.id

  const wrap = (node: React.ReactNode) => {
    if (!edit) return node
    const isBefore =
      edit.dropIndicator?.kind === 'edge' &&
      edit.dropIndicator.blockId === block.id &&
      edit.dropIndicator.place === 'before'
    const isAfter =
      edit.dropIndicator?.kind === 'edge' &&
      edit.dropIndicator.blockId === block.id &&
      edit.dropIndicator.place === 'after'
    const isDraggingThis = edit.activeDrag?.kind === 'block' && edit.activeDrag.blockId === block.id

    const resolveEdgePlace = (clientY: number, el: HTMLElement): 'before' | 'after' => {
      const rect = el.getBoundingClientRect()
      return clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    }

    return (
      <div
        ref={wrapperRef}
        data-studio-block-id={block.id}
        data-studio-parent-id={parentId ?? ''}
        data-studio-col-index={colIndex !== null ? String(colIndex) : ''}
        data-studio-block-index={String(blockIndex)}
        onClick={(e) => {
          e.stopPropagation()
          edit.onSelect(block.id)
        }}
        onDragOver={(e) => {
          if (!edit.onDropAtTarget || !hasStudioDragType(e.dataTransfer, edit.activeDrag)) return
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = edit.activeDrag?.kind === 'palette' ? 'copy' : 'move'
          const place = resolveEdgePlace(e.clientY, e.currentTarget)
          const targetIndex = place === 'before' ? blockIndex : blockIndex + 1
          edit.onHoverTarget?.({
            kind: 'edge',
            blockId: block.id,
            place,
            parentId,
            colIndex,
            targetIndex,
          })
        }}
        onDrop={(e) => {
          if (!edit.onDropAtTarget) return
          const payload = parseStudioDragPayload(e.dataTransfer, edit.activeDrag)
          if (!payload) return
          e.preventDefault()
          e.stopPropagation()
          const place = resolveEdgePlace(e.clientY, e.currentTarget)
          const targetIndex = place === 'before' ? blockIndex : blockIndex + 1
          edit.onDropAtTarget(payload, parentId, colIndex, targetIndex)
          edit.onDragEnd?.()
        }}
        className={`hub-edit-block ${isSelected ? 'selected' : ''} ${isDraggingThis ? 'opacity-50' : ''}`}
      >
        {isBefore && (
          <div
            data-testid={`drop-indicator-before-${block.id}`}
            aria-hidden="true"
            style={{ height: '3px', background: 'var(--accent)', borderRadius: '999px' }}
            className="pointer-events-none mb-1.5 w-full"
          />
        )}

        <div
          role="button"
          tabIndex={0}
          draggable
          data-studio-drag-handle={block.id}
          title={`Drag ${block.type} widget`}
          aria-label={`Drag ${block.type} widget (or use ArrowUp and ArrowDown to reorder)`}
          onClick={(e) => {
            e.stopPropagation()
            edit.onSelect(block.id)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              e.stopPropagation()
              edit.onMove(block.id, -1)
            } else if (e.key === 'ArrowDown') {
              e.preventDefault()
              e.stopPropagation()
              edit.onMove(block.id, 1)
            } else if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              e.stopPropagation()
              edit.onSelect(block.id)
            }
          }}
          onPointerDown={(e) => {
            if (e.pointerType !== 'touch') return
            edit.onTouchDragStart?.({ kind: 'block', blockId: block.id }, e)
          }}
          onDragStart={(e) => {
            e.stopPropagation()
            const payload: StudioDragPayload = { kind: 'block', blockId: block.id }
            const serialized = JSON.stringify(payload)
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData(STUDIO_BLOCK_DRAG_MIME, serialized)
            e.dataTransfer.setData('text/plain', serialized)
            if (wrapperRef.current && typeof e.dataTransfer.setDragImage === 'function') {
              e.dataTransfer.setDragImage(wrapperRef.current, 24, 16)
            }
            edit.onDragStartBlock?.(block.id)
          }}
          onDragEnd={(e) => {
            e.stopPropagation()
            edit.onDragEnd?.()
          }}
          style={{ position: 'absolute', top: '-11px', left: '8px', zIndex: 10 }}
          className="inline-flex cursor-grab items-center gap-0.5 rounded-md border border-[var(--border-strong)] bg-[var(--raised)] px-1 py-0.5 text-[var(--muted)] hover:text-[var(--accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] active:cursor-grabbing"
        >
          <GripVertical size={12} aria-hidden="true" />
        </div>

        <div className="hub-edit-chrome" onClick={(e) => e.stopPropagation()}>
          <span className="hub-edit-tag">{block.type}</span>
          <button
            type="button"
            title="Move up"
            aria-label={`Move ${block.type} block up`}
            onClick={() => edit.onMove(block.id, -1)}
            className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            <ArrowUp size={12} />
          </button>
          <button
            type="button"
            title="Move down"
            aria-label={`Move ${block.type} block down`}
            onClick={() => edit.onMove(block.id, 1)}
            className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            <ArrowDown size={12} />
          </button>
          <button
            type="button"
            title="Duplicate"
            aria-label={`Duplicate ${block.type} block`}
            onClick={() => edit.onDuplicate(block.id)}
            className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            <Copy size={12} />
          </button>
          <button
            type="button"
            title="Delete"
            aria-label={`Delete ${block.type} block`}
            className="danger focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            onClick={() => edit.onDelete(block.id)}
          >
            <Trash2 size={12} />
          </button>
        </div>
        {node}

        {isAfter && (
          <div
            data-testid={`drop-indicator-after-${block.id}`}
            aria-hidden="true"
            style={{ height: '3px', background: 'var(--accent)', borderRadius: '999px' }}
            className="pointer-events-none mt-1.5 w-full"
          />
        )}
      </div>
    )
  }

  switch (block.type) {
    case 'PageHeader':
      return wrap(
        <div
          style={{
            display: 'flex',
            width: '100%',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
            borderBottom: '1px solid var(--border)',
            paddingBottom: '14px',
          }}
        >
          <div style={{ textAlign: 'left' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text)' }}>
                {String(p.title || 'Page')}
              </h1>
              {p.badge && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--live)]" />
                  {String(p.badge)}
                </span>
              )}
            </div>
            {p.subtitle && <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--muted)' }}>{String(p.subtitle)}</p>}
          </div>
          {p.ctaLabel && (
            <Link href={String(p.ctaHref || '/')} className="hub-btn-primary no-underline">
              {String(p.ctaLabel)}
            </Link>
          )}
        </div>,
      )

    case 'Divider':
      return wrap(
        <div className="flex items-center gap-3 py-1">
          {p.label ? (
            <>
              <span className="text-[11px] font-semibold uppercase tracking-widest text-[var(--muted)]">{String(p.label)}</span>
              <div className="h-px flex-1 bg-[var(--border)]" />
            </>
          ) : (
            <div className="h-px flex-1 bg-[var(--border)]" />
          )}
        </div>,
      )

    case 'Columns': {
      const count = Math.min(4, Math.max(2, Number(p.columns) || 2))
      const gapPx = p.gap === 'sm' ? 10 : p.gap === 'lg' ? 22 : 16
      const cols = block.slots || Array.from({ length: count }, () => [])
      return wrap(
        <div
          className={`hub-puck-cols ${
            count === 4
              ? 'grid-cols-2 lg:grid-cols-4'
              : count === 3
                ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
                : 'grid-cols-1 lg:grid-cols-2'
          }`}
          data-cols={count}
          style={{ '--col-gap': `${gapPx}px` } as React.CSSProperties}
        >
          {Array.from({ length: count }).map((_, colIdx) => {
            const colBlocks = cols[colIdx] || []
            const isSlotTarget =
              Boolean(edit) &&
              edit?.dropIndicator?.kind === 'slot' &&
              edit.dropIndicator.parentId === block.id &&
              edit.dropIndicator.colIndex === colIdx
            return (
              <div
                key={colIdx}
                data-studio-column-slot={`${block.id}:${colIdx}`}
                data-studio-column-parent={block.id}
                data-studio-column-idx={String(colIdx)}
                data-studio-column-len={String(colBlocks.length)}
                onDragOver={
                  edit
                    ? (e) => {
                        if (!edit.onDropAtTarget || !hasStudioDragType(e.dataTransfer, edit.activeDrag)) return
                        if (edit.activeDrag?.kind === 'block' && edit.activeDrag.blockId === block.id) return
                        e.preventDefault()
                        e.stopPropagation()
                        e.dataTransfer.dropEffect = edit.activeDrag?.kind === 'palette' ? 'copy' : 'move'
                        edit.onHoverTarget?.({
                          kind: 'slot',
                          parentId: block.id,
                          colIndex: colIdx,
                          targetIndex: colBlocks.length,
                        })
                      }
                    : undefined
                }
                onDrop={
                  edit
                    ? (e) => {
                        if (!edit.onDropAtTarget) return
                        const payload = parseStudioDragPayload(e.dataTransfer, edit.activeDrag)
                        if (!payload) return
                        e.preventDefault()
                        e.stopPropagation()
                        edit.onDropAtTarget(payload, block.id, colIdx, colBlocks.length)
                        edit.onDragEnd?.()
                      }
                    : undefined
                }
                className={`flex min-w-0 flex-col gap-3.5 transition-colors ${
                  edit
                    ? isSlotTarget
                      ? 'rounded-lg border border-dashed border-[var(--accent)] bg-[var(--accent-soft)] p-2'
                      : 'rounded-lg border border-dashed border-[var(--border)] p-2'
                    : ''
                }`}
              >
                {colBlocks.map((child, childIdx) => (
                  <HubBlockRenderer
                    key={child.id}
                    block={child}
                    liveData={liveData}
                    edit={edit}
                    parentId={block.id}
                    colIndex={colIdx}
                    blockIndex={childIdx}
                  />
                ))}
                {isSlotTarget && (
                  <div
                    data-testid={`drop-indicator-slot-${block.id}-${colIdx}`}
                    aria-hidden="true"
                    style={{ height: '3px', background: 'var(--accent)', borderRadius: '999px' }}
                    className="pointer-events-none w-full"
                  />
                )}
                {edit && (
                  <ColumnBlockPicker
                    colIndex={colIdx}
                    onPick={(type) => edit.onAddInColumn(block.id, colIdx, type)}
                  />
                )}
              </div>
            )
          })}
        </div>,
      )
    }

    case 'KpiStat': {
      const binding = String(p.binding || 'custom')
      const hasOnlineWorkers = (liveData.onlineWorkers ?? 0) > 0
      const val =
        binding === 'runningAgents'
          ? String(hasOnlineWorkers ? liveData.onlineWorkers : liveData.runningAgents)
          : binding === 'openTasks'
            ? String(liveData.openTasks)
            : binding === 'chatThreads'
              ? String(liveData.chatThreads)
              : binding === 'systemStatus'
                ? liveData.systemStatus
                : binding === 'noteCount'
                  ? liveData.noteCount !== null
                    ? liveData.noteCount.toLocaleString()
                    : '—'
                  : binding === 'loopCount'
                    ? String(liveData.loopCount)
                    : String(p.customValue || 'Not measured')

      const sub =
        String(p.subtitle || '') ||
        (binding === 'runningAgents'
          ? hasOnlineWorkers
            ? `workers online · ${liveData.configuredAgents} configured`
            : `${liveData.configuredAgents} configured`
          : binding === 'openTasks'
            ? `${liveData.recentRuns.length} recent runs`
            : binding === 'systemStatus'
              ? liveData.systemDetail
              : binding === 'noteCount'
                ? 'Obsidian vault'
                : '')

      const Icon =
        binding === 'runningAgents'
          ? Bot
          : binding === 'openTasks'
            ? ListChecks
            : binding === 'chatThreads'
              ? MessageSquare
              : binding === 'systemStatus'
                ? Activity
                : Layers

      const isMinimal = p.style === 'minimal'
      return wrap(
        <Link
          href={String(p.href || '/')}
          data-kpi="tile"
          className={`group flex min-w-0 flex-col justify-between gap-1.5 no-underline transition-colors sm:gap-2 ${
            isMinimal
              ? 'rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2.5 hover:bg-[var(--surface)] sm:border-0 sm:bg-transparent sm:px-2 sm:py-2.5'
              : 'hub-card p-3 hover:border-[var(--border-strong)] hover:bg-[var(--raised)] sm:p-4'
          }`}
        >
          <div className="flex items-center justify-between gap-1.5 text-[11.5px] text-[var(--muted)] sm:text-xs">
            <span className="truncate font-medium">{String(p.label || 'Metric')}</span>
            <Icon size={14} className="shrink-0 opacity-70 group-hover:text-[var(--accent)]" />
          </div>
          <div className="hub-kpi-valrow">
            <span className="text-xl font-semibold tracking-tight text-[var(--text)] sm:text-2xl">{val}</span>
            {sub && <span data-kpi-subtitle="" className="truncate text-[11px] text-[var(--muted)] sm:text-[11.5px]">{sub}</span>}
          </div>
        </Link>,
      )
    }

    case 'SlicerBar':
      return wrap(
        <SlicerWidget
          label={String(p.label || 'Filter')}
          filterKey={String(p.filterKey || 'env')}
          optionsCsv={String(p.optionsCsv || 'All, c1, VPS, Proxmox, Edge')}
        />,
      )

    case 'DataTable':
      return wrap(
        <DataTableWidget
          title={String(p.title || 'Inventory')}
          source={String(p.source || 'infra')}
          showSearch={String(p.showSearch || 'yes')}
          liveData={liveData}
        />,
      )

    case 'MetricChart':
      return wrap(
        <MetricChartWidget
          title={String(p.title || 'Metrics')}
          chartType={String(p.chartType || 'bars')}
          seriesCsv={String(p.seriesCsv || '')}
          liveData={liveData}
        />,
      )

    case 'NightShiftGrid':
      return wrap(
        <NightShiftGridWidget
          title={String(p.title || 'Night-Shift Grid')}
          subtitle={String(p.subtitle || '')}
          liveData={liveData}
        />,
      )

    case 'AgentTeamTree':
      return wrap(<AgentTeamTreeWidget title={String(p.title || 'Agent Team Topology')} liveData={liveData} />)

    case 'VerifiedStamp':
      return wrap(<VerifiedStampWidget title={String(p.title || 'Done Gate & Proof Checks')} liveData={liveData} />)

    case 'EscalationMeter':
      return wrap(<EscalationMeterWidget title={String(p.title || 'Model Routing & Escalation')} />)

    case 'LiveAgentStage':
      return wrap(<LiveStageWidget title={String(p.title || 'Agent Watch')} agentName={p.agentName === 'agent-box-1' ? '' : String(p.agentName || '')} />)

    case 'AgentRoster':
      return wrap(
        <div className="hub-card">
          <div className="hub-card-head">
            <span className="hub-card-title">
              <Bot size={14} className="text-[var(--accent)]" />
              {String(p.title || 'Agents & Harnesses')}
              <span className="hub-count-badge">{liveData.agents.length}</span>
            </span>
            <Link href="/agents" className="text-xs font-medium text-[var(--accent)] no-underline hover:underline">
              View all
            </Link>
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {liveData.agents.length === 0 ? (
              <div className="px-4 py-5 text-xs text-[var(--muted)]" data-testid="agent-roster-empty">
                No configured agents reported yet. Inspect or create agent profiles on{' '}
                <Link href="/agents" className="text-[var(--accent)] no-underline hover:underline">
                  /agents
                </Link>
                .
              </div>
            ) : (
              liveData.agents.map((a) => (
                <div key={a.id} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--surface-subtle)]">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${a.status === 'running' || a.status === 'online' ? 'bg-[var(--live)]' : 'bg-[var(--muted)] opacity-60'}`} />
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-[var(--text)]">{a.name}</div>
                      <div className="truncate text-xs text-[var(--muted)]">{a.role}</div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--muted)]">
                      {a.status}
                    </span>
                    <Link href={a.harnessWorker ? '/connect/harnesses?view=workers' : `/chat?agent=${encodeURIComponent(a.id)}`} className="hub-chip-btn no-underline">
                      Watch <ArrowUpRight size={11} />
                    </Link>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>,
      )

    case 'InfraPulse': {
      const nodes = liveData.infraNodes.filter((n) =>
        matchesHubFilters(`${n.name} ${n.kind} ${n.status} ${n.detail}`, filters),
      )
      return wrap(
        <div className="hub-card">
          <div className="hub-card-head">
            <span className="hub-card-title">
              <Server size={14} className="text-[var(--accent)]" />
              {String(p.title || 'Infrastructure')}
            </span>
            <Link href="/systems" className="text-xs font-medium text-[var(--accent)] no-underline hover:underline">
              Manage
            </Link>
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {nodes.length === 0 ? (
              <div className="px-4 py-5 text-xs text-[var(--muted)]">
                No infrastructure nodes match the active filter.
              </div>
            ) : (
              nodes.map((node) => {
                const dotClass =
                  node.status === 'live'
                    ? 'bg-[var(--accent)]'
                    : node.status === 'standby'
                      ? 'bg-[var(--warn)]'
                      : 'bg-[var(--muted)]'
                const statusBadgeClass =
                  node.status === 'live'
                    ? 'border-[color:color-mix(in_srgb,var(--accent)_40%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : node.status === 'standby'
                      ? 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--warn)]'
                      : 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--muted)]'
                return (
                  <Link
                    key={node.name}
                    href={node.href}
                    className="flex items-center justify-between gap-3 px-4 py-3 no-underline hover:bg-[var(--surface-subtle)]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-[var(--text)]">{node.name}</div>
                        <div className="truncate text-xs text-[var(--muted)]">{node.detail}</div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        data-infra-status={node.status}
                        className={`rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase ${statusBadgeClass}`}
                      >
                        {node.status}
                      </span>
                      <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--muted)]">
                        {node.kind}
                      </span>
                    </div>
                  </Link>
                )
              })
            )}
          </div>
        </div>,
      )
    }

    case 'AgentProfileBuilder':
      return wrap(<AgentSheetForge compact />)

    case 'DrawingCanvas':
      return wrap(
        <DrawingPadWidget
          title={String(p.title || 'Architecture Sketchpad')}
          height={Number(p.height) || 260}
          padId={block.id}
        />,
      )

    case 'MarkdownNote': {
      const tone = String(p.tone || 'neutral')
      const borderColor =
        tone === 'info'
          ? 'var(--info)'
          : tone === 'success'
            ? 'var(--accent)'
            : tone === 'warn'
              ? 'var(--warn)'
              : 'var(--border)'
      return wrap(
        <div className="hub-card p-4" style={{ borderLeft: `3px solid ${borderColor}` }}>
          <div className="text-sm font-semibold text-[var(--text)]">{String(p.title || 'Note')}</div>
          <p className="mb-0 mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-[var(--muted)]">{String(p.body || '')}</p>
        </div>,
      )
    }

    case 'OpsBrief':
      return wrap(<OpsBriefWidget title={String(p.title || 'Ops Brief')} />)

    case 'Speedrun':
      return wrap(<SpeedrunWidget title={String(p.title || 'Work Progress')} />)

    case 'TechTree':
      return wrap(<TechTreeWidget title={String(p.title || 'Milestones')} />)

    case 'NowStrip':
      return wrap(<NowStripWidget />)

    case 'TasteConstraintDeck':
      return wrap(<TasteConstraintDeckWidget />)

    case 'DecisionCards':
      return wrap(<DecisionCardsWidget />)

    case 'SubagentChat':
      return wrap(<SubagentChatWidget title={String(p.title || 'Subagent Chat')} />)

    case 'ScreensWall':
      return wrap(<ScreensWallWidget title={String(p.title || 'Screens Wall')} />)

    case 'LiveGraphReplay':
    case 'AgentGraphReplay':
      return wrap(<LiveGraphReplayWidget title={String(p.title || 'Live Graph Execution & Replay')} />)

    case 'AckInbox':
      return wrap(<AckInboxWidget title={String(p.title || 'Needs Your Ack')} />)

    case 'Dictionary':
      return wrap(<DictionaryWidget title={String(p.title || 'Dictionary')} />)

    case 'TrustLedger':
      return wrap(<TrustLedgerCard title={String(p.title || 'Trust Ledger')} compact />)

    case 'hub-brain':
      return wrap(<HubBrainWidget title={String(p.title || 'Hub-Brain Recall & Radar')} />)

    case 'x-signal-radar':
      return wrap(<XSignalRadarWidget title={String(p.title || 'X Signal Radar')} />)

    case 'agent-trace-timeline':
      return wrap(<LiveAgentTraceWidget title={String(p.title || 'Agent Trace Timeline')} />)

    case 'AgentProfileHeader':
      return wrap(<AgentProfileHeaderWidget agentId={String(p.agentId || '')} title={String(p.title || '')} />)

    case 'AgentAbout':
      return wrap(<AgentAboutWidget agentId={String(p.agentId || '')} title={String(p.title || 'About')} view={String(p.view || 'full')} />)

    case 'AgentRoleKpis':
      return wrap(<AgentRoleKpisWidget agentId={String(p.agentId || '')} title={String(p.title || '')} view={String(p.view || 'visual')} />)

    case 'AgentNow':
      return wrap(<AgentNowWidget agentId={String(p.agentId || '')} title={String(p.title || 'Now')} view={String(p.view || 'progress')} />)

    case 'AgentTasks':
      return wrap(<AgentTasksWidget agentId={String(p.agentId || '')} title={String(p.title || 'Tasks')} view={String(p.view || 'bars')} />)

    case 'AgentSkills':
      return wrap(<AgentSkillsWidget agentId={String(p.agentId || '')} title={String(p.title || 'Skills')} view={String(p.view || 'bars')} />)

    case 'AgentConfig':
      return wrap(<AgentConfigWidget agentId={String(p.agentId || '')} title={String(p.title || 'Configuration')} />)

    case 'AgentActivity':
      return wrap(<AgentActivityWidget agentId={String(p.agentId || '')} title={String(p.title || 'Activity')} />)

    case 'AgentOrgChart':
      return wrap(<AgentOrgChartWidget agentId={String(p.agentId || '')} title={String(p.title || 'Org chart')} />)

    case 'AgentReachability':
      return wrap(<AgentReachabilityWidget agentId={String(p.agentId || '')} title={String(p.title || 'Target reachability')} />)

    case 'AgentContextRot':
      return wrap(<AgentContextRotWidget agentId={String(p.agentId || '')} title={String(p.title || 'Parallel lanes · context')} />)

    case 'pack-widget':
      return wrap(
        <PackWidgetBlock
          block={block}
          editControls={
            edit
              ? {
                  onResize: (id, colSpan) => edit.onUpdateProps?.(id, { colSpan }),
                  onSwapKind: (id, nextKind) => edit.onUpdateProps?.(id, { kind: nextKind }),
                  onMove: edit.onMove,
                  onDelete: edit.onDelete,
                }
              : undefined
          }
        />,
      )

    default:
      return null
  }
}
