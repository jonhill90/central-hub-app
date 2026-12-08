// Spec 0079: the last four Round-3 beat-sheet nits. /facts (XR-H02): the dock local graph's dotted ring line and the
// yellow active marker round the node whose proof trail is shown. /facts (XR-H12): the 3D stage's self-turn, a pure
// function of time that advances the yaw once the stage is idle. /facts (XR-H47): an agent message between runs is a
// message line of the live log, naming who it went to. /runs (XR-H49): both research graphs route a failed panel back to
// gather, and the route label counts each re-route a run recorded; the recording has none. Real data is loop-engine's
// own recording (tests/fixtures/recorded/loop-engine-runs.json) and the bundled graphs (src/lib/bundled-graphs.json).
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Fact, RunEvent, RunStep, RunSummary } from '@/lib/hub'
import { runMessage } from '@/lib/runs'
import { activeRoute, fromFacts, fromRunDetail, fromRuns, mergeActivity, searchFan, searchReroutes, type HubActivityEvent } from '@/lib/hub-activity-stream'
import { isAgentMessage, liveLog } from '@/lib/facts-beats'
import { ORBIT_IDLE_MS, ORBIT_YAW_PER_MS, autoSpinYaw } from '@/lib/facts-graph-3d'
import { dockGraph } from '@/lib/facts-xr-dock'
import { layoutFactsGraph } from '@/lib/facts-graph-layout'
import { FactsXrDock, LocalGraph } from '@/components/FactsXrDock'
import { LiveLog } from '@/components/FactsBeats'
import { SearchFanTrace } from '@/components/interactions/RunInteractions'

interface RawEvent { kind: string; node_id: string | null; step_index: number | null; created_at: string; body?: unknown }
interface Recording { runs: RunSummary[]; details: Record<string, { steps: RunStep[]; events: RawEvent[] }>; runtime_facts: Fact[] }
const REC: Recording = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'recorded', 'loop-engine-runs.json'), 'utf8'))
const runEvents = (id: string): RunEvent[] => REC.details[id].events.map((e) => {
  const message = runMessage(e.kind, e.body)
  return { kind: e.kind, node_id: e.node_id, step_index: e.step_index, created_at: e.created_at, ...(message ? { message } : {}) }
})
const eventsOf = (runs: RunSummary[], steps: (id: string) => RunStep[] = (id) => REC.details[id].steps): HubActivityEvent[] => mergeActivity(
  [...fromRuns(runs), ...runs.flatMap((run) => fromRunDetail({ run, steps: steps(run.run_id), events: runEvents(run.run_id) }))],
  fromFacts(REC.runtime_facts),
)
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const read = (f: string) => readFileSync(path.join(__dirname, '..', f), 'utf8')
const APP = read('src/styles/app.css')
const S79 = APP.split('\n').filter((l) => /\.xd-l-ring|\.xd-l-active|\.fb-msg/.test(l)).join('\n')
const LEAK = new RegExp(['/' + 'Users/', 'agent-' + 'notebook', '\\.' + 'gemini', 'ts' + '\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJon\\b'].join('|'))

describe('XR-H02: the dock local graph\'s dotted ring line and yellow active marker', () => {
  const facts = REC.runtime_facts
  const dg = dockGraph(layoutFactsGraph(facts))
  // The first node drawn with a neighbour: a local graph is drawn only round one.
  const focus = dg.nodes.find((n) => [...(dg.near.get(n.id) ?? [])].some((id) => !id.startsWith('lit:')))!.id
  it('draws both on the spotlit node\'s local graph in the dock, with its neighbours on the ring', () => {
    const dock = html(createElement(FactsXrDock, { graph: dg, facts, focus, source: 'selected', event: null, events: eventsOf(REC.runs), tree: null }))
    expect(dock).toContain('data-testid="facts-xr-local"')
    expect(dock).toContain('data-local-ring="true" data-local-active="true"')
    expect(dock).toMatch(/<ellipse cx="120" cy="36" rx="96" ry="27" class="xd-l-ring" data-testid="facts-xr-local-ring"><\/ellipse>/)
    expect(dock).toMatch(/<circle cx="120" cy="36" r="10.5" class="xd-l-active" data-testid="facts-xr-local-active"><\/circle>/)
    // The marker sits under the focus dot (drawn before it) and over the links and neighbours (drawn after them).
    expect(dock.indexOf('xd-l-active')).toBeGreaterThan(dock.lastIndexOf('xd-l-node'))
    expect(dock.indexOf('xd-l-active')).toBeLessThan(dock.indexOf('xd-l-focus'))
    // Each neighbour sits on the ring: (x - cx)² / 96² + (y - cy)² / 27² = 1.
    const g = html(createElement(LocalGraph, { focus: 'a', near: ['b', 'c', 'd', 'e', 'f'], name: (id) => id, touched: new Set<string>(), contra: new Set<string>() }))
    for (const [, x, y] of g.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="4.5"/g)) expect(((+x - 120) / 96) ** 2 + ((+y - 36) / 27) ** 2).toBeCloseTo(1, 5)
  })
  it('the ring is a dotted line and the marker is stroked in the theme\'s yellow (--warn), with no hex colour', () => {
    expect(APP).toContain('.xd-l-ring { fill: none; stroke: var(--muted); stroke-opacity: .6; stroke-width: 1; stroke-dasharray: 1 3; stroke-linecap: round; }')
    expect(APP).toContain('.xd-l-active { fill: none; stroke: var(--warn); stroke-width: 2; }')
    expect(S79).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    // No rule hides either.
    expect(APP).not.toMatch(/\.xd-l-(ring|active)[^{]*\{[^}]*display: none/)
  })
})

