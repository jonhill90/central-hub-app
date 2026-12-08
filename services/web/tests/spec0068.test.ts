// Spec 0068: UX polish. UI-LAYOUT (one breadcrumb on a notebook folder or note, an icon in its h1, /runs headed Runs,
// no sideways scroll on a phone's run page), XR-MI6 (brand marks and a Required vs Optional legend in the C4 diagram),
// XR-M42 (the topology's labels clear of each other and its hopping tag), XR-AGENTS-AT-WORK (awake bots walk, and
// data-working counts them), DICT-RECONCILE (no text under 11px in a dictionary card, the ported routines' canvases
// included) and XR-MILESTONE-OVERNIGHT (a phone's Command Center leads with the overnight strip and the milestones).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { breadcrumb, buildNav } from '@/lib/nav'
import { loadCatalog } from '@/lib/catalog'
import { resetIndex } from '@/lib/notebook'
import NotebookPath from '@/app/notebook/[...path]/page'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { BRAND_LICENCES, BRAND_MARKS } from '@/lib/brand-icons'
import { HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT } from '@/lib/workbench-catalog'
import { C4_LEVELS, C4_PARTS, C4ArchitectureDiagram, ICON, c4Model } from '@/components/harness/C4ArchitectureDiagram'
import { LoopTopologyGraph } from '@/components/harness/LoopTopologyGraph'
import { HOP_MS, hopOrder, labelRect, placeLabels, topologyLayout } from '@/lib/loop-topology'
import { agentScenes, atWork, fromFacts, fromRunDetail, fromRuns, mergeActivity } from '@/lib/hub-activity-stream'
import type { Fact, RunStep, RunSummary } from '@/lib/hub'
import { runMessage } from '@/lib/runs'
import { AgentsAtWorkStrip } from '@/components/interactions/AgentInteractions'
import { VISUALS_META } from '@/lib/dictionary'
import { DEFAULT_TONE, MIN_FONT_PX, STILL_T, VH, VW, painterFor } from '@/lib/dictionary-visual-engine'
import { bespokePainter, clampFont, loadPackPage, minFontContext } from '@/lib/dictionary-visuals/kit'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')
const css = (f: string) => src(path.join('src', 'styles', f))
type Box = { x: number; y: number; w: number; h: number }
const hit = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

