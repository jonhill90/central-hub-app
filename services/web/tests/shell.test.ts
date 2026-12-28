import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { loadCatalog } from '@/lib/catalog'
import { buildNav } from '@/lib/nav'
import { HILL_BACK, HILL_BADGE, HILL_FRONT } from '@/components/hill-paths'

// Spec 0034: the H1 mark, the grouped menu with its Lab Map and breadcrumb, the 232px/64px rail and the theme polish.
let pathname = '/'
vi.mock('next/navigation', () => ({ usePathname: () => pathname, useRouter: () => ({ push: () => {} }) }))
const { Shell } = await import('@/components/Shell')
const { HillLogo } = await import('@/components/HillLogo')

const nav = buildNav(loadCatalog('catalog'))
const render = (p: string) => { pathname = p; return renderToStaticMarkup(createElement(Shell, { nav, children: createElement('p', null, 'page') })) }
const side = (html: string) => html.match(/<nav id="side".*<\/nav>/s)?.[0] ?? ''
const shellSrc = readFileSync('src/components/Shell.tsx', 'utf8')
const app = readFileSync('src/styles/app.css', 'utf8')
const tokens = readFileSync('src/styles/tokens.css', 'utf8')
const icon = readFileSync('src/app/icon.svg', 'utf8')
const dark = tokens.split('@media')[0]
const tok = (name: string) => dark.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1].trim()

type Pt = [number, number]
/** A path's drawing commands, absolute only: M, C, V, H and Z. */
function parse(d: string): { cmd: string; pts: Pt[] }[] {
  const out: { cmd: string; pts: Pt[] }[] = []
  let at: Pt = [0, 0]
  for (const m of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    const n = (m[2].match(/-?\d*\.?\d+/g) ?? []).map(Number)
    if (m[1] === 'M') at = [n[0], n[1]]
    if (m[1] === 'C') { const p: Pt[] = [[n[0], n[1]], [n[2], n[3]], [n[4], n[5]]]; out.push({ cmd: 'C', pts: p }); at = p[2]; continue }
    if (m[1] === 'V') at = [at[0], n[0]]
    if (m[1] === 'H') at = [n[0], at[1]]
    out.push({ cmd: m[1], pts: [at] })
  }
  return out
}
const inside = ([x, y]: Pt) => x > HILL_BADGE.x && x < HILL_BADGE.x + HILL_BADGE.size && y > HILL_BADGE.y && y < HILL_BADGE.y + HILL_BADGE.size

