// Spec 0076: /loops as its own page, Graphs & nested loops. The layered layout (src/lib/loop-graph-layout.ts) is checked on
// every graph this build ships with: no card overlaps another, no edge pill overlaps a card or another pill, every card
// holds its whole id, no forward edge runs through a card, every loop frame holds its loop's steps and every panel its
// judges; a folded loop is one sub-loop card. The page is rendered on the server with loop control off.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { BUNDLED_GRAPHS, bundledTopology } from '@/lib/bundled-graphs'
import { OPERATIONAL_GRAPHS } from '@/lib/operational-graphs'
import {
  CARD_H, ID_CHAR, LABEL_H, LOOP_FILTERS, LOOP_FILTER_LABELS, MIN_W, contains, filterLoops, graphClass, idWidth, labelWidth, layoutLoopGraph, loopBodies, rectsOverlap,
  type LoopLayout, type Rect,
} from '@/lib/loop-graph-layout'
import { LoopGraphSvg } from '@/components/LoopGraphSvg'
import { LoopsExplorer } from '@/components/LoopsExplorer'
import LoopsPage from '@/app/loops/page'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const graph = (name: string) => bundledTopology(name)!
const inside = (x: number, y: number, r: Rect) => x > r.x + 1 && x < r.x + r.w - 1 && y > r.y + 1 && y < r.y + r.h - 1

/** Every problem the drawing has, by name; an empty list is a clean drawing. */
function problems(l: LoopLayout): string[] {
  const out: string[] = []
  for (const a of l.nodes) for (const b of l.nodes) if (a.id < b.id && rectsOverlap(a, b)) out.push(`cards ${a.id} and ${b.id} overlap`)
  const pills = l.edges.filter((e) => e.labelRect)
  for (const e of pills) {
    for (const n of l.nodes) if (rectsOverlap(e.labelRect!, n)) out.push(`pill ${e.key} covers ${n.id}`)
    for (const f of pills) if (e.key < f.key && rectsOverlap(e.labelRect!, f.labelRect!)) out.push(`pills ${e.key} and ${f.key} stack`)
    for (const f of l.frames) if (f.kind === 'retry-loop' && rectsOverlap(e.labelRect!, f.header)) out.push(`pill ${e.key} covers ${f.id}'s title`)
  }
  for (const e of l.edges) {
    if (e.route === 'back' || e.route === 'self') continue
    for (let i = 1; i < e.points.length; i++) {
      const [x0, y0] = e.points[i - 1], [x1, y1] = e.points[i]
      for (let t = 0; t <= 1; t += 0.05) {
        for (const n of l.nodes) if (n.id !== e.from && n.id !== e.to && inside(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, n)) out.push(`edge ${e.key} runs through ${n.id}`)
      }
    }
  }
  for (const e of l.edges.filter((x) => x.route === 'back')) {
    // A retry's arc runs over every card: its middle points sit above the top row.
    const top = Math.min(...l.nodes.map((n) => n.y))
    if (!e.points.some(([, y]) => y < top)) out.push(`retry ${e.key} does not arc over the cards`)
    for (let i = 1; i < e.points.length; i++) {
      const [x0, y0] = e.points[i - 1], [x1, y1] = e.points[i]
      for (let t = 0; t <= 1; t += 0.05) for (const n of l.nodes) if (n.id !== e.from && n.id !== e.to && inside(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, n)) out.push(`retry ${e.key} runs through ${n.id}`)
    }
  }
  for (const f of l.frames) {
    const rects = f.kind === 'panel' ? l.nodes.find((n) => `panel-${n.id}` === f.id)!.judges : f.members.map((m) => l.nodes.find((n) => n.id === m)!)
    for (const r of rects) if (!contains(f, r)) out.push(`frame ${f.id} does not hold ${'id' in r ? r.id : ''}`)
    if (f.kind === 'retry-loop') for (const n of l.nodes) if (rectsOverlap(f.header, n)) out.push(`frame ${f.id}'s title covers ${n.id}`)
  }
  for (const n of l.nodes) if (n.w < idWidth(n.text) + 20) out.push(`card ${n.id} is narrower than its id`)
  return out
}

