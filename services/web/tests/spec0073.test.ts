// Spec 0073: the last twenty open items after spec 0072. / (ROUTE-HOME, XR-T09, XR-HI7): Start a run on every first
// screen, the ask card's own question line above its 24h bar, and a phone's first screen holding the hero, the ask card,
// the overnight strip, the milestone track and the night shift. /facts (XR-T02, XR-T03, XR-T04, XR-HI5, XR-H02,
// XR-H50): the dock's three panels and the proof trail's every row above the fold, a phone's strip of tiles under a
// 220px stage, I5's headline and number blocks, the trail's legend and refusal caption, and the Tangle → tree chip on the
// default view. /harness (XR-M42): the hopping tag's pointer ends on the node it names. /dictionary (DICT-RECONCILE): the
// data's 1:1 reconciliation and the gate's seeded sample audit. The beat-sheet parity (XR-H12, XR-H15, XR-H26, XR-H27):
// the CONTRA pill, the sorter's drift label clear of its bin, one tone per agent's bot head and the night shift's footer.
// Real data is loop-engine's own recording (tests/fixtures/recorded/loop-engine-runs.json) and the bundled graphs.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Fact, RunEvent, RunStep, RunSummary } from '@/lib/hub'
import { runMessage } from '@/lib/runs'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import {
  AGENT_TONES, agentTone, askCountdowns, askQuestion, askQuestionMap, escalations, fromFacts, fromRunDetail, fromRuns, mergeActivity, nightShift, pickupHops,
  type HubActivityEvent,
} from '@/lib/hub-activity-stream'
import { MAP_AGENTS } from '@/lib/systems-map'
import { TOPO_H, TOPO_W, hopOrder, hopOverlaps, hopStem, hopTarget, placeHop, placeLabels, topologyLayout } from '@/lib/loop-topology'
import { dockGraph } from '@/lib/facts-xr-dock'
import { layoutFactsGraph } from '@/lib/facts-graph-layout'
import { compileWiki, tangleTree } from '@/lib/facts-wiki'
import { CARDS, DICT_META, dictionaryFacets } from '@/lib/dictionary'
import { DEFAULT_TONE, MIN_FONT_PX, VW } from '@/lib/dictionary-visual-engine'
import { SWEEP_S, isStill, paintSweep } from '@/lib/dictionary-visuals/kit'
import { CommandCenter, START_RUN_HREF } from '@/components/CommandCenter'
import { DefaultIfNoReplyCard, NightShiftGrid, nightFooter } from '@/components/interactions/HomeInteractions'
import { HomeActivityDeck } from '@/components/interactions/decks'
import { ProofTrailPanel, TRAIL_LEGEND } from '@/components/interactions/Evidence'
import { VerdictSorter } from '@/components/interactions/RunInteractions'
import { BotHead } from '@/components/interactions/parts'
import { ContradictionArc } from '@/components/interactions/GraphOverlays'
import { FactsXrDock, LocalGraph, TangleTreeChip } from '@/components/FactsXrDock'
import { LoopTopologyGraph } from '@/components/harness/LoopTopologyGraph'
import { StartRun } from '@/components/RunControls'

