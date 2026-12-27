'use client'
import { useEffect, useRef, useState } from 'react'
import { GridLayout, type Layout, type LayoutItem } from 'react-grid-layout'
import 'react-grid-layout/css/styles.css'
import {
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  Check,
  Copy,
  Eraser,
  FolderInput,
  GripVertical,
  Plus,
  Redo2,
  RotateCcw,
  Settings2,
  Trash2,
  Undo2,
} from 'lucide-react'
import {
  clampColSpan,
  deleteBlockById,
  migrateLegacyOverviewGrid,
  moveBlockById,
  restoreBuiltInRoute,
  updateBlockById,
  type HubBlock,
  type HubPageDoc,
  type HubRouteSlotMode,
} from '@/lib/hub-workspace-doc'
import type { TinkerLiveData } from '@/lib/tinker-data'
import { AVAILABLE_AGENT_OPTIONS } from '../agent-profiles/AgentProfileWidgets'
import { Modal } from '../ui/Modal'
import { HubBlockRenderer } from './HubBlockRenderer'
import { useHubWorkspace } from './HubWorkspaceProvider'

const DEFAULT_ROW_HEIGHT = 72

const AGENT_PROFILE_BLOCK_TYPES = new Set([
  'AgentProfileHeader',
  'AgentAbout',
  'AgentRoleKpis',
  'AgentNow',
  'AgentTasks',
  'AgentSkills',
  'AgentConfig',
  'AgentActivity',
  'AgentOrgChart',
  'AgentReachability',
  'AgentContextRot',
])

function defaultGridItem(block: HubBlock, index: number): LayoutItem {
  const x = Number.isFinite(Number(block.props.gridX)) ? Number(block.props.gridX) : 0
  const y = Number.isFinite(Number(block.props.gridY)) ? Number(block.props.gridY) : index * 3
  const w = clampColSpan(block.props.gridW ?? block.props.colSpan ?? 12, 12)
  const h = Number.isFinite(Number(block.props.gridH)) && Number(block.props.gridH) >= 2 ? Number(block.props.gridH) : 3
  return { i: block.id, x, y, w, h, minW: 3, minH: 2 }
}

const SLOT_MODES: Array<{ id: HubRouteSlotMode; label: string }> = [
  { id: 'replace', label: 'Replace' },
  { id: 'above', label: 'Above' },
  { id: 'below', label: 'Below' },
]

