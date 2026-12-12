import type { Nav } from './nav'
import { CONNECT_TABS } from './workbench-catalog'

export interface PaletteLink { label: string; href: string; group?: string; keywords?: string }

/** Every link of the menu as one flat deduplicated list, including every `/connect/*` section. Spec 0049: spec 0001's
 *  areas and rooms are no longer offered (the Lab Map is gone). */
export function flattenNav(nav: Nav): PaletteLink[] {
  const top: PaletteLink[] = nav.top.map((l) =>
    l.keywords ? { label: l.label, href: l.href, keywords: l.keywords } : { label: l.label, href: l.href },
  )
  const seen = new Set(top.map((l) => l.href))
  for (const t of CONNECT_TABS) {
    if (t.href !== '/connect' && !seen.has(t.href)) {
      top.push({ label: t.label, href: t.href, group: 'Connect' })
      seen.add(t.href)
    }
  }
  return top
}

/** Case-insensitive substring match on the label (or, spec 0067, a link's keywords: Loops & Schedules is found by
 *  "loops" or "nested", System Architecture by "harness"); labels that start with the query come first. */
export function filterLinks(links: PaletteLink[], query: string): PaletteLink[] {
  const q = query.trim().toLowerCase()
  if (!q) return links
  const hits = links.filter((l) => l.label.toLowerCase().includes(q) || (l.keywords ?? '').toLowerCase().includes(q))
  const starts = hits.filter((l) => l.label.toLowerCase().startsWith(q))
  return [...starts, ...hits.filter((l) => !starts.includes(l))]
}
