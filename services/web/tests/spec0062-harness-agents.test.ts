// Spec 0062 (G9: XR-M09, M10, M24, M29, M37, M38, M42): /harness' loop lab and /agents/[agent]'s turn card. The maths
// in src/lib/harness-visuals.ts over the 19 graphs this build ships with, and each component server-rendered with those
// graphs, in its idle mode (nothing made up) and with a run's real-shaped rows (loop.runs, loop.steps).
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync, readdirSync } from 'node:fs'
import type { RunStep, RunSummary } from '@/lib/hub'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { fromRunDetail, fromRuns } from '@/lib/hub-activity-stream'
import {
  agentNodes, agentTurn, arcPath, changedFilesOf, cooldown, edgeKey, executedEdges, hopPath, leftText, pipelinePath, runIsOf, runStepsOf, sharedArcs, sharedTools, toolLoopGraph, turnRun, turnView, walkOrder, walkthrough,
} from '@/lib/harness-visuals'
import type { SchedulesView, Schedule } from '@/lib/schedules'
import { HarnessLoopLab } from '@/components/harness/HarnessLoopLab'
import { AmberPipeline } from '@/components/harness/AmberPipeline'
import { LoopExplorable } from '@/components/harness/LoopExplorable'
import { ToolLoopGraph } from '@/components/harness/ToolLoopGraph'
import { CooldownRings } from '@/components/harness/CooldownRings'
import { AgentTurnCard } from '@/components/interactions/AgentInteractions'
import { AgentDetailDeck } from '@/components/interactions/decks'
import Harness from '@/app/harness/page'
import AgentPage from '@/app/agents/[agent]/page'

const G = [...BUNDLED_GRAPHS]
const g = (name: string) => G.find((x) => x.name === name)!
const bugfix = g('bugfix-reproduce-loop.json')
const NOW = Date.parse('2026-12-06T12:00:00Z')
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

const run = (over: Partial<RunSummary> = {}): RunSummary => ({
  run_id: 'run-0001', graph_id: 'bugfix-reproduce-loop/v1', status: 'DELIVERED', final_node: 'deliver_fix', total_tokens_in: 900, total_tokens_out: 400,
  created_at: '2026-12-06T10:00:00Z', updated_at: '2026-12-06T10:30:00Z', finished_at: '2026-12-06T10:30:00Z', receipt_sha256: 'a'.repeat(64), ...over,
})
const step = (i: number, node: string, verdict: string | null, over: Partial<RunStep> = {}): RunStep => ({
  step_index: i, node_id: node, round_num: 1, status: 'ok', verdict, tokens_in: 100 * (i + 1), tokens_out: 10 * (i + 1), receipt_sha256: `${i}`.repeat(64).slice(0, 64), created_at: `2026-12-06T10:0${i}:00Z`, ...over,
})
const STEPS = [step(0, 'reproduce', 'PASS'), step(1, 'fix', null), step(2, 'tests', 'PASS'), step(3, 'acceptance', 'PASS'), step(4, 'code_review', 'PASS'), step(5, 'deliver_fix', null)]
const sched = (over: Partial<Schedule> = {}): Schedule => ({
  schedule_id: 'sch-0123abcd', name: 'nightly eval', graph_id: 'scheduled-eval-loop/v1', agent_id: null, interval_seconds: 3600, payload: { inputs: {}, dry_run: true },
  enabled: true, last_run_id: null, last_run_at: '2026-12-06T11:30:00Z', next_run_at: '2026-12-06T12:30:00Z', last_error: null, created_by: 'owner', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-06T11:30:00Z', ...over,
})
const OFF: SchedulesView = { state: 'off', list: null, note: null, canWrite: false }

