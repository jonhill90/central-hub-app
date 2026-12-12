import type { Catalog } from './types'

/** `hint` is a link's tooltip; `keywords` are other words the search and palette find it by (spec 0067). */
export interface NavLink { id: string; label: string; href: string; hint?: string; keywords?: string }
export interface NavGroup { id: string; label: string; href: string; children: NavLink[] }
/** A labelled block of the side menu (spec 0034; spec 0067: Command, Fleet & Infra, Knowledge, Tools). */
export interface NavSection { id: string; label: string; links: NavLink[] }
/** `sections` is the side menu's workspaces; `account` is the top bar's account menu (spec 0067: Profile, not in the side
 *  menu); `top` is both in order, flat, for the breadcrumb and the palette; `areas` is spec 0001's catalog of areas and
 *  rooms, which spec 0049 takes out of the menu, the home page and the palette (its static rooms disagreed with the live
 *  connectors): only the breadcrumb of an /areas or /rooms page, still served, names them. */
export interface Nav { sections: NavSection[]; account: NavLink[]; top: NavLink[]; areas: NavGroup[] }
export interface Crumb { label: string; href?: string }

/** The workspaces, grouped (spec 0034, regrouped by spec 0067). A new page gets its link here and nowhere else. */
const SECTIONS: NavSection[] = [
  { id: 'command', label: 'Command', links: [
    { id: 'hub', label: 'Home', href: '/' },
    { id: 'work', label: 'Work', href: '/work' },
    // Spec 0049: the runs of the loop definitions.
    { id: 'runs', label: 'Runs', href: '/runs' },
    // Spec 0076: the loop definitions themselves, flat graphs and nested multi-round loops, on a page of their own (no
    // longer an alias of /runs, nor buried in Architecture).
    { id: 'loops', label: 'Loops', href: '/loops', hint: 'Graphs & nested loops', keywords: 'graphs loop definitions nested sub-loops' },
    { id: 'chat', label: 'Chat', href: '/chat' },
  ] },
  { id: 'fleet', label: 'Fleet & Infra', links: [
    { id: 'agents', label: 'Agents', href: '/agents' },
    // Spec 0067: the systems, their status cards, the Proxmox racks and the Box Builder.
    { id: 'systems', label: 'Systems', href: '/systems' },
    { id: 'connect', label: 'Connect', href: '/connect' },
  ] },
  { id: 'knowledge', label: 'Knowledge', links: [
    { id: 'notebook', label: 'Notebook', href: '/notebook' },
    // IA v3: Library and Memories read loop-engine's retrieval store and facts, and say so when it is not connected.
    { id: 'library', label: 'Library & Context', href: '/knowledge/library', hint: 'Search the stored corpus', keywords: 'rag retrieval search corpus context' },
    { id: 'memories', label: 'Memories', href: '/knowledge/memories', hint: 'Verified facts and distilled lessons', keywords: 'lessons distilled facts memory' },
    { id: 'facts', label: 'Facts', href: '/facts' },
    { id: 'signals', label: 'Signals', href: '/signals', hint: 'Research and signal radar', keywords: 'radar feeds papers releases' },
  ] },
  { id: 'tools', label: 'Tools', links: [
    // Spec 0066: the drag-and-drop dashboard studio.
    { id: 'studio', label: 'Studio', href: '/studio' },
    // Spec 0067: /harness keeps its address and is named for what it shows, the hub's architecture.
    { id: 'harness', label: 'Architecture', href: '/harness', hint: 'The harness, its loops and services', keywords: 'harness' },
    // Spec 0050: the visual dictionary of the hub's words (loop, graph, harness, box...), each with its picture.
    { id: 'dictionary', label: 'Dictionary', href: '/dictionary' },
  ] },
]
/** Spec 0067: the account's page, reached from the avatar in the top bar, not the side menu. */
const ACCOUNT: NavLink[] = [{ id: 'profile', label: 'Profile', href: '/profile' }]

/** The side menu, built only from the catalog: a room with no record has no link. */
export function buildNav(c: Catalog): Nav {
  const sections = SECTIONS.map((s) => ({ ...s, links: s.links.map((l) => ({ ...l })) }))
  const account = ACCOUNT.map((l) => ({ ...l }))
  return {
    sections,
    account,
    top: [...sections.flatMap((s) => s.links), ...account],
    areas: c.areas.map((a) => ({
      id: a.id,
      label: a.name,
      href: `/areas/${a.id}`,
      children: c.rooms.filter((r) => r.area === a.id).map((r) => ({ id: r.id, label: r.name, href: `/rooms/${r.id}` })),
    })),
  }
}

/** Spec 0053: a page served at a second address that belongs to a workspace's link. Spec 0076: /loops has its own link
 *  now, so none is left; the table stays for the next one. */
const ALIASES: Record<string, string> = {}

/** The workspace a page belongs to: its own link, the one whose path it is under, or the one it is an alias of. Home
 *  matches only `/`. */
export function currentLink(nav: Nav, pathname: string): NavLink | null {
  const alias = ALIASES[pathname]
  if (alias) return nav.top.find((l) => l.id === alias) ?? null
  return nav.top.find((l) => pathname === l.href || (l.href !== '/' && pathname.startsWith(l.href + '/'))) ?? null
}

/** Spec 0053: the graph, board and cockpit pages (main.wide). Spec 0076: every page's main column is fluid, the full
 *  width beside the menu (app.css), so this only marks the pages whose drawings also bleed to the column's edges. */
const WIDE = ['/', '/facts', '/agents', '/runs', '/loops', '/work', '/harness', '/systems', '/studio', '/notebook']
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

/** The top bar's trail: `Central Hub / Runs`, `Central Hub / Runs / <run>`, `Central Hub / Catalog / <area> / <room>`.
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
      // Spec 0068 (UI-LAYOUT): a notebook folder or note names every folder above it, each a link, so the page needs
      // no trail of its own.
      if (link.href === '/notebook' && pathname !== '/notebook/search') {
        rest.forEach((s, i) => trail.push({ label: segment(s), href: `${link.href}/${rest.slice(0, i + 1).join('/')}` }))
      } else if (rest.length > 0) trail.push({ label: SECTION_LABELS[pathname] ?? segment(rest[rest.length - 1]), href: pathname })
    }
  }
  trail[trail.length - 1] = { label: trail[trail.length - 1].label }
  return trail
}
