// Spec 0066: the Systems × Agents map on /, the whole notebook in 3D on /notebook (its walker, parser, API and page),
// the dashboard studio on /studio and the top bar's feedback pins. The vault is a real multi-folder markdown tree written
// to a temporary folder for each run (wikilinks with aliases, headings and paths, relative links, code, hidden folders
// and a link out of the root); the map's pulses are replayed on spec 0062's recording of real loop-engine runs.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Fact, RunStep, RunSummary } from '@/lib/hub'
import { localHub } from '@/lib/hub'
import { resetIndex, vaultFiles, VAULT_MAX_FILES } from '@/lib/notebook'
import { buildNotebookGraph, noteLinks } from '@/lib/notebook-graph'
import { FOLDER_TONES, filterGraph, layoutNotebook3D, noteHref, searchNotes, toneSlot } from '@/lib/notebook-graph-3d'
import { runMessage } from '@/lib/runs'
import { fromFacts, fromRunDetail, fromRuns, mergeActivity, type HubActivityEvent } from '@/lib/hub-activity-stream'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import {
  MAP_AGENTS, MAP_H, MAP_SYSTEMS, MAP_W, NODE_H, NODE_W, PULSE_WINDOW_MS, eventAgent, eventSystem, mapLayout, mapPulse, systemsMapModel, toolSystem,
} from '@/lib/systems-map'
import {
  HEIGHTS, MAX_CARDS, PRESETS, STUDIO_KEY, WIDGETS, WIDGET_IDS, WIDTHS, addCard, duplicateCard, exportBrief, gridRows, moveCard, nudgeCard, parseLayout,
  presetLayout, removeCard, updateCard,
} from '@/lib/studio'
import { PINS_KEY, SEVERITIES, addPin, cssIdent, describe as describePin, parsePins, pinsBrief, pinsJson, removePin } from '@/lib/feedback-pins'
import { buildNav, widePage } from '@/lib/nav'
import { SystemsAgentsMap } from '@/components/SystemsAgentsMap'
import { NotebookGraph3D } from '@/components/NotebookGraph3D'
import { DashboardStudio, type StudioData } from '@/components/DashboardStudio'
import { PinFeedbackOverlay } from '@/components/PinFeedbackOverlay'
import { HUB_MCP_TOOL_COUNT } from '@/lib/workbench-catalog'
import Notebook from '@/app/notebook/page'
import Studio from '@/app/studio/page'
import Harness from '@/app/harness/page'
import { GET as graphRoute } from '@/app/api/v1/notebook/graph/route'
import { validator } from '../contract/schema'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

// --- a real multi-folder vault --------------------------------------------------------------------------------------------

let vault = '', outside = ''
const write = (rel: string, text: string) => { const p = path.join(vault, rel); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, text) }
beforeAll(() => {
  vault = mkdtempSync(path.join(tmpdir(), 'spec0066-vault-'))
  outside = mkdtempSync(path.join(tmpdir(), 'spec0066-outside-'))
  write('README.md', '# Home\n\nStart at [[Projects Index|the projects]] and [[tailnet idea]].\n')
  write('01-projects/projects-index.md', '---\ntitle: Projects Index\ntags: [index, projects]\n---\n\nSee [[02-areas/homelab]] and [the cluster](../02-areas/cluster.md#nodes).\n')
  write('01-projects/hub-app.md', '# Hub app\n\nBuilt on [[Cluster#Nodes]] and [[cluster]] again, plus [[Missing Note]].\n\n```md\n[[Not A Link]]\n```\n\nInline `[[also-not]]` too, and [web](https://example.org/x.md).\n')
  write('02-areas/homelab.md', '# Homelab\n\nLinks back to [[hub-app]].\n')
  write('02-areas/cluster.md', '---\ntags: cluster\n---\n# Cluster\n\nSee [[README]].\n')
  write('03-resources/tailnet-idea.md', '# Tailnet idea\n\nAn idea with a self link [[tailnet-idea]].\n')
  write('.obsidian/workspace.md', '# hidden [[README]]\n')
  write('.git/notes.md', '# hidden\n')
  write('node_modules/pkg/readme.md', '# hidden\n')
  writeFileSync(path.join(outside, 'secret.md'), '# Outside [[README]]\n')
  symlinkSync(path.join(outside, 'secret.md'), path.join(vault, '03-resources', 'escape.md'))
})
afterAll(() => { rmSync(vault, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) })
beforeEach(() => { process.env.HUB_NOTEBOOK_DIR = vault; process.env.HUB_ALLOW_OPEN_DATA = 'yes'; delete process.env.HUB_AUTH; resetIndex() })

