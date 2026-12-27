'use client'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ChevronsLeft,
  ChevronsRight,
  Menu,
  Palette as PaletteIcon,
  Search,
  Sparkles,
} from 'lucide-react'
import { breadcrumb, type Nav } from '@/lib/nav'
import type { PendingAsks, Viewer } from '@/lib/viewer'
import {
  ensureRoutePageDoc,
  findMostSpecificNavItem,
  findRoutePageDoc,
  isFixedMetaPlatformPath,
  isNativeStudioPath,
  pruneEmptyRoutePages,
  resolveStudioPageIdForPath,
} from '@/lib/hub-workspace-doc'
import { filterLinks, flattenNav } from '@/lib/palette'
import { HillLogo } from './HillLogo'
import { Avatar, Bell_, HUB_THEME_PRESETS } from './TopBarTools'
import { CleanSidebarNav } from './CleanSidebarNav'
import { DevMockProvider, DevMockToggle } from './control/DevMockContext'
import type { TinkerLiveData } from '@/lib/tinker-data'
import { HubInlineWidgetGrid } from './studio/HubInlineWidgetGrid'
import { RightWidgetDrawer } from './studio/RightWidgetDrawer'
import { HubBlockRenderer } from './studio/HubBlockRenderer'
import { FloatingStudioDock } from './studio/FloatingStudioDock'
import { useHubWorkspace } from './studio/HubWorkspaceProvider'
import { brainHitHref, normalizeBrainHits, type BrainSearchHit } from './studio/HubBrainWidget'

const COLLAPSED_KEY = 'hub_sidebar_collapsed'
const THEME_CYCLE = HUB_THEME_PRESETS.map((t) => t.id)
const THEME_LABELS = Object.fromEntries(HUB_THEME_PRESETS.map((t) => [t.id, t.label])) as Record<(typeof THEME_CYCLE)[number], string>

export type PaletteCategory = 'Signals' | 'Widgets' | 'Packs' | 'Agents' | 'Decision Cards' | 'Routes'

export interface IndexedPaletteItem {
  label: string
  href: string
  group?: string
  keywords?: string
  category?: PaletteCategory
}

const PALETTE_CATEGORY_ORDER: readonly PaletteCategory[] = [
  'Signals',
  'Decision Cards',
  'Widgets',
  'Packs',
  'Agents',
  'Routes',
]

export function groupPaletteItems(items: readonly IndexedPaletteItem[]): Array<{
  category: PaletteCategory
  items: IndexedPaletteItem[]
}> {
  const buckets = new Map<PaletteCategory, IndexedPaletteItem[]>()
  for (const cat of PALETTE_CATEGORY_ORDER) buckets.set(cat, [])
  for (const item of items) {
    const cat: PaletteCategory = item.category ?? 'Routes'
    buckets.get(cat)!.push(item)
  }
  return PALETTE_CATEGORY_ORDER.map((category) => ({
    category,
    items: buckets.get(category) ?? [],
  })).filter((g) => g.items.length > 0)
}