describe('UI-LAYOUT: one breadcrumb, an h1 with its icon, Runs, and no sideways scroll on a phone', () => {
  const fixture = path.resolve('tests/fixtures/notebook')
  beforeEach(() => { process.env.HUB_NOTEBOOK_DIR = fixture; process.env.HUB_ALLOW_OPEN_DATA = 'yes'; delete process.env.HUB_AUTH; resetIndex() })
  afterEach(() => { delete process.env.HUB_NOTEBOOK_DIR; delete process.env.HUB_ALLOW_OPEN_DATA; resetIndex() })

  it('the shell\'s breadcrumb names every notebook folder above a note, each a link; /notebook/search keeps its one crumb', () => {
    const nav = buildNav(loadCatalog())
    expect(breadcrumb(nav, '/notebook/01-notes/01a-atomic/n.md')).toEqual([
      { label: 'Central Hub', href: '/' }, { label: 'Notebook', href: '/notebook' }, { label: '01-notes', href: '/notebook/01-notes' },
      { label: '01a-atomic', href: '/notebook/01-notes/01a-atomic' }, { label: 'n.md' },
    ])
    expect(breadcrumb(nav, '/notebook/search')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Notebook', href: '/notebook' }, { label: 'search' }])
    expect(breadcrumb(nav, '/runs/r%201')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Runs', href: '/runs' }, { label: 'r 1' }])
  })

  it('a notebook folder and a note draw no "Hub / Notebook / ..." trail and one h1 with a lucide icon, in the flex page head', async () => {
    const page = (p: string[]) => NotebookPath({ params: Promise.resolve({ path: p }) })
    for (const [p, icon] of [[['01-notes'], 'lucide-folder-open'], [['01-notes', '01a-atomic', '2026112300010001.md'], 'lucide-file-text']] as const) {
      const h = html(await page([...p]))
      expect(h, p.join('/')).not.toMatch(/<a href="\/">Hub<\/a>/)
      expect(h).not.toMatch(/<p>[^<]*<a[^>]*>Hub<\/a> \//)
      expect(h.match(/<h1/g)).toHaveLength(1)
      expect(h).toMatch(new RegExp(`<div class="wb-page-head"><h1><svg[^>]*class="lucide ${icon}`))
    }
    expect(html(await page(['01-notes', '01a-atomic', '2026112300010001.md']))).toContain('One idea about tailnets</h1>')
    const s = src('src/app/notebook/[...path]/page.tsx')
    expect(s).not.toContain('<Link href="/">Hub</Link>')
    expect(s).not.toMatch(/function crumbs/)
    expect(css('app.css')).toMatch(/\.wb-page-head h1 \{ display: flex; align-items: center;/)
  })

  it('/runs is headed Runs, the menu\'s label, and /loops is its own page since spec 0076', () => {
    expect(src('src/app/runs/page.tsx')).toContain('<h1><Activity size={24} aria-hidden="true" /> Runs</h1>')
    expect(src('src/app/loops/page.tsx')).not.toContain("import Runs from '../runs/page'")
    expect(src('src/app/loops/page.tsx')).toContain('<h1><Workflow size={24} aria-hidden="true" /> Loops</h1>')
  })

  it('a run\'s page fits a 390px phone: the one column never grows past the screen, its id and receipt wrap, a long crumb ellipsizes', () => {
    const app = css('app.css')
    const phone = app.slice(app.indexOf('@media (max-width: 720px) {'))
    expect(phone).toMatch(/\.shell, \.shell\.collapsed \{ grid-template-columns: minmax\(0, 1fr\); \}/)
    expect(app).toMatch(/\.crumbs \{ overflow: hidden; \}/)
    expect(app).toMatch(/\.crumbs li:last-child \{ flex: 0 1 auto; min-width: 8ch; \}/)
    expect(app).toMatch(/code\.wrap \{ overflow-wrap: anywhere; \}/)
    const run = src('src/app/runs/[runId]/page.tsx')
    expect(run).toContain('<code className="wrap">{answer.run.run_id}</code>')
    expect(run).toContain('<code className="wrap">sha256 {answer.run.receipt_sha256}</code>')
  })

  it('the real-data harness drives a real notebook folder and note and fails a page-level trail or a sideways scroll', () => {
    const py = src('../../scripts/realdata_visual_harness.py')
    expect(py).toContain('def notebook_pages(root: Path) -> dict:')
    expect(py).toContain('"/notebook#folder"')
    expect(py).toContain('"/notebook#note"')
    expect(py).toContain('page_trails')
    expect(py).toContain('overflow_x')
    const mjs = src('../../scripts/realdata_playwright.mjs')
    expect(mjs).toContain('page_trails:')
    expect(mjs).toContain('overflow_x:')
  })
})

describe('XR-MI6: the C4 diagram\'s brand marks and its Required vs Optional legend', () => {
  const FACTS = { mcpTools: HUB_MCP_TOOL_COUNT, mcpAdminTools: HUB_MCP_ADMIN_TOOL_COUNT, loopGraphs: BUNDLED_GRAPHS.length }
  it('marks each known product with a CC0 or MIT (or the hub\'s own) mark and says whether the hub needs it', () => {
    const ctr = c4Model('containers', FACTS)
    const node = (id: string) => ctr.nodes.find((n) => n.id === id)!
    expect([node('web').brand, node('db').brand, node('mcp').brand, node('le').brand]).toEqual(['nextjs', 'postgres', 'mcp', 'python'])
    expect([node('keycloak').brand, node('openbao').brand, node('github').brand, node('vps').brand]).toEqual(['keycloak', 'openbao', 'github', 'omniroute'])
    expect([node('web').need, node('db').need]).toEqual(['required', 'required'])
    for (const id of ['mcp', 'le', 'keycloak', 'openbao', 'github', 'vps']) expect(node(id).need, id).toBe('optional')
    expect(node('person').need).toBeUndefined()
    for (const p of Object.values(C4_PARTS)) if (p.brand) expect(['CC0-1.0', 'MIT', "this repository's own"]).toContain(BRAND_LICENCES[BRAND_MARKS[p.brand].source])
  })
  it('every level draws its marks inside their boxes, clear of the box\'s label line', () => {
    for (const l of C4_LEVELS) {
      const m = c4Model(l, FACTS)
      for (const n of m.nodes.filter((x) => x.brand)) {
        const icon = { x: n.x + 7, y: n.y + (n.kind === 'store' ? 19 : 7), w: ICON, h: ICON }
        expect(icon.x + icon.w <= n.x + n.w && icon.y + icon.h <= n.y + n.h, `${l} ${n.id}`).toBe(true)
        const labelW = n.label.length * 14 * 0.6, top = n.y + n.h / 2 - (n.h >= 90 ? 8 : 3) - 12
        expect(hit(icon, { x: n.x + n.w / 2 - labelW / 2, y: top, w: labelW, h: 14 }), `${l} ${n.id} label`).toBe(false)
      }
    }
  })
  it('server-renders the marks, each box\'s need and the legend', () => {
    const h = html(createElement(C4ArchitectureDiagram, { facts: FACTS }))
    expect(h).toContain('data-c4-brand="nextjs"')
    expect(h).toContain('data-brand="postgres"')
    expect(h).toMatch(/class="c4-node k-container n-required[^"]*"[^>]*data-c4-node="web"/)
    expect(h).toMatch(/class="c4-node k-container n-optional[^"]*"[^>]*data-c4-node="mcp"/)
    expect(h).toContain('data-testid="harness-c4-legend"')
    for (const k of ['required', 'optional', 'off', 'brand']) expect(h).toContain(`data-c4-legend="${k}"`)
    expect(h).toContain('Required: the hub needs it to serve its pages (2)')
    // Spec 0070: the legend says the marks are CC0/MIT brand marks and the hub's own system icons.
    expect(h).toContain('CC0/MIT brand marks &amp; custom system icons')
    const app = css('app.css')
    expect(app).toMatch(/\.c4-node\.n-optional:not\(\.k-gated\) \.c4-shape \{ stroke-dasharray: 6 3; \}/)
    expect(app).toMatch(/\.c4-key\.opt \{ stroke-dasharray: 4 2; \}/)
  })
})

describe('XR-M42: the topology\'s labels clear of each other, the centre spread, and its hopping tag', () => {
  const t = topologyLayout([...BUNDLED_GRAPHS])
  it('places every loop and agent label clear of every other label and of every other node\'s dot, on the stage', () => {
    const labels = placeLabels(t.nodes)
    const shown = t.nodes.filter((n) => n.kind !== 'tool')
    expect(labels.size).toBe(shown.length)
    const boxes = shown.map((n) => ({ n, b: labelRect(n, labels.get(n.id)!) }))
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) expect(hit(boxes[i].b, boxes[j].b), `${boxes[i].n.id} ${boxes[j].n.id}`).toBe(false)
      for (const d of t.nodes) if (d.id !== boxes[i].n.id) expect(hit(boxes[i].b, { x: d.x - d.r, y: d.y - d.r, w: d.r * 2, h: d.r * 2 }), `${boxes[i].n.id} on ${d.id}`).toBe(false)
      const b = boxes[i].b
      expect(b.x >= 0 && b.y >= 0 && b.x + b.w <= 1000 && b.y + b.h <= 720, boxes[i].n.id).toBe(true)
    }
    expect(placeLabels(t.nodes)).toEqual(labels)
  })
  it('spreads the busy centre: every two agents or loops at least 20 units apart, edge to edge', () => {
    const L = t.nodes.filter((n) => n.kind !== 'tool')
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      expect(Math.hypot(L[i].x - L[j].x, L[i].y - L[j].y) - L[i].r - L[j].r, `${L[i].id} ${L[j].id}`).toBeGreaterThanOrEqual(20)
    }
  })
  it('hops across the busiest agents and loops, starting on the busiest, every HOP_MS', () => {
    const stops = hopOrder(t)
    expect(stops).toHaveLength(8)
    expect(stops.every((id) => !id.startsWith('check:') && t.nodes.find((n) => n.id === id)!.kind !== 'tool')).toBe(true)
    const deg = stops.map((id) => t.nodes.find((n) => n.id === id)!.degree)
    expect([...deg].sort((a, b) => b - a)).toEqual(deg)
    expect(HOP_MS).toBeGreaterThanOrEqual(1500)
    const h = html(createElement(LoopTopologyGraph, { graphs: [...BUNDLED_GRAPHS] }))
    expect(h).toContain(`data-hop="${stops[0]}" data-hop-stops="8"`)
    expect(h).toMatch(new RegExp(`class="topo-hop" data-topo-hop="${stops[0]}"`))
    expect(h).toContain(`${t.nodes.find((n) => n.id === stops[0])!.label} · `)
  })
  it('steps on an interval only with motion allowed and nothing pointed at, and holds still under reduced motion', () => {
    const s = src('src/components/harness/LoopTopologyGraph.tsx')
    expect(s).toContain('if (reduced || resting || hops.length < 2) return')
    expect(s).toContain('return () => clearInterval(id)')
    expect(s).toContain("const hopId = active ?? (reduced ? hops[0] : hops[hop % Math.max(1, hops.length)]) ?? null")
    const app = css('app.css')
    expect(app).toContain('.topo-hop.still .topo-hop-in { animation: none; }')
    expect(app).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^\n]*\.topo-hop-in \{ animation: none; \}/)
    expect(app).toContain('html[data-motion="reduced"] .topo-hop-in { animation: none; }')
  })
})