describe('XR-H12: the 3D stage\'s self-turn advances its yaw over time', () => {
  it('holds the yaw until the stage has been idle ORBIT_IDLE_MS, then turns it ORBIT_YAW_PER_MS a millisecond', () => {
    expect(autoSpinYaw(0.62, 16, ORBIT_IDLE_MS, 0, false)).toBe(0.62)
    expect(autoSpinYaw(0.62, 16, ORBIT_IDLE_MS + 1, 0, false)).toBeCloseTo(0.62 + 16 * ORBIT_YAW_PER_MS, 12)
    // An input resets the wait.
    expect(autoSpinYaw(0.62, 16, 10_000, 9_000, false)).toBe(0.62)
    // Motion reduced, or a drag held: no self-turn.
    expect(autoSpinYaw(0.62, 16, 10_000, 0, true)).toBe(0.62)
    expect(autoSpinYaw(0.62, 16, 10_000, 0, false, true)).toBe(0.62)
    expect(autoSpinYaw(0.62, -5, 10_000, 0, false)).toBe(0.62)
  })
  it('frame by frame, the yaw only grows, and by the time idle times the rate (a turn in about 105 s)', () => {
    let yaw = 0.62, last = 0
    const seen: number[] = []
    for (let now = 0; now <= 5000; now += 16) { yaw = autoSpinYaw(yaw, now - last, now, 0, false); last = now; seen.push(yaw) }
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1])
    const turned = seen.filter((v, i) => i * 16 > ORBIT_IDLE_MS).length * 16 * ORBIT_YAW_PER_MS
    expect(yaw - 0.62).toBeCloseTo(turned, 9)
    expect(yaw - 0.62).toBeGreaterThan(0.1)
    expect((Math.PI * 2) / ORBIT_YAW_PER_MS / 1000).toBeCloseTo(104.7, 1)
    // The real-data gate's 1.2 s wait sees the yaw move by more than its 0.001 rounding.
    expect(1200 * ORBIT_YAW_PER_MS).toBeGreaterThan(0.001)
  })
  it('the stage turns its camera with it and reports the yaw for the gate', () => {
    const stage = read('src/components/Graph3DStage.tsx')
    expect(stage).toContain('const spun = autoSpinYaw(c.yaw, dt, now, lastInput.current, p.reduced, !!drag.current)')
    expect(stage).toContain('if (spun !== c.yaw) { c.yaw = spun; moving = true }')
    expect(stage).toContain('camera: { yaw: Math.round(c.yaw * 1000) / 1000')
  })
})

