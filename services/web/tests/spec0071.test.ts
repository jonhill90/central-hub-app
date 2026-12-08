// Spec 0071: / 's Default-if-no-reply ask card (XR-T09, XR-HI7) on every first screen and the elevated first screen
// (ROUTE-HOME); /agents' roster of ghost-node cards with bot heads and the agent cursor (ROUTE-AGENTS, XR-H26); and
// /agents/[agent]'s I1 stat sheet (XR-T10, XR-HI1) and sessions list (XR-M24), each lit by replaying loop-engine's
// recorded events (tests/fixtures/recorded), and idle, honestly, with none.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Fact, RunStep, RunSummary } from '@/lib/hub'
import { runMessage } from '@/lib/runs'
import { ASK_FALLBACK, escalations, fromFacts, fromRunDetail, fromRuns, mergeActivity, type HubActivityEvent } from '@/lib/hub-activity-stream'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { STARTER_BLUEPRINTS } from '@/lib/starter-blueprints'
import { turnView } from '@/lib/harness-visuals'
import {
  agentActivity, agentLoops, agentSessions, attributeToAgents, chipName, cursorTarget, graphAgents, i1Rows, liveSessions, nodeAgent, rosterCards, rosterState,
  runsOfAgent, SESSIONS_MAX, type SheetStats,
} from '@/lib/agent-roster'
import { roleOf } from '@/components/RolePictogram'
import { ASK_ALL_CLEAR, DefaultIfNoReplyCard, askDeadline, askLeft } from '@/components/interactions/HomeInteractions'
import { FleetCards, RosterGrid, SessionsList, StatSheetI1 } from '@/components/interactions/AgentRoster'
import { AgentDetailDeck, AgentsActivityDeck, HomeActivityDeck } from '@/components/interactions/decks'

interface RawEvent { kind: string; node_id: string | null; step_index: number | null; created_at: string; body?: unknown }
interface Recording { runs: RunSummary[]; details: Record<string, { steps: RunStep[]; events: RawEvent[] }>; runtime_facts: Fact[] }
const REC: Recording = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'recorded', 'loop-engine-runs.json'), 'utf8'))
const rawEvents = (id: string) => REC.details[id].events.map((e) => {
  const message = runMessage(e.kind, e.body)
  return { kind: e.kind, node_id: e.node_id, step_index: e.step_index, created_at: e.created_at, ...(message ? { message } : {}) }
})
const RUNS = REC.runs
const STEPS = Object.fromEntries(RUNS.map((r) => [r.run_id, REC.details[r.run_id].steps]))
const EVENTS: HubActivityEvent[] = mergeActivity(
  [...fromRuns(RUNS), ...RUNS.flatMap((run) => fromRunDetail({ run, steps: REC.details[run.run_id].steps, events: rawEvents(run.run_id) }))],
  fromFacts(REC.runtime_facts),
)
const NOW = Math.max(...RUNS.map((r) => Date.parse(r.updated_at)), ...REC.runtime_facts.map((f) => Date.parse(f.recorded_at))) + 60_000
const MAP = graphAgents(BUNDLED_GRAPHS)
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const css = (f: string) => readFileSync(path.join(__dirname, '..', 'src', 'styles', f), 'utf8')
const src = (f: string) => readFileSync(path.join(__dirname, '..', f), 'utf8')
/** The recording replayed oldest first, in `n` growing slices: what a live stream would have shown along the way. */
const slices = (n: number) => {
  const sorted = [...EVENTS].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  return Array.from({ length: n }, (_, i) => sorted.slice(0, Math.ceil(((i + 1) / n) * sorted.length)))
}
const SHEET: SheetStats = { skills: 3, tools: 4, loops: 6, loopsTotal: 19, ceilingKnown: 4, ceilingTotal: 5, approvalGates: 5, box: null, rules: [] }
const AGENT_STATS = { sectionsDefined: 5, sectionsTotal: 5, fieldsKnown: 26, fieldsTotal: 32, tools: 2, budgetLeft: null }

