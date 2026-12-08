// Spec 0076: /studio as a dashboard and page builder. The workspace of pages (tabs, add, rename, delete, the v1 layout
// taken in, import and export), the nine data widgets drawn from spec 0062's recording of real loop-engine runs and
// runtime facts, the slicer that cuts them, the span control, Edit and Preview, the diagram parser and the Markdown
// callout's escaping.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Fact, RunStep, RunSummary } from '@/lib/hub'
import { runMessage } from '@/lib/runs'
import { fromFacts, fromRunDetail, fromRuns, mergeActivity, type HubActivityEvent } from '@/lib/hub-activity-stream'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { systemsMapModel } from '@/lib/systems-map'
import { HUB_MCP_TOOL_COUNT } from '@/lib/workbench-catalog'
import {
  CATEGORIES, MAX_PAGES, NO_SLICE, PAGE_TEMPLATES, PRESETS, SPANS, STUDIO_KEY, WIDGETS, WIDGET_IDS, WORKSPACE_KEY, activePage, addCard, addPage, applySlicer,
  barModel, defaultWorkspace, duplicateCard, exportWorkspace, importStudio, kpiModel, layoutDiagram, moveCard, nudgeCard, openPage, parseDiagram,
  parseWorkspace, presetLayout, removeCard, removePage, renamePage, renderMarkdown, slicerOptions, sortSearch, sparkSeries, tableModel, updateCard,
  type StudioAgent, type StudioFact, type StudioRun, type StudioSet, type StudioTask,
} from '@/lib/studio'
import { DashboardStudio, type StudioData } from '@/components/DashboardStudio'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

// --- the recording (as spec 0066 reads it) --------------------------------------------------------------------------------

interface RawEvent { kind: string; node_id: string | null; step_index: number | null; created_at: string; body?: unknown }
interface Recording { runs: RunSummary[]; details: Record<string, { steps: RunStep[]; events: RawEvent[] }>; runtime_facts: Fact[] }
const REC: Recording = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'recorded', 'loop-engine-runs.json'), 'utf8'))
const recEvents = (id: string) => REC.details[id].events.map((e) => {
  const message = runMessage(e.kind, e.body)
  return { kind: e.kind, node_id: e.node_id, step_index: e.step_index, created_at: e.created_at, ...(message ? { message } : {}) }
})
const EVENTS: HubActivityEvent[] = mergeActivity(
  [...fromRuns(REC.runs), ...REC.runs.flatMap((run) => fromRunDetail({ run, steps: REC.details[run.run_id].steps, events: recEvents(run.run_id) }))],
  fromFacts(REC.runtime_facts),
)
const NOW = Math.max(...REC.runs.map((r) => Date.parse(r.updated_at)), ...REC.runtime_facts.map((f) => Date.parse(f.recorded_at))) + 60_000
const RUNS: StudioRun[] = REC.runs.map((r) => ({ id: r.run_id, graph: r.graph_id, status: r.status, created: r.created_at, updated: r.updated_at, tokens: r.total_tokens_in + r.total_tokens_out, receipt: Boolean(r.receipt_sha256) }))
const FACTS: StudioFact[] = REC.runtime_facts.map((f) => ({ id: f.fact_id, subject: f.subject_id, subjectLabel: null, predicate: f.predicate, object: f.object_value, grade: f.trust_grade, recorded: f.recorded_at }))
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString()
// Two board tasks and two workbench agents in the shapes the page maps them to (the recording holds neither).
const TASKS: StudioTask[] = [
  { id: 't-1', title: 'Wire the slicer', status: 'in_progress', priority: 'p1', assignee: 'builder', updated: day(0.2) },
  { id: 't-2', title: 'Review the diagram', status: 'blocked', priority: 'p2', assignee: 'reviewer', updated: day(12) },
]
const AGENTS: StudioAgent[] = [
  { id: 'builder', name: 'Builder', status: 'running', model: 'open-model-a', box: 'docker', from: 'workbench' },
  { id: 'reviewer', name: 'Reviewer', status: 'paused', model: null, box: null, from: 'workbench' },
]
const SET: StudioSet = { runs: RUNS, facts: FACTS, tasks: TASKS, agents: AGENTS, events: EVENTS.map((e) => ({ id: e.id, at: e.at, agent: e.agent, verb: e.verb, target: e.target, status: e.status, verdict: e.verdict, runId: e.runId })) }
const DATA: StudioData = {
  now: NOW, poll: false, events: EVENTS, asksKnown: true,
  map: systemsMapModel(BUNDLED_GRAPHS, { graphs: 19, source: 'bundled', tools: HUB_MCP_TOOL_COUNT, facts: FACTS.length, notes: null }),
  kpis: [{ label: 'Agents', known: true, shown: '2', detail: 'workbench', href: '/agents' }],
  graphs: 19, facts: null, notebook: { connected: false, reason: 'the notebook is not connected' },
  c4: { mcpTools: 29, mcpAdminTools: 11, loopGraphs: 19 }, topologies: [...BUNDLED_GRAPHS], spend: { spent: null, cap: null, known: false },
  runs: RUNS, factRows: FACTS, tasks: TASKS, agents: AGENTS,
}
const NEW = ['slicer', 'diagram', 'data_table', 'kpi_spark', 'bar_chart', 'fleet_strip', 'mini_graph', 'activity_feed', 'markdown'] as const

