// Design spec fnv1a-7e19f85e (`src/lib/design-spec.json`) page layouts: 4A /runs' crisp table and slide-over log drawer,
// 5A /loops' canvas with a floating blueprint inspector, 6A /agents' master-detail roster and tabbed sheet, 7A the
// four-tab Developer hub, 8A /systems' 4-KPI host ribbon over the full-height fleet table.
import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import DESIGN_SPEC from '@/lib/design-spec.json'
import type { RunEvent, RunStep, RunSummary } from '@/lib/hub'
import { RunsBoard } from '@/components/RunsBoard'
import { RunLogDrawer, runDetailPath, runLogRead, traceLine, verdictCounts } from '@/components/RunLogDrawer'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { LoopsExplorer } from '@/components/LoopsExplorer'
import { blueprintSummary } from '@/lib/loop-explorer-helpers'
import { agentRuns, graphAgents, rosterEntries } from '@/lib/agent-roster'
import { AgentsStudioClient } from '@/components/AgentsStudioClient'
import { AgentRosterSheet, SHEET_TABS } from '@/components/AgentRosterSheet'
import type { WbAgent, WorkbenchView } from '@/lib/workbench-catalog'
import { parseDeveloperView } from '@/lib/page-views'
import { API_SURFACE } from '@/lib/api-surface'
import { TRIGGER_CONTRACT, triggerOperations } from '@/components/DeveloperApiClient'
import { hostKpis } from '@/lib/systems-view-helpers'
import type { FleetRow, HealthTile } from '@/lib/systems-command'
import { SystemsCommandView } from '@/components/SystemsCommandView'

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push: () => {}, replace: () => {} }), redirect: (u: string) => { throw new Error(`redirect ${u}`) } }))

const { default: DeveloperApiPage } = await import('@/app/developer/api/page')

const at = (f: string) => path.join(__dirname, '..', f)
const src = (f: string) => readFileSync(at(f), 'utf8')
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const HEX = /#[0-9a-fA-F]{3,8}\b/
const T = '2026-12-02T08:00:00Z'

const run = (run_id: string, status: RunSummary['status'], extra: Partial<RunSummary> = {}): RunSummary => ({
  run_id, graph_id: 'pr-review-loop/v1', status, final_node: null, total_tokens_in: 10, total_tokens_out: 2,
  created_at: T, updated_at: '2026-12-02T08:05:00Z', finished_at: null, receipt_sha256: null, ...extra,
})
const step = (i: number, verdict: string | null): RunStep => ({ step_index: i, node_id: i ? 'review' : 'build', round_num: 1, status: 'ok', verdict, tokens_in: 5, tokens_out: 1, receipt_sha256: 'a'.repeat(64), created_at: T })
const event = (kind: string, node: string | null, i: number | null): RunEvent => ({ kind, node_id: node, step_index: i, created_at: T })

describe('the spec names these five layouts', () => {
  it('runs table-log-drawer, workflows canvas-inspector, agents roster-sheet-split, a four-tab developer section, infra kpi-ribbon-table', () => {
    expect(DESIGN_SPEC.specHash).toBe('fnv1a-7e19f85e')
    expect(DESIGN_SPEC.spec.runs).toEqual({ layout: 'table-log-drawer', emptyPlaceholders: 'removed' })
    expect(DESIGN_SPEC.spec.workflows).toEqual({ name: 'Workflows', tabs: ['Blueprints', 'Schedules'], layout: 'canvas-inspector' })
    expect(DESIGN_SPEC.spec.agents).toEqual({ layout: 'roster-sheet-split', sheetTabs: ['Overview', 'Tools', 'Memory', 'Runs'] })
    expect(DESIGN_SPEC.spec.developer.tabs).toEqual(['REST API', 'MCP Tools', 'Webhooks', 'Architecture'])
    expect(DESIGN_SPEC.spec.infra).toEqual({ layout: 'kpi-ribbon-table' })
  })
})

