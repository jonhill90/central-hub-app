// Spec 0062 (XR-STREAM): the interaction components replayed on events loop-engine really emitted. The rows come from
// tests/fixtures/recorded/loop-engine-runs.json, which scripts/record_loop_events.py records from real loop-engine runs
// (dry runs of six bundled graphs, one stopping on its sign-off ask, and two live-mode runs, a parent and its child,
// that exchange a message while both run and leave receipt facts): nothing in it is hand-written, and
// scripts/test_record_loop_events.py checks that loop-engine still emits it. Each component is fed the same
// normalizers the pages use (fromRuns, fromRunDetail, fromFacts) and must draw activity, never its idle state.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Fact, RunEvent, RunStep, RunSummary } from '@/lib/hub'
import { runMessage } from '@/lib/runs'
import {
  agentCursors, agentScenes, escalations, fromFacts, fromRunDetail, fromRuns, mergeActivity, milestones, nightShift, orbPaths, orgChart,
  proofTrailSteps, stepperStage, verbTags, verdictSorter, verifiedStamp, type HubActivityEvent,
} from '@/lib/hub-activity-stream'
import {
  ActivityStepper, AgentOrbLayer, AgentsAtWorkStrip, ChangedOvernightDigest, DefaultIfNoReplyCard, EdgeBundledRunGraph, EscalationBar, EvidenceWaffle,
  FleetList, HoloAgentCard, MilestoneTrack, NeighbourSpotlight, NightShiftGrid, OneScenePerAgent, ProofTrailPanel, SwarmPlume, TerminalAgentTree,
  VerbTagOverlay, VerdictSorter, VerifiedStamp, type OverlayNode,
} from '@/components/interactions'
import { AgentOrgChart } from '@/components/interactions/RunInteractions'
import { RunDetailActivityDeck, RunsActivityDeck } from '@/components/interactions/decks'

interface RawEvent { kind: string; node_id: string | null; step_index: number | null; created_at: string; body?: unknown }
interface Recording {
  about: string; commands: string[]; runs: RunSummary[]
  details: Record<string, { steps: RunStep[]; events: RawEvent[] }>
  runtime_facts: Fact[]
}
const REC: Recording = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'recorded', 'loop-engine-runs.json'), 'utf8'))
// GET /api/v1/runs/{runId}'s events: runs.ts's own reading of an agent_message body.
const events = (id: string): RunEvent[] => REC.details[id].events.map((e) => {
  const message = runMessage(e.kind, e.body)
  return { kind: e.kind, node_id: e.node_id, step_index: e.step_index, created_at: e.created_at, ...(message ? { message } : {}) }
})
const RUNS = REC.runs
const byId = (id: string) => RUNS.find((r) => r.run_id === id)!
const EVENTS: HubActivityEvent[] = mergeActivity(
  [...fromRuns(RUNS), ...RUNS.flatMap((run) => fromRunDetail({ run, steps: REC.details[run.run_id].steps, events: events(run.run_id) }))],
  fromFacts(REC.runtime_facts),
)
const ALL_TIMES = [...RUNS.map((r) => Date.parse(r.updated_at)), ...REC.runtime_facts.map((f) => Date.parse(f.recorded_at))]
const NOW = Math.max(...ALL_TIMES) + 60_000
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const live = (h: string) => expect(h).not.toContain('data-idle="true"')

describe('the recording is loop-engine\'s own (spec 0062)', () => {
  it('names the script and commands that made it, and holds every kind of activity the components draw', () => {
    expect(REC.about).toContain('scripts/record_loop_events.py')
    expect(REC.commands.some((c) => c.startsWith('loop-engine run graphs/pr-review-loop.json --dry-run'))).toBe(true)
    expect(RUNS).toHaveLength(8)
    expect(new Set(RUNS.map((r) => r.status))).toEqual(new Set(['DELIVERED', 'PAUSED_ASK']))
    const kinds = new Set(EVENTS.map((e) => e.kind))
    for (const k of ['run_completed', 'step_completed', 'verdict_recorded', 'paused_ask', 'agent_coordination', 'fact_asserted', 'fact_verified']) expect(kinds, k).toContain(k)
  })
})