describe('the H1 Twin Rolling Hills mark (spec 0034)', () => {
  it('draws each hill with cubic Bezier curves only, smooth at every join, and every corner outside the badge', () => {
    for (const d of [HILL_BACK, HILL_FRONT]) {
      const segs = parse(d)
      expect(new Set(segs.map((s) => s.cmd))).toEqual(new Set(['M', 'C', 'V', 'H', 'Z']))
      expect(d).not.toMatch(/[lLqQsStTaA]/)
      const curves = segs.filter((s) => s.cmd === 'C')
      expect(curves.length).toBe(2)
      // At the join the incoming and outgoing tangents are in line and point the same way: no peak.
      const [a, b] = curves
      const j = a.pts[2], u: Pt = [j[0] - a.pts[1][0], j[1] - a.pts[1][1]], v: Pt = [b.pts[0][0] - j[0], b.pts[0][1] - j[1]]
      expect(u[0] * v[1] - u[1] * v[0], d).toBe(0)
      expect(u[0] * v[0] + u[1] * v[1], d).toBeGreaterThan(0)
      expect(inside(j)).toBe(true)
      // Every straight-edge corner lies outside the clipped badge, so no corner can be seen.
      for (const s of segs.filter((x) => x.cmd !== 'C')) expect(inside(s.pts[0]), `${s.cmd} ${s.pts[0]}`).toBe(false)
    }
  })
  it('the logo is the badge, the back hill, the front hill and the edge, coloured only by classes', () => {
    const svg = renderToStaticMarkup(createElement(HillLogo, { size: 30 }))
    expect(svg).toContain('viewBox="0 0 64 64"')
    expect(svg).toContain('width="30"')
    for (const c of ['hill-badge', 'hill-back', 'hill-front', 'hill-edge']) expect(svg).toContain(`class="${c}"`)
    expect(svg).toContain(`d="${HILL_BACK}"`)
    expect(svg).toContain(`d="${HILL_FRONT}"`)
    expect(svg).not.toMatch(/fill="|#[0-9a-f]{3,8}/i)
    expect(app).toMatch(/\.hill-badge \{ fill: var\(--logo-badge\); \}/)
    expect(app).toMatch(/\.hill-back \{ fill: var\(--logo-light\); \}/)
    expect(app).toMatch(/\.logo \.hill-front \{ fill: var\(--accent\); \}/)
  })
  it('the tab icon is the same drawing in the dark theme\'s token values', () => {
    expect(icon).toContain(`d="${HILL_BACK}" fill="${tok('logo-light')}"`)
    expect(icon).toContain(`d="${HILL_FRONT}" fill="${tok('accent')}"`)
    expect(icon).toContain(`fill="${tok('logo-badge')}"`)
    expect(icon).toContain(`stroke="${tok('border-subtle')}"`)
    expect(readFileSync('src/app/layout.tsx', 'utf8')).not.toContain("icon: 'data:,'")
  })
})

describe('the grouped side menu (spec 0034; collapsible core + drawers since spec 0081)', () => {
  it('shows the six pinned core links and three collapsible drawers (Integrations, Knowledge, System), Profile collapsed, and no Lab Map', () => {
    const html = side(render('/'))
    for (const href of ['/', '/chat', '/screens', '/studio', '/runs', '/operations/approvals']) expect(html).toContain(`href="${href}"`)
    for (const href of ['/notebook', '/work', '/agents']) expect(html).not.toContain(`href="${href}"`)
    for (const group of ['Integrations', 'Knowledge', 'System']) expect(html).toContain(`>${group}</span>`)
    expect(html).not.toContain('>Operations</span>')
    expect(html.match(/<a /g)).toHaveLength(6)
    expect(html).not.toContain('href="/profile"')
    // Spec 0049: the stale Lab Map is gone from the menu: no disclosure, and no area or room link.
    expect(html).not.toContain('lab-map')
    expect(html).not.toContain('Lab Map')
    for (const a of nav.areas) { expect(html).not.toContain(`href="${a.href}"`); for (const r of a.children) expect(html).not.toContain(`href="${r.href}"`) }
  })
  it('marks exactly the current workspace, also under it', () => {
    for (const [p, href] of [['/', '/'], ['/runs', '/runs'], ['/runs/run-1', '/runs'], ['/facts', '/facts'], ['/connect', '/connect'], ['/loops', '/loops']]) {
      const html = side(render(p))
      const current = [...html.matchAll(/<a [^>]*>/g)].map((m) => m[0]).filter((a) => a.includes('aria-current="page"')).map((a) => a.match(/href="([^"]+)"/)?.[1])
      expect(current, p).toEqual([href])
    }
  })
  it('an area or room page, still served, marks no workspace and opens nothing in the menu', () => {
    const a = nav.areas.find((x) => x.children.length > 0)!
    for (const p of [a.href, a.children[0].href]) {
      const html = side(render(p))
      expect(html, p).not.toContain('aria-current="page"')
      expect(html, p).not.toContain('<details')
      expect(render(p), p).toContain('<li><span>Catalog</span></li>')
    }
  })
  it('the top bar has the logo link, the breadcrumb and the search trigger', () => {
    const html = render('/runs')
    expect(html).toMatch(/<a class="logo-link" aria-label="Central Hub home" href="\/">/)
    expect(html).toMatch(/<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="\/">Central Hub<\/a><\/li><li><span aria-current="page">Runs<\/span><\/li><\/ol><\/nav>/)
    expect(html).toContain('<kbd>Ctrl K</kbd>')
    expect(shellSrc).toContain("{mac ? '⌘K' : 'Ctrl K'}")
  })
  it('folds to an icon rail with a tooltip on each item, remembered under hub_sidebar_collapsed', () => {
    expect(shellSrc).toContain("const COLLAPSED_KEY = 'hub_sidebar_collapsed'")
    expect(shellSrc).toMatch(/localStorage\.setItem\(COLLAPSED_KEY/)
    // Spec 0081: collapsed rail items show their label as tooltip via CleanSidebarNav.
    expect(readFileSync('src/components/CleanSidebarNav.tsx', 'utf8')).toMatch(/title=\{collapsed \? item\.label : undefined\}/)
    expect(render('/')).toMatch(/<button type="button" class="collapse" aria-label="Collapse sidebar">/)
    expect(app).toMatch(/\.shell \{[^}]*grid-template-columns: 232px 1fr;/)
    expect(app).toMatch(/\.shell\.collapsed \{ grid-template-columns: 64px 1fr; \}/)
  })
})

describe('the augmented slate polish (spec 0034)', () => {
  it('the current item has a 3px emerald bar on a soft tint, and section heads are small tracked capitals', () => {
    expect(app).toMatch(/\.side a\[aria-current="page"\] \{ background: var\(--accent-soft\);/)
    expect(app).toMatch(/\.side a\[aria-current="page"\]::before \{[^}]*width: 3px;[^}]*background: var\(--accent\);/)
    expect(app).not.toMatch(/a\[aria-current="page"\]::before \{[^}]*display: none/)
    expect(app).toMatch(/\.nav-head \{[^}]*letter-spacing: \.1em; text-transform: uppercase;/)
    expect(app).not.toMatch(/\.lab-map/)
  })
  it('the loop graph and the fact graph sit on a dotted canvas', () => {
    expect(app).toMatch(/\.graph-scroll \{[^}]*background-image: radial-gradient\(circle, var\(--canvas-dot\)[^}]*background-size: 18px 18px;/)
    // Spec 0050: the fact graph's static picture (its view without script) is LivingKnowledgeGraph.tsx's.
    for (const f of ['src/components/GraphTopologySvg.tsx', 'src/components/LivingKnowledgeGraph.tsx']) expect(readFileSync(f, 'utf8'), f).toContain('className="graph-scroll"')
  })
  it('numbers use tabular figures, and cards and tiles have hairline borders and the small shadow', () => {
    expect(app).toMatch(/\.tile \.n \{[^}]*font-variant-numeric: tabular-nums;/)
    expect(app).toMatch(/\.stat-counter \.n \{[^}]*font-variant-numeric: tabular-nums;/)
    for (const sel of ['.tile', '.card']) expect(app).toMatch(new RegExp(`\\n\\${sel} \\{[^}]*border: 1px solid var\\(--border-subtle\\);[^}]*box-shadow: var\\(--shadow-sm\\);`))
  })
})