describe('4A: /runs crisp table + slide-over log drawer', () => {
  it('makes every row open the drawer (click or Enter) and renders no drawer until one is picked', () => {
    const h = html(createElement(RunsBoard, { runs: [run('r-1', 'RUNNING'), run('r-2', 'DELIVERED')], asOf: '2026-12-02T08:10:00Z' }))
    expect(h.match(/class="runs-row"/g)).toHaveLength(2)
    expect(h).toMatch(/<tr[^>]*data-run-id="r-1"[^>]*tabindex="0"/)
    expect(h).not.toContain('role="dialog"')
    const board = src('src/components/RunsBoard.tsx')
    expect(board).toContain('onClick={() => setOpenId(r.run_id)}')
    expect(board).toContain("if (e.key === 'Enter' && e.target === e.currentTarget) setOpenId(r.run_id)")
    expect(board).toContain('<RunLogDrawer key={opened.run_id} run={opened}')
    // RunsBoard itself still reads nothing: the drawer does its one read
    expect(board).not.toMatch(/fetch\(|setInterval|setTimeout/)
  })

  it('is a labelled dialog with a close button, the run metadata and a direct link to /runs/<id>', () => {
    const r = run('r-ok', 'DELIVERED', { finished_at: '2026-12-02T08:03:05Z', receipt_sha256: 'b'.repeat(64), cost_usd: '0.42', current_node: 'review' })
    const ok = { state: 'ok' as const, steps: [step(0, null), step(1, 'PASS'), step(2, 'PASS')], steps_total: 3, events: [event('step_settled', 'review', 1), event('run_delivered', null, null)], events_total: 2 }
    const h = html(createElement(RunLogDrawer, { run: r, duration: '3m 05s', onClose: () => {}, initial: ok }))
    expect(h).toContain('role="dialog"')
    expect(h).toContain('aria-label="Run log drawer"')
    expect(h).toContain('data-testid="run-log-close"')
    expect(h).toContain('aria-label="Close"')
    for (const dt of ['Status', 'Workflow', 'Agent', 'Started', 'Duration', 'Tokens / Cost']) expect(h).toContain(`<dt>${dt}</dt>`)
    expect(h).toContain('3m 05s')
    expect(h).toContain('$0.42')
    expect(h).toContain('href="/runs/r-ok"')
    expect(h).toContain('PASS × 2')
    expect(h).toContain('data-testid="run-log-trace"')
    expect(h).toContain('2026-12-02 08:00:00 UTC  step_settled  (node review · step 1)')
    expect(h).toContain(`GET ${runDetailPath('r-ok')}`)
  })

  it('reads the run detail from the existing GET /api/v1/runs/<id> and closes on Escape', () => {
    expect(runDetailPath('a b')).toBe('/api/v1/runs/a%20b')
    expect(existsSync(at('src/app/api/v1/runs/[runId]/route.ts'))).toBe(true)
    const drawer = src('src/components/RunLogDrawer.tsx')
    expect(drawer).toContain('fetch(runDetailPath(run.run_id)')
    expect(drawer).toContain("if (e.key === 'Escape') onClose()")
    expect(drawer).not.toMatch(/setInterval|Math\.random/)
  })

  it('never fabricates a log: empty, refused and unavailable reads say so and draw no trace', () => {
    const r = run('r-new', 'RUNNING')
    const empty = html(createElement(RunLogDrawer, { run: r, duration: null, onClose: () => {}, initial: { state: 'ok', steps: [], steps_total: 0, events: [], events_total: 0 } }))
    expect(empty).toContain('No step recorded for this run.')
    expect(empty).toContain('No event recorded for this run.')
    expect(empty).not.toContain('data-testid="run-log-trace"')
    expect(empty).toContain('no cost reported')
    const refused = html(createElement(RunLogDrawer, { run: r, duration: null, onClose: () => {}, initial: runLogRead(404, { error: 'no such run' }) }))
    expect(refused).toContain('The run detail cannot be read (404): no such run.')
    expect(refused).not.toContain('<pre')
    expect(runLogRead(200, { available: false, reason: 'sign_in_off', detail: 'sign-in is off' })).toEqual({ state: 'unavailable', detail: 'sign-in is off' })
    expect(runLogRead(200, { nope: 1 })).toMatchObject({ state: 'error' })
    expect(runLogRead(200, { available: true, run: r, steps: [], steps_total: 0, events: [], events_total: 0 })).toEqual({ state: 'ok', steps: [], steps_total: 0, events: [], events_total: 0 })
    expect(verdictCounts([step(0, null), step(1, 'FAIL'), step(2, 'PASS'), step(3, 'FAIL')])).toEqual([['FAIL', 2], ['PASS', 1]])
    expect(traceLine({ ...event('agent_message', 'review', 2), message: { direction: 'out', message_id: 'm', from_run_id: 'a', to_run_id: 'b', from_agent: null, to_agent: null, channel: 'ops', message_type: null, summary: 'hello' } }))
      .toBe('2026-12-02 08:00:00 UTC  agent_message  (node review · step 2) — out ops: hello')
  })

  it('keeps the table full height and drops the dashed empty box', () => {
    const css = src('src/styles/workspace-v2.css')
    expect(css).toContain('.runs-board .runs-empty { border: 0;')
    expect(css).toMatch(/\.hub-sf-page \.runs-board \{ min-height: 100%;/)
    expect(css).toMatch(/\.rl-drawer \{ position: fixed;[^}]*right: 0;/)
    expect(src('src/app/runs/page.tsx')).toContain('className="hub-sf-page"')
  })
})

describe('5A: /loops Workflows [Blueprints | Schedules] canvas + floating inspector', () => {
  const saga = BUNDLED_GRAPHS.find((g) => g.name === 'saga-compensate.json')!

  it('summarises a blueprint from its topology: input, gates, outputs and agents', () => {
    const b = blueprintSummary(saga)
    expect(b.steps).toBe(saga.nodes.length)
    expect(b.edges).toBe(saga.edges.length)
    expect(b.input).toBe(saga.entry)
    expect(b.gates.every((g) => ['judge', 'diamond', 'ask'].includes(g.kind))).toBe(true)
    expect(b.gates.length).toBe(saga.nodes.filter((n) => ['judge', 'diamond', 'ask'].includes(n.kind)).length)
    expect(b.outputs.map((o) => o.id)).toEqual(saga.nodes.filter((n) => n.kind === 'deliver' || n.kind === 'abort').map((n) => n.id))
  })

  it('pins the inspector inside the canvas frame, after the drawing, with a collapse toggle and the Run link', () => {
    const h = html(createElement(LoopsExplorer, { graphs: [...BUNDLED_GRAPHS], source: 'bundled', initial: 'saga-compensate.json' }))
    const canvas = h.indexOf('data-testid="loops-canvas"')
    expect(canvas).toBeGreaterThan(0)
    expect(h.indexOf('data-testid="loop-graph"')).toBeGreaterThan(canvas)
    expect(h.indexOf('data-testid="loops-floating-inspector"')).toBeGreaterThan(h.indexOf('data-testid="loop-graph"'))
    expect(h).toContain('aria-label="Blueprint inspector" data-testid="loops-floating-inspector" data-open="true"')
    expect(h).toMatch(/aria-expanded="true" aria-controls="lx-insp-body" data-testid="loops-inspector-toggle"/)
    expect(h).toContain('aria-label="Collapse the blueprint inspector"')
    for (const h4 of ['Input', 'Gates', 'Outputs']) expect(h).toContain(`<h4>${h4}</h4>`)
    expect(h).toContain(`Enters at <code>${saga.entry}</code>`)
    expect(h).toMatch(/data-testid="loops-inspector-run" href="\/runs\?view=graph&amp;graph=saga-compensate\.json"/)
    expect(h).toContain('href="/loops?view=schedules"')
    const ex = src('src/components/LoopsExplorer.tsx')
    expect(ex).toContain("className={`lx-canvas${inspOpen ? '' : ' insp-collapsed'}`}")
    expect(ex).toContain('onClick={() => setInspOpen((o) => !o)}')
  })

  it('floats the card on a desktop and lets the canvas fill the main pane', () => {
    const css = src('src/styles/workspace-v2.css')
    expect(css).toMatch(/\.lx-canvas > \.lx-insp \{ position: absolute; z-index: 5; top: 0; right: 0;/)
    expect(css).toMatch(/\.hub-sf-page \.lx-main > \.lx-canvas \{ flex: 1 1 0; min-height: 0;/)
    expect(css).toContain('.lx-canvas.insp-collapsed .lg-inspector { display: none; }')
  })

  it('keeps the Workflows naming: no Loops / Graphs headline left on the page', () => {
    const h = html(createElement(LoopsExplorer, { graphs: [...BUNDLED_GRAPHS], source: 'bundled' }))
    expect(h).toContain('aria-label="Workflow blueprints"')
    expect(h).toContain('aria-label="Blueprint list"')
    expect(h).not.toContain('Open runs of this graph')
    expect(h).not.toContain('aria-label="Loop graphs"')
    expect(html(createElement(LoopsExplorer, { graphs: [], source: 'bundled' }))).toContain('No workflow blueprint can be drawn.')
    const ws = src('src/components/LoopsWorkspaceClient.tsx')
    expect(ws).toContain("label: 'Blueprints'")
    expect(ws).toContain("label: 'Schedules'")
    expect(ws).toContain('ariaLabel="Workflows views"')
  })
})

const wbAgent = (over: Partial<WbAgent>): WbAgent => ({
  agent_id: 'builder', display_name: 'Builder', handle: '@builder', role: 'Builds the change', status: 'running', owner: 'lab', soul_md: 'Careful and small.', rules: ['never push to main'],
  skills: ['tdd'], tools: ['work_get'], primary_model: 'claude-sonnet-5', fallback_model: null, rpm_limit: 30, daily_tokens_limit: 100000, daily_cost_usd_limit: null,
  max_delegation_depth: 1, box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false, version: 3, created_at: T, updated_at: T, connector_ids: ['github'], ...over,
})
const OFF: WorkbenchView = { state: 'off', canWrite: false, agents: null, providers: null, models: null, usage: null, notes: {} }
const ON: WorkbenchView = { state: 'on', canWrite: false, agents: [wbAgent({})], providers: [], models: [], usage: null, notes: {} }
const SHEETS = [
  { id: 'builder', name: 'Builder sheet', purpose: 'Meant to build', model: 'm1', skills: ['plan'], tools: ['git'] },
  { id: 'reviewer', name: 'Reviewer', purpose: 'Reviews a change', model: null, skills: [], tools: ['github_read'] },
]

describe('6A: /agents master-detail, compact roster + tabbed sheet', () => {
  it('merges the workbench and the sheets into one roster row per id', () => {
    const off = rosterEntries(null, SHEETS)
    expect(off.map((e) => [e.id, e.sheet, e.workbench])).toEqual([['builder', true, false], ['reviewer', true, false]])
    const on = rosterEntries([wbAgent({})], SHEETS)
    expect(on.find((e) => e.id === 'builder')).toMatchObject({ name: 'Builder', status: 'running', model: 'claude-sonnet-5', tools: ['work_get'], connectors: ['github'], sheet: true, workbench: true })
    expect(rosterEntries([wbAgent({ agent_id: 'solo', display_name: 'Solo', tools: [] })], []).map((e) => [e.id, e.sheet])).toEqual([['solo', false]])
  })

  it('lists only the runs of loops with a step run as the agent', () => {
    const map = [{ id: 'pr-review-loop/v1', name: 'pr-review-loop.json', nodes: { review: 'reviewer' } }]
    const runs = [run('a', 'DELIVERED'), run('b', 'FAILED', { graph_id: 'other/v1' })]
    expect(agentRuns(runs, map, 'Reviewer').map((r) => r.run_id)).toEqual(['a'])
    expect(agentRuns(runs, map, 'builder')).toEqual([])
    expect(agentRuns(null, map, 'reviewer')).toEqual([])
    expect(graphAgents(BUNDLED_GRAPHS).length).toBeGreaterThan(0)
  })

  it('renders the live roster card grid by default with a Cards | Split Sheet toggle, and Split Sheet renders Overview | Tools | Memory | Runs', () => {
    expect(SHEET_TABS.map((t) => t.label)).toEqual(DESIGN_SPEC.spec.agents.sheetTabs)
    const cards = html(createElement(AgentsStudioClient, { view: OFF, sheets: SHEETS, sheetsNote: null, roster: createElement('p', null, 'deck') }))
    expect(cards).toContain('data-testid="agents-roster-pane"')
    expect(cards).toContain('data-testid="agents-roster-layout"')
    expect(cards).toMatch(/aria-pressed="true"[^>]*data-testid="agents-layout-cards"/)
    expect(cards).toContain('data-testid="agents-cards-pane"')
    expect(cards).toContain('<p>deck</p>')
    expect(cards).not.toContain('data-testid="agents-master-detail"')

    const h = html(createElement(AgentsStudioClient, { view: OFF, sheets: SHEETS, sheetsNote: null, initialLayout: 'sheet', roster: createElement('p', null, 'deck') }))
    expect(h).toContain('data-testid="agents-roster-pane"')
    expect(h).toMatch(/class="ag-md hub-sf-split" data-testid="agents-master-detail"/)
    expect(h.indexOf('data-testid="agents-roster-list"')).toBeLessThan(h.indexOf('data-testid="agents-sheet-panel"'))
    expect(h.match(/data-roster-agent="/g)).toHaveLength(2)
    expect(h).toMatch(/aria-current="true" data-roster-agent="builder"/)
    for (const t of ['overview', 'tools', 'memory', 'runs']) expect(h).toContain(`data-sheet-tab="${t}"`)
    expect(h).toMatch(/role="tab" id="ag-md-tab-overview" aria-selected="true"/)
    expect(h).toContain('data-testid="agents-sheet-link" href="/agents/builder"')
    expect(h).toContain('Meant to build')
  })

  it('shows a workbench agent with its ceilings, and an agent without a sheet links to the studio, not a 404', () => {
    const h = html(createElement(AgentsStudioClient, { view: ON, sheets: SHEETS, sheetsNote: null, initialLayout: 'sheet', roster: createElement('p', null, 'deck') }))
    expect(h).toContain('30 req/min · 100,000 tokens/day')
    expect(h).toContain('k8s-job on c1')
    const solo = html(createElement(AgentRosterSheet, { entries: rosterEntries([wbAgent({ agent_id: 'solo', display_name: 'Solo' })], []), workbench: [wbAgent({ agent_id: 'solo', display_name: 'Solo' })], runs: [], map: [], onEdit: () => {} }))
    expect(solo).not.toContain('href="/agents/solo"')
    expect(solo).toContain('No catalog sheet')
    expect(solo).toContain('Edit in studio')
  })

  it('keeps ?view=graph and ?view=builder and the /agents/[agent] route, all Screenfit', () => {
    const graph = html(createElement(AgentsStudioClient, { view: OFF, sheets: [], sheetsNote: null, initialView: 'graph', roster: createElement('p', null, 'deck') }))
    expect(graph).toContain('id="agents-panel-graph"')
    expect(graph).not.toContain('data-testid="agents-master-detail"')
    const builder = html(createElement(AgentsStudioClient, { view: OFF, sheets: [], sheetsNote: null, initialView: 'builder', roster: createElement('p', null, 'deck'), builder: createElement('p', null, 'forge') }))
    expect(builder).toContain('data-testid="agents-profile-builder"')
    expect(src('src/app/agents/[agent]/page.tsx')).toContain('className="hub-sf-page"')
    expect(src('src/app/agents/page.tsx')).toContain('agentGraphs={map}')
    const css = src('src/styles/workspace-v2.css')
    expect(css).toContain('.hub-sf-page .ag-md.hub-sf-split { grid-template-columns: 260px minmax(0, 1fr); }')
  })
})

describe('7A: the Developer section [REST API | MCP Tools | Webhooks | Architecture]', () => {
  it('parses all four ?view= values outside any client module', () => {
    expect(parseDeveloperView(undefined)).toBe('rest')
    expect(parseDeveloperView('mcp')).toBe('mcp')
    expect(parseDeveloperView('Webhooks')).toBe('webhooks')
    expect(parseDeveloperView('triggers')).toBe('webhooks')
    expect(parseDeveloperView('architecture')).toBe('architecture')
    expect(parseDeveloperView('nope')).toBe('rest')
    expect(src('src/lib/page-views.ts').slice(0, 200)).not.toMatch(/^['"]use client['"]/m)
    expect(src('src/app/developer/api/page.tsx')).toContain("import { parseDeveloperView } from '@/lib/page-views'")
  })

  it('draws the four top-bar tabs in the spec order', async () => {
    const h = html(await DeveloperApiPage({ searchParams: Promise.resolve({}) }))
    const labels = [...h.matchAll(/id="dev-tab-([a-z]+)"/g)].map((m) => m[1])
    expect(labels).toEqual(['rest', 'mcp', 'webhooks', 'architecture'])
    for (const l of DESIGN_SPEC.spec.developer.tabs) expect(h).toContain(`>${l}</span>`)
    expect(h).toContain('data-active-view="rest"')
  })

  it('Webhooks: says no webhook is sent or received and lists only real trigger operations from the checked REST list', async () => {
    const triggers = triggerOperations(API_SURFACE)
    expect(triggers.map((o) => `${o.method} ${o.path}`)).toEqual([
      'POST /api/v1/runs', 'POST /api/v1/runs/{runId}/steer', 'POST /api/v1/runs/{runId}/approve', 'POST /api/v1/runs/{runId}/resume', 'POST /api/v1/runs/{runId}/fork',
      'POST /api/v1/workbench/schedules', 'PATCH /api/v1/workbench/schedules/{scheduleId}', 'DELETE /api/v1/workbench/schedules/{scheduleId}', 'POST /api/v1/workbench/schedules/{scheduleId}/trigger',
    ])
    for (const t of triggers) expect(API_SURFACE).toContain(t)
    const h = html(await DeveloperApiPage({ searchParams: Promise.resolve({ view: 'webhooks' }) }))
    expect(h).toContain('data-testid="developer-webhooks"')
    expect(h).toContain('No webhooks are sent or received.')
    expect(h).toContain('no delivery log and no signing secret')
    expect(h.match(/data-trigger-op="/g)).toHaveLength(triggers.length)
    expect(h).toMatch(/hub-sf-scroll[^"]*" data-testid="developer-webhooks-scroll"/)
    for (const c of TRIGGER_CONTRACT) expect(h).toContain(c.refusal)
    // the contract is the one the routes enforce
    const lc = src('src/lib/loop-control.ts'), sc = src('src/lib/schedules-control.ts')
    for (const code of ['loop_control_not_configured', 'forbidden_cross_origin', 'sign_in_required', 'forbidden_admin_required']) {
      expect(lc + sc, code).toContain(code)
    }
    expect(lc).toContain('X-Central-Hub-Action: 1')
  })

  it('Architecture: a compact control-plane summary that deep-links /harness', async () => {
    const h = html(await DeveloperApiPage({ searchParams: Promise.resolve({ view: 'architecture' }) }))
    expect(h).toContain('data-testid="developer-architecture"')
    expect(h).toContain('data-testid="developer-architecture-harness" href="/harness"')
    expect(h).toContain('href="/harness?view=c4"')
    expect(h.match(/data-control-plane="/g)).toHaveLength(4)
    expect(h).toContain(`${API_SURFACE.length} REST operations`)
    expect(h).toContain('39 <code>hub-mcp</code> tools (14 admin-gated)')
  })
})

const tile = (id: HealthTile['id'], state: HealthTile['state'], facts: HealthTile['facts'] = []): HealthTile => ({
  id, label: id, brand: '', state, badge: state, honesty: 'test', summary: '', facts, bars: [], services: [], callout: null, href: '/systems',
})
const row = (id: string, name: string, type: FleetRow['type'], status: FleetRow['status']): FleetRow => ({
  id, name, type, host: 'h', status, statusLabel: status, cpu: null, mem: null, disk: null, metrics: '', source: 'test', detail: '', href: '/systems',
})
const TILES = [tile('c1', 'live'), tile('vps', 'configured', [{ label: 'vps-egress proxy', value: 'configured' }]), tile('hypervisor', 'live'), tile('edge', 'design')]
const ROWS = [
  row('px:n1', 'pve1', 'Node', 'up'), row('px:n2', 'pve2', 'Node', 'down'), row('c1:a', 'loop-engine', 'Pod', 'up'), row('c1:b', 'hub-mcp', 'Pod', 'up'),
  row('vps:c', 'Caddy', 'Container', 'configured'), row('vps:v', 'Valkey', 'Container', 'unknown'),
]

describe('8A: /systems 4-KPI host ribbon + full-height fleet table', () => {
  it('counts the four KPIs only from the tiles and rows the page passed', () => {
    const k = hostKpis(TILES, ROWS)
    expect(k.map((x) => x.label)).toEqual(['Hosts Online', 'Active Services', 'GPU / Local LLM', 'Tailnet / Egress'])
    expect(k[0]).toMatchObject({ value: '2/3', state: 'configured' })
    expect(k[0].detail).toContain('1/2 Proxmox nodes up')
    expect(k[1]).toMatchObject({ value: '2/4', detail: '1 configured · 0 down' })
    expect(k[2]).toMatchObject({ value: 'Not read', state: 'off', detail: 'no GPU or local-LLM host in this read' })
    expect(k[3]).toMatchObject({ value: 'Egress configured', state: 'configured' })
    expect(k[3].detail).toContain('tailnet not probed')
    const gpu = hostKpis(TILES, [...ROWS, row('px:g', 'gpu-llama', 'VM', 'up')])
    expect(gpu[2]).toMatchObject({ value: '1/1', state: 'live', detail: 'gpu-llama' })
    const none = hostKpis([], [])
    expect(none.map((x) => x.value)).toEqual(['—', '—', 'Not read', 'Not read'])
  })

  it('draws the ribbon above the fleet table, keeps the four host tiles folded in between, and the table fills the rest', () => {
    const h = html(createElement(SystemsCommandView, { tiles: TILES, rows: ROWS }))
    const ribbon = h.indexOf('data-testid="systems-kpi-ribbon"')
    expect(ribbon).toBeGreaterThan(0)
    expect(h.match(/data-kpi="/g)).toHaveLength(4)
    expect(ribbon).toBeLessThan(h.indexOf('data-testid="fleet-table"'))
    expect(h).toContain('data-kpi="hosts" data-state="configured"')
    expect(h).toContain('<b>2/3</b>')
    expect(h.match(/data-health="/g)).toHaveLength(4)
    expect(h).toMatch(/<details class="scc-hosts" data-testid="systems-host-tiles"><summary>/)
    expect(h.match(/data-row="/g)).toHaveLength(ROWS.length)
    const css = src('src/styles/workspace-v2.css')
    expect(css).toContain('.scc-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));')
    expect(css).toMatch(/\.hub-sf-page \.scc-fleet \{ flex: 1 1 0; min-height: 0;/)
    expect(src('src/components/SystemsCommandView.tsx')).toContain('className="scc hub-sf-fill"')
  })
})

describe('guardrails for the changed files', () => {
  const files = [
    'src/components/RunsBoard.tsx', 'src/components/RunLogDrawer.tsx', 'src/components/LoopsExplorer.tsx', 'src/lib/loop-explorer-helpers.ts', 'src/components/AgentsStudioClient.tsx',
    'src/components/AgentRosterSheet.tsx', 'src/lib/agent-roster.ts', 'src/app/agents/page.tsx', 'src/components/DeveloperApiClient.tsx', 'src/app/developer/api/page.tsx', 'src/lib/page-views.ts',
    'src/components/SystemsCommandView.tsx', 'src/lib/systems-view-helpers.ts', 'src/styles/workspace-v2.css',
  ]
  it('names no hex colour and leaks nothing private', () => {
    const LEAK = new RegExp(['/' + 'Users/', 'agent-' + 'notebook', 'ts' + '\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJ' + 'on\\b'].join('|'))
    for (const f of files) {
      expect(src(f), f).not.toMatch(HEX)
      expect(LEAK.test(src(f)), f).toBe(false)
    }
  })
  it('adds no runtime dependency', () => {
    const pkg = JSON.parse(src('package.json'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@xterm/addon-fit', '@xterm/xterm', 'lucide-react', 'marked', 'next', 'pg', 'react', 'react-dom', 'yaml'])
  })
})
