import { describe, expect, it } from 'vitest'
import { buildNav } from '@/lib/nav'
import { filterLinks, flattenNav } from '@/lib/palette'
import { CONNECT_TABS } from '@/lib/workbench-catalog'
import { loadCatalog } from '@/lib/catalog'

const nav = buildNav(loadCatalog())
const links = flattenNav(nav)

describe('command palette matching', () => {
  it('an empty query returns every link (req 1)', () => {
    expect(filterLinks(links, '')).toHaveLength(links.length)
    expect(filterLinks(links, '   ')).toHaveLength(links.length)
  })
  it('matches case-insensitively and ranks prefix matches first (req 1)', () => {
    const sample = [
      { label: 'Backups', href: '/a' }, { label: 'Notebook backups', href: '/b' }, { label: 'Hub', href: '/' },
    ]
    expect(filterLinks(sample, 'BACK').map((l) => l.label)).toEqual(['Backups', 'Notebook backups'])
  })
  it('returns nothing for no match, and only links from the nav (req 2)', () => {
    expect(filterLinks(links, 'zzzzqqqq')).toEqual([])
    for (const l of filterLinks(links, 'a')) expect(links).toContain(l)
  })
})

describe('the palette after the menu was grouped (spec 0034)', () => {
  it('reaches every workspace and Connect section, each once, and no area or room (spec 0049)', () => {
    const hrefs = links.map((l) => l.href)
    // Spec 0067: and Profile, which the avatar menu holds rather than the side menu.
    const want = [...new Set([...nav.sections.flatMap((s) => s.links.map((l) => l.href)), ...nav.account.map((l) => l.href), ...CONNECT_TABS.map((t) => t.href).filter((h) => h !== '/connect')])]
    expect(hrefs.sort()).toEqual(want.sort())
    expect(new Set(hrefs).size).toBe(hrefs.length)
    expect(filterLinks(links, 'loops').map((l) => l.href)).toContain('/loops')  // spec 0076: its own page
  })
})