describe('the walk through a loop (XR-M37; spec 0066 took out XR-M10\'s orrery and its dither)', () => {
  it('walks from the entry, a panel standing for its judges, and reaches every node', () => {
    const order = walkOrder(bugfix)
    expect(order[0]).toBe('reproduce')
    expect(order.slice(0, 3)).toEqual(['reproduce', 'fix', 'cannot_reproduce'])
    expect(new Set(order).size).toBe(bugfix.nodes.length)
    for (const x of G) expect(walkOrder(x).sort()).toEqual(x.nodes.map((n) => n.id).sort())
  })
})

describe('the amber pipeline (XR-M29)', () => {
  it('takes the forward path from entry to delivery', () => {
    const p = pipelinePath(bugfix)
    expect(p.stations).toEqual(['reproduce', 'fix', 'tests', 'review_panel', 'deliver_fix'])
    expect(p.reached).toBe('deliver')
    expect(p.edges.map((e) => e.on)).toEqual(['PASS', null, 'PASS', 'PASS'])
  })
  it('every bundled graph has a path along its own edges, to a terminal', () => {
    for (const x of G) {
      const p = pipelinePath(x)
      expect(p.stations[0], x.name).toBe(x.entry)
      expect(p.reached, x.name).not.toBe('none')
      for (const e of p.edges) expect(x.edges.some((y) => y.from === e.from && y.to === e.to && y.on === e.on), `${x.name} ${e.from}>${e.to}`).toBe(true)
    }
  })
  it('marks only the edges a run took, a judge standing for its panel', () => {
    expect([...executedEdges(bugfix, STEPS.map((s) => ({ node: s.node_id })))]).toEqual(['reproduce>fix', 'fix>tests', 'tests>review_panel', 'review_panel>deliver_fix'])
    expect(executedEdges(bugfix, [])).toEqual(new Set())
    expect([...executedEdges(bugfix, [{ node: 'reproduce' }, { node: 'cannot_reproduce' }])]).toEqual([edgeKey('reproduce', 'cannot_reproduce')])
    expect(executedEdges(bugfix, [{ node: 'reproduce' }, { node: 'deliver_fix' }]).size).toBe(0)  // no such edge
  })
  it('finds the newest run of a graph in the activity events', () => {
    const events = fromRunDetail({ run: run(), steps: STEPS, events: [] })
    expect(runIsOf('bugfix-reproduce-loop/v1', bugfix)).toBe(true)
    const r = runStepsOf(events, bugfix)!
    expect(r.runId).toBe('run-0001')
    expect(r.steps.map((s) => s.node)).toEqual(STEPS.map((s) => s.node_id))
    expect(runStepsOf(events, g('pr-review-loop.json'))).toBeNull()
    expect(runStepsOf([], bugfix)).toBeNull()
  })
})

describe('how a loop runs (XR-M37)', () => {
  it('walks the stations from the entry, saying only what the graph file says', () => {
    const w = walkthrough(bugfix)
    expect(w[0].id).toBe('reproduce')
    expect(w[0].lines[0]).toBe('The entry: every run starts here.')
    expect(w[0].lines).toContain('Check: reproduce_report.')
    expect(w[0].verdicts).toEqual([{ on: 'PASS', to: 'fix', rounds: null, exhausted: null }, { on: 'OTHERWISE', to: 'cannot_reproduce', rounds: null, exhausted: null }])
    const panel = w.find((s) => s.kind === 'panel')!
    expect(panel.id).toBe('review_panel')
    expect(panel.lines).toContain('Judges: acceptance, code_review; join: all.')
    expect(w.find((s) => s.id === 'tests')!.verdicts.find((v) => v.on === 'FAIL')).toEqual({ on: 'FAIL', to: 'fix', rounds: 3, exhausted: 'escalate' })
    expect(w.find((s) => s.id === 'fix')!.lines).toContain('Runs as agent builder on model builder.')
    expect(w.find((s) => s.id === 'deliver_fix')!.verdicts).toEqual([])
    for (const x of G) expect(walkthrough(x).filter((s) => s.kind !== 'panel')).toHaveLength(x.nodes.length)
  })
})