interface RawEvent { kind: string; node_id: string | null; step_index: number | null; created_at: string; body?: unknown }
interface Recording { runs: RunSummary[]; details: Record<string, { steps: RunStep[]; events: RawEvent[] }>; runtime_facts: Fact[] }
const REC: Recording = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'recorded', 'loop-engine-runs.json'), 'utf8'))
const runEvents = (id: string): RunEvent[] => REC.details[id].events.map((e) => {
  const message = runMessage(e.kind, e.body)
  return { kind: e.kind, node_id: e.node_id, step_index: e.step_index, created_at: e.created_at, ...(message ? { message } : {}) }
})
const EVENTS: HubActivityEvent[] = mergeActivity(
  [...fromRuns(REC.runs), ...REC.runs.flatMap((run) => fromRunDetail({ run, steps: REC.details[run.run_id].steps, events: runEvents(run.run_id) }))],
  fromFacts(REC.runtime_facts),
)
const NOW = Math.max(...REC.runs.map((r) => Date.parse(r.updated_at))) + 60_000
const QUESTIONS = askQuestionMap(BUNDLED_GRAPHS)
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const read = (f: string) => readFileSync(path.join(__dirname, '..', f), 'utf8')
const APP = read('src/styles/app.css')
const LEAK = new RegExp(['/' + 'Users/', 'agent-' + 'notebook', '\\.' + 'gemini', 'ts' + '\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJon\\b'].join('|'))
const PAUSED = REC.runs.find((r) => r.status === 'PAUSED_ASK')!
// The workbench off: the hero still draws its actions.
const VIEW = { state: 'off', notes: {}, agents: null, providers: null, models: null, usage: null } as never

describe('ROUTE-HOME: Start a run on the hero, and a phone first screen that holds the whole deck', () => {
  it('leads the hero\'s quick actions with Start a run, to /runs\' own start form', () => {
    const h = html(createElement(CommandCenter, { sheets: 0, list: null, stats: null, view: VIEW, now: NOW }))
    expect(START_RUN_HREF).toBe('/runs#start')
    expect(h).toMatch(/<div class="cc-head wb-page-head" data-testid="home-hero">[\s\S]*<nav class="cc-actions" aria-label="Quick actions"><a class="btn primary sm cc-start-run" data-testid="home-start-run" href="\/runs#start">/)
    // The start form is that address's target.
    expect(html(createElement(StartRun, { graphs: [], liveEnabled: false }))).toMatch(/<section class="run-control" id="start" aria-label="Start a run">/)
  })
  it('puts a phone\'s night shift before the map, and keeps the other actions one row by their icons', () => {
    const phone = APP.slice(APP.indexOf('/* spec 0073: / (ROUTE-HOME'))
    expect(phone).toContain('.cc-top { grid-template-areas: "ask" "ov" "ms" "ns" "hero";')
    expect(phone).toContain('.cc-actions .cc-act-text { display: none; }')
    // It follows spec 0071's phone block, so it wins.
    expect(APP.lastIndexOf('"ask" "ov" "ms" "ns" "hero"')).toBeGreaterThan(APP.lastIndexOf('"ask" "ov" "ms" "hero" "ns"'))
  })
})

describe('XR-T09, XR-HI7: the ask card draws the ask\'s own question above its 24h bar', () => {
  it('maps every ask node of the bundled graphs to its question, by graph id and node', () => {
    expect(QUESTIONS['plan-decompose-loop/v1\u0000owner_signoff']).toBe('Sign off on this plan and its task graph, so its tasks go on the board?')
    expect(askQuestion(QUESTIONS, 'contradiction-resolve/v1', 'owner_approval')).toMatch(/^Apply the drafted resolution/)
    // A run paused with no node named takes its graph's only ask; a graph with two asks needs the node.
    expect(askQuestion(QUESTIONS, 'contradiction-resolve/v1', null)).toMatch(/^Apply the drafted resolution/)
    expect(askQuestion(QUESTIONS, 'supervised-lane-loop/v1', null)).toBeNull()
    expect(askQuestion(QUESTIONS, 'not-a-graph/v1', 'x')).toBeNull()
    for (const g of BUNDLED_GRAPHS) for (const n of g.nodes.filter((x) => x.kind === 'ask')) expect(QUESTIONS[`${g.id}\u0000${n.id}`], `${g.id} ${n.id}`).toBe(n.question)
  })
  it('the recorded paused run fires the card with its question line, above the deadline bar', () => {
    const asks = escalations(EVENTS)
    const list = askCountdowns(asks, NOW, undefined, QUESTIONS)
    const mine = list.find((a) => a.runId === PAUSED.run_id)!
    expect(mine.question).toBe(QUESTIONS[`${PAUSED.graph_id}\u0000${PAUSED.final_node}`])
    const h = html(createElement(DefaultIfNoReplyCard, { asks, now: NOW, questions: QUESTIONS }))
    expect(h).toContain('data-ask-state="waiting"')
    const q = h.indexOf('data-testid="ask-question" data-known="true">Sign off on this plan')
    expect(q).toBeGreaterThan(0)
    expect(q).toBeLessThan(h.indexOf('class="xr-deadline"', q))
    expect(h.indexOf('Needs your call')).toBeLessThan(q)
  })
  it('a run of a graph it does not know says a question waits, never a made-up one; the idle card is unchanged', () => {
    const asks = escalations(EVENTS)
    const h = html(createElement(DefaultIfNoReplyCard, { asks, now: NOW }))
    expect(h).toContain('data-known="false">A question waits at <code>owner_signoff</code>: open the run to read it.')
    const idle = html(createElement(DefaultIfNoReplyCard, { asks: [], now: NOW, questions: QUESTIONS }))
    expect(idle).not.toContain('ask-question')
    expect(idle).toContain('data-testid="ask-default-preview"')
  })
  it('the home deck passes the questions through to its first-screen card', () => {
    const h = html(createElement(HomeActivityDeck, { initial: EVENTS, poll: false, now: NOW, facts: 10, graphs: 19, lead: createElement('div'), questions: QUESTIONS }))
    expect(h).toContain('data-testid="ask-question" data-known="true"')
  })
})

