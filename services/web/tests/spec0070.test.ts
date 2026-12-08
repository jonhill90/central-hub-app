// Spec 0070: the first screens, the program backlog told honestly, a phone's polish and the last XR items. /work's
// Program Backlog first (2 MiB read, Merged apart from Verified done, the active view by default) and its idle deck in
// one row; /'s Program Backlog card, uncut Systems × Agents line and a phone's wrapping overnight and milestone cards;
// /facts' folded filters on a phone, the dock's waffle lit live by replayed events (XR-T03) and the 3D nodes' idle drift
// (XR-HILL90-PATTERNS); /runs' idle deck folded under its top row; /agents' one "standing by"; /harness' honest brand
// legend (XR-MI6) and hopping tag clear of every label (XR-M42); and the real-data gate's new checks (XR-AGENTS-AT-WORK,
// DICT-RECONCILE). Real data is loop-engine's own recording (tests/fixtures/recorded/loop-engine-runs.json).
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Fact, RunEvent, RunStep, RunSummary, TrustGrade } from '@/lib/hub'
import { runMessage } from '@/lib/runs'
import { agentScenes, fromFacts, fromRunDetail, fromRuns, mergeActivity, type HubActivityEvent } from '@/lib/hub-activity-stream'
import {
  BACKLOG_MAX_BYTES, BACKLOG_MAX_TEXT, BACKLOG_VIEWS, DEFAULT_FILTER, NO_FILTER, backlogSummary, bucketOf, filterBacklog, parseBacklog, type BacklogRead,
} from '@/lib/backlog'
import { WAFFLE_SQUARES, dockGraph, waffleLive, waffleShares } from '@/lib/facts-xr-dock'
import { DRIFT_PERIODS_MS, driftAmplitude, idleDrift } from '@/lib/facts-graph-3d'
import { hopOrder, hopOverlaps, placeHop, placeLabels, topologyLayout } from '@/lib/loop-topology'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { systemsMapModel } from '@/lib/systems-map'
import { HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT } from '@/lib/workbench-catalog'
import { WorkBacklog } from '@/components/WorkBacklog'
import { BacklogSummaryCard } from '@/components/BacklogSummaryCard'
import { FactsXrDock } from '@/components/FactsXrDock'
import { LivingKnowledgeGraph } from '@/components/LivingKnowledgeGraph'
import { SystemsAgentsMap } from '@/components/SystemsAgentsMap'
import { OneScenePerAgent } from '@/components/interactions/AgentInteractions'
import { RunsActivityDeck, WorkActivityDeck } from '@/components/interactions/decks'
import { C4ArchitectureDiagram } from '@/components/harness/C4ArchitectureDiagram'
import { LoopTopologyGraph } from '@/components/harness/LoopTopologyGraph'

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
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')
const css = (f: string) => src(path.join('src', 'styles', f))
/** The spec 0070 block of app.css, from its header to the end of the file. */
const block0070 = () => { const app = css('app.css'); return app.slice(app.indexOf('/* Spec 0070: the first screens')) }
/** Private paths, hosts and names that must never appear; built in pieces so this file does not hold them either. */
const LEAK = new RegExp(['/' + 'Users/', 'agent-' + 'notebook', '\\.' + 'gemini', 'ts' + '\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJon\\b'].join('|'))

// --- /work: the program backlog ------------------------------------------------------------------------------------------

const item = (id: string, wave: string, status: string, extra: Record<string, unknown> = {}) => ({ id, title: `Item ${id}`, wave, status, repo: 'central-hub-app', owner_gated: false, depends_on: [], ...extra })
const BACKLOG = {
  updated_at: '2026-12-07T00:45:00Z',
  items: [
    item('W0-1', '0A', 'done'), item('W0-2', '0A', 'verified'), item('W1-1', '1', 'merged', { status_note: 'awaiting its real-data proof' }),
    item('W1-2', '1', 'todo'), item('W2-1', '2', 'in_progress'), item('W2-2', '2', 'blocked_owner', { owner_gated: true }),
    item('W2-3', '2', 'merged', { owner_gated: true }), item('W3-1', '3', 'review'),
  ],
}
const READ = parseBacklog(JSON.stringify(BACKLOG)) as Extract<BacklogRead, { connected: true }>