describe('the layered loop layout (spec 0076)', () => {
  it.each(BUNDLED_GRAPHS.map((g) => [g.name]))('%s: no overlap, no cut id, no edge through a card, frames hold their loops', (name) => {
    const t = graph(name)
    const l = layoutLoopGraph(t)
    expect(problems(l)).toEqual([])
    expect(l.nodes.every((n) => n.w >= MIN_W && n.h >= CARD_H)).toBe(true)
    // Every step but a panel's unlinked judges is a card; every edge (and every exhausted retry's target) is drawn.
    const judgesOnly = t.nodes.filter((n) => t.panels.some((p) => p.judges.includes(n.id)) && !t.edges.some((e) => e.from === n.id || e.to === n.id || e.on_exhausted === n.id))
    expect(l.nodes).toHaveLength(t.nodes.length - judgesOnly.length + t.panels.length)
    for (const e of t.edges) expect(l.edges.some((x) => x.from === e.from && x.to === e.to), `${e.from}>${e.to}`).toBe(true)
    // Each loop body is a frame, folded it is one card, and the folded drawing is as clean.
    for (const b of loopBodies(t)) {
      expect(l.frames.find((f) => f.id === b.id)?.members).toEqual(b.members)
      const folded = layoutLoopGraph(t, { collapsed: [b.id] })
      expect(problems(folded)).toEqual([])
      const card = folded.nodes.find((n) => n.id === b.id)!
      expect(card.kind).toBe('subloop'); expect(card.sub?.members).toEqual(b.members)
      for (const m of b.members) expect(folded.nodes.some((n) => n.id === m)).toBe(false)
    }
    expect(problems(layoutLoopGraph(t, { collapsed: loopBodies(t).map((b) => b.id) }))).toEqual([])
  })

  it('sizes each card to its full id: the long ids of saga-compensate and graph-evolve are whole', () => {
    expect(idWidth('nothing_to_compensate')).toBe(Math.ceil(21 * ID_CHAR))
    const saga = layoutLoopGraph(graph('saga-compensate.json'))
    const evolve = layoutLoopGraph(graph('graph-evolve.json'))
    const svg = (name: string) => html(createElement(LoopGraphSvg, { topology: graph(name), idPrefix: 't', label: name }))
    for (const id of ['nothing_to_compensate', 'compensation_rejected']) {
      expect(saga.nodes.find((n) => n.id === id)!.w).toBeGreaterThanOrEqual(idWidth(id) + 20)
      expect(svg('saga-compensate.json')).toContain(`>${id}</text>`)
    }
    for (const id of ['classify_opportunities', 'synthesize_candidate', 'counterfactual_replay']) {
      expect(evolve.nodes.find((n) => n.id === id)!.text).toBe(id)
      expect(svg('graph-evolve.json')).toContain(`>${id}</text>`)
    }
    expect(svg('graph-evolve.json')).not.toContain('…</text>')
  })

  it('keeps saga-compensate\'s PASS, FAIL, BLOCKED and OTHERWISE pills apart, its retry in a frame and its abort edges on the bottom lane', () => {
    const l = layoutLoopGraph(graph('saga-compensate.json'))
    const pills = l.edges.filter((e) => e.labelRect).map((e) => e.label)
    for (const p of ['PASS', 'FAIL', 'BLOCKED', 'OTHERWISE', 'FAIL ≤1', 'EXHAUSTED']) expect(pills).toContain(p)
    for (const e of l.edges.filter((x) => x.labelRect)) { expect(e.labelRect!.w).toBe(labelWidth(e.label)); expect(e.labelRect!.h).toBe(LABEL_H) }
    const loop = l.frames.find((f) => f.kind === 'retry-loop')!
    expect(loop).toMatchObject({ id: 'loop-inspect_saga', maxRounds: 1, title: 'Retry loop · ≤1 rounds' })
    expect(loop.members).toEqual(['inspect_saga', 'plan_compensation', 'owner_approval', 'apply_compensation'])
    expect(l.edges.find((e) => e.from === 'apply_compensation' && e.to === 'inspect_saga')!.route).toBe('back')
    const bottom = Math.max(...l.nodes.map((n) => n.y + n.h))
    const toAbort = l.edges.filter((e) => e.to === 'saga_unreadable' && e.route === 'channel')
    expect(toAbort.length).toBeGreaterThan(0)
    for (const e of toAbort) expect(e.points.some(([, y]) => y > bottom)).toBe(true)
  })

  it('draws a judge panel as a card holding its judges, and is the same every time', () => {
    const t = graph('pr-review-loop.json')
    const l = layoutLoopGraph(t)
    for (const p of t.panels) {
      const card = l.nodes.find((n) => n.id === p.id)!
      expect(card.kind).toBe('panel'); expect(card.judges.map((j) => j.id)).toEqual(p.judges)
      for (const j of card.judges) expect(contains(card, j)).toBe(true)
      expect(l.frames.find((f) => f.id === `panel-${p.id}`)?.members).toEqual(p.judges)
    }
    for (const g of BUNDLED_GRAPHS) expect(JSON.stringify(layoutLoopGraph(g))).toBe(JSON.stringify(layoutLoopGraph(structuredClone(g))))
  })
})

