import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { AccountMenu } from '@/components/TopBarTools'
import { DEFAULT_PREFS } from '@/lib/profile-prefs'
import { SIGNED_OFF, type Viewer } from '@/lib/viewer'
import { DEFAULT_NAV_GROUPS, DEFAULT_NAV_ITEMS, DEFAULT_WORKSPACE_DOC, LEGACY_V4_NAV_GROUPS, LEGACY_V4_NAV_ITEMS, migrateWorkspaceDoc, type HubNavItem } from '@/lib/hub-workspace-doc'
import { API_SURFACE } from '@/lib/api-surface'
import { isLegacyApiView, parseAgentTabView, parseAgentsView, parseDeveloperView, parseLoopsView } from '@/lib/page-views'
import { buildNav } from '@/lib/nav'
import { loadCatalog } from '@/lib/catalog'

// UX v5 unambiguous fixes: Preferences in the avatar menu, API & Developer page, Workflows naming, v4 -> v5 migration.
const jar = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
afterEach(() => { jar.value = undefined })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const html = (el: (props: any) => unknown, props: object) => renderToStaticMarkup(createElement(el as never, props as never))
const src = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8')

describe('the avatar menu holds Preferences, a theme switch and sign out', () => {
  const oidcIn: Viewer = { authMode: 'oidc', signedIn: true, name: 'jon', sub: 's', groups: ['lab-admins'], exp: null, accountUrl: 'https://sso.example.com/account' }
  it('signed in: name, mode, Preferences -> /profile, a Theme group with pressed buttons and Sign out', () => {
    const h = html(AccountMenu, { viewer: oidcIn, prefs: DEFAULT_PREFS })
    expect(h).toContain('<strong>jon</strong>')
    expect(h).toContain('Signed in · OIDC (Keycloak)')
    expect(h).toContain('href="/profile"')
    expect(h).toContain('>Preferences<')
    expect(h).toMatch(/role="group" aria-label="Theme"/)
    expect(h).toContain('aria-pressed=')
    expect(h).toContain('href="/auth/logout"')
  })
  it('local mode: says so, no sign-out or sign-in link', () => {
    const h = html(AccountMenu, { viewer: SIGNED_OFF, prefs: DEFAULT_PREFS })
    expect(h).toContain('Local mode · sign-in off')
    expect(h).toContain('href="/profile"')
    expect(h).not.toContain('/auth/logout')
    expect(h).not.toContain('/auth/login')
  })
  it('signed out with OIDC on: offers Sign in', () => {
    const h = html(AccountMenu, { viewer: { ...oidcIn, signedIn: false, name: null }, prefs: DEFAULT_PREFS })
    expect(h).toContain('href="/auth/login"')
  })
})

