'use client'
import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, BookmarkPlus, Eye, EyeOff, LayoutGrid, Navigation, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react'
import {
  BLOCK_CATALOG,
  DEFAULT_WORKSPACE_DOC,
  makeBlock,
  makePackWidgetBlock,
  moveNavItem,
  type HubBlock,
  type HubBlockType,
  type HubNavItem,
} from '@/lib/hub-workspace-doc'
import { filterPackWidgetGroups, type PackWidgetGroup } from '@/lib/studio-presets'
import { LIVE_STATE_LABEL, mergeProbeStatus, type CatalogPack, type PackProbeRow } from '@/lib/pack-catalog'
import { isIntegrationInstalled, setIntegrationInstalled } from '@/lib/integrations'
import { usePackProbes } from '@/components/usePackProbes'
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
  'Integrations',
] as const

type CategoryFilter = (typeof CATEGORIES)[number]

export function RightWidgetDrawer({
  pageId,
  onClose,
  initialPacks,
  initialProbes,
}: {
  pageId: string
  onClose: () => void
  initialPacks?: readonly PackWidgetGroup[]
  initialProbes?: readonly PackProbeRow[]
}) {
  const { doc, setDoc, drawerTab, setDrawerTab, savePageBlueprint, applyPageBlueprint, deletePageBlueprint } = useHubWorkspace()
  const { packs, source } = usePackWidgetsCatalog(initialPacks)
  const { probes } = usePackProbes(initialProbes)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<CategoryFilter>('All')
  const [addedNotice, setAddedNotice] = useState<string | null>(null)
  const [bpName, setBpName] = useState('')
  const [newGroupName, setNewGroupName] = useState('')
  const blueprints = doc.blueprints ?? []

  const updateNavItem = (id: string, patch: Partial<HubNavItem>) => {
    setDoc((prev) => ({
      ...prev,
      navItems: prev.navItems.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }))
  }

  const nudgeNavItem = (id: string, delta: -1 | 1) => {
    const target = doc.navItems.find((i) => i.id === id)
    if (!target) return
    const groupItems = doc.navItems.filter((i) => i.group === target.group)
    const idx = groupItems.findIndex((i) => i.id === id)
    const nextIdx = idx + delta
    if (idx < 0 || nextIdx < 0 || nextIdx >= groupItems.length) return
    setDoc((prev) => ({
      ...prev,
      navItems: moveNavItem(prev.navItems, id, target.group, nextIdx),
    }))
  }

  const moveNavToGroup = (id: string, targetGroup: string) => {
    const groupCount = doc.navItems.filter((i) => i.group === targetGroup).length
    setDoc((prev) => ({
      ...prev,
      navItems: moveNavItem(prev.navItems, id, targetGroup, groupCount),
    }))
  }

  const addNavGroup = () => {
    const label = newGroupName.trim()
    if (!label) return
    const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `group-${Date.now()}`
    if (id === 'top' || doc.navGroups.some((g) => g.id === id)) return
    setDoc((prev) => ({
      ...prev,
      navGroups: [...prev.navGroups, { id, label, icon: 'Folder' }],
    }))
    setNewGroupName('')
  }

  const resetNavDefaults = () => {
    setDoc((prev) => ({
      ...prev,
      navGroups: DEFAULT_WORKSPACE_DOC.navGroups.map((g) => ({ ...g })),
      navItems: DEFAULT_WORKSPACE_DOC.navItems.map((i) => ({ ...i })),
    }))
  }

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

  const appendBlock = (block: HubBlock, label: string, installId?: string) => {
    setDoc((prev) => {
      const next = installId ? setIntegrationInstalled(prev, installId, true) : prev
      return { ...next, pages: next.pages.map((p) => (p.id === pageId ? { ...p, blocks: [...p.blocks, block] } : p)) }
    })
    setAddedNotice(`Added ${label}`)
    window.setTimeout(() => setAddedNotice(null), 1600)
  }

  const filteredBlocks = useMemo(() => {
    if (category === 'Integrations') return []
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
    if (category !== 'All' && category !== 'Integrations') return []
    return mergeProbeStatus(filterPackWidgetGroups(packs, query, 'all'), probes)
  }, [category, packs, probes, query])

  const integrationSections = [
    { id: 'installed', title: 'Installed Integrations', packs: filteredPacks.filter((p) => isIntegrationInstalled(doc, p)) },
    { id: 'available', title: 'Available Integrations (Install to Unlock)', packs: filteredPacks.filter((p) => !isIntegrationInstalled(doc, p)) },
  ]

  const addIntegrationWidget = (group: CatalogPack, w: CatalogPack['widgets'][number], installing: boolean) => {
    const block = makePackWidgetBlock(
      { pack_id: group.pack_id, name: group.name, status: group.status, source, measured: group.measured },
      {
        id: w.id,
        title: w.title,
        primitive: w.primitive,
        description: typeof w.description === 'string' ? w.description : `${group.name} widget`,
      },
      4,
    )
    appendBlock(block, installing ? `${w.title} (installed ${group.name})` : w.title, installing ? group.pack_id : undefined)
  }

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
        <div className="flex items-center gap-1.5" role="tablist" aria-label="Drawer mode">
          <button
            type="button"
            role="tab"
            aria-selected={drawerTab === 'widgets'}
            data-testid="right-drawer-tab-widgets"
            className={`hub-chip-btn${drawerTab === 'widgets' ? ' active' : ''}`}
            onClick={() => setDrawerTab('widgets')}
          >
            <LayoutGrid size={13} aria-hidden="true" />
            <span>Widgets</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={drawerTab === 'nav'}
            data-testid="right-drawer-tab-nav"
            className={`hub-chip-btn${drawerTab === 'nav' ? ' active' : ''}`}
            onClick={() => setDrawerTab('nav')}
          >
            <Navigation size={13} aria-hidden="true" />
            <span>Nav Bar</span>
          </button>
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

      {drawerTab === 'nav' ? (
        <div className="hub-rwd-scroll" data-testid="right-nav-editor">
          <div className="hub-rwd-section">
            <div className="hub-rwd-section-title">
              <span>Sidebar Navigation</span>
              <button type="button" className="hub-chip-btn" onClick={resetNavDefaults} title="Reset sidebar nav to defaults">
                <RotateCcw size={11} aria-hidden="true" />
                <span>Reset</span>
              </button>
            </div>
            <div className="mb-2 flex gap-1.5">
              <input
                type="text"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') addNavGroup()
                }}
                placeholder="New drawer name…"
                aria-label="New sidebar drawer name"
                className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-1 text-xs text-[var(--text)]"
              />
              <button type="button" className="hub-btn-primary text-xs" onClick={addNavGroup} disabled={!newGroupName.trim()}>
                <Plus size={12} aria-hidden="true" />
                <span>Drawer</span>
              </button>
            </div>

            {[{ id: 'top', label: 'Pinned (Top)' }, ...doc.navGroups].map((grp) => {
              const items = doc.navItems.filter((i) => i.group === grp.id)
              return (
                <div key={grp.id} className="mb-3">
                  <div className="mb-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                    <span>{grp.label}</span>
                    <span>{items.length}</span>
                  </div>
                  <div className="hub-rwd-list">
                    {items.map((item, idx) => (
                      <div key={item.id} className="hub-rwd-item" style={{ alignItems: 'center', gap: '6px' }}>
                        <div className="min-w-0 flex-1">
                          <input
                            type="text"
                            value={item.label}
                            aria-label={`Rename ${item.label}`}
                            onChange={(e) => updateNavItem(item.id, { label: e.target.value })}
                            className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-xs font-medium text-[var(--text)] focus:border-[var(--accent)] focus:bg-[var(--surface-subtle)]"
                          />
                          <div className="mt-0.5 flex items-center gap-1.5">
                            <span className="truncate text-[10px] text-[var(--muted)]">{item.href}</span>
                            <select
                              aria-label={`Move ${item.label} to drawer`}
                              value={item.group}
                              onChange={(e) => moveNavToGroup(item.id, e.target.value)}
                              className="rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-1 py-0.5 text-[10px] text-[var(--text)]"
                            >
                              <option value="top">Pinned</option>
                              {doc.navGroups.map((g) => (
                                <option key={g.id} value={g.id}>{g.label}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button type="button" className="hub-icon-btn" aria-label={`Move ${item.label} up`} disabled={idx === 0} onClick={() => nudgeNavItem(item.id, -1)}>
                            <ArrowUp size={12} aria-hidden="true" />
                          </button>
                          <button type="button" className="hub-icon-btn" aria-label={`Move ${item.label} down`} disabled={idx === items.length - 1} onClick={() => nudgeNavItem(item.id, 1)}>
                            <ArrowDown size={12} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="hub-icon-btn"
                            aria-label={item.hidden ? `Show ${item.label}` : `Hide ${item.label}`}
                            title={item.hidden ? 'Show in sidebar' : 'Hide from sidebar'}
                            onClick={() => updateNavItem(item.id, { hidden: !item.hidden })}
                          >
                            {item.hidden ? <EyeOff size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        <>
      <div className="hub-rwd-search">
        <Search size={13} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={packs.length > 0 ? `Search widgets & ${packs.length} integrations…` : 'Search widgets & integrations…'}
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

        {filteredPacks.length > 0 &&
          integrationSections.map((section) => (
            <div key={section.id} className="hub-rwd-section" data-testid={`drawer-integrations-${section.id}`}>
              <div className="hub-rwd-section-title">
                {section.title} ({section.packs.length})
              </div>
              {section.packs.length === 0 ? (
                <p className="m-0 text-[11px] text-[var(--muted)]">
                  {section.id === 'installed' ? 'No integration installed yet.' : 'Every matching integration is installed.'}
                </p>
              ) : (
                <div className="hub-rwd-list">
                  {section.packs.map((group) =>
                    group.widgets.map((w) => (
                      <button
                        key={`${group.pack_id}:${w.id}`}
                        type="button"
                        data-testid={`drawer-add-pack-${group.pack_id}-${w.id}`}
                        className="hub-rwd-item"
                        onClick={() => addIntegrationWidget(group, w, section.id === 'available')}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-[var(--text)]">{w.title}</span>
                            <span className="hub-rwd-badge">{group.name}</span>
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-[var(--muted)]">
                            {section.id === 'available' ? 'Install & Add Widget' : `${w.primitive} · ${LIVE_STATE_LABEL[group.live]}`}
                          </div>
                        </div>
                        <Plus size={14} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
                      </button>
                    )),
                  )}
                </div>
              )}
            </div>
          ))}

        {filteredBlocks.length === 0 && filteredPacks.length === 0 && (
          <div className="p-4 text-center text-xs text-[var(--muted)]">
            No widgets match &ldquo;{query}&rdquo;.
          </div>
        )}
      </div>
        </>
      )}
    </aside>
  )
}