describe('/: the Default-if-no-reply ask card, I7 (XR-T09, XR-HI7)', () => {
  it('idles honestly with no ask: the all-clear, the default an ask would take and an empty 24h track', () => {
    const h = html(createElement(DefaultIfNoReplyCard, { asks: [], now: NOW }))
    expect(h).toContain(ASK_ALL_CLEAR)
    expect(ASK_ALL_CLEAR).toBe('All clear — no pending escalation; asks show their 24h default here.')
    expect(h).toContain('data-ask-state="idle"')
    expect(h).toContain('data-testid="ask-default-preview"')
    expect(h).toContain('xr-deadline ghost')
    expect(h).toContain(`No reply in 24h → <strong>${ASK_FALLBACK}</strong>`)
    for (const fake of ['data-ask="', 'Needs your call', 'hub-ask-pulse']) expect(h).not.toContain(fake)
    const closed = html(createElement(DefaultIfNoReplyCard, { asks: [], now: NOW, known: false }))
    expect(closed).toContain('data-ask-state="unknown"')
    expect(closed).not.toContain('All clear')
  })

  it('fires on the recorded paused ask: NEEDS YOUR CALL, who and where, the bar, "No reply by HH:MM UTC → default"', () => {
    const asks = escalations(EVENTS)
    expect(asks.map((a) => a.runId)).toEqual(['rec-plan-decompose'])
    const h = html(createElement(DefaultIfNoReplyCard, { asks, now: NOW }))
    expect(h).toContain('data-asks="1"')
    expect(h).toContain('data-ask-state="waiting"')
    expect(h).toContain('data-ask="rec-plan-decompose"')
    expect(h).toContain('Needs your call')
    expect(h).toContain('xr-ask-item hub-ask-pulse')
    expect(h).toMatch(/No reply by <strong>\d\d:\d\d UTC<\/strong> → <strong>stays paused/)
    expect(h).toContain('href="/runs/rec-plan-decompose"')
    // A day later the same ask is overdue, and says so.
    const late = html(createElement(DefaultIfNoReplyCard, { asks, now: NOW + 25 * 3_600_000 }))
    expect(late).toContain('data-ask-state="overdue"')
    expect(late).toContain('Past the deadline: ')
    expect(late).toContain('>overdue<')
  })

  it('works out the deadline and the time left from the wait, and keeps a phone to `max` asks', () => {
    const now = Date.parse('2026-12-07T12:00:00Z')
    expect(askDeadline(now, 2 * 3_600_000, 24 * 3_600_000)).toBe('10:00')
    expect(askLeft(2 * 3_600_000, 24 * 3_600_000)).toBe('22h left')
    expect(askLeft(24 * 3_600_000 - 5 * 60_000, 24 * 3_600_000)).toBe('5m left')
    expect(askLeft(25 * 3_600_000, 24 * 3_600_000)).toBe('overdue')
    const one = escalations(EVENTS)[0]
    const many = [0, 1, 2, 3].map((i) => ({ ...one, runId: `r${i}` }))
    const h = html(createElement(DefaultIfNoReplyCard, { asks: many, now: NOW, max: 2 }))
    expect(h.match(/data-ask="r/g)).toHaveLength(2)
    expect(h).toContain('2 more waiting')
  })

  it('reacts to the live stream: the home deck\'s ask card goes from all clear to the ask as the recording replays', () => {
    const states = slices(6).map((evs) => /data-testid="home-default-if-no-reply"><section[^>]*data-asks="(\d+)"/.exec(
      html(createElement(HomeActivityDeck, { initial: evs, poll: false, now: NOW, facts: 858, graphs: 19, map: undefined, lead: createElement('div') })))![1])
    expect(states[0]).toBe('0')
    expect(states[states.length - 1]).toBe('1')
  })

  it('a phone puts the asks first, then the overnight strip and the milestone track; each first-screen card is raised in its tone', () => {
    const app = css('app.css')
    // Spec 0073's own phone block follows (it puts the night shift before the map); this is 0071's.
    const phone = app.slice(app.indexOf('/* spec 0071: / (ROUTE-HOME'), app.indexOf('/* spec 0073: / (ROUTE-HOME'))
    expect(phone).toMatch(/\.cc-top \{ grid-template-areas: "ask" "ov" "ms" "hero" "ns"; \}/)
    // The 0071 block follows spec 0068's own phone block, so it wins.
    expect(app.lastIndexOf('"ask" "ov" "ms" "hero" "ns"')).toBeGreaterThan(app.indexOf('grid-template-areas: "ov" "ms" "hero" "ns" "ask"'))
    for (const [sel, tone] of [['.cc-top-ns > .xr-card', 'var(--cat-3)'], ['.cc-top-ask > .xr-card', 'var(--warn)'], ['.cc-top-ask > .xr-card.xr-ask', 'var(--danger)'], ['.cc-top-ms > .xr-card', 'var(--info)']]) {
      expect(app).toContain(`${sel} { --tone: ${tone}; }`)
    }
    expect(app).toMatch(/\.cc-top > div > \.xr-card, \.cc-top > div > \.sam, \.cc-backlog \{ --tone: var\(--cat-1\);[^}]*border-top: 3px solid var\(--tone\)/)
    expect(app).toMatch(/\.cc-head \{[^}]*radial-gradient/)
  })
})

describe('the graph runs, attributed to the agent each node runs as (ROUTE-AGENTS, XR-H26)', () => {
  it('maps each graph\'s nodes to their agents, and a loop event at such a node to that agent', () => {
    expect(nodeAgent(MAP, 'pr-review-loop/v1', 'build')).toBe('builder')
    expect(nodeAgent(MAP, 'pr-review-loop/v1', 'code_review')).toBe('reviewer')
    expect(nodeAgent(MAP, 'pr-review-loop/v1', 'gate')).toBeNull()
    expect(agentLoops(MAP, 'builder').loops).toEqual(expect.arrayContaining(['pr-review-loop', 'supervised-lane-loop', 'hook-loop']))
    const at = attributeToAgents(EVENTS, MAP)
    expect(at).toHaveLength(EVENTS.length)
    expect(at.find((e) => e.runId === 'rec-pr-review' && e.nodeId === 'build' && e.kind === 'step_completed')?.agent).toBe('builder')
    // A step at a node no agent runs as, and the run-level rows, keep their graph.
    expect(at.find((e) => e.runId === 'rec-pr-review' && e.nodeId === 'gate' && e.kind === 'step_completed')?.agent).toBe('pr-review-loop/v1')
    expect(at.filter((e) => e.source === 'loop.runs').every((e) => e.agent.includes('/v'))).toBe(true)
  })

  it('finds the runs an agent took part in, and its events (its steps and those runs\' own rows)', () => {
    expect([...runsOfAgent(EVENTS, 'builder', MAP)].sort()).toEqual(['rec-pr-review', 'rec-supervised-lane'])
    expect(runsOfAgent(EVENTS, 'reviewer', MAP).has('rec-pr-review')).toBe(true)
    expect(runsOfAgent([], 'builder', MAP).size).toBe(0)
    const mine = agentActivity(EVENTS, 'builder', MAP)
    expect(mine.some((e) => e.source === 'loop.runs' && e.runId === 'rec-pr-review')).toBe(true)
    expect(mine.some((e) => e.runId === 'rec-deep-research')).toBe(false)
  })
})

describe('/agents: the roster of ghost-node cards (ROUTE-AGENTS, XR-H26)', () => {
  const sheets = [
    { id: 'builder', name: 'Builder', purpose: 'Writes code', model: null, skills: ['build'], tools: ['git', 'node'] },
    { id: 'reviewer', name: 'Reviewer', purpose: 'Judges a change', model: 'local-model', skills: [], tools: ['git'] },
  ]
  const cards = rosterCards({ sheets, workbench: [], blueprints: STARTER_BLUEPRINTS, map: MAP, roleOf })

  it('lists each sheet, then each starter blueprint no agent has taken as a ghost node, each with its own page', () => {
    expect(cards.map((c) => `${c.kind}:${c.id}`)).toEqual(['sheet:builder', 'sheet:reviewer', 'blueprint:planner', 'blueprint:researcher', 'blueprint:synthesizer', 'blueprint:operator'])
    expect(cards[0]).toMatchObject({ role: 'builder', href: '/agents/builder', handle: '@builder', tools: ['git', 'node'] })
    expect(cards[0].loops).toBe(agentLoops(MAP, 'builder').loops.length)
    expect(cards.find((c) => c.id === 'planner')).toMatchObject({ kind: 'blueprint', href: '/agents?new=1' })
    // A workbench agent takes its sheet's place, and its page, with its own model and box.
    const wb = rosterCards({ sheets, workbench: [{ agent_id: 'builder', display_name: 'Builder', handle: '@builder', role: 'builder', primary_model: 'm1', box_runtime: 'docker', box_target: 'c1', skills: [], tools: [] }],
      blueprints: [], map: MAP, roleOf })
    expect(wb.map((c) => `${c.kind}:${c.id}`)).toEqual(['workbench:builder', 'sheet:reviewer'])
    expect(wb[0]).toMatchObject({ model: 'm1', box: 'docker/c1', href: '/agents/builder', purpose: 'Writes code' })
    expect(chipName('name: git, version: unknown')).toBe('git')
    expect(chipName('ref: small-pull-request, equipped: true')).toBe('small-pull-request')
    expect(chipName('unknown')).toBeNull()
  })

  it('idles honestly: every card asleep or a ghost, the cursor parked, no session', () => {
    const h = html(createElement(AgentsActivityDeck, { initial: [], poll: false, now: NOW, agents: ['builder', 'reviewer'], roster: { cards, map: MAP } }))
    expect(h).toContain('data-testid="agents-roster"')
    expect(h).toContain('data-cards="6"')
    expect(h).toContain('data-working="0"')
    expect(h).toContain('data-cursor="parked"')
    expect(h).toContain('data-cursor-state="parked"')
    expect(h.match(/data-state="ghost"/g)).toHaveLength(4)
    expect(h.match(/data-state="asleep"/g)).toHaveLength(2)
    expect(h).not.toMatch(/data-sessions="[1-9]/)
    // Each card: its role picture, its bot head, its chips and its jump.
    const grid = h.slice(h.indexOf('class="ar-grid"'), h.indexOf('xr-atwork-card'))
    expect(grid.match(/class="role-pic/g)).toHaveLength(6)
    expect(grid.match(/class="xr-bothead"/g)).toHaveLength(6)
    expect(grid.match(/class="ar-open"/g)).toHaveLength(6)
    expect(grid.match(/class="ar-chip"/g)).toHaveLength(30)
    // The roster leads the deck, before the agents-at-work strip.
    expect(h.indexOf('data-testid="agents-roster"')).toBeLessThan(h.indexOf('xr-atwork-card'))
  })

  it('wakes on the recorded run: builder and reviewer work, count their sessions and the cursor lands on one', () => {
    const h = html(createElement(AgentsActivityDeck, { initial: EVENTS, poll: false, now: NOW, agents: ['builder', 'reviewer'], roster: { cards, map: MAP } }))
    expect(h).toMatch(/data-roster="builder" data-state="working" data-kind="sheet" data-sessions="2"/)
    expect(h).toMatch(/data-roster="reviewer" data-state="working"/)
    expect(h).toMatch(/data-cursor="(builder|reviewer|planner|researcher|synthesizer)"/)
    expect(h).toContain('data-cursor-state="landed"')
    expect(h).toContain('ar-aura hub-beacon')
    // The planner and researcher blueprints ran in the recording too: a ghost wakes when its node runs.
    expect(h).toMatch(/data-roster="planner" data-state="working" data-kind="blueprint"/)
    // Replayed in slices, the working count never falls and ends above 0.
    const working = slices(5).map((evs) => Number(/data-testid="agents-roster"[^>]*data-working="(\d+)"/.exec(
      html(createElement(AgentsActivityDeck, { initial: evs, poll: false, now: NOW, agents: [], roster: { cards, map: MAP } })))![1]))
    expect(working[working.length - 1]).toBeGreaterThan(0)
    for (let i = 1; i < working.length; i++) expect(working[i]).toBeGreaterThanOrEqual(working[i - 1])
  })

  it('states and the cursor: a blueprint idle is a ghost, an escalation waits, the freshest active scene takes the cursor', () => {
    expect(rosterState({ kind: 'blueprint' }, null)).toBe('ghost')
    expect(rosterState({ kind: 'sheet' }, { active: false, scene: 'idle' })).toBe('asleep')
    expect(rosterState({ kind: 'sheet' }, { active: true, scene: 'escalation' })).toBe('waiting')
    expect(rosterState({ kind: 'blueprint' }, { active: true, scene: 'run' })).toBe('working')
    const scene = (agent: string, at: string, active = true) => ({ agent, at, active, scene: 'run' as const, verb: 'running' as const, what: '', count: 1, peer: null, href: null })
    expect(cursorTarget([scene('a', '2026-01-01'), scene('b', '2026-01-02')], ['a', 'b'])?.agent).toBe('b')
    expect(cursorTarget([scene('a', '2026-01-01', false)], ['a'])).toBeNull()
    expect(cursorTarget([scene('a', '2026-01-03')], ['b'])).toBeNull()
  })

  it('draws no label that can be cut: names, chips and activity wrap instead of clipping', () => {
    const motion = css('motion.css')
    for (const sel of ['.ar-id h3', '.ar-handle', '.ar-purpose', '.ar-chip', '.ar-what', '.ar-kind']) {
      const i = motion.indexOf(`${sel} {`)
      expect(i, sel).toBeGreaterThan(-1)
      const rule = motion.slice(i, motion.indexOf('}', i))
      expect(rule, sel).toContain('overflow-wrap: anywhere')
      expect(rule, sel).not.toMatch(/text-overflow: ellipsis|white-space: nowrap/)
    }
    expect(motion).toMatch(/\.ar-chips \{[^}]*flex-wrap: wrap/)
    const h = html(createElement(RosterGrid, { cards: [], scenes: [], sessions: {}, cursor: null }))
    expect(h).toContain('data-idle="true"')
  })

  it('the page builds the roster from the sheets, the workbench and the blueprints, and hands the deck the graph map', () => {
    const page = src('src/app/agents/page.tsx')
    expect(page).toContain('rosterCards({')
    expect(page).toContain('blueprints: STARTER_BLUEPRINTS')
    expect(page).toContain('roster={{ cards, map }}')
  })
})

describe('/agents/[agent]: I1\'s stat sheet (XR-T10, XR-HI1)', () => {
  it('six rows, each a heading over its meaning and 20 squares; the runs row says "no runs yet" with no square lit when idle', () => {
    const rows = i1Rows(SHEET, [], 'builder', MAP)
    expect(rows.map((r) => r.key)).toEqual(['skills', 'tools', 'loops', 'ceiling', 'box', 'runs'])
    expect(rows.every((r) => r.meaning.length > 10 && !r.lit)).toBe(true)
    expect(rows.find((r) => r.key === 'runs')).toMatchObject({ known: false, value: 'no runs yet', filled: 0 })
    expect(rows.find((r) => r.key === 'box')).toMatchObject({ known: false, value: 'no box', filled: 0 })
    expect(rows.find((r) => r.key === 'loops')).toMatchObject({ known: true, value: '6/19', filled: 6 })
    expect(i1Rows(SHEET, [], 'builder', MAP, false).find((r) => r.key === 'runs')).toMatchObject({ known: false, value: 'Unavailable' })
    expect(i1Rows({ ...SHEET, box: 'docker/c1' }, [], 'builder', MAP).find((r) => r.key === 'box')).toMatchObject({ known: true, filled: 20, value: 'docker/c1' })
  })

  it('a recorded-event replay lights the loops and runs rows: builder\'s two runs, both delivered with a receipt', () => {
    const rows = i1Rows(SHEET, EVENTS, 'builder', MAP)
    expect(rows.find((r) => r.key === 'runs')).toMatchObject({ known: true, value: '2/2', filled: 20, lit: true })
    expect(rows.find((r) => r.key === 'loops')?.lit).toBe(true)
    // Slice by slice the runs row leaves idle once builder's first step settles, and never goes back.
    const runs = [[], ...slices(8)].map((evs) => i1Rows(SHEET, evs, 'builder', MAP).find((r) => r.key === 'runs')!)
    expect(runs[0].known).toBe(false)
    const first = runs.findIndex((r) => r.known)
    expect(first).toBeGreaterThan(0)
    for (const r of runs.slice(first)) expect(r.lit).toBe(true)
    // An agent the recording never ran stays idle.
    expect(i1Rows(SHEET, EVENTS, 'operator', MAP).some((r) => r.lit)).toBe(false)
  })

  it('draws I1: the heading, the one-line meaning, the rules, then the rows between two rules, filling row by row', () => {
    const rows = i1Rows(SHEET, EVENTS, 'builder', MAP)
    const h = html(createElement(StatSheetI1, { name: 'Builder', meaning: 'Writes code and docs for one pull request', rules: ['Sandbox: workspace-write', '5 actions need a person first'], rows }))
    expect(h).toContain('data-testid="agent-stat-sheet"')
    expect(h).toContain('<h2 id="i1-title">Stat sheet · Builder</h2>')
    expect(h).toContain('<p class="i1-meaning">Writes code and docs for one pull request</p>')
    expect(h.match(/<li>/g)).toHaveLength(2)
    expect(h.match(/class="i1-row[ "]/g)).toHaveLength(6)
    expect(h.match(/<dt><b>[A-Z][a-z]+<\/b><small>/g)).toHaveLength(6)
    expect(h.match(/<i[ >]/g)).toHaveLength(120)
    expect(h).toContain('data-stat="runs" data-filled="20" data-known="true" data-lit="true"')
    expect(h).toContain('data-lit-rows="2"')
    expect(h).toContain('style="--r:5"')
    expect(html(createElement(StatSheetI1, { name: 'X', meaning: 'm', rules: [], rows }))).toContain('No rule stated')
    const motion = css('motion.css')
    expect(motion).toMatch(/\.i1-rows \{[^}]*border-top: 2px solid var\(--text\); border-bottom: 2px solid var\(--text\)/)
    expect(motion).toMatch(/\.i1-seg\.fill i\.on \{ animation: hub-count-up [^;]*; animation-delay: calc\(var\(--r, 0\) \* 160ms \+ var\(--i, 0\) \* 30ms\)/)
    expect(motion).toMatch(/\.i1-row\.lit \.i1-seg\.fill i\.on \{ animation: hub-count-up [^,]*, hub-beacon /)
  })
})

describe('/agents/[agent]: the sessions list, the fleet and the cursor (XR-M24, XR-H26)', () => {
  it('maps the recorded loop_runs and their steps to the runs where a node that runs as the agent settled', () => {
    const b = agentSessions('builder', RUNS, STEPS, MAP)
    expect(b.map((s) => s.runId).sort()).toEqual(['rec-pr-review', 'rec-supervised-lane'])
    expect(b.find((s) => s.runId === 'rec-pr-review')).toMatchObject({ node: 'build', status: 'DELIVERED', verified: true, verdict: null, href: '/runs/rec-pr-review' })
    const r = agentSessions('reviewer', RUNS, STEPS, MAP).find((s) => s.runId === 'rec-pr-review')!
    expect(['acceptance', 'code_review']).toContain(r.node)
    expect(r.verdict).toBe('PASS')
    // A run whose steps were not read is no session; nor is a graph that never reached the agent.
    expect(agentSessions('builder', RUNS, {}, MAP)).toEqual([])
    expect(agentSessions('operator', RUNS, STEPS, MAP)).toEqual([])
    expect(agentSessions('reviewer', RUNS, STEPS, MAP, 2)).toHaveLength(2)
    expect(SESSIONS_MAX).toBe(8)
  })

  it('brings the sessions up to the live events: a new run reaching its node is added, and a run\'s status follows loop.runs', () => {
    expect(liveSessions([], [], 'builder', MAP)).toEqual([])
    const live = liveSessions([], EVENTS, 'builder', MAP)
    expect(live.map((s) => s.runId).sort()).toEqual(['rec-pr-review', 'rec-supervised-lane'])
    expect(live.find((s) => s.runId === 'rec-pr-review')).toMatchObject({ status: 'DELIVERED', verified: true, node: 'build' })
    const base = agentSessions('builder', RUNS, STEPS, MAP).map((s) => ({ ...s, status: 'RUNNING', verified: false }))
    expect(liveSessions(base, EVENTS, 'builder', MAP).every((s) => s.status === 'DELIVERED' && s.verified)).toBe(true)
  })

  it('draws each session with its status, node, verdict badge and link; with none, the reason', () => {
    const h = html(createElement(SessionsList, { sessions: agentSessions('reviewer', RUNS, STEPS, MAP), note: 'n', now: NOW }))
    expect(h).toContain('data-testid="agent-sessions"')
    expect(h).toContain('data-session="rec-pr-review" data-status="DELIVERED"')
    expect(h).toContain('href="/runs/rec-pr-review"')
    expect(h).toContain('class="pill run run-DELIVERED"')
    expect(h).toContain('data-verdict="PASS"')
    expect(h).toContain('>receipt<')
    expect(html(createElement(SessionsList, { sessions: agentSessions('builder', RUNS, STEPS, MAP), note: 'n' }))).toContain('data-verdict="none">no verdict<')
    const idle = html(createElement(SessionsList, { sessions: [], note: 'No session yet: no run of its 6 loops is recorded.' }))
    expect(idle).toContain('data-sessions="0"')
    expect(idle).toContain('data-idle="true">No session yet: no run of its 6 loops is recorded.')
  })

  it('the deck idles honestly, then on the recording lights its sheet, lists its sessions, wakes the fleet and lands the cursor', () => {
    const props = { poll: false, now: NOW, agent: 'builder', fleet: ['builder', 'reviewer'], stats: AGENT_STATS, map: MAP,
      sheet: { name: 'Builder', meaning: 'Writes code', rules: ['Sandbox: workspace-write'], stats: SHEET, runsKnown: true },
      sessions: { rows: [], note: 'No session yet: no run of its loops is recorded.' } }
    const idle = html(createElement(AgentDetailDeck, { ...props, initial: [] }))
    expect(idle).toContain('data-lit-rows="0"')
    expect(idle).toContain('no runs yet')
    expect(idle).toContain('data-sessions="0"')
    expect(idle).toContain('data-testid="agent-fleet" data-cursor="parked"')
    expect(idle).toContain('cursor parked · no agent acting')
    expect(idle).not.toContain('data-awake="true"')
    const turn = turnView('builder', RUNS, RUNS.find((r) => r.run_id === 'rec-pr-review')!, STEPS['rec-pr-review'], BUNDLED_GRAPHS)
    const on = html(createElement(AgentDetailDeck, { ...props, initial: EVENTS, turn }))
    expect(on).toContain('data-lit-rows="2"')
    expect(on).toContain('data-stat="runs" data-filled="20" data-known="true" data-lit="true"')
    expect(on).toContain('data-session="rec-pr-review"')
    expect(on).toContain('data-fleet="builder" data-awake="true"')
    expect(on).toMatch(/data-testid="agent-fleet" data-cursor="(builder|reviewer)"/)
    expect(on).toContain('data-cursor-state="landed"')
    expect(on).toContain('data-testid="agent-turn-card"')
    expect(on).toContain('data-turn="rec-pr-review:')
    // The holo card says what builder did, from its own attributed steps.
    expect(on).toContain('data-holo="builder"')
    expect(on.indexOf('data-testid="agent-stat-sheet"')).toBeLessThan(on.indexOf('data-testid="agent-turn-card"'))
  })

  it('the fleet cards: bot heads, sessions, the agent itself marked', () => {
    const h = html(createElement(FleetCards, { scenes: [], sessions: {}, cursor: null, self: 'builder' }))
    expect(h).toContain('No agent in the fleet yet.')
    const page = src('src/app/agents/[agent]/page.tsx')
    expect(page).toContain('turnRuns(agent.id, listed, BUNDLED_GRAPHS, SESSIONS_MAX)')
    expect(page).toContain('agentSessions(agent.id, candidates, steps, map)')
    expect(page).toContain('sessions={{ rows, note: sessionsNote }} map={map}')
  })
})

describe('the real-data gate (spec 0071)', () => {
  it('photographs /agents/builder after the seeded run, and reads only counts and flags', () => {
    const py = readFileSync(path.join(__dirname, '..', '..', '..', 'scripts', 'realdata_visual_harness.py'), 'utf8')
    expect(py).toContain('AGENT_SHEET_RUN = {"route": "/agents/builder", "key": "/agents/builder#recorded-run", "shot": "agents-builder-recorded-run"}')
    expect(py).toContain('def evaluate_spec0071(')
    expect(py).toContain('and metrics["spec0070_pass"] and metrics["spec0071_pass"]')
    const js = readFileSync(path.join(__dirname, '..', '..', '..', 'scripts', 'realdata_playwright.mjs'), 'utf8')
    const fn = js.slice(js.indexOf('function read0071('), js.indexOf('/** Spec 0070 (XR-HILL90-PATTERNS)'))
    expect(fn).toContain("has_seed: !!seed && items.some((i) => i.getAttribute('data-session') === seed)")
    // No id, name or label is returned: getAttribute('data-session' | 'data-roster' | 'data-fleet') only ever compared.
    expect(fn).not.toMatch(/:\s*[a-z.]*getAttribute\('data-(session|roster|fleet|cursor-on)'\)\s*[,}]/)
    expect(fn).not.toMatch(/textContent(?!\.trim\(\))/)
  })
})
