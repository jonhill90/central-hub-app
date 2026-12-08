// Spec 0079: live agent sprites and loop drawings without crossings.
// 1. W10-LOOPS-NOCROSS: countEdgeCrossings (src/lib/loop-graph-layout.ts) finds every point where two edges that share
//    no step cross, by exact segment intersection of their drawn polylines; it is 0 for every bundled graph that can be
//    drawn left to right without a crossing, open and folded. Three cannot, and each has its witness here: two hold a
//    K3,3 (no planar drawing at all), one holds a fan that every left-to-right drawing must cross. Their counts are
//    recorded and may only fall.
// 2. The live agent sprite (LiveAgentSprite.tsx, live-agents.ts) moves only for a live run, a busy acpx worker or a
//    running agent box: /loops perches it on the live run's step, /runs puts it on a live run's card, /systems on the c1
//    tile and the agent rows. Idle, it is parked or absent; reduced motion stops it.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { BUNDLED_GRAPHS, bundledTopology } from '@/lib/bundled-graphs'
import { countEdgeCrossings, edgeCrossings, layoutLoopGraph, loopBodies, segmentCrossing, type LoopEdge } from '@/lib/loop-graph-layout'
import { elapsedLabel, fleetLive, graphLive, liveRuns, runSprite, secondsBetween } from '@/lib/live-agents'
import { LIST_SQL, RUN_SQL } from '@/lib/runs-pg'
import { fleetRows, healthTiles, type CommandInput } from '@/lib/systems-command'
import type { RunSummary } from '@/lib/hub'
import type { WbHarnessWorker, WbHarnessWorkers } from '@/lib/acpx'
import type { WbBoxStatus } from '@/lib/boxes'
import { LiveAgentSprite } from '@/components/LiveAgentSprite'
import { LoopsExplorer } from '@/components/LoopsExplorer'
import { LoopGraphSvg } from '@/components/LoopGraphSvg'
import { RunsCockpit } from '@/components/RunsCockpit'
import { SystemsCommandView } from '@/components/SystemsCommandView'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const graph = (name: string) => bundledTopology(name)!

// --- 1. W10-LOOPS-NOCROSS --------------------------------------------------------------------------------------------------

/** The graphs no left-to-right drawing frees of crossings, the fewest this layout gets, and why none can do better. */
const RECORDED: Record<string, { crossings: number; why: 'K3,3' | 'fan'; witness: [string, string][] }> = {
  // scan, audit_panel and high_risk_panel each reach remediate, findings_unresolved and audit_blocked: K3,3.
  'high-risk-security-audit-loop.json': { crossings: 5, why: 'K3,3', witness: [
    ['scan', 'remediate'], ['scan', 'findings_unresolved'], ['scan', 'audit_blocked'],
    ['audit_panel', 'remediate'], ['audit_panel', 'findings_unresolved'], ['audit_panel', 'audit_blocked'],
    ['high_risk_panel', 'remediate'], ['high_risk_panel', 'findings_unresolved'], ['high_risk_panel', 'audit_blocked'],
  ] },
  // risk, build and deliver_pr against gate, base_panel and full_panel, gate reaching deliver_pr through escalate: a
  // subdivided K3,3.
  'pr-review-loop.json': { crossings: 1, why: 'K3,3', witness: [
    ['gate', 'risk'], ['risk', 'base_panel'], ['risk', 'full_panel'], ['build', 'gate'], ['build', 'base_panel'], ['build', 'full_panel'],
    ['gate', 'escalate'], ['escalate', 'deliver_pr'], ['base_panel', 'deliver_pr'], ['full_panel', 'deliver_pr'],
  ] },
  // Planar, but not left to right: targeted_tests and owner_check both reach hooks_passed and rollback, so owner_check
  // sits in targeted_tests' fan, and static_hooks (left of targeted_tests) reaches owner_check from outside it.
  'hook-loop.json': { crossings: 1, why: 'fan', witness: [
    ['static_hooks', 'targeted_tests'], ['targeted_tests', 'owner_check'], ['targeted_tests', 'hooks_passed'], ['targeted_tests', 'rollback'],
    ['owner_check', 'hooks_passed'], ['owner_check', 'rollback'], ['static_hooks', 'owner_check'],
  ] },
}
const linked = (name: string, a: string, b: string) => {
  const t = graph(name)
  return t.edges.some((e) => ((e.from === a && (e.to === b || e.on_exhausted === b)) || (e.from === b && (e.to === a || e.on_exhausted === a))))
}

