// Design System Core & Studio Speedrun Engine (design spec fnv1a-7e19f85e, `src/lib/design-spec.json`): the linear-mono
// theme (10A), the 44px top bar (2A), four pins and the Build, Knowledge, Operate and System drawers in schemaVersion 6 (1A), new
// route pages as a full widget grid (9C), and the Design Speedrun engine in /studio (16Y).
import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import designSpecJson from '@/lib/design-spec.json'
import packJson from '@/lib/speedrun-pack-v1.json'
import {
  DESIGN_SPEC,
  canonicalJson,
  compileDesignSpec,
  deepMerge,
  designShell,
  designTheme,
  designTopbar,
  fnv1a32,
  parseAnswers,
  specHashOf,
  speedrunCode,
  speedrunStep,
  startSpeedrun,
  validateSpeedrunPack,
  type SpeedrunPack,
} from '@/lib/design-spec'
import {
  DEFAULT_NAV_GROUPS,
  DEFAULT_NAV_ITEMS,
  DEFAULT_WORKSPACE_DOC,
  LEGACY_V5_NAV_GROUPS,
  LEGACY_V5_NAV_ITEMS,
  ensureRoutePageDoc,
  findRoutePageDoc,
  migrateWorkspaceDoc,
  upgradeV5ToV6,
  type HubNavItem,
} from '@/lib/hub-workspace-doc'
import { parseStudioView } from '@/lib/page-views'
import { buildNav } from '@/lib/nav'
import { HUB_THEME_PRESETS } from '@/components/TopBarTools'
import { PROFILE_THEME_PRESETS } from '@/components/ProfileClient'
import { StudioSpeedrunEngine } from '@/components/StudioSpeedrunEngine'
import { Shell } from '@/components/Shell'
import Studio from '@/app/studio/page'

let pathname = '/'
vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: () => {}, replace: () => {} }),
}))

const src = (f: string) => readFileSync(f, 'utf8')
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const PACK = packJson as SpeedrunPack
const HEX = /#[0-9a-fA-F]{3,8}\b/