const EXTRA_PALETTE_INDEX: readonly IndexedPaletteItem[] = [
  { label: 'Where We Are (Top Signals)', href: '/#signal-first-home', category: 'Signals', group: 'Home', keywords: 'signal cockpit overview wave' },
  { label: 'X Signal Radar', href: '/#x-signal-radar', category: 'Signals', group: 'Home', keywords: 'x twitter bookmark radar distill url' },
  { label: 'Noise / Backlog Drawer', href: '/#noise-backlog', category: 'Signals', group: 'Home', keywords: 'noise backlog overflow' },
  { label: 'Decision Cards Queue', href: '/#decision-cards', category: 'Decision Cards', group: 'Home', keywords: 'owner unblock approve decide' },
  { label: 'Approvals Inbox', href: '/operations/approvals', category: 'Decision Cards', group: 'Operate', keywords: 'approvals quarantine pending' },
  { label: 'Now Strip Widget', href: '/studio', category: 'Widgets', group: 'Studio', keywords: 'widget pipeline live status' },
  { label: 'Ops Brief Widget', href: '/studio', category: 'Widgets', group: 'Studio', keywords: 'widget brief health quarantine' },
  { label: 'Speedrun Splits Widget', href: '/studio?view=speedrun', category: 'Widgets', group: 'Studio', keywords: 'widget splits speedrun' },
  { label: 'Screens Wall Widget', href: '/screens', category: 'Widgets', group: 'Studio', keywords: 'widget screens monitor displays' },
  { label: 'System Packs Catalog', href: '/connect', category: 'Packs', group: 'Connect', keywords: 'pack manifest catalog integrations' },
  { label: 'Pack Connections & Runtime', href: '/connect/runtime', category: 'Packs', group: 'Connect', keywords: 'pack runtime mcp tools' },
  { label: 'Agent Roster', href: '/agents', category: 'Agents', group: 'Core', keywords: 'agent profiles fleet workers' },
  { label: 'Agent Chat Workspace', href: '/chat', category: 'Agents', group: 'Core', keywords: 'agent chat direct messages subagents' },
]