describe('tools to loops and their arcs (XR-M38, M42)', () => {
  const t = toolLoopGraph(G)
  it('reads each loop\'s checks, criteria, engines, actions and models from its file', () => {
    expect(t.loops).toHaveLength(19)
    const pr = t.tools.find((x) => x.id === 'action:ready_pull_request')!
    expect(pr.loops).toHaveLength(4)
    expect(pr.loops).toContain('bugfix-reproduce-loop.json')
    expect(t.tools.find((x) => x.id === 'check:repo_gate')!.loops).toHaveLength(2)
    expect(t.tools.find((x) => x.id === 'model:builder')!.loops.length).toBeGreaterThanOrEqual(6)
    expect(t.edges).toHaveLength(t.tools.reduce((n, x) => n + x.loops.length, 0))
    const shared = sharedTools(t)
    expect(shared.every((x) => x.loops.length > 1)).toBe(true)
    expect(shared[0].loops.length).toBeGreaterThanOrEqual(shared[shared.length - 1].loops.length)
  })
  it('draws an arc for each pair of loops sharing a tool, and the label hops along a tool\'s loops in axis order', () => {
    const arcs = sharedArcs(t), index = new Map(t.loops.map((l, i) => [l.name, i]))
    expect(arcs.length).toBeGreaterThan(0)
    for (const a of arcs) { expect(index.get(a.a)!).toBeLessThan(index.get(a.b)!); for (const id of a.tools) { const x = t.tools.find((y) => y.id === id)!; expect(x.loops).toContain(a.a); expect(x.loops).toContain(a.b) } }
    const hops = hopPath(t, 'action:ready_pull_request')
    expect(hops).toHaveLength(4)
    expect(hops.map((h) => index.get(h)!)).toEqual([...hops.map((h) => index.get(h)!)].sort((a, b) => a - b))
    expect(hopPath(t, 'nope')).toEqual([])
    expect(arcPath(10, 50, 100)).toBe('M10,100 A20,20 0 0 1 50,100')
  })
})

describe('the radial cooldown (XR-M09)', () => {
  it('fills by the part of the interval gone and says the time to the next tick', () => {
    expect(cooldown(sched(), NOW)).toEqual({ state: 'waiting', fraction: 0.5, secondsLeft: 1800 })
    expect(cooldown(sched({ next_run_at: '2026-12-06T11:59:00Z' }), NOW)).toEqual({ state: 'due', fraction: 1, secondsLeft: 0 })
    expect(cooldown(sched({ enabled: false }), NOW)).toEqual({ state: 'paused', fraction: 0, secondsLeft: null })
    expect(cooldown(sched({ next_run_at: null }), NOW)).toEqual({ state: 'unknown', fraction: 0, secondsLeft: null })
    expect(leftText(45)).toBe('45 s'); expect(leftText(1800)).toBe('30 min'); expect(leftText(3 * 3600 + 720)).toBe('3 h 12 min'); expect(leftText(90_000)).toBe('1 d 1 h')
  })
})

describe('the agent\'s turn (XR-M24)', () => {
  it('is the newest step at a node that runs as the agent, in the newest run of such a graph', () => {
    expect(agentNodes('builder', G).length).toBeGreaterThanOrEqual(6)
    expect(agentNodes('nobody', G)).toEqual([])
    const runs = [run({ run_id: 'old', updated_at: '2026-12-01T00:00:00Z' }), run(), run({ run_id: 'other', graph_id: 'not-a-graph/v1', updated_at: '2026-12-07T00:00:00Z' })]
    expect(turnRun('builder', runs, G)!.run_id).toBe('run-0001')
    const builder = agentTurn('builder', run(), STEPS, G)!
    expect(builder).toMatchObject({ node: 'fix', kind: 'worker', round: 1, stepIndex: 1, tokensIn: 200, tokensOut: 20, verdict: null, changedFiles: null })
    const reviewer = agentTurn('reviewer', run(), STEPS, G)!
    expect(reviewer).toMatchObject({ node: 'code_review', kind: 'judge', verdict: 'PASS', tokensIn: 500, tokensOut: 50 })
    expect(agentTurn('builder', run(), [STEPS[0]], G)).toBeNull()
  })
  it('says why there is no turn, and never guesses a diff', () => {
    expect(turnView('nobody', [], null, [], G).note).toContain('No loop graph has a node that runs as nobody')
    expect(turnView('builder', null, null, null, G).note).toContain('cannot be read')
    expect(turnView('builder', [], null, [], G).note).toContain('No turn yet')
    expect(turnView('builder', [run()], run(), null, G).note).toContain('could not be read')
    expect(turnView('builder', [run()], run(), [STEPS[0]], G).note).toContain('has not reached')
    expect(turnView('builder', [run()], run(), STEPS, G).turn!.node).toBe('fix')
    expect(changedFilesOf(run())).toBeNull()
    expect(changedFilesOf({ ...run(), changed_files: ['src/a.ts', 'README.md'] })).toEqual(['src/a.ts', 'README.md'])
    expect(changedFilesOf({ changed_files: [1] })).toBeNull()
  })
})