describe('design-spec.json (fnv1a-7e19f85e) and its typed accessors', () => {
  it('is the complete 16-round spec, read through src/lib/design-spec.ts', () => {
    expect(DESIGN_SPEC).toBe(designSpecJson)
    expect(DESIGN_SPEC.specHash).toBe('fnv1a-7e19f85e')
    expect(DESIGN_SPEC.schema).toBe('central-hub-design-spec/v1')
    expect(DESIGN_SPEC.pack.schema).toBe('central-hub-speedrun-pack/v1')
    expect(DESIGN_SPEC.speedrunCode).toBe('1A-2A-3A-4A-5A-6A-7A-8A-9C-10A | 11Y-12Y-13Y-14Y-15Y-16Y')
    expect(DESIGN_SPEC.complete).toBe(true)
    expect(DESIGN_SPEC.decisions).toHaveLength(16)
    expect(designShell()).toEqual({ nav: 'pins-drawers', pinned: ['Home', 'Chat', 'Runs', 'Agents'], drawers: ['Build', 'Operate', 'System'] })
    expect(designTopbar().heightPx).toBe(44)
    expect(designTheme()).toMatchObject({ name: 'linear-mono', radius: 5 })
  })

  it('compiles the pack with the committed answers back into the committed spec, code, answers and decisions', () => {
    const answers = parseAnswers(PACK, DESIGN_SPEC.answers)
    const out = compileDesignSpec(PACK, answers)
    expect(out.spec).toEqual(DESIGN_SPEC.spec)
    expect(out.speedrunCode).toBe(DESIGN_SPEC.speedrunCode)
    expect(out.answers).toBe(DESIGN_SPEC.answers)
    expect(out.decisions).toEqual(DESIGN_SPEC.decisions)
    expect(out.complete).toBe(true)
    expect(out.pack).toEqual(DESIGN_SPEC.pack)
  })

  it('hashes deterministically: FNV-1a vectors, key order does not matter, any change does', () => {
    expect(fnv1a32('')).toBe('811c9dc5')
    expect(fnv1a32('a')).toBe('e40c292c')
    expect(fnv1a32('foobar')).toBe('bf9cf968')
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}')
    expect(specHashOf({ a: 1, b: 2 })).toBe(specHashOf({ b: 2, a: 1 }))
    expect(specHashOf({ a: 1 })).not.toBe(specHashOf({ a: 2 }))
    const once = compileDesignSpec(PACK, parseAnswers(PACK, DESIGN_SPEC.answers)).specHash
    expect(once).toMatch(/^fnv1a-[0-9a-f]{8}$/)
    expect(compileDesignSpec(PACK, parseAnswers(PACK, DESIGN_SPEC.answers)).specHash).toBe(once)
    expect(deepMerge({ x: { a: 1, b: [1] } }, { x: { b: [2] } })).toEqual({ x: { a: 1, b: [2] } })
  })

  it('writes the code in round order, A/B/C/D group then Y/N group, leaving unanswered rounds out', () => {
    const answers = PACK.rounds.map(() => null as string | null)
    expect(speedrunCode(PACK, answers)).toBe('')
    answers[0] = 'B'
    answers[10] = 'N'
    expect(speedrunCode(PACK, answers)).toBe('1B | 11N')
  })

  it('validates uploaded packs against central-hub-speedrun-pack/v1', () => {
    expect(validateSpeedrunPack(PACK).ok).toBe(true)
    expect(validateSpeedrunPack(null)).toEqual({ ok: false, errors: ['The file is not a JSON object.'] })
    const bad = validateSpeedrunPack({ ...PACK, schema: 'other/v1', rounds: [{ ...PACK.rounds[0], options: PACK.rounds[0].options.slice(0, 3) }] })
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.errors.join(' ')).toContain('schema must be "central-hub-speedrun-pack/v1"')
      expect(bad.errors.join(' ')).toContain('rounds[0].options must have exactly the keys A, B, C, D')
    }
    expect(validateSpeedrunPack({ ...PACK, rounds: [PACK.rounds[0], PACK.rounds[0]] }).ok).toBe(false)
  })
})

