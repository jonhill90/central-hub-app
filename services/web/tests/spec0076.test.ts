// Spec 0076: the screen-fit layout, /loops on its own in the menu, /harness' control-plane map in place of the flow atlas,
// and the studio builder's catalog. The loop graph explorer's geometry (every bundled graph) is proved at length in
// tests/spec0076-loops.test.ts and the studio's builder in tests/spec0076-studio.test.ts; this file proves the layout,
// the menu, the control plane, and that both of those pages are wired where the spec says.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, readFileSync } from 'node:fs'
import { loadCatalog } from '@/lib/catalog'
import { breadcrumb, buildNav, currentLink, widePage } from '@/lib/nav'
import { filterLinks, flattenNav } from '@/lib/palette'
import { API_SURFACE } from '@/lib/api-surface'
import { HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT } from '@/lib/workbench-catalog'
import { CP_LANES, controlPlaneModel, litSeams, overlaps, type CpFacts, type Rect } from '@/lib/control-plane'
import { PlatformControlPlane } from '@/components/harness/PlatformControlPlane'
import Harness from '@/app/harness/page'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { LOOP_FILTER_LABELS, filterLoops, layoutLoopGraph, rectsOverlap } from '@/lib/loop-graph-layout'
import { LoopGraphSvg } from '@/components/LoopGraphSvg'
import { NO_SLICE, SPANS, WIDGETS, WIDGET_IDS, applySlicer, defaultWorkspace, type StudioSet } from '@/lib/studio'
import Loops from '@/app/loops/page'

const src = (f: string) => readFileSync(f, 'utf8')
const esc = (t: string) => t.replace(/&/g, '&amp;')
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const app = src('src/styles/app.css')
/** Every rule in a stylesheet whose selector list names `sel` exactly (one selector of the list), with its body. */
const rules = (css: string, sel: RegExp) => [...css.matchAll(/(^|\n)([^{}\n@][^{}]*)\{([^{}]*)\}/g)].filter((m) => m[2].split(',').some((s) => sel.test(s.trim()))).map((m) => m[3])

// --- 1. screen-fit ----------------------------------------------------------------------------------------------------------