describe('XR-AGENTS-AT-WORK: awake bots walk, and data-working counts them', () => {
  interface RawEvent { kind: string; node_id: string | null; step_index: number | null; created_at: string; body?: unknown }
  interface Recording { runs: RunSummary[]; details: Record<string, { steps: RunStep[]; events: RawEvent[] }>; runtime_facts: Fact[] }
  const REC: Recording = JSON.parse(src(path.join('tests', 'fixtures', 'recorded', 'loop-engine-runs.json')))
  const evs = (id: string) => REC.details[id].events.map((e) => {
    const message = runMessage(e.kind, e.body)
    return { kind: e.kind, node_id: e.node_id, step_index: e.step_index, created_at: e.created_at, ...(message ? { message } : {}) }
  })
  const EVENTS = mergeActivity([...fromRuns(REC.runs), ...REC.runs.flatMap((run) => fromRunDetail({ run, steps: REC.details[run.run_id].steps, events: evs(run.run_id) }))], fromFacts(REC.runtime_facts))
  const NOW = Math.max(...REC.runs.map((r) => Date.parse(r.updated_at))) + 60_000

  it('on the recorded working events data-working is above 0 and equals the walkers', () => {
    const scenes = agentScenes(EVENTS, [], NOW)
    const c = atWork(scenes)
    expect(c.working).toBeGreaterThan(0)
    const h = html(createElement(AgentsAtWorkStrip, { scenes }))
    expect(Number(/data-working="(\d+)"/.exec(h)?.[1])).toBe(c.working)
    expect(Number(/data-working="(\d+)"/.exec(h)?.[1])).toBeGreaterThan(0)
    const walkers = h.match(/class="xr-bot walking hub-walk"/g)?.length ?? 0
    expect(walkers).toBe(Math.min(16, scenes.filter((s) => s.active).length))
    expect(walkers).toBeGreaterThanOrEqual(c.working)
    expect(h).toMatch(/class="xr-bot walking hub-walk"[^>]*style="--walk-i:\d+"/)
    // A quiet hub: no walker, data-working 0.
    const idle = html(createElement(AgentsAtWorkStrip, { scenes: agentScenes([], ['scout'], NOW) }))
    expect(idle).toContain('data-working="0"')
    expect(idle).not.toContain('walking')
  })
  it('walks sideways (a non-zero translateX) with a step\'s bob, inside a strip that never scrolls the page, held still under reduced motion', () => {
    const m = css('motion.css')
    const walk = /@keyframes hub-walk \{([^\n]*)\}\n/.exec(m)?.[1] ?? ''
    expect(Math.max(...[...walk.matchAll(/translateX\((-?[\d.]+)px\)/g)].map((x) => Math.abs(Number(x[1]))))).toBeGreaterThan(0)
    expect(/@keyframes hub-step \{[^\n]*translateY\(-3px\)/.test(m)).toBe(true)
    expect(m).toContain('.hub-walk { animation: hub-walk 7s ease-in-out infinite; }')
    expect(m).toContain('.xr-bots { overflow-x: clip; overflow-y: visible; }')
    const reduce = m.slice(m.indexOf('/* --- reduced motion'))
    expect(reduce).toMatch(/\[class\*="hub-"\], \[class\*="xr-"\][^{]*\{ animation: none !important;/)
  })
})

describe('DICT-RECONCILE: no text under 11px in a dictionary card', () => {
  it('raises a font under the floor and keeps the rest of the shorthand', () => {
    expect(clampFont('8px ui-monospace', 11)).toBe('11px ui-monospace')
    expect(clampFont('bold 9.5px sans-serif', 13.75)).toBe('bold 13.75px sans-serif')
    expect(clampFont('600 22px sans-serif', 11)).toBe('600 22px sans-serif')
    expect(clampFont('1.2em serif', 11)).toBe('1.2em serif')
  })
  it('the routine\'s context sets the clamped font on the real one and calls its methods on it', () => {
    const calls: string[] = []
    const real = { font: '10px sans-serif', fillText(s: string) { calls.push(`${this === real}:${s}:${real.font}`) } } as unknown as CanvasRenderingContext2D
    const g = minFontContext(real, 13.75)
    g.font = '8px monospace'
    g.fillText('hi', 0, 0)
    expect(calls).toEqual(['true:hi:13.75px monospace'])
    expect(minFontContext(real, 13.75)).toBe(g)
  })
  it('every ported routine, painted on a card, sets no font under 11px once scaled into the card', async () => {
    const pages = (VISUALS_META as unknown as { pages: Record<string, Record<string, number[]>> }).pages
    const concept = painterFor({ family: 'ui_layout', seed: 1, term: 'x' })
    const small: string[] = []
    let drawn = 0
    for (const [pack, pgs] of Object.entries(pages)) {
      for (const pg of Object.keys(pgs)) {
        const page = await loadPackPage(pack, pg, DEFAULT_TONE)
        for (const card of page.cards.values()) {
          const fonts: number[] = []
          const props: Record<string, unknown> = { canvas: { width: VW, height: VH }, font: '10px sans-serif' }
          const ctx = new Proxy(props, {
            get: (o, k: string) => (k in o ? o[k] : k === 'measureText' ? (s: string) => ({ width: String(s).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
              : k === 'getImageData' || k === 'createImageData' ? (_a: number, _b: number, w = 1, h = 1) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w * h * 4)) })
              : k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createConicGradient' ? () => ({ addColorStop() {} })
              : k === 'getLineDash' ? () => [] : k === 'getTransform' ? () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) : () => undefined),
            set: (o, k: string, v) => { o[k] = v; if (k === 'font') fonts.push(Number(/(\d+(?:\.\d+)?)px/.exec(String(v))?.[1] ?? 99)); return true },
          }) as unknown as CanvasRenderingContext2D
          const p = bespokePainter(`${pack}/${pg}#${card.num}`, page, card, 'ui_layout', concept)
          p.draw(ctx, STILL_T, DEFAULT_TONE)
          drawn++
          const s = Math.min(VW / card.w, VH / card.h)
          if (fonts.some((f) => f * s < MIN_FONT_PX - 0.01)) small.push(`${pack}/${pg}#${card.num}`)
        }
      }
    }
    expect(drawn).toBe(1501)
    expect(small).toEqual([])
  }, 60_000)
  it('the cards\' own text (chips, labels, meta) is 11px or more', () => {
    const app = css('app.css')
    const size = (sel: string) => Number(new RegExp(`(?:^|\\n)${sel.replace(/[.*]/g, '\\$&')} \\{[^}]*font-size: ([\\d.]+)px`).exec(app)?.[1])
    for (const sel of ['.chip', '.small', '.dv-def', '.dv-body h2']) expect(size(sel), sel).toBeGreaterThanOrEqual(11)
    const block = app.slice(app.indexOf('/* Spec 0055: the complete visual dictionary.'), app.indexOf('/* Spec 0059: c1 egress badges'))
    for (const m of block.matchAll(/font-size: ([\d.]+)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(11)
  })
})

describe('XR-MILESTONE-OVERNIGHT: a phone\'s Command Center', () => {
  const app = css('app.css')
  const phone = app.slice(app.indexOf('/* Spec 0068 (XR-MILESTONE-OVERNIGHT)'))
  const block = phone.slice(0, phone.indexOf('\n}\n') + 3)
  it('leads with the overnight strip and the milestone track, each one compact row, then a shorter map, at 640px or narrower', () => {
    expect(block).toContain('@media (max-width: 640px) {')
    expect(block).toContain('.cc-top { grid-template-areas: "ov" "ms" "hero" "ns" "ask"; gap: 10px; }')
    expect(block).toContain('.cc-actions { flex-wrap: nowrap;')
    expect(block).toContain('.xr-ons-counts { flex: 1 1 100%; flex-wrap: nowrap; min-width: 0; overflow-x: auto;')
    expect(block).toContain('.cc-top .xr-track li > span:not(.xr-ms) { display: none; }')
    expect(block).toContain('.cc-top .sam-svg { max-height: 220px; }')
  })
  it('keeps the desktop\'s first screen: hero, night shift and asks side by side, the track and the strip under them', () => {
    expect(app).toContain('.cc-top { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, .9fr); grid-template-areas: "hero ns ask" "ms ms ms" "ov ov ov";')
    // The strip's counts shrink with it below 1180px, so they never push the page sideways.
    expect(app).toMatch(/@media \(max-width: 1180px\) \{[^\n]*\.xr-ons-counts \{ flex: 1 1 auto; min-width: 0; \}/)
  })
  it('the real-data gate needs both on a phone\'s first screen', () => {
    const py = src('../../scripts/realdata_visual_harness.py')
    // Spec 0073 widened the phone's list (the hero, Start a run, the ask card and the night shift too); both stay in it.
    expect(py).toMatch(/FIRST_SCREEN_PHONE = \{"\/": \(\([^)]*"home-changed-overnight", "home-milestones",[^)]*\), \("mobile-dark",\)\)\}/)
  })
})