describe('the widget catalog (spec 0076)', () => {
  it('adds nine data widgets to spec 0066\'s twelve, each on a picker shelf', () => {
    expect(WIDGET_IDS).toHaveLength(21)
    for (const id of NEW) expect(WIDGET_IDS).toContain(id)
    expect([...CATEGORIES]).toEqual(['filters', 'charts', 'tables', 'diagrams', 'panels', 'notes'])
    for (const id of WIDGET_IDS) expect(CATEGORIES).toContain(WIDGETS[id].category)
    expect(SPANS.map((s) => `${s.label}=${s.w}`)).toEqual(['1 col=3', '2 col=6', '3 col=9', 'Full=12'])
  })
  it('draws every new widget on a page from the recorded data, with its own test hooks', () => {
    let l = presetLayout('blank')
    for (const id of NEW) l = addCard(l, id)
    const ws = { ...defaultWorkspace(), pages: [{ ...l, id: 'page-1', slicer: { ...NO_SLICE } }], active: 'page-1' }
    const h = html(createElement(DashboardStudio, { data: DATA, initialWorkspace: ws }))
    for (const id of NEW) expect(h, id).toContain(`data-widget="${id}"`)
    for (const id of ['studio-tabs', 'studio-mode', 'studio-picker', 'studio-slicer', 'studio-import']) expect(h, id).toContain(`data-testid="${id}"`)
    expect(h).toContain(`>${RUNS.length.toLocaleString('en-US')}</strong>`)  // the KPI's runs count
    expect(h).toContain(RUNS[0].id)  // the table's first run
    expect(h).toContain('>Builder</a>')  // the fleet strip
    expect(h).toContain('class="st-mini-graph"')
    expect(h).toMatch(/data-nodes="\d+" data-edges="\d+"/)  // the diagram's preset drawn
    expect(h).toContain('class="st-callout tone-note"')
  })
  it('says so when a list cannot be read, never drawing it as zero', () => {
    let l = presetLayout('blank')
    for (const id of ['data_table', 'fleet_strip', 'mini_graph'] as const) l = addCard(l, id)
    const ws = { version: 2 as const, pages: [{ ...l, id: 'page-1', slicer: { ...NO_SLICE } }], active: 'page-1' }
    const h = html(createElement(DashboardStudio, { data: { ...DATA, runs: null, agents: null, factRows: null }, initialWorkspace: ws }))
    for (const what of ['The runs list', 'The agent list', 'The fact graph']) expect(h).toContain(`<strong>${what} cannot be read.</strong>`)
    expect(kpiModel('runs', { ...SET, runs: null }, NOW)).toMatchObject({ value: null, detail: 'the runs cannot be read' })
    expect(tableModel('facts', { ...SET, facts: null })).toBeNull()
    expect(barModel('grades', { ...SET, facts: null })).toBeNull()
  })
})