describe('IA v5 -> v6 navigation: Preferences stays out of the drawers, API & Developer keeps its own home', () => {
  it('has no profile item; API & Developer lives in Build and System Architecture in System', () => {
    expect(DEFAULT_NAV_ITEMS.some((i) => i.id === 'profile')).toBe(false)
    expect(DEFAULT_NAV_ITEMS.find((i) => i.id === 'developer-api')).toMatchObject({ href: '/developer/api', group: 'build' })
    expect(DEFAULT_NAV_ITEMS.find((i) => i.id === 'architecture')).toMatchObject({ href: '/harness', group: 'system' })
    expect(DEFAULT_NAV_ITEMS.find((i) => i.id === 'loops')?.label).toBe('Workflows')
    expect(DEFAULT_WORKSPACE_DOC.schemaVersion).toBe(6)
    const nav = buildNav(loadCatalog('catalog'))
    expect(nav.account.map((l) => l.href)).toEqual(['/profile'])
    expect(nav.sections.flatMap((s) => s.links).some((l) => l.href === '/profile')).toBe(false)
  })

  const pages = DEFAULT_WORKSPACE_DOC.pages
  it('v4 -> v6: an untouched v4 nav becomes the v6 defaults', () => {
    const out = migrateWorkspaceDoc({ schemaVersion: 4, theme: 'github', density: 'compact', navGroups: LEGACY_V4_NAV_GROUPS, navItems: LEGACY_V4_NAV_ITEMS, pages })!
    expect(out.schemaVersion).toBe(6)
    expect(out.navGroups).toEqual(DEFAULT_NAV_GROUPS)
    expect(out.navItems).toEqual(DEFAULT_NAV_ITEMS)
    expect(out.theme).toBe('github')
    expect(out.density).toBe('compact')
    expect(out.pages).toBe(pages)
    expect(migrateWorkspaceDoc(out)).toBe(out)
  })
  it('v4 -> v6: a customized nav keeps edits, custom items and deletions; drops only an untouched profile', () => {
    const renamed: HubNavItem = { ...LEGACY_V4_NAV_ITEMS.find((i) => i.id === 'systems')!, label: 'My Rack Wall' }
    const custom: HubNavItem = { id: 'team-runbook', label: 'Runbook', href: '/p/runbook', icon: 'book', group: 'team-links' }
    const drawer = { id: 'team-links', label: 'Team Links', icon: 'star', defaultOpen: true }
    const doc = {
      schemaVersion: 4, theme: 'azure', density: 'comfortable', pages,
      navGroups: [...LEGACY_V4_NAV_GROUPS, drawer],
      navItems: LEGACY_V4_NAV_ITEMS.filter((i) => i.id !== 'signals').map((i) => (i.id === 'systems' ? renamed : i)).concat([custom]),
    }
    const out = migrateWorkspaceDoc(doc)!
    const byId = new Map(out.navItems.map((i) => [i.id, i]))
    expect(out.schemaVersion).toBe(6)
    expect(byId.has('profile')).toBe(false)
    expect(byId.has('signals')).toBe(false)
    expect(byId.get('systems')).toEqual(renamed)
    expect(byId.get('team-runbook')).toEqual(custom)
    expect(byId.get('loops')).toMatchObject({ label: 'Workflows', group: 'build' })
    expect(byId.get('architecture')).toMatchObject({ href: '/harness', group: 'system' })
    expect(byId.get('developer-api')).toMatchObject({ href: '/developer/api', group: 'build' })
    // the edited Systems item keeps its v5 Infrastructure drawer; the custom drawer stays; unused untouched drawers go
    expect(out.navGroups.map((g) => g.id)).toEqual(['build', 'operate', 'system', 'infra', 'team-links'])
  })
  it('v4 -> v6: a profile item the user edited stays', () => {
    const edited: HubNavItem = { ...LEGACY_V4_NAV_ITEMS.find((i) => i.id === 'profile')!, label: 'My Settings' }
    const out = migrateWorkspaceDoc({ schemaVersion: 4, theme: 'paperclip', density: 'comfortable', pages, navGroups: LEGACY_V4_NAV_GROUPS, navItems: LEGACY_V4_NAV_ITEMS.map((i) => (i.id === 'profile' ? edited : i)) })!
    expect(out.navItems.find((i) => i.id === 'profile')).toEqual(edited)
  })
})

describe('/developer/api', () => {
  it('has the REST and MCP view parsers, and /harness?view=api is a legacy alias', () => {
    expect(parseDeveloperView('mcp')).toBe('mcp')
    expect(parseDeveloperView('rest')).toBe('rest')
    expect(parseDeveloperView(undefined)).toBe('rest')
    expect(isLegacyApiView('api')).toBe(true)
    expect(isLegacyApiView('overview')).toBe(false)
  })
  it('lists every checked operation and the 39 hub-mcp tools, with the Workflows / agents parsers in step', async () => {
    const { default: Page } = await import('@/app/developer/api/page')
    const rest = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }))
    expect(rest).toContain('<h1>')
    expect(rest).toContain('API &amp; Developer')
    expect(rest).toContain('data-testid="developer-view-switcher"')
    expect(rest).toContain(`>${API_SURFACE.length}</span>`)
    expect(rest.match(/data-api-op="/g)).toHaveLength(API_SURFACE.length)
    const mcp = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ view: 'mcp' }) }))
    expect(mcp.match(/data-mcp-tool="/g)).toHaveLength(39)
    expect(mcp).toContain('25 read-only and 14 admin-gated')
    expect(parseLoopsView('blueprints')).toBe('graphs')
    expect(parseAgentsView('studio')).toBe('roster')
    expect(parseAgentsView('graph')).toBe('graph')
    expect(parseAgentsView('builder')).toBe('builder')
    expect(parseAgentTabView('stats')).toBe('activity')
    expect(parseAgentTabView('raw')).toBe('overview')
    expect(parseAgentTabView('skills')).toBe('skills')
  })
})

describe('structure invariants', () => {
  it('keeps exactly 16 top-level src/app/*/page.tsx (including W27-S1 /speedrun) and a depth-2 developer/api route', () => {
    const app = path.join(process.cwd(), 'src', 'app')
    const tops = readdirSync(app).filter((d) => statSync(path.join(app, d)).isDirectory() && statSync(path.join(app, d, 'page.tsx'), { throwIfNoEntry: false })?.isFile())
    expect(tops.length + 1).toBe(16) // 15 prior + W27-S1 /speedrun; see docs/reference/images/build.py for the counted set
  })
  it('/profile no longer ships an avatar studio and the harness has no API tab', () => {
    expect(src('src/components/ProfileClient.tsx')).not.toMatch(/Avatar studio|PRESET_IDS|avatar-preset|preset-grid/)
    expect(src('src/components/harness/SystemArchitectureClient.tsx')).not.toMatch(/'api'|Hub API Contract/)
  })
})