describe('XR-M42: the hopping tag points at the node it names, and at no other', () => {
  const t = topologyLayout([...BUNDLED_GRAPHS])
  const labels = placeLabels(t.nodes)
  const text = (id: string) => { const nd = t.nodes.find((x) => x.id === id)!; return `${nd.kind} · ${nd.label} · ${nd.degree} links` }
  const segDist = (s: { x1: number; y1: number; x2: number; y2: number }, px: number, py: number) => {
    const vx = s.x2 - s.x1, vy = s.y2 - s.y1, l = vx * vx + vy * vy
    const k = l ? Math.max(0, Math.min(1, ((px - s.x1) * vx + (py - s.y1) * vy) / l)) : 0
    return Math.hypot(s.x1 + k * vx - px, s.y1 + k * vy - py)
  }
  it('at every stop and zoom: its tip on its own dot\'s rim (0 from it), every other dot farther, its stem through no other dot, 0 labels covered', () => {
    const stops = hopOrder(t)
    expect(stops.length).toBeGreaterThan(1)
    for (const s of [1, 1 / Math.sqrt(1.3), 1 / Math.sqrt(1.69)]) for (const id of stops) {
      const nd = t.nodes.find((x) => x.id === id)!
      const p = placeHop(nd, text(id), labels, t.nodes, s)
      const hit = hopTarget(p, t.nodes)!
      expect(hit.id, `${id} at ${s}`).toBe(id)
      expect(hit.gap, `${id} at ${s}`).toBeLessThan(1e-6)
      expect(Math.hypot(p.tip.x - nd.x, p.tip.y - nd.y)).toBeCloseTo(nd.r, 6)
      for (const m of t.nodes) if (m.id !== id) {
        expect(Math.hypot(p.tip.x - m.x, p.tip.y - m.y) - m.r, `${id} tip vs ${m.id}`).toBeGreaterThan(0.5)
        expect(segDist(p.stem, m.x, m.y), `${id} stem vs ${m.id}`).toBeGreaterThan(m.r)
      }
      expect(hopOverlaps(p, t.nodes, labels), `${id} at ${s}`).toEqual([])
      expect(p.rect.x >= 0 && p.rect.y >= 0 && p.rect.x + p.rect.w <= TOPO_W && p.rect.y + p.rect.h <= TOPO_H).toBe(true)
    }
  })
  it('the stop "reviewer" lands on reviewer, never on researcher', () => {
    const reviewer = t.nodes.find((x) => x.kind === 'agent' && x.label === 'reviewer')!
    const researcher = t.nodes.find((x) => x.kind === 'agent' && x.label === 'researcher')!
    expect(reviewer && researcher).toBeTruthy()
    const p = placeHop(reviewer, text(reviewer.id), labels, t.nodes)
    expect(hopTarget(p, t.nodes)!.id).toBe(reviewer.id)
    expect(Math.hypot(p.tip.x - researcher.x, p.tip.y - researcher.y)).toBeGreaterThan(researcher.r + 1)
  })
  it('the stem starts at the caret\'s tip and ends on the rim facing it', () => {
    const s = hopStem({ x: 100, y: 100, r: 5 }, 100, 60)
    expect(s).toEqual({ x1: 100, y1: 60, x2: 100, y2: 95 })
  })
  it('the server draws the default stop\'s stem and its tip, where placeHop puts them', () => {
    const h = html(createElement(LoopTopologyGraph, { graphs: [...BUNDLED_GRAPHS] }))
    const first = hopOrder(t)[0]
    const p = placeHop(t.nodes.find((x) => x.id === first)!, text(first), labels, t.nodes)
    expect(h).toContain(`data-hop-tip="${p.tip.x.toFixed(2)} ${p.tip.y.toFixed(2)}"`)
    expect(h).toMatch(/<line x1="[-\d.]+" y1="[-\d.]+" x2="[-\d.]+" y2="[-\d.]+" class="topo-hop-stem"/)
    expect(h).toContain('class="topo-hop-tipdot"')
  })
})