describe('W10-LOOPS-NOCROSS: no two edges cross (spec 0079)', () => {
  it('finds a crossing exactly: inside both segments, never at a shared end or between parallels', () => {
    expect(segmentCrossing([0, 0], [10, 10], [0, 10], [10, 0])).toEqual([5, 5])
    expect(segmentCrossing([0, 0], [10, 0], [10, 0], [20, 5])).toBeNull()
    expect(segmentCrossing([0, 0], [10, 0], [0, 5], [10, 5])).toBeNull()
    expect(segmentCrossing([0, 0], [10, 0], [5, 0], [5, 8])).toBeNull()
    expect(segmentCrossing([0, 0], [4, 4], [0, 10], [10, 0])).toBeNull()
    const e = (key: string, from: string, to: string, points: [number, number][]): LoopEdge => ({ key, from, to, on: null, label: '', maxRounds: null, exhausted: false, route: 'adjacent', path: '', points, labelRect: null })
    // a>b crosses c>d once; a>c shares a with a>b, so it is not counted though it crosses c>d's line too.
    const edges = [e('ab', 'a', 'b', [[0, 0], [10, 10]]), e('cd', 'c', 'd', [[0, 10], [5, 5.5], [10, 0]]), e('ac', 'a', 'c', [[0, 0], [0, 10]])]
    expect(edgeCrossings({ edges }).map((x) => [x.a, x.b])).toEqual([['ab', 'cd']])
  })

  it('counts every bundled graph: 0 crossings, but for the three a crossing is proven for', () => {
    expect(BUNDLED_GRAPHS).toHaveLength(19)
    const counts = Object.fromEntries(BUNDLED_GRAPHS.map((g) => [g.name, countEdgeCrossings(layoutLoopGraph(g))]))
    for (const g of BUNDLED_GRAPHS) {
      if (RECORDED[g.name]) expect(counts[g.name], g.name).toBeLessThanOrEqual(RECORDED[g.name].crossings)
      else expect(counts[g.name], `${g.name}: ${edgeCrossings(layoutLoopGraph(g)).map((x) => `${x.a} × ${x.b}`).join(', ')}`).toBe(0)
    }
    expect(Object.values(counts).filter((n) => n === 0)).toHaveLength(16)
  })

  it.each(BUNDLED_GRAPHS.map((g) => [g.name]))('%s: each loop folded, and all of them, is drawn without a crossing', (name) => {
    const t = graph(name)
    for (const b of loopBodies(t)) expect(countEdgeCrossings(layoutLoopGraph(t, { collapsed: [b.id] })), b.id).toBe(0)
    expect(countEdgeCrossings(layoutLoopGraph(t, { collapsed: loopBodies(t).map((b) => b.id) }))).toBe(0)
  })

  it.each(Object.entries(RECORDED))('%s keeps its crossing for a reason the graph itself holds', (name, r) => {
    for (const [a, b] of r.witness) expect(linked(name, a, b), `${a}–${b}`).toBe(true)
    if (r.why === 'K3,3') {
      // Three on one side, three on the other, every pair joined (through a step at most): no planar drawing exists.
      const vs = new Set(r.witness.flat())
      expect(vs.size).toBeGreaterThanOrEqual(6)
    } else {
      // The fan: every edge here points right, so static_hooks < targeted_tests < owner_check < hooks_passed, rollback.
      const l = layoutLoopGraph(graph(name)), col = (id: string) => l.nodes.find((n) => n.id === id)!.col
      expect(col('static_hooks')).toBeLessThan(col('targeted_tests'))
      expect(col('targeted_tests')).toBeLessThan(col('owner_check'))
      expect(Math.min(col('hooks_passed'), col('rollback'))).toBeGreaterThan(col('owner_check'))
    }
    expect(countEdgeCrossings(layoutLoopGraph(graph(name)))).toBeGreaterThan(0)
  })

  it('draws an edge one gutter at a time and keeps a retry over the cards where it can', () => {
    const l = layoutLoopGraph(graph('saga-compensate.json'))
    expect(l.edges.find((e) => e.from === 'apply_compensation' && e.to === 'inspect_saga')!.route).toBe('back')
    for (const e of l.edges.filter((x) => x.route === 'channel' || x.route === 'straight')) expect(e.path.match(/ C/g)!.length).toBeGreaterThan(1)
    // A retry is drawn back through the columns only where an arc over the cards would cross: it keeps its dashes.
    expect(readFileSync('src/styles/loops.css', 'utf8')).toContain('.lg-edge.r-return .lg-line')
    expect(readFileSync('src/components/LoopGraphSvg.tsx', 'utf8')).toContain("return: 'a retry, running back through the columns'")
  })
})

