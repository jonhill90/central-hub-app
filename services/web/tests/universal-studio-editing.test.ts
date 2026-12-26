import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { loadCatalog } from '@/lib/catalog'
import { buildNav } from '@/lib/nav'
import {
  DEFAULT_WORKSPACE_DOC,
  ensureRoutePageDoc,
  findRoutePageDoc,
  migrateWorkspaceDoc,
  pruneEmptyRoutePages,
  resolveStudioPageIdForPath,
  restoreBuiltInRoute,
  type HubPageDoc,
  type HubWorkspaceDoc,
} from '@/lib/hub-workspace-doc'
import { QUICK_HARNESSES, quickModelBody, quickProviderBody } from '@/lib/acpx'
import type { TinkerLiveData } from '@/lib/tinker-data'

let pathname = '/'
let ctxDoc: HubWorkspaceDoc = DEFAULT_WORKSPACE_DOC
vi.mock('next/navigation', () => ({ usePathname: () => pathname, useRouter: () => ({ push: () => {} }) }))
vi.mock('@/components/studio/HubWorkspaceProvider', async (orig) => {
  const real = await orig<typeof import('@/components/studio/HubWorkspaceProvider')>()
  return {
    ...real,
    useHubWorkspace: () => ({
      doc: ctxDoc,
      setDoc: () => {},
      undo: () => {},
      redo: () => {},
      canUndo: false,
      canRedo: false,
      resetWorkspace: () => {},
      studioOpen: false,
      studioPageId: 'home',
      openStudio: () => {},
      closeStudio: () => {},
      setStudioPageId: () => {},
      filters: {},
      setFilter: () => {},
      toggleFilter: () => {},
      clearFilterKey: () => {},
      clearFilters: () => {},
      savedTick: 0,
    }),
  }
})
const { Shell } = await import('@/components/Shell')

const nav = buildNav(loadCatalog('catalog'))
const liveData = {} as TinkerLiveData
const withRoute = (page: Partial<HubPageDoc> & { routePath: string }): HubWorkspaceDoc => ({
  ...DEFAULT_WORKSPACE_DOC,
  pages: [
    ...DEFAULT_WORKSPACE_DOC.pages,
    {
      id: `route-${page.routePath.slice(1).replace(/\//g, '-')}`,
      slug: `route-${page.routePath.slice(1).replace(/\//g, '-')}`,
      name: 'Custom',
      kind: 'route',
      blocks: [],
      routeSlotMode: 'above',
      ...page,
    },
  ],
})
const header = (title: string) => ({ id: `b-${title}`, type: 'PageHeader' as const, props: { title, subtitle: 's', badge: 'Studio', ctaLabel: '', ctaHref: '/' } })
const render = (path: string, doc: HubWorkspaceDoc) => {
  pathname = path
  ctxDoc = doc
  return renderToStaticMarkup(createElement(Shell, { nav, liveData, children: createElement('p', { id: 'builtin' }, 'BUILTIN-VIEW') }))
}

const BUILT_IN_ROUTES = [
  '/systems', '/runs', '/connect', '/connect/harnesses', '/connect/extensions', '/connect/guardrails', '/connect/systems', '/connect/identity',
  '/agents', '/loops', '/operations/approvals', '/systems/sandboxes', '/harness', '/signals', '/notebook', '/facts', '/profile', '/chat', '/work',
  '/knowledge/library', '/knowledge/memories', '/dictionary',
]