describe('every XR component draws the recorded events, not its idle state (spec 0062)', () => {
  const subjects = [...new Set(REC.runtime_facts.map((f) => f.subject_id))]
  const nodes = new Map<string, OverlayNode>(subjects.map((id, i) => [id, { id, x: 80 + 120 * i, y: 100 + 20 * i, r: 10 }]))
  const ids = new Set(nodes.keys())

  it('XR-T01, T02, T05: verb tags, agent orbs, the cursor, the spotlight and the stepper on the fact graph', () => {
    const tags = verbTags(EVENTS, ids)
    expect(tags.length).toBeGreaterThan(0)
    expect(html(createElement('svg', null, createElement(VerbTagOverlay, { nodes, tags })))).toContain(`data-node="${tags[0].node}"`)
    expect(html(createElement('svg', null, createElement(AgentOrbLayer, { nodes, paths: orbPaths(EVENTS, ids) })))).toContain('data-orb="loop-engine"')
    expect(agentCursors(EVENTS).length).toBeGreaterThan(0)
    const focus = subjects[0]
    expect(html(createElement('svg', null, createElement(NeighbourSpotlight, { nodes, focus, near: new Set(subjects.slice(1)), width: 400, height: 300 })))).toContain(`data-spotlight="${focus}"`)
    expect(html(createElement(ActivityStepper, { stage: stepperStage(EVENTS[0].kind) }))).not.toContain('data-stage="idle"')
  })

  it('XR-T03, T04: the evidence waffle rings the facts an agent touched, and a receipt fact\'s proof trail is certified', () => {
    const w = html(createElement(EvidenceWaffle, { facts: REC.runtime_facts, events: EVENTS }))
    expect(w).toContain(`data-waffle-total="${REC.runtime_facts.length}"`)
    expect(w).toContain('touched')
    live(w)
    const fact = REC.runtime_facts[0]
    expect(proofTrailSteps(fact, EVENTS).verdict).toBe('certified')
    expect(html(createElement(ProofTrailPanel, { fact, events: EVENTS }))).toContain('data-proof-verdict="certified"')
  })

  it('XR-T06: a delivered run with its receipt is VERIFIED; the run still asking is not', () => {
    const run = byId('rec-pr-review')
    const mine = EVENTS.filter((e) => e.runId === run.run_id)
    expect(verifiedStamp(run, mine).state).toBe('VERIFIED')
    expect(html(createElement(VerifiedStamp, { run, events: mine }))).toContain('data-stamp="VERIFIED"')
    expect(verifiedStamp(byId('rec-plan-decompose'), EVENTS.filter((e) => e.runId === 'rec-plan-decompose')).state).not.toBe('VERIFIED')
  })

  it('XR-T07, T09: the night shift fills tiles with the runs; the milestones, the overnight digest and the ask that waits', () => {
    const shift = nightShift(EVENTS)
    expect(shift.taken).toBeGreaterThan(0)
    const ns = html(createElement(NightShiftGrid, { events: EVENTS, now: NOW }))
    expect(ns).toContain('data-night-shift="live"')
    expect(ns).toContain('data-slot="done"')
    expect(ns).toContain('data-slot="waiting"')  // plan-decompose-loop paused on its sign-off
    const asks = escalations(EVENTS)
    expect(asks.map((a) => a.runId)).toEqual(['rec-plan-decompose'])
    expect(html(createElement(DefaultIfNoReplyCard, { asks, now: NOW }))).toContain('data-ask="rec-plan-decompose"')
    expect(html(createElement(EscalationBar, { events: EVENTS, now: NOW }))).toContain('data-escalation="rec-plan-decompose" data-reason="paused_ask"')
    const counts = { facts: REC.runtime_facts.length, graphs: 19, runs: RUNS.length, claims: 0, handoffs: 0, verified: RUNS.filter((r) => r.receipt_sha256).length }
    expect(milestones(counts).some((m) => m.state === 'done')).toBe(true)
    expect(html(createElement(MilestoneTrack, { counts }))).toContain('data-milestone')
    const digest = html(createElement(ChangedOvernightDigest, { events: EVENTS, now: NOW }))
    expect(digest).not.toContain('Quiet overnight')
  })

  it('XR-T08 and the loop components: the agent tree, the verdict sorter, the run graph and the swarm', () => {
    live(html(createElement(TerminalAgentTree, { events: EVENTS })))
    const sorter = verdictSorter(EVENTS)
    expect(sorter.total).toBeGreaterThanOrEqual(10)
    expect(html(createElement(VerdictSorter, { events: EVENTS }))).toContain('PASS')
    live(html(createElement(VerdictSorter, { events: EVENTS })))
    expect(html(createElement(EdgeBundledRunGraph, { runs: RUNS }))).toContain('data-thread="rec-pr-review"')
    live(html(createElement(SwarmPlume, { events: EVENTS })))
  })

  it('XR-T10: one scene per agent, at work, the holo card and the fleet', () => {
    const scenes = agentScenes(EVENTS, [], NOW)
    expect(scenes.some((s) => s.active)).toBe(true)
    live(html(createElement(AgentsAtWorkStrip, { scenes })))
    live(html(createElement(OneScenePerAgent, { scenes, now: NOW })))
    expect(html(createElement(HoloAgentCard, { scene: scenes[0] }))).toContain(`data-holo="${scenes[0].agent}"`)
    expect(html(createElement(FleetList, { scenes, now: NOW }))).toContain('data-fleet=')
  })

  it('XR-H51, H52: the org chart joins the parent to its child and the message between them, and pulses the fresh edges', () => {
    const chart = orgChart(RUNS, EVENTS, NOW)
    expect(chart.edges.some((e) => e.kind === 'spawn' && e.runIds.includes('rec-helper'))).toBe(true)
    expect(chart.edges.some((e) => e.kind === 'message')).toBe(true)
    expect(chart.pulsing).toBeGreaterThan(0)
    const h = html(createElement(AgentOrgChart, { chart }))
    live(h)
    expect(orgChart(RUNS, EVENTS, null).pulsing).toBe(0)  // no clock, no pulse
  })

  it('the decks /runs and /runs/[runId] mount draw the recording on the server', () => {
    live(html(createElement(RunsActivityDeck, { initial: EVENTS, poll: false, now: NOW, runs: RUNS })))
    const helper = byId('rec-helper')
    const deck = html(createElement(RunDetailActivityDeck, { initial: EVENTS.filter((e) => e.runId === helper.run_id), poll: false, now: NOW, run: helper }))
    expect(deck).toContain('data-stamp="VERIFIED"')
  })
})