describe('every page fills the screen beside the menu (spec 0076)', () => {
  it('main is fluid: full width, no pixel cap, padding that grows with the screen', () => {
    const main = rules(app, /^main$/)
    expect(main.length).toBeGreaterThan(0)
    for (const body of main) expect(body).not.toMatch(/max-width:\s*\d+px/)
    expect(app).toMatch(/main \{ grid-row: 2; padding: 28px clamp\(16px, 2\.2vw, 48px\) 32px; max-width: none; width: 100%; min-width: 0;/)
    expect(app).toContain('main.wide { max-width: none; }')
    expect(app).toContain('main:has(> .facts-page), main:has(.facts-page) { max-width: none;')
  })
  it('no page container is capped to a fixed width that would leave the right of a 1920 or 2560 screen blank', () => {
    // The page-level containers this app has, and the generic names the brief lists; a cap of 1000px or more on any of
    // them would lock a wide screen to its left part. A paragraph's ch measure is allowed: it is reading width, not layout.
    const containers = /^(main(\.wide)?|main:has\(.*\)|\.page|\.wrap|\.container|\.cc|\.cc-top|\.nb-graph|\.nbg-body|\.nbg-stage|\.studio|\.studio-main|\.studio-grid|\.loops-page|\.cp|\.cp-body|\.facts-page|\.wb-studio|\.harness-maps)$/
    for (const body of rules(app, containers)) expect(body).not.toMatch(/max-width:\s*(1\d{3}|[2-9]\d{3})px/)
    for (const f of ['src/styles/motion.css', 'src/styles/loops.css', 'src/styles/studio.css']) {
      for (const body of rules(src(f), containers)) expect(body, f).not.toMatch(/max-width:\s*(1\d{3}|[2-9]\d{3})px/)
    }
  })
  it('/notebook: the 3D graph is a 1fr stage with a compact inspector rail, as tall as the screen allows', () => {
    expect(app).toContain('.nbg-body { display: grid; grid-template-columns: minmax(0, 1fr) clamp(240px, 18vw, 320px); gap: 12px; }')
    expect(app).toMatch(/\.nbg-stage \{ position: relative; height: clamp\(520px, 70vh, 960px\);/)
    expect(widePage('/notebook')).toBe(true)
  })
  it('keeps the phone rules that stop a page pushing sideways at 390px', () => {
    expect(app).toMatch(/@media \(max-width: 900px\) \{ \.nbg-body \{ grid-template-columns: minmax\(0, 1fr\); \}/)
    // The map and the matrix scroll inside their own boxes; the details rail sits beside the map only from 1800px.
    expect(app).toContain('.cp-stage { min-width: 0; overflow-x: auto;')
    expect(app).toContain('.cp-matrix-scroll { max-width: 100%; overflow-x: auto;')
    expect(app).toContain('@media (min-width: 1800px) { .cp-body { grid-template-columns: minmax(0, 1fr) clamp(260px, 15vw, 340px); } }')
  })
  it('every page the brief names is served', () => {
    for (const p of ['page.tsx', 'notebook/page.tsx', 'facts/page.tsx', 'studio/page.tsx', 'loops/page.tsx', 'runs/page.tsx', 'work/page.tsx', 'agents/page.tsx', 'systems/page.tsx', 'connect/page.tsx', 'chat/page.tsx', 'harness/page.tsx', 'dictionary/page.tsx']) {
      expect(existsSync(`src/app/${p}`), p).toBe(true)
    }
  })
})

// --- 2. /loops in the menu --------------------------------------------------------------------------------------------------

describe('Workflows (/loops) is a workspace of its own (spec 0076 + IA v4)', () => {
  const nav = buildNav(loadCatalog('catalog'))
  it('sits in the Build drawer beside Work and Studio, apart from System Architecture, with its own icon (IA v6)', () => {
    const build = nav.sections.find((s) => s.id === 'build')!
    expect(build.links.map((l) => l.href).slice(0, 3)).toEqual(['/work', '/loops', '/studio'])
    const loops = build.links.find((l) => l.id === 'loops')!
    expect(loops).toMatchObject({ label: 'Workflows', href: '/loops', hint: 'Reusable automation workflows & scheduled triggers' })
    expect(nav.sections.find((s) => s.id === 'core')!.links.map((l) => l.href)).toEqual(['/', '/chat', '/runs', '/agents'])
    expect(nav.sections.find((s) => s.id === 'system')!.links.map((l) => l.href)).toContain('/harness')
    expect(nav.sections.flatMap((s) => s.links)).toHaveLength(24)
    // Spec 0081 + IA v4: nav icons live in HUB_ICONS (HubSelfEditor.tsx) and /loops + /harness in DEFAULT_NAV_ITEMS.
    const icons = src('src/components/studio/HubSelfEditor.tsx')
    expect(icons).toContain('workflow: Workflow')
    expect(icons).toContain('layers: Layers')
    const doc = src('src/lib/hub-workspace-doc.ts')
    expect(doc).toContain("href: '/loops', icon: 'workflow'")
    expect(doc).toContain("href: '/harness', icon: 'layers'")
  })
  it('/loops is no alias of /runs: it highlights Workflows, its breadcrumb says Workflows, and "loops" finds it', () => {
    expect(currentLink(nav, '/loops')?.id).toBe('loops')
    expect(currentLink(nav, '/runs')?.id).toBe('runs')
    expect(breadcrumb(nav, '/loops')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Workflows' }])
    expect(filterLinks(flattenNav(nav), 'loops').map((l) => l.href)).toEqual(['/loops'])
    expect(filterLinks(flattenNav(nav), 'nested').map((l) => l.href)).toEqual(['/loops'])
    expect(src('src/app/loops/page.tsx')).not.toContain("import Runs from '../runs/page'")
  })
  it('CI counts the four pinned core links rendered open on SSR (design spec fnv1a-7e19f85e 1A)', () => {
    expect(src('../../.github/workflows/ci.yml')).toContain('test "$n" -eq 4')
  })
  it('/harness cross-links playbooks directly to /loops', () => {
    expect(src('src/app/harness/page.tsx')).toContain('href="/loops"')
  })
})

// --- 3. /harness' control plane ---------------------------------------------------------------------------------------------

const FACTS: CpFacts = {
  mcpTools: HUB_MCP_TOOL_COUNT, mcpAdminTools: HUB_MCP_ADMIN_TOOL_COUNT, apiOps: API_SURFACE.length, apiAdminOps: API_SURFACE.filter((o) => o.tier === 'admin').length,
  loopGraphs: 19, graphSource: 'bundled', loopControl: false, facts: 858, notes: null, boxes: null, agents: 6,
}

type Pt = [number, number]
/** The corner points of a control-plane route: its M and L points and each Q's end (the rounded corner's control point is
 *  on the corner, so the polyline through them bounds the drawn line). C curves are sampled. */
function points(d: string): Pt[] {
  const out: Pt[] = []
  let at: Pt = [0, 0]
  for (const m of d.matchAll(/([MLQC])([^MLQC]*)/g)) {
    const n = m[2].trim().split(/[\s,]+/).map(Number)
    if (m[1] === 'M' || m[1] === 'L') { at = [n[0], n[1]]; out.push(at) }
    else if (m[1] === 'Q') { out.push([n[0], n[1]]); at = [n[2], n[3]]; out.push(at) }
    else {
      const p = [at, [n[0], n[1]], [n[2], n[3]], [n[4], n[5]]] as Pt[]
      for (let t = 0.05; t <= 1; t += 0.05) {
        const u = 1 - t, k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
        out.push([p.reduce((s, q, j) => s + q[0] * k[j], 0), p.reduce((s, q, j) => s + q[1] * k[j], 0)])
      }
      at = p[3]
    }
  }
  return out
}
/** Whether the segment a-b passes through the inside of r (shrunk by 2, so touching a side to enter a card is fine). */
function crosses(a: Pt, b: Pt, r: Rect): boolean {
  const x0 = r.x + 2, x1 = r.x + r.w - 2, y0 = r.y + 2, y1 = r.y + r.h - 2
  for (let t = 0; t <= 1; t += 0.02) {
    const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t
    if (x > x0 && x < x1 && y > y0 && y < y1) return true
  }
  return false
}

describe('the control-plane map in place of the flow atlas (spec 0076)', () => {
  const m = controlPlaneModel(FACTS)
  it('names the real parts across six lanes, with the owners\' counts and no hostname', () => {
    expect(CP_LANES.map((l) => l.label)).toEqual(['Clients', 'Edge & identity', 'Hub services', 'Runtime & secrets', 'Stores', 'Execution & external'])
    expect(m.nodes.map((n) => n.label)).toEqual(['Browser', 'Phone', 'Agent · MCP', 'Ingress gateway', 'Keycloak', 'central-hub-app', 'hub-mcp', 'loop-engine', 'OpenBao', 'facts-db', 'Notebook', 'Agent boxes', 'GitHub', 'VPS (gated)'])
    const text = JSON.stringify(m)
    expect(text).toContain('37 tools · 23 read'); expect(text).toContain(`${API_SURFACE.length} API ops`); expect(text).toContain('858 facts'); expect(text).toContain('19 loop graphs')
    // A count it could not read says so; it is never 0.
    expect(m.nodes.find((n) => n.id === 'notebook')).toMatchObject({ stat: 'not read', state: 'unread' })
    expect(m.nodes.find((n) => n.id === 'boxes')).toMatchObject({ stat: 'not read', state: 'unread' })
    // Loop control off: the seams that call loop-engine say off.
    for (const id of ['web>le', 'mcp>le', 'le>boxes']) expect(m.seams.find((s) => s.id === id)!.state, id).toBe('off')
    expect(controlPlaneModel({ ...FACTS, loopControl: true }).seams.find((s) => s.id === 'web>le')!.state).toBe('live')
    const files = ['src/lib/control-plane.ts', 'src/components/harness/PlatformControlPlane.tsx']
    const bad = new RegExp(['#[0-9a-fA-F]{3,8}\\b', 'dal' + 'dtjump', 'pala' + 'papps', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', 'ts' + '\\.net', 'Math\\.random'].join('|'))
    for (const f of files) expect(src(f), f).not.toMatch(bad)
  })
  it('every seam joins two real parts, and the matrix lists each once', () => {
    const ids = new Set(m.nodes.map((n) => n.id))
    expect(m.seams).toHaveLength(16)
    for (const s of m.seams) { expect(ids.has(s.from), s.id).toBe(true); expect(ids.has(s.to), s.id).toBe(true) }
    expect(new Set(m.seams.map((s) => s.id)).size).toBe(m.seams.length)
    expect(litSeams(m, { node: 'le' })).toEqual(new Set(['web>le', 'mcp>le', 'le>factsdb', 'le>openbao', 'le>boxes', 'le>vps']))
    expect(litSeams(m, { seam: 'gateway>web' })).toEqual(new Set(['gateway>web']))
  })
  it('no two cards overlap, every card is inside the drawing, and no label pill hides a card or another pill', () => {
    for (const a of m.nodes) {
      expect(a.x >= 0 && a.y >= 0 && a.x + a.w <= m.width && a.y + a.h <= m.height, a.id).toBe(true)
      for (const b of m.nodes) if (a !== b) expect(overlaps(a, b), `${a.id} ${b.id}`).toBe(false)
    }
    const pills = m.edges.map((e) => ({ id: e.id, x: e.lx - e.lw / 2, y: e.ly - e.lh / 2, w: e.lw, h: e.lh }))
    for (const p of pills) {
      expect(p.x >= 0 && p.x + p.w <= m.width && p.y >= 0 && p.y + p.h <= m.height, p.id).toBe(true)
      for (const c of m.nodes) expect(overlaps(p, c), `${p.id} on ${c.id}`).toBe(false)
      for (const q of pills) if (p !== q) expect(overlaps(p, q), `${p.id} on ${q.id}`).toBe(false)
    }
  })
  it('no edge runs behind a card other than its own two ends', () => {
    for (const e of m.edges) {
      const pts = points(e.path)
      for (const c of m.nodes) {
        if (c.id === e.from || c.id === e.to) continue
        for (let i = 1; i < pts.length; i++) expect(crosses(pts[i - 1], pts[i], c), `${e.id} through ${c.id}`).toBe(false)
      }
    }
  })
  it('is the same picture each time', () => {
    expect(controlPlaneModel(FACTS)).toEqual(controlPlaneModel(FACTS))
  })
  it('draws the map, the details and the seam matrix on the server', () => {
    const h = html(createElement(PlatformControlPlane, { facts: FACTS }))
    expect(h).toContain('data-testid="harness-control-plane" data-parts="14" data-seams="16"')
    expect(h).toContain('data-testid="harness-seam-matrix"')
    expect(h).toContain('Runtime seams &amp; API contract matrix')
    expect(h.match(/<tr data-seam="/g)).toHaveLength(16)
    expect(h.match(/data-part="/g)).toHaveLength(14)
    for (const s of ['loop-engine /api/v1', 'Hub API (OpenAPI 3)', 'OIDC code flow', 'vps-egress lane open']) expect(h).toContain(s)
    expect(h).toContain('>not read</span>')
  })
  it('/harness draws it at the top and the flow atlas and loop lab are gone', async () => {
    delete process.env.LOOP_ENGINE_API_URL
    const h = html(await Harness({ searchParams: Promise.resolve({}) }))
    expect(h).toContain('data-testid="harness-control-plane"')
    expect(h).not.toContain('data-testid="harness-loop-lab"')
    expect(h).not.toMatch(/Harness flow atlas|xr-atlas|data-spoke=/)
    expect(h).toContain('href="/loops"')
    expect(existsSync('src/components/interactions/HarnessFlowAtlas.tsx')).toBe(false)
    expect(src('src/components/interactions/index.ts')).not.toContain('HarnessFlowAtlas')
    expect(src('src/styles/motion.css')).not.toContain('xr-atlas')
  })
})

// --- 4. /loops and /studio, wired (their full proofs: tests/spec0076-loops.test.ts, tests/spec0076-studio.test.ts) -------------

describe('the /loops page and its renderer (spec 0076)', () => {
  it('draws saga-compensate and graph-evolve with every id whole, no card on a card, no pill on a pill or a card, and the retry loop framed', () => {
    for (const name of ['saga-compensate.json', 'graph-evolve.json']) {
      const t = BUNDLED_GRAPHS.find((g) => g.name === name)!
      const l = layoutLoopGraph(t)
      const pills = l.edges.flatMap((e) => (e.labelRect ? [e.labelRect] : []))
      for (const a of l.nodes) for (const b of l.nodes) if (a !== b) expect(rectsOverlap(a, b), `${name} ${a.id} ${b.id}`).toBe(false)
      for (const p of pills) {
        for (const q of pills) if (p !== q) expect(rectsOverlap(p, q), name).toBe(false)
        for (const c of l.nodes) expect(rectsOverlap(p, c), `${name} pill on ${c.id}`).toBe(false)
      }
      const h = html(createElement(LoopGraphSvg, { topology: t, idPrefix: 'x', label: name }))
      for (const n of t.nodes) expect(h, n.id).toContain(`>${n.id}<`)
      expect(h).not.toMatch(/[a-z_]…</)
      if (name === 'saga-compensate.json') expect(l.frames.some((f) => f.kind === 'retry-loop' && f.members.includes('apply_compensation') && f.members.includes('inspect_saga'))).toBe(true)
    }
    for (const id of ['nothing_to_compensate', 'classify_opportunities', 'synthesize_candidate', 'counterfactual_replay']) {
      const t = BUNDLED_GRAPHS.find((g) => g.nodes.some((n) => n.id === id))!
      expect(html(createElement(LoopGraphSvg, { topology: t, idPrefix: 'y', label: t.name })), id).toContain(`>${id}<`)
    }
  })
  it('filters All, Operational and Nested & Multi-Round loops from the graphs themselves', () => {
    expect(Object.values(LOOP_FILTER_LABELS)).toEqual(['All Workflows', 'Operational', 'Nested & multi-round'])
    expect(filterLoops(BUNDLED_GRAPHS, 'all')).toHaveLength(19)
    expect(filterLoops(BUNDLED_GRAPHS, 'operational')).toHaveLength(7)
    // Every bundled graph but graph-evolve has a retry loop (an edge with max_rounds closing a cycle).
    expect(filterLoops(BUNDLED_GRAPHS, 'nested').map((g) => g.name)).not.toContain('graph-evolve.json')
  })
  it('/loops is its own page: the explorer, the filters and the inspector, not the Runs cockpit', async () => {
    delete process.env.LOOP_ENGINE_API_URL
    const h = html(await Loops({ searchParams: Promise.resolve({ graph: 'saga-compensate.json' }) } as never))
    expect(h).toMatch(/<h1><svg[^>]*lucide-workflow[^>]*>.*<\/svg> Workflows<\/h1>/)
    for (const label of Object.values(LOOP_FILTER_LABELS)) expect(h).toContain(esc(label))
    expect(h).toContain('nothing_to_compensate')
    expect(h).toContain('data-testid="loop-inspector"'); expect(h).toContain('Node &amp; Edge Inspector')
    // Not the Runs page: no runs filter form, no Runs heading.
    expect(h).not.toContain('action="/runs"'); expect(h).not.toMatch(/<\/svg> Runs<\/h1>/)
  })
})

describe('the studio\'s builder (spec 0076)', () => {
  it('has the nine new real-data widget types beside spec 0066\'s twelve, and the four spans', () => {
    for (const id of ['slicer', 'diagram', 'data_table', 'kpi_spark', 'bar_chart', 'fleet_strip', 'mini_graph', 'activity_feed', 'markdown'] as const) {
      expect(WIDGET_IDS, id).toContain(id)
      expect(WIDGETS[id].source.length, id).toBeGreaterThan(0)
    }
    expect(WIDGET_IDS).toHaveLength(21)
    expect(SPANS.map((x) => `${x.label} ${x.w}`)).toEqual(['1 col 3', '2 col 6', '3 col 9', 'Full 12'])
    expect(defaultWorkspace().pages.map((p) => p.name)).toEqual(['Command Overview', 'Infra & Fleet Health', 'Research & Knowledge'])
  })
  it('the slicer filters the rows it is given and invents none', () => {
    const now = Date.parse('2026-12-07T12:00:00Z')
    const set: StudioSet = {
      runs: [{ id: 'r1', graph: 'g/v1', status: 'DELIVERED', created: '2026-12-07T10:00:00Z', updated: '2026-12-07T10:00:00Z', tokens: 10, receipt: true },
        { id: 'r2', graph: 'g/v1', status: 'FAILED', created: '2026-11-01T10:00:00Z', updated: '2026-11-01T10:00:00Z', tokens: 5, receipt: false }],
      facts: [{ id: 'f1', subject: 's', subjectLabel: null, predicate: 'p', object: 'o', grade: 'sourced', recorded: '2026-12-07T09:00:00Z' }],
      tasks: null, agents: [{ id: 'researcher', name: 'Researcher', status: 'active', model: null, box: null, from: 'workbench' }], events: [],
    }
    expect(applySlicer(set, NO_SLICE, now)).toEqual(set)
    expect(applySlicer(set, { ...NO_SLICE, window: '24h' }, now).runs!.map((r) => r.id)).toEqual(['r1'])
    expect(applySlicer(set, { ...NO_SLICE, status: 'FAILED' }, now).runs!.map((r) => r.id)).toEqual(['r2'])
    expect(applySlicer(set, { ...NO_SLICE, grade: 'measured_live' }, now).facts).toEqual([])
    expect(applySlicer(set, { ...NO_SLICE, agent: 'researcher' }, now).agents).toHaveLength(1)
    expect(applySlicer(set, NO_SLICE, now).tasks).toBeNull()
  })
})