describe('ensureRoutePageDoc / findRoutePageDoc', () => {
  it('returns native pages untouched for /, /studio and /p/[slug]', () => {
    for (const p of ['/', '/studio', '/p/command-overview']) {
      const r = ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, p)
      expect(r.doc).toBe(DEFAULT_WORKSPACE_DOC)
      expect(r.page.kind).not.toBe('route')
    }
    expect(ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, '/').page.id).toBe('home')
  })

  it('creates a clean route page for every other built-in route, titled from the nav label', () => {
    for (const p of BUILT_IN_ROUTES) {
      const r = ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, p)
      expect(r.page.kind).toBe('route')
      expect(r.page.routePath).toBe(p)
      // design spec fnv1a-7e19f85e 9C: a new route page is a full widget grid that replaces the built-in view
      expect(r.page.routeSlotMode).toBe('replace')
      expect(r.page.blocks).toEqual([])
      expect(r.page.id).toBe(`route-${p.slice(1).replace(/[^a-z0-9]+/g, '-')}`)
      expect(r.doc.pages).toHaveLength(DEFAULT_WORKSPACE_DOC.pages.length + 1)
      // the editor resolves its active page from the id: it must be the route page, never Home
      expect(r.doc.pages.find((x) => x.id === r.page.id)).toBe(r.page)
      expect(resolveStudioPageIdForPath(p, r.doc, 'home')).toBe(r.page.id)
    }
    expect(ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, '/systems').page.name).toBe('Systems & Fleet')
    expect(ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, '/runs').page.name).toBe('Runs')
    expect(ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, '/systems', 'Custom Title').page.name).toBe('Custom Title')
    expect(ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, '/unknown/thing-x').page.name).toBe('Thing x')
  })

  it('is idempotent, normalizes trailing slashes and query strings, and never mutates its input', () => {
    const before = JSON.stringify(DEFAULT_WORKSPACE_DOC)
    const first = ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, '/systems/?x=1#h')
    expect(first.page.routePath).toBe('/systems')
    const second = ensureRoutePageDoc(first.doc, '/systems')
    expect(second.doc).toBe(first.doc)
    expect(second.page).toBe(first.page)
    expect(JSON.stringify(DEFAULT_WORKSPACE_DOC)).toBe(before)
  })

  it('findRoutePageDoc only returns a route page that has blocks, so an empty replace page never blanks the screen', () => {
    expect(findRoutePageDoc(DEFAULT_WORKSPACE_DOC, '/systems')).toBeUndefined()
    expect(findRoutePageDoc(ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, '/systems').doc, '/systems')).toBeUndefined()
    const filled = withRoute({ routePath: '/systems', blocks: [header('X')] })
    expect(findRoutePageDoc(filled, '/systems')?.routePath).toBe('/systems')
    expect(findRoutePageDoc(filled, '/systems/')?.routePath).toBe('/systems')
    expect(findRoutePageDoc(filled, '/runs')).toBeUndefined()
    expect(findRoutePageDoc(withRoute({ routePath: '/runs', routeSlotMode: 'replace' }), '/runs')).toBeUndefined()
    const replaced = withRoute({ routePath: '/runs', routeSlotMode: 'replace', blocks: [header('R')] })
    expect(findRoutePageDoc(replaced, '/runs')?.routeSlotMode).toBe('replace')
    expect(findRoutePageDoc(withRoute({ routePath: '/', blocks: [header('X')] }), '/')).toBeUndefined()
  })

  it('prunes untouched route pages and restores a customized one to the built-in view', () => {
    const opened = ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, '/systems').doc
    expect(pruneEmptyRoutePages(opened).pages).toHaveLength(DEFAULT_WORKSPACE_DOC.pages.length)
    expect(pruneEmptyRoutePages(withRoute({ routePath: '/runs', routeSlotMode: 'replace' })).pages).toHaveLength(DEFAULT_WORKSPACE_DOC.pages.length)
    expect(pruneEmptyRoutePages(DEFAULT_WORKSPACE_DOC)).toBe(DEFAULT_WORKSPACE_DOC)
    const filled = withRoute({ routePath: '/systems', routeSlotMode: 'replace', blocks: [header('X')] })
    expect(pruneEmptyRoutePages(filled)).toBe(filled)
    const restored = restoreBuiltInRoute(filled, 'route-systems')
    const page = restored.pages.find((p) => p.id === 'route-systems')!
    expect(page.blocks).toEqual([])
    expect(page.routeSlotMode).toBe('above')
    expect(findRoutePageDoc(restored, '/systems')).toBeUndefined()
    // non-route pages are never touched by restore
    expect(restoreBuiltInRoute(filled, 'home').pages.find((p) => p.id === 'home')).toBe(filled.pages.find((p) => p.id === 'home'))
  })
})