describe('the vault graph: every note and its links (spec 0066)', () => {
  it('walks every note in the vault, skipping hidden folders and a link out of the root', () => {
    const { files, truncated } = vaultFiles()
    expect(files.map((f) => f.path)).toEqual(['01-projects/hub-app.md', '01-projects/projects-index.md', '02-areas/cluster.md', '02-areas/homelab.md', '03-resources/tailnet-idea.md', 'README.md'])
    expect(truncated).toBe(false)
    expect(VAULT_MAX_FILES).toBe(2500)
  })
  it('parses [[target]], [[target|alias]], [[target#heading]], [[folder/target]] and relative .md links, but not code or the web', () => {
    expect(noteLinks('a [[x|y]] b [[z#h]] `[[no]]`\n```\n[[no2]]\n```\n[t](../a/b.md#c) [w](https://e.org/q.md) [r](/abs.md)')).toEqual({ wiki: ['x', 'z#h'], md: ['../a/b.md'] })
  })
  it('builds nodes by top-level folder and one edge per linked pair, counting links to no note', async () => {
    const g = await localHub.notebook.graph()
    if (!g.connected) throw new Error(g.reason)
    expect(g.nodes).toHaveLength(6)
    expect(g.folders).toEqual([{ id: '01-projects', notes: 2 }, { id: '02-areas', notes: 2 }, { id: '', notes: 1 }, { id: '03-resources', notes: 1 }])
    const idx = g.nodes.find((n) => n.id === '01-projects/projects-index.md')!
    expect(idx).toMatchObject({ label: 'Projects Index', folder: '01-projects', tags: ['index', 'projects'] })
    expect(g.nodes.find((n) => n.id === '02-areas/cluster.md')!.tags).toEqual(['cluster'])
    const pairs = g.edges.map((e) => `${e.source} -> ${e.target} (${e.kind})`).sort()
    expect(pairs).toEqual([
      '01-projects/hub-app.md -> 02-areas/cluster.md (wikilink)',
      '01-projects/projects-index.md -> 02-areas/cluster.md (markdown)',
      '01-projects/projects-index.md -> 02-areas/homelab.md (wikilink)',
      '02-areas/cluster.md -> README.md (wikilink)',
      '02-areas/homelab.md -> 01-projects/hub-app.md (wikilink)',
      'README.md -> 01-projects/projects-index.md (wikilink)',
      'README.md -> 03-resources/tailnet-idea.md (wikilink)',
    ])
    expect(g.unresolved).toBe(1)  // [[Missing Note]]; the code, the web link and the self link are not counted
    expect(g.nodes.find((n) => n.id === '02-areas/cluster.md')!.degree).toBe(3)
    expect(g.nodes.some((n) => n.path.includes('escape') || n.path.startsWith('.'))).toBe(false)
  })
  it('says why when the notebook is closed or not connected', async () => {
    delete process.env.HUB_ALLOW_OPEN_DATA; resetIndex()
    expect(await localHub.notebook.graph()).toEqual({ connected: false, reason: expect.stringContaining('sign-in is off') })
    process.env.HUB_ALLOW_OPEN_DATA = 'yes'; delete process.env.HUB_NOTEBOOK_DIR; resetIndex()
    expect(await localHub.notebook.graph()).toEqual({ connected: false, reason: expect.stringContaining('not connected') })
  })
  it('GET /api/v1/notebook/graph answers the contract\'s schema, or 503 with the reason', async () => {
    const ok = await graphRoute()
    expect(ok.status).toBe(200)
    const body = await ok.json()
    expect(validator('NotebookGraph')(body).ok).toBe(true)
    expect(body.nodes).toHaveLength(6)
    delete process.env.HUB_NOTEBOOK_DIR; resetIndex()
    const off = await graphRoute()
    expect(off.status).toBe(503)
    expect((await off.json()).error).toContain('not connected')
    const spec = src('openapi/hub-api.yaml')
    expect(spec).toContain('  /api/v1/notebook/graph:\n    get:\n      operationId: getNotebookGraph')
  })
  it('marks a cut-short walk and drops any path that climbs out', () => {
    const g = buildNotebookGraph([{ path: 'a.md', text: '[[b]]' }, { path: 'b.md', text: '' }, { path: '../x.md', text: '' }, { path: '.hidden/c.md', text: '' }], true)
    expect(g.truncated).toBe(true)
    expect(g.nodes.map((n) => n.id)).toEqual(['a.md', 'b.md'])
    expect(g.edges).toEqual([{ source: 'a.md', target: 'b.md', kind: 'wikilink' }])
  })
})

