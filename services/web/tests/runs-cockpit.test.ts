import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { graphTopology, type GraphTopology } from '@/lib/loop-control'
import { graphFileFor, inspectNode, layoutGraph, nodeMarks, runOfGraph, stepsAt, touchingEdges } from '@/lib/graph-layout'
import type { RunSummary } from '@/lib/hub'
import { RunsCockpit } from '@/components/RunsCockpit'
import { GraphTopologySvg } from '@/components/GraphTopologySvg'
import { timeline } from '@/components/RunDetailCockpit'
import { DSN, mockLoop } from './runs-fixture'

// Spec 0029: the /runs views and the run page's cockpit. A loopback mock of loop-engine answers GET /graphs and
// GET /graphs/<name> from the app's own copy of the starter graphs.
const jar = vi.hoisted(() => ({ value: undefined as string | undefined, reads: 0 }))
vi.mock('next/headers', () => ({
  cookies: async () => { jar.reads++; return { get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) } },
}))
const { default: Runs } = await import('@/app/runs/page')
const { default: Run } = await import('@/app/runs/[runId]/page')

const read = (n: string) => JSON.parse(readFileSync(`tests/fixtures/loop-graphs/${n}`, 'utf8'))
const LANE = graphTopology(read('supervised-lane-loop.json')) as GraphTopology
const run = (run_id: string, graph_id: string, status: RunSummary['status'], extra: Partial<RunSummary> = {}): RunSummary => ({
  run_id, graph_id, status, final_node: null, total_tokens_in: 10, total_tokens_out: 2, created_at: '2026-12-02T08:00:00Z', updated_at: '2026-12-02T09:00:00Z', finished_at: null, receipt_sha256: null, ...extra,
})
const RUNS = [
  run('lane-1', 'supervised-lane-loop/v1', 'RUNNING', { final_node: 'external_gate' }),
  run('audit-1', 'high-risk-security-audit-loop/v1', 'PAUSED_ASK'),
  run('pr-1', 'pr-review-loop/v1', 'DELIVERED', { final_node: 'deliver_pr', receipt_sha256: 'c'.repeat(64), finished_at: '2026-12-02T09:00:00Z' }),
  run('lost-1', 'pr-review-loop/v1', 'UNKNOWN'),
]
const cockpit = (props: Partial<Parameters<typeof RunsCockpit>[0]>) => renderToStaticMarkup(createElement(RunsCockpit, { runs: RUNS, view: 'table', explicit: true, query: {}, graphs: null, selected: null, topology: null, ...props }))