describe('schemaVersion 6 backwards compatibility', () => {
  it('keeps docs without routePath/routeSlotMode valid and unchanged', () => {
    expect(DEFAULT_WORKSPACE_DOC.schemaVersion).toBe(6)
    expect(migrateWorkspaceDoc(DEFAULT_WORKSPACE_DOC)).toBe(DEFAULT_WORKSPACE_DOC)
    for (const pg of DEFAULT_WORKSPACE_DOC.pages) {
      expect(pg.routePath).toBeUndefined()
      expect(pg.routeSlotMode).toBeUndefined()
    }
  })

  it('round-trips a doc with route pages, and still migrates v1-v3 docs', () => {
    const doc = withRoute({ routePath: '/runs', routeSlotMode: 'below', blocks: [header('R')] })
    const round = migrateWorkspaceDoc(JSON.parse(JSON.stringify(doc)))!
    expect(round.pages.find((p) => p.routePath === '/runs')?.routeSlotMode).toBe('below')
    const v3 = migrateWorkspaceDoc({ ...DEFAULT_WORKSPACE_DOC, schemaVersion: 3 })
    expect(v3?.schemaVersion).toBe(6)
    const v1 = migrateWorkspaceDoc({ ...DEFAULT_WORKSPACE_DOC, schemaVersion: 1 })
    expect(v1?.schemaVersion).toBe(6)
  })
})

describe('Shell renders route-bound Studio pages', () => {
  it('renders only the built-in view when a route has no customization', () => {
    for (const p of ['/systems', '/runs']) {
      const html = render(p, DEFAULT_WORKSPACE_DOC)
      expect(html).toContain('BUILTIN-VIEW')
      expect(html).not.toContain('route-studio-slot')
    }
    // an opened-but-empty route page changes nothing
    const html = render('/systems', ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, '/systems').doc)
    expect(html).toContain('BUILTIN-VIEW')
    expect(html).not.toContain('route-studio-slot')
  })

  it('above: custom blocks come before the built-in view', () => {
    const html = render('/systems', withRoute({ routePath: '/systems', routeSlotMode: 'above', blocks: [header('Fleet Banner')] }))
    expect(html).toContain('data-testid="route-studio-slot"')
    expect(html).toContain('data-slot-mode="above"')
    expect(html.indexOf('Fleet Banner')).toBeGreaterThan(-1)
    expect(html.indexOf('Fleet Banner')).toBeLessThan(html.indexOf('BUILTIN-VIEW'))
  })

  it('below: custom blocks come after the built-in view', () => {
    const html = render('/runs', withRoute({ routePath: '/runs', routeSlotMode: 'below', blocks: [header('Runs Footer')] }))
    expect(html).toContain('data-slot-mode="below"')
    expect(html.indexOf('BUILTIN-VIEW')).toBeGreaterThan(-1)
    expect(html.indexOf('BUILTIN-VIEW')).toBeLessThan(html.indexOf('Runs Footer'))
  })

  it('replace: custom blocks stand in for the built-in view', () => {
    const html = render('/systems', withRoute({ routePath: '/systems', routeSlotMode: 'replace', blocks: [header('Replaced Fleet')] }))
    expect(html).toContain('Replaced Fleet')
    expect(html).not.toContain('BUILTIN-VIEW')
    expect(html).not.toContain('route-studio-bar')
  })

  it('replace with no blocks keeps the built-in view, so the operator is never trapped on a blank screen (9C)', () => {
    const html = render('/runs', withRoute({ routePath: '/runs', routeSlotMode: 'replace', blocks: [] }))
    expect(html).toContain('BUILTIN-VIEW')
    expect(html).not.toContain('route-studio-slot')
  })

  it('a route page only affects its own pathname, and never /, /studio or /p/*', () => {
    const doc = withRoute({ routePath: '/systems', routeSlotMode: 'replace', blocks: [header('Only Systems')] })
    for (const p of ['/runs', '/systems/sandboxes', '/connect']) {
      const html = render(p, doc)
      expect(html).toContain('BUILTIN-VIEW')
      expect(html).not.toContain('Only Systems')
    }
  })

  it('keeps the four pinned core SSR sidebar links', () => {
    const html = render('/systems', DEFAULT_WORKSPACE_DOC)
    const side = html.match(/<nav id="side".*<\/nav>/s)?.[0] ?? ''
    expect((side.match(/<a /g) ?? []).length).toBeGreaterThanOrEqual(4)
  })
})