describe('the vault graph in 3D (spec 0066)', () => {
  it('filters by folder, finds a note by its words, and lays out every note with no NaN, the same each time', async () => {
    const g = await localHub.notebook.graph()
    if (!g.connected) throw new Error(g.reason)
    const only = filterGraph(g, new Set(['02-areas']))
    expect(only.nodes.map((n) => n.id)).toEqual(['02-areas/cluster.md', '02-areas/homelab.md'])
    expect(only.edges).toEqual([])
    expect(filterGraph(g, null)).toBe(g)
    expect(searchNotes(g.nodes, 'clus')[0].id).toBe('02-areas/cluster.md')
    expect(searchNotes(g.nodes, 'projects index').map((n) => n.id)).toEqual(['01-projects/projects-index.md'])
    expect(searchNotes(g.nodes, '')).toEqual([])
    const folders = g.folders.map((f) => f.id)
    const a = layoutNotebook3D(g.nodes, g.edges, folders), b = layoutNotebook3D(g.nodes, g.edges, folders)
    a.run(); b.run()
    expect(a.settled).toBe(true)
    for (let i = 0; i < a.n; i++) { expect(Number.isFinite(a.x[i] + a.y[i] + a.z[i])).toBe(true); expect(a.x[i]).toBe(b.x[i]) }
    expect(noteHref('01-projects/hub app.md')).toBe('/notebook/01-projects/hub%20app.md')
    expect(FOLDER_TONES).toHaveLength(9)
    expect([toneSlot(0), toneSlot(3), toneSlot(40)]).toEqual([0, 3, 8])
  })
  it('lays out 2,500 notes and settles with no NaN', () => {
    const nodes = Array.from({ length: 2500 }, (_, i) => ({ id: `f${i % 7}/n${i}.md`, label: `n${i}`, folder: `f${i % 7}`, path: `f${i % 7}/n${i}.md`, degree: 0, tags: [] }))
    const edges = nodes.slice(1).map((n, i) => ({ source: n.id, target: nodes[Math.floor(i / 3)].id, kind: 'wikilink' as const }))
    const l = layoutNotebook3D(nodes, edges, ['f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6'])
    const ticks = l.run()
    expect(ticks).toBeLessThanOrEqual(250)
    let nan = 0
    for (let i = 0; i < l.n; i++) if (!Number.isFinite(l.x[i] + l.y[i] + l.z[i])) nan++
    expect(nan).toBe(0)
  }, 60_000)
  it('/notebook opens on the 3D graph with folder chips and search, and a tab to the folders', async () => {
    const h = html(await Notebook({ searchParams: Promise.resolve({}) }))
    expect(h).toContain('data-testid="notebook-graph" data-state="graph"')
    expect(h).toContain('data-nodes="6" data-edges="7"')
    expect(h).toMatch(/<nav class="nb-tabs" aria-label="Notebook views"><a class="nb-tab" aria-current="page" href="\/notebook">/)
    expect(h).toContain('href="/notebook?view=folders"')
    for (const f of ['01-projects', '02-areas', '03-resources', '(root)']) expect(h).toContain(`>${f} <small>`)
    expect(h).toContain('placeholder="Find a note and fly to it"')
    expect(h).toContain('1 links to no note')
    expect(h).not.toContain('class="nbo')
    const folders = html(await Notebook({ searchParams: Promise.resolve({ view: 'folders' }) }))
    expect(folders).not.toContain('data-testid="notebook-graph"')
    expect(folders).toContain('01-projects')
  })
  it('with no notebook it says so, plainly, in the graph\'s place', async () => {
    delete process.env.HUB_NOTEBOOK_DIR; resetIndex()
    const h = html(await Notebook({ searchParams: Promise.resolve({}) }))
    expect(h).toContain('data-testid="notebook-graph" data-state="empty"')
    expect(h).toContain('<strong>No notebook is connected.</strong> the notebook is not connected: HUB_NOTEBOOK_DIR is not set.')
    expect(html(createElement(NotebookGraph3D, { graph: { nodes: [], edges: [], folders: [], unresolved: 0, truncated: false }, reason: null }))).toContain('The notebook holds no note yet.')
  })
})

