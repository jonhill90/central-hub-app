'use client'
// SPEC-0097: 1-click Studio room presets, live Pack Widgets picker & 12-column renderer,
// 5-tool Studio API persistence with bounded Undo + local fallback, and token-driven
// theme (hill90 dark / light) & density (comfortable / compact) toggles.
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Layers,
  LayoutGrid,
  Minimize2,
  Maximize2,
  Moon,
  Plus,
  Search,
  Sun,
  Trash2,
  Undo2,
} from 'lucide-react'
import {
  DEFAULT_STUDIO_ROOM_ID,
  MAX_STUDIO_HISTORY,
  STUDIO_PRESETS,
  applyAppearanceAttributes,
  applyRoomOpLocal,
  buildPackWidget,
  buildPresetOps,
  canUndoLive,
  filterPackWidgetGroups,
  resolveQuickThemeMode,
  trimLiveUndoGroups,
  type PackWidgetGroup,
  type PackWidgetSpec,
  type PackWidgetsResponse,
  type StudioLayoutOp,
  type StudioPreset,
  type StudioRoomWidget,
} from '@/lib/studio-presets'
import { useHubWorkspace } from './HubWorkspaceProvider'

const LOCAL_ROOM_PREFIX = 'central_hub_studio_room_v1_'

type SyncMode = 'loading' | 'live' | 'local'