function CommandPalette({
  items,
  onClose,
}: {
  items: IndexedPaletteItem[]
  onClose: () => void
}) {
  const router = useRouter()
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const [brainHits, setBrainHits] = useState<BrainSearchHit[]>([])
  const [radarUrl, setRadarUrl] = useState('')
  const [radarBusy, setRadarBusy] = useState(false)
  const [radarMsg, setRadarMsg] = useState<string | null>(null)
  const hits = filterLinks(items, q) as IndexedPaletteItem[]

  const distillFromPalette = async () => {
    const trimmed = radarUrl.trim()
    if (!trimmed) return
    setRadarBusy(true)
    setRadarMsg(null)
    try {
      const res = await fetch('/api/v1/radar/x/ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify(/^https?:\/\//i.test(trimmed) ? { url: trimmed, fetch_remote: true } : { text: trimmed }),
      })
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) {
        setRadarMsg(typeof body.error === 'string' ? body.error : `Ingest failed (HTTP ${res.status})`)
      } else {
        setRadarMsg('Distilled to X Signal Radar')
        setRadarUrl('')
      }
    } catch {
      setRadarMsg('X Radar endpoint unreachable')
    } finally {
      setRadarBusy(false)
    }
  }
  const grouped = useMemo(() => groupPaletteItems(hits), [hits])
  const flatHits = useMemo(() => grouped.flatMap((g) => g.items), [grouped])

  useEffect(() => {
    const trimmed = q.trim()
    if (trimmed.length < 2) {
      setBrainHits([])
      return
    }
    const ctrl = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/v1/brain/search?q=${encodeURIComponent(trimmed)}&limit=6`,
          { cache: 'no-store', signal: ctrl.signal },
        )
        if (!res.ok) {
          setBrainHits([])
          return
        }
        const body = await res.json().catch(() => null)
        const parsed = normalizeBrainHits(body)
        if (!ctrl.signal.aborted) setBrainHits(parsed.hits)
      } catch {
        if (!ctrl.signal.aborted) setBrainHits([])
      }
    }, 180)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [q])

  const navTargets = useMemo(
    () => [
      ...flatHits.map((l) => l.href),
      ...brainHits.map((h) => brainHitHref(h)),
    ],
    [flatHits, brainHits],
  )

  const go = (href: string) => {
    onClose()
    router.push(href)
  }
  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Jump to" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={navTargets[i] ? `pal-${i}` : undefined}
          placeholder="Jump to signals, widgets, packs, agents, decisions, or routes…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            setI(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setI(Math.min(i + 1, Math.max(0, navTargets.length - 1)))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setI(Math.max(i - 1, 0))
            } else if (e.key === 'Enter' && navTargets[i]) {
              go(navTargets[i])
            }
          }}
        />
        <div className="flex flex-col gap-1 border-b border-[var(--border)] px-3 py-2" data-testid="palette-x-radar-bar">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={radarUrl}
              onChange={(e) => setRadarUrl(e.target.value)}
              placeholder="Paste x.com URL to distill into X Signal Radar…"
              aria-label="Paste X URL to distill"
              data-testid="palette-x-radar-input"
              className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text)] placeholder:text-[var(--muted)]"
            />
            <button
              type="button"
              disabled={radarBusy || !radarUrl.trim()}
              onClick={() => void distillFromPalette()}
              data-testid="palette-x-radar-submit"
              className="shrink-0 cursor-pointer rounded border border-[var(--accent)] bg-[var(--accent-fill)] px-2.5 py-1 text-[11px] font-medium text-[var(--bg)] disabled:opacity-50"
            >
              {radarBusy ? 'Distilling…' : 'Distill X'}
            </button>
          </div>
          {radarMsg && (
            <div className="text-[10.5px] text-[var(--muted)]" role="status" data-testid="palette-x-radar-msg">
              {radarMsg}
            </div>
          )}
        </div>
        <ul id="palette-list" role="listbox">
          {grouped.map((g) => (
            <li key={g.category} role="presentation" className="palette-group-wrap">
              <div className="palette-group-head">{g.category}</div>
              <ul role="group" aria-label={g.category} className="m-0 list-none p-0">
                {g.items.map((l) => {
                  const n = flatHits.indexOf(l)
                  return (
                    <li
                      key={`${g.category}-${l.href}-${l.label}`}
                      id={`pal-${n}`}
                      role="option"
                      aria-selected={n === i}
                      onMouseEnter={() => setI(n)}
                      onClick={() => go(l.href)}
                    >
                      {l.label}
                      {l.group ? <span className="muted"> · {l.group}</span> : null}
                    </li>
                  )
                })}
              </ul>
            </li>
          ))}
          {brainHits.length > 0 && (
            <li role="presentation" className="palette-group-wrap">
              <div className="palette-group-head">Hub-Brain Semantic Recall</div>
              <ul role="group" aria-label="Hub-Brain Semantic Recall" className="m-0 list-none p-0">
                {brainHits.map((hit, idx) => {
                  const n = flatHits.length + idx
                  const href = brainHitHref(hit)
                  return (
                    <li
                      key={`brain-${hit.doc_id}`}
                      id={`pal-${n}`}
                      role="option"
                      aria-selected={n === i}
                      onMouseEnter={() => setI(n)}
                      onClick={() => go(href)}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="truncate font-medium">{hit.title}</span>
                        <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] text-[var(--muted)]">
                          <span className="rounded-full border border-[var(--border)] px-1.5 py-0.5 uppercase">
                            {hit.doc_type}
                          </span>
                          <span className="text-[var(--accent)]">{hit.score.toFixed(3)}</span>
                        </span>
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-[var(--muted)]">
                        {hit.source_repo} / {hit.rel_path}
                      </div>
                      {hit.snippet ? (
                        <div className="line-clamp-1 text-[11px] text-[var(--muted)]">{hit.snippet}</div>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            </li>
          )}
          {navTargets.length === 0 && <li className="muted">Nothing matches.</li>}
        </ul>
      </div>
    </div>
  )
}

export function Shell({
  nav,
  viewer,
  asks,
  live = false,
  liveData,
  children,
}: {
  nav: Nav
  viewer?: Viewer
  asks?: PendingAsks
  live?: boolean
  canSendTasks?: boolean
  liveData?: TinkerLiveData
  children: ReactNode
}) {
  const path = usePathname()
  const router = useRouter()
  const { doc, setDoc, studioOpen, studioPageId, setStudioPageId, studioSuspended, widgetDrawerOpen, openWidgetDrawer, closeWidgetDrawer, openStudioDock, closeStudio } = useHubWorkspace()

  const [js, setJs] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [palette, setPalette] = useState(false)
  const [mac, setMac] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})

  const menuBtn = useRef<HTMLButtonElement>(null)
  const searchIn = useRef<HTMLInputElement>(null)
  const [sq, setSq] = useState('')
  const [sOpen, setSOpen] = useState(false)
  const [hi, setHi] = useState(0)

  useEffect(() => {
    setJs(true)
    setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))
    try {
      const saved = localStorage.getItem(COLLAPSED_KEY)
      if (saved === 'true') setCollapsed(true)
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    const active = findMostSpecificNavItem(doc.navItems, path)
    if (active && active.group !== 'core') {
      setOpenGroups((prev) => ({ ...prev, [active.group]: true }))
    }
    setDrawer(false)
  }, [path, doc.navItems])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette((open) => !open)
      } else if (e.key === 'Escape') {
        setPalette(false)
        setDrawer(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const setCollapse = useCallback((v: boolean) => {
    setCollapsed(v)
    try {
      localStorage.setItem(COLLAPSED_KEY, String(v))
    } catch {
      /* ignore */
    }
  }, [])

  const paletteItems = useMemo(() => {
    const routes: IndexedPaletteItem[] = doc.navItems
      .filter((x) => !x.hidden && x.kind !== 'divider')
      .map((x) => ({
        label: x.label,
        href: x.href,
        group: x.group === 'core' ? undefined : x.group,
        category: 'Routes',
      }))
    const seenRoutes = new Set(routes.map((x) => x.href))
    for (const fallback of flattenNav(nav)) {
      if (!seenRoutes.has(fallback.href)) {
        routes.push({ ...fallback, category: 'Routes' })
        seenRoutes.add(fallback.href)
      }
    }
    return [...EXTRA_PALETTE_INDEX, ...routes]
  }, [doc.navItems, nav])

  const hits = filterLinks(paletteItems, sq)
  const showHits = sOpen && sq.trim().length > 0

  const activeItem = findMostSpecificNavItem(doc.navItems, path)
  const trail = activeItem ? [{ label: 'Central Hub', href: '/' }, { label: activeItem.label }] : breadcrumb(nav, path)

  const cycleTheme = () => {
    const idx = THEME_CYCLE.indexOf(doc.theme)
    const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length]
    setDoc((prev) => ({ ...prev, theme: next }))
  }

  const fixedMetaPage = isFixedMetaPlatformPath(path)

  const launchStudioForCurrentRoute = () => {
    if (fixedMetaPage) return
    if (studioOpen) {
      closeStudio()
      return
    }
    if (isNativeStudioPath(path)) {
      // `/`, `/studio` and `/p/[slug]` already render a native HubPageDoc.
      openStudioDock(resolveStudioPageIdForPath(path, doc, studioPageId))
      return
    }
    // Every other built-in route stays visible with the inline widget grid bound to its route page.
    const { doc: withRoute, page } = ensureRoutePageDoc(doc, path)
    if (withRoute !== doc) setDoc((prev) => ensureRoutePageDoc(prev, path).doc, { history: false })
    openStudioDock(page.id)
  }

  // Closing Studio drops route pages that were opened but never customized, so the doc only keeps real edits.
  const wasStudioOpen = useRef(false)
  useEffect(() => {
    if (wasStudioOpen.current && !studioOpen) setDoc(pruneEmptyRoutePages, { history: false })
    wasStudioOpen.current = studioOpen
  }, [studioOpen, setDoc])

  // Rebind active Studio page (or close on fixed Meta-Platform pages) when navigating while Studio is open.
  useEffect(() => {
    if (!studioOpen) return
    if (isFixedMetaPlatformPath(path)) {
      closeStudio()
      return
    }
    if (isNativeStudioPath(path)) {
      const nextId = resolveStudioPageIdForPath(path, doc, studioPageId)
      if (nextId !== studioPageId) setStudioPageId(nextId)
      return
    }
    const { doc: withRoute, page } = ensureRoutePageDoc(doc, path)
    if (withRoute !== doc) setDoc((prev) => ensureRoutePageDoc(prev, path).doc, { history: false })
    if (page.id !== studioPageId) setStudioPageId(page.id)
  }, [path, studioOpen, doc, studioPageId, setDoc, setStudioPageId, closeStudio])

  const nativeRoute = isNativeStudioPath(path)
  const selfHostedStudioRoute = /^\/agents\/[^/]+$/.test(path)
  const routePage = !fixedMetaPage && !nativeRoute && !selfHostedStudioRoute ? (studioOpen ? doc.pages.find((p) => p.routePath === path) : findRoutePageDoc(doc, path)) : undefined
  const routeMode = routePage && liveData ? (routePage.routeSlotMode ?? 'above') : null
  const routeBlocks = routePage && liveData ? (
    studioOpen && !studioSuspended ? (
      <HubInlineWidgetGrid page={routePage} liveData={liveData} editable />
    ) : (
      <div className="hub-puck-render flex flex-col gap-4" data-testid="route-studio-slot" data-route-path={routePage.routePath} data-slot-mode={routeMode ?? undefined}>
        {routePage.blocks.map((block) => (
          <HubBlockRenderer key={block.id} block={block} liveData={liveData} />
        ))}
      </div>
    )
  ) : null

  const isChatFlush = path === '/chat' || path.startsWith('/chat/')

  return (
    <DevMockProvider>
    <div className={`shell${js ? ' js' : ''}${drawer ? ' drawer' : ''}${collapsed ? ' collapsed' : ''}`}>
      <header className="topbar">
        <div className="bar-start">
          <button
            ref={menuBtn}
            type="button"
            className="menu-btn"
            aria-label="Open menu"
            aria-expanded={drawer}
            aria-controls="side"
            onClick={() => setDrawer(!drawer)}
          >
            <Menu size={20} aria-hidden="true" />
          </button>
          <Link href="/" className={live ? 'logo-link hub-logo-glow' : 'logo-link'} aria-label="Central Hub home">
            <HillLogo size={26} />
          </Link>
          <nav className="crumbs" aria-label="Breadcrumb">
            <ol>
              {trail.map((c, n) => (
                <li key={`${n}-${c.label}`}>
                  {c.href && n < trail.length - 1 ? (
                    <Link href={c.href}>{c.label}</Link>
                  ) : (
                    <span aria-current={n === trail.length - 1 ? 'page' : undefined}>{c.label}</span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
        </div>

        <div className="search" role="search">
          <Search size={15} aria-hidden="true" />
          <input
            ref={searchIn}
            type="search"
            role="combobox"
            aria-expanded={showHits}
            aria-controls="search-list"
            aria-label="Search the hub"
            aria-activedescendant={showHits && hits[hi] ? `sr-${hi}` : undefined}
            placeholder="Search agents, tasks, infra, docs…"
            value={sq}
            onChange={(e) => {
              setSq(e.target.value)
              setHi(0)
              setSOpen(true)
            }}
            onFocus={() => setSOpen(true)}
            onBlur={() => setTimeout(() => setSOpen(false), 120)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setHi(Math.min(hi + 1, hits.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setHi(Math.max(hi - 1, 0))
              } else if (e.key === 'Enter' && hits[hi]) {
                setSq('')
                setSOpen(false)
                router.push(hits[hi].href)
              } else if (e.key === 'Escape') {
                setSOpen(false)
                searchIn.current?.blur()
              }
            }}
          />
          <kbd>{mac ? '⌘K' : 'Ctrl K'}</kbd>
          <button type="button" className="search-icon" aria-label="Search" onClick={() => setPalette(true)}>
            <Search size={18} aria-hidden="true" />
          </button>
          {showHits && (
            <ul id="search-list" role="listbox" className="hits">
              {hits.slice(0, 8).map((l, n) => (
                <li
                  key={`${l.href}-${l.label}`}
                  id={`sr-${n}`}
                  role="option"
                  aria-selected={n === hi}
                  onMouseDown={() => {
                    setSq('')
                    setSOpen(false)
                    router.push(l.href)
                  }}
                >
                  {l.label}
                  {l.group ? <span className="muted"> · {l.group}</span> : null}
                </li>
              ))}
              {hits.length === 0 && <li className="muted">Nothing matches.</li>}
            </ul>
          )}
        </div>

        <div className="tools">
          <DevMockToggle compact />
          <button
            type="button"
            className={`tkr-theme-pill tkr-studio-pill${studioOpen ? ' active' : ''}`}
            aria-pressed={studioOpen}
            disabled={fixedMetaPage}
            onClick={launchStudioForCurrentRoute}
            title={
              fixedMetaPage
                ? 'Fixed platform page — not editable in Studio'
                : studioOpen
                  ? 'Close Studio Mode'
                  : 'Open inline Studio Widget Editor on this route'
            }
          >
            <Sparkles size={13} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <span>Studio</span>
          </button>
          <button
            type="button"
            className="tkr-theme-pill tkr-theme-desktop hidden sm:inline-flex"
            onClick={cycleTheme}
            title="Switch theme preset"
          >
            <PaletteIcon size={13} className="shrink-0" aria-hidden="true" />
            <span>{THEME_LABELS[doc.theme]}</span>
          </button>
          <Bell_ asks={asks} />
          <Avatar viewer={viewer} />
        </div>
      </header>

      {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}

      <nav id="side" className="side" aria-label="Main">
        <CleanSidebarNav collapsed={collapsed} openGroups={openGroups} setOpenGroups={setOpenGroups} />

        <div className="tkr-mobile-drawer-theme sm:hidden">
          <button
            type="button"
            className="tkr-drawer-theme-btn"
            onClick={cycleTheme}
            title="Switch theme preset"
          >
            <PaletteIcon size={15} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <span className="flex-1 text-left">Theme</span>
            <span className="tkr-drawer-theme-val">{THEME_LABELS[doc.theme]}</span>
          </button>
        </div>

        {studioOpen && !collapsed && (
          <button
            type="button"
            className="collapse"
            data-testid="sidebar-edit-nav-btn"
            aria-label="Edit sidebar navigation"
            onClick={() => {
              openWidgetDrawer()
              window.setTimeout(() => window.dispatchEvent(new CustomEvent('hub:open-nav-editor')), 30)
            }}
          >
            <Sparkles size={15} className="text-[var(--accent)]" aria-hidden="true" />
            <span className="lbl">Edit Nav Bar</span>
          </button>
        )}

        <button
          type="button"
          className="collapse"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : undefined}
          onClick={() => setCollapse(!collapsed)}
        >
          {collapsed ? <ChevronsRight size={17} aria-hidden="true" /> : <ChevronsLeft size={17} aria-hidden="true" />}
          <span className="lbl">Collapse</span>
        </button>
      </nav>

      <main className={isChatFlush ? 'wide tkr-flush' : 'wide'}>
        {routeMode === 'replace' && !(studioOpen && routePage && routePage.blocks.length === 0) ? (
          routeBlocks
        ) : routeMode === 'below' ? (
          <>
            {children}
            {routeBlocks}
          </>
        ) : routeMode === 'above' || (studioOpen && routePage && routePage.blocks.length === 0) ? (
          <>
            {routeBlocks}
            {children}
          </>
        ) : (
          children
        )}
      </main>
      {studioOpen && widgetDrawerOpen && !studioSuspended && !fixedMetaPage && (
        <RightWidgetDrawer pageId={studioPageId} onClose={closeWidgetDrawer} />
      )}
      {studioOpen && !fixedMetaPage && <FloatingStudioDock />}
      {palette && <CommandPalette items={paletteItems} onClose={() => setPalette(false)} />}
    </div>
    </DevMockProvider>
  )
}