// --- the Systems × Agents map ---------------------------------------------------------------------------------------------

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
const REC_NOW = Math.max(...REC.runs.map((r) => Date.parse(r.updated_at)), ...REC.runtime_facts.map((f) => Date.parse(f.recorded_at))) + 60_000
const MODEL = systemsMapModel(BUNDLED_GRAPHS, { graphs: 19, source: 'bundled', tools: HUB_MCP_TOOL_COUNT, facts: 858, notes: 5471 })

describe('the Systems × Agents map (spec 0066)', () => {
  it('wires the six agents to the eight systems from the loop graphs, with the live counts', () => {
    expect(MODEL.agents.map((a) => a.id)).toEqual([...MAP_AGENTS])
    expect(MODEL.systems.map((s) => s.id).sort()).toEqual([...MAP_SYSTEMS].sort())
    expect(MODEL.agents.find((a) => a.id === 'reviewer')).toMatchObject({ nodes: 24, loops: 11 })
    const sys = (id: string) => MODEL.systems.find((s) => s.id === id)!
    expect([sys('loop-engine').value, sys('hub-mcp').value, sys('facts-db').value, sys('notebook').value]).toEqual([19, 37, 858, 5471])
    const ids = new Set(MODEL.edges.map((e) => e.id))
    for (const a of MAP_AGENTS) { expect(ids.has(`loop-engine>${a}`), a).toBe(true); expect(ids.has(`${a}>hub-mcp`), a).toBe(true) }
    for (const id of ['builder>github', 'operator>c1', 'researcher>facts-db', 'synthesizer>notebook', 'builder>vps', 'reviewer>openbao', 'hub-mcp>loop-engine', 'loop-engine>facts-db']) expect(ids.has(id), id).toBe(true)
    expect(MODEL.edges.find((e) => e.id === 'builder>github')!.why).toMatch(/^via .*ready_pull_request/)
    expect([toolSystem('ready_pull_request'), toolSystem('infra_preflight'), toolSystem('ingest_facts'), toolSystem('external_gate'), toolSystem('least_privilege'), toolSystem('publish_synthesis'), toolSystem('acceptance')])
      .toEqual(['github', 'c1', 'facts-db', 'vps', 'openbao', 'notebook', null])
    // A count that could not be read is null, never 0.
    const off = systemsMapModel(BUNDLED_GRAPHS, { graphs: 19, source: 'bundled', tools: 29, facts: null, notes: null, notesReason: 'not connected' })
    expect(off.systems.find((s) => s.id === 'facts-db')!.value).toBeNull()
  })
  it('lays every box inside the drawing, none overlapping', () => {
    const at = mapLayout()
    const boxes = [...MAP_AGENTS, ...MAP_SYSTEMS].map((id) => ({ id, x0: at[id].x - NODE_W / 2, y0: at[id].y - NODE_H / 2, x1: at[id].x + NODE_W / 2, y1: at[id].y + NODE_H / 2 }))
    for (const b of boxes) { expect(b.x0).toBeGreaterThanOrEqual(0); expect(b.y0).toBeGreaterThanOrEqual(0); expect(b.x1).toBeLessThanOrEqual(MAP_W); expect(b.y1).toBeLessThanOrEqual(MAP_H) }
    for (const a of boxes) for (const b of boxes) if (a !== b) expect(a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0, `${a.id} ${b.id}`).toBe(true)
  })
  it('names the system and agent each recorded event touched', () => {
    expect(eventSystem({ source: 'loop.run_steps', kind: 'step_completed' })).toBe('loop-engine')
    expect(eventSystem({ source: 'loop.runtime_facts', kind: 'fact_asserted' })).toBe('facts-db')
    expect(eventSystem({ source: 'loop.box_events', kind: 'box_command' })).toBe('c1')
    expect(eventSystem({ source: 'loop.run_events', kind: 'notebook_read' })).toBe('notebook')
    expect(eventAgent({ agent: 'builder', peer: null, nodeId: null })).toBe('builder')
    expect(eventAgent({ agent: 'pr-review-loop/v1', peer: null, nodeId: 'code_review' }, { code_review: 'reviewer' })).toBe('reviewer')
    expect(eventAgent({ agent: 'someone', peer: null, nodeId: 'nope' }, MODEL.nodeAgents)).toBeNull()
  })
  it('pulses on the recorded loop-engine runs within 15 minutes, and is quiet with none', () => {
    const p = mapPulse(EVENTS, REC_NOW, MODEL.nodeAgents)
    expect(p.total).toBeGreaterThan(0)
    expect(p.recent).toBeGreaterThan(0)
    expect(p.systems.get('loop-engine')).toBeGreaterThan(0)
    expect(p.agents.size).toBeGreaterThan(0)
    const live = html(createElement(SystemsAgentsMap, { model: MODEL, events: EVENTS, now: REC_NOW }))
    expect(live).toContain('data-pulse="live"')
    expect(live).toMatch(/class="sam-edge k-runs hot"/)
    expect(live).toContain('class="sam-ring"')
    expect(live).toContain('<strong>Live:</strong>')
    // A day later the same events are history: counted, not pulsing.
    const later = html(createElement(SystemsAgentsMap, { model: MODEL, events: EVENTS, now: REC_NOW + PULSE_WINDOW_MS + 86_400_000 }))
    expect(later).toContain('data-pulse="read"')
    expect(later).not.toMatch(/class="sam-edge[^"]* hot"/)
    const quiet = html(createElement(SystemsAgentsMap, { model: MODEL, events: [], now: REC_NOW }))
    expect(quiet).toContain('data-pulse="quiet"')
    expect(quiet).toContain('<strong>Quiet.</strong> No agent touched a system in this read')
    expect(quiet).toContain('data-agents="6" data-systems="8"')
    for (const k of ['facts', 'graphs', 'tools']) expect(quiet).toContain(`data-brush-for="${k}"`)
    for (const href of ['/facts', '/runs', '/connect', '/notebook', '/systems']) expect(quiet).toContain(`href="${href}"`)
  })
})

