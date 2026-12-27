'use client'
import { useEffect, useMemo, useState } from 'react'
import { BookmarkPlus, LayoutGrid, Plus, Search, Trash2, X } from 'lucide-react'
import {
  BLOCK_CATALOG,
  makeBlock,
  makePackWidgetBlock,
  type HubBlock,
  type HubBlockType,
} from '@/lib/hub-workspace-doc'
import { filterPackWidgetGroups } from '@/lib/studio-presets'
import { usePackWidgetsCatalog } from './PackWidgetBlock'
import { useHubWorkspace } from './HubWorkspaceProvider'

const CATEGORIES = [
  'All',
  'Agent Profile',
  'Live Features',
  'Data & BI',
  'X-Motion & Agents',
  'Layout',
  'Drawings & Notes',
  'Packs',
] as const

type CategoryFilter = (typeof CATEGORIES)[number]

export function RightWidgetDrawer({
  pageId,
  onClose,
}: {
  pageId: string
  onClose: () => void
}) {
  const { doc, setDoc, savePageBlueprint, applyPageBlueprint, deletePageBlueprint } = useHubWorkspace()
  const { packs, source } = usePackWidgetsCatalog()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<CategoryFilter>('All')
  const [addedNotice, setAddedNotice] = useState<string | null>(null)
  const [bpName, setBpName] = useState('')
  const blueprints = doc.blueprints ?? []

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const appendBlock = (block: HubBlock, label: string) => {
    setDoc((prev) => ({
      ...prev,
      pages: prev.pages.map((p) => (p.id === pageId ? { ...p, blocks: [...p.blocks, block] } : p)),
    }))
    setAddedNotice(`Added ${label}`)
    window.setTimeout(() => setAddedNotice(null), 1600)
  }

  const filteredBlocks = useMemo(() => {
    if (category === 'Packs') return []
    const q = query.trim().toLowerCase()
    return BLOCK_CATALOG.filter((entry) => {
      if (category !== 'All' && entry.category !== category) return false
      if (!q) return true
      return (
        entry.label.toLowerCase().includes(q) ||
        entry.desc.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q) ||
        entry.type.toLowerCase().includes(q)
      )
    })
  }, [category, query])

  const filteredPacks = useMemo(() => {
    if (category !== 'All' && category !== 'Packs') return []
    return filterPackWidgetGroups(packs, query, 'all')
  }, [category, packs, query])

  const addCatalogBlock = (type: HubBlockType, label: string) => {
    appendBlock(makeBlock(type), label)
  }

  return (
    <aside
      className="hub-right-widget-drawer"
      data-testid="right-widget-drawer"
      data-dock="right"
      role="complementary"
      aria-label="Widget Catalog Drawer"
    >
      <div className="hub-rwd-head">
        <div className="flex items-center gap-2">
          <LayoutGrid size={15} className="text-[var(--accent)]" aria-hidden="true" />
          <span className="text-sm font-semibold text-[var(--text)]">Add Widget</span>
        </div>
        <button
          type="button"
          className="hub-icon-btn"
          data-testid="right-widget-drawer-close"
          aria-label="Close widget drawer"
          title="Close (Esc)"
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="hub-rwd-search">
        <Search size={13} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={packs.length > 0 ? `Search widgets & ${packs.length} packs…` : 'Search widgets & packs…'}
          aria-label="Search widgets"
          data-testid="right-widget-drawer-search"
        />
      </div>

      <div className="hub-rwd-cats" role="tablist" aria-label="Widget categories">
        {CATEGORIES.map((cat) => (
          <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={category === cat}
            onClick={() => setCategory(cat)}
            className={`hub-chip-btn${category === cat ? ' active' : ''}`}
          >
            {cat}
          </button>
        ))}
      </div>

      {addedNotice && (
        <div className="hub-rwd-notice" role="status" data-testid="right-widget-drawer-notice">
          {addedNotice}
        </div>
      )}

      <div className="hub-rwd-body">
        <div className="hub-rwd-section" data-testid="drawer-blueprints-section">
          <div className="hub-rwd-section-title">Page Blueprints ({blueprints.length})</div>
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              const trimmed = bpName.trim()
              if (!trimmed) return
              savePageBlueprint(pageId, trimmed)
              setBpName('')
              setAddedNotice(`Saved blueprint "${trimmed}"`)
              window.setTimeout(() => setAddedNotice(null), 1600)
            }}
          >
            <input
              type="text"
              value={bpName}
              onChange={(e) => setBpName(e.target.value)}
              placeholder="Save current page as…"
              aria-label="Blueprint name"
              className="hub-studio-input flex-1 text-xs"
              data-testid="drawer-blueprint-name-input"
            />
            <button
              type="submit"
              className="hub-chip-btn active"
              disabled={!bpName.trim()}
              data-testid="drawer-blueprint-save-btn"
            >
              <BookmarkPlus size={12} aria-hidden="true" />
              <span>Save</span>
            </button>
          </form>
          {blueprints.length > 0 && (
            <div className="hub-rwd-list">
              {blueprints.map((bp) => (
                <div key={bp.id} className="hub-rwd-item" data-testid={`drawer-blueprint-${bp.id}`}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-[var(--text)]">{bp.name}</div>
                    <div className="text-[11px] text-[var(--muted)]">{bp.blocks.length} widgets</div>
                  </div>
                  <button
                    type="button"
                    className="hub-chip-btn"
                    onClick={() => {
                      applyPageBlueprint(pageId, bp.id)
                      setAddedNotice(`Applied "${bp.name}"`)
                      window.setTimeout(() => setAddedNotice(null), 1600)
                    }}
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    className="hub-icon-btn"
                    aria-label={`Delete blueprint ${bp.name}`}
                    onClick={() => deletePageBlueprint(bp.id)}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {filteredBlocks.length > 0 && (
          <div className="hub-rwd-section">
            <div className="hub-rwd-section-title">Widgets ({filteredBlocks.length})</div>
            <div className="hub-rwd-list">
              {filteredBlocks.map((entry) => (
                <button
                  key={entry.type}
                  type="button"
                  data-testid={`drawer-add-${entry.type}`}
                  className="hub-rwd-item"
                  onClick={() => addCatalogBlock(entry.type, entry.label)}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-[var(--text)]">{entry.label}</span>
                      <span className="hub-rwd-badge">{entry.category}</span>
                    </div>
                    <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[var(--muted)]">
                      {entry.desc}
                    </div>
                  </div>
                  <Plus size={14} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        )}

        {filteredPacks.length > 0 && (
          <div className="hub-rwd-section">
            <div className="hub-rwd-section-title">
              Pack Telemetry ({filteredPacks.length} packs · {source})
            </div>
            <div className="hub-rwd-list">
              {filteredPacks.map((group) =>
                group.widgets.map((w) => (
                  <button
                    key={`${group.pack_id}:${w.id}`}
                    type="button"
                    data-testid={`drawer-add-pack-${group.pack_id}-${w.id}`}
                    className="hub-rwd-item"
                    onClick={() =>
                      appendBlock(
                        makePackWidgetBlock(
                          {
                            pack_id: group.pack_id,
                            name: group.name,
                            status: group.status,
                            source,
                            measured: group.measured,
                          },
                          {
                            id: w.id,
                            title: w.title,
                            primitive: w.primitive,
                            description: typeof w.description === 'string' ? w.description : `${group.name} widget`,
                          },
                          4,
                        ),
                        w.title,
                      )
                    }
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-[var(--text)]">{w.title}</span>
                        <span className="hub-rwd-badge">{group.name}</span>
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[var(--muted)]">
                        {w.primitive} · {group.status || 'manifest_ready'}
                      </div>
                    </div>
                    <Plus size={14} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
                  </button>
                )),
              )}
            </div>
          </div>
        )}

        {filteredBlocks.length === 0 && filteredPacks.length === 0 && (
          <div className="p-4 text-center text-xs text-[var(--muted)]">
            No widgets match &ldquo;{query}&rdquo;.
          </div>
        )}
      </div>
    </aside>
  )
}