describe('the slicer (spec 0076)', () => {
  it('offers only values the data holds', () => {
    const o = slicerOptions(SET)
    expect(o.status).toEqual([...new Set(RUNS.map((r) => r.status))].sort())
    expect(o.grade).toEqual(['measured_live'])
    expect(o.agent).toEqual(['builder', 'reviewer'])
  })
  it('cuts runs by status, facts by grade, tasks and agents by agent, and everything by time', () => {
    const paused = applySlicer(SET, { ...NO_SLICE, status: 'PAUSED_ASK' }, NOW)
    expect(paused.runs!.map((r) => r.status)).toEqual(RUNS.filter((r) => r.status === 'PAUSED_ASK').map(() => 'PAUSED_ASK'))
    expect(paused.runs!.length).toBeGreaterThan(0)
    expect(paused.runs!.length).toBeLessThan(RUNS.length)
    expect(applySlicer(SET, { ...NO_SLICE, grade: 'inferred' }, NOW).facts).toEqual([])
    const builder = applySlicer(SET, { ...NO_SLICE, agent: 'builder' }, NOW)
    expect(builder.agents!.map((a) => a.id)).toEqual(['builder'])
    expect(builder.tasks!.map((t) => t.id)).toEqual(['t-1'])
    expect(applySlicer(SET, { ...NO_SLICE, window: '7d' }, NOW).tasks!.map((t) => t.id)).toEqual(['t-1'])
    expect(applySlicer(SET, { ...NO_SLICE, window: '24h' }, NOW + 3 * 86_400_000).runs).toEqual([])
    expect(applySlicer({ ...SET, runs: null }, NO_SLICE, NOW).runs).toBeNull()
  })
  it('a page\'s slicer redraws its data widgets with the cut', () => {
    const l = addCard(addCard(presetLayout('blank'), 'slicer'), 'data_table')
    const page = (status: string) => ({ version: 2 as const, active: 'page-1', pages: [{ ...l, id: 'page-1', slicer: { ...NO_SLICE, status } }] })
    const all = html(createElement(DashboardStudio, { data: DATA, initialWorkspace: page('all') }))
    const cut = html(createElement(DashboardStudio, { data: DATA, initialWorkspace: page('PAUSED_ASK') }))
    const delivered = RUNS.find((r) => r.status === 'DELIVERED')!.id
    expect(all).toContain(`>${delivered}</a>`); expect(cut).not.toContain(`>${delivered}</a>`)
    expect(cut).toContain('data-testid="studio-slicer" data-active="1"')
  })
  it('counts a sparkline per day and models KPIs, bars and tables from the data', () => {
    expect(sparkSeries([day(0), day(0.5), day(1.5), day(6.5), day(9)], NOW)).toEqual([1, 0, 0, 0, 0, 1, 2])
    const k = kpiModel('delivered', SET, NOW)
    expect(k.value).toBe(RUNS.filter((r) => r.status === 'DELIVERED').length)
    expect(k.series.reduce((a, b) => a + b, 0)).toBe(k.value)
    const bars = barModel('run_status', SET)!
    expect(bars.reduce((a, b) => a + b.value, 0)).toBe(RUNS.length)
    expect(bars.find((b) => b.label === 'DELIVERED')!.tone).toBe('ok')
    const t = tableModel('tasks', SET)!
    expect(sortSearch(t.rows, '', 1, 'asc').map((r) => r.key)).toEqual(['t-2', 't-1'])
    expect(sortSearch(t.rows, 'slicer', null, 'asc').map((r) => r.key)).toEqual(['t-1'])
    const runs = tableModel('runs', SET)!
    const byTokens = sortSearch(runs.rows, '', 3, 'desc').map((r) => r.cells[3] as number)
    expect(byTokens).toEqual([...byTokens].sort((a, b) => b - a))
  })
})

describe('the builder\'s controls (spec 0076)', () => {
  it('spans a card over 1, 2 or 3 columns or the full row, reorders, duplicates and removes it', () => {
    const l = addCard(addCard(presetLayout('blank'), 'kpi_spark'), 'bar_chart')
    for (const s of SPANS) expect(updateCard(l, 'kpi_spark-1', { w: s.w }).cards[0].w).toBe(s.w)
    expect(nudgeCard(l, 'kpi_spark-1', 1).cards.map((c) => c.id)).toEqual(['bar_chart-1', 'kpi_spark-1'])
    expect(moveCard(l, 'bar_chart-1', 'kpi_spark-1').cards.map((c) => c.id)).toEqual(['bar_chart-1', 'kpi_spark-1'])
    const d = duplicateCard(updateCard(l, 'bar_chart-1', { config: { source: 'grades' } }), 'bar_chart-1')
    expect(d.cards.map((c) => `${c.id}:${c.config?.source}`)).toEqual(['kpi_spark-1:undefined', 'bar_chart-1:grades', 'bar_chart-2:grades'])
    expect(removeCard(d, 'bar_chart-1').cards).toHaveLength(2)
    expect(updateCard(l, 'bar_chart-1', { config: { source: 'evil' } }).cards[1].config).toEqual({ source: 'run_status' })
  })
  it('Edit shows every tool and the picker; Preview hides them and lets the grid fill the width', () => {
    const edit = html(createElement(DashboardStudio, { data: DATA }))
    expect(edit).toContain('data-mode="edit"')
    expect(edit).toMatch(/role="group" aria-label="Span"/)
    for (const s of SPANS) expect(edit).toContain(`>${s.label}</button>`)
    expect(edit).toContain('aria-label="Move Runs left"')
    expect(edit).toContain('data-testid="studio-picker"')
    expect(edit).toContain('class="studio-main"')
    const preview = html(createElement(DashboardStudio, { data: DATA, initialMode: 'preview' }))
    expect(preview).toContain('data-mode="preview"')
    for (const gone of ['aria-label="Span"', 'studio-grip', 'data-testid="studio-picker"', 'Duplicate ', 'studio-drop']) expect(preview).not.toContain(gone)
    expect(preview).toContain('class="studio-main no-palette"')
    expect(src('src/styles/studio.css')).toContain('.studio-main.no-palette { grid-template-columns: minmax(0, 1fr); }')
  })
})

