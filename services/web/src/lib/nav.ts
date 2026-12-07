import type { Catalog } from './types'

export interface NavLink { id: string; label: string; href: string }
export interface NavGroup { id: string; label: string; href: string; children: NavLink[] }
/** A labelled block of the side menu (spec 0034): Operate, Build, Connect (spec 0036) or Account. */
export interface NavSection { id: string; label: string; links: NavLink[] }
/** `sections` is the side menu's workspaces; `top` is the same links in order, flat; `areas` is spec 0001's catalog of
 *  areas and rooms, which spec 0049 takes out of the menu, the home page and the palette (its static rooms disagreed with
 *  the live connectors): only the breadcrumb of an /areas or /rooms page, still served, names them. */
export interface Nav { sections: NavSection[]; top: NavLink[]; areas: NavGroup[] }
export interface Crumb { label: string; href?: string }

/** The workspaces, grouped (spec 0034). A new page gets its link here and nowhere else. */
const SECTIONS: NavSection[] = [
  { id: 'operate', label: 'Operate', links: [
    { id: 'hub', label: 'Home', href: '/' },
    // Spec 0049: the runs of the loop definitions; /loops is the same page, its catalog headed Loop Definitions.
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
    // Spec 0050: the visual dictionary of the hub's words (loop, graph, harness, box...), each with its picture.
    { id: 'dictionary', label: 'Dictionary', href: '/dictionary' },
    // Spec 0066: the drag-and-drop dashboard studio.
    { id: 'studio', label: 'Studio', href: '/studio' },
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

/** Spec 0053: a page served at a second address that belongs to a workspace's link: /loops is the Loops page. */
const ALIASES: Record<string, string> = { '/loops': 'runs' }

/** The workspace a page belongs to: its own link, the one whose path it is under, or the one it is an alias of. Home
 *  matches only `/`. */
export function currentLink(nav: Nav, pathname: string): NavLink | null {
  const alias = ALIASES[pathname]
  if (alias) return nav.top.find((l) => l.id === alias) ?? null
  return nav.top.find((l) => pathname === l.href || (l.href !== '/' && pathname.startsWith(l.href + '/'))) ?? null
}

/** Spec 0053: the graph, board and cockpit pages, whose main column may grow to 1440px (main.wide) so a drawing is not
 *  cut to the reading width; every other page keeps 1180px. */
const WIDE = ['/', '/facts', '/agents', '/runs', '/loops', '/work', '/harness', '/systems', '/studio']
export function widePage(pathname: string): boolean {
  return WIDE.some((p) => pathname === p || (p !== '/' && pathname.startsWith(p + '/')))
}

/** Whether a page is one of spec 0001's catalog pages, an area or a room. */
export function catalogPage(pathname: string): boolean {
  return pathname.startsWith('/areas/') || pathname.startsWith('/rooms/')
}

const segment = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
/** Spec 0049: the Connect workspace's sub-routes, by name. */
const SECTION_LABELS: Record<string, string> = {
  '/connect/identity': 'Identity & Access', '/connect/systems': 'Systems & Infrastructure',
  '/connect/extensions': 'Marketplaces, Plugins & Skills', '/connect/guardrails': 'Guardrails & Vault',
}

/** The top bar's trail: `Central Hub / Loops`, `Central Hub / Loops / <run>`, `Central Hub / Catalog / <area> / <room>`.
 *  Every label comes from the nav or the path. The last crumb is the current page and has no link, and neither has
 *  `Catalog`, which has no page of its own. Spec 0049: a Connect section is named, not its path segment. */
export function breadcrumb(nav: Nav, pathname: string): Crumb[] {
  const trail: Crumb[] = [{ label: 'Central Hub', href: '/' }]
  if (catalogPage(pathname)) {
    trail.push({ label: 'Catalog' })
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
      const rest = ALIASES[pathname] ? [] : pathname.slice(link.href.length).split('/').filter(Boolean)
      if (rest.length > 0) trail.push({ label: SECTION_LABELS[pathname] ?? segment(rest[rest.length - 1]), href: pathname })
    }
  }
  trail[trail.length - 1] = { label: trail[trail.length - 1].label }
  return trail
}
