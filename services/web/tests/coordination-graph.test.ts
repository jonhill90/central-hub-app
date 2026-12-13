import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import {
  activeTasks, buildCoordinationGraph, cgFilter, clip, filterCount, filterGraph, graphNotes, layoutCoordinationGraph, neighborhood,
  type CoordinationInput, type CoordinationWork,
} from '@/lib/coordination-graph'
import { loadCoordinationWork } from '@/lib/work-board'
import { isPinnedSkill, type WbAgent, type WbConnector, type WbModel, type WbProvider, type WorkbenchView } from '@/lib/workbench-catalog'
import type { WorkEvent, WorkTask } from '@/lib/work-board-catalog'
import { AgentsStudioClient } from '@/components/AgentsStudioClient'
import { CoordinationGraphView } from '@/components/CoordinationGraphSvg'

// Spec 0043: the Agent Coordination & Capability Graph on /agents: the pure graph and its layout, the filter, the honest
// empty states, and the page's ?view=graph read live from a loopback mock of `loop-engine serve`.
const jar = vi.hoisted(() => ({ value: undefined as string | undefined, reads: 0 }))
vi.mock('next/headers', () => ({
  cookies: async () => { jar.reads++; return { get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) } },
}))
const { default: AgentsPage } = await import('@/app/agents/page')

const T = '2026-12-04T09:00:00.000000Z'
const agent = (id: string, over: Partial<WbAgent> = {}): WbAgent => ({
  agent_id: id, display_name: id[0].toUpperCase() + id.slice(1), handle: `@${id}`, role: 'Builds things', status: 'idle', owner: 'the owner',
  soul_md: '', rules: [], skills: ['tdd'], tools: ['hub_orient'], primary_model: 'claude-sonnet-5-5', fallback_model: null, rpm_limit: 30,
  daily_tokens_limit: 1000000, daily_cost_usd_limit: null, max_delegation_depth: 1, box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false,
  version: 1, created_at: T, updated_at: T, ...over,
})
const model = (id: string, prov = 'anthropic', enabled = true): WbModel => ({ model_id: id, provider_id: prov, display_name: id, context_window: 200000, capabilities: [], enabled, updated_at: T })
const provider = (id: string, over: Partial<WbProvider> = {}): WbProvider => ({
  provider_id: id, display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: null, key_hint: null, enabled: true,
  status: 'connected', latency_ms: null, last_checked_at: null, has_secret_ref: false, created_at: T, updated_at: T, ...over,
})
const connector = (id: string, over: Partial<WbConnector> = {}): WbConnector => ({
  id, name: 'Grafana', kind: 'grafana', endpoint_url: 'https://grafana.example.com', access_mode: 'read_only', secret_ref: null, key_hint: null, enabled: true,
  notes: '', status: 'not_tested', last_latency_ms: null, last_checked_at: null, has_secret_ref: false, version: 1, updated_at: T, secret_status: 'not_required', ...over,
})
const task = (id: string, over: Partial<WorkTask> = {}): WorkTask => ({
  id, title: `Task ${id}`, description: '', status: 'ready', priority: 'p2', assignee_agent_id: null, created_by: 'owner', claimed_by: null, claimed_at: null,
  parent_task_id: null, run_id: null, repo: '', spec_ref: '', labels: [], acceptance: [], version: 1, created_at: T, updated_at: T,
  depends_on: [], blocked_by: [], dag_ready: true, ...over,
})
const handoff = (taskId: string, from: string | null, to: string | null, seq = 2): WorkEvent => ({
  seq, task_id: taskId, kind: 'handoff', actor: from ?? 'owner', from_agent: from, to_agent: to, body: '', meta: {}, created_at: T,
})