describe('/work: the Program Backlog told honestly and first on the page', () => {
  it('reads a file of up to 2 MiB (the live backlog is near 500 KiB)', () => {
    expect(BACKLOG_MAX_BYTES).toBe(2 * 1024 * 1024)
    expect(BACKLOG_MAX_TEXT).toBe('2 MiB')
    expect(src('src/lib/notebook.ts')).toContain('`the program backlog file is over ${BACKLOG_MAX_TEXT}`')
  })
  it('never counts merged as done: Verified done and Merged (awaiting proof) apart, the share from verified only', () => {
    expect(['done', 'verified', 'closed', 'merged', 'blocked_owner', 'todo'].map((s) => bucketOf(s))).toEqual(['done', 'done', 'done', 'merged', 'owner', 'open'])
    expect(bucketOf('merged', true)).toBe('merged')
    expect(backlogSummary(READ.items)).toEqual({ total: 8, done: 2, merged: 2, open: 3, owner: 1, active: 6, percent: 25 })
    expect(READ.waves.find((w) => w.id === '1')).toMatchObject({ total: 2, done: 0 })
  })
  it('opens on the active view, live work first: in progress, waiting on the owner, not started, then merged', () => {
    expect(DEFAULT_FILTER).toEqual({ ...NO_FILTER, bucket: 'active' })
    expect(filterBacklog(READ.items, DEFAULT_FILTER).map((i) => i.id)).toEqual(['W2-1', 'W3-1', 'W2-2', 'W1-2', 'W1-1', 'W2-3'])
    expect(filterBacklog(READ.items, { ...NO_FILTER, bucket: 'merged' }).map((i) => i.id)).toEqual(['W1-1', 'W2-3'])
    expect(filterBacklog(READ.items, { ...NO_FILTER, bucket: 'done' }).map((i) => i.id)).toEqual(['W0-1', 'W0-2'])
    expect(filterBacklog(READ.items, NO_FILTER)).toHaveLength(8)
    expect(BACKLOG_VIEWS.map((v) => v.label)).toEqual(['Active / Open', 'Waiting on owner', 'Merged (awaiting proof)', 'Verified done', 'All'])
  })
  it('draws the six counts, the one-click views with their counts and no verified-done row first', () => {
    const h = html(createElement(WorkBacklog, { read: READ }))
    expect(h).toContain('data-view="active"')
    for (const [k, v] of [['Total items', 8], ['Verified done', 2], ['Merged (awaiting proof)', 2], ['Open', 3], ['Waiting on owner', 1], ['Verified complete', '25%']]) expect(h).toContain(`<dt>${k}</dt><dd>${v}</dd>`)
    expect(h).not.toContain('Verified / Done')
    for (const [l, n] of [['Active / Open', 6], ['Waiting on owner', 1], ['Merged (awaiting proof)', 2], ['Verified done', 2], ['All', 8]]) expect(h).toContain(`>${l} <small>${n}</small></button>`)
    expect(h).toMatch(/role="radio" aria-checked="true" data-view="active"/)
    const rows = [...h.matchAll(/<tr class="b-(\w+)"/g)].map((m) => m[1])
    expect(rows).toEqual(['open', 'open', 'owner', 'open', 'merged', 'merged'])
    expect(h).toContain('class="pill bl-st b-merged" title="Merged (awaiting proof)">merged</span>')
  })
  it('puts the backlog right under the head, then the live coordination, then the board', () => {
    const page = src('src/app/work/page.tsx')
    const head = page.indexOf('className="wb-page-head"'), bl = page.indexOf('<WorkBacklog read={backlog} />')
    expect(head).toBeGreaterThan(-1)
    expect(bl).toBeGreaterThan(head)
    expect(bl).toBeLessThan(page.indexOf('<WorkActivityDeck'))
    expect(page.indexOf('<WorkActivityDeck')).toBeLessThan(page.indexOf('<WorkBoardClient'))
    expect(block0070()).toContain('.wb-page-head + .bl { margin-top: 8px; }')
  })
  it('the idle live coordination is one row, honest, with its live badge; the first task event opens it out', () => {
    const idle = html(createElement(WorkActivityDeck, { initial: [], poll: false, now: NOW }))
    expect(idle).toContain('data-deck="work" data-events="0" data-compact="true"')
    expect(idle).toContain('No claim, hand-off or move read yet')
    expect(idle).toContain('as read · 0 events')
    expect(idle).not.toContain('xr-grid-2')
    const task: HubActivityEvent = { ...EVENTS[0], id: 'task-1', kind: 'task_claimed', taskId: 'spec-0070', agent: 'builder', label: 'builder claimed spec-0070' }
    const live = html(createElement(WorkActivityDeck, { initial: [task], poll: false, now: NOW }))
    expect(live).not.toContain('data-compact')
    expect(live).toContain('xr-grid-2')
    expect(block0070()).toMatch(/\.xr-deck-compact \{ display: flex; align-items: center; flex-wrap: wrap;/)
  })
  it('wraps its view pills and its counts on a phone', () => {
    const b = block0070()
    expect(b).toContain('.bl-seg { display: flex; flex-wrap: wrap;')
    expect(b).toContain('.bl-kpis { grid-template-columns: repeat(6, minmax(0, 1fr)); }')
    expect(b).toMatch(/@media \(max-width: 640px\) \{[\s\S]*\.bl-kpis \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/)
  })
})

// --- /: the Command Center ------------------------------------------------------------------------------------------------

describe('/: the Program Backlog card, an uncut map line and a phone\'s wrapping cards', () => {
  it('shows Verified done of the total with its bar and the open counts, each linking to /work', () => {
    const h = html(createElement(BacklogSummaryCard, { read: READ }))
    expect(h).toContain('data-testid="home-backlog" data-connected="true" data-total="8" data-done="2"')
    expect(h).toContain('<strong>2</strong> / 8 verified done')
    expect(h).toContain('aria-label="2 of 8 verified done"><i style="width:25%"></i>')
    for (const t of ['<b>3</b> open', '<b>1</b> waiting on owner', '<b>2</b> merged, awaiting proof']) expect(h).toContain(t)
    expect((h.match(/href="\/work"/g) ?? []).length).toBe(4)
  })
  it('says why when the backlog cannot be read, and never invents a count', () => {
    const h = html(createElement(BacklogSummaryCard, { read: { connected: false, reason: 'the notebook has no program backlog file' } }))
    expect(h).toContain('data-connected="false"')
    expect(h).toContain('Not connected: the notebook has no program backlog file.')
    expect(h).not.toContain('verified done')
    expect(html(createElement(BacklogSummaryCard, { read: null }))).toContain('Not connected: the program backlog cannot be read.')
  })
  it('the page reads the backlog through the data client and draws the card under the first screen\'s grid', () => {
    expect(src('src/app/page.tsx')).toContain('settle(api.notebook.backlog())')
    const cc = src('src/components/CommandCenter.tsx')
    expect(cc.indexOf('<BacklogSummaryCard read={backlog} />')).toBeGreaterThan(cc.indexOf('map={{ model: map, stats: mapStats }} />'))
    expect(cc.indexOf('<BacklogSummaryCard read={backlog} />')).toBeLessThan(cc.indexOf('aria-label="Key numbers"'))
  })
  it('the Systems × Agents line wraps rather than cutting a word, and a phone gets a touch list of the systems', () => {
    const b = block0070()
    expect(b).toContain('.sam-why { white-space: normal; overflow: visible; text-overflow: clip;')
    expect(b).toContain('.sam-touch { display: none; }')
    expect(b).toMatch(/@media \(max-width: 640px\) \{[\s\S]*\.sam-touch \{ display: block; \}/)
    const model = systemsMapModel(BUNDLED_GRAPHS, { graphs: BUNDLED_GRAPHS.length, source: 'bundled', tools: HUB_MCP_TOOL_COUNT, facts: 858, notes: null })
    const h = html(createElement(SystemsAgentsMap, { model, events: [], now: NOW }))
    expect((h.match(/data-touch="/g) ?? []).length).toBe(model.systems.length)
    expect(h).toContain(`<strong>${model.agents.length} agents:</strong>`)
    expect(h).toContain('858 facts')
  })
  it('a phone\'s overnight counts and milestone track wrap inside their cards, never clipped or scrolled sideways', () => {
    const app = css('app.css'), b = block0070()
    // After spec 0068's phone block, so these win.
    expect(app.indexOf('/* Spec 0070: the first screens')).toBeGreaterThan(app.indexOf('/* Spec 0068 (XR-MILESTONE-OVERNIGHT)'))
    expect(b).toContain('.xr-ons-counts { flex-wrap: wrap; overflow-x: visible; }')
    expect(b).toContain('.cc-top .xr-milestones { overflow-x: visible; }')
    expect(b).toContain('.cc-top .xr-track { min-width: 0; grid-auto-flow: row; grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 8px; }')
    expect(b).toContain('.cc-top .xr-track li:nth-child(3n + 1)::before { display: none; }')
  })
})

// --- /facts: a phone's first screen, the live waffle and the idle drift -------------------------------------------------------

let n = 0
const fact = (subject: string, predicate: string, object: string, grade: TrustGrade): Fact => ({
  fact_id: `f-${++n}`, subject_id: subject, predicate, object_value: object, trust_grade: grade, source: 'notebook',
  valid_from: '2026-11-01T00:00:00Z', valid_to: null, recorded_at: '2026-11-01T00:00:00Z', superseded_at: null, superseded_by: null,
  evidence: { evidence_id: `ev-${n}`, source_kind: 'note', source_ref: `notes/${subject}.md`, content_sha256: 'b'.repeat(64), observed_at: '2026-11-01T00:00:00Z', notes: null },
} as Fact)
const GRAPH: Fact[] = [
  fact('project:hub', 'uses', 'system:db', 'measured_live'), fact('project:hub', 'uses', 'system:web', 'sourced'),
  fact('project:hub', 'owned_by', 'agent:builder', 'sourced'), fact('agent:builder', 'works_on', 'project:hub', 'inferred'),
  fact('system:web', 'runs_on', 'host:one', 'not_tested'),
]

describe('/facts on a phone: the filters fold so the stage and the dock reach the first screen', () => {
  it('draws one Filters button with the facts\' count before the pills, closed by default', () => {
    const h = html(createElement(LivingKnowledgeGraph, { facts: GRAPH, query: {} }))
    expect(h).toContain('data-testid="facts-filter-toggle" aria-expanded="false" aria-controls="lkg-pills"')
    // On the search's row, in the toolbar; the pills it folds follow the toolbar.
    expect(h).toMatch(/>Search the graph<\/span>[\s\S]*Filters · 5 facts<\/button>[\s\S]*<div class="lkg-pills" id="lkg-pills">/)
  })
  it('shows the pills on a desktop always and folds them on a phone until the button opens them', () => {
    const b = block0070()
    expect(b).toContain('.lkg-filter-toggle { display: none; }')
    expect(b).toMatch(/@media \(max-width: 640px\) \{[\s\S]*\.lkg-filter-toggle \{ display: inline-flex;[\s\S]*\.lkg-pills:not\(\.open\) \{ display: none; \}/)
    expect(src('src/components/LivingKnowledgeGraph.tsx')).toContain("className={`lkg-pills${filtersOpen ? ' open' : ''}`}")
  })
  it('puts the dock straight under a phone\'s shorter stage, the stage\'s legends after it', () => {
    const b = block0070()
    expect(b).toContain('.lkg-stage { height: 256px; }')
    expect(b).toContain('.fg-wrap.has-insp > .lkg-main { display: contents; }')
    expect(b).toContain('.fg-wrap.has-insp > .lkg-main > .lkg-stage, .fg-wrap.has-insp > .lkg-main > .graph-scroll { order: 1; }')
    expect(b).toContain('.fg-wrap.has-insp > .lkg-side { order: 2; }')
  })
})

describe('XR-T03: the dock\'s waffle lights live as events are replayed', () => {
  const RT = REC.runtime_facts
  const rtEvents = EVENTS.filter((e) => e.factId)
  it('lights nothing with no event, and never more squares than a grade has', () => {
    const w = waffleShares(GRAPH)
    expect(waffleLive(GRAPH, w, [])).toEqual({ total: 0, byGrade: { measured_live: 0, sourced: 0, inferred: 0, not_tested: 0 }, cells: Array(WAFFLE_SQUARES).fill(false) })
    const touch = waffleLive(GRAPH, w, [{ factId: null, nodeId: 'project:hub', target: null }])
    expect(touch.total).toBe(3)
    expect(touch.byGrade).toEqual({ measured_live: 1, sourced: 2, inferred: 0, not_tested: 0 })
    // A touched grade lights its own squares, from its first one; an untouched grade none.
    touch.cells.forEach((lit, i) => { if (lit) expect(['measured_live', 'sourced']).toContain(w.squares[i]) })
    expect(touch.cells.filter((x, i) => x && w.squares[i] === 'sourced')).toHaveLength(w.shares[1].squares)
  })
  it('counts up as the recorded run\'s events are replayed, one slice at a time', () => {
    expect(rtEvents.length).toBeGreaterThan(1)
    const w = waffleShares(RT)
    const lit = [0, Math.ceil(rtEvents.length / 2), rtEvents.length].map((k) => waffleLive(RT, w, rtEvents.slice(0, k)))
    expect(lit[0].total).toBe(0)
    expect(lit[1].total).toBeGreaterThan(0)
    expect(lit[2].total).toBeGreaterThan(lit[1].total)
    expect(lit[2].total).toBeLessThanOrEqual(RT.length)
    expect(lit[2].cells.filter(Boolean).length).toBeGreaterThanOrEqual(lit[1].cells.filter(Boolean).length)
  })
  it('the dock draws the lit squares and each grade\'s live count, and nothing lit before the first event', () => {
    const dock = (events: HubActivityEvent[]) => html(createElement(FactsXrDock, { graph: dockGraph({ nodes: [], edges: [] }), facts: RT, focus: null, source: 'none', event: null, events }))
    const before = dock([]), after = dock(rtEvents)
    expect(before).toContain('data-waffle-live="0"')
    expect(before).not.toContain(' live"')
    // Spec 0073 (XR-HI5): the touched-live number block is always there, at 0 and not lit before the first event.
    expect(before).toContain('<li class="live" data-block="live"><strong>0</strong><small>touched live')
    const total = waffleLive(RT, waffleShares(RT), rtEvents).total
    expect(after).toContain(`data-waffle-live="${total}"`)
    expect(after).toContain(`<strong>${total}</strong><small>touched live`)
    expect((after.match(/class="xr-cell g-[a-z_]+ live"/g) ?? []).length).toBeGreaterThan(0)
    expect(after).toMatch(/data-live-grade="measured_live"> \+\d+ live/)
    // Spec 0069's empty squares keep their class.
    expect((dock([]).match(/class="xr-cell empty"/g) ?? []).length).toBe(0)
  })
  it('the lit squares pulse, and hold still under reduced motion', () => {
    const b = block0070()
    expect(b).toContain('.xd-grid .xr-cell.live { box-shadow: 0 0 0 1.5px var(--info); animation: xd-live 1.8s ease-in-out infinite; }')
    expect(b).toContain('@media (prefers-reduced-motion: reduce) { .xd-grid .xr-cell.live { animation: none; } }')
    expect(b).toContain('html[data-motion="reduced"] .xd-grid .xr-cell.live { animation: none; }')
  })
})

describe('XR-HILL90-PATTERNS: each 3D node drifts round its place, and holds still under reduced motion', () => {
  const N = 6
  const L = { x: Float32Array.from([0, 10, 20, 30, 40, 50]), y: new Float32Array(N), z: new Float32Array(N) }
  const out = () => ({ x: new Float32Array(N), y: new Float32Array(N), z: new Float32Array(N) })
  it('copies the layout exactly at amplitude 0', () => {
    const o = out()
    idleDrift(L, N, 12345, 0, o)
    expect([...o.x]).toEqual([...L.x]); expect([...o.y]).toEqual([...L.y]); expect([...o.z]).toEqual([...L.z])
  })
  it('moves every node a little, within its reach on each axis, each out of phase with the next, the same at the same time', () => {
    const a = out(), b = out(), c = out()
    idleDrift(L, N, 2000, 3, a); idleDrift(L, N, 2000, 3, b); idleDrift(L, N, 4000, 3, c)
    expect([...a.x]).toEqual([...b.x])
    for (let i = 0; i < N; i++) {
      expect(Math.abs(a.x[i] - L.x[i])).toBeLessThanOrEqual(3.0001)
      expect(Math.abs(a.y[i])).toBeLessThanOrEqual(2.4001)
      expect(Math.abs(a.z[i])).toBeLessThanOrEqual(3.0001)
      expect(Math.hypot(a.x[i] - c.x[i], a.y[i] - c.y[i], a.z[i] - c.z[i])).toBeGreaterThan(0)
    }
    expect(new Set([...a.y].map((v) => v.toFixed(3))).size).toBe(N)
    expect(Math.min(...DRIFT_PERIODS_MS)).toBeGreaterThanOrEqual(7000)
    expect([driftAmplitude(10), driftAmplitude(200), driftAmplitude(5000)]).toEqual([0.6, 2.4, 4])
  })
  it('the stage draws, labels and picks the drifted places, keeps the layout\'s own, and drifts only with motion allowed', () => {
    const s = src('src/components/Graph3DStage.tsx')
    expect(s).toContain('const drifting = !p.reduced')
    expect(s).toContain('idleDrift(L, n, now, amp, D)')
    expect(s).toContain('placeLabels3D(graph.nodes, D, c, w, h,')
    expect(s).toContain('node.pos[i * 3] = D.x[i]')
    expect(s).toContain('const P = drawn.current && drawn.current.x.length === graph.nodes.length ? drawn.current : L')
    expect(s).toContain('kept.set(nd.id, [L.x[i], L.y[i], L.z[i]])')
    expect(s).toContain('hovered: hover.current, drift: Math.round(amp * 100) / 100, probe,')
  })
})

// --- /runs, /agents -------------------------------------------------------------------------------------------------------

describe('/runs: an idle deck folds its views under the top row', () => {
  it('keeps the radar, the org chart and the verdict sorter in the top row and folds the rest, each still drawn', () => {
    const h = html(createElement(RunsActivityDeck, { initial: [], poll: false, now: NOW, runs: [] }))
    expect(h).toContain('class="xr-deck runs-deck-idle"')
    expect(h).toContain('data-idle="true"')
    const top = h.indexOf('<div class="xr-org-row runs-top-row">'), fold = h.indexOf('<details class="runs-deck-more" data-testid="runs-deck-more">')
    expect(top).toBeGreaterThan(-1)
    expect(fold).toBeGreaterThan(h.indexOf('data-testid="runs-verdict-sorter"'))
    for (const part of ['aria-label="Owner escalation"', '>Night-shift grid</h2>', 'aria-label="Hand-off flow"']) expect(h.indexOf(part), part).toBeGreaterThan(fold)
    expect(h).toContain('all idle: no event read yet')
  })
  it('with events, nothing is folded and the layout is spec 0069\'s', () => {
    const h = html(createElement(RunsActivityDeck, { initial: EVENTS, poll: false, now: NOW, runs: REC.runs }))
    expect(h).not.toContain('runs-deck-more')
    expect(h).not.toContain('runs-deck-idle')
    expect(h).toContain('<div class="xr-org-row runs-top-row">')
  })
})

describe('/agents: an idle scene says "standing by" once', () => {
  it('drops the scene text that repeats the verb pill', () => {
    const scenes = agentScenes([], ['scout', 'builder'], NOW)
    const h = html(createElement(OneScenePerAgent, { scenes, now: NOW }))
    // Its visible text, tags stripped (the pill's data-verb attribute names the verb too).
    for (const scene of h.split('<article').slice(1)) expect((scene.replace(/<[^>]*>/g, ' ').match(/standing by/gi) ?? []).length).toBe(1)
    const busy = html(createElement(OneScenePerAgent, { scenes: agentScenes(EVENTS, [], NOW), now: NOW }))
    expect(busy).toMatch(/running a loop|judging a verdict|working the fact graph/)
  })
})

// --- /harness: XR-MI6 and XR-M42 -------------------------------------------------------------------------------------------

describe('XR-MI6: the C4 legend names its marks honestly', () => {
  it('says CC0/MIT brand marks and custom system icons, naming the ones drawn in-house', () => {
    const h = html(createElement(C4ArchitectureDiagram, { facts: { mcpTools: HUB_MCP_TOOL_COUNT, mcpAdminTools: HUB_MCP_ADMIN_TOOL_COUNT, loopGraphs: BUNDLED_GRAPHS.length } }))
    expect(h).toContain('CC0/MIT brand marks &amp; custom system icons')
    expect(h).toMatch(/\(([^)]*Keycloak[^)]*OpenBao[^)]*|[^)]*OpenBao[^)]*Keycloak[^)]*) drawn in-house\)/)
    expect(h).not.toContain('CC0 or MIT brand mark<')
  })
})

describe('XR-M42: the hopping tag never covers a label', () => {
  const t = topologyLayout([...BUNDLED_GRAPHS])
  const labels = placeLabels(t.nodes)
  const text = (id: string) => { const nd = t.nodes.find((x) => x.id === id)!; return `${nd.kind} · ${nd.label} · ${nd.degree} links` }
  it('at every stop (the default one first) covers no label, its own node\'s included, and stays on the stage', () => {
    const stops = hopOrder(t)
    expect(stops.length).toBeGreaterThan(1)
    for (const id of stops) {
      const nd = t.nodes.find((x) => x.id === id)!
      const p = placeHop(nd, text(id), labels, t.nodes)
      expect(hopOverlaps(p, t.nodes, labels), id).toEqual([])
      expect(p.rect.x >= 0 && p.rect.y >= 0 && p.rect.x + p.rect.w <= 1000 && p.rect.y + p.rect.h <= 720, id).toBe(true)
    }
  })
  it('never covers "researcher" or any agent\'s label, at any zoom the tag shrinks to', () => {
    const researcher = t.nodes.find((x) => x.label === 'researcher')
    expect(researcher).toBeTruthy()
    for (const s of [1, 1 / Math.sqrt(1.3), 1 / Math.sqrt(1.69)]) for (const id of hopOrder(t)) {
      const p = placeHop(t.nodes.find((x) => x.id === id)!, text(id), labels, t.nodes, s)
      expect(hopOverlaps(p, t.nodes, labels), `${id} at ${s}`).not.toContain(researcher!.id)
    }
  })
  it('the server draws the default stop where placeHop puts it, with its side and caret', () => {
    const h = html(createElement(LoopTopologyGraph, { graphs: [...BUNDLED_GRAPHS] }))
    const first = hopOrder(t)[0]
    const nd = t.nodes.find((x) => x.id === first)!
    const p = placeHop(nd, `${nd.kind} · ${nd.label} · ${nd.degree} links`, labels, t.nodes)
    expect(h).toContain(`data-topo-hop="${first}" data-hop-side="${p.below ? 'below' : 'above'}"`)
    expect(h).toContain(`transform="translate(${p.x} ${p.y}) scale(1)"`)
  })
})

// --- the real-data gate ------------------------------------------------------------------------------------------------------

describe('the real-data gate checks spec 0070 in Chromium', () => {
  const py = src('../../scripts/realdata_visual_harness.py'), mjs = src('../../scripts/realdata_playwright.mjs')
  it('photographs /agents after the recorded run and needs a working agent and a walking bot (XR-AGENTS-AT-WORK)', () => {
    expect(py).toContain('AGENTS_RUN = {"route": "/agents", "key": "/agents#recorded-run", "shot": "agents-recorded-run"}')
    expect(py).toContain('"routes": [RUN_DETAIL_ROUTE, AGENTS_RUN["route"]')
    expect(py).toContain('no walking bot after the recorded run')
    expect(mjs).toContain("walking: aw.querySelectorAll('.xr-bot.walking').length")
  })
  it('measures the dictionary cards\' smallest text and static fallbacks into metrics.json (DICT-RECONCILE)', () => {
    expect(py).toContain('DICT_MIN_FONT_PX = 11')
    expect(py).toContain('"dictionary_cards": {r["viewport"]: r.get("dictionary_cards") for r in results if r["route"] == "/dictionary"}')
    expect(mjs).toContain('min_card_font_px')
    expect(mjs).toContain('static_fallback_cards')
  })
  it('hovers /facts\' probe hub, checks the drift, the hopping tag\'s overlaps and the first screens, and gates on them', () => {
    expect(mjs).toContain('async function hoverProbe(page)')
    expect(mjs).toContain("r.screenshot_hover = r.screenshot.replace(/\\.png$/, '-hover.png')")
    expect(py).toContain('the 3D nodes do not drift')
    expect(py).toContain('covers {hop.get(\'overlaps\')} labels')
    expect(py).toContain('and metrics["spec0070_pass"]')
  })
})

describe('public-repo hygiene of every file spec 0070 touched', () => {
  it('names no private path, host, address or person', () => {
    for (const f of ['src/lib/backlog.ts', 'src/components/WorkBacklog.tsx', 'src/components/BacklogSummaryCard.tsx', 'src/app/work/page.tsx', 'src/app/page.tsx',
      'src/components/CommandCenter.tsx', 'src/components/SystemsAgentsMap.tsx', 'src/components/LivingKnowledgeGraph.tsx', 'src/components/FactsXrDock.tsx',
      'src/lib/facts-xr-dock.ts', 'src/lib/facts-graph-3d.ts', 'src/components/Graph3DStage.tsx', 'src/components/interactions/decks.tsx',
      'src/components/interactions/AgentInteractions.tsx', 'src/components/harness/C4ArchitectureDiagram.tsx', 'src/components/harness/LoopTopologyGraph.tsx',
      'src/lib/loop-topology.ts', 'src/styles/app.css', 'tests/spec0070.test.ts', '../../scripts/realdata_visual_harness.py', '../../scripts/realdata_playwright.mjs',
      '../../scripts/test_realdata_visual_harness.py', '../../docs/specs/0070-ux-overhaul-first-screen-backlog-mobile-polish-and-xr-closure.md']) {
      expect(LEAK.test(src(f)), f).toBe(false)
    }
  })
})
