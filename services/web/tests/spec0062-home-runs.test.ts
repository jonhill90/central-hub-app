// Spec 0062 (G9 closing, home and runs): the Command Center's first screen (the night shift, the milestone track and the
// default-if-no-reply card in one grid beside a compact hero, each with its data-testid), linked brushing and count-up
// on its stats, the frosted glass side panel and the logo's live glow, the agent org chart with link pulses only on
// recent real edges, the radar agent picker that filters /runs, and the agent boxes' rows in the live activity stream.
// No database and no loop-engine: recorded rows, and a loopback mock of `loop-engine serve` for the box reads.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import type { RunEvent, RunSummary } from '@/lib/hub'
import type { WbBox } from '@/lib/boxes'
import { LIST_SQL, RUN_SQL } from '@/lib/runs-pg'
import { ORG_PULSE_MS, agentTree, fromRunDetail, fromRuns, nameHash, normalizeActivity, orgChart, radarBlips, type HubActivityEvent } from '@/lib/hub-activity-stream'
import { NO_BOXES, readBoxActivity } from '@/lib/box-activity'
import { CommandCenter } from '@/components/CommandCenter'
import { SystemsAgentsMap } from '@/components/SystemsAgentsMap'
import { systemsMapModel } from '@/lib/systems-map'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { BRUSH_KEYS, HomeBrush } from '@/components/HomeBrush'
import { CountUp } from '@/components/CountUp'
import { countUpAt } from '@/components/useCountUp'
import { RunDetailCockpit, RunInspector } from '@/components/RunDetailCockpit'
import { RunsCockpit } from '@/components/RunsCockpit'
import { AgentOrgChart, BoxActivityCard, RadarAgentPicker } from '@/components/interactions'
import { HomeActivityDeck, RunDetailActivityDeck, RunsActivityDeck, runsAgentHref } from '@/components/interactions/decks'

const jar = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) }) }))
const { activityView, boxActivity } = await import('@/app/activity-view')

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const NOW = Date.parse('2026-12-06T09:00:00Z')
const css = readFileSync('src/styles/app.css', 'utf8')
const tokens = readFileSync('src/styles/tokens.css', 'utf8')
const T = (min: number) => new Date(NOW - min * 60_000).toISOString()

const run = (run_id: string, graph_id: string, status: RunSummary['status'], updated: number, parent?: string): RunSummary => ({
  run_id, graph_id, status, final_node: null, total_tokens_in: 10, total_tokens_out: 5, created_at: T(updated + 5), updated_at: T(updated),
  finished_at: status === 'RUNNING' || status === 'PAUSED_ASK' || status === 'WAITING_CHILDREN' ? null : T(updated), receipt_sha256: null, ...(parent ? { parent_run_id: parent } : {}),
})
// A supervisor that started two children (one 10 minutes ago, one two days ago), and messages between the runs.
const RUNS: RunSummary[] = [
  run('r-super', 'supervisor-loop', 'WAITING_CHILDREN', 2),
  run('r-child-new', 'research-loop', 'RUNNING', 1, 'r-super'),
  run('r-child-old', 'build-loop', 'DELIVERED', 2880, 'r-super'),
  run('r-alone', 'nightly-facts-loop', 'DELIVERED', 600),
]
const msg = (direction: 'in' | 'out' | 'ack', id: string, from: string, to: string, fromAgent: string | null, toAgent: string | null, at: string): RunEvent => ({
  kind: 'agent_message', node_id: null, step_index: null, created_at: at,
  message: { direction, message_id: id, from_run_id: from, to_run_id: to, from_agent: fromAgent, to_agent: toAgent, channel: 'coord', message_type: 'finding', summary: null },
})
const SUPER_EVENTS = [msg('out', 'm-1', 'r-super', 'r-child-new', null, null, T(3)), msg('ack', 'm-0', 'r-child-old', 'r-super', null, null, T(2000))]
const CHILD_EVENTS = [msg('in', 'm-1', 'r-super', 'r-child-new', null, null, T(3))]
const EVENTS: HubActivityEvent[] = [
  ...fromRuns(RUNS),
  ...fromRunDetail({ run: RUNS[0], steps: [], events: SUPER_EVENTS }),
  ...fromRunDetail({ run: RUNS[1], steps: [], events: CHILD_EVENTS }),
]

