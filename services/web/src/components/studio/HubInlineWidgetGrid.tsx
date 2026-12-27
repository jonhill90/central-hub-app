'use client'
import { useState } from 'react'
import { GridLayout, useContainerWidth, type Layout, type LayoutItem } from 'react-grid-layout'
import 'react-grid-layout/css/styles.css'
import {
  ArrowDown,
  ArrowUp,
  Check,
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
  moveBlockById,
  restoreBuiltInRoute,
  updateBlockById,
  type HubBlock,
  type HubPageDoc,
  type HubRouteSlotMode,
} from '@/lib/hub-workspace-doc'
import type { TinkerLiveData } from '@/lib/tinker-data'
import { HubBlockRenderer } from './HubBlockRenderer'
import { useHubWorkspace } from './HubWorkspaceProvider'

const DEFAULT_ROW_HEIGHT = 86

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
}: {
  page: HubPageDoc
  liveData: TinkerLiveData
  editable: boolean
}) {
  const {
    setDoc,
    undo,
    redo,
    canUndo,
    canRedo,
    openWidgetDrawer,
    closeStudio,
  } = useHubWorkspace()
  const [configId, setConfigId] = useState<string | null>(null)
  const { width, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true })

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
    if (page.routePath) {
      setDoc((prev) => restoreBuiltInRoute(prev, page.id))
    } else {
      mutatePageBlocks((blocks) =>
        blocks.map((b, i) => ({
          ...b,
          props: { ...b.props, gridX: 0, gridY: i * 3, gridW: 12, gridH: 3, colSpan: 12 },
        })),
      )
    }
    setConfigId(null)
  }

  if (!editable) {
    return (
      <div className="flex flex-col gap-4" data-testid="hub-inline-view">
        {page.blocks.map((block) => (
          <HubBlockRenderer key={block.id} block={block} liveData={liveData} />
        ))}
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

          <button
            type="button"
            className="hub-chip-btn"
            data-testid="inline-reset-btn"
            onClick={handleReset}
            title={page.routePath ? 'Restore built-in route view' : 'Reset widget grid layout'}
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>{page.routePath ? 'Restore built-in' : 'Reset'}</span>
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
              Open the right widget drawer to add live Ops Brief, Now Strip, Taste Deck, Decision Cards, Screens Wall, or any of the 19 pack widgets.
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
          mounted && width > 0 && (
            <GridLayout
              width={width}
              layout={layout}
              gridConfig={{ cols: 12, rowHeight: DEFAULT_ROW_HEIGHT, margin: [12, 12], containerPadding: [0, 0] }}
              dragConfig={{ enabled: true, handle: '.hub-inline-drag-handle' }}
              resizeConfig={{ enabled: true, handles: ['se'] }}
              onLayoutChange={handleLayoutChange}
            >
              {page.blocks.map((block, idx) => {
                const isConfigOpen = configId === block.id
                return (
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
                          className={`hub-icon-btn${isConfigOpen ? ' text-[var(--accent)]' : ''}`}
                          aria-label="Configure widget"
                          onClick={() => setConfigId(isConfigOpen ? null : block.id)}
                        >
                          <Settings2 size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="hub-icon-btn hover:text-[var(--danger)]"
                          aria-label="Remove widget"
                          onClick={() => {
                            mutatePageBlocks((blocks) => deleteBlockById(blocks, block.id))
                            if (configId === block.id) setConfigId(null)
                          }}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {isConfigOpen && (
                      <div className="hub-inline-config">
                        <label className="flex flex-1 flex-col gap-1 text-[11px] text-[var(--muted)]">
                          <span>Title</span>
                          <input
                            type="text"
                            value={String(block.props.title ?? block.props.label ?? '')}
                            onChange={(e) =>
                              mutatePageBlocks((blocks) =>
                                updateBlockById(blocks, block.id, (b) => ({
                                  ...b,
                                  props: { ...b.props, title: e.target.value },
                                })),
                              )
                            }
                            className="hub-studio-input w-full"
                          />
                        </label>
                        <label className="flex w-20 flex-col gap-1 text-[11px] text-[var(--muted)]">
                          <span>Width</span>
                          <select
                            value={clampColSpan(block.props.gridW ?? block.props.colSpan ?? 12, 12)}
                            onChange={(e) => {
                              const nextW = clampColSpan(e.target.value, 12)
                              mutatePageBlocks((blocks) =>
                                updateBlockById(blocks, block.id, (b) => ({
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
                      </div>
                    )}

                    <div className="hub-inline-card-body">
                      <HubBlockRenderer block={block} liveData={liveData} />
                    </div>
                  </div>
                )
              })}
            </GridLayout>
          )
        )}
      </div>
    </div>
  )
}