describe('the components, server-rendered with the bundled graphs', () => {
  it('the loop lab, idle: every part present, still, and honest that no run is read', () => {
    const h = html(createElement(HarnessLoopLab, { data: { graphs: G, schedules: OFF, now: NOW }, events: [] }))
    for (const id of ['harness-loop-lab', 'harness-pipeline', 'harness-explorable', 'harness-tool-graph', 'harness-cooldown']) expect(h).toContain(`data-testid="${id}"`)
    // Spec 0066: the orrery is gone.
    expect(h).not.toContain('data-testid="harness-orrery"')
    expect(h).not.toContain('data-rings=')
    expect(h).toContain('No run yet')
    expect(h).toContain('Loop control is off')
    expect(h).not.toMatch(/hub-sweep|hub-orb-glide/)
  })
  it('the loop lab with a running run and its steps: the pulse rides only the edges it took', () => {
    const events = [...fromRuns([run({ status: 'RUNNING', finished_at: null })]), ...fromRunDetail({ run: run(), steps: STEPS, events: [] })]
    const h = html(createElement(HarnessLoopLab, { data: { graphs: G, schedules: OFF, now: NOW }, events }))
    expect(h).toContain('data-selected="bugfix-reproduce-loop.json"')
    expect(h).toContain('data-took="4"')
    expect(h.match(/hub-orb-glide/g)).toHaveLength(4)
    expect(h).toContain('data-stepped="true"')
    expect(h).not.toContain('No run yet')
  })
  it('each part alone; reduced motion holds the pulse still', () => {
    const events = fromRunDetail({ run: run(), steps: STEPS, events: [] })
    const still = html(createElement(AmberPipeline, { graph: bugfix, events, brushed: null, onBrush: () => {}, still: true }))
    expect(still).not.toContain('hub-orb-glide')
    expect(still.match(/class="hv-pulse"/g)).toHaveLength(4)
    const ex = html(createElement(LoopExplorable, { graph: bugfix, brushed: null, onBrush: () => {} }))
    expect(ex).toContain('data-at="reproduce"')
    expect(ex).toContain('Check: reproduce_report.')
    const tg = html(createElement(ToolLoopGraph, { graphs: G, selected: null, onSelect: () => {}, still: false }))
    expect(tg).toContain(`data-shared="${sharedTools(toolLoopGraph(G)).length}"`)
    expect(tg).toContain('data-tool-node="action:ready_pull_request"')
  })
  it('the cooldown rings: a ring per schedule, or why there is none', () => {
    const list = { scheduler_enabled: true, tick_seconds: 30, dispatch_enabled: true, count: 2, schedules: [sched(), sched({ schedule_id: 'sch-0123abce', enabled: false })] }
    const h = html(createElement(CooldownRings, { view: { state: 'on', list, note: null, canWrite: true }, now: NOW }))
    expect(h).toContain('data-schedules="2"')
    expect(h).toContain('data-cooldown="waiting" data-fraction="0.500"')
    expect(h).toContain('next tick in 30 min')
    expect(h).toContain('data-cooldown="paused"')
    expect(html(createElement(CooldownRings, { view: { state: 'on', list: { ...list, schedules: [], count: 0 }, note: null, canWrite: true }, now: NOW }))).toContain('No scheduled loop yet')
    expect(html(createElement(CooldownRings, { view: { state: 'admin_only', list: null, note: null, canWrite: false }, now: NOW }))).toContain('read with loop control on by an admin')
  })
  it('the turn card and its diff preview, in the agent deck beside the holo card', () => {
    const view = turnView('builder', [run()], run(), STEPS, G)
    const h = html(createElement(AgentTurnCard, { view, now: NOW }))
    expect(h).toContain('data-testid="agent-turn-card"')
    expect(h).toContain('data-turn="run-0001:1"')
    expect(h).toContain('200 in · 20 out')
    expect(h).toContain('No diff recorded for this turn')
    const withDiff = html(createElement(AgentTurnCard, { view: { ...view, turn: { ...view.turn!, changedFiles: ['src/a.ts'] } }, now: NOW }))
    expect(withDiff).toContain('data-files="1"')
    expect(withDiff).toContain('<code>src/a.ts</code>')
    const deck = html(createElement(AgentDetailDeck, { initial: [], poll: false, now: NOW, agent: 'builder', fleet: ['builder'], turn: turnView('builder', [], null, [], G),
      stats: { sectionsDefined: 1, sectionsTotal: 10, fieldsKnown: 1, fieldsTotal: 10, tools: 0, budgetLeft: null } }))
    expect(deck).toContain('data-holo=')
    expect(deck).toContain('data-testid="agent-turn-card"')
    expect(deck).toContain('No turn yet')
  })
})