describe('the workspace of pages (spec 0076)', () => {
  it('opens on three starter pages, as tabs', () => {
    const ws = defaultWorkspace()
    expect(ws.pages.map((p) => p.name)).toEqual(['Command Overview', 'Infra & Fleet Health', 'Research & Knowledge'])
    expect(ws.pages.map((p) => p.preset)).toEqual([...PAGE_TEMPLATES])
    expect(activePage(ws).id).toBe('page-1')
    for (const p of ws.pages) expect(p.cards.filter((c) => c.widget === 'slicer')).toHaveLength(1)
    expect(PRESETS.slice(0, 3).map((p) => p.id)).toEqual([...PAGE_TEMPLATES])
    const h = html(createElement(DashboardStudio, { data: DATA }))
    expect(h.match(/role="tab"/g)).toHaveLength(3)
    expect(WORKSPACE_KEY).toBe('central-hub-studio-v2')
  })
  it('adds, renames, opens and removes pages, never the last, never changing the one passed in', () => {
    const ws = defaultWorkspace()
    const a = addPage(ws, 'sre-systems')
    expect(ws.pages).toHaveLength(3)
    expect(a.pages.map((p) => p.id)).toEqual(['page-1', 'page-2', 'page-3', 'page-4'])
    expect(activePage(a)).toMatchObject({ id: 'page-4', name: 'SRE Systems', preset: 'sre-systems' })
    expect(activePage(addPage(ws)).name).toBe('Page 4')
    expect(renamePage(a, 'page-4', 'Ops\u0007 wall').pages[3].name).toBe('Ops wall')
    expect(openPage(a, 'page-2').active).toBe('page-2'); expect(openPage(a, 'nope')).toBe(a)
    const r = removePage(a, 'page-4')
    expect(r.pages).toHaveLength(3); expect(r.active).toBe('page-3')
    let one = ws
    for (const p of ws.pages) one = removePage(one, p.id)
    expect(one.pages).toHaveLength(1)
    let many = ws
    for (let i = 0; i < MAX_PAGES + 4; i++) many = addPage(many)
    expect(many.pages).toHaveLength(MAX_PAGES)
  })
  it('takes spec 0066\'s v1 layout in as a page, and checks a workspace page by page', () => {
    expect(STUDIO_KEY).toBe('central-hub-studio-v1')
    const v1 = parseWorkspace(JSON.stringify(presetLayout('focus-desk')))!
    expect(v1.pages).toHaveLength(1)
    expect(v1.pages[0]).toMatchObject({ id: 'page-1', name: 'Focus Desk', slicer: NO_SLICE })
    expect(parseWorkspace(null)).toBeNull(); expect(parseWorkspace('nope')).toBeNull(); expect(parseWorkspace('{"version":3,"pages":[]}')).toBeNull()
    const w = parseWorkspace(JSON.stringify({ version: 2, active: 'page-99', pages: [
      { id: 'page-2', name: 'A', preset: 'blank', cards: [{ id: 'slicer-1', widget: 'slicer', w: 12, h: 'sm' }, { widget: 'evil' }, { widget: 'markdown', w: 7, h: 'xl', config: { tone: 'shout', text: 'Hi', extra: 'x' } }], slicer: { window: '7d', status: 'DROP TABLE', grade: 'sourced' } },
      { id: 'page-2', name: 'B', cards: [] }, 'junk',
      ...Array.from({ length: MAX_PAGES + 3 }, () => ({ name: 'more', cards: [] })),
    ] }))!
    expect(w.pages).toHaveLength(MAX_PAGES)
    expect(w.active).toBe('page-2')
    expect(w.pages[1].id).not.toBe('page-2')
    expect(w.pages[0].cards.map((c) => `${c.widget} ${c.w} ${c.h}`)).toEqual(['slicer 12 sm', 'markdown 6 sm'])
    expect(w.pages[0].cards[1].config).toEqual({ text: 'Hi' })
    expect(w.pages[0].slicer).toEqual({ window: '7d', status: 'all', grade: 'sourced', agent: 'all' })
  })
  it('exports the workspace as JSON and imports it back; a layout joins as a page; bad JSON is refused with the reason', () => {
    const ws = addPage(defaultWorkspace(), 'morning-briefing')
    const back = importStudio(defaultWorkspace(), exportWorkspace(ws))
    expect(back.ok && back.workspace).toEqual(ws)
    const one = importStudio(ws, JSON.stringify(presetLayout('focus-desk')))
    expect(one.ok && activePage(one.workspace).name).toBe('Focus Desk')
    expect(one.ok && one.added).toBe(1)
    expect(importStudio(ws, '{oops')).toEqual({ ok: false, error: 'This is not valid JSON.' })
    expect(importStudio(ws, '{"version":2,"pages":[]}')).toEqual({ ok: false, error: 'This workspace has no page the studio can read.' })
    expect(importStudio(ws, '[1,2]')).toEqual({ ok: false, error: 'Expected a studio layout (version 1) or workspace (version 2).' })
  })
})