describe('the /runs views (spec 0029)', () => {
  it('switches between four views by link, keeping the runs query', () => {
    const h = cockpit({ query: { status: 'RUNNING' } })
    for (const v of ['graph', 'tree', 'grid', 'table']) expect(h).toContain(`href="/runs?status=RUNNING&amp;view=${v}"`)
    expect(h).toContain('aria-current="page" href="/runs?status=RUNNING&amp;view=table"')
  })
  it('table: the RunsBoard with status filter pills over the full table', () => {
    const h = cockpit({})
    expect(h).toContain('data-testid="runs-board"')
    expect(h).toContain('aria-label="Filter runs by status"')
    expect(h).toMatch(/data-run-filter="all"[^>]*>All <span class="runs-pill-n">4<\/span>/)
    expect(h).toMatch(/data-run-filter="running"[^>]*>Running <span class="runs-pill-n">1<\/span>/)
    expect(h).toMatch(/data-run-filter="needs"[^>]*>Needs Input <span class="runs-pill-n">1<\/span>/)
    expect(h).toMatch(/data-run-filter="passed"[^>]*>Passed <span class="runs-pill-n">1<\/span>/)
    expect(h).toContain('<table class="sys-table runs-table" data-testid="runs-table">')
    expect(h).toContain('sha256 cccccccccccc')
    expect(h).not.toContain('aria-label="Sort by verdict"')
  })
  it('tree: runs grouped by graph in box-drawing lines, with the escalation bar', () => {
    const h = cockpit({ view: 'tree' })
    expect(h).toContain('<strong>2</strong> of 4 runs need a person')
    expect(h).toMatch(/├── <\/span><strong>high-risk-security-audit-loop\/v1<\/strong>/)
    expect(h).toMatch(/└── <\/span><strong>supervised-lane-loop\/v1<\/strong>/)
    expect(h).toContain('│   ├── ')
    expect(h).toContain('rcpt cccccccc')
    expect(h).toContain('href="/runs/lane-1"')
  })
  it('grid: one card per run with its status rail, graph, tokens and receipt chip', () => {
    const h = cockpit({ view: 'grid' })
    expect(h.match(/<article class="night-card/g)).toHaveLength(4)
    expect(h).toContain('class="night-card t-DELIVERED"')
    expect(h).toContain('<code class="chip" title="' + 'c'.repeat(64) + '">sha256 cccccccccccc</code>')
    expect(h).toContain('10 in · 2 out')
  })
  it('graph: read-only mode explained when the graphs cannot be listed, and the drawing when they can', () => {
    expect(cockpit({ view: 'graph', graphs: { graphs: null, note: 'Loop control is off.' } })).toContain('<strong>Read-only mode.</strong> Loop control is off.')
    expect(cockpit({ view: 'graph' })).toContain('Listing the graphs…')
    const graphs = { graphs: [{ name: 'supervised-lane-loop.json', valid: true, id: 'supervised-lane-loop/v1' }, { name: 'bad.json', valid: false }], note: null }
    const h = cockpit({ view: 'graph', graphs, selected: 'supervised-lane-loop.json', topology: LANE })
    expect(h).toContain('<option value="bad.json" disabled="">bad.json (invalid)</option>')
    expect(h).toContain('Latest run: <a href="/runs/lane-1">lane-1</a>')
    expect(h).toContain('class="g-node k-script g-hi" transform')
    for (const id of ['health_gate', 'lane_worker', 'diff_judges', 'deliver_or_park']) expect(h).toContain(`>${id}</text>`)
    expect(h).toMatch(/>FAIL ≤3<\/tspan>/)
    expect(h).toContain('class="g-edge g-above on-FAIL"')
    // Spec 0037: the main heading's kind legend names the kinds as the badges do.
    expect(h).toContain('<li class="k-panel"><span class="k-swatch" aria-hidden="true"></span>judge panel</li>')
  })
  it('a delivered run gets the verified receipt stamp on its graph', () => {
    const t = graphTopology(read('pr-review-loop.json')) as GraphTopology
    const h = cockpit({ view: 'graph', graphs: { graphs: [{ name: 'pr-review-loop.json', valid: true, id: 'pr-review-loop/v1' }], note: null }, selected: 'pr-review-loop.json', topology: t })
    expect(h).toContain('Latest run: <a href="/runs/pr-1">pr-1</a>')
    expect(h).toContain('<span class="stamp-head">✓ Verified receipt</span><code>sha256 cccccccccccc</code>')
  })
})

describe('runs on the drawing (spec 0029)', () => {
  it('finds a run\'s graph file by its id, else by the id\'s stem', () => {
    const entries = [{ name: 'a.json', id: 'pr-review-loop/v1' }, { name: 'supervised-lane-loop.json' }]
    expect(graphFileFor('pr-review-loop/v1', entries)).toBe('a.json')
    expect(graphFileFor('supervised-lane-loop/v2', entries)).toBe('supervised-lane-loop.json')
    expect(graphFileFor('other/v1', entries)).toBeNull()
    expect(runOfGraph('supervised-lane-loop/v1', LANE)).toBe(true)
    expect(runOfGraph('pr-review-loop/v1', LANE)).toBe(false)
  })
  it('marks each step\'s latest verdict, and the step a paused run asks at', () => {
    const steps = [
      { step_index: 0, node_id: 'external_gate', round_num: 1, status: 'ok', verdict: 'FAIL' },
      { step_index: 2, node_id: 'external_gate', round_num: 2, status: 'ok', verdict: 'PASS' },
      { step_index: 1, node_id: 'lane_worker', round_num: 2, status: 'crash', verdict: null },
      { step_index: 3, node_id: 'diff_scope', round_num: 1, status: 'ok', verdict: 'BLOCKED' },
      { step_index: 4, node_id: 'read_do_not_relearn', round_num: 1, status: 'ok', verdict: null },
    ]
    const m = nodeMarks(steps, [{ kind: 'ask', node_id: 'escalate' }], 'PAUSED_ASK')
    expect(m).toEqual({
      external_gate: { tone: 'pass', text: 'PASS', round: 2 }, lane_worker: { tone: 'fail', text: 'CRASH', round: 2 },
      diff_scope: { tone: 'blocked', text: 'BLOCKED', round: 1 }, read_do_not_relearn: { tone: 'done', text: 'DONE', round: 1 },
      escalate: { tone: 'paused', text: 'PAUSED', round: 1 },
    })
    expect(nodeMarks([], [{ kind: 'ask', node_id: 'escalate' }, { kind: 'answer', node_id: 'escalate' }], 'PAUSED_ASK')).toEqual({})
    const svg = renderToStaticMarkup(createElement(GraphTopologySvg, { topology: LANE, marks: m, idPrefix: 't', label: 'x' }))
    expect(svg).toContain('class="g-node k-script m-pass"')
    expect(svg).toContain('class="g-judge m-blocked"')
    expect(svg).toContain('diff_scope · BLOCKED')
    expect(svg).toContain('class="g-node k-ask m-paused"')
    expect(svg).toContain('<title id="t-title">x</title>')
  })
  it('the timeline merges steps and events oldest first, an event before a step at the same instant', () => {
    const t = timeline(
      [{ step_index: 0, node_id: 'build', round_num: 1, status: 'ok', verdict: null, tokens_in: 1, tokens_out: 1, receipt_sha256: '1'.repeat(64), created_at: '2026-12-01T10:01:00Z' }],
      [{ kind: 'finished', node_id: null, step_index: null, created_at: '2026-12-01T10:05:00Z' }, { kind: 'created', node_id: null, step_index: null, created_at: '2026-12-01T10:01:00Z' }],
    )
    expect(t.map((x) => x.event?.kind ?? x.step?.node_id)).toEqual(['created', 'build', 'finished'])
  })
})

// Spec 0037: the loop graph's cards and its node inspector.
const svg = (props: Partial<Parameters<typeof GraphTopologySvg>[0]>) => renderToStaticMarkup(createElement(GraphTopologySvg, { topology: LANE, idPrefix: 't', label: 'x', ...props }))
const STEPS = [
  { step_index: 0, node_id: 'external_gate', round_num: 1, status: 'ok', verdict: 'FAIL', tokens_in: 120, tokens_out: 30, receipt_sha256: 'd'.repeat(64) },
  { step_index: 1, node_id: 'lane_worker', round_num: 2, status: 'ok', verdict: null, tokens_in: 4000, tokens_out: 900, receipt_sha256: 'e'.repeat(64) },
  { step_index: 2, node_id: 'external_gate', round_num: 2, status: 'ok', verdict: 'PASS', tokens_in: 130, tokens_out: 25, receipt_sha256: 'f'.repeat(64) },
  { step_index: 3, node_id: 'diff_scope', round_num: 1, status: 'ok', verdict: 'BLOCKED', tokens_in: 800, tokens_out: 60, receipt_sha256: '9'.repeat(64) },
]

describe('the loop graph\'s cards and node inspector (spec 0037)', () => {
  it('draws each step as a card with its kind badge, accent bar, face gradient and depth, and status glyphs on its mark', () => {
    const h = svg({ marks: nodeMarks(STEPS, [], 'RUNNING') })
    for (const k of ['SCRIPT', 'WORKER', 'JUDGE PANEL', 'ASK', 'DELIVER', 'ABORT']) expect(h).toContain(`${k}</text>`)
    expect(h).toContain('▶ SCRIPT</text>')
    expect(h).toContain('<linearGradient id="t-face"')
    expect(h).toContain('<filter id="t-depth"')
    expect(h).toMatch(/class="g-box" style="fill:url\(#t-face\)" filter="url\(#t-depth\)"/)
    expect(h).toContain('class="g-rail"')
    expect(h).toContain('>✓ PASS</text>')
    expect(h).toContain('>✓ DONE</text>')
    // The graph is a group of buttons, not one image: each step and each judge in a panel is reachable by the keyboard.
    expect(h).toContain('role="group" aria-labelledby="t-title"')
    expect(h.match(/role="button" tabindex="0"/g)!.length).toBe(LANE.nodes.length + 1)
    expect(h).toContain('aria-label="external_gate, script, PASS in round 2"')
  })
  it('rings the step a live run is at, or paused on, and only then', () => {
    expect(svg({ highlight: 'lane_worker', status: 'RUNNING' })).toMatch(/class="g-node k-worker g-hi"[^>]*>.*?<rect x="-5" y="-5" width="170" height="66" rx="12" class="g-ring"/)
    expect(svg({ highlight: 'lane_worker', status: 'DELIVERED' })).not.toContain('g-ring')
    expect(svg({ marks: nodeMarks([], [{ kind: 'ask', node_id: 'escalate' }], 'PAUSED_ASK') })).toContain('class="g-ring paused"')
  })
  it('with nothing picked, says how to pick a step, and no edge is dimmed', () => {
    const h = svg({})
    expect(h).toContain('aria-label="Node inspector"')
    expect(h).toContain('Pick a step (click it, or focus it and press Enter)')
    expect(h).not.toMatch(/g-dim|g-lit|aria-pressed="true"/)
  })
  it('a picked step lights its edges, dims the rest, and opens the inspector with its transitions', () => {
    const l = layoutGraph(LANE)
    const edges = touchingEdges(l, LANE, 'external_gate')
    expect([...edges].map((k) => k.split('#')[0]).sort()).toEqual(['external_gate>diff_judges', 'external_gate>escalate', 'external_gate>lane_worker', 'lane_worker>external_gate'])
    const h = svg({ initialSelected: 'external_gate' })
    expect(h).toContain('class="graph-svg g-focus"')
    expect(h).toContain('class="g-node k-script g-sel" transform')
    expect(h).toContain('aria-pressed="true" aria-label="external_gate, script"')
    expect(h.match(/class="g-edge [^"]*g-lit"/g)).toHaveLength(edges.size)
    expect(h.match(/class="g-edge [^"]*g-dim"/g)).toHaveLength(l.edges.length - edges.size)
    expect(h).toContain('class="g-node k-deliver g-dim"')
    expect(h).toContain('<code class="g-insp-id">external_gate</code>')
    expect(h).toMatch(/<span class="g-on">on PASS<\/span> → <button type="button" class="g-jump">diff_judges<\/button>/)
    expect(h).toMatch(/<span class="g-on">on FAIL \(≤3\)<\/span> → <button type="button" class="g-jump">lane_worker<\/button>/)
    expect(h).toMatch(/<span class="g-on">on FAIL, retries exhausted<\/span> → <button type="button" class="g-jump">escalate<\/button>/)
    // On /runs no run's steps are passed, so the inspector has no recorded-steps column.
    expect(h).not.toContain('Recorded in this run')
  })
  it('a judge panel shows its members and rule; a judge names its panel; the graph file\'s fields are listed', () => {
    const p = inspectNode(LANE, 'diff_judges')!
    expect(p).toMatchObject({ kind: 'panel', members: ['diff_correctness', 'diff_scope', 'diff_claims'], join: 'All 3 judges must PASS', panel: null })
    expect(p.facts[0].label).toBe('Description')
    expect(inspectNode(LANE, 'diff_scope')).toMatchObject({ kind: 'judge', panel: 'diff_judges', outgoing: [] })
    expect(inspectNode({ ...LANE, panels: [{ ...LANE.panels[0], join: 'quorum', quorum: 2 }] }, 'diff_judges')!.join).toBe('Quorum: 2 of 3 judges must PASS')
    expect(inspectNode(LANE, 'nope')).toBeNull()
    expect(inspectNode(LANE, 'rejected')!.outgoing).toEqual([])
    const h = svg({ initialSelected: 'diff_judges' })
    expect(h).toContain('<p class="small"><strong>All 3 judges must PASS</strong></p>')
    expect(h).toMatch(/<ul class="g-members"><li><button type="button" class="g-jump">diff_correctness<\/button><\/li>/)
    expect(svg({ initialSelected: 'diff_scope' })).toContain('in panel <button type="button" class="g-jump">diff_judges</button>')
    expect(svg({ initialSelected: 'rejected' })).toContain('None: the run ends here.')
  })
  it('on a run\'s page, the picked step lists what the run recorded there: round, verdict, tokens and receipt', () => {
    expect(stepsAt(STEPS, LANE, 'external_gate').map((s) => s.step_index)).toEqual([0, 2])
    expect(stepsAt(STEPS, LANE, 'diff_judges').map((s) => s.node_id)).toEqual(['diff_scope'])
    const marks = nodeMarks(STEPS, [], 'RUNNING')
    const h = svg({ marks, steps: STEPS, initialSelected: 'external_gate' })
    expect(h).toContain('<h4>Recorded in this run</h4>')
    expect(h).toContain('<span class="pill verdict m-pass">✓ PASS</span>')
    expect(h).toMatch(/<td>0<\/td><td><code>external_gate<\/code><\/td><td>1<\/td><td><span class="pill verdict m-fail">✗ FAIL<\/span><\/td><td>120 \/ 30<\/td><td><code title="sha256 d{64}">d{12}<\/code><\/td>/)
    expect(h).toMatch(/<td>2<\/td><td><code>external_gate<\/code><\/td><td>2<\/td>/)
    expect(svg({ marks, steps: STEPS, initialSelected: 'diff_judges' })).toContain('<td><code>diff_scope</code></td>')
    expect(svg({ marks, steps: STEPS, initialSelected: 'escalate' })).toContain('No step recorded here in this run.')
  })
  it('picks by click and by Enter or Space, and Escape clears: every step and judge has both handlers', () => {
    const src = readFileSync('src/components/GraphTopologySvg.tsx', 'utf8')
    expect(src.startsWith("'use client'")).toBe(true)
    expect(src).toMatch(/ev\.key === 'Enter' \|\| ev\.key === ' '/)
    expect(src).toMatch(/ev\.key === 'Escape'/)
    expect(src.match(/onClick=\{\(ev\) => \{ ev\.stopPropagation\(\); pick\(/g)).toHaveLength(2)
    expect(src.match(/onKeyDown=\{keys\(/g)).toHaveLength(2)
  })
})

// The pages, with a loopback loop-engine and a signed-in viewer.
const SECRET = 'oidc-cockpit-secret'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-cockpit-'))
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const VIEWER = seal({ sub: 'u1', name: 'person', username: 'person', groups: ['lab-viewers'], exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
let asked: string[] = []
let server: Server
let BASE = ''
beforeAll(async () => {
  const names = ['pr-review-loop.json', 'supervised-lane-loop.json']
  server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`)
    const name = (req.url ?? '').replace(/^\/graphs\/?/, '')
    const body = !name ? { graphs_dir_configured: true, graphs: names.map((n) => ({ name: n, valid: true, id: read(n).id })) }
      : names.includes(name) ? read(name) : null
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body ?? { error: 'no such graph in --graphs-dir' }))
  })
  BASE = await new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
})
afterAll(() => { server.closeAllConnections(); server.close() })

describe('the /runs graph view and the run page cockpit, served (spec 0029)', () => {
  const ENV = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'HUB_FACTS_DSN', 'LOOP_ENGINE_API_URL']
  beforeEach(() => {
    Object.assign(process.env, { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: 'https://hub.example.com', HUB_FACTS_DSN: DSN })
    jar.value = VIEWER; jar.reads = 0; asked = []
    mockLoop()
  })
  afterEach(() => { for (const k of ENV) delete process.env[k]; vi.restoreAllMocks() })
  const page = async (sp: Record<string, string>) => renderToStaticMarkup(await Runs({ searchParams: Promise.resolve(sp) }))
  const runPage = async (id: string) => renderToStaticMarkup(await Run({ params: Promise.resolve({ runId: id }) }))

  it('draws the chosen graph for a viewer on the first paint, and calls nothing for the other views', async () => {
    process.env.LOOP_ENGINE_API_URL = BASE
    const h = await page({ view: 'graph', graph: 'supervised-lane-loop.json' })
    expect(h).toContain('<option value="supervised-lane-loop.json" selected="">supervised-lane-loop/v1 (supervised-lane-loop.json)</option>')
    expect(h).toContain('>health_gate</text>')
    expect(h).toContain('aria-current="page" href="/runs?view=graph&amp;graph=supervised-lane-loop.json"')
    // Spec 0047: the Scheduled Loops panel's list is an admin's, so a viewer's page never asks for it.
    // Spec 0054: the live coordination deck reads the board's tasks; only the graph reads are counted here.
    const graphCalls = () => asked.filter((a) => a !== 'GET /workbench/schedules' && !a.startsWith('GET /workbench/tasks'))
    expect(asked.filter((a) => a === 'GET /workbench/schedules')).toHaveLength(0)
    expect(graphCalls()).toEqual(['GET /graphs', 'GET /graphs/supervised-lane-loop.json'])
    asked = []
    for (const view of ['table', 'tree', 'grid']) await page({ view })
    expect(graphCalls()).toEqual([])
    // The view and graph never reach the runs query, and a bad graph name is not asked for.
    asked = []
    const bad = await page({ view: 'graph', graph: '../x.json', status: 'RUNNING' })
    expect(bad).toContain('href="/runs?status=RUNNING&amp;view=graph')
    expect(graphCalls()).toEqual(['GET /graphs', 'GET /graphs/pr-review-loop.json'])
  })
  it('says why there is no drawing while loop control is off, reading no cookie', async () => {
    const h = await page({ view: 'graph' })
    // Spec 0053: the graph view draws the bundled graphs instead, and says so.
    expect(h).toContain('bundled with this build')
    expect(h).toContain('class="graph-svg')
    expect(jar.reads).toBe(0)
    const r = await runPage('r-delivered')
    expect(r).toContain('Loop control is off')
    expect(r).toContain('<span class="stamp-head">✓ Verified receipt</span>')
    expect(jar.reads).toBe(0)
  })
  it('the run page keeps every table, and draws the graph only when the run\'s graph file is there', async () => {
    process.env.LOOP_ENGINE_API_URL = BASE
    const r = await runPage('r-delivered')
    expect(r).toContain('role="tablist"')
    expect(r).toContain('<td>PASS</td>')
    expect(r).toContain('id="panel-tables" role="tabpanel" aria-labelledby="tab-tables" hidden=""')
    expect(r).toContain('loop-engine has no graph file review-loop.json.')
    expect(r).toMatch(/<ol class="timeline">.*created.*judge.*steer.*finished/s)
    // Spec 0040: and the run's diagnosis from loop-engine's GET /runs/<id>, which this mock does not have.
    expect(asked).toEqual(['GET /graphs/review-loop.json', 'GET /runs/r-delivered'])
    expect(r).toContain('Diagnosis &amp; Recovery Frontier')
  })
})