describe('the pages (spec 0062)', () => {
  it('/harness draws the loop lab from the 19 bundled graphs with loop control off', async () => {
    delete process.env.LOOP_ENGINE_API_URL
    const h = renderToStaticMarkup(await Harness())
    expect(h).toContain('data-testid="harness-loop-lab"')
    // Spec 0066: no orrery; the lab's graph picker lists all 19.
    expect(h).not.toContain('data-testid="harness-orrery"')
    expect(h.match(/<option value="[^"]+\.json"/g)).toHaveLength(19)
    expect(h).toMatch(/data-testid="harness-cooldown" data-state="off"/)
  })
  it('/agents/builder and /agents/reviewer show the turn card and the holo card with no database', async () => {
    for (const agent of ['builder', 'reviewer']) {
      const h = renderToStaticMarkup(await AgentPage({ params: Promise.resolve({ agent }), searchParams: Promise.resolve({}) }))
      expect(h).toContain('data-testid="agent-turn-card"')
      expect(h).toContain('data-holo=')
    }
  })
})

describe('makes nothing up (spec 0062)', () => {
  it('no random number, timer, SMIL or hex colour in the lab, the turn card or their maths', () => {
    const files = [...readdirSync('src/components/harness').map((f) => `src/components/harness/${f}`), 'src/lib/harness-visuals.ts', 'src/components/interactions/AgentInteractions.tsx']
    for (const f of files) {
      const s = readFileSync(f, 'utf8')
      // Spec 0068: but the topology's hopping tag, which steps on one interval (spec0068.test.ts checks its guards).
      const timed = f.endsWith('LoopTopologyGraph.tsx') ? s.replace('const id = setInterval(() => setHop((h) => (h + 1) % hops.length), HOP_MS)', '') : s
      expect(timed, f).not.toMatch(/Math\.random|setInterval|setTimeout|<animate|Date\.now\(\)/)
      expect(s, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
    const css = readFileSync('src/styles/app.css', 'utf8')
    const block = css.slice(css.indexOf('/* spec 0062: harness, agent detail'), css.indexOf('/* end spec 0062: harness, agent detail */'))
    expect(block.length).toBeGreaterThan(100)
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b|transition/)
  })
})