function readLocalRoom(roomId: string): StudioRoomWidget[] | null {
  try {
    const raw = localStorage.getItem(`${LOCAL_ROOM_PREFIX}${roomId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as StudioRoomWidget[]) : null
  } catch {
    return null
  }
}

function writeLocalRoom(roomId: string, widgets: readonly StudioRoomWidget[]): void {
  try {
    localStorage.setItem(`${LOCAL_ROOM_PREFIX}${roomId}`, JSON.stringify(widgets))
  } catch {
    /* ignore storage quota / private mode */
  }
}

export function StudioPresetsAndWidgets({
  switcher,
  initialRoomId = DEFAULT_STUDIO_ROOM_ID,
  initialWidgets,
  initialPacks,
  initialPackSource = 'unavailable',
}: {
  switcher?: ReactNode
  initialRoomId?: string
  initialWidgets?: readonly StudioRoomWidget[]
  initialPacks?: readonly PackWidgetGroup[]
  initialPackSource?: PackWidgetsResponse['source']
}) {
  const { doc, setDoc } = useHubWorkspace()
  const [roomId, setRoomId] = useState(initialRoomId)
  const [widgets, setWidgets] = useState<StudioRoomWidget[]>(
    () => (initialWidgets ? [...initialWidgets] : [...STUDIO_PRESETS[0].widgets]),
  )
  const [history, setHistory] = useState<StudioRoomWidget[][]>([])
  const [liveUndoGroups, setLiveUndoGroups] = useState<number[]>([])
  const [liveUndoEvicted, setLiveUndoEvicted] = useState(false)
  const [revision, setRevision] = useState(0)
  const [historyDepth, setHistoryDepth] = useState(0)
  const [syncMode, setSyncMode] = useState<SyncMode>(initialWidgets ? 'local' : 'loading')
  const [notice, setNotice] = useState<string | null>(null)
  const [noticeError, setNoticeError] = useState(false)
  const [busy, setBusy] = useState(false)

  const [packs, setPacks] = useState<PackWidgetGroup[]>(() => (initialPacks ? [...initialPacks] : []))
  const [packSource, setPackSource] = useState<PackWidgetsResponse['source']>(initialPackSource)
  const [packQuery, setPackQuery] = useState('')
  const [activePackId, setActivePackId] = useState<string>('all')

  const themeMode = resolveQuickThemeMode(doc.theme)
  const density = doc.density

  const showNotice = useCallback((msg: string | null, isError = false) => {
    setNotice(msg)
    setNoticeError(Boolean(msg) && isError)
  }, [])

  const selectTheme = (mode: 'hill90' | 'light') => {
    setDoc((prev) => ({ ...prev, theme: mode }))
    if (typeof document !== 'undefined') {
      applyAppearanceAttributes(document.documentElement, mode, density)
    }
  }

  const selectDensity = (next: 'comfortable' | 'compact') => {
    setDoc((prev) => ({ ...prev, density: next }))
    if (typeof document !== 'undefined') {
      applyAppearanceAttributes(document.documentElement, doc.theme, next)
    }
  }

  const resyncRoom = useCallback(async (targetRoomId: string) => {
    try {
      const r = await fetch(`/api/v1/studio/rooms/${encodeURIComponent(targetRoomId)}/layout`, { cache: 'no-store' })
      if (!r.ok) return
      const data = await r.json()
      if (data?.available && Array.isArray(data.widgets)) {
        setWidgets(data.widgets as StudioRoomWidget[])
        setRevision(typeof data.revision === 'number' ? data.revision : 0)
        setHistoryDepth(typeof data.history_depth === 'number' ? data.history_depth : 0)
      }
    } catch {
      /* ignore resync failure */
    }
  }, [])

  // Load room layout from backend (falls back cleanly to localStorage / preset default).
  // Always resets undo history on room change or fetch failure so room A history cannot affect room B.
  useEffect(() => {
    if (initialWidgets) return
    let active = true
    setSyncMode('loading')
    setHistory([])
    setLiveUndoGroups([])
    setLiveUndoEvicted(false)
    setHistoryDepth(0)
    setRevision(0)
    showNotice(null)
    fetch(`/api/v1/studio/rooms/${encodeURIComponent(roomId)}/layout`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active) return
        if (data?.available && Array.isArray(data.widgets)) {
          setWidgets(data.widgets as StudioRoomWidget[])
          setRevision(typeof data.revision === 'number' ? data.revision : 0)
          setHistoryDepth(typeof data.history_depth === 'number' ? data.history_depth : 0)
          setSyncMode('live')
          return
        }
        const local = readLocalRoom(roomId)
        setWidgets(local ?? [...(STUDIO_PRESETS.find((p) => p.roomId === roomId)?.widgets ?? STUDIO_PRESETS[0].widgets)])
        setSyncMode('local')
      })
      .catch(() => {
        if (!active) return
        const local = readLocalRoom(roomId)
        setWidgets(local ?? [...(STUDIO_PRESETS.find((p) => p.roomId === roomId)?.widgets ?? STUDIO_PRESETS[0].widgets)])
        setHistory([])
        setLiveUndoGroups([])
        setLiveUndoEvicted(false)
        setHistoryDepth(0)
        setRevision(0)
        setSyncMode('local')
      })
    return () => {
      active = false
    }
  }, [roomId, initialWidgets, showNotice])

  // Load dynamic Pack Widgets catalog across all 19 packs (SPEC-0092).
  useEffect(() => {
    if (initialPacks) return
    let active = true
    fetch('/api/v1/packs/widgets', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: PackWidgetsResponse | null) => {
        if (!active || !data) return
        setPacks(Array.isArray(data.packs) ? data.packs : [])
        setPackSource(data.source || 'unavailable')
      })
      .catch(() => {
        if (!active) return
        setPackSource('unavailable')
      })
    return () => {
      active = false
    }
  }, [initialPacks])

  const pushLiveUndoGroup = useCallback((steps: number) => {
    if (steps <= 0) return
    setLiveUndoGroups((prev) => {
      const candidate = [...prev, steps]
      const trimmed = trimLiveUndoGroups(candidate, MAX_STUDIO_HISTORY)
      if (trimmed.length < candidate.length) {
        setLiveUndoEvicted(true)
      }
      return trimmed
    })
  }, [])

  const dispatchOp = useCallback(
    async (op: StudioLayoutOp, label?: string): Promise<boolean> => {
      showNotice(null)
      if (syncMode === 'live') {
        if (op.op === 'undo_layout') {
          if (busy) return false
          if (!canUndoLive(liveUndoGroups, historyDepth, liveUndoEvicted)) {
            showNotice('Remaining history belongs to a partially evicted preset; undo stopped to preserve layout integrity.')
            return false
          }
          setBusy(true)
          const hasGroup = liveUndoGroups.length > 0
          const steps = hasGroup ? liveUndoGroups[liveUndoGroups.length - 1] : 1
          let undoneCount = 0
          const decrementTopGroup = (count: number) => {
            if (!hasGroup || count <= 0) return
            setLiveUndoGroups((prev) => {
              if (prev.length === 0) return prev
              const remaining = prev[prev.length - 1] - count
              if (remaining <= 0) return prev.slice(0, -1)
              return [...prev.slice(0, -1), remaining]
            })
          }
          try {
            for (let i = 0; i < steps; i += 1) {
              let res: Response
              try {
                res = await fetch(`/api/v1/studio/rooms/${encodeURIComponent(roomId)}/layout`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'X-Central-Hub-Action': '1',
                  },
                  body: JSON.stringify({ op: 'undo_layout' }),
                })
              } catch {
                decrementTopGroup(undoneCount)
                setSyncMode('local')
                showNotice(
                  undoneCount > 0
                    ? `Undid ${undoneCount} step(s); backend unreachable, switched to local preview mode.`
                    : 'Backend unreachable; switched to local preview mode.',
                  true,
                )
                return false
              }
              if (res.status === 503) {
                decrementTopGroup(undoneCount)
                setSyncMode('local')
                showNotice(
                  undoneCount > 0
                    ? `Undid ${undoneCount} step(s); backend unavailable, switched to local preview mode.`
                    : 'Backend unavailable; switched to local preview mode.',
                  true,
                )
                return false
              }
              const data = await res.json().catch(() => ({}))
              if (!res.ok) {
                decrementTopGroup(undoneCount)
                const baseMsg = typeof data.error === 'string' ? data.error : `Undo failed (HTTP ${res.status})`
                showNotice(
                  undoneCount > 0 ? `Reverted ${undoneCount} step(s) before error: ${baseMsg}` : baseMsg,
                  true,
                )
                await resyncRoom(roomId)
                return false
              }
              if (Array.isArray(data.widgets)) {
                setWidgets(data.widgets as StudioRoomWidget[])
                setRevision(typeof data.revision === 'number' ? data.revision : revision + 1)
                setHistoryDepth(typeof data.history_depth === 'number' ? data.history_depth : 0)
              }
              if (data.undone === false) {
                break
              }
              undoneCount += 1
              if (data.history_depth === 0) {
                break
              }
            }
            if (hasGroup) {
              setLiveUndoGroups((prev) => prev.slice(0, -1))
            }
            if (undoneCount === 0) {
              showNotice('Nothing left to undo on server.')
            } else {
              showNotice(
                undoneCount > 1 ? `Undid preset (${undoneCount} steps)` : (label ?? 'Undid last layout change'),
              )
            }
            return undoneCount > 0
          } finally {
            setBusy(false)
          }
        }

        try {
          const res = await fetch(`/api/v1/studio/rooms/${encodeURIComponent(roomId)}/layout`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Central-Hub-Action': '1',
            },
            body: JSON.stringify(op),
          })
          // Only fall back to local preview mode on HTTP 503 (service unavailable / not configured).
          if (res.status === 503) {
            setSyncMode('local')
            showNotice('Backend unavailable; switched to local preview mode.', true)
          } else {
            const data = await res.json().catch(() => ({}))
            if (!res.ok) {
              // Never fake success on 400/401/403/404/422 or other HTTP rejections.
              showNotice(typeof data.error === 'string' ? data.error : `Request refused (HTTP ${res.status})`, true)
              return false
            }
            if (Array.isArray(data.widgets)) {
              setWidgets(data.widgets as StudioRoomWidget[])
              setRevision(typeof data.revision === 'number' ? data.revision : revision + 1)
              setHistoryDepth(typeof data.history_depth === 'number' ? data.history_depth : historyDepth)
              pushLiveUndoGroup(1)
              if (label) showNotice(label)
              return true
            }
            showNotice('Unexpected backend response for room layout update.', true)
            return false
          }
        } catch {
          setSyncMode('local')
          showNotice('Backend unreachable; switched to local preview mode.', true)
        }
      }

      const next = applyRoomOpLocal(widgets, history, op)
      if (next.error) {
        showNotice(next.error, true)
        return false
      }
      setWidgets(next.widgets)
      setHistory(next.history)
      setHistoryDepth(next.history.length)
      setRevision((r) => r + 1)
      writeLocalRoom(roomId, next.widgets)
      if (label) showNotice(label)
      return true
    },
    [syncMode, busy, roomId, revision, historyDepth, widgets, history, liveUndoGroups, liveUndoEvicted, pushLiveUndoGroup, resyncRoom, showNotice],
  )

  const applyPreset = async (preset: StudioPreset) => {
    setBusy(true)
    showNotice(null)
    if (syncMode === 'live') {
      const ops = buildPresetOps(widgets, preset)
      if (ops.length > MAX_STUDIO_HISTORY) {
        showNotice(`Preset requires ${ops.length} ops, exceeding max undo depth (${MAX_STUDIO_HISTORY}).`, true)
        setBusy(false)
        return
      }
      let appliedSteps = 0
      for (const op of ops) {
        let res: Response
        try {
          res = await fetch(`/api/v1/studio/rooms/${encodeURIComponent(roomId)}/layout`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Central-Hub-Action': '1',
            },
            body: JSON.stringify(op),
          })
        } catch {
          if (appliedSteps > 0) pushLiveUndoGroup(appliedSteps)
          setSyncMode('local')
          showNotice('Backend unreachable while applying preset; resync before retrying.', true)
          setBusy(false)
          return
        }
        if (res.status === 503) {
          if (appliedSteps > 0) pushLiveUndoGroup(appliedSteps)
          setSyncMode('local')
          showNotice('Backend unavailable while applying preset; switched to local preview mode.', true)
          setBusy(false)
          return
        }
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          if (appliedSteps > 0) pushLiveUndoGroup(appliedSteps)
          showNotice(typeof data.error === 'string' ? data.error : `Preset failed (HTTP ${res.status})`, true)
          await resyncRoom(roomId)
          setBusy(false)
          return
        }
        if (Array.isArray(data.widgets)) {
          setWidgets(data.widgets as StudioRoomWidget[])
          setRevision(typeof data.revision === 'number' ? data.revision : revision + 1)
          setHistoryDepth(typeof data.history_depth === 'number' ? data.history_depth : historyDepth)
        }
        appliedSteps += 1
      }
      if (appliedSteps > 0) pushLiveUndoGroup(appliedSteps)
      showNotice(`Applied preset: ${preset.label}`)
      setBusy(false)
      return
    }

    // Local atomic preset apply with single-step undo snapshot
    const snapshot = widgets.map((w) => ({ ...w, props: { ...w.props } }))
    const nextWidgets = preset.widgets.map((w) => ({ ...w, props: { ...w.props } }))
    const nextHistory = [...history.slice(-(MAX_STUDIO_HISTORY - 1)), snapshot]
    setWidgets(nextWidgets)
    setHistory(nextHistory)
    setHistoryDepth(nextHistory.length)
    setRevision((r) => r + 1)
    writeLocalRoom(roomId, nextWidgets)
    showNotice(`Applied preset: ${preset.label}`)
    setBusy(false)
  }

  const handleAddPackWidget = (pack: PackWidgetGroup, spec: PackWidgetSpec) => {
    const widget = buildPackWidget(pack, spec, widgets)
    void dispatchOp({ op: 'add_widget', widget }, `Added ${pack.name}: ${spec.title}`)
  }

  const handleMoveResize = (w: StudioRoomWidget, dx: number, dy: number, dw: number, dh: number) => {
    const nextW = Math.min(12, Math.max(1, w.w + dw))
    const nextX = Math.min(12 - nextW, Math.max(0, w.x + dx))
    const nextY = Math.max(0, w.y + dy)
    const nextH = Math.min(24, Math.max(1, w.h + dh))
    void dispatchOp({ op: 'move_resize_widget', widget_id: w.id, x: nextX, y: nextY, w: nextW, h: nextH })
  }

  const filteredPacks = useMemo(
    () => filterPackWidgetGroups(packs, packQuery, activePackId),
    [packs, packQuery, activePackId],
  )
  const totalPackWidgets = useMemo(
    () => packs.reduce((sum, p) => sum + p.widget_count, 0),
    [packs],
  )

  return (
    <section className="spw-shell" aria-label="Studio presets and live pack widgets" data-testid="studio-presets-panel">
      <header className="spw-header">
        <div className="spw-title-row">
          <LayoutGrid size={18} className="text-[var(--accent)]" aria-hidden="true" />
          <h1 className="spw-title">Studio Presets &amp; Pack Widgets</h1>
          <span
            className="spw-badge"
            data-testid="room-sync-mode"
            data-sync={syncMode}
          >
            {syncMode === 'live'
              ? 'Live loop-engine'
              : syncMode === 'loading'
                ? 'Checking backend…'
                : 'Local preview fallback'}
          </span>
        </div>

        <div className="spw-header-controls">
          {switcher}
          <label className="spw-room-select-label">
            <span className="sr-only">Room</span>
            <select
              aria-label="Studio room"
              className="spw-select"
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
            >
              <option value="studio-main">studio-main</option>
              <option value="agent-fleet">agent-fleet</option>
              <option value="focus-room">focus-room</option>
            </select>
          </label>

          <button
            type="button"
            className="spw-btn"
            onClick={() => void dispatchOp({ op: 'undo_layout' }, 'Undid last layout change')}
            disabled={busy || (syncMode === 'live' ? !canUndoLive(liveUndoGroups, historyDepth, liveUndoEvicted) : historyDepth === 0)}
            aria-label={`Undo layout change (${historyDepth} available)`}
            data-testid="studio-undo-btn"
          >
            <Undo2 size={14} aria-hidden="true" />
            Undo ({historyDepth})
          </button>

          <div className="spw-seg" role="group" aria-label="Theme mode" data-testid="theme-toggle-group">
            <button
              type="button"
              className={`spw-seg-btn${themeMode === 'hill90' ? ' active' : ''}`}
              aria-pressed={themeMode === 'hill90'}
              onClick={() => selectTheme('hill90')}
            >
              <Moon size={13} aria-hidden="true" />
              Hill90 Dark
            </button>
            <button
              type="button"
              className={`spw-seg-btn${themeMode === 'light' ? ' active' : ''}`}
              aria-pressed={themeMode === 'light'}
              onClick={() => selectTheme('light')}
            >
              <Sun size={13} aria-hidden="true" />
              Light
            </button>
          </div>

          <div className="spw-seg" role="group" aria-label="Layout density" data-testid="density-toggle-group">
            <button
              type="button"
              className={`spw-seg-btn${density === 'comfortable' ? ' active' : ''}`}
              aria-pressed={density === 'comfortable'}
              onClick={() => selectDensity('comfortable')}
            >
              <Maximize2 size={13} aria-hidden="true" />
              Comfortable
            </button>
            <button
              type="button"
              className={`spw-seg-btn${density === 'compact' ? ' active' : ''}`}
              aria-pressed={density === 'compact'}
              onClick={() => selectDensity('compact')}
            >
              <Minimize2 size={13} aria-hidden="true" />
              Compact
            </button>
          </div>
        </div>
      </header>

      {notice && (
        <div
          className={`spw-notice${noticeError ? ' error' : ''}`}
          role={noticeError ? 'alert' : 'status'}
          data-testid="studio-notice"
          data-error={noticeError ? 'true' : 'false'}
        >
          {notice}
        </div>
      )}

      {/* 1-Click Layout / Room Presets */}
      <div className="spw-section">
        <div className="spw-section-head">
          <h2 className="spw-section-title">1-Click Room Presets</h2>
          <span className="spw-meta">
            Room <code>{roomId}</code> · Rev {revision} · {widgets.length} widgets
          </span>
        </div>
        <div className="spw-presets-grid" data-testid="studio-presets-grid">
          {STUDIO_PRESETS.map((preset) => (
            <article key={preset.id} className="spw-preset-card">
              <div className="spw-preset-head">
                <strong>{preset.label}</strong>
                <span className="spw-pill">{preset.widgets.length} widgets</span>
              </div>
              <p className="spw-preset-desc">{preset.description}</p>
              <button
                type="button"
                className="spw-btn primary"
                disabled={busy}
                onClick={() => void applyPreset(preset)}
                data-testid={`apply-preset-${preset.id}`}
              >
                Apply {preset.label}
              </button>
            </article>
          ))}
        </div>
      </div>

      {/* 12-Column Active Room Canvas */}
      <div className="spw-section">
        <div className="spw-section-head">
          <h2 className="spw-section-title">Active 12-Column Canvas</h2>
          <span className="spw-meta">Constrained 5-tool Studio Layout API (SPEC-0091)</span>
        </div>
        {widgets.length === 0 ? (
          <p className="spw-empty">No widgets in this room yet. Apply a preset or add a live pack widget below.</p>
        ) : (
          <div className="spw-canvas-grid" data-testid="studio-room-canvas">
            {widgets.map((w) => {
              const packId = typeof w.props.pack_id === 'string' ? w.props.pack_id : null
              const primitive = typeof w.props.primitive === 'string' ? w.props.primitive : w.type
              const readOnly = w.props.read_only !== false
              const style = {
                '--spw-col': String(w.x + 1),
                '--spw-span': String(w.w),
              } as CSSProperties
              return (
                <article
                  key={w.id}
                  className="spw-widget-card"
                  style={style}
                  data-widget-id={w.id}
                  data-widget-bounds={`${w.x},${w.y},${w.w},${w.h}`}
                >
                  <div className="spw-widget-head">
                    <div className="spw-widget-titles">
                      <strong>{w.title}</strong>
                      <div className="spw-widget-pills">
                        <span className="spw-pill">{primitive}</span>
                        {packId && <span className="spw-pill accent">{packId}</span>}
                        {readOnly && <span className="spw-pill">read-only</span>}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="spw-icon-btn danger"
                      aria-label={`Remove ${w.title}`}
                      onClick={() => void dispatchOp({ op: 'remove_widget', widget_id: w.id }, `Removed ${w.title}`)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="spw-widget-body">
                    {w.type === 'pack-widget' ? (
                      <p className="spw-widget-note">
                        Pack <code>{packId ?? 'unknown'}</code> · status <code>{String(w.props.status ?? 'manifest_ready')}</code> ·{' '}
                        {w.props.measured === true ? 'measured' : 'not measured'}
                      </p>
                    ) : w.type === 'markdown-card' ? (
                      <p className="spw-widget-note">{String(w.props.body ?? '')}</p>
                    ) : (
                      <p className="spw-widget-note">
                        Grid slot <code>x:{w.x} y:{w.y} w:{w.w} h:{w.h}</code>
                      </p>
                    )}
                  </div>

                  <div className="spw-widget-actions" role="group" aria-label={`Arrange ${w.title}`}>
                    <button type="button" className="spw-icon-btn" aria-label={`Move ${w.title} left`} onClick={() => handleMoveResize(w, -1, 0, 0, 0)}>
                      <ArrowLeft size={13} aria-hidden="true" />
                    </button>
                    <button type="button" className="spw-icon-btn" aria-label={`Move ${w.title} right`} onClick={() => handleMoveResize(w, 1, 0, 0, 0)}>
                      <ArrowRight size={13} aria-hidden="true" />
                    </button>
                    <button type="button" className="spw-icon-btn" aria-label={`Move ${w.title} up`} onClick={() => handleMoveResize(w, 0, -1, 0, 0)}>
                      <ArrowUp size={13} aria-hidden="true" />
                    </button>
                    <button type="button" className="spw-icon-btn" aria-label={`Move ${w.title} down`} onClick={() => handleMoveResize(w, 0, 1, 0, 0)}>
                      <ArrowDown size={13} aria-hidden="true" />
                    </button>
                    <button type="button" className="spw-mini-btn" aria-label={`Narrow ${w.title}`} onClick={() => handleMoveResize(w, 0, 0, -1, 0)}>
                      W−
                    </button>
                    <button type="button" className="spw-mini-btn" aria-label={`Widen ${w.title}`} onClick={() => handleMoveResize(w, 0, 0, 1, 0)}>
                      W+
                    </button>
                    <span className="spw-coords">
                      {w.w}×{w.h}
                    </span>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>

      {/* Live Pack Widget Picker (GET /api/v1/packs/widgets) */}
      <div className="spw-section">
        <div className="spw-section-head">
          <div className="spw-title-row">
            <Layers size={15} className="text-[var(--accent)]" aria-hidden="true" />
            <h2 className="spw-section-title">Pack Widget Catalog</h2>
            <span className="spw-pill" data-testid="pack-catalog-source">
              {packSource === 'loop-engine'
                ? 'Live API'
                : packSource === 'pack-manifests'
                  ? 'Local manifests'
                  : 'Offline'}
            </span>
          </div>
          <span className="spw-meta">
            {packs.length} packs · {totalPackWidgets} widgets
          </span>
        </div>

        <div className="spw-picker-controls">
          <label className="spw-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              value={packQuery}
              onChange={(e) => setPackQuery(e.target.value)}
              placeholder="Filter packs or widgets…"
              aria-label="Filter pack widgets"
            />
          </label>
          <div className="spw-pack-pills" role="group" aria-label="Filter by pack">
            <button
              type="button"
              className={`spw-filter-pill${activePackId === 'all' ? ' active' : ''}`}
              aria-pressed={activePackId === 'all'}
              onClick={() => setActivePackId('all')}
            >
              All ({packs.length})
            </button>
            {packs.map((p) => (
              <button
                key={p.pack_id}
                type="button"
                className={`spw-filter-pill${activePackId === p.pack_id ? ' active' : ''}`}
                aria-pressed={activePackId === p.pack_id}
                onClick={() => setActivePackId(p.pack_id)}
              >
                {p.pack_id}
              </button>
            ))}
          </div>
        </div>

        {filteredPacks.length === 0 ? (
          <p className="spw-empty">No pack widgets match the current filter.</p>
        ) : (
          <div className="spw-packs-grid" data-testid="pack-widgets-grid">
            {filteredPacks.map((pack) => (
              <article key={pack.pack_id} className="spw-pack-card" data-pack-id={pack.pack_id}>
                <div className="spw-pack-head">
                  <div>
                    <strong>{pack.name}</strong>
                    <span className="spw-meta ml-2">
                      <code>{pack.pack_id}</code> · v{pack.version}
                    </span>
                  </div>
                  <div className="spw-widget-pills">
                    <span className="spw-pill">{pack.status}</span>
                    {pack.read_only && <span className="spw-pill">read-only</span>}
                  </div>
                </div>
                <ul className="spw-pack-widget-list">
                  {pack.widgets.map((spec) => (
                    <li key={`${pack.pack_id}-${spec.id}`} className="spw-pack-widget-row">
                      <div>
                        <span className="spw-pack-widget-title">{spec.title}</span>
                        <span className="spw-pill ml-2">{spec.primitive}</span>
                      </div>
                      <button
                        type="button"
                        className="spw-btn"
                        onClick={() => handleAddPackWidget(pack, spec)}
                        aria-label={`Add ${pack.name} ${spec.title}`}
                        data-testid={`add-pack-widget-${pack.pack_id}-${spec.id}`}
                      >
                        <Plus size={13} aria-hidden="true" />
                        Add
                      </button>
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
