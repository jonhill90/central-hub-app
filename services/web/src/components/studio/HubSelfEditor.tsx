'use client'
import { useState } from 'react'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BarChart3,
  Bell,
  BookA,
  BookOpen,
  Bot,
  Check,
  Cloud,
  Code2,
  Compass,
  Cpu,
  Database,
  Download,
  Eye,
  EyeOff,
  Flame,
  Folder,
  FolderPlus,
  GitBranch,
  Globe,
  Hammer,
  Heart,
  Home,
  KeyRound,
  Layers,
  LayoutDashboard,
  ListChecks,
  Lock,
  MessageSquare,
  Minus,
  Monitor,
  Navigation,
  Palette,
  Plug,
  Plus,
  Radar,
  Redo2,
  RotateCcw,
  Server,
  Settings,
  Shield,
  Smartphone,
  Sparkles,
  Star,
  Tablet,
  Terminal,
  Trash2,
  Undo2,
  UserRound,
  Waypoints,
  Workflow,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  BLOCK_CATALOG,
  HUB_ICON_NAMES,
  deleteBlockById,
  duplicateBlockById,
  findBlockById,
  insertBlockInColumn,
  makeBlock,
  moveBlockById,
  updateBlockById,
  type HubBlock,
  type HubBlockType,
  type HubNavGroup,
  type HubNavItem,
  type HubThemePreset,
} from '@/lib/hub-workspace-doc'
import type { TinkerLiveData } from '@/lib/tinker-data'
import { HubBlockRenderer } from './HubBlockRenderer'
import { useHubWorkspace } from './HubWorkspaceProvider'

export const HUB_ICONS: Record<string, LucideIcon> = {
  home: Home,
  dashboard: LayoutDashboard,
  chat: MessageSquare,
  tasks: ListChecks,
  bot: Bot,
  book: BookOpen,
  server: Server,
  activity: Activity,
  workflow: Workflow,
  cpu: Cpu,
  shield: Shield,
  plug: Plug,
  waypoints: Waypoints,
  booka: BookA,
  layers: Layers,
  hammer: Hammer,
  settings: Settings,
  user: UserRound,
  terminal: Terminal,
  monitor: Monitor,
  cloud: Cloud,
  database: Database,
  globe: Globe,
  folder: Folder,
  code: Code2,
  chart: BarChart3,
  git: GitBranch,
  sparkles: Sparkles,
  flame: Flame,
  wrench: Wrench,
  key: KeyRound,
  lock: Lock,
  bell: Bell,
  compass: Compass,
  radar: Radar,
  star: Star,
  heart: Heart,
}

type LeftTab = 'blocks' | 'outline' | 'nav'
type ViewportMode = 'desktop' | 'tablet' | 'phone'

const THEMES: Array<{ id: HubThemePreset; label: string; swatch: string }> = [
  { id: 'paperclip', label: 'Paperclip Matte', swatch: 'var(--swatch-paperclip)' },
  { id: 'hill90', label: 'Slate Dark', swatch: 'var(--swatch-hill90)' },
  { id: 'github', label: 'GitHub Dark', swatch: 'var(--swatch-github)' },
  { id: 'azure', label: 'Azure Portal', swatch: 'var(--swatch-azure)' },
  { id: 'light', label: 'Clean Light', swatch: 'var(--swatch-light)' },
]