describe('XR-T02, XR-T03, XR-T04, XR-HI5, XR-H02, XR-H50: the dock on the first screen', () => {
  const facts = REC.runtime_facts
  const g = layoutFactsGraph(facts)
  const dg = dockGraph(g)
  const w = compileWiki(facts)
  const tree = { tree: tangleTree(w, facts), hubs: w.sections.reduce((n, k) => n + k.hubs.length, 0), kinds: w.sections.length, entities: w.entities }
  const focus = dg.hubs[0]
  it('draws all three panels, the trail compact with its four rows and legend, I5\'s headline and five blocks, and the tree chip', () => {
    const h = html(createElement(FactsXrDock, { graph: dg, facts, focus, source: 'hub', event: null, events: EVENTS, tree }))
    for (const id of ['facts-xr-spotlight', 'facts-xr-waffle', 'facts-xr-proof', 'facts-xr-headline', 'facts-xr-tree']) expect(h).toContain(`data-testid="${id}"`)
    expect(h).toContain('class="xr-card xr-proof compact"')
    expect(h).toContain('data-proof-rows="4"')
    expect((h.match(/data-step="/g) ?? []).length).toBe(4)
    expect(h).toContain(`data-proof-legend="${TRAIL_LEGEND.length}"`)
    expect(TRAIL_LEGEND.map((l) => l.text)).toEqual(['asserted', 'certified', 'rejected', 'unasked'])
    expect(h).toContain(`<strong>${facts.length}</strong> facts graded · 1 square = 1%`)
    expect(h).toContain('data-blocks="5"')
    expect((h.match(/data-block="/g) ?? []).length).toBe(5)
    expect(h).toMatch(/<a class="xd-tree" href="#wiki" data-testid="facts-xr-tree" data-tangle-nodes="[1-9]\d*" data-tree-nodes="[2-9]\d*|[1-9]\d+"/)
    // A compact trail keeps each step one line; its detail is the row's title.
    expect(h).not.toMatch(/data-step="[a-z]+"[^>]*>[\s\S]{0,400}?<small>/)
  })
  it('a rejected trail says the checker refuses its line; an unverified one marks its step returned unasked', () => {
    const f = facts[0]
    const contra: HubActivityEvent = { ...EVENTS[0], id: 'c', kind: 'fact_contradicted', verb: 'contradicting', factId: f.fact_id, nodeId: f.subject_id, label: 'pair' }
    const rej = html(createElement(ProofTrailPanel, { fact: f, events: [contra], compact: true }))
    expect(rej).toContain('data-proof-verdict="rejected"')
    expect(rej).toContain('data-testid="proof-refused">The checker refuses the line: <span class="xr-mono">')
    expect(rej).toMatch(/<li class="tl-rejected on">/)
    const open = { ...f, trust_grade: 'sourced' as const }
    const un = html(createElement(ProofTrailPanel, { fact: open, events: [] }))
    expect(un).toContain('data-proof-verdict="unverified"')
    expect(un).toContain('<span class="xr-unasked" data-unasked="true"> returned unasked</span>')
    expect(un).toMatch(/<li class="tl-unasked on">/)
    expect(un).not.toContain('proof-refused')
  })
  it('the local graph is short enough to leave the trail on the first screen', () => {
    const h = html(createElement(LocalGraph, { focus: 'a', near: ['b', 'c'], name: (x: string) => x, touched: new Set<string>(), contra: new Set<string>() }))
    expect(h).toContain('viewBox="0 0 240 72"')
  })
  it('the tree chip is the wiki\'s own tangle → tree, drawn small with no label, opening /facts#wiki', () => {
    const h = html(createElement(TangleTreeChip, tree))
    expect(h).toContain('href="#wiki"')
    expect(h).toContain(`${tree.hubs} hubs · ${tree.kinds} kinds`)
    expect(h).not.toContain('fw-t-label')
    expect((h.match(/class="fw-t-dot"/g) ?? []).length).toBe(tree.tree.tangle.length)
  })
  it('rises beside the toolbar on a desktop and is a strip of tiles under a 220px stage on a phone', () => {
    const css = APP.slice(APP.indexOf('/* spec 0073 (XR-T02'))
    expect(css).toContain('.lkg:has(> .fg-wrap.has-insp) { display: grid; grid-template-columns: minmax(0, 1fr) 320px;')
    expect(css).toContain('.lkg > .fg-wrap.has-insp > .lkg-side { grid-column: 2; grid-row: 1 / span 2; }')
    expect(css).toContain('.lkg-stage { height: 220px; }')
    expect(css).toContain('.facts-xr-dock { grid-template-columns: repeat(3, minmax(0, 1fr));')
    expect(css).toContain('.facts-xr-dock > .xd-tree { grid-column: 1 / -1; }')
  })
})

describe('DICT-RECONCILE: 1,453 of 1,453 words and 996 of 996 paper terms, and the gate\'s sampled audit', () => {
  it('the cards hold every numbered word and every paper term once, and every category the audit samples from', () => {
    const words = CARDS.filter((c) => c.source === 'words'), pdf = CARDS.filter((c) => c.source === 'pdf')
    expect(words.map((c) => c.key).sort()).toEqual(Array.from({ length: DICT_META.words }, (_, i) => `w${i + 1}`).sort())
    expect(new Set(pdf.map((c) => c.key)).size).toBe(DICT_META.pdf_terms)
    expect(CARDS).toHaveLength(DICT_META.total_cards)
    const cats = dictionaryFacets('all').categories
    expect(cats.reduce((n, c) => n + c.count, 0)).toBe(DICT_META.total_cards)
    expect(cats.length).toBeGreaterThanOrEqual(32)  // enough for 32 cards from 32 categories
    expect(MIN_FONT_PX).toBeGreaterThanOrEqual(11)
  })
  it('a notebook routine that never moves gets the engine\'s sweep, so every card animates', () => {
    // A recording context: each fillRect is kept, and its pixels are what was filled.
    const fake = () => { const calls: number[][] = []; return { calls, ctx: { save() {}, restore() {}, fillRect: (...a: number[]) => { calls.push(a) }, createLinearGradient: () => ({ addColorStop() {} }),
      getImageData: () => ({ data: Uint8ClampedArray.from(calls.flat().map((v) => Math.round(v) & 255)) }), set fillStyle(_: unknown) {}, set globalAlpha(_: unknown) {}, set globalCompositeOperation(_: unknown) {} } } }
    const at = (t: number) => { const f = fake(); paintSweep(f.ctx as never, t, DEFAULT_TONE); return f.calls[0][0] }
    expect(at(0)).not.toBe(at(SWEEP_S / 2))
    expect(at(0)).toBeCloseTo(at(SWEEP_S), 6)  // one crossing every SWEEP_S cycles
    expect(at(SWEEP_S * 0.999)).toBeGreaterThan(VW - 40)
    // With no offscreen canvas (the server, these tests) nothing is tried and the routine is left as it is.
    expect(isStill(() => {})).toBeNull()
    const g = globalThis as unknown as { OffscreenCanvas?: unknown }
    g.OffscreenCanvas = class { ctx = fake().ctx; getContext() { return this.ctx } }
    try {
      expect(isStill((c) => { c.fillRect(1, 2, 3, 4) })).toBe(true)
      expect(isStill((c, t) => { c.fillRect(t * 10, 2, 3, 4) })).toBe(false)
    } finally { delete g.OffscreenCanvas }
  })
  it('the gate audits a seeded sample of 32 cards from 32 categories, every card of each page it opens, and each sampled card animating', () => {
    const py = read('../../scripts/realdata_visual_harness.py'), mjs = read('../../scripts/realdata_playwright.mjs')
    expect(py).toContain('DICT_AUDIT = {"seed": "spec0073-dict-reconcile", "cards": 32, "viewports": ["desktop-dark"], "page_size": 24}')
    expect(py).toContain('sampled cards animate')
    expect(py).toContain('"static_fallback_cards": ')
    expect(py).toContain('"min_card_text_px": ')
    expect(mjs).toContain('async function dictionaryAudit(page, a)')
    expect(mjs).toContain('async function cardAnimates(index)')
    expect(mjs).toContain('async function dictIndex(expectWords)')
    expect(mjs).toContain('function seeded(seed)')
  })
})

describe('beat-sheet parity: the CONTRA pill, the sorter\'s label, one tone per agent and the night shift\'s footer', () => {
  it('XR-H12: a contradiction is tagged with the CONTRA pill, on the canvas and the static graph', () => {
    const h = html(createElement('svg', null, createElement(ContradictionArc, { nodes: new Map([['a', { x: 10, y: 10, r: 4 }]]) as never, arcs: [{ node: 'a', label: 'x', values: 2, at: '' }] })))
    expect(h).toMatch(/<rect[^>]*class="xr-contra-pill"/)
    expect(h).toMatch(/CONTRA · (<!-- -->)?2/)
    expect(read('src/components/interactions/canvas.ts')).toContain('const text = `CONTRA · ${c.values}`')
  })
  it('XR-H15: the drifting label ends short of its bin, anchored at its end, so it never covers "PASS n"', () => {
    const h = html(createElement(VerdictSorter, { events: EVENTS }))
    const m = /<text class="xr-drift-label hub-orb-glide" data-drift="[A-Z]+" text-anchor="end" style="offset-path:path\(&#x27;M[\d.]+,[\d.]+ C[\d.]+,[\d.]+ [\d.]+,[\d.]+ ([\d.]+),[\d.]+&#x27;\)/.exec(h)
    expect(m).toBeTruthy()
    expect(Number(m![1])).toBeLessThan(430)
  })
  it('XR-H26: the six catalog agents each get a tone of their own, and a head is drawn in it', () => {
    const tones = MAP_AGENTS.map(agentTone)
    expect(new Set(tones).size).toBe(MAP_AGENTS.length)
    for (const t of [...tones, agentTone('some-other-agent')]) expect(AGENT_TONES as readonly string[]).toContain(t)
    expect(agentTone('agent:reviewer')).toBe(agentTone('reviewer'))
    const h = html(createElement(BotHead, { agent: 'researcher', awake: true }))
    expect(h).toContain(`data-agent-tone="${agentTone('researcher')}"`)
    expect(h).not.toContain('var(--cat-2)')
  })
  it('XR-H27: the footer names the newest job picked up, the jobs on hold, and READY once none is going', () => {
    const ns = nightShift(EVENTS)
    const hops = pickupHops(ns)
    const f = nightFooter(ns, hops)
    expect(f.job).toBe(hops.length)
    expect(f.name).toBe(ns.slots[hops[hops.length - 1]].label)
    expect(f.hold).toBe(ns.slots.filter((s) => s.state === 'waiting').length)
    expect(f.ready).toBe(false)  // the recording holds a paused ask
    const h = html(createElement(NightShiftGrid, { events: EVENTS, now: NOW, beats: { still: true } }))
    expect(h).toContain(`data-testid="night-shift-foot" data-ns-job="${f.job}" data-ns-hold="${f.hold}" data-ns-ready="false"`)
    expect(h).toContain(`JOB ${f.job} · `)
    // Settled jobs only: ready.
    const done = EVENTS.filter((e) => e.source === 'loop.runs' && e.status === 'DELIVERED')
    const nd = nightShift(done)
    expect(nightFooter(nd, pickupHops(nd)).ready).toBe(true)
    expect(html(createElement(NightShiftGrid, { events: done, now: NOW, beats: { still: true } }))).toMatch(/READY · \d\d:\d\d UTC · \d+ jobs settled/)
    // / keeps no footer.
    expect(html(createElement(NightShiftGrid, { events: EVENTS, now: NOW }))).not.toContain('night-shift-foot')
  })
})

describe('the gate: spec 0073\'s checks, its /#recorded-run capture and its hygiene', () => {
  const py = read('../../scripts/realdata_visual_harness.py'), mjs = read('../../scripts/realdata_playwright.mjs')
  it('photographs / while the ask waits, redacts its error texts, and gates on assert_spec0073_pass', () => {
    expect(py).toContain('HOME_RUN = {"route": "/", "key": "/#recorded-run", "shot": "home-recorded-run"}')
    // Spec 0074 adds RUNS_SETTLED["key"] to REDACTED_RUN_ROUTES.
    expect(py).toContain('REDACTED_RUN_ROUTES = (FACTS_RUN["key"], WIKI_RUN["key"], HOME_RUN["key"], RUNS_SETTLED["key"])')
    expect(py).toContain('beats = (RUNS_RUN, FACTS_RUN, WIKI_RUN, HOME_RUN)')
    expect(py).toContain('"assert_spec0073_pass": metrics["spec0073_pass"]')
    expect(py).toContain('and metrics["spec0073_pass"])')
    expect(mjs).toContain('r.spec0073 = await page.evaluate(read0073)')
  })
  it('keeps the loopback-only database guard', () => {
    expect(py).toContain('LOOPBACK_HOSTS = ("127.0.0.1", "::1", "localhost")')
  })
  it('names no private path, host, address or person in any file spec 0073 touched', () => {
    for (const f of ['src/components/CommandCenter.tsx', 'src/components/interactions/HomeInteractions.tsx', 'src/components/interactions/decks.tsx',
      'src/components/FactsXrDock.tsx', 'src/components/interactions/Evidence.tsx', 'src/components/LivingKnowledgeGraph.tsx', 'src/lib/loop-topology.ts',
      'src/components/harness/LoopTopologyGraph.tsx', 'src/lib/hub-activity-stream.ts', 'src/components/interactions/parts.tsx', 'src/components/interactions/RunInteractions.tsx',
      'src/components/interactions/canvas.ts', 'src/components/interactions/GraphOverlays.tsx', 'src/components/RunControls.tsx', 'src/styles/app.css', 'src/styles/motion.css',
      'tests/spec0073.test.ts', '../../scripts/realdata_visual_harness.py', '../../scripts/realdata_playwright.mjs', '../../scripts/test_realdata_visual_harness.py']) {
      expect(LEAK.test(read(f)), f).toBe(false)
    }
  })
})