const AGENTS = [
  agent('reviewer', { skills: ['tdd', 'not-a-real-skill'], tools: ['hub_orient', 'github_read'], primary_model: 'claude-sonnet-5-5', fallback_model: 'gpt-x', box_target: 'talos', box_runtime: 'container' }),
  agent('builder', { skills: ['tdd'], tools: ['hub_orient', 'git_worktree'], status: 'running' }),
  agent('scout', { skills: [], tools: [], primary_model: null, box_runtime: 'none' }),
]
const TASKS = [
  task('t-build', { assignee_agent_id: 'builder', claimed_by: 'builder', claimed_at: T, status: 'in_progress', created_by: 'reviewer' }),
  task('t-review', { assignee_agent_id: 'reviewer', depends_on: ['t-build'], blocked_by: ['t-build'], dag_ready: false }),
  task('t-scout', { assignee_agent_id: 'scout', claimed_by: 'jon', claimed_at: T }),
  task('t-done', { assignee_agent_id: 'builder', status: 'done' }),
]
const INPUT: CoordinationInput = {
  agents: AGENTS, models: [model('claude-sonnet-5-5'), model('gpt-x', 'openai', false)], providers: [provider('anthropic')],
  connectors: [connector('grafana')], tasks: TASKS, events: [handoff('t-scout', 'builder', 'scout'), handoff('t-scout', 'owner', 'builder', 3)], isPinned: isPinnedSkill,
}
const LIVE: WorkbenchView = {
  state: 'on', canWrite: true, agents: AGENTS, models: INPUT.models!.slice(), providers: INPUT.providers!.slice(), usage: null, connectors: INPUT.connectors!.slice(), notes: {},
}
const WORK: CoordinationWork = { tasks: TASKS, events: INPUT.events!.slice(), eventsFrom: 3, note: null }

describe('the coordination graph is built from the live workbench and the /work board (spec 0043)', () => {
  const g = buildCoordinationGraph(INPUT)
  const ids = g.nodes.map((n) => n.id)

  it('puts agents, capabilities and runtime in their three lanes, each shared node once', () => {
    expect(g.lanes.map((l) => [l.id, l.count])).toEqual([['agents', 3], ['capabilities', 6], ['runtime', 6]])
    expect(ids.filter((i) => i.startsWith('agent:'))).toEqual(['agent:builder', 'agent:reviewer', 'agent:scout'])
    expect(ids.filter((i) => i === 'skill:tdd')).toHaveLength(1)
    expect(g.nodes.find((n) => n.id === 'skill:tdd')?.agents).toEqual(['builder', 'reviewer'])
    expect(g.nodes.find((n) => n.id === 'tool:hub_orient')?.agents).toEqual(['builder', 'reviewer'])
    expect(ids).toContain('connector:grafana')
    expect(ids).toEqual(expect.arrayContaining(['model:claude-sonnet-5-5', 'model:gpt-x', 'provider:anthropic', 'provider:openai', 'box:c1/k8s-job', 'box:talos/container']))
    expect(g.counts).toMatchObject({ agents: 3, skills: 2, tools: 3, connectors: 1, models: 2, providers: 2, boxes: 2, tasksRead: 4, openTasks: 3 })
  })

  it('marks an unverified skill slug, a switched-off model and an unsaved provider as warnings, never hides them', () => {
    const n = (id: string) => g.nodes.find((x) => x.id === id)!
    expect(n('skill:not-a-real-skill')).toMatchObject({ warn: true, sub: 'skill · unverified slug' })
    expect(n('skill:tdd')).toMatchObject({ warn: false, sub: 'skill · pinned' })
    expect(n('model:gpt-x')).toMatchObject({ warn: true, sub: 'model · switched off' })
    expect(n('provider:openai')).toMatchObject({ warn: true, sub: 'provider · not saved' })
    expect(n('provider:anthropic').agents).toEqual(['builder', 'reviewer'])
  })

  it('links agents to what they use: skills and tools, primary and fallback models, their box, and each model to its provider', () => {
    const kinds = (from: string, to: string) => g.edges.find((e) => e.from === from && e.to === to)?.kinds
    expect(kinds('agent:reviewer', 'skill:tdd')).toEqual(['uses'])
    expect(kinds('agent:reviewer', 'model:gpt-x')).toEqual(['fallback'])
    expect(kinds('agent:builder', 'model:claude-sonnet-5-5')).toEqual(['primary'])
    expect(kinds('agent:reviewer', 'box:talos/container')).toEqual(['box'])
    expect(kinds('model:gpt-x', 'provider:openai')).toEqual(['served_by'])
    expect(g.edges.some((e) => e.from === 'agent:scout' && e.to.startsWith('box:'))).toBe(false)
  })

  it('draws handoff, dependency, claim and delegation edges between workbench agents from tasks and handoff events', () => {
    const e = (from: string, to: string) => g.edges.find((x) => x.from === `agent:${from}` && x.to === `agent:${to}`)
    expect(e('builder', 'scout')).toMatchObject({ kinds: ['handoff'], tasks: ['t-scout'], label: 'handed off' })
    expect(e('builder', 'reviewer')).toMatchObject({ kinds: ['depends'], tasks: ['t-review'] })
    expect(e('reviewer', 'builder')).toMatchObject({ kinds: ['delegates'], tasks: ['t-build'] })
    expect(g.counts.agentEdges).toBe(3)
    expect(g.counts.handoffs).toBe(1)
    expect(g.edges.some((x) => x.from === x.to)).toBe(false)
  })

  it('ignores assignees, claimers and handoff ends that are not workbench agents, and counts them honestly', () => {
    expect(g.counts.outsideActors).toEqual(['jon', 'owner'])
    expect(g.nodes.some((n) => n.id === 'agent:jon' || n.id === 'agent:owner')).toBe(false)
    expect(g.edges.some((x) => x.from.includes('jon') || x.to.includes('jon') || x.from.includes('owner'))).toBe(false)
  })

  it('merges two links between the same agents into one edge with both kinds', () => {
    const m = buildCoordinationGraph({ ...INPUT, tasks: [task('a', { assignee_agent_id: 'scout', created_by: 'builder' })], events: [handoff('a', 'builder', 'scout')] })
    expect(m.edges.filter((x) => x.from === 'agent:builder' && x.to === 'agent:scout')).toEqual([expect.objectContaining({ kinds: ['delegates', 'handoff'], tasks: ['a'] })])
  })

  it('lists an agent\'s active tasks without done or cancelled ones', () => {
    expect(activeTasks(TASKS, 'builder').map((t) => t.id)).toEqual(['t-build'])
    expect(activeTasks(TASKS, 'scout').map((t) => t.id)).toEqual(['t-scout'])
    expect(activeTasks(null, 'builder')).toEqual([])
  })

  it('builds an empty graph with no fake data when no agent could be read', () => {
    const e = buildCoordinationGraph({ agents: null, tasks: null })
    expect(e.nodes).toEqual([])
    expect(e.edges).toEqual([])
    expect(e.counts.agentEdges).toBe(0)
  })
})

