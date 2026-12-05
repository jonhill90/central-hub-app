'use client'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Activity, Bot, BookOpen, Layers, ListChecks, Map as MapIcon, MessageSquare, Plug, Server, UserRound, Waypoints, ChevronDown, ChevronRight, ChevronsLeft, ChevronsRight, Home, Menu, Search, type LucideIcon } from 'lucide-react'
import { breadcrumb, currentLink, labMapOpen, type Nav } from '@/lib/nav'
import type { PendingAsks, Viewer } from '@/lib/viewer'
import { areaIcon } from './icons'
import { HillLogo } from './HillLogo'
import { Avatar, Bell_, ThemeToggle } from './TopBarTools'
import { filterLinks, flattenNav, groupOpen } from '@/lib/palette'

/** Presentation only: each workspace's icon. A link with no entry here gets the home icon. */
const LINK_ICONS: Record<string, LucideIcon> = {
  runs: Activity, chat: MessageSquare, work: ListChecks, systems: Server, agents: Bot, facts: Waypoints, notebook: BookOpen, harness: Layers, connect: Plug, profile: UserRound,
}

/** The side menu's open or shut state, kept in this browser (spec 0034); the key before spec 0034 is still read once. */
const COLLAPSED_KEY = 'hub_sidebar_collapsed'

function Group({ id, label, href, open, collapsed, expand, children }: { id: string; label: string; href: string; open: boolean; collapsed: boolean; expand: () => void; children: { id: string; label: string; href: string }[] }) {
  const path = usePathname()
  const Icon = areaIcon(id)
  const [isOpen, setOpen] = useState(open)
  useEffect(() => { setOpen(open) }, [open])
  return (
    <details open={isOpen} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)} data-group={id}>
      <summary title={collapsed ? label : undefined} onClick={(e) => { if (collapsed) { e.preventDefault(); expand(); setOpen(true) } }}>
        <Icon size={18} aria-hidden="true" />
        <span className="lbl">{label}</span>
        <ChevronRight size={16} aria-hidden="true" className="chev closed" />
        <ChevronDown size={16} aria-hidden="true" className="chev opened" />
      </summary>
      <ul>
        <li><Link href={href} aria-current={path === href ? 'page' : undefined}>All of {label}</Link></li>
        {children.map((c) => (
          <li key={c.id}><Link href={c.href} aria-current={path === c.href ? 'page' : undefined}>{c.label}</Link></li>
        ))}
      </ul>
    </details>
  )
}

function Palette({ nav, onClose }: { nav: Nav; onClose: () => void }) {
  const router = useRouter()
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const hits = filterLinks(flattenNav(nav), q)
  const go = (href: string) => { onClose(); router.push(href) }
  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Go to" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={hits[i] ? `pal-${i}` : undefined}
          placeholder="Go to an area, room or page"
          value={q}
          onChange={(e) => { setQ(e.target.value); setI(0) }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(i + 1, hits.length - 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(i - 1, 0)) }
            else if (e.key === 'Enter' && hits[i]) go(hits[i].href)
          }}
        />
        <ul id="palette-list" role="listbox">
          {hits.map((l, n) => (
            <li key={l.href} id={`pal-${n}`} role="option" aria-selected={n === i} onMouseEnter={() => setI(n)} onClick={() => go(l.href)}>
              {l.label}{l.group ? <span className="muted"> · {l.group}</span> : null}
            </li>
          ))}
          {hits.length === 0 && <li className="muted">Nothing matches.</li>}
        </ul>
      </div>
    </div>
  )
}