describe('the agent org chart (XR-H51, XR-H52)', () => {
  it('draws agents as nodes, parent -> child runs and agent messages as edges, each message once and no acknowledgement', () => {
    const c = orgChart(RUNS, EVENTS, NOW)
    expect(c.nodes.map((n) => [n.id, n.depth, n.active])).toEqual([
      ['nightly-facts-loop', 0, false], ['supervisor-loop', 0, true], ['build-loop', 1, false], ['research-loop', 1, true]])
    const edges = c.edges.map((e) => [e.kind, e.from, e.to, e.count, e.recent])
    expect(edges).toContainEqual(['spawn', 'supervisor-loop', 'research-loop', 1, true])
    expect(edges).toContainEqual(['spawn', 'supervisor-loop', 'build-loop', 1, false])
    // Read from both ends (out in the parent, in at the child), the one message is one edge of count 1.
    expect(edges).toContainEqual(['message', 'supervisor-loop', 'research-loop', 1, true])
    expect(c.edges.some((e) => e.kind === 'message' && e.to === 'supervisor-loop')).toBe(false)
    expect(c.pulsing).toBe(2)
  })
  it('pulses an edge only for a real event within the window, and none with no clock or no runs', () => {
    expect(orgChart(RUNS, EVENTS, NOW + ORG_PULSE_MS + 10 * 60_000).pulsing).toBe(0)
    expect(orgChart(RUNS, EVENTS, null).edges.every((e) => !e.recent)).toBe(true)
    expect(orgChart([], [], NOW)).toEqual({ nodes: [], edges: [], pulsing: 0 })
    // A parent not in the runs read is still named, by its run id.
    expect(orgChart([run('c', 'kid-loop', 'RUNNING', 1, 'gone')], [], NOW).edges[0]).toMatchObject({ from: 'run gone', to: 'kid-loop', kind: 'spawn' })
  })
  it('renders a gliding pulse only on recent edges and only while motion is allowed; idle says so', () => {
    const c = orgChart(RUNS, EVENTS, NOW)
    const live = html(createElement(AgentOrgChart, { chart: c }))
    expect(live).toContain('data-org-nodes="4"')
    expect(live.match(/data-pulse="/g)).toHaveLength(2)
    expect(live).toContain('class="xr-org-pulse hub-orb-glide"')
    expect(live).toContain('data-recent="true"')
    expect(html(createElement(AgentOrgChart, { chart: c, still: true }))).not.toContain('data-pulse=')
    const focus = html(createElement(AgentOrgChart, { chart: c, focus: 'research-loop' }))
    expect(focus).toMatch(/data-org-node="nightly-facts-loop"[^>]*class="xr-org-dim"/)
    const idle = html(createElement(AgentOrgChart, { chart: orgChart([], [], NOW) }))
    expect(idle).toContain('data-idle="true"'); expect(idle).not.toContain('data-pulse=')
  })
})

describe('the radar agent picker (XR-M22)', () => {
  it('puts each agent at an angle from its name and nearer the centre the more recent', () => {
    const b = radarBlips(RUNS, EVENTS, NOW)
    expect(b.map((x) => x.agent)).toEqual(['research-loop', 'supervisor-loop', 'nightly-facts-loop', 'build-loop'])
    for (const x of b) expect(x.angle).toBe(nameHash(x.agent) % 360)
    expect(radarBlips(RUNS, EVENTS, NOW)).toEqual(b)
    expect(b[0].radius).toBeLessThan(b[3].radius)
    expect(radarBlips([], [], NOW)).toEqual([])
  })
  it('sweeps with hub-sweep (still when motion is reduced), links each agent for a page with no script, and filters the runs', () => {
    const blips = radarBlips(RUNS, EVENTS, NOW)
    const r = html(createElement(RadarAgentPicker, { blips, selected: 'build-loop', hrefFor: (a: string | null) => runsAgentHref(a, { status: 'RUNNING' }) }))
    expect(r).toContain('class="xr-radar-sweep hub-sweep"')
    expect(r).toContain('href="/runs?status=RUNNING&amp;agent=research-loop"')
    expect(r).toContain('data-radar-selected="build-loop"')
    expect(html(createElement(RadarAgentPicker, { blips, hrefFor: () => '/runs', still: true }))).not.toContain('hub-sweep')
    expect(html(createElement(RadarAgentPicker, { blips: [], hrefFor: () => '/runs' }))).toContain('No agent on the radar yet')
    expect(readFileSync('src/styles/motion.css', 'utf8')).toMatch(/\.hub-sweep \{[^}]*animation: hub-sweep /)
    // The deck mounts the radar and the chart; the cockpit shows only the picked agent's runs.
    const deck = html(createElement(RunsActivityDeck, { initial: EVENTS, poll: false, now: NOW, runs: RUNS, agent: 'build-loop' }))
    expect(deck).toContain('data-radar-blips="4"'); expect(deck).toContain('data-org-edges='); expect(deck).toContain('data-hub-live="true"')
    const cockpit = html(createElement(RunsCockpit, { runs: RUNS, view: 'table', explicit: true, query: {}, graphs: null, selected: null, topology: null, agent: 'build-loop' }))
    expect(cockpit).toContain('href="/runs/r-child-old"'); expect(cockpit).not.toContain('href="/runs/r-super"')
    expect(cockpit).toContain('data-agent-filter="build-loop"')
    expect(readFileSync('src/app/runs/page.tsx', 'utf8')).toContain("const OWN = ['view', 'graph', 'agent']")
  })
})

describe('the run reader names a run\'s parent (spec 0056 parent_run_id)', () => {
  it('reads it through to_jsonb, so a schema without it reads as none', () => {
    for (const sql of [LIST_SQL, RUN_SQL]) expect(sql).toContain("(to_jsonb(r) ->> 'parent_run_id') AS parent_run_id")
    const insp = html(createElement(RunInspector, { run: RUNS[1], steps: [], lease: null, frontier: null, now: NOW }))
    expect(insp).toContain('<aside class="glass-panel rd-inspector" aria-label="Run inspector">')
    expect(insp).toContain('href="/runs/r-super"')
  })
})

describe('the Command Center first screen (XR-MILESTONE-OVERNIGHT, XR-T07, XR-T09, XR-M03)', () => {
  const list = { available: true as const, filters: { status: null }, limit: 50, count: 2, truncated: false, runs: [run('a', 'pr-review-loop', 'PAUSED_ASK', 30), run('b', 'research-loop', 'RUNNING', 1)] }
  const view = { state: 'off' as const, notes: {}, agents: null, providers: null, models: null, usage: null }
  const stats = { available: true as const, entities: 9, evidence: 20, facts: 1858, active_facts: 15, superseded_facts: 3, by_trust: { measured_live: 6, sourced: 5, inferred: 4, not_tested: 3 } }
  const page = html(createElement(CommandCenter, { sheets: 4, list, asked: list, stats, view, now: NOW, loops: { count: 16, source: 'bundled' }, activity: { events: fromRuns(list.runs), poll: false } }))
  it('opens on one grid: the hero (spec 0066: the Systems × Agents map), the night shift and the asks side by side, the milestone track under them', () => {
    const top = page.slice(page.indexOf('class="xr-deck cc-top"'), page.indexOf('aria-label="Key numbers"'))
    const at = (id: string) => top.indexOf(`data-testid="${id}"`)
    expect(at('home-systems-map')).toBeGreaterThan(-1)
    expect(at('home-night-shift')).toBeGreaterThan(at('home-systems-map'))
    expect(at('home-default-if-no-reply')).toBeGreaterThan(at('home-night-shift'))
    expect(at('home-milestones')).toBeGreaterThan(at('home-default-if-no-reply'))
    expect(top).toContain('data-night-shift="live"'); expect(top).toContain('data-asks="1"'); expect(top).toContain('data-milestone="verified"')
    // Before the key numbers and the run board, and the overnight digest further down on its own.
    expect(page.indexOf('data-testid="home-milestones"')).toBeLessThan(page.indexOf('id="cc-board"'))
    // Spec 0064: the overnight digest's one-row strip joins the first grid, under the milestone track; the full digest
    // stays further down on its own.
    expect(page.indexOf('xr-card xr-overnight"')).toBeGreaterThan(page.indexOf('id="cc-board"'))
    expect(at('home-changed-overnight')).toBeGreaterThan(at('home-milestones'))
    expect(css).toMatch(/\.cc-top \{ display: grid; grid-template-columns: minmax\(0, 1\.3fr\) minmax\(0, 1fr\) minmax\(0, \.9fr\); grid-template-areas: "hero ns ask" "ms ms ms" "ov ov ov";/)
    expect(css).toMatch(/\.sam-svg \{ display: block; width: 100%; height: auto; max-height: 300px;/)
    expect(css).toMatch(/@media \(max-width: 760px\) \{\s*\.cc-top \{ grid-template-columns: minmax\(0, 1fr\); grid-template-areas: "hero" "ns" "ask" "ms" "ov"; \}/)
  })
  it('brushes: each stat names its kind, each item its kinds, and the CSS spotlights every key', () => {
    for (const k of ['facts', 'graphs', 'tools', 'runs', 'asks']) expect(page, k).toContain(`data-brush-for="${k}"`)
    expect(page).toMatch(/class="xr-ns-tile s-waiting"[^>]*data-brush-key="runs asks"/)
    expect(page).toMatch(/data-milestone="run"[^>]*data-brush-key="runs"/)
    expect(page).toContain('data-ask="a" data-brush-key="asks runs"')
    for (const k of BRUSH_KEYS) expect(css, k).toContain(`.home-brush[data-brush="${k}"] [data-brush-key~="${k}"]`)
    expect(page.startsWith('<div class="home-brush" data-hub-live="true">')).toBe(true)
    expect(html(createElement(HomeBrush, { children: 'x' }))).toBe('<div class="home-brush">x</div>')
  })
  it('counts up, but the server (and a page with no script) shows the final numbers', () => {
    expect(page).toContain('<tspan class="sam-n">1,858</tspan> facts')
    expect(page).toContain('<strong>2</strong> runs read'); expect(page).toContain('<strong>1</strong> asks waiting')
    expect(html(createElement(CountUp, { value: 12345 }))).toBe('12,345')
    expect([countUpAt(0, 100, 0, 900), countUpAt(0, 100, 450, 900), countUpAt(0, 100, 900, 900)]).toEqual([0, 88, 100])
    const absent = html(createElement(SystemsAgentsMap, { model: systemsMapModel(BUNDLED_GRAPHS, { graphs: 19, source: 'bundled', tools: 29, facts: null, notes: null }), events: [], now: NOW,
      stats: [{ label: 'runs read', value: null, href: '/runs', detail: '' }] }))
    expect(absent).toMatch(/aria-label="facts-db: Unavailable facts/)
    expect(absent).toContain('<strong>Unavailable</strong> runs read')
  })
  it('the home deck without the hero keeps its parts, and with no event its idle states', () => {
    const idle = html(createElement(HomeActivityDeck, { initial: [], poll: false, now: NOW, facts: null, graphs: null, lead: createElement('p', null, 'hero') }))
    expect(idle).toContain('data-night-shift="idle"'); expect(idle).toContain('All clear — no pending escalation; asks show their 24h default here.'); expect(idle).toContain('data-testid="home-milestones"')
    const only = html(createElement(HomeActivityDeck, { initial: [], poll: false, now: NOW, facts: null, graphs: null, parts: ['overnight'] }))
    expect(only).toContain('Quiet overnight'); expect(only).not.toContain('Milestone track'); expect(only).not.toContain('Default if no reply')
  })
})

describe('the glass side panel and the live logo (XR-HILL90-PATTERNS)', () => {
  it('has frosted tokens in both themes and one .glass-panel class, used by the run inspector', () => {
    for (const block of [tokens.split('@media')[0], tokens.split('@media')[1]]) for (const t of ['--glass-bg', '--glass-border', '--glass-blur', '--glass-shadow', '--logo-glow']) expect(block, t).toContain(`${t}:`)
    expect(tokens.slice(tokens.lastIndexOf(':root[data-theme="light"]'))).toContain('--glass-bg:')
    expect(css).toMatch(/\.glass-panel \{ background: var\(--glass-bg\); border: 1px solid var\(--glass-border\);[^}]*backdrop-filter: blur\(var\(--glass-blur\)\)/)
    const r = run('r-1', 'g', 'RUNNING', 1)
    expect(html(createElement(RunDetailCockpit, { run: { ...r, lease: { owner: 'w-1', expires_at: null, heartbeat_at: null, state: 'released' } }, steps: [], events: [], topology: null, topologyNote: 'off', tables: null, now: NOW })))
      .toMatch(/<aside class="glass-panel rd-inspector"[^>]*>.*<section class="lease-card l-released" aria-label="Lease">/s)
  })
  it('glows the logo while a run is RUNNING and holds it still when motion is reduced', () => {
    expect(readFileSync('src/components/Shell.tsx', 'utf8')).toContain("className={live ? 'logo-link hub-logo-glow' : 'logo-link'}")
    expect(css).toContain('.hub-logo-glow, .shell:has([data-hub-live="true"]) .logo-link { animation: hub-logo-glow ')
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.hub-logo-glow, \.shell:has\(\[data-hub-live="true"\]\) \.logo-link \{ animation: none;/)
    expect(css).toMatch(/html\[data-motion="reduced"\] \.hub-logo-glow[^{]*\{ animation: none;/)
  })
})

// --- XR-STREAM: the agent boxes in the live stream ------------------------------------------------------------------------

const SECRET = 'oidc-spec0062-test-secret'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-0062-'))
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
const box = (box_id: string, run_id: string | null, status: WbBox['status'], at: string): WbBox => ({
  box_id, agent_id: 'builder', run_id, target: 'local', k8s_namespace: 'hub-agents', k8s_job_name: box_id, pod_name: null, status, exit_code: status === 'succeeded' ? 0 : null,
  command_summary: 'agent-box (npm test)', created_by: 'owner', dry_run: false, log_lines_read: 2, started_at: at, finished_at: status === 'succeeded' ? at : null, created_at: at, updated_at: at,
})
const BOXES = [box('bx-0000000a', 'r-child-new', 'running', '2026-12-06T08:58:00Z'), box('bx-0000000b', null, 'succeeded', '2026-12-06T07:00:00Z')]
const LINES = [{ seq: 1, kind: 'terminal', line: '$ npm test', created_at: '2026-12-06T08:58:30Z' }, { seq: 2, kind: 'stdout', line: 'ok', created_at: '2026-12-06T08:58:31Z' }]
let seen: string[] = []
let fail = false
let server: Server
let BASE = ''
beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    const url = req.url ?? ''
    const body = fail ? null : url.startsWith('/workbench/boxes?') ? { boxes: BOXES, live_enabled: true, active_count: 1, limit: 20 }
      : url.startsWith('/workbench/boxes/') ? { box: BOXES.find((b) => url.includes(b.box_id)), events: LINES, last_seq: 2, more: false, live_enabled: true, refresh_error: null } : null
    res.writeHead(body ? 200 : 500, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body ?? { error: 'down' }))
  })
  BASE = await new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
})
afterAll(() => { server.closeAllConnections(); server.close() })
const ENV = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'LOOP_ENGINE_API_URL']
beforeEach(() => {
  Object.assign(process.env, { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: 'https://hub.example.com', LOOP_ENGINE_API_URL: BASE })
  seen = []; fail = false; jar.value = undefined
})
afterEach(() => { for (const k of ENV) delete process.env[k] })

describe('box_events in the live activity stream (XR-STREAM)', () => {
  it('reads nothing, and calls nothing, with loop control off, signed out or as a viewer', async () => {
    expect(await readBoxActivity(ADMIN, {}, { env: { ...process.env, LOOP_ENGINE_API_URL: '' } })).toEqual(NO_BOXES)
    expect(await readBoxActivity(undefined)).toEqual(NO_BOXES)
    expect(await readBoxActivity(VIEWER)).toEqual(NO_BOXES)
    expect(seen).toEqual([])
  })
  it('reads an admin\'s newest boxes, or one run\'s, and each picked box\'s lines, through the box routes\' checks', async () => {
    const all = await readBoxActivity(ADMIN, { limit: 20, details: 2 })
    expect(all.boxes.map((b) => b.box_id)).toEqual(['bx-0000000a', 'bx-0000000b'])
    expect(all.boxEvents.map((b) => [b.box.box_id, b.events.length])).toEqual([['bx-0000000a', 2], ['bx-0000000b', 2]])
    expect(seen).toEqual(['GET /workbench/boxes?limit=20', 'GET /workbench/boxes/bx-0000000a?limit=40', 'GET /workbench/boxes/bx-0000000b?limit=40'])
    seen = []
    const mine = await readBoxActivity(ADMIN, { runId: 'r-child-new', limit: 50, details: 4 })
    expect(mine.boxes.map((b) => b.box_id)).toEqual(['bx-0000000a'])
    expect(seen).toHaveLength(2)
    fail = true
    expect(await readBoxActivity(ADMIN)).toEqual(NO_BOXES)
  })
  it('the server read lays the box rows into the events (/harness, /runs/[runId]), never failing the page', async () => {
    jar.value = ADMIN
    const v = await activityView({ runs: [], boxRead: { limit: 20, details: 1 } })
    expect(v.events.filter((e) => e.source === 'loop.box_events').map((e) => e.label)).toEqual(['builder: $ npm test'])
    expect(new Set(v.events.map((e) => e.kind))).toEqual(new Set(['box_started', 'box_command', 'box_stopped']))
    expect((await boxActivity({ runId: 'r-child-new', details: 1 })).boxEvents).toHaveLength(1)
    jar.value = VIEWER
    expect((await activityView({ runs: [], boxRead: {} })).events).toEqual([])
    fail = true; jar.value = ADMIN
    expect((await activityView({ runs: [], boxRead: {} })).events).toEqual([])
    expect(readFileSync('src/app/harness/page.tsx', 'utf8')).toContain('activityView({ work: true, boxRead:')
    expect(readFileSync('src/app/runs/[runId]/page.tsx', 'utf8')).toContain('boxActivity({ runId: live.run.run_id')
  })
  it('a run\'s page shows its boxes, and a box never overwrites the run\'s own status on its branch', () => {
    const ev = normalizeActivity({ runs: [RUNS[1]], boxes: [BOXES[0]], boxEvents: [{ box: BOXES[0], events: [LINES[0] as never] }] })
    const deck = html(createElement(RunDetailActivityDeck, { initial: ev, poll: false, now: NOW, run: RUNS[1], family: RUNS }))
    expect(deck).toContain('data-box-events="2"'); expect(deck).toContain('builder: $ npm test')
    expect(deck).toContain('data-org-edge="supervisor-loop&gt;research-loop"')
    const branch = agentTree(ev).find((b) => b.id === 'run:r-child-new')!
    expect(branch.status).toBe('RUNNING')
    expect(html(createElement(BoxActivityCard, { events: [] }))).toContain('data-idle="true"')
  })
})
