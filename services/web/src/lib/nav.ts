import { DEFAULT_NAV_GROUPS, DEFAULT_NAV_ITEMS } from './hub-workspace-doc'
import type { Catalog } from './types'

/** `hint` is a link's tooltip; `keywords` are other words the search and palette find it by (spec 0067). */
export interface NavLink { id: string; label: string; href: string; hint?: string; keywords?: string }
export interface NavGroup { id: string; label: string; href: string; children: NavLink[] }
/** A labelled block of the side menu, derived 1:1 from IA v6 `hub-workspace-doc.ts` (`schemaVersion: 6`: four pins, Build, Knowledge, Operate, System). */
export interface NavSection { id: string; label: string; links: NavLink[] }
/** `sections` is the side menu's workspaces; `account` is the top bar's account menu (`Preferences` / `/profile`);
 *  `top` is both in order, flat, for the breadcrumb and the palette; `areas` is spec 0001's catalog of areas and
 *  rooms, which spec 0049 takes out of the menu, the home page and the palette: only the breadcrumb of an /areas or
 *  /rooms page, still served, names them. */
export interface Nav { sections: NavSection[]; account: NavLink[]; top: NavLink[]; areas: NavGroup[] }
export interface Crumb { label: string; href?: string }

const LINK_META: Record<string, { hint?: string; keywords?: string }> = {
  screens: { hint: 'Live agent screens', keywords: 'screens desktop terminal watch wall' },
  approvals: { hint: 'Queued connector writes & paused asks', keywords: 'approval queue paused_ask human gates' },
  loops: { hint: 'Bounded iterative cycles & schedules', keywords: 'workflows blueprints loops loop definitions nested sub-loops schedules' },
  graphs: { hint: 'Deterministic DAGs, speed graph & knowledge graphs', keywords: 'dag topology pipeline speed knowledge' },
  'connect-ai': { hint: 'Model providers, lanes & c1 egress', keywords: 'models providers llm anthropic openai omniroute' },
  'connect-harnesses': { hint: 'Subscription & CLI harnesses', keywords: 'acpx claude codex gemini hermes openclaw workers' },
  'connect-ext': { hint: 'Skills, sources & MCP gateway', keywords: 'skills marketplace mcp plugins hub-mcp' },
  'connect-grd': { hint: 'Budgets, policy gate & secret vault', keywords: 'guardrails spend ceilings vault openbao secrets' },
  library: { hint: 'Search the stored corpus', keywords: 'rag retrieval search corpus context' },
  memories: { hint: 'Distilled lessons from runs', keywords: 'lessons distilled facts memory' },
  signals: { hint: 'Research and signal radar', keywords: 'radar feeds papers releases' },
  learn: { hint: 'Visual lessons and spaced recall', keywords: 'learn graph engineering MiTiReLa review' },
  systems: { hint: 'Command center, fleet table & Proxmox', keywords: 'fleet hosts proxmox vps cluster nodes' },
  sandboxes: { hint: 'Box builder, templates & active boxes', keywords: 'boxes sandboxes containers k8s networkpolicy' },
  'connect-sys': { hint: 'External service & API integrations', keywords: 'connectors integrations paperclip github proxmox' },
  'connect-id': { hint: 'OIDC provider, RBAC groups & clients', keywords: 'sso oidc keycloak auth rbac' },
  architecture: { hint: 'Control-plane seams & C4 model', keywords: 'harness architecture c4 control-plane' },
  'developer-api': { hint: 'REST API endpoints & hub-mcp tools', keywords: 'api rest openapi mcp tools endpoints developer hub-mcp' },
}

function toNavLink(item: (typeof DEFAULT_NAV_ITEMS)[number]): NavLink {
  const meta = LINK_META[item.id]
  return {
    id: item.id,
    label: item.label,
    href: item.href,
    ...(meta?.hint ? { hint: meta.hint } : {}),
    ...(meta?.keywords ? { keywords: meta.keywords } : {}),
  }
}

const SECTIONS: NavSection[] = [
  {
    id: 'core',
    label: 'Core',
    links: DEFAULT_NAV_ITEMS.filter((i) => i.group === 'core' && !i.hidden && i.kind !== 'divider').map(toNavLink),
  },
  ...DEFAULT_NAV_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    links: DEFAULT_NAV_ITEMS
      .filter((i) => i.group === g.id && !i.hidden && i.kind !== 'divider')
      .map(toNavLink),
  })),
]

/** Top-bar account menu destination (`/profile`): `Preferences` lives in the avatar menu, never in a sidebar drawer. */
const ACCOUNT: NavLink[] = [{ id: 'profile', label: 'Preferences', href: '/profile' }]

/** The side menu and catalog areas, derived from IA v4 workspace defaults and the live catalog. */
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

const ALIASES: Record<string, string> = {}

/** The most specific workspace link a pathname belongs to; Home matches only `/`. */
export function currentLink(nav: Nav, pathname: string): NavLink | null {
  const alias = ALIASES[pathname]
  if (alias) return nav.top.find((l) => l.id === alias) ?? null
  let best: NavLink | null = null
  for (const l of nav.top) {
    const matches = l.href === '/' ? pathname === '/' : pathname === l.href || pathname.startsWith(l.href + '/')
    if (matches && (!best || l.href.length > best.href.length)) {
      best = l
    }
  }
  return best
}

/** Spec 0053 + Spec 0076: full-bleed graph, board, fleet, and cockpit routes (`main.wide`). */
const WIDE = ['/', '/facts', '/agents', '/runs', '/loops', '/work', '/harness', '/developer', '/systems', '/studio', '/notebook', '/operations/approvals']
export function widePage(pathname: string): boolean {
  return WIDE.some((p) => pathname === p || (p !== '/' && pathname.startsWith(p + '/')))
}

/** Whether a page is one of spec 0001's catalog pages, an area or a room. */
export function catalogPage(pathname: string): boolean {
  return pathname.startsWith('/areas/') || pathname.startsWith('/rooms/')
}

const segment = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
const SECTION_LABELS: Record<string, string> = Object.fromEntries([
  ...DEFAULT_NAV_ITEMS.filter((i) => i.href !== '/').map((i) => [i.href, i.label]),
  ...ACCOUNT.map((l) => [l.href, l.label]),
])

/** The top bar's trail: `Central Hub / Runs`, `Central Hub / Runs / <run>`, `Central Hub / Catalog / <area> / <room>`.
 *  Every label comes from the IA v4 nav or the path. The last crumb is the current page and has no link. */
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
      if (link.href === '/notebook' && pathname !== '/notebook/search') {
        rest.forEach((s, i) => trail.push({ label: segment(s), href: `${link.href}/${rest.slice(0, i + 1).join('/')}` }))
      } else if (rest.length > 0) {
        trail.push({ label: SECTION_LABELS[pathname] ?? segment(rest[rest.length - 1]), href: pathname })
      }
    }
  }
  trail[trail.length - 1] = { label: trail[trail.length - 1].label }
  return trail
}