export function Shell({ nav, viewer, asks, children }: { nav: Nav; viewer?: Viewer; asks?: PendingAsks; children: ReactNode }) {
  const path = usePathname()
  const [js, setJs] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [palette, setPalette] = useState(false)
  const [mac, setMac] = useState(false)
  const menuBtn = useRef<HTMLButtonElement>(null)
  const open = groupOpen(nav, path)
  const here = currentLink(nav, path)
  const trail = breadcrumb(nav, path)

  useEffect(() => {
    setJs(true)
    setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))
  }, [])
  const beforePalette = useRef<HTMLElement | null>(null)
  const paletteOpen = useRef(false)
  const openPalette = useCallback(() => {
    beforePalette.current = document.activeElement as HTMLElement | null
    paletteOpen.current = true
    setPalette(true)
  }, [])
  const closePalette = useCallback(() => {
    if (!paletteOpen.current) return
    paletteOpen.current = false
    setPalette(false)
    setTimeout(() => beforePalette.current?.focus(), 0)
  }, [])
  useEffect(() => { setDrawer(false) }, [path])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        const box = searchIn.current
        if (box && box.offsetParent !== null) box.focus(); else openPalette()
      }
      else if (e.key === 'Escape') { closePalette(); setDrawer(false) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const closeDrawer = useCallback(() => setDrawer(false), [])

  // Focus goes into the drawer when it opens and back to the Menu button when it closes, however it closes.
  const wasOpen = useRef(false)
  useEffect(() => {
    if (drawer) {
      document.querySelector<HTMLElement>('#side a')?.focus()
    } else if (wasOpen.current) {
      menuBtn.current?.focus()
    }
    wasOpen.current = drawer
  }, [drawer])

  const router = useRouter()
  const searchIn = useRef<HTMLInputElement>(null)
  const [sq, setSq] = useState('')
  const [sOpen, setSOpen] = useState(false)
  const [hi, setHi] = useState(0)
  const hits = filterLinks(flattenNav(nav), sq)
  const showHits = sOpen && sq.trim().length > 0
  const [collapsed, setCollapsed] = useState(false)
  useEffect(() => {
    try {
      const saved = localStorage.getItem(COLLAPSED_KEY) ?? localStorage.getItem('sidebar-collapsed')
      setCollapsed(saved === 'true')
    } catch { /* private window */ }
  }, [])
  const setCollapse = useCallback((v: boolean) => {
    setCollapsed(v)
    try { localStorage.setItem(COLLAPSED_KEY, String(v)) } catch { /* private window */ }
  }, [])

  // Spec 0034: the Lab Map (every area and room) stays shut unless an area or room page is showing.
  const [lab, setLab] = useState(labMapOpen(path))
  useEffect(() => { setLab(labMapOpen(path)) }, [path])

  return (
    <div className={`shell${js ? ' js' : ''}${drawer ? ' drawer' : ''}${collapsed ? ' collapsed' : ''}`}>
      <header className="topbar">
        <div className="bar-start">
          <button ref={menuBtn} type="button" className="menu-btn" aria-label="Open menu" aria-expanded={drawer} aria-controls="side" onClick={() => setDrawer(!drawer)}><Menu size={22} aria-hidden="true" /></button>
          <Link href="/" className="logo-link" aria-label="Central Hub home"><HillLogo size={30} /></Link>
          <nav className="crumbs" aria-label="Breadcrumb">
            <ol>
              {trail.map((c, n) => (
                <li key={`${n}-${c.label}`}>
                  {c.href ? <Link href={c.href}>{c.label}</Link> : <span aria-current={n === trail.length - 1 ? 'page' : undefined}>{c.label}</span>}
                </li>
              ))}
            </ol>
          </nav>
        </div>
        <div className="search" role="search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={searchIn}
            type="search"
            role="combobox"
            aria-expanded={showHits}
            aria-controls="search-list"
            aria-label="Search the hub"
            aria-activedescendant={showHits && hits[hi] ? `sr-${hi}` : undefined}
            placeholder="Search or jump to..."
            value={sq}
            onChange={(e) => { setSq(e.target.value); setHi(0); setSOpen(true) }}
            onFocus={() => setSOpen(true)}
            onBlur={() => setTimeout(() => setSOpen(false), 120)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setHi(Math.min(hi + 1, hits.length - 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(Math.max(hi - 1, 0)) }
              else if (e.key === 'Enter' && hits[hi]) { setSq(''); setSOpen(false); router.push(hits[hi].href) }
              else if (e.key === 'Escape') { setSOpen(false); searchIn.current?.blur() }
            }}
          />
          <kbd>{mac ? '⌘K' : 'Ctrl K'}</kbd>
          <button type="button" className="search-icon" aria-label="Search" onClick={openPalette}><Search size={20} aria-hidden="true" /></button>
          {showHits && (
            <ul id="search-list" role="listbox" className="hits">
              {hits.slice(0, 8).map((l, n) => (
                <li key={l.href} id={`sr-${n}`} role="option" aria-selected={n === hi} onMouseDown={() => { setSq(''); setSOpen(false); router.push(l.href) }}>
                  {l.label}{l.group ? <span className="muted"> · {l.group}</span> : null}
                </li>
              ))}
              {hits.length === 0 && <li className="muted">Nothing matches.</li>}
            </ul>
          )}
        </div>
        <div className="tools"><Bell_ asks={asks} /><ThemeToggle /><Avatar viewer={viewer} /></div>
      </header>
      {drawer && <div className="scrim" onClick={closeDrawer} />}
      <nav id="side" className="side" aria-label="Main">
        <div className="side-scroll">
          {nav.sections.map((s) => (
            <div key={s.id} className="nav-sec" data-section={s.id}>
              <p className="nav-head" id={`nav-${s.id}`}>{s.label}</p>
              <ul aria-labelledby={`nav-${s.id}`}>
                {s.links.map((l) => {
                  const Icon = LINK_ICONS[l.id] ?? Home
                  return (
                    <li key={l.id}>
                      <Link href={l.href} title={collapsed ? l.label : undefined} aria-current={here?.id === l.id ? 'page' : undefined}>
                        <Icon size={18} aria-hidden="true" /><span className="lbl">{l.label}</span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
          <details className="lab-map" open={lab} onToggle={(e) => setLab((e.target as HTMLDetailsElement).open)}>
            <summary title={collapsed ? 'Lab Map' : undefined} onClick={(e) => { if (collapsed) { e.preventDefault(); setCollapse(false); setLab(true) } }}>
              <MapIcon size={18} aria-hidden="true" />
              <span className="lbl">Lab Map</span>
              <span className="lab-count">{nav.areas.length}</span>
              <ChevronRight size={16} aria-hidden="true" className="chev closed" />
              <ChevronDown size={16} aria-hidden="true" className="chev opened" />
            </summary>
            <div className="lab-body">
              {nav.areas.map((g) => (
                <Group key={g.id} id={g.id} label={g.label} href={g.href} open={open === g.id} collapsed={collapsed} expand={() => setCollapse(false)}>{g.children}</Group>
              ))}
            </div>
          </details>
        </div>
        <button type="button" className="collapse" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : undefined} onClick={() => setCollapse(!collapsed)}>
          {collapsed ? <ChevronsRight size={18} aria-hidden="true" /> : <ChevronsLeft size={18} aria-hidden="true" />}
          <span className="lbl">Collapse</span>
        </button>
      </nav>
      <main>{children}</main>
      {palette && <Palette nav={nav} onClose={closePalette} />}
    </div>
  )
}