describe('the diagram and the callout (spec 0076)', () => {
  it('parses a Mermaid-style flowchart: direction, labelled nodes, piped and colon labels, dashed edges, errors', () => {
    const d = parseDiagram('graph TD\n%% a comment\nplan[Plan it] --> work\nwork -->|FAIL| plan\nwork --> done(Done): PASS\nwork -.-> db[(facts-db)]\n!!bad!!')
    expect(d.dir).toBe('TD')
    expect(d.nodes).toEqual([{ id: 'plan', label: 'Plan it' }, { id: 'work', label: 'work' }, { id: 'done', label: 'Done' }, { id: 'db', label: 'facts-db' }])
    expect(d.edges.map((e) => `${e.from}>${e.to}:${e.label}:${e.dashed}`)).toEqual(['plan>work::false', 'work>plan:FAIL:false', 'work>done:PASS:false', 'work>db::true'])
    expect(d.errors).toHaveLength(1)
    const l = layoutDiagram(d)
    expect(l.edges.find((e) => e.key.startsWith('work>plan'))!.back).toBe(true)
    for (const n of l.nodes) { expect(n.x + n.w).toBeLessThanOrEqual(l.width); expect(n.y + n.h).toBeLessThanOrEqual(l.height) }
    for (const [i, a] of l.nodes.entries()) for (const b of l.nodes.slice(i + 1)) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true)
    expect(parseDiagram('preset:hub').nodes.map((n) => n.id)).toContain('le')
    expect(parseDiagram('preset:nope').nodes).toEqual([])
  })
  it('escapes every character of HTML before adding its own tags', () => {
    const out = renderMarkdown('# Title\n\n<script>alert(1)</script>\n- **bold** and `code`\n- [ok](/facts) [bad](javascript:alert(1)) <img src=x onerror=alert(1)>')
    expect(out).not.toMatch(/<script|<img|javascript:alert\(1\)">/)
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(out).toContain('<h3>Title</h3>')
    expect(out).toContain('<li><strong>bold</strong> and <code>code</code></li>')
    expect(out).toContain('<a href="/facts">ok</a>')
    expect(out).toContain('[bad](javascript:alert(1))')
    // A protocol-relative link would leave the hub for another host: it stays text.
    expect(renderMarkdown('[x](//evil.example/a) [y](/\\evil.example)')).not.toContain('<a ')
    const h = html(createElement(DashboardStudio, { data: DATA, initialWorkspace: { version: 2, active: 'page-1', pages: [{ ...updateCard(addCard(presetLayout('blank'), 'markdown'), 'markdown-1', { config: { text: '<script>x()</script>', tone: 'alert' } }), id: 'page-1', slicer: { ...NO_SLICE } }] } }))
    expect(h).not.toContain('<script>x()')
    expect(h).toContain('class="st-callout tone-alert"')
  })
  it('names no hex colour, private host or person in its files, and adds no package', () => {
    const bad = new RegExp(['#[0-9a-fA-F]{3,8}\\b', '/' + 'Users/', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+'].join('|'))
    for (const f of ['src/lib/studio.ts', 'src/components/DashboardStudio.tsx', 'src/components/studio/StudioWidgets.tsx', 'src/app/studio/page.tsx', 'src/styles/studio.css']) expect(src(f), f).not.toMatch(bad)
    expect(Object.keys(JSON.parse(src('package.json')).dependencies)).toHaveLength(9)
  })
})