// --- 2. The live agent sprite -----------------------------------------------------------------------------------------------

const T0 = '2026-12-08T10:00:00.000000Z', T1 = '2026-12-08T10:07:05.000000Z'
const run = (over: Partial<RunSummary>): RunSummary => ({
  run_id: 'r-1', graph_id: 'saga-compensate/v1', status: 'DELIVERED', final_node: null, total_tokens_in: 0, total_tokens_out: 0,
  created_at: T0, updated_at: T1, finished_at: null, receipt_sha256: null, ...over,
})
const LIVE = run({ run_id: 'r-live', status: 'RUNNING', current_node: 'plan_compensation', step_count: 2 })
const IDLE = [run({ run_id: 'r-done', status: 'DELIVERED', final_node: 'compensated', finished_at: T1 }), run({ run_id: 'r-failed', status: 'FAILED' })]
const worker = (over: Partial<WbHarnessWorker>): WbHarnessWorker => ({
  worker_id: 'w1', display_name: 'w1', host_label: 'c1', harnesses: [], status: 'online', state: 'online', active_job_id: null,
  last_heartbeat_at: T1, heartbeat_age_seconds: 5, created_at: T0, updated_at: T1, ...over,
})
const workers = (ws: WbHarnessWorker[]): WbHarnessWorkers => ({ workers: ws, count: ws.length, online: ws.filter((w) => w.state !== 'offline').length, stale_after_seconds: 90, queue: { queued: 0, claimed: 0, running: 0, by_harness: {} } })
const boxes = (active: number, live = true): WbBoxStatus => ({ live_enabled: live, target: 'c1', target_namespace: 'agents', active_count: active, max_active: 4 } as WbBoxStatus)
const command = (over: Partial<CommandInput> = {}): CommandInput => ({
  cards: [], proxmox: { connected: false, reason: 'no snapshot' } as never, connectors: null, gap: 'not read', paperclip: { state: 'off', status: null, note: null } as never, inCluster: false, ...over,
})

