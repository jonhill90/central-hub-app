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
import type { TinkerLiveData } from '@/lib/tinker-data'
import { HubInlineWidgetGrid } from './studio/HubInlineWidgetGrid'
import { RightWidgetDrawer } from './studio/RightWidgetDrawer'
import { HubBlockRenderer } from './studio/HubBlockRenderer'
import { FloatingStudioDock } from './studio/FloatingStudioDock'
import { useHubWorkspace } from './studio/HubWorkspaceProvider'

const COLLAPSED_KEY = 'hub_sidebar_collapsed'
const THEME_CYCLE = HUB_THEME_PRESETS.map((t) => t.id)
const THEME_LABELS = Object.fromEntries(HUB_THEME_PRESETS.map((t) => [t.id, t.label])) as Record<(typeof THEME_CYCLE)[number], string>

function CommandPalette({
  items,
  onClose,
}: {
  items: Array<{ label: string; href: string; group?: string }>
  onClose: () => void
}) {
  const router = useRouter()
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const hits = filterLinks(items, q)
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
          aria-activedescendant={hits[i] ? `pal-${i}` : undefined}
          placeholder="Jump to a workspace, agent, or page…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            setI(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setI(Math.min(i + 1, hits.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setI(Math.max(i - 1, 0))
            } else if (e.key === 'Enter' && hits[i]) {
              go(hits[i].href)
            }
          }}
        />
        <ul id="palette-list" role="listbox">
          {hits.map((l, n) => (
            <li
              key={`${l.href}-${l.label}`}
              id={`pal-${n}`}
              role="option"
              aria-selected={n === i}
              onMouseEnter={() => setI(n)}
              onClick={() => go(l.href)}
            >
              {l.label}
              {l.group ? <span className="muted"> · {l.group}</span> : null}
            </li>
          ))}
          {hits.length === 0 && <li className="muted">Nothing matches.</li>}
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
  const { doc, setDoc, studioOpen, studioPageId, setStudioPageId, studioSuspended, widgetDrawerOpen, closeWidgetDrawer, openStudioDock, closeStudio } = useHubWorkspace()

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
        const box = searchIn.current
        if (box && box.offsetParent !== null) box.focus()
        else setPalette(true)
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
    const bp: Array<{ label: string; href: string; group?: string }> = doc.navItems
      .filter((x) => !x.hidden && x.kind !== 'divider')
      .map((x) => ({ label: x.label, href: x.href, group: x.group === 'core' ? undefined : x.group }))
    const seen = new Set(bp.map((x) => x.href))
    for (const fallback of flattenNav(nav)) {
      if (!seen.has(fallback.href)) bp.push(fallback)
    }
    return bp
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
  const routePage = !fixedMetaPage && !nativeRoute ? (studioOpen ? doc.pages.find((p) => p.routePath === path) : findRoutePageDoc(doc, path)) : undefined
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
  )
}