describe('the layout is deterministic, layered and inside its bounds (spec 0043)', () => {
  const g = buildCoordinationGraph(INPUT)

  it('gives the same picture for the same graph, whatever order the input came in', () => {
    const a = layoutCoordinationGraph(g)
    const b = layoutCoordinationGraph(buildCoordinationGraph({ ...INPUT, agents: [...AGENTS].reverse(), tasks: [...TASKS].reverse(), connectors: [...INPUT.connectors!] }))
    expect(JSON.stringify(b)).toBe(JSON.stringify(a))
  })

  it('places every node inside the canvas, lanes left to right, and no two nodes of a column overlap', () => {
    const l = layoutCoordinationGraph(g)
    for (const n of l.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0); expect(n.y).toBeGreaterThanOrEqual(0)
      expect(n.x + n.w).toBeLessThanOrEqual(l.width); expect(n.y + n.h).toBeLessThanOrEqual(l.height)
    }
    expect(l.columns.map((c) => c.lane)).toEqual(['agents', 'capabilities', 'runtime', 'runtime'])
    for (let i = 1; i < l.columns.length; i++) expect(l.columns[i].x).toBeGreaterThan(l.columns[i - 1].x + l.columns[i - 1].w)
    for (const c of [0, 1, 2, 3]) {
      const col = l.nodes.filter((n) => n.col === c).sort((a, b) => a.y - b.y)
      for (let i = 1; i < col.length; i++) expect(col[i].y).toBeGreaterThanOrEqual(col[i - 1].y + col[i - 1].h)
    }
    expect(l.nodes.find((n) => n.id === 'provider:anthropic')?.col).toBe(3)
  })

  it('draws every edge as a cubic curve, arcs between agents on the Agents lane\'s left with all points in bounds', () => {
    const l = layoutCoordinationGraph(g)
    expect(l.edges).toHaveLength(g.edges.length)
    for (const e of l.edges) {
      expect(e.path).toMatch(/^M[\d.]+,[\d.]+ C[\d.]+,[\d.]+ [\d.]+,[\d.]+ [\d.]+,[\d.]+$/)
      for (const [x, y] of [...e.path.matchAll(/([\d.]+),([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])])) {
        expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(l.width); expect(y).toBeLessThanOrEqual(l.height)
      }
    }
    const agentX = l.columns[0].x
    const arc = l.edges.find((e) => e.id === 'agent:builder>agent:scout')!
    expect(arc.between).toBe(true)
    expect(Number(arc.path.match(/ C([\d.]+),/)![1])).toBeLessThan(agentX)
  })

  it('cuts a long label with an ellipsis and keeps the full text for the title', () => {
    expect(clip('a-very-long-skill-slug-name', 10)).toBe('a-very-lo…')
    expect(clip('short', 10)).toBe('short')
    const long = buildCoordinationGraph({ agents: [agent('builder', { skills: ['an-extremely-long-skill-slug-that-will-not-fit'] })] })
    expect(long.nodes.find((n) => n.kind === 'skill')?.title).toContain('an-extremely-long-skill-slug-that-will-not-fit')
  })

  it('lays out an empty graph as the Agents column alone, with nothing in it', () => {
    const l = layoutCoordinationGraph({ nodes: [], edges: [] })
    expect(l).toMatchObject({ nodes: [], edges: [] })
    expect(l.columns.map((c) => c.lane)).toEqual(['agents'])
  })
})

