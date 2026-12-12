import { describe, expect, it } from 'vitest'
import { loadCatalog } from '@/lib/catalog'
import { breadcrumb, buildNav, catalogPage, currentLink } from '@/lib/nav'

describe('nav builder', () => {
  const c = loadCatalog('catalog')
  it('gives the same menu for the same catalog', () => {
    expect(buildNav(c)).toEqual(buildNav(structuredClone(c)))
  })
  it('has one group per area and one link per room', () => {
    const n = buildNav(c)
    expect(n.areas.map((a) => a.id)).toEqual(c.areas.map((a) => a.id))
    expect(n.areas.flatMap((a) => a.children).length).toBe(c.rooms.length)
  })
  it('has the Agents link', () => {
    expect(buildNav(c).top.map((l) => l.href)).toContain('/agents')
  })
  it('has the Facts link', () => {
    expect(buildNav(c).top.map((l) => l.href)).toContain('/facts')
  })
  it('has the Runs link (spec 0022)', () => {
    expect(buildNav(c).top.map((l) => l.href)).toContain('/runs')
  })
  it('has the Chat link (spec 0038)', () => {
    expect(buildNav(c).top.map((l) => l.href)).toContain('/chat')
  })
  it('has the Connect link (spec 0036)', () => {
    expect(buildNav(c).top.map((l) => l.href)).toContain('/connect')
  })
  it('has the Harness link (spec 0030)', () => {
    expect(buildNav(c).top.map((l) => l.href)).toContain('/harness')
  })
  it('a room missing from the catalog is not in the menu', () => {
    const fewer = { areas: c.areas, rooms: c.rooms.filter((r) => r.id !== 'keycloak') }
    const ids = buildNav(fewer).areas.flatMap((a) => a.children.map((l) => l.id))
    expect(ids).not.toContain('keycloak')
  })
})

// Spec 0034: the workspaces in groups (four since spec 0067) and the top bar's breadcrumb; spec 0049 took the Lab Map out of the menu.
describe('grouped workbench menu (spec 0034)', () => {
  const nav = buildNav(loadCatalog('catalog'))
  it('groups the workspaces as Command, Fleet & Infra, Knowledge and Tools, in order, each page once (spec 0067)', () => {
    // Spec 0067: four sections; /harness is named Architecture; Profile is the avatar menu's. Spec 0076: Loops joins Command.
    expect(nav.sections.map((s) => [s.label, s.links.map((l) => `${l.label} ${l.href}`)])).toEqual([
      ['Command', ['Home /', 'Work /work', 'Runs /runs', 'Loops /loops', 'Chat /chat']],
      ['Fleet & Infra', ['Agents /agents', 'Systems /systems', 'Connect /connect']],
      ['Knowledge', ['Notebook /notebook', 'Library & Context /knowledge/library', 'Memories /knowledge/memories', 'Facts /facts', 'Signals /signals']],
      ['Tools', ['Studio /studio', 'Architecture /harness', 'Dictionary /dictionary']],
    ])
    expect(nav.account.map((l) => l.href)).toEqual(['/profile'])
    expect(nav.top).toEqual([...nav.sections.flatMap((s) => s.links), ...nav.account])
    expect(new Set(nav.top.map((l) => l.href)).size).toBe(nav.top.length)
  })
  it('keeps every area and room out of the sections', () => {
    const sectionHrefs = nav.sections.flatMap((s) => s.links.map((l) => l.href))
    for (const a of nav.areas) {
      expect(sectionHrefs).not.toContain(a.href)
      for (const r of a.children) expect(sectionHrefs).not.toContain(r.href)
    }
  })
  it('knows an area or room page, the catalog pages still served by link', () => {
    const a = nav.areas.find((x) => x.children.length > 0)!
    expect(catalogPage(a.href)).toBe(true)
    expect(catalogPage(a.children[0].href)).toBe(true)
    for (const p of ['/', '/runs', '/facts', '/agents/builder', '/areasx', '/roomsy']) expect(catalogPage(p), p).toBe(false)
  })
  it('marks the workspace a page is under, home only on /', () => {
    expect(currentLink(nav, '/')?.id).toBe('hub')
    expect(currentLink(nav, '/runs')?.id).toBe('runs')
    expect(currentLink(nav, '/runs/run-1')?.id).toBe('runs')
    expect(currentLink(nav, '/loops')?.id).toBe('loops')
    expect(currentLink(nav, '/profile')?.id).toBe('profile')
    expect(currentLink(nav, '/runsx')).toBeNull()
    expect(currentLink(nav, '/areas/x')).toBeNull()
  })
  it('builds the breadcrumb from the nav and the path, the last crumb unlinked', () => {
    expect(breadcrumb(nav, '/')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Home' }])
    expect(breadcrumb(nav, '/runs')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Runs' }])
    expect(breadcrumb(nav, '/agents')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Agents' }])
    expect(breadcrumb(nav, '/connect')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Connect' }])
    expect(breadcrumb(nav, '/runs/run%201')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Runs', href: '/runs' }, { label: 'run 1' }])
    expect(breadcrumb(nav, '/notebook/a/%E0%A4')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Notebook', href: '/notebook' }, { label: 'a', href: '/notebook/a' }, { label: '%E0%A4' }])
    const a = nav.areas.find((x) => x.children.length > 0)!
    expect(breadcrumb(nav, a.href)).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Catalog' }, { label: a.label }])
    expect(breadcrumb(nav, a.children[0].href)).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Catalog' }, { label: a.label, href: a.href }, { label: a.children[0].label }])
    // Spec 0049: a Connect section is named in the trail, not by its path segment.
    expect(breadcrumb(nav, '/connect/identity')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Connect', href: '/connect' }, { label: 'Identity & Access' }])
    expect(breadcrumb(nav, '/connect/guardrails')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Connect', href: '/connect' }, { label: 'Guardrails & Vault' }])
    expect(breadcrumb(nav, '/nowhere')).toEqual([{ label: 'Central Hub' }])
  })
})
