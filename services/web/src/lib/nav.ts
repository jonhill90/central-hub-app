import type { Catalog } from './types'

export interface NavLink { id: string; label: string; href: string }
export interface NavGroup { id: string; label: string; href: string; children: NavLink[] }
/** A labelled block of the side menu (spec 0034): Operate, Build, Connect (spec 0036) or Account. */
export interface NavSection { id: string; label: string; links: NavLink[] }
/** `sections` is the side menu's workspaces; `top` is the same links in order, flat; `areas` is the Lab Map. */
export interface Nav { sections: NavSection[]; top: NavLink[]; areas: NavGroup[] }
export interface Crumb { label: string; href?: string }

/** The workspaces, grouped (spec 0034). A new page gets its link here and nowhere else. */
const SECTIONS: NavSection[] = [
  { id: 'operate', label: 'Operate', links: [
    { id: 'hub', label: 'Home', href: '/' },
    { id: 'runs', label: 'Loops', href: '/runs' },
    { id: 'chat', label: 'Chat', href: '/chat' },
    { id: 'work', label: 'Work', href: '/work' },
    { id: 'systems', label: 'Systems', href: '/systems' },
  ] },
  { id: 'build', label: 'Build', links: [
    { id: 'agents', label: 'Agents', href: '/agents' },
    { id: 'facts', label: 'Facts', href: '/facts' },
    { id: 'notebook', label: 'Notebook', href: '/notebook' },
    { id: 'harness', label: 'Harness', href: '/harness' },
  ] },
  { id: 'connect', label: 'Connect', links: [
    { id: 'connect', label: 'Connect', href: '/connect' },
  ] },
  { id: 'account', label: 'Account', links: [
    { id: 'profile', label: 'Profile', href: '/profile' },
  ] },
]

/** The side menu, built only from the catalog: a room with no record has no link. */
export function buildNav(c: Catalog): Nav {
  const sections = SECTIONS.map((s) => ({ ...s, links: s.links.map((l) => ({ ...l })) }))
  return {
    sections,
    top: sections.flatMap((s) => s.links),
    areas: c.areas.map((a) => ({
      id: a.id,
      label: a.name,
      href: `/areas/${a.id}`,
      children: c.rooms.filter((r) => r.area === a.id).map((r) => ({ id: r.id, label: r.name, href: `/rooms/${r.id}` })),
    })),
  }
}

/** The workspace a page belongs to: its own link, or the one whose path it is under. Home matches only `/`. */
export function currentLink(nav: Nav, pathname: string): NavLink | null {
  return nav.top.find((l) => pathname === l.href || (l.href !== '/' && pathname.startsWith(l.href + '/'))) ?? null
}

/** The Lab Map opens by itself only on an area or room page. */
export function labMapOpen(pathname: string): boolean {
  return pathname.startsWith('/areas/') || pathname.startsWith('/rooms/')
}

const segment = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

/** The top bar's trail: `Central Hub / Loops`, `Central Hub / Loops / <run>`, `Central Hub / Lab Map / <area> / <room>`.
 *  Every label comes from the nav or the path. The last crumb is the current page and has no link, and neither has
 *  `Lab Map`, which has no page of its own. */
export function breadcrumb(nav: Nav, pathname: string): Crumb[] {
  const trail: Crumb[] = [{ label: 'Central Hub', href: '/' }]
  if (labMapOpen(pathname)) {
    trail.push({ label: 'Lab Map' })
    const area = nav.areas.find((a) => pathname === a.href || a.children.some((c) => c.href === pathname))
    if (area) {
      trail.push({ label: area.label, href: area.href })
      const room = area.children.find((c) => c.href === pathname)
      if (room) trail.push({ label: room.label, href: room.href })
    }
  } else {
    const link = currentLink(nav, pathname)
    if (link) {
      trail.push({ label: link.label, href: link.href })
      const rest = pathname.slice(link.href.length).split('/').filter(Boolean)
      if (rest.length > 0) trail.push({ label: segment(rest[rest.length - 1]), href: pathname })
    }
  }
  trail[trail.length - 1] = { label: trail[trail.length - 1].label }
  return trail
}