describe('the filter keeps the graph uncluttered (spec 0043)', () => {
  const g = buildCoordinationGraph(INPUT)
  it('always keeps the Agents lane; each filter shows only its own lanes and edges', () => {
    const lanes = (f: Parameters<typeof filterGraph>[1]) => [...new Set(filterGraph(g, f).nodes.map((n) => n.lane))]
    expect(lanes('all')).toEqual(['agents', 'capabilities', 'runtime'])
    expect(lanes('handoffs')).toEqual(['agents'])
    expect(lanes('capabilities')).toEqual(['agents', 'capabilities'])
    expect(lanes('runtime')).toEqual(['agents', 'runtime'])
    expect(filterGraph(g, 'handoffs').edges.every((e) => e.from.startsWith('agent:') && e.to.startsWith('agent:'))).toBe(true)
    expect(filterGraph(g, 'capabilities').edges.some((e) => e.to.startsWith('agent:'))).toBe(false)
    expect(filterGraph(g, 'runtime').edges.map((e) => e.kinds[0])).not.toContain('uses')
  })
  it('counts what each filter adds, and reads an unknown filter as All', () => {
    expect([filterCount(g, 'all'), filterCount(g, 'handoffs'), filterCount(g, 'capabilities'), filterCount(g, 'runtime')]).toEqual([15, 3, 6, 6])
    expect(cgFilter('runtime')).toBe('runtime')
    expect(cgFilter('nope')).toBe('all')
  })
  it('a selection lights a node and its immediate neighbours only', () => {
    const n = neighborhood(g, 'agent:scout')
    expect([...n.nodes].sort()).toEqual(['agent:builder', 'agent:scout'])
    expect([...n.edges]).toEqual(['agent:builder>agent:scout'])
  })
})

describe('empty and sparse states say what is true (spec 0043)', () => {
  const OFF: WorkbenchView = { state: 'off', canWrite: false, agents: null, providers: null, models: null, usage: null, notes: {} }
  it('says loop control is off, and that tasks are unavailable, with nothing drawn', () => {
    const work: CoordinationWork = { tasks: null, events: [], eventsFrom: 0, note: 'loop control is off' }
    const html = renderToStaticMarkup(createElement(CoordinationGraphView, { view: OFF, agents: [], work, onEdit: () => {} }))
    expect(html).toContain('Workbench agents unavailable: loop control is off')
    expect(html).toContain('Tasks unavailable: loop control is off')
    // Spec 0053: the illustrated empty state, pointing to the starter blueprints.
    expect(html).toContain('data-empty-state="agents"')
    expect(html).toContain('No workbench agent could be read; the starter blueprints are in Roster &amp; Studio.')
    expect(html).not.toContain('<svg class="cg-svg"')
  })
  it('says there are no workbench agents yet, and no handoffs on /work yet', () => {
    const empty = { ...LIVE, agents: [] }
    const g = buildCoordinationGraph({ agents: [] })
    expect(graphNotes(empty, [], { tasks: [], events: [], eventsFrom: 0, note: null }, g)).toEqual(['No workbench agents yet: create one in Roster & Studio.'])
    const lone = buildCoordinationGraph({ agents: [agent('builder')], tasks: [task('x')] })
    expect(graphNotes({ ...LIVE, agents: [agent('builder')] }, [agent('builder')], { tasks: [task('x')], events: [], eventsFrom: 0, note: null }, lone))
      .toContain('No handoffs on /work yet: none of 1 task links two workbench agents.')
  })
  it('names the actors on /work that are not drawn', () => {
    const g = buildCoordinationGraph(INPUT)
    expect(graphNotes(LIVE, AGENTS, WORK, g)).toContain('On /work but not workbench agents, so not drawn: jon, owner.')
  })
})