describe('the live agent sprite moves only for real work (spec 0079)', () => {
  it('gives a sprite to a live run only: RUNNING works, PAUSED_ASK waits on an answer, WAITING_CHILDREN handed off', () => {
    expect(runSprite('RUNNING')).toBe('working'); expect(runSprite('PAUSED_ASK')).toBe('waiting_ask'); expect(runSprite('WAITING_CHILDREN')).toBe('handed_off')
    for (const s of ['DELIVERED', 'ABORTED', 'FAILED', 'UNKNOWN'] as const) expect(runSprite(s)).toBeNull()
    expect(liveRuns([...IDLE, LIVE]).map((r) => [r.run_id, r.state, r.node, r.steps])).toEqual([['r-live', 'working', 'plan_compensation', 2]])
    expect(liveRuns(IDLE)).toEqual([]); expect(liveRuns(null)).toEqual([])
    expect(elapsedLabel(secondsBetween(T0, T1))).toBe('7 min 05 s'); expect(elapsedLabel(null)).toBe('unknown'); expect(elapsedLabel(3 * 3600 + 120)).toBe('3 h 02 min')
  })

  it('perches on the run\'s step, on a judge\'s panel, else on the entry', () => {
    const saga = graph('saga-compensate.json')
    expect(graphLive([LIVE], saga)).toMatchObject({ perch: 'plan_compensation', state: 'working', count: 1 })
    expect(graphLive([run({ status: 'PAUSED_ASK', current_node: 'nowhere' })], saga)).toMatchObject({ perch: saga.entry, state: 'waiting_ask' })
    expect(graphLive(IDLE, saga)).toBeNull()
    expect(graphLive([LIVE], graph('graph-evolve.json'))).toBeNull()
    const pr = graph('pr-review-loop.json'), judge = pr.panels[0].judges[0]
    expect(graphLive([run({ graph_id: pr.id, status: 'RUNNING', current_node: judge })], pr)!.perch).toBe(pr.panels[0].id)
  })

  it('works on c1 only while a worker is on a job or a box runs; idle is parked, unread is not drawn', () => {
    expect(fleetLive({ workers: workers([worker({ state: 'busy', active_job_id: 'hj-00000001' })]), boxes: boxes(0) })).toMatchObject({ state: 'working', busy: 1 })
    expect(fleetLive({ workers: workers([]), boxes: boxes(2) })).toMatchObject({ state: 'working', boxes: 2, label: '2 agent boxes running' })
    expect(fleetLive({ workers: workers([worker({})]), boxes: boxes(0) })).toMatchObject({ state: null, idle: 1, label: '1 acpx worker online, idle' })
    expect(fleetLive({ workers: null, boxes: boxes(3, false) })).toMatchObject({ state: null, boxes: 0 })
    expect(fleetLive({ workers: null, boxes: null })).toMatchObject({ state: null, label: 'not read' })
  })

  it('draws nothing, a still parked bot, or a moving one with its state', () => {
    expect(html(createElement(LiveAgentSprite, { state: null, label: 'x' }))).toBe('')
    const parked = html(createElement(LiveAgentSprite, { state: null, label: 'idle', parked: true }))
    expect(parked).toContain('data-live="false"'); expect(parked).toContain('class="las las-parked"'); expect(parked).not.toMatch(/\blive\b las-/)
    for (const s of ['working', 'waiting_ask', 'handed_off'] as const) {
      const h = html(createElement(LiveAgentSprite, { state: s, label: s }))
      expect(h).toContain(`class="las live las-${s}"`); expect(h).toContain(`data-sprite-state="${s}"`); expect(h).toContain(`<title>${s}</title>`)
    }
    expect(html(createElement(LiveAgentSprite, { state: 'waiting_ask', label: 'a' }))).toContain('class="las-ring"')
    expect(html(createElement(LiveAgentSprite, { state: 'handed_off', label: 'a' }))).toContain('las-packet-fly')
  })

  it('/loops: the live run\'s agent perches on its step card, with a live badge; with no live run nothing moves', () => {
    const on = html(createElement(LoopsExplorer, { graphs: [...BUNDLED_GRAPHS], source: 'bundled', initial: 'saga-compensate.json', runs: [...IDLE, LIVE], asOf: T1 }))
    expect(on).toContain('data-testid="loop-live-perch" data-perch="plan_compensation" data-run="r-live"')
    expect(on).toContain('● LIVE · working'); expect(on).toContain('data-live-graph="saga-compensate.json"')
    expect(on).toContain('data-testid="loops-live-run"'); expect(on).toMatch(/class="lg-hit lg-node[^"]* lg-live"[^>]*data-node="plan_compensation"/)
    expect(on).toContain('7 min 05 s')
    const off = html(createElement(LoopsExplorer, { graphs: [...BUNDLED_GRAPHS], source: 'bundled', initial: 'saga-compensate.json', runs: IDLE, asOf: T1 }))
    expect(off).not.toContain('loop-live-perch'); expect(off).not.toContain('class="las '); expect(off).not.toContain('data-live-graph')
    // Folded, the agent perches on the sub-loop card holding its step.
    const svg = html(createElement(LoopGraphSvg, { topology: graph('saga-compensate.json'), idPrefix: 'f', label: 'f', live: graphLive([LIVE], graph('saga-compensate.json')) }))
    expect(svg).toContain('data-perch="plan_compensation"')
  })

  it('/runs: a live run\'s card carries the sprite with its step and elapsed time; a finished one none', () => {
    const grid = html(createElement(RunsCockpit, { runs: [...IDLE, LIVE, run({ run_id: 'r-ask', status: 'PAUSED_ASK' })], view: 'grid', explicit: true, query: {}, graphs: null, selected: null, topology: null, asOf: T1 }))
    expect(grid.match(/data-testid="live-agent-badge"/g)).toHaveLength(2)
    expect(grid).toContain('live · working'); expect(grid).toContain('live · waiting on an answer')
    expect(grid).toContain('at <code>plan_compensation</code> · step 2'); expect(grid).toContain('7 min 05 s')
    const idle = html(createElement(RunsCockpit, { runs: IDLE, view: 'grid', explicit: true, query: {}, graphs: null, selected: null, topology: null }))
    expect(idle).not.toContain('live-agent'); expect(idle).not.toContain('class="las ')
  })

  it('/systems: the c1 tile and the agent rows show agents at work, parked when idle, nothing when unread', () => {
    const busy = command({ workers: workers([worker({ state: 'busy', active_job_id: 'hj-00000001' })]), boxes: boxes(1) })
    const rows = fleetRows(busy)
    expect(rows.filter((r) => r.id === 'c1:agent-boxes' || r.id === 'c1:acpx-workers').map((r) => [r.id, r.live])).toEqual([['c1:agent-boxes', 'working'], ['c1:acpx-workers', 'working']])
    const h = html(createElement(SystemsCommandView, { tiles: healthTiles(busy), rows, live: fleetLive({ workers: busy.workers!, boxes: busy.boxes! }) }))
    expect(h).toMatch(/data-testid="c1-live-agents" data-live="true"/)
    expect(h.match(/class="las live las-working"/g)!.length).toBeGreaterThanOrEqual(3)
    const idle = command({ workers: workers([worker({})]), boxes: boxes(0) })
    const hi = html(createElement(SystemsCommandView, { tiles: healthTiles(idle), rows: fleetRows(idle), live: fleetLive({ workers: idle.workers!, boxes: idle.boxes! }) }))
    expect(hi).toMatch(/data-testid="c1-live-agents" data-live="false"/); expect(hi).not.toContain('las live'); expect(hi).toContain('las-parked')
    const unread = html(createElement(SystemsCommandView, { tiles: healthTiles(command()), rows: fleetRows(command()), live: fleetLive({ workers: null, boxes: null }) }))
    expect(unread).not.toContain('c1-live-agents'); expect(unread).not.toContain('class="las')
  })

  it('reads where a run is (its newest step) and how far it got, and the API names both', () => {
    for (const sql of [LIST_SQL, RUN_SQL]) {
      expect(sql).toContain('COUNT(*) AS step_count')
      expect(sql).toContain('(SELECT c.node_id FROM loop.steps AS c WHERE c.run_id = r.run_id ORDER BY c.seq DESC LIMIT 1) AS current_node')
    }
    const api = readFileSync('openapi/hub-api.yaml', 'utf8')
    expect(api).toMatch(/current_node: \{type: string, minLength: 1/); expect(api).toMatch(/step_count: \{type: integer, minimum: 1/)
  })

  it('stops every motion under reduced motion, names no colour, and is on every page', () => {
    const css = readFileSync('src/styles/sprites.css', 'utf8')
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.las \*, \.las-badge \.las-dot \{ animation: none !important; \}/)
    expect(css).toContain('html[data-motion="reduced"] .las *, html[data-motion="reduced"] .las-badge .las-dot { animation: none !important; }')
    // Every keyframe runs only on a live sprite (or a live badge's dot).
    for (const m of css.matchAll(/^(.*)\{[^}]*animation: las-(hop|shadow|bob|pulse|fly)/gm)) expect(m[1], m[0]).toContain('.las.live.')
    expect(readFileSync('src/app/layout.tsx', 'utf8')).toContain("import '@/styles/sprites.css'")
  })
})