// --- the studio -----------------------------------------------------------------------------------------------------------

describe('the dashboard studio\'s layouts (spec 0066)', () => {
  it('has five presets and twelve widgets, the prompt box among them', () => {
    // Spec 0076 puts its three starter pages before these presets and adds nine data widgets (tests/spec0076-studio.test.ts).
    expect(PRESETS.slice(3).map((p) => `${p.name} (${p.inspiration})`)).toEqual(['Command Ops (Grafana Night)', 'Focus Desk (Linear)', 'SRE Systems (Datadog)', 'Morning Briefing (Briefing)', 'Blank Canvas (Your own)'])
    expect(WIDGET_IDS.slice(0, 12)).toHaveLength(12)
    expect(WIDGETS.custom_box.title).toBe('Custom Wireframe / Prompt Box')
    expect([...WIDTHS]).toEqual([3, 4, 6, 8, 9, 12])  // spec 0076: 9 for its 3-col span; expect([...HEIGHTS]).toEqual(['sm', 'md', 'lg'])
    expect(STUDIO_KEY).toBe('central-hub-studio-v1')
    expect(presetLayout('blank').cards).toEqual([])
    const sre = presetLayout('sre-systems')
    expect(sre.cards.map((c) => c.widget)).toEqual(['systems_map', 'guardrails', 'c4', 'fact_summary', 'loop_topology'])
    expect(new Set(sre.cards.map((c) => c.id)).size).toBe(sre.cards.length)
  })
  it('adds, moves, nudges, resizes, retitles, duplicates and deletes, never changing the layout passed in', () => {
    const l0 = presetLayout('blank')
    const l1 = addCard(addCard(addCard(l0, 'asks'), 'custom_box'), 'c4')
    expect(l0.cards).toEqual([])
    expect(l1.cards.map((c) => c.id)).toEqual(['asks-1', 'custom_box-1', 'c4-1'])
    expect(addCard(l1, 'live_runs', 0).cards[0].widget).toBe('live_runs')
    expect(moveCard(l1, 'c4-1', 'asks-1').cards.map((c) => c.id)).toEqual(['c4-1', 'asks-1', 'custom_box-1'])
    expect(moveCard(l1, 'asks-1', null).cards.map((c) => c.id)).toEqual(['custom_box-1', 'c4-1', 'asks-1'])
    expect(nudgeCard(l1, 'custom_box-1', 1).cards.map((c) => c.id)).toEqual(['asks-1', 'c4-1', 'custom_box-1'])
    expect(nudgeCard(l1, 'asks-1', -1)).toBe(l1)
    const l2 = updateCard(l1, 'custom_box-1', { w: 12, h: 'lg', title: 'Agents on Proxmox', prompt: 'Show live agents hitting Proxmox and OpenBao here' })
    expect(l2.cards[1]).toMatchObject({ w: 12, h: 'lg', title: 'Agents on Proxmox' })
    expect(updateCard(l1, 'asks-1', { w: 5 as 4 }).cards[0].w).toBe(4)  // off the scale: the widget's default
    const l3 = duplicateCard(l2, 'custom_box-1')
    expect(l3.cards.map((c) => c.id)).toEqual(['asks-1', 'custom_box-1', 'custom_box-2', 'c4-1'])
    expect(l3.cards[2].title).toBe('Agents on Proxmox (copy)')
    expect(removeCard(l3, 'asks-1').cards).toHaveLength(3)
    let full = presetLayout('blank')
    for (let i = 0; i < MAX_CARDS + 5; i++) full = addCard(full, 'custom_box')
    expect(full.cards).toHaveLength(MAX_CARDS)
    expect(gridRows(presetLayout('command-ops').cards).map((r) => r.map((c) => c.w))).toEqual([[12], [8, 4], [12], [4, 4, 4]])
  })
  it('checks a layout read back from storage card by card', () => {
    expect(parseLayout(null)).toBeNull(); expect(parseLayout('{')).toBeNull(); expect(parseLayout('{"version":2,"cards":[]}')).toBeNull()
    const l = parseLayout(JSON.stringify({ version: 1, name: 'Mine', preset: 'evil', cards: [
      { id: 'asks-1', widget: 'asks', w: 6, h: 'md' }, { id: 'x', widget: 'rm -rf', w: 6, h: 'md' }, { id: 'asks-1', widget: 'asks', w: 99, h: 'huge', title: 'T'.repeat(500), prompt: 'p\u0007' },
    ] }))!
    expect(l.preset).toBe('blank')
    expect(l.cards.map((c) => `${c.id} ${c.w} ${c.h} ${c.title.length}`)).toEqual(['asks-1 6 md 18', 'asks-2 4 md 80'])
    expect(l.cards[1].prompt).toBe('p')
  })
  it('exports a Markdown brief with every prompt box and the layout JSON', () => {
    const l = updateCard(addCard(presetLayout('focus-desk'), 'custom_box'), 'custom_box-1', { title: 'Proxmox watch', prompt: 'Show live agents hitting Proxmox and OpenBao here' })
    const { markdown, json } = exportBrief(l)
    expect(markdown).toMatch(/^# Dashboard brief: Focus Desk\n/)
    expect(markdown).toContain('## Layout, row by row')
    expect(markdown).toContain('1. **Asks & Escalations** (Asks & Escalations, 6/12 wide, md) | **Agent Fleet Status** (Agent Fleet Status, 6/12 wide, md)')
    expect(markdown).toContain('### 1. Proxmox watch (4/12 wide, md)\n\n> Show live agents hitting Proxmox and OpenBao here')
    expect(markdown).toContain('```json\n' + json + '\n```')
    expect(JSON.parse(json)).toEqual(l)
  })
})

const STUDIO_DATA: StudioData = {
  now: REC_NOW, poll: false, events: EVENTS, asksKnown: true, map: MODEL,
  kpis: [{ label: 'Agents', known: true, shown: '2', detail: 'sheets', href: '/agents' }, { label: 'Spend Today', known: false, shown: 'Unavailable', detail: 'off', href: '/connect' }],
  graphs: 19, facts: { facts: 858, entities: 224, evidence: 300, active: 800, byTrust: { measured_live: 1, sourced: 2, inferred: 3, not_tested: 4 } },
  notebook: { connected: false, reason: 'the notebook is not connected' },
  c4: { mcpTools: 29, mcpAdminTools: 11, loopGraphs: 19 }, topologies: [...BUNDLED_GRAPHS], spend: { spent: null, cap: null, known: false },
}

describe('the /studio page (spec 0066)', () => {
  it('draws the Command Ops preset by default, the palette and the export button, every live widget from real data', () => {
    const h = html(createElement(DashboardStudio, { data: STUDIO_DATA }))
    // Spec 0076: the first starter page, Command Overview, opens by default.
    expect(h).toContain('data-testid="studio" data-cards="11" data-preset="command-overview"')
    for (const id of ['studio-presets', 'studio-palette', 'studio-grid', 'studio-export']) expect(h).toContain(`data-testid="${id}"`)
    for (const id of WIDGET_IDS) expect(h).toContain(`aria-label="Add ${WIDGETS[id].title.replace(/&/g, '&amp;')}"`)
    expect(h).toMatch(/data-card="systems_map-1" data-widget="systems_map" data-w="8" data-h="lg"/)
    expect(h).toContain('style="grid-column:span 8"')
    expect(h).toContain('data-testid="home-systems-map"')
    expect(h).toMatch(/role="tab" class="studio-tab" aria-selected="true"[^>]*>.*Command Overview/)
    expect(h).toContain('Export layout brief')
  })
  it('the page reads the hub on the server and is in the side menu under Tools (spec 0067; native Studio since spec 0081)', async () => {
    const h = html(await Studio())
    expect(h).toContain('>Dashboards</h1>')
    expect(h).toContain('data-testid="studio-sync"')
    expect(h).toContain('Edit in Studio')
    const build = buildNav({ areas: [], rooms: [] }).sections.find((s) => s.id === 'tools')!
    expect(build.links.map((l) => l.href)).toContain('/studio')
    expect(widePage('/studio')).toBe(true)
  })
})

// --- the feedback pins ----------------------------------------------------------------------------------------------------

describe('the top bar\'s feedback pins (spec 0066)', () => {
  const base = { route: '/harness', selector: '[data-testid="harness-loop-lab"]', label: '/harness · [harness-loop-lab]', fx: 0.5, fy: 0.2, px: 400, py: 900 }
  it('names an element by its test id, its section heading, or its tag', () => {
    expect(describePin('/', { tag: 'div', testid: 'home-systems-map', id: null, heading: 'x', classes: [], text: null })).toBe('/ · [home-systems-map]')
    expect(describePin('/facts', { tag: 'p', testid: null, id: null, heading: 'Fact graph', classes: ['muted'], text: null })).toBe('/facts · “Fact graph”')
    expect(describePin('/x', { tag: 'button', testid: null, id: null, heading: null, classes: ['btn', 'sm'], text: 'Start a run' })).toBe('/x · button.btn “Start a run”')
    expect(cssIdent('a:b')).toBe('a\\:b')
  })
  it('adds numbered pins, renumbers on delete and checks what it reads back', () => {
    const at = new Date('2026-12-07T10:00:00Z')
    let pins = addPin([], { ...base, note: 'kill this card', severity: 'Remove' }, at)
    pins = addPin(pins, { ...base, route: '/', note: 'make wider', severity: 'Fix' }, at)
    pins = addPin(pins, { ...base, note: '   ', severity: 'Idea' }, at)
    expect(pins.map((p) => `${p.n} ${p.id} ${p.severity}`)).toEqual(['1 pin-1 Remove', '2 pin-2 Fix'])
    expect(removePin(pins, 'pin-1').map((p) => `${p.n} ${p.id}`)).toEqual(['1 pin-2'])
    expect(parsePins(JSON.stringify(pins))).toEqual(pins)
    expect(parsePins(JSON.stringify([{ ...pins[0], severity: 'Nuke' }, { ...pins[0], route: 'https://evil.example/' }, { ...pins[0], route: '//x' }, { ...pins[0], note: 'x'.repeat(999), fx: 9 }]))
      .map((p) => [p.note.length, p.fx])).toEqual([[280, 1]])
    expect(parsePins('nope')).toEqual([])
    expect(PINS_KEY).toBe('central-hub-pins-v1'); expect([...SEVERITIES]).toEqual(['Fix', 'Replace', 'Remove', 'Idea'])
  })
  it('turns the pins into a Markdown brief by route, and JSON', () => {
    const at = new Date('2026-12-07T10:00:00Z')
    const pins = addPin(addPin([], { ...base, note: 'replace with live agent stream', severity: 'Replace' }, at), { ...base, route: '/', note: 'make wider', severity: 'Fix' }, at)
    const md = pinsBrief(pins)
    expect(md).toContain('2 pins on 2 pages: 1 Fix, 1 Replace, 0 Remove, 0 Idea.')
    expect(md).toContain('## /harness\n\n1. **Replace**: replace with live agent stream  \n   Element: /harness · [harness-loop-lab] (`[data-testid="harness-loop-lab"]`)')
    expect(md.indexOf('## /harness')).toBeLessThan(md.indexOf('## /\n'))
    expect(JSON.parse(pinsJson(pins)).pins).toHaveLength(2)
    expect(pinsBrief([])).toContain('No pin yet.')
  })
  it('starts off and stays isolated (spec 0081 replaced the top-bar pin launcher with Studio + theme preset switcher)', () => {
    expect(src('src/components/Shell.tsx')).toContain('onClick={launchStudioForCurrentRoute}')
    expect(src('src/components/Shell.tsx')).toContain('onClick={cycleTheme}')
    const h = html(createElement(PinFeedbackOverlay))
    expect(h).toContain('data-testid="pin-toggle" aria-pressed="false"')
    expect(h).toContain('<span class="pin-word">Pin</span>')
    expect(h).toContain('data-testid="pin-drawer-toggle" aria-expanded="false"')
    // Spec 0067: its one request is Send to /work, through workbench-api's send, on a click; it never fetches by itself.
    expect(src('src/components/PinFeedbackOverlay.tsx')).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon/)
  })
})