describe('/agents renders the view switch and ?view=graph draws the graph and its inspector (spec 0043)', () => {
  const studio = (extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(AgentsStudioClient, { view: LIVE, sheets: [], sheetsNote: null, work: WORK, ...extra }))

  it('shows the Roster | Coordination Graph switch (PageViewSwitcher), the studio directly when no roster slot is given', () => {
    const html = studio()
    expect(html).toContain('data-testid="agents-view-switcher"')
    expect(html).toContain('data-active-view="roster"')
    expect(html).toMatch(/role="tablist" aria-label="Agents views"/)
    expect(html).toMatch(/id="agents-tab-roster"[^>]*aria-selected="true"/)
    expect(html).toMatch(/id="agents-tab-graph"[^>]*aria-selected="false"/)
    expect(html).toContain('<span>Roster</span>')
    expect(html).not.toContain('Roster &amp; Studio')
    expect(html).not.toContain('id="agents-tab-builder"')
    expect(html).toContain('class="wb-studio"')
    expect(html).not.toContain('class="cg-svg"')
  })

  it('with the graph view, draws the SVG with focusable nodes, the filter bar with counts and the empty Node Inspector', () => {
    const html = studio({ initialView: 'graph' })
    expect(html).toMatch(/id="agents-tab-graph"[^>]*aria-selected="true"/)
    expect(html).not.toContain('class="wb-studio"')
    expect(html).toContain('<svg class="cg-svg"')
    expect(html).toMatch(/<g class="cg-node k-agent" transform="translate\([\d.]+,[\d.]+\)" role="button" tabindex="0" aria-pressed="false" data-node="agent:builder" aria-label="Agent Builder/)
    expect(html).toMatch(/class="cg-filter" aria-pressed="true">All<span class="cg-n">15<\/span>/)
    expect(html).toContain('Agents &amp; Handoffs<span class="cg-n">3</span>')
    expect(html).toContain('<aside class="cg-insp" aria-label="Node inspector"><h3>Node Inspector</h3>')
    expect(html).toContain('class="cg-edge k-handoff between"')
  })

  it('with an agent named, selects it: its neighbourhood lit, the rest dimmed, and the inspector shows its skills, model, box, tasks and actions', () => {
    const html = studio({ initialView: 'graph', initialAgent: 'reviewer' })
    expect(html).toMatch(/class="cg-node k-agent sel"[^>]*data-node="agent:reviewer"/)
    expect(html).toMatch(/class="cg-node k-agent dim"[^>]*data-node="agent:scout"/)
    expect(html).toMatch(/class="cg-node k-skill near"[^>]*data-node="skill:tdd"/)
    expect(html).toContain('unverified slug not-a-real-skill')
    expect(html).toContain('claude-sonnet-5-5 · Anthropic')
    expect(html).toContain('gpt-x · openai (switched off)')
    expect(html).toContain('talos · container')
    expect(html).toContain('href="/work?task=t-review"')
    expect(html).toContain('Edit in Studio')
    expect(html).toContain('href="/work"')
  })

  it('opens on the filter the address names, drawing only the agents lane for Agents & Handoffs', () => {
    const html = studio({ initialView: 'graph', initialFilter: 'handoffs' })
    expect(html).toMatch(/class="cg-filter" aria-pressed="true">Agents &amp; Handoffs/)
    expect(html).not.toContain('data-node="skill:tdd"')
    expect(html).toContain('data-node="agent:scout"')
  })
})

describe('the page reads the board on the server for the graph (spec 0043)', () => {
  const SECRET = 'oidc-coordination-graph-secret'
  const dir = mkdtempSync(path.join(tmpdir(), 'hub-cg-'))
  writeFileSync(path.join(dir, 'client-secret'), SECRET)
  const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
  let server: Server
  let BASE = ''
  let calls: string[] = []
  let replies: Record<string, { status: number; body: unknown }> = {}
  beforeAll(async () => {
    server = createServer((req, res) => {
      calls.push(`${req.method} ${req.url}`)
      const r = replies[(req.url ?? '').split('?')[0]] ?? { status: 404, body: { error: 'no' } }
      res.writeHead(r.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(r.body))
    })
    BASE = await new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
  })
  afterAll(() => { server.closeAllConnections(); server.close() })
  const KEYS = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'LOOP_ENGINE_API_URL']
  const counts = { backlog: 0, ready: 2, in_progress: 1, review: 0, blocked: 0, done: 1, cancelled: 0 }
  beforeEach(() => {
    Object.assign(process.env, { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: 'https://hub.example.com' })
    jar.value = undefined; jar.reads = 0; calls = []
    replies = {
      '/workbench/agents': { status: 200, body: { agents: AGENTS } },
      '/workbench/providers': { status: 200, body: { providers: [provider('anthropic')] } },
      '/workbench/models': { status: 200, body: { models: [model('claude-sonnet-5-5')] } },
      '/workbench/usage': { status: 503, body: { error: 'x', reason: 'loop_api_unavailable' } },
      '/workbench/connectors': { status: 200, body: { connectors: [connector('grafana')], count: 1 } },
      '/workbench/tasks': { status: 200, body: { tasks: TASKS, count: 4, total: 4, limit: 200, counts_by_status: counts } },
      '/workbench/tasks/t-scout': { status: 200, body: { task: TASKS[2], events: [handoff('t-scout', 'builder', 'scout')], events_total: 1 } },
    }
  })
  afterEach(() => { for (const k of KEYS) delete process.env[k] })

  it('with loop control off, reads no cookie, calls nothing and says tasks are unavailable', async () => {
    expect(await loadCoordinationWork(undefined)).toEqual({ tasks: null, events: [], eventsFrom: 0, note: 'loop control is off' })
    const html = renderToStaticMarkup(await AgentsPage({ searchParams: Promise.resolve({ view: 'graph' }) }))
    expect(html).toMatch(/id="agents-tab-graph"[^>]*aria-selected="true"/)
    expect(html).toContain('Tasks unavailable: loop control is off')
    expect(jar.reads).toBe(0)
    expect(calls).toEqual([])
  })

  it('signed in, reads the workbench with its connectors and the tasks with their handoff timelines on one cookie read, and draws the handoff', async () => {
    process.env.LOOP_ENGINE_API_URL = BASE
    jar.value = session(['lab-viewers'])
    const html = renderToStaticMarkup(await AgentsPage({ searchParams: Promise.resolve({ view: 'graph', agent: 'scout' }) }))
    expect(jar.reads).toBe(1)
    expect(calls).toContain('GET /workbench/connectors')
    expect(calls).toContain('GET /workbench/tasks?limit=200')
    expect(calls.filter((c) => c.startsWith('GET /workbench/tasks/')).sort()).toEqual(['GET /workbench/tasks/t-build', 'GET /workbench/tasks/t-done', 'GET /workbench/tasks/t-review', 'GET /workbench/tasks/t-scout'])
    expect(html).toContain('<svg class="cg-svg"')
    expect(html).toMatch(/class="cg-edge k-handoff between lit"/)
    expect(html).toContain('data-node="connector:grafana"')
    expect(html).toMatch(/class="cg-node k-agent sel"[^>]*data-node="agent:scout"/)
  })

  it('when the task list fails, still draws the agents and says why tasks are unavailable', async () => {
    process.env.LOOP_ENGINE_API_URL = BASE
    replies['/workbench/tasks'] = { status: 503, body: { error: 'internal', reason: 'loop_api_unavailable' } }
    const w = await loadCoordinationWork(session(['lab-viewers']))
    expect(w.tasks).toBeNull()
    expect(w.note).toBe('loop-engine or its workbench store is unavailable')
    jar.value = session(['lab-viewers'])
    const html = renderToStaticMarkup(await AgentsPage({ searchParams: Promise.resolve({ view: 'graph' }) }))
    expect(html).toContain('data-node="agent:builder"')
    expect(html).toContain('Tasks unavailable: loop-engine or its workbench store is unavailable')
  })
})

describe('the graph keeps to the house rules (spec 0043)', () => {
  it('the component reads nothing itself and the styles sit in one spec 0043 block that stacks the inspector on a narrow screen', () => {
    const src = readFileSync('src/components/CoordinationGraphSvg.tsx', 'utf8')
    expect(src.startsWith("'use client'")).toBe(true)
    expect(src).not.toMatch(/fetch\(|from ['"](node:)?fs/)
    const css = readFileSync('src/styles/app.css', 'utf8')
    expect(css.split('/* Spec 0043: the coordination graph on /agents */')).toHaveLength(2)
    expect(css).toMatch(/\.cg-canvas \{ overflow-x: auto;/)
    expect(css).toMatch(/@media \(max-width: 1100px\) \{\s*\.cg-body \{ grid-template-columns: minmax\(0, 1fr\); \}/)
  })
})