describe('XR-H47: an agent message between runs is a message line of the live log', () => {
  // The two runs' own rows (their runtime facts, all newer, would fill the six lines).
  const pair = REC.runs.filter((r) => r.run_id === 'rec-lead' || r.run_id === 'rec-helper')
  const ev = mergeActivity([...fromRuns(pair), ...pair.flatMap((run) => fromRunDetail({ run, steps: REC.details[run.run_id].steps, events: runEvents(run.run_id) }))], [])
  it('reads the recorded agent_message once (the sender\'s side), its receiver as the peer; an acknowledgement is not one', () => {
    const msgs = ev.filter(isAgentMessage)
    expect(msgs.map((e) => /:(in|out):\d+$/.exec(e.id)![1]).sort()).toEqual(['in', 'out'])
    const lines = liveLog(ev, 6).filter((l) => l.message)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ message: true, terminal: false, tag: 'run rec-lead', peer: 'run rec-helper' })
    expect(lines[0].text).toContain('sent a handoff on review to run rec-helper')
    expect(liveLog(ev, 6).filter((l) => /acknowledged/.test(l.text))).toHaveLength(1)
  })
  it('draws it as a message line with its sender\'s tag and its receiver after the arrow, counted on the card', () => {
    const h = html(createElement(LiveLog, { events: ev }))
    expect(h).toContain('data-log-messages="1"')
    expect(h).toMatch(/<li class="fb-msg" data-log-line="message"><time [^>]*>04:12:51<\/time><span class="fb-role-tag" title="run rec-lead">RUN REC-LEAD<\/span><span class="fb-msg-to" title="run rec-helper">→ RUN REC-HELPER<\/span> <span class="fb-text"/)
    expect(APP).toContain('.fb-msg { border-left: 2px solid var(--info); padding-left: 6px; }')
    // Every other line is unchanged.
    expect(html(createElement(LiveLog, { events: [] }))).toContain('data-log-messages="0"')
  })
})

describe('XR-H49: a run that routes a failed panel back to gather is a re-route, counted on the route label', () => {
  const bundled = JSON.parse(read('src/lib/bundled-graphs.json')) as { graphs: { name: string; edges: { from: string; to: string; on: string | null; max_rounds?: number }[] }[] }
  it('both research graphs route a FAIL back to gather, at most twice', () => {
    for (const [name, panel] of [['deep-research-verify-loop.json', 'verify_panel'], ['research-synthesize-loop.json', 'cross_check']] as const) {
      const g = bundled.graphs.find((x) => x.name === name)!
      expect(g.edges).toContainEqual(expect.objectContaining({ from: panel, to: 'gather', on: 'FAIL', max_rounds: 2 }))
    }
  })
  const research = REC.runs.filter((r) => r.run_id === 'rec-deep-research')
  it('the recorded research run passed its panel: no re-route, and the label says none', () => {
    const ev = eventsOf(research)
    expect(searchReroutes(ev)).toBe(0)
    const h = html(createElement(SearchFanTrace, { events: ev }))
    expect(h).toContain('data-fan-reroutes="0"')
    expect(h).not.toContain('re-route')
  })
  it('a run whose panel failed and went back to gather: a second gather leaf, the front, and "↻ 1 re-route"', () => {
    const steps = REC.details['rec-deep-research'].steps
    const failed = steps.map((s) => (s.node_id === 'verify_panel' ? { ...s, verdict: 'FAIL' } : s))
    const gather = steps.find((s) => s.node_id === 'gather')!
    const again: RunStep = { ...gather, step_index: steps.length, round_num: 2, created_at: '2026-12-07T04:13:00.000000Z' }
    const ev = eventsOf(research, () => [...failed, again])
    expect(searchReroutes(ev)).toBe(1)
    const fan = searchFan(ev)
    expect(fan.filter((n) => n.depth === 1)).toHaveLength(1)
    expect(fan.filter((n) => n.depth === 2)).toHaveLength(2)
    expect(fan.find((n) => n.front)!.label).toBe(`step ${steps.length}`)
    expect(activeRoute(fan)).toMatchObject({ route: 1, hops: 2 })
    const h = html(createElement(SearchFanTrace, { events: ev }))
    expect(h).toContain('data-fan-reroutes="1"')
    expect(h).toContain('route 1 · depth 2 · 2 hops · ↻ 1 re-route')
  })
  it('spec 0074 no longer says no run re-routes', () => {
    const doc = read('../../docs/specs/0074-final-beat-sheet-visibility-real-telemetry-and-truthful-omissions.md')
    expect(doc).not.toContain('no run re-routes')
    expect(doc).toContain('FAIL → `gather`, up to two rounds')
  })
})

describe('spec 0079\'s beats name nothing private', () => {
  it('its sources hold no path, host, address or owner name', () => {
    for (const f of ['src/lib/facts-beats.ts', 'src/components/FactsBeats.tsx', 'src/components/FactsXrDock.tsx', 'src/lib/facts-graph-3d.ts', 'tests/spec0079-beats.test.ts']) {
      expect(read(f), f).not.toMatch(LEAK)
    }
  })
})
