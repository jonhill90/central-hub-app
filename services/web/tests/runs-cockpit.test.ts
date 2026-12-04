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
import { graphFileFor, nodeMarks, runOfGraph } from '@/lib/graph-layout'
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
  it('table: the verdict sorter over the full table', () => {
    const h = cockpit({})
    expect(h).toContain('aria-label="Sort by verdict"')
    expect(h).toMatch(/Delivered <strong>1<\/strong> <span class="muted">25%<\/span>/)
    expect(h).toMatch(/Running \/ Paused <strong>2<\/strong>/)
    expect(h).toMatch(/Unknown <strong>1<\/strong>/)
    expect(h).toContain('<table class="sys-table">')
    expect(h).toContain('sha256 cccccccccccc')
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

// The pages, with a loopback loop-engine and a signed-in viewer.
const SECRET = 'oidc-cockpit-secret'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-cockpit-'))
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const VIEWER = seal({ sub: 'u1', name: 'person', groups: ['lab-viewers'], exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey(SECRET, 'session'))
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
    expect(h).toContain('<input type="hidden" name="view" value="graph"/>')
    expect(asked).toEqual(['GET /graphs', 'GET /graphs/supervised-lane-loop.json'])
    asked = []
    for (const view of ['table', 'tree', 'grid']) await page({ view })
    expect(asked).toEqual([])
    // The view and graph never reach the runs query, and a bad graph name is not asked for.
    asked = []
    const bad = await page({ view: 'graph', graph: '../x.json', status: 'RUNNING' })
    expect(bad).toContain('1 run with status RUNNING.')
    expect(asked).toEqual(['GET /graphs', 'GET /graphs/pr-review-loop.json'])
  })
  it('says why there is no drawing while loop control is off, reading no cookie', async () => {
    const h = await page({ view: 'graph' })
    expect(h).toContain('<strong>Read-only mode.</strong> Loop control is off')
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
    expect(asked).toEqual(['GET /graphs/review-loop.json'])
  })
})