describe('the filters (spec 0076)', () => {
  it('All, Operational and Nested & Multi-Round count what each graph is', () => {
    expect(LOOP_FILTERS.map((f) => LOOP_FILTER_LABELS[f])).toEqual(['All Workflows', 'Operational', 'Nested & multi-round'])
    const all = filterLoops(BUNDLED_GRAPHS, 'all'), op = filterLoops(BUNDLED_GRAPHS, 'operational'), nested = filterLoops(BUNDLED_GRAPHS, 'nested')
    expect(all).toHaveLength(BUNDLED_GRAPHS.length)
    expect(op.map((g) => g.name).sort()).toEqual(Object.keys(OPERATIONAL_GRAPHS).filter((n) => BUNDLED_GRAPHS.some((g) => g.name === n)).sort())
    expect(nested.map((g) => g.name)).toEqual(BUNDLED_GRAPHS.filter((g) => { const c = graphClass(g); return c.nested || c.multiRound }).map((g) => g.name))
    expect(graphClass(graph('pr-review-loop.json'))).toMatchObject({ operational: false, nested: true, multiRound: true })
    expect(graphClass(graph('saga-compensate.json'))).toMatchObject({ operational: true, nested: true })
    // graph-evolve has no retry loop and no panel: not nested.
    expect(loopBodies(graph('graph-evolve.json'))).toEqual([])
    expect(graphClass(graph('graph-evolve.json')).nested).toBe(false)
  })
})

describe('the /loops page (spec 0076)', () => {
  it('draws the explorer: filters with counts, the graph rail, the picked graph, its toolbar and inspector', () => {
    const h = html(createElement(LoopsExplorer, { graphs: [...BUNDLED_GRAPHS], source: 'bundled', initial: 'saga-compensate.json' }))
    expect(h).toContain('data-testid="loops-explorer"')
    for (const f of LOOP_FILTERS) expect(h).toContain(`${LOOP_FILTER_LABELS[f].replace(/&/g, '&amp;')} <b>${filterLoops(BUNDLED_GRAPHS, f).length}</b>`)
    expect(h.match(/class="lx-card"/g)).toHaveLength(BUNDLED_GRAPHS.length)
    expect(h).toMatch(/aria-current="true"[^>]*data-loop-graph="saga-compensate\/v1"/)
    expect(h).toContain('data-testid="loop-graph"')
    for (const a of ['Zoom in', 'Zoom out']) expect(h).toContain(`aria-label="${a}"`)
    expect(h).toContain('Fit to screen')
    expect(h).toContain('data-testid="loop-inspector"'); expect(h).toContain('Node &amp; Edge Inspector')
    expect(h).toContain('↻ Retry loop · ≤1 rounds ▾')
    expect(h).toContain('href="/runs?view=graph&amp;graph=saga-compensate.json"')
  })
  it('is its own page with single-screen ?view=graphs | schedules tabs, not the Runs page', async () => {
    delete process.env.LOOP_ENGINE_API_URL
    const h = html(await LoopsPage({ searchParams: Promise.resolve({ graph: 'graph-evolve.json' }) }))
    expect(h).toMatch(/<div class="wb-page-head(?: hub-sf-head)?"><h1><svg[^>]*lucide-workflow[^>]*>.*<\/svg> Workflows<\/h1>/)
    expect(h).toContain('Reusable step-by-step automation workflows and scheduled triggers. Live executions appear on Runs.')
    expect(h).not.toContain('Graphs &amp; nested loops')
    expect(h).toContain('>Blueprints</span>')
    expect(h).toContain('>Schedules</span>')
    expect(h).toContain('data-testid="loops-view-switcher"')
    expect(h).toContain('data-testid="loops-explorer" data-graph-source="bundled"')
    expect(h).toMatch(/aria-current="true"[^>]*data-loop-graph="graph-evolve\/v1"/)
    expect(h).not.toContain('id="sch-title"')
    expect(h).not.toMatch(/runs-cockpit|RunsCockpit|Loop Definitions \(/)
    const sch = html(await LoopsPage({ searchParams: Promise.resolve({ view: 'schedules' }) }))
    expect(sch).toContain('Scheduled Workflows')
    expect(sch).not.toContain('data-testid="loops-explorer"')
    expect(readFileSync('src/app/loops/page.tsx', 'utf8')).not.toContain("from '../runs/page'")
  })
  it('names no hex colour and keeps the page from scrolling sideways', () => {
    const css = readFileSync('src/styles/loops.css', 'utf8')
    for (const f of ['src/styles/loops.css', 'src/lib/loop-graph-layout.ts', 'src/components/LoopGraphSvg.tsx', 'src/components/LoopsExplorer.tsx']) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).toMatch(/\.lg-stage \{[^}]*overflow: hidden;/)
    expect(css).toMatch(/\.lg \{ display: grid; grid-template-columns: minmax\(0, 1fr\) 320px;/)
    // The inspector sits under the drawing below 2300px, and the graph list is a strip above it below 1600px.
    expect(css).toMatch(/@media \(max-width: 2300px\) \{\s*\.lg \{ grid-template-columns: minmax\(0, 1fr\); \}/)
    expect(css).toMatch(/@media \(max-width: 1600px\) \{\s*\.lx-body \{ grid-template-columns: minmax\(0, 1fr\); \}/)
  })
})