describe('Studio opens on the current route, never silently on Home', () => {
  const shellSrc = readFileSync('src/components/Shell.tsx', 'utf8')
  const editorSrc = readFileSync('src/components/studio/HubSelfEditor.tsx', 'utf8')

  it('Shell launches Studio through ensureRoutePageDoc for non-native routes', () => {
    expect(shellSrc).toContain('ensureRoutePageDoc(doc, path)')
    expect(shellSrc).toContain('openStudioDock(page.id)')
    expect(shellSrc).toContain('resolveStudioPageIdForPath(path, doc, studioPageId)')
    expect(shellSrc).not.toContain("openStudio('home')")
  })

  it('for /systems the launched page id is a route page, not home', () => {
    for (const p of BUILT_IN_ROUTES) {
      const { doc, page } = ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, p)
      expect(page.id).not.toBe('home')
      expect(doc.pages.find((x) => x.id === page.id || x.slug === page.id)?.routePath).toBe(p)
    }
  })

  it('HubSelfEditor shows route controls: pill, three-mode toggle, restore, and the friendly dropzone', () => {
    expect(editorSrc).toContain('Editing route: {activePage.routePath}')
    expect(editorSrc).toContain('Above built-in')
    expect(editorSrc).toContain('Below built-in')
    expect(editorSrc).toContain('Replace built-in')
    expect(editorSrc).toContain('Restore built-in view')
    expect(editorSrc).toContain('Drag or click any block from the left palette to customize')
    expect(editorSrc).toContain('Choose Above, Below, or Replace built-in view.')
    expect(editorSrc).toContain('restoreBuiltInRoute(prev, activePage.id)')
    // existing editor features stay wired
    for (const kept of ['TutorialHud', 'undo', 'redo', 'moveBlockToTarget', 'insertBlockAtTarget', 'STUDIO_BLOCK_DRAG_MIME']) expect(editorSrc).toContain(kept)
  })
})

describe('Codex Pro (acpx) label', () => {
  it('shows Codex Pro / ChatGPT Pro while the ids stay backwards-compatible', () => {
    const codex = QUICK_HARNESSES[1]
    expect(codex.display_name).toBe('Codex Pro (acpx)')
    expect(codex.plan).toBe('ChatGPT Pro subscription')
    expect(codex.provider_id).toBe('codex-plus-acpx')
    expect(codex.harness).toBe('codex-acpx')
    expect(codex.model_id).toBe('codex-plus-acpx/default')
    expect(quickProviderBody(codex).base_url).toBe('acpx://codex-acpx')
    expect(quickModelBody(codex).display_name).toBe('Codex Pro (acpx) default')
    for (const f of ['src/lib/acpx.ts', 'src/lib/workbench-catalog.ts']) {
      const s = readFileSync(f, 'utf8')
      expect(s).not.toContain('Codex Plus (acpx)')
      expect(s).not.toContain('ChatGPT Plus subscription')
    }
  })
})