describe('10A: the linear-mono theme', () => {
  const tokens = src('src/styles/tokens.css')
  const block = tokens.match(/:root\[data-theme-preset='linear-mono'\] \{([^}]*)\}/)?.[1] ?? ''

  it('defines the preset in rgb() only, with the spec colours, the emerald live dot and a 5px radius', () => {
    const want: Record<string, string> = {
      bg: 'rgb(11 12 14)', 'bg-subtle': 'rgb(14 15 18)', surface: 'rgb(19 20 23)', 'surface-subtle': 'rgb(16 17 20)', raised: 'rgb(26 28 32)',
      border: 'rgb(36 38 43)', 'border-subtle': 'rgb(28 30 35)', 'border-strong': 'rgb(54 57 64)', text: 'rgb(236 238 241)', muted: 'rgb(128 132 140)',
      accent: 'rgb(214 216 220)', 'accent-hover': 'rgb(236 238 241)', 'accent-fill': 'rgb(42 45 52)', 'accent-soft': 'rgb(214 216 220 / 0.10)',
      'on-accent': 'rgb(236 238 241)', live: 'rgb(63 185 80)', radius: '5px',
    }
    for (const [k, v] of Object.entries(want)) expect(block, k).toContain(`--${k}: ${v};`)
    expect(block).not.toMatch(HEX)
    // the spec's hex values are exactly these rgb() triples
    const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' ')})`
    const t = designTheme()
    expect([t.bg, t.surface, t.border, t.text, t.muted, t.accent, t.live].map(rgb)).toEqual([want.bg, want.surface, want.border, want.text, want.muted, want.accent, want.live])
  })

  it('keeps a swatch and --live on :root so var(--live) resolves on every preset', () => {
    const swatches = tokens.match(/\/\* Workspace theme presets[^\n]*\n:root \{([^}]*)\}/)?.[1] ?? ''
    expect(swatches).toContain('--swatch-linear-mono: rgb(11 12 14);')
    expect(swatches).toContain('--live: rgb(63 185 80);')
  })

  it('is the default preset for new docs and on SSR, first in every theme picker', () => {
    expect(DEFAULT_WORKSPACE_DOC.theme).toBe('linear-mono')
    expect(src('src/app/layout.tsx')).toContain('data-theme-preset="linear-mono"')
    expect(HUB_THEME_PRESETS[0]).toEqual({ id: 'linear-mono', label: 'Linear Mono', swatch: 'var(--swatch-linear-mono)' })
    expect(PROFILE_THEME_PRESETS[0]).toEqual(['linear-mono', 'Linear Mono'])
    expect(HUB_THEME_PRESETS[0]).toEqual({ id: 'linear-mono', label: 'Linear Mono', swatch: 'var(--swatch-linear-mono)' })
    expect(src('src/components/Shell.tsx')).toContain('HUB_THEME_PRESETS.map((t) => t.id)')
  })

  it('paints live status dots with var(--live)', () => {
    const renderer = src('src/components/studio/HubBlockRenderer.tsx')
    expect(renderer.match(/rounded-full bg-\[var\(--live\)\]/g)?.length).toBeGreaterThanOrEqual(2)
    expect(renderer).toContain("'bg-[var(--live)] animate-pulse'")
  })
})

describe('2A: the 44px slim top bar', () => {
  const css = src('src/styles/workspace-v2.css')
  it('sets one --topbar-h of 44px that the bar, the side menu, /chat and the Screenfit maths all use', () => {
    expect(css).toContain(':root { --topbar-h: 44px; }')
    expect(css).toContain('html .shell .topbar { height: calc(var(--topbar-h) + env(safe-area-inset-top, 0px)); }')
    expect(css).toMatch(/--sf-chrome: calc\(44px \+ env\(safe-area-inset-top, 0px\) \+ var\(--sf-pad-y\)\)/)
    expect(css).not.toContain('--topbar-h: 56px')
    expect(designTopbar()).toEqual({ style: 'slim-breadcrumb-cmdk', heightPx: 44, commandPalette: true })
  })
  it('keeps the breadcrumb, the Cmd+K palette and the avatar menu with Preferences', () => {
    const shell = src('src/components/Shell.tsx')
    expect(shell).toContain('<nav className="crumbs" aria-label="Breadcrumb">')
    expect(shell).toContain("{mac ? '⌘K' : 'Ctrl K'}")
    expect(shell).toContain('<Avatar viewer={viewer} />')
    expect(src('src/components/TopBarTools.tsx')).toContain('<Link href="/profile" onClick={close}><UserRound size={16} aria-hidden="true" />Preferences</Link>')
  })
})

describe('1A: four pins and the Build, Knowledge, Operate and System drawers (schemaVersion 6)', () => {
  const group = (g: string) => DEFAULT_NAV_ITEMS.filter((i) => i.group === g).map((i) => [i.label, i.href])

  it('pins Home, Chat, Runs and Agents, and fills the four drawers exactly', () => {
    expect(DEFAULT_WORKSPACE_DOC.schemaVersion).toBe(6)
    expect(group('core')).toEqual([['Home', '/'], ['Chat', '/chat'], ['Runs', '/runs'], ['Agents', '/agents']])
    expect(DEFAULT_NAV_GROUPS.map((g) => [g.id, g.label, g.defaultOpen])).toEqual([['build', 'Build', false], ['knowledge', 'Knowledge', false], ['operate', 'Operate', false], ['system', 'System', false]])
    expect(group('build')).toEqual([
      ['Work', '/work'], ['Workflows', '/loops'], ['Studio', '/studio'], ['API & Developer', '/developer/api'],
    ])
    expect(group('knowledge')).toEqual([
      ['Notebook', '/notebook'], ['Library & Context', '/knowledge/library'], ['Memories', '/knowledge/memories'], ['Dictionary', '/dictionary'], ['Fact Graph', '/facts'], ['Graphs', '/graphs'], ['Signals', '/signals'],
    ])
    expect(group('operate')).toEqual([
      ['Approvals', '/operations/approvals'], ['AI Models', '/connect'], ['Agent Harnesses', '/connect/harnesses'], ['Skills & MCP', '/connect/extensions'], ['Guardrails & Vault', '/connect/guardrails'],
    ])
    expect(group('system')).toEqual([
      ['Systems & Fleet', '/systems'], ['Sandboxes', '/systems/sandboxes'], ['Service Integrations', '/connect/systems'], ['Identity & SSO', '/connect/identity'], ['System Architecture', '/harness'],
    ])
    // W25 added Knowledge to the design spec's three drawers.
    expect(DEFAULT_NAV_GROUPS.map((g) => g.label).filter((l) => l !== 'Knowledge')).toEqual(designShell().drawers)
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'core').map((i) => i.label)).toEqual(designShell().pinned)
    // every v5 item survives with its id and pathname (W46 added Graphs -> /loops in Knowledge)
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.id !== 'graphs').map((i) => `${i.id} ${i.href}`).sort()).toEqual(LEGACY_V5_NAV_ITEMS.map((i) => `${i.id} ${i.href}`).sort())
  })

  it('renders only the four pins open on SSR, and CI counts four', () => {
    pathname = '/'
    const shell = html(createElement(Shell, { nav: buildNav({ areas: [], rooms: [] }), children: createElement('p', null, 'ok') }))
    const side = shell.match(/<nav id="side"[\s\S]*?<\/nav>/)?.[0] ?? ''
    expect((side.match(/<a /g) ?? []).length).toBe(4)
    for (const label of ['Build', 'Operate', 'System']) expect(side).toContain(`>${label}</span>`)
    const ci = src('../../.github/workflows/ci.yml')
    expect(ci).toContain('test "$n" -eq 4')
    expect(ci).toContain('Design Speedrun fnv1a-7e19f85e 1A')
  })

  const pages = DEFAULT_WORKSPACE_DOC.pages
  const v5 = (over: Record<string, unknown> = {}) => ({ schemaVersion: 5 as const, theme: 'github' as const, density: 'compact' as const, navGroups: LEGACY_V5_NAV_GROUPS, navItems: LEGACY_V5_NAV_ITEMS, pages, ...over })

  it('upgradeV5ToV6: an untouched v5 nav becomes the v6 defaults; theme, density and pages stay', () => {
    const out = upgradeV5ToV6(v5())
    expect(out.schemaVersion).toBe(6)
    expect(out.navGroups).toEqual(DEFAULT_NAV_GROUPS)
    expect(out.navItems).toEqual(DEFAULT_NAV_ITEMS)
    expect(out.theme).toBe('github')
    expect(out.density).toBe('compact')
    expect(out.pages).toBe(pages)
    expect(migrateWorkspaceDoc(v5())).toEqual(out)
    expect(migrateWorkspaceDoc(out)).toBe(out)
  })

  it('upgradeV5ToV6: keeps edited, custom and deleted items in place, promotes untouched defaults, and is idempotent', () => {
    const renamed: HubNavItem = { ...LEGACY_V5_NAV_ITEMS.find((i) => i.id === 'systems')!, label: 'My Rack Wall' }
    const custom: HubNavItem = { id: 'team-runbook', label: 'Runbook', href: '/p/runbook', icon: 'book', group: 'team-links' }
    const pin: HubNavItem = { id: 'my-pin', label: 'Ops Wall', href: '/p/ops', icon: 'star', group: 'core' }
    const drawer = { id: 'team-links', label: 'Team Links', icon: 'star', defaultOpen: true }
    const navItems = [pin, ...LEGACY_V5_NAV_ITEMS.filter((i) => i.id !== 'signals').map((i) => (i.id === 'systems' ? renamed : i)), custom]
    const doc = v5({ theme: 'azure', navGroups: [...LEGACY_V5_NAV_GROUPS, drawer], navItems })
    const out = upgradeV5ToV6(doc)
    const byId = new Map(out.navItems.map((i) => [i.id, i]))
    expect(byId.get('systems')).toEqual(renamed)
    expect(byId.get('team-runbook')).toEqual(custom)
    expect(byId.get('my-pin')).toEqual(pin)
    expect(byId.has('signals')).toBe(false)
    expect(byId.get('runs')).toMatchObject({ group: 'core' })
    expect(byId.get('tasks')).toMatchObject({ group: 'build' })
    expect(byId.get('connect-ai')).toMatchObject({ label: 'AI Models', group: 'operate' })
    expect(byId.get('architecture')).toMatchObject({ group: 'system' })
    // custom items keep their slot; the promoted defaults fill theirs in v6 order
    expect(out.navItems[0]).toEqual(pin)
    expect(out.navItems[out.navItems.length - 1]).toEqual(custom)
    expect(out.navItems.filter((i) => i.group === 'core').map((i) => i.id)).toEqual(['my-pin', 'home', 'chat', 'runs', 'agents'])
    // v6 drawers lead; the drawer the edited Systems item still uses and the custom drawer stay; unused v5 drawers go
    expect(out.navGroups.map((g) => g.id)).toEqual(['build', 'knowledge', 'operate', 'system', 'infra', 'team-links'])
    expect(out.theme).toBe('azure')
    expect(upgradeV5ToV6(out)).toEqual(out)
    expect(upgradeV5ToV6(upgradeV5ToV6(out))).toEqual(out)
  })

  it('migrates v1..v4 docs through every step to schemaVersion 6', () => {
    for (const v of [1, 2, 3, 4]) {
      const out = migrateWorkspaceDoc({ schemaVersion: v, theme: 'paperclip', density: 'comfortable', pages })!
      expect(out.schemaVersion, `v${v}`).toBe(6)
      expect(out.navItems, `v${v}`).toEqual(DEFAULT_NAV_ITEMS)
      expect(out.theme).toBe('paperclip')
    }
  })
})

describe('9C: a full widget grid for any page', () => {
  it('opens a new route page as replace, which takes over only once it has a widget', () => {
    const { doc, page } = ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, '/systems')
    expect(page.routeSlotMode).toBe('replace')
    expect(findRoutePageDoc(doc, '/systems')).toBeUndefined()
    const filled = { ...doc, pages: doc.pages.map((p) => (p.id === page.id ? { ...p, blocks: [{ id: 'b', type: 'PageHeader' as const, props: { title: 'X' } }] } : p)) }
    expect(findRoutePageDoc(filled, '/systems')?.routeSlotMode).toBe('replace')
  })
  it('keeps the Above, Below and Replace toggles and Restore built-in view in Studio', () => {
    const grid = src('src/components/studio/HubInlineWidgetGrid.tsx')
    expect(grid).toContain('restoreBuiltInRoute(prev, page.id)')
    for (const mode of ["'above'", "'below'", "'replace'"]) expect(grid).toContain(mode)
  })
})

describe('16Y: the Design Speedrun engine in /studio', () => {
  it('parses ?view= on the server side, outside any client module', () => {
    expect(parseStudioView(undefined)).toBe('grid')
    expect(parseStudioView('grid')).toBe('grid')
    expect(parseStudioView('Speedrun')).toBe('speedrun')
    expect(parseStudioView('nope')).toBe('grid')
    expect(src('src/lib/page-views.ts').slice(0, 200)).not.toMatch(/^['"]use client['"]/m)
    expect(src('src/app/studio/page.tsx')).toContain("import { parseStudioView } from '@/lib/page-views'")
  })

  it('renders the widget grid by default and the engine for ?view=speedrun, one switcher in both', async () => {
    const grid = html(await Studio({}))
    expect(grid).toContain('data-testid="studio-view-switcher"')
    expect(grid).toContain('data-active-view="grid"')
    expect(grid).toContain('>Dashboards</h1>')
    expect(grid).toContain('>Widget Grid</span>')
    expect(grid).toContain('>Design Speedrun</span>')
    expect(grid).not.toContain('data-testid="speedrun-engine"')
    const run = html(await Studio({ searchParams: Promise.resolve({ view: 'speedrun' }) }))
    expect(run).toContain('data-testid="speedrun-engine"')
    expect(run).toContain('data-active-view="speedrun"')
    expect(run).toContain('class="hub-sf-page srx"')
    expect(run).not.toContain('>Dashboards</h1>')
  })

  it('shows each wireframe only inside a fully sandboxed iframe, never through dangerouslySetInnerHTML', () => {
    const h = html(createElement(StudioSpeedrunEngine))
    const frames = h.match(/<iframe [^>]*>/g) ?? []
    expect(frames).toHaveLength(4)
    for (const f of frames) {
      expect(f).toContain('sandbox=""')
      expect(f).toContain('srcDoc=')
      expect(f).toMatch(/title="Round 1 option [ABCD]: /)
    }
    expect(h).toContain('Round 1 · Shell &amp; Navigation Balance')
    expect(h).toContain('data-testid="speedrun-hash"')
    const engine = src('src/components/StudioSpeedrunEngine.tsx')
    expect(engine).not.toContain('dangerouslySetInnerHTML')
    expect(engine).toContain('<iframe className="srx-frame" sandbox=""')
  })

  it('runs the keyboard loop: option keys answer and advance, Backspace steps back, R restarts', () => {
    let s = startSpeedrun(PACK)
    s = speedrunStep(PACK, s, 'a')
    expect(s).toMatchObject({ index: 1 })
    expect(s.answers[0]).toBe('A')
    expect(speedrunStep(PACK, s, 'Y')).toBe(s) // not an option in an A/B/C/D round
    expect(speedrunStep(PACK, s, 'x')).toBe(s)
    for (const k of DESIGN_SPEC.answers.split(',').slice(1)) s = speedrunStep(PACK, s, k)
    expect(s.index).toBe(PACK.rounds.length)
    expect(compileDesignSpec(PACK, s.answers).speedrunCode).toBe(DESIGN_SPEC.speedrunCode)
    expect(speedrunStep(PACK, s, 'A')).toBe(s) // finished: nothing left to answer
    s = speedrunStep(PACK, s, 'Backspace')
    expect(s.index).toBe(PACK.rounds.length - 1)
    expect(s.answers[PACK.rounds.length - 1]).toBeNull()
    expect(speedrunStep(PACK, s, 'R')).toEqual(startSpeedrun(PACK))
    expect(speedrunStep(PACK, startSpeedrun(PACK), 'Backspace')).toEqual(startSpeedrun(PACK))
    const engine = src('src/components/StudioSpeedrunEngine.tsx')
    expect(engine).toContain("window.addEventListener('keydown', onKey)")
    expect(engine).toContain('speedrunStep(pack, prev, k)')
  })

  it('names no hex colour, adds no runtime dependency, and leaks nothing private', () => {
    const files = ['src/lib/design-spec.ts', 'src/components/StudioSpeedrunEngine.tsx', 'src/components/studio/StudioWorkspaceClient.tsx', 'src/app/studio/page.tsx', 'src/lib/page-views.ts', 'src/lib/hub-workspace-doc.ts', 'src/components/TopBarTools.tsx', 'src/styles/workspace-v2.css']
    for (const f of files) expect(src(f), f).not.toMatch(HEX)
    const pkg = JSON.parse(src('package.json'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@xterm/addon-fit', '@xterm/xterm', 'lucide-react', 'marked', 'next', 'pg', 'react', 'react-dom', 'react-grid-layout', 'yaml'])
    const LEAK = new RegExp(['/' + 'Users/', 'agent-' + 'notebook', 'ts' + '\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJ' + 'on\\b'].join('|'))
    for (const f of [...files, 'src/lib/speedrun-pack-v1.json', 'src/lib/design-spec.json']) expect(LEAK.test(src(f)), f).toBe(false)
  })
})