// --- what spec 0066 took out, and its rules ---------------------------------------------------------------------------------

describe('what spec 0066 took out, and its rules', () => {
  it('the orbital hologram, the orrery and the notebook\'s dot-globe are gone; the harness keeps its pipeline, C4 and topology', async () => {
    for (const f of ['src/components/HomeHero.tsx', 'src/components/HomeBrain3D.tsx', 'src/components/harness/LoopOrrery.tsx', 'src/components/NotebookOrbitCard.tsx', 'src/lib/notebook-orbit.ts']) expect(existsSync(f), f).toBe(false)
    delete process.env.LOOP_ENGINE_API_URL
    const h = html(await Harness())
    expect(h).not.toMatch(/harness-orrery|Loop orrery/)
    for (const id of ['harness-loop-lab', 'harness-pipeline']) expect(h).toContain(`data-testid="${id}"`)
    // Spec 0076: the flow atlas gave way to the control-plane map.
    expect(h).not.toContain('Harness flow atlas'); expect(h).toContain('data-testid="harness-control-plane"')
    expect(h).toContain('aria-label="Architecture and loop topology"')
    expect(src('src/styles/app.css')).not.toMatch(/\.hh-|\.nbo|hv-orbit|home-hero/)
  })
  it('adds no package and names no hex colour, private host or person in its files', () => {
    const pkg = JSON.parse(src('package.json'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@xterm/addon-fit', '@xterm/xterm', 'lucide-react', 'marked', 'next', 'pg', 'react', 'react-dom', 'yaml'])
    const files = ['src/lib/notebook-graph.ts', 'src/lib/notebook-graph-3d.ts', 'src/lib/systems-map.ts', 'src/lib/studio.ts', 'src/lib/feedback-pins.ts', 'src/components/SystemsAgentsMap.tsx',
      'src/components/NotebookGraph3D.tsx', 'src/components/DashboardStudio.tsx', 'src/components/PinFeedbackOverlay.tsx', 'src/app/studio/page.tsx', 'src/app/api/v1/notebook/graph/route.ts']
    const bad = new RegExp(['#[0-9a-fA-F]{3,8}\\b', '/' + 'Users/', 'agent-' + 'notebook', '\\.' + 'gemini', 'ts' + '\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+'].join('|'))
    for (const f of files) expect(src(f), f).not.toMatch(bad)
  })
  it('vaultFiles stops symlink cycles and reads oversized notes strictly up to VAULT_MAX_BYTES', async () => {
    const { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { VAULT_MAX_BYTES, vaultFiles } = await import('../src/lib/notebook')
    const dir = mkdtempSync(join(tmpdir(), 'hub-nb-cycle-'))
    const prevDir = process.env.HUB_NOTEBOOK_DIR
    const prevOpen = process.env.HUB_ALLOW_OPEN_DATA
    try {
      mkdirSync(join(dir, 'sub'))
      writeFileSync(join(dir, 'sub', 'a.md'), '# A\n' + 'x'.repeat(VAULT_MAX_BYTES + 4096))
      symlinkSync(dir, join(dir, 'sub', 'loop-back'))
      process.env.HUB_NOTEBOOK_DIR = dir
      process.env.HUB_ALLOW_OPEN_DATA = 'yes'
      const res = vaultFiles()
      expect(res.files).toHaveLength(1)
      expect(res.files[0].path).toBe('sub/a.md')
      expect(Buffer.byteLength(res.files[0].text, 'utf8')).toBeLessThanOrEqual(VAULT_MAX_BYTES)
    } finally {
      if (prevDir === undefined) delete process.env.HUB_NOTEBOOK_DIR; else process.env.HUB_NOTEBOOK_DIR = prevDir
      if (prevOpen === undefined) delete process.env.HUB_ALLOW_OPEN_DATA; else process.env.HUB_ALLOW_OPEN_DATA = prevOpen
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