export function HubSelfEditor({ liveData }: { liveData: TinkerLiveData }) {
  const {
    doc,
    setDoc,
    undo,
    redo,
    canUndo,
    canRedo,
    resetWorkspace,
    studioPageId,
    setStudioPageId,
    closeStudio,
  } = useHubWorkspace()

  const [leftTab, setLeftTab] = useState<LeftTab>('blocks')
  const [viewport, setViewport] = useState<ViewportMode>('desktop')
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null)
  const [selectedNavItemId, setSelectedNavItemId] = useState<string | null>(null)
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null)
  const [creatingPage, setCreatingPage] = useState(false)
  const [newPageName, setNewPageName] = useState('')
  const [newDrawerName, setNewDrawerName] = useState('')

  const activePage = doc.pages.find((p) => p.id === studioPageId || p.slug === studioPageId) || doc.pages[0]
  const selectedBlock = selectedBlockId ? findBlockById(activePage.blocks, selectedBlockId) : null
  const selectedNavItem = selectedNavItemId ? doc.navItems.find((n) => n.id === selectedNavItemId) || null : null
  const selectedGroup = selectedGroupId ? doc.navGroups.find((g) => g.id === selectedGroupId) || null : null

  const updateActiveBlocks = (fn: (blocks: HubBlock[]) => HubBlock[]) => {
    setDoc((prev) => ({
      ...prev,
      pages: prev.pages.map((p) => (p.id === activePage.id ? { ...p, blocks: fn(p.blocks) } : p)),
    }))
  }

  const addBlock = (type: HubBlockType) => {
    const blk = makeBlock(type)
    if (selectedBlock && selectedBlock.type === 'Columns') {
      updateActiveBlocks((blocks) => insertBlockInColumn(blocks, selectedBlock.id, 0, blk))
    } else {
      updateActiveBlocks((blocks) => [...blocks, blk])
    }
    setSelectedBlockId(blk.id)
    setSelectedNavItemId(null)
    setSelectedGroupId(null)
  }

  const createNewPage = (pinToNav = false) => {
    const name = newPageName.trim()
    if (!name) return
    const slug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `page-${Date.now()}`
    const id = `page-${slug}-${Date.now().toString(36)}`
    const page = {
      id,
      slug,
      name,
      kind: (pinToNav ? 'custom' : 'dashboard') as 'custom' | 'dashboard',
      blocks: [
        {
          id: `hdr-${id}`,
          type: 'PageHeader' as const,
          props: {
            title: name,
            subtitle: 'Custom Central Hub page built natively',
            badge: 'Custom',
            ctaLabel: '',
            ctaHref: '/',
          },
        },
      ],
    }
    setDoc((prev) => ({
      ...prev,
      pages: [...prev.pages, page],
      navItems: pinToNav
        ? [
            ...prev.navItems,
            {
              id: `nav-${id}`,
              label: name,
              href: `/p/${slug}`,
              icon: 'layers',
              group: 'core',
              pageId: id,
            },
          ]
        : prev.navItems,
    }))
    setStudioPageId(id)
    setNewPageName('')
    setCreatingPage(false)
    setSelectedBlockId(null)
  }

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'central-hub-workspace-v1.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  /* Nav mutation helpers */
  const updateNavItem = (id: string, patch: Partial<HubNavItem>) => {
    setDoc((prev) => ({
      ...prev,
      navItems: prev.navItems.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }))
  }

  const moveNavItem = (id: string, delta: -1 | 1) => {
    setDoc((prev) => {
      const target = prev.navItems.find((i) => i.id === id)
      if (!target) return prev
      const groupItems = prev.navItems.filter((i) => i.group === target.group)
      const idx = groupItems.findIndex((i) => i.id === id)
      const nextIdx = idx + delta
      if (nextIdx < 0 || nextIdx >= groupItems.length) return prev
      const swapWith = groupItems[nextIdx]
      const iA = prev.navItems.findIndex((i) => i.id === id)
      const iB = prev.navItems.findIndex((i) => i.id === swapWith.id)
      const copy = [...prev.navItems]
      ;[copy[iA], copy[iB]] = [copy[iB], copy[iA]]
      return { ...prev, navItems: copy }
    })
  }

  const deleteNavItem = (id: string) => {
    setDoc((prev) => ({ ...prev, navItems: prev.navItems.filter((i) => i.id !== id) }))
    if (selectedNavItemId === id) setSelectedNavItemId(null)
  }

  const addDividerToGroup = (group: string) => {
    const id = `div-${Date.now().toString(36)}`
    setDoc((prev) => ({
      ...prev,
      navItems: [...prev.navItems, { id, label: 'Divider', href: '#', icon: 'layers', group, kind: 'divider' }],
    }))
  }

  const addDrawer = () => {
    const label = newDrawerName.trim()
    if (!label) return
    const id =
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `drawer-${Date.now().toString(36)}`
    if (doc.navGroups.some((g) => g.id === id)) return
    const nextGroup: HubNavGroup = { id, label, icon: 'folder', defaultOpen: true }
    setDoc((prev) => ({ ...prev, navGroups: [...prev.navGroups, nextGroup] }))
    setNewDrawerName('')
    setSelectedGroupId(id)
    setSelectedNavItemId(null)
    setSelectedBlockId(null)
  }

  const updateGroup = (id: string, patch: Partial<HubNavGroup>) => {
    setDoc((prev) => ({
      ...prev,
      navGroups: prev.navGroups.map((g) => (g.id === id ? { ...g, ...patch } : g)),
    }))
  }

  const deleteGroup = (id: string) => {
    setDoc((prev) => ({
      ...prev,
      navGroups: prev.navGroups.filter((g) => g.id !== id),
      navItems: prev.navItems.map((i) => (i.group === id ? { ...i, group: 'core' } : i)),
    }))
    if (selectedGroupId === id) setSelectedGroupId(null)
  }

  const renderOutline = (blocks: HubBlock[], depth = 0) =>
    blocks.map((b) => (
      <div key={b.id}>
        <div
          onClick={() => {
            setSelectedBlockId(b.id)
            setSelectedNavItemId(null)
            setSelectedGroupId(null)
          }}
          style={{ paddingLeft: 10 + depth * 14 }}
          className={`flex cursor-pointer items-center justify-between gap-2 rounded-md py-1.5 pr-2 text-xs transition-colors ${
            selectedBlockId === b.id
              ? 'bg-[var(--accent-soft)] font-medium text-[var(--text)]'
              : 'text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
          }`}
        >
          <span className="truncate">
            {b.type}
            {b.props.title ? ` · ${String(b.props.title)}` : b.props.label ? ` · ${String(b.props.label)}` : ''}
          </span>
          <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="hub-icon-btn" onClick={() => updateActiveBlocks((bs) => moveBlockById(bs, b.id, -1))}>
              <ArrowUp size={11} />
            </button>
            <button type="button" className="hub-icon-btn" onClick={() => updateActiveBlocks((bs) => moveBlockById(bs, b.id, 1))}>
              <ArrowDown size={11} />
            </button>
            <button
              type="button"
              className="hub-icon-btn hover:text-[var(--danger)]"
              onClick={() => {
                updateActiveBlocks((bs) => deleteBlockById(bs, b.id))
                if (selectedBlockId === b.id) setSelectedBlockId(null)
              }}
            >
              <Trash2 size={11} />
            </button>
          </div>
        </div>
        {b.slots &&
          b.slots.map((col, ci) => (
            <div key={`${b.id}-c${ci}`}>
              <div style={{ paddingLeft: 20 + depth * 14 }} className="py-0.5 text-[10px] font-mono uppercase text-[var(--muted)] opacity-70">
                Col {ci + 1}
              </div>
              {renderOutline(col, depth + 2)}
            </div>
          ))}
      </div>
    ))

  const categories: Array<BlockCategory> = ['Layout', 'Data & BI', 'X-Motion & Agents', 'Drawings & Notes']
  const canvasWidth = viewport === 'phone' ? 390 : viewport === 'tablet' ? 768 : undefined

  return (
    <div className="hub-studio-overlay" role="dialog" aria-modal="true" aria-label="Central Hub Native Platform Studio">
      {/* Top Studio Bar */}
      <div className="hub-studio-topbar">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-tight text-[var(--text)]">
            <Sparkles size={14} className="text-[var(--accent)]" />
            Central Hub Studio
          </span>
          <span className="hub-vsep" />
          <select
            aria-label="Select page to edit"
            value={activePage.id}
            onChange={(e) => {
              setStudioPageId(e.target.value)
              setSelectedBlockId(null)
            }}
            className="hub-studio-select"
          >
            {doc.pages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.kind})
              </option>
            ))}
          </select>

          {creatingPage ? (
            <div className="flex items-center gap-1.5">
              <input
                autoFocus
                value={newPageName}
                onChange={(e) => setNewPageName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') createNewPage(true)
                  if (e.key === 'Escape') setCreatingPage(false)
                }}
                placeholder="New page name…"
                className="hub-studio-input w-36"
              />
              <button type="button" onClick={() => createNewPage(true)} className="hub-btn-primary text-[11px]">
                Add to Nav
              </button>
              <button type="button" onClick={() => setCreatingPage(false)} className="hub-icon-btn">
                <X size={13} />
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setCreatingPage(true)} className="hub-chip-btn">
              <Plus size={12} /> New Page
            </button>
          )}
        </div>

        {/* Center Viewport Switcher */}
        <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5">
          {(
            [
              { id: 'desktop', label: 'Desktop', Icon: Monitor },
              { id: 'tablet', label: 'Tablet', Icon: Tablet },
              { id: 'phone', label: 'Phone', Icon: Smartphone },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setViewport(id)}
              className={`hub-chip-btn border-0 ${viewport === id ? 'active' : ''}`}
            >
              <Icon size={13} /> {label}
            </button>
          ))}
        </div>

        {/* Right Actions */}
        <div className="flex items-center gap-1.5">
          <button type="button" disabled={!canUndo} onClick={undo} title="Undo (⌘Z)" className="hub-icon-btn disabled:opacity-30">
            <Undo2 size={14} />
          </button>
          <button type="button" disabled={!canRedo} onClick={redo} title="Redo (⌘⇧Z)" className="hub-icon-btn disabled:opacity-30">
            <Redo2 size={14} />
          </button>
          <span className="hub-vsep" />
          <button type="button" onClick={exportJson} title="Export HubWorkspaceDoc JSON" className="hub-chip-btn">
            <Download size={12} /> JSON
          </button>
          <button type="button" onClick={resetWorkspace} title="Reset to default workspace" className="hub-chip-btn">
            <RotateCcw size={12} /> Reset
          </button>
          <button type="button" onClick={closeStudio} className="hub-btn-primary">
            <Check size={14} /> Done
          </button>
        </div>
      </div>

      {/* 3-Pane Body */}
      <div className="hub-studio-body">
        {/* LEFT PANE: Blocks | Outline | Sidebar & Nav */}
        <aside className="hub-studio-left">
          <div className="flex border-b border-[var(--border)] p-1.5 gap-1">
            {(
              [
                { id: 'blocks', label: 'Blocks', Icon: Plus },
                { id: 'outline', label: 'Tree', Icon: Layers },
                { id: 'nav', label: 'Nav', Icon: Navigation },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setLeftTab(id)}
                style={{ padding: '6px 6px', minWidth: 0 }}
                className={`flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-md text-[11.5px] font-medium transition-colors border-0 ${
                  leftTab === id
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'bg-transparent text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
                }`}
              >
                <Icon size={12} className="shrink-0" /> <span className="truncate">{label}</span>
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-3">
            {leftTab === 'blocks' && (
              <div className="flex flex-col gap-4">
                {categories.map((cat) => (
                  <div key={cat}>
                    <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--muted)]">{cat}</div>
                    <div className="flex flex-col gap-1.5">
                      {BLOCK_CATALOG.filter((b) => b.category === cat).map((entry) => (
                        <button
                          key={entry.type}
                          type="button"
                          onClick={() => addBlock(entry.type)}
                          className="group flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--raised)]"
                        >
                          <div className="flex w-full items-center justify-between text-xs font-medium text-[var(--text)]">
                            <span>{entry.label}</span>
                            <Plus size={12} className="text-[var(--muted)] group-hover:text-[var(--accent)]" />
                          </div>
                          <span className="text-[11px] leading-snug text-[var(--muted)]">{entry.desc}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {leftTab === 'outline' && (
              <div className="flex flex-col gap-1">
                <div className="mb-2 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                  Page Blocks ({activePage.blocks.length})
                </div>
                {renderOutline(activePage.blocks)}
              </div>
            )}

            {leftTab === 'nav' && (
              <div className="flex flex-col gap-4">
                {/* Core Top Items */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--muted)]">Top Core Rail</span>
                    <button type="button" onClick={() => addDividerToGroup('core')} className="hub-chip-btn text-[10.5px]">
                      <Minus size={11} /> Divider
                    </button>
                  </div>
                  <div className="flex flex-col gap-1">
                    {doc.navItems
                      .filter((i) => i.group === 'core')
                      .map((item) => {
                        const Icon = HUB_ICONS[item.icon] || Home
                        const selected = selectedNavItemId === item.id
                        return (
                          <div
                            key={item.id}
                            onClick={() => {
                              setSelectedNavItemId(item.id)
                              setSelectedBlockId(null)
                              setSelectedGroupId(null)
                            }}
                            className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                              selected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                                : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--border-strong)]'
                            } ${item.hidden ? 'opacity-45' : ''}`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              {item.kind === 'divider' ? (
                                <Minus size={14} className="text-[var(--muted)]" />
                              ) : (
                                <Icon size={15} className="shrink-0 text-[var(--accent)]" />
                              )}
                              <span className="truncate">{item.kind === 'divider' ? '— Divider —' : item.label}</span>
                            </span>
                            <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                              <button type="button" className="hub-icon-btn" onClick={() => moveNavItem(item.id, -1)}>
                                <ArrowUp size={11} />
                              </button>
                              <button type="button" className="hub-icon-btn" onClick={() => moveNavItem(item.id, 1)}>
                                <ArrowDown size={11} />
                              </button>
                              <button
                                type="button"
                                className="hub-icon-btn"
                                onClick={() => updateNavItem(item.id, { hidden: !item.hidden })}
                              >
                                {item.hidden ? <EyeOff size={11} /> : <Eye size={11} />}
                              </button>
                            </div>
                          </div>
                        )
                      })}
                  </div>
                </div>

                {/* Drawers */}
                {doc.navGroups.map((group) => {
                  const GIcon = HUB_ICONS[group.icon] || Folder
                  const gItems = doc.navItems.filter((i) => i.group === group.id)
                  return (
                    <div key={group.id}>
                      <div
                        onClick={() => {
                          setSelectedGroupId(group.id)
                          setSelectedNavItemId(null)
                          setSelectedBlockId(null)
                        }}
                        className={`mb-1.5 flex cursor-pointer items-center justify-between rounded-md px-2 py-1 text-xs font-semibold ${
                          selectedGroupId === group.id
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <GIcon size={14} /> {group.label} ({gItems.length})
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            addDividerToGroup(group.id)
                          }}
                          className="hub-chip-btn text-[10px]"
                        >
                          <Minus size={10} /> Div
                        </button>
                      </div>
                      <div className="ml-2 flex flex-col gap-1 border-l border-[var(--border)] pl-2">
                        {gItems.map((item) => {
                          const Icon = HUB_ICONS[item.icon] || Compass
                          const selected = selectedNavItemId === item.id
                          return (
                            <div
                              key={item.id}
                              onClick={() => {
                                setSelectedNavItemId(item.id)
                                setSelectedBlockId(null)
                                setSelectedGroupId(null)
                              }}
                              className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                                selected
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--border-strong)]'
                              } ${item.hidden ? 'opacity-45' : ''}`}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                {item.kind === 'divider' ? (
                                  <Minus size={13} className="text-[var(--muted)]" />
                                ) : (
                                  <Icon size={14} className="shrink-0 text-[var(--muted)]" />
                                )}
                                <span className="truncate">{item.kind === 'divider' ? '— Divider —' : item.label}</span>
                              </span>
                              <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                                <button type="button" className="hub-icon-btn" onClick={() => moveNavItem(item.id, -1)}>
                                  <ArrowUp size={11} />
                                </button>
                                <button type="button" className="hub-icon-btn" onClick={() => moveNavItem(item.id, 1)}>
                                  <ArrowDown size={11} />
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}

                {/* Add Drawer */}
                <div className="rounded-lg border border-dashed border-[var(--border-strong)] p-2.5">
                  <div className="mb-1.5 text-[11px] font-medium text-[var(--muted)]">Add Nav Drawer</div>
                  <div className="flex gap-1.5">
                    <input
                      value={newDrawerName}
                      onChange={(e) => setNewDrawerName(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && addDrawer()}
                      placeholder="e.g. Labs, Trading…"
                      className="hub-studio-input flex-1"
                    />
                    <button type="button" onClick={addDrawer} className="hub-chip-btn">
                      <FolderPlus size={12} /> Add
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* CENTER CANVAS */}
        <div
          className="hub-studio-canvas"
          onClick={() => {
            setSelectedBlockId(null)
            setSelectedNavItemId(null)
            setSelectedGroupId(null)
          }}
        >
          <div
            className="mx-auto flex w-full flex-col gap-4 transition-all duration-200"
            style={{
              maxWidth: canvasWidth ? `${canvasWidth}px` : '100%',
              border: canvasWidth ? '1px solid var(--border)' : undefined,
              borderRadius: canvasWidth ? '14px' : undefined,
              padding: canvasWidth ? '18px' : '4px',
              background: canvasWidth ? 'var(--bg)' : undefined,
            }}
          >
            {activePage.blocks.map((block) => (
              <HubBlockRenderer
                key={block.id}
                block={block}
                liveData={liveData}
                edit={{
                  selectedId: selectedBlockId,
                  onSelect: (id) => {
                    setSelectedBlockId(id)
                    setSelectedNavItemId(null)
                    setSelectedGroupId(null)
                  },
                  onMove: (id, delta) => updateActiveBlocks((bs) => moveBlockById(bs, id, delta)),
                  onDuplicate: (id) => updateActiveBlocks((bs) => duplicateBlockById(bs, id)),
                  onDelete: (id) => {
                    updateActiveBlocks((bs) => deleteBlockById(bs, id))
                    if (selectedBlockId === id) setSelectedBlockId(null)
                  },
                  onAddInColumn: (parentId, colIdx, type) => {
                    const nb = makeBlock(type)
                    updateActiveBlocks((bs) => insertBlockInColumn(bs, parentId, colIdx, nb))
                    setSelectedBlockId(nb.id)
                  },
                }}
              />
            ))}
            {activePage.blocks.length === 0 && (
              <div className="rounded-xl border border-dashed border-[var(--border-strong)] p-10 text-center text-xs text-[var(--muted)]">
                Empty page — click any block in the left drawer to start building.
              </div>
            )}
          </div>
        </div>

        {/* RIGHT INSPECTOR */}
        <aside className="hub-studio-right">
          {selectedBlock ? (
            <BlockInspector
              block={selectedBlock}
              onChange={(patch) =>
                updateActiveBlocks((bs) =>
                  updateBlockById(bs, selectedBlock.id, (b) => {
                    const nextProps = { ...b.props, ...patch }
                    let nextSlots = b.slots
                    if (b.type === 'Columns' && patch.columns !== undefined) {
                      const count = Number(patch.columns) || 2
                      nextSlots = b.slots ? [...b.slots] : []
                      while (nextSlots.length < count) nextSlots.push([])
                    }
                    return { ...b, props: nextProps, slots: nextSlots }
                  }),
                )
              }
              onDelete={() => {
                updateActiveBlocks((bs) => deleteBlockById(bs, selectedBlock.id))
                setSelectedBlockId(null)
              }}
            />
          ) : selectedNavItem ? (
            <NavItemInspector
              item={selectedNavItem}
              groups={doc.navGroups}
              onChange={(patch) => updateNavItem(selectedNavItem.id, patch)}
              onDelete={() => deleteNavItem(selectedNavItem.id)}
            />
          ) : selectedGroup ? (
            <NavGroupInspector
              group={selectedGroup}
              onChange={(patch) => updateGroup(selectedGroup.id, patch)}
              onDelete={() => deleteGroup(selectedGroup.id)}
            />
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-2 border-b border-[var(--border)] pb-2.5 text-xs font-semibold text-[var(--text)]">
                <Palette size={14} className="text-[var(--accent)]" />
                Workspace Appearance
              </div>

              <div>
                <div className="mb-2 text-[11px] font-medium text-[var(--muted)]">Theme Preset</div>
                <div className="flex flex-col gap-1.5">
                  {THEMES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setDoc((prev) => ({ ...prev, theme: t.id }))}
                      className={`flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                        doc.theme === t.id
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <span className="h-3.5 w-3.5 rounded-full border border-[var(--border-strong)]" style={{ background: t.swatch }} />
                        {t.label}
                      </span>
                      {doc.theme === t.id && <Check size={13} className="text-[var(--accent)]" />}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-2 text-[11px] font-medium text-[var(--muted)]">Spacing Density</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['comfortable', 'compact'] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDoc((prev) => ({ ...prev, density: d }))}
                      className={`hub-chip-btn justify-center py-2 capitalize ${doc.density === d ? 'active' : ''}`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] p-3 text-[11.5px] leading-relaxed text-[var(--muted)]">
                <strong className="text-[var(--text)]">Tip:</strong> Click any block on the canvas to edit its fields, or switch to the{' '}
                <strong className="text-[var(--text)]">Nav</strong> tab on the left to rename Core items, change icons, add dividers, or create
                drawers.
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}

type BlockCategory = 'Layout' | 'Data & BI' | 'X-Motion & Agents' | 'Drawings & Notes'

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-[var(--muted)]">{label}</span>
      {children}
    </label>
  )
}

function BlockInspector({
  block,
  onChange,
  onDelete,
}: {
  block: HubBlock
  onChange: (patch: Record<string, string | number>) => void
  onDelete: () => void
}) {
  const p = block.props
  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex items-center justify-between border-b border-[var(--border)] pb-2.5">
        <span className="text-xs font-semibold text-[var(--text)]">{block.type}</span>
        <button type="button" onClick={onDelete} className="hub-chip-btn text-[var(--danger)]">
          <Trash2 size={12} /> Remove
        </button>
      </div>

      {block.type === 'PageHeader' && (
        <>
          <Field label="Title">
            <input className="hub-studio-input" value={String(p.title || '')} onChange={(e) => onChange({ title: e.target.value })} />
          </Field>
          <Field label="Subtitle">
            <input className="hub-studio-input" value={String(p.subtitle || '')} onChange={(e) => onChange({ subtitle: e.target.value })} />
          </Field>
          <Field label="Status Badge">
            <input className="hub-studio-input" value={String(p.badge || '')} onChange={(e) => onChange({ badge: e.target.value })} />
          </Field>
          <Field label="Action Button Label">
            <input className="hub-studio-input" value={String(p.ctaLabel || '')} onChange={(e) => onChange({ ctaLabel: e.target.value })} />
          </Field>
          <Field label="Action Button Route">
            <input className="hub-studio-input" value={String(p.ctaHref || '')} onChange={(e) => onChange({ ctaHref: e.target.value })} />
          </Field>
        </>
      )}

      {block.type === 'Columns' && (
        <>
          <Field label="Column Count">
            <select className="hub-studio-select w-full" value={String(p.columns || 2)} onChange={(e) => onChange({ columns: Number(e.target.value) })}>
              <option value="2">2 Columns</option>
              <option value="3">3 Columns</option>
              <option value="4">4 Columns</option>
            </select>
          </Field>
          <Field label="Gap">
            <select className="hub-studio-select w-full" value={String(p.gap || 'md')} onChange={(e) => onChange({ gap: e.target.value })}>
              <option value="sm">Tight</option>
              <option value="md">Normal</option>
              <option value="lg">Wide</option>
            </select>
          </Field>
        </>
      )}

      {block.type === 'Divider' && (
        <Field label="Section Label (optional)">
          <input className="hub-studio-input" value={String(p.label || '')} onChange={(e) => onChange({ label: e.target.value })} />
        </Field>
      )}

      {block.type === 'KpiStat' && (
        <>
          <Field label="Label">
            <input className="hub-studio-input" value={String(p.label || '')} onChange={(e) => onChange({ label: e.target.value })} />
          </Field>
          <Field label="Live Binding">
            <select className="hub-studio-select w-full" value={String(p.binding || 'custom')} onChange={(e) => onChange({ binding: e.target.value })}>
              <option value="runningAgents">Running Agents</option>
              <option value="openTasks">Open Tasks</option>
              <option value="chatThreads">Chat Threads</option>
              <option value="noteCount">Vault Notes</option>
              <option value="loopCount">Loop Playbooks</option>
              <option value="systemStatus">Platform Health</option>
              <option value="custom">Custom Value</option>
            </select>
          </Field>
          {p.binding === 'custom' && (
            <Field label="Custom Value">
              <input className="hub-studio-input" value={String(p.customValue || '')} onChange={(e) => onChange({ customValue: e.target.value })} />
            </Field>
          )}
          <Field label="Style">
            <select className="hub-studio-select w-full" value={String(p.style || 'card')} onChange={(e) => onChange({ style: e.target.value })}>
              <option value="card">Card Tile</option>
              <option value="minimal">Paperclip Borderless</option>
            </select>
          </Field>
          <Field label="Subtitle Override">
            <input className="hub-studio-input" value={String(p.subtitle || '')} onChange={(e) => onChange({ subtitle: e.target.value })} />
          </Field>
          <Field label="Click-through URL">
            <input className="hub-studio-input" value={String(p.href || '/')} onChange={(e) => onChange({ href: e.target.value })} />
          </Field>
        </>
      )}

      {block.type === 'SlicerBar' && (
        <>
          <Field label="Slicer Label">
            <input className="hub-studio-input" value={String(p.label || '')} onChange={(e) => onChange({ label: e.target.value })} />
          </Field>
          <Field label="Filter Key">
            <input className="hub-studio-input" value={String(p.filterKey || 'env')} onChange={(e) => onChange({ filterKey: e.target.value })} />
          </Field>
          <Field label="Options (comma-separated)">
            <input className="hub-studio-input" value={String(p.optionsCsv || '')} onChange={(e) => onChange({ optionsCsv: e.target.value })} />
          </Field>
        </>
      )}

      {block.type === 'DataTable' && (
        <>
          <Field label="Table Title">
            <input className="hub-studio-input" value={String(p.title || '')} onChange={(e) => onChange({ title: e.target.value })} />
          </Field>
          <Field label="Data Source">
            <select className="hub-studio-select w-full" value={String(p.source || 'infra')} onChange={(e) => onChange({ source: e.target.value })}>
              <option value="infra">Infrastructure & Services</option>
              <option value="agents">Agents & Harnesses</option>
              <option value="runs">Recent Loop Runs</option>
            </select>
          </Field>
          <Field label="Search Box">
            <select className="hub-studio-select w-full" value={String(p.showSearch || 'yes')} onChange={(e) => onChange({ showSearch: e.target.value })}>
              <option value="yes">Show</option>
              <option value="no">Hide</option>
            </select>
          </Field>
        </>
      )}

      {block.type === 'MetricChart' && (
        <>
          <Field label="Chart Title">
            <input className="hub-studio-input" value={String(p.title || '')} onChange={(e) => onChange({ title: e.target.value })} />
          </Field>
          <Field label="Chart Style">
            <select className="hub-studio-select w-full" value={String(p.chartType || 'bars')} onChange={(e) => onChange({ chartType: e.target.value })}>
              <option value="bars">Vertical Bars</option>
              <option value="progress">Horizontal Progress</option>
            </select>
          </Field>
          <Field label="Series (Label:Value, ...)">
            <input className="hub-studio-input" value={String(p.seriesCsv || '')} onChange={(e) => onChange({ seriesCsv: e.target.value })} />
          </Field>
        </>
      )}

      {block.type === 'DrawingCanvas' && (
        <>
          <Field label="Canvas Title">
            <input className="hub-studio-input" value={String(p.title || '')} onChange={(e) => onChange({ title: e.target.value })} />
          </Field>
          <Field label="Height (px)">
            <input
              type="number"
              min={180}
              max={640}
              className="hub-studio-input"
              value={Number(p.height) || 260}
              onChange={(e) => onChange({ height: Number(e.target.value) })}
            />
          </Field>
        </>
      )}

      {block.type === 'MarkdownNote' && (
        <>
          <Field label="Heading">
            <input className="hub-studio-input" value={String(p.title || '')} onChange={(e) => onChange({ title: e.target.value })} />
          </Field>
          <Field label="Tone">
            <select className="hub-studio-select w-full" value={String(p.tone || 'neutral')} onChange={(e) => onChange({ tone: e.target.value })}>
              <option value="neutral">Neutral</option>
              <option value="info">Info Blue</option>
              <option value="success">Accent Green</option>
              <option value="warn">Warning Amber</option>
            </select>
          </Field>
          <Field label="Body">
            <textarea
              rows={5}
              className="hub-studio-input resize-y"
              value={String(p.body || '')}
              onChange={(e) => onChange({ body: e.target.value })}
            />
          </Field>
        </>
      )}

      {(block.type === 'NightShiftGrid' ||
        block.type === 'AgentTeamTree' ||
        block.type === 'VerifiedStamp' ||
        block.type === 'EscalationMeter' ||
        block.type === 'AgentRoster' ||
        block.type === 'InfraPulse' ||
        block.type === 'LiveAgentStage') && (
        <>
          <Field label="Title">
            <input className="hub-studio-input" value={String(p.title || '')} onChange={(e) => onChange({ title: e.target.value })} />
          </Field>
          {block.type === 'NightShiftGrid' && (
            <Field label="Subtitle">
              <input className="hub-studio-input" value={String(p.subtitle || '')} onChange={(e) => onChange({ subtitle: e.target.value })} />
            </Field>
          )}
          {block.type === 'LiveAgentStage' && (
            <Field label="Agent / Worker Name">
              <input className="hub-studio-input" value={String(p.agentName || '')} onChange={(e) => onChange({ agentName: e.target.value })} />
            </Field>
          )}
        </>
      )}
    </div>
  )
}

function NavItemInspector({
  item,
  groups,
  onChange,
  onDelete,
}: {
  item: HubNavItem
  groups: HubNavGroup[]
  onChange: (patch: Partial<HubNavItem>) => void
  onDelete: () => void
}) {
  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex items-center justify-between border-b border-[var(--border)] pb-2.5">
        <span className="text-xs font-semibold text-[var(--text)]">
          {item.kind === 'divider' ? 'Sidebar Divider' : `Nav Item · ${item.label}`}
        </span>
        <button type="button" onClick={onDelete} className="hub-chip-btn text-[var(--danger)]">
          <Trash2 size={12} /> Delete
        </button>
      </div>

      {item.kind !== 'divider' && (
        <>
          <Field label="Label">
            <input className="hub-studio-input" value={item.label} onChange={(e) => onChange({ label: e.target.value })} />
          </Field>
          <Field label="Route / URL">
            <input className="hub-studio-input" value={item.href} onChange={(e) => onChange({ href: e.target.value })} />
          </Field>
        </>
      )}

      <Field label="Location (Core Rail or Drawer)">
        <select className="hub-studio-select w-full" value={item.group} onChange={(e) => onChange({ group: e.target.value })}>
          <option value="core">Top Core Rail</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              Drawer · {g.label}
            </option>
          ))}
        </select>
      </Field>

      {item.kind !== 'divider' && (
        <div>
          <div className="mb-2 text-[11px] font-medium text-[var(--muted)]">Icon ({item.icon})</div>
          <div className="grid grid-cols-6 gap-1.5">
            {HUB_ICON_NAMES.map((name) => {
              const Icon = HUB_ICONS[name] || Home
              const active = item.icon === name
              return (
                <button
                  key={name}
                  type="button"
                  title={name}
                  onClick={() => onChange({ icon: name })}
                  className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border transition-colors ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
                  }`}
                >
                  <Icon size={18} />
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function NavGroupInspector({
  group,
  onChange,
  onDelete,
}: {
  group: HubNavGroup
  onChange: (patch: Partial<HubNavGroup>) => void
  onDelete: () => void
}) {
  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex items-center justify-between border-b border-[var(--border)] pb-2.5">
        <span className="text-xs font-semibold text-[var(--text)]">Drawer · {group.label}</span>
        <button type="button" onClick={onDelete} className="hub-chip-btn text-[var(--danger)]">
          <Trash2 size={12} /> Remove
        </button>
      </div>
      <Field label="Drawer Name">
        <input className="hub-studio-input" value={group.label} onChange={(e) => onChange({ label: e.target.value })} />
      </Field>
      <div>
        <div className="mb-2 text-[11px] font-medium text-[var(--muted)]">Drawer Icon</div>
        <div className="grid grid-cols-6 gap-1.5">
          {HUB_ICON_NAMES.map((name) => {
            const Icon = HUB_ICONS[name] || Folder
            const active = group.icon === name
            return (
              <button
                key={name}
                type="button"
                title={name}
                onClick={() => onChange({ icon: name })}
                className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border transition-colors ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
                }`}
              >
                <Icon size={18} />
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