export function HubInlineWidgetGrid({
  page,
  liveData,
  editable,
  agentId,
  defaultBlocks,
}: {
  page: HubPageDoc
  liveData: TinkerLiveData
  editable: boolean
  /** Optional agent route context; triggers one-way migration from legacy `hub.overviewGrid.v1.<agent>`. */
  agentId?: string
  /** Optional default blocks when resetting or initializing an agent overview page. */
  defaultBlocks?: HubBlock[]
}) {
  const {
    doc,
    setDoc,
    undo,
    redo,
    canUndo,
    canRedo,
    openWidgetDrawer,
    closeStudio,
    duplicateBlock,
    moveBlockToPage,
    savePageBlueprint,
    applyPageBlueprint,
    clearPageBlocks,
    resetPageBlocks,
  } = useHubWorkspace()
  const [configId, setConfigId] = useState<string | null>(null)
  const [moveTargetBlockId, setMoveTargetBlockId] = useState<string | null>(null)
  const [blueprintModalOpen, setBlueprintModalOpen] = useState(false)
  const [blueprintName, setBlueprintName] = useState('')
  const [blueprintDesc, setBlueprintDesc] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    if (!editable) return
    const el = containerRef.current
    if (!el) return
    const sync = () => {
      const next = Math.floor(el.getBoundingClientRect().width)
      if (next > 0) setWidth(next)
    }
    sync()
    const raf = window.requestAnimationFrame(sync)
    if (typeof ResizeObserver === 'undefined') return () => window.cancelAnimationFrame(raf)
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => {
      window.cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [editable])

  // One-way migration from legacy hub.overviewGrid.v1.<agent> into HubWorkspaceProvider page blocks.
  useEffect(() => {
    if (!agentId || page.blocks.length > 0) return
    const migratedFlag = `hub.overviewGrid.migrated.v1.${agentId}`
    try {
      if (window.localStorage.getItem(migratedFlag) === '1') return
      const rawLegacy = window.localStorage.getItem(`hub.overviewGrid.v1.${agentId}`)
      const migrated = migrateLegacyOverviewGrid(agentId, rawLegacy)
      if (migrated && migrated.length > 0) {
        setDoc(
          (prev) => ({
            ...prev,
            pages: prev.pages.map((p) => (p.id === page.id && p.blocks.length === 0 ? { ...p, blocks: migrated } : p)),
          }),
          { history: false },
        )
        window.localStorage.setItem(migratedFlag, '1')
      }
    } catch {
      /* ignore storage access errors */
    }
  }, [agentId, page.blocks.length, page.id, setDoc])

  const mutatePageBlocks = (fn: (blocks: HubBlock[]) => HubBlock[]) => {
    setDoc((prev) => ({
      ...prev,
      pages: prev.pages.map((p) => (p.id === page.id ? { ...p, blocks: fn(p.blocks) } : p)),
    }))
  }

  const handleLayoutChange = (nextLayout: Layout) => {
    if (!editable) return
    const byId = new Map(nextLayout.map((item) => [item.i, item]))
    mutatePageBlocks((blocks) =>
      blocks.map((b) => {
        const item = byId.get(b.id)
        if (!item) return b
        if (
          Number(b.props.gridX) === item.x &&
          Number(b.props.gridY) === item.y &&
          Number(b.props.gridW) === item.w &&
          Number(b.props.gridH) === item.h
        ) {
          return b
        }
        return {
          ...b,
          props: {
            ...b.props,
            gridX: item.x,
            gridY: item.y,
            gridW: item.w,
            gridH: item.h,
            colSpan: item.w,
          },
        }
      }),
    )
  }

  const setSlotMode = (mode: HubRouteSlotMode) => {
    setDoc((prev) => ({
      ...prev,
      pages: prev.pages.map((p) => (p.id === page.id ? { ...p, routeSlotMode: mode } : p)),
    }))
  }

  const handleReset = () => {
    if (defaultBlocks) {
      resetPageBlocks(page.id, defaultBlocks)
    } else if (page.routePath) {
      setDoc((prev) => restoreBuiltInRoute(prev, page.id))
    } else {
      resetPageBlocks(page.id)
    }
    setConfigId(null)
    setConfirmClear(false)
  }

  const activeConfigBlock = configId ? page.blocks.find((b) => b.id === configId) ?? null : null
  const moveBlock = moveTargetBlockId ? page.blocks.find((b) => b.id === moveTargetBlockId) ?? null : null
  const otherPages = doc.pages.filter((p) => p.id !== page.id)
  const blueprints = doc.blueprints ?? []

  if (!editable) {
    return (
      <div className="hub-inline-view-grid" data-testid="hub-inline-view">
        {page.blocks.map((block) => {
          const rawSpan = Number(block.props.gridW ?? block.props.colSpan ?? 12)
          const span = Number.isFinite(rawSpan) ? Math.min(12, Math.max(1, Math.round(rawSpan))) : 12
          return (
            <div key={block.id} className="hub-inline-view-item" style={{ '--hub-span': span } as React.CSSProperties}>
              <HubBlockRenderer block={block} liveData={liveData} />
            </div>
          )
        })}
      </div>
    )
  }

  const layout: Layout = page.blocks.map((b, idx) => defaultGridItem(b, idx))
  const currentSlotMode: HubRouteSlotMode = page.routeSlotMode ?? 'replace'

  return (
    <div className="hub-inline-grid" data-testid="hub-inline-widget-grid">
      <div className="hub-inline-toolbar" data-testid="hub-inline-toolbar" role="toolbar" aria-label="Inline Widget Editor">
        <div className="flex flex-wrap items-center gap-2">
          <span className="hub-inline-pill" data-testid="hub-inline-route-pill">
            {page.routePath ? `Route: ${page.routePath}` : `Page: ${page.name}`}
          </span>

          {page.routePath && (
            <div className="inline-flex items-center gap-1" role="group" aria-label="Route slot mode">
              {SLOT_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`slot-mode-${m.id}`}
                  aria-pressed={currentSlotMode === m.id}
                  onClick={() => setSlotMode(m.id)}
                  className={`hub-chip-btn${currentSlotMode === m.id ? ' active' : ''}`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className="hub-btn-primary text-xs"
            data-testid="inline-add-widget-btn"
            onClick={openWidgetDrawer}
          >
            <Plus size={13} aria-hidden="true" />
            <span>Add Widget</span>
          </button>

          <button
            type="button"
            className="hub-chip-btn"
            data-testid="inline-save-blueprint-btn"
            onClick={() => setBlueprintModalOpen(true)}
            title="Save current page blocks as a reusable blueprint"
          >
            <BookmarkPlus size={12} aria-hidden="true" />
            <span>Save Blueprint</span>
          </button>

          {blueprints.length > 0 && (
            <select
              aria-label="Apply page blueprint"
              data-testid="inline-apply-blueprint-select"
              defaultValue=""
              onChange={(e) => {
                if (!e.target.value) return
                applyPageBlueprint(page.id, e.target.value)
                e.target.value = ''
              }}
              className="hub-studio-input text-xs"
            >
              <option value="">Apply Blueprint…</option>
              {blueprints.map((bp) => (
                <option key={bp.id} value={bp.id}>
                  {bp.name} ({bp.blocks.length})
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            className="hub-chip-btn"
            aria-label="Undo"
            disabled={!canUndo}
            onClick={undo}
          >
            <Undo2 size={12} aria-hidden="true" />
            <span>Undo</span>
          </button>

          <button
            type="button"
            className="hub-chip-btn"
            aria-label="Redo"
            disabled={!canRedo}
            onClick={redo}
          >
            <Redo2 size={12} aria-hidden="true" />
            <span>Redo</span>
          </button>

          {confirmClear ? (
            <span className="inline-flex items-center gap-1">
              <button
                type="button"
                className="hub-chip-btn"
                data-testid="inline-confirm-clear-btn"
                onClick={() => {
                  clearPageBlocks(page.id)
                  setConfirmClear(false)
                  setConfigId(null)
                }}
              >
                Confirm clear
              </button>
              <button type="button" className="hub-chip-btn" onClick={() => setConfirmClear(false)}>
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="hub-chip-btn"
              data-testid="inline-clear-btn"
              disabled={page.blocks.length === 0}
              onClick={() => setConfirmClear(true)}
              title="Tear down and clear all widgets on this page"
            >
              <Eraser size={12} aria-hidden="true" />
              <span>Clear</span>
            </button>
          )}

          <button
            type="button"
            className="hub-chip-btn"
            data-testid="inline-reset-btn"
            onClick={handleReset}
            title={defaultBlocks ? 'Reset to default layout' : page.routePath ? 'Restore built-in route view' : 'Reset widget grid layout'}
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>{defaultBlocks ? 'Reset' : page.routePath ? 'Restore built-in' : 'Reset'}</span>
          </button>

          <button
            type="button"
            className="hub-chip-btn active"
            data-testid="inline-done-btn"
            onClick={closeStudio}
          >
            <Check size={12} aria-hidden="true" />
            <span>Done</span>
          </button>
        </div>
      </div>

      <div ref={containerRef} className="hub-inline-grid-surface">
        {page.blocks.length === 0 ? (
          <div className="hub-inline-empty" data-testid="hub-inline-empty-dropzone">
            <p className="m-0 text-sm font-medium text-[var(--text)]">No widgets on this route yet</p>
            <p className="m-0 text-xs text-[var(--muted)]">
              Open the right widget drawer to add Agent Profile cards, live Ops Brief, Now Strip, Taste Deck, Decision Cards, Screens Wall, or pack widgets.
            </p>
            <button
              type="button"
              className="hub-btn-primary text-xs"
              onClick={openWidgetDrawer}
            >
              <Plus size={13} aria-hidden="true" />
              <span>Add Widget</span>
            </button>
          </div>
        ) : (
          width > 0 && (
            <GridLayout
              width={width}
              layout={layout}
              gridConfig={{ cols: 12, rowHeight: DEFAULT_ROW_HEIGHT, margin: [12, 12], containerPadding: [0, 0] }}
              dragConfig={{ enabled: true, handle: '.hub-inline-drag-handle' }}
              resizeConfig={{ enabled: true, handles: ['se'] }}
              onLayoutChange={handleLayoutChange}
            >
              {page.blocks.map((block, idx) => (
                <div key={block.id} className="hub-inline-card-wrap" data-block-id={block.id}>
                  <div className="hub-inline-card-chrome" data-testid="hub-inline-card-chrome">
                    <span className="hub-inline-drag-handle" title="Drag to move widget" aria-label="Drag handle">
                      <GripVertical size={13} aria-hidden="true" />
                      <span className="truncate text-[11px] font-medium text-[var(--text)]">
                        {String(block.props.title || block.props.label || block.type)}
                      </span>
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        className="hub-icon-btn"
                        aria-label="Move up"
                        disabled={idx === 0}
                        onClick={() => mutatePageBlocks((blocks) => moveBlockById(blocks, block.id, -1))}
                      >
                        <ArrowUp size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="hub-icon-btn"
                        aria-label="Move down"
                        disabled={idx === page.blocks.length - 1}
                        onClick={() => mutatePageBlocks((blocks) => moveBlockById(blocks, block.id, 1))}
                      >
                        <ArrowDown size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="hub-icon-btn"
                        aria-label="Duplicate widget"
                        title="Duplicate widget"
                        onClick={() => duplicateBlock(page.id, block.id)}
                      >
                        <Copy size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="hub-icon-btn"
                        aria-label="Move widget to page"
                        title="Move widget to another page"
                        disabled={otherPages.length === 0}
                        onClick={() => setMoveTargetBlockId(block.id)}
                      >
                        <FolderInput size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={`hub-icon-btn${configId === block.id ? ' text-[var(--accent)]' : ''}`}
                        aria-label="Configure widget"
                        title="Configure widget"
                        onClick={() => setConfigId(block.id)}
                      >
                        <Settings2 size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="hub-icon-btn hover:text-[var(--danger)]"
                        aria-label="Remove widget"
                        title="Remove widget"
                        onClick={() => {
                          mutatePageBlocks((blocks) => deleteBlockById(blocks, block.id))
                          if (configId === block.id) setConfigId(null)
                        }}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div className="hub-inline-card-body">
                    <HubBlockRenderer block={block} liveData={liveData} />
                  </div>
                </div>
              ))}
            </GridLayout>
          )
        )}
      </div>

      {/* Centered Widget Config Modal (supports target agentId binding for Agent Profile widgets) */}
      {activeConfigBlock && (
        <Modal
          open
          size="sm"
          title="Configure Widget"
          subtitle={activeConfigBlock.type}
          testId="inline-widget-config-modal"
          onClose={() => setConfigId(null)}
        >
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
              <span>Title</span>
              <input
                type="text"
                value={String(activeConfigBlock.props.title ?? activeConfigBlock.props.label ?? '')}
                onChange={(e) =>
                  mutatePageBlocks((blocks) =>
                    updateBlockById(blocks, activeConfigBlock.id, (b) => ({
                      ...b,
                      props: { ...b.props, title: e.target.value },
                    })),
                  )
                }
                className="hub-studio-input w-full"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
              <span>Column Width</span>
              <select
                value={clampColSpan(activeConfigBlock.props.gridW ?? activeConfigBlock.props.colSpan ?? 12, 12)}
                onChange={(e) => {
                  const nextW = clampColSpan(e.target.value, 12)
                  mutatePageBlocks((blocks) =>
                    updateBlockById(blocks, activeConfigBlock.id, (b) => ({
                      ...b,
                      props: { ...b.props, gridW: nextW, colSpan: nextW },
                    })),
                  )
                }}
                className="hub-studio-input w-full"
              >
                <option value={3}>3 / 12</option>
                <option value={4}>4 / 12</option>
                <option value={6}>6 / 12</option>
                <option value={8}>8 / 12</option>
                <option value={12}>12 / 12</option>
              </select>
            </label>
            {AGENT_PROFILE_BLOCK_TYPES.has(activeConfigBlock.type) && (
              <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
                <span>Target Agent</span>
                <select
                  data-testid="inline-widget-agent-select"
                  value={String(activeConfigBlock.props.agentId ?? '')}
                  onChange={(e) =>
                    mutatePageBlocks((blocks) =>
                      updateBlockById(blocks, activeConfigBlock.id, (b) => ({
                        ...b,
                        props: { ...b.props, agentId: e.target.value },
                      })),
                    )
                  }
                  className="hub-studio-input w-full"
                >
                  {AVAILABLE_AGENT_OPTIONS.map((opt) => (
                    <option key={opt.id || 'route'} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="hub-btn-primary text-xs" onClick={() => setConfigId(null)}>
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Centered Move to Page Modal */}
      {moveBlock && (
        <Modal
          open
          size="sm"
          title="Move Widget to Page"
          subtitle={String(moveBlock.props.title || moveBlock.type)}
          testId="inline-move-widget-modal"
          onClose={() => setMoveTargetBlockId(null)}
        >
          <div className="flex flex-col gap-2">
            {otherPages.map((target) => (
              <button
                key={target.id}
                type="button"
                className="hub-rwd-item"
                onClick={() => {
                  moveBlockToPage(page.id, target.id, moveBlock.id)
                  setMoveTargetBlockId(null)
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold text-[var(--text)]">{target.name}</div>
                  <div className="text-[11px] text-[var(--muted)]">
                    {target.routePath || `/${target.slug}`} · {target.blocks.length} widgets
                  </div>
                </div>
                <FolderInput size={14} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
              </button>
            ))}
          </div>
        </Modal>
      )}

      {/* Centered Save Page Blueprint Modal */}
      {blueprintModalOpen && (
        <Modal
          open
          size="sm"
          title="Save Page Blueprint"
          subtitle={`Snapshot ${page.blocks.length} widgets from ${page.name}`}
          testId="inline-save-blueprint-modal"
          onClose={() => setBlueprintModalOpen(false)}
        >
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              if (!blueprintName.trim()) return
              savePageBlueprint(page.id, blueprintName, blueprintDesc)
              setBlueprintName('')
              setBlueprintDesc('')
              setBlueprintModalOpen(false)
            }}
          >
            <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
              <span>Blueprint name</span>
              <input
                type="text"
                required
                value={blueprintName}
                onChange={(e) => setBlueprintName(e.target.value)}
                placeholder="e.g. Builder Signal Overview"
                className="hub-studio-input w-full"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
              <span>Description (optional)</span>
              <input
                type="text"
                value={blueprintDesc}
                onChange={(e) => setBlueprintDesc(e.target.value)}
                placeholder="Short summary for reuse"
                className="hub-studio-input w-full"
              />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" className="hub-chip-btn" onClick={() => setBlueprintModalOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="hub-btn-primary text-xs" disabled={!blueprintName.trim()}>
                Save Blueprint
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
