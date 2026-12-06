import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import type { Fact } from '@/lib/hub'
import type { RunSummary } from '@/lib/hub'
import type { WbBox } from '@/lib/boxes'
import type { WorkEvent, WorkTask } from '@/lib/work-board-catalog'
import type { WbAgent, WorkbenchView } from '@/lib/workbench-catalog'
import {
  NODE_CAP, agentTouches, blastRadius, bounds, buildLivingGraph, factsValidAt, filterFacts, fitView, runOf, searchNodes, settle, stepLayout,
  validTicks, zoomAt,
} from '@/lib/living-graph'
import { DEFAULT_PREFS } from '@/lib/profile-prefs'
import { DIAGRAMS, DICTIONARY, DICTIONARY_CATEGORIES, filterDictionary } from '@/lib/visual-dictionary'
import { VisualDiagramSvg } from '@/components/VisualDiagramSvg'
import { VisualDictionaryClient } from '@/components/VisualDictionaryClient'
import Dictionary from '@/app/dictionary/page'
import { buildNav } from '@/lib/nav'
import { flattenNav, filterLinks } from '@/lib/palette'
import { loadCatalog } from '@/lib/catalog'
import { LivingKnowledgeGraph } from '@/components/LivingKnowledgeGraph'
import { buildTimeline, timelineCounts } from '@/lib/coordination-timeline'
import { CoordinationTimeline } from '@/components/CoordinationTimeline'
import { IMAGE_PRESETS, emptyDraft, previewManifests, toYaml } from '@/lib/box-template-preview'
import { BoxTemplateBuilder, draftProblems } from '@/components/BoxTemplateBuilder'
import { AgentsStudioClient } from '@/components/AgentsStudioClient'
import { PINNED_IMAGE_RE, type BoxTemplate } from '@/lib/box-templates'

// Spec 0050: the Living Knowledge Graph (the default view of /facts), the Visual Dictionary (/dictionary), /agents' Box
// Builder & Templates and Live Coordination Timeline, and /work's Max parallel field in the dark theme.

const ev = (ref = 'run-a/receipt.json', kind = 'receipt', notes: string | null = null) => ({ evidence_id: 'e', source_kind: kind, source_ref: ref, content_sha256: null, observed_at: '2026-12-01T00:00:00Z', notes })
const fact = (id: string, s: string, p: string, o: string, extra: Partial<Fact> = {}): Fact => ({
  fact_id: id, subject_id: s, predicate: p, object_value: o, trust_grade: 'sourced', evidence_id: 'e', valid_from: '2026-12-01T00:00:00Z', valid_to: null,
  recorded_at: '2026-12-01T00:00:00Z', superseded_at: null, superseded_by: null, evidence: ev(), ...extra,
})
const GRAPH: Fact[] = [
  fact('f1', 'agent:builder', 'runs_on', 'host:node-a'),
  fact('f2', 'svc:api', 'depends_on', 'db:facts'),
  fact('f3', 'host:node-a', 'serves', 'svc:api'),
  fact('f4', 'svc:api', 'status', 'ok', { trust_grade: 'measured_live', evidence: ev('probe-1', 'probe') }),
  fact('f5', 'loop-run:r1', 'touched', 'svc:api', { source: 'runtime', evidence: ev('r1', 'run_receipt', 'runtime fact asserted by agent-builder'), recorded_at: '2026-12-05T10:00:00Z' }),
  fact('f6', 'db:facts', 'version', '16', { valid_from: '2026-11-01T00:00:00Z', valid_to: '2026-11-20T00:00:00Z' }),
]

describe('the living knowledge graph model (spec 0050)', () => {
  it('draws up to 250 nodes, the busiest subjects first, and says how many it left out', () => {
    expect(NODE_CAP).toBe(250)
    const many = Array.from({ length: 200 }, (_, i) => fact(`m${i}`, `svc:s${i % 150}`, 'p', `v${i}`))
    // Spec 0052 folds values into their entity by default; Show values draws them as leaves, as spec 0050 did.
    const g = buildLivingGraph(many, NODE_CAP, { showValues: true })
    expect(g.nodes.length).toBeLessThanOrEqual(250)
    expect(g.nodes.length).toBeGreaterThan(60)
    expect(g.drawnFacts).toBeLessThan(g.facts)
    expect(g.totalNodes).toBe(350)
  })
  it('seeds deterministically, each entity round the busiest neighbour it hangs off (spec 0052 replaced the orbits)', () => {
    const a = buildLivingGraph(GRAPH), b = buildLivingGraph(GRAPH)
    expect(a.nodes.map((n) => [n.id, n.x, n.y])).toEqual(b.nodes.map((n) => [n.id, n.x, n.y]))
    // svc:api has the most links, so it is the hub the rest hang off; its status is folded in, not drawn.
    expect(a.hubs).toEqual(['svc:api'])
    expect(a.nodes.find((n) => n.id === 'host:node-a')!.parent).toBe('svc:api')
    expect(a.nodes.find((n) => n.id === 'svc:api')!.attrs.map((x) => `${x.predicate}=${x.value}`)).toEqual(['status=ok'])
    expect(a.nodes.some((n) => n.kind === 'literal')).toBe(false)
    // With Show values, a value hangs off its own subject as a leaf.
    const v = buildLivingGraph(GRAPH, NODE_CAP, { showValues: true })
    expect(v.nodes.find((n) => n.id === 'lit:svc:api\u0000ok')!.parent).toBe('svc:api')
  })
  it('steps the simulation toward rest, and a pinned node does not move', () => {
    const g = buildLivingGraph(GRAPH)
    const pin = g.nodes[0]; pin.pinned = true
    const at = [pin.x, pin.y]
    const first = stepLayout(g, 1)
    settle(g, 200)
    expect(stepLayout(g, 0.01)).toBeLessThan(first)
    expect([pin.x, pin.y]).toEqual(at)
    for (const n of g.nodes) expect(Number.isFinite(n.x) && Number.isFinite(n.y)).toBe(true)
  })
  it('fits the view and zooms about the cursor, the point under it staying put', () => {
    const v = fitView(bounds([{ x: -100, y: -50, r: 10 }, { x: 100, y: 50, r: 10 }], 0), 400, 200)
    expect(v.k).toBeCloseTo(Math.min(400 / 220, 200 / 120), 5)
    const z = zoomAt(v, 2, 50, 60)
    expect(((50 - z.x) / z.k)).toBeCloseTo((50 - v.x) / v.k, 6)
    expect(zoomAt(v, 1000, 0, 0).k).toBe(4)
  })
  it('gives a node\'s blast radius: downstream along its facts, upstream along facts naming it, two hops', () => {
    const g = buildLivingGraph(GRAPH, NODE_CAP, { showValues: true })
    const b = blastRadius(g, 'svc:api', 2)
    expect([...b.downstream].sort()).toEqual(['db:facts', 'lit:db:facts\u000016', 'lit:svc:api\u0000ok'])
    expect([...b.upstream].sort()).toEqual(['agent:builder', 'host:node-a', 'loop-run:r1'])
    expect(b.hops.get('svc:api')).toBe(0)
    expect(b.hops.get('host:node-a')).toBe(1)
    expect(b.hops.get('agent:builder')).toBe(2)
    expect(b.edges.get('e:f2')).toBe('out')
    expect(b.edges.get('e:f3')).toBe('in')
    expect(blastRadius(g, 'svc:api', 1).upstream.has('agent:builder')).toBe(false)
  })
  it('filters by valid time (when a fact held) apart from recorded time, and by kind and grade', () => {
    expect(validTicks(GRAPH)).toEqual(['2026-11-01T00:00:00Z', '2026-11-20T00:00:00Z', '2026-12-01T00:00:00Z'])
    expect(factsValidAt(GRAPH, '2026-11-10T00:00:00Z').map((f) => f.fact_id)).toEqual(['f6'])
    expect(factsValidAt(GRAPH, '2026-12-02T00:00:00Z').map((f) => f.fact_id)).toEqual(['f1', 'f2', 'f3', 'f4', 'f5'])
    expect(factsValidAt(GRAPH, null)).toHaveLength(6)
    // Spec 0052: an edge stays only when both its ends' kinds are kept.
    expect(filterFacts(GRAPH, new Set(['system']), null).map((f) => f.fact_id)).toEqual(['f4'])
    expect(filterFacts(GRAPH, new Set(['system', 'db']), null).map((f) => f.fact_id)).toEqual(['f2', 'f4', 'f6'])
    expect(filterFacts(GRAPH, null, new Set(['measured_live'])).map((f) => f.fact_id)).toEqual(['f4'])
  })
  it('rings the nodes agents touched, from runtime facts, verifying evidence, live runs and claimed tasks only', () => {
    const runs: RunSummary[] = [{ run_id: 'r1', graph_id: 'pr-review-loop', status: 'RUNNING', final_node: null, total_tokens_in: 0, total_tokens_out: 0, created_at: '2026-12-05T09:00:00Z', updated_at: '2026-12-05T11:00:00Z', finished_at: null, receipt_sha256: null }]
    const tasks = [{ id: 't1', title: 'x', status: 'in_progress', claimed_by: 'reviewer', assignee_agent_id: null, claimed_at: '2026-12-05T11:30:00Z', updated_at: '2026-12-05T11:30:00Z', run_id: 'r1' }] as unknown as WorkTask[]
    const t = agentTouches({ facts: GRAPH, runs, tasks })
    expect(t.get('loop-run:r1')!.map((x) => `${x.agent}:${x.kind}`).sort()).toEqual(['agent-builder:asserted', 'agent-builder:verified', 'pr-review-loop:read', 'reviewer:read'])
    // A notebook fact's probe or receipt names no agent, so it rings nothing.
    expect(t.get('svc:api')!.map((x) => `${x.agent}:${x.kind}`)).toEqual(['agent-builder:asserted'])
    expect(t.has('agent:builder')).toBe(false)
    // A window drops old touches when a clock is given.
    expect(agentTouches({ facts: GRAPH, runs, tasks, now: Date.parse('2026-12-30T00:00:00Z'), windowHours: 24 }).size).toBe(0)
    expect(runOf('loop-run:abc')).toBe('abc')
    expect(runOf('svc:api')).toBeNull()
  })
  it('finds nodes by id or label, an exact id first', () => {
    const g = buildLivingGraph(GRAPH)
    expect(searchNodes(g.nodes, 'API')).toEqual(['svc:api'])
    expect(searchNodes(g.nodes, 'node')[0]).toBe('host:node-a')
    expect(searchNodes(g.nodes, '   ')).toEqual([])
  })
})

describe('/facts: the living graph is the default view (spec 0050)', () => {
  const view = (extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(LivingKnowledgeGraph, { facts: GRAPH, query: {}, ...extra }))
  it('defaults the browser preference to the graph, and draws its toolbar, kind filter and bi-temporal scrubber', () => {
    expect(DEFAULT_PREFS.defaultFactsView).toBe('graph')
    const h = view()
    expect(h).toContain('aria-label="Graph tools"')
    for (const s of ['aria-label="Zoom in"', 'aria-label="Zoom out"', '> Reset</button>', 'Hologram · Living Brain', 'placeholder="Search and focus…"']) expect(h).toContain(s)
    expect(h).toMatch(/class="btn sm lkg-holo-toggle" aria-pressed="true"/)
    expect(h).toContain('aria-label="Filter by ontology kind"')
    expect(h).toContain('aria-label="Bi-temporal validity scrubber"')
    expect(h).toContain('<label for="fg-valid-range" class="fg-asof-label">Valid at</label>')
    expect(h).toContain('<label for="fg-asof-range" class="fg-asof-label">As recorded at</label>')
    expect(h).toContain('aria-label="Agent touches"')
    // Without script, the static picture of the same facts.
    expect(h).toContain('class="graph-svg facts-svg"')
    expect(view({ initialHologram: false })).not.toContain('aria-label="Agent touches"')
  })
  it('opens the inspector for a picked node with its provenance, and its agent touches', () => {
    const h = view({ initialSelected: 'loop-run:r1' })
    expect(h).toContain('aria-label="Selected node"')
    expect(h).toContain('Live agent touches')
    expect(h).toContain('<strong>agent-builder</strong> asserted')
    expect(h).toContain('run_receipt: <code>r1</code>')
    // A node not drawn opens nothing.
    expect(view({ initialSelected: 'host:nowhere' })).not.toContain('aria-label="Selected node"')
  })
  it('honours reduced motion: no animation runs before the browser says it may, and the CSS stops the rest', () => {
    const src = readFileSync('src/components/LivingKnowledgeGraph.tsx', 'utf8')
    expect(src).toContain("matchMedia?.('(prefers-reduced-motion: reduce)')")
    expect(src).toContain("loadPrefs().motion === 'reduced'")
    expect(src).toMatch(/const animating = !p\.reduced &&/)
    expect(src).not.toMatch(/Math\.random/)
  })
})

describe('the visual dictionary (spec 0050)', () => {
  it('has at least 14 entries in four categories, the six graph types among them, each with a picture, a contrast and a hub link', () => {
    expect(DICTIONARY.length).toBeGreaterThanOrEqual(14)
    expect(DICTIONARY_CATEGORIES.map((c) => c.label)).toEqual(['All', 'Execution & Loops', 'Graphs & Memory', 'Agents & Boxes', 'Connect & Security'])
    for (const c of DICTIONARY_CATEGORIES.slice(1)) expect(DICTIONARY.some((e) => e.category === c.id), c.id).toBe(true)
    expect(DICTIONARY.filter((e) => e.sixGraphs).map((e) => e.term)).toEqual(['Goal Decomposition Graph', 'Workflow Graph', 'Agent Capability Graph', 'Agent Team Graph', 'Communication Graph', 'State Evolution Graph'])
    for (const t of ['Loop', 'Knowledge Graph & Layer ❼ Ontology', 'Coordination Graph', 'Harness', 'Agent-Box', 'Connector & Secret Vault', 'Task DAG & Waves', 'Judge Panel & Approval Gate']) expect(DICTIONARY.map((e) => e.term)).toContain(t)
    expect(DICTIONARY.find((e) => e.id === 'loop')!.formula).toBe('Agent = Loop(LLM + Harness)')
    for (const e of DICTIONARY) {
      expect(DIAGRAMS).toContain(e.diagram)
      expect(e.notToBeConfusedWith.why.length).toBeGreaterThan(20)
      expect(e.hub.href.startsWith('/')).toBe(true)
      expect(['built', 'partial', 'not built']).toContain(e.status)
    }
    expect(new Set(DICTIONARY.map((e) => e.id)).size).toBe(DICTIONARY.length)
    // Honest: what is not built says so.
    expect(DICTIONARY.find((e) => e.id === 'communication-graph')!.status).toBe('not built')
  })
  it('filters by category and by words in a term, an alias or a definition, terms that start with the query first', () => {
    expect(filterDictionary(DICTIONARY, 'connect', '').map((e) => e.id)).toEqual(['connector-vault', 'policy-gate'])
    expect(filterDictionary(DICTIONARY, 'all', 'vault')[0].id).toBe('connector-vault')
    expect(filterDictionary(DICTIONARY, 'all', 'bi-temporal').map((e) => e.id)).toContain('knowledge-graph')
    expect(filterDictionary(DICTIONARY, 'agents', 'loop')).not.toContainEqual(expect.objectContaining({ category: 'execution' }))
    expect(filterDictionary(DICTIONARY, 'all', 'zzzz')).toEqual([])
  })
  it('draws every diagram as a named image with an arrowhead of its own', () => {
    for (const k of DIAGRAMS) {
      const h = renderToStaticMarkup(createElement(VisualDiagramSvg, { kind: k, label: `Diagram ${k}` }))
      expect(h).toContain(`role="img" aria-label="Diagram ${k}" data-diagram="${k}"`)
      expect(h).toMatch(/<marker id="vd-arrow-[A-Za-z0-9_-]+"/)
      expect(h).not.toMatch(/fill="#|stroke="#/)
    }
  })
  it('renders /dictionary with every card, the category pills and its first filter from the address', async () => {
    const all = renderToStaticMarkup(await Dictionary({ searchParams: Promise.resolve({}) }))
    expect(all).toContain('Visual Dictionary')
    expect(all.match(/class="card vd-card /g)).toHaveLength(DICTIONARY.length)
    expect(all.match(/Not to be confused with /g)!.length).toBeGreaterThanOrEqual(DICTIONARY.length)
    expect(all.match(/>Open in Hub /g)).toHaveLength(DICTIONARY.length)
    for (const c of DICTIONARY_CATEGORIES) expect(all).toContain(`>${c.label.replace('&', '&amp;')} <strong>`)
    const some = renderToStaticMarkup(await Dictionary({ searchParams: Promise.resolve({ category: 'graphs', q: 'graph' }) }))
    expect(some).toMatch(/aria-pressed="true">Graphs &amp; Memory/)
    expect(some.match(/class="card vd-card /g)!.length).toBeLessThan(DICTIONARY.length)
    const none = renderToStaticMarkup(createElement(VisualDictionaryClient, { entries: DICTIONARY, initialQuery: 'zzzz' }))
    expect(none).toContain('No term matches')
  })
  it('is in the side menu under Build and in the command palette', () => {
    const nav = buildNav(loadCatalog('catalog'))
    expect(nav.sections.find((s) => s.id === 'build')!.links.map((l) => l.href)).toContain('/dictionary')
    expect(filterLinks(flattenNav(nav), 'dict').map((l) => l.href)).toEqual(['/dictionary'])
    expect(readFileSync('../../.github/workflows/ci.yml', 'utf8')).toContain('test "$n" -eq 15')
  })
})

const AGENT = { agent_id: 'builder', display_name: 'Builder', handle: 'builder', primary_model: null, box_runtime: 'k8s-job', box_target: 'c1', skills: ['tdd'] } as unknown as WbAgent
const TEMPLATE: BoxTemplate = {
  template_id: 'bt-0123456789abcdef', name: 'workspace', description: '', base_image: IMAGE_PRESETS[0].image, command: ['sleep', '1800'],
  cpu_millicores: 500, memory_mb: 512, ephemeral_mb: 1024, timeout_seconds: 1800, egress_policy: 'loop_engine_only', allowed_hosts: [], connector_ids: [],
  created_by: 'owner', created_at: '2026-12-06T00:00:00Z', updated_at: '2026-12-06T00:00:00Z',
}

describe('/agents: the Box Builder & Templates (spec 0050)', () => {
  it('pins every preset image by digest and previews an argv keep-alive Job with requests equal to limits', () => {
    for (const p of IMAGE_PRESETS) expect(PINNED_IMAGE_RE.test(p.image), p.label).toBe(true)
    const d = emptyDraft()
    const { job, policy, manifest: yaml } = previewManifests({ ...d, cpu_millicores: 1500, memory_mb: 2048, ephemeral_mb: 4096, timeout_seconds: 3600 }, AGENT)
    const c = job.spec.template.spec.containers[0]
    expect(c.command).toEqual(['sleep', '1800'])
    expect(c.resources.requests).toEqual(c.resources.limits)
    expect(c.resources.limits).toEqual({ cpu: '1500m', memory: '2048Mi', 'ephemeral-storage': '4096Mi' })
    expect(job.spec.activeDeadlineSeconds).toBe(3600)
    expect(c.env.find((e) => e.name === 'HUB_LOOP_ENGINE_URL')!.value).toBe('http://loop-engine.loop-engine.svc.cluster.local:8090')
    expect(policy.spec.egress).toHaveLength(2)
    expect(yaml).toContain('command:\n')
    expect(yaml).toContain('- "sleep"')
    expect(yaml).not.toContain('central-hub.svc')
  })
  it('previews each egress policy: deny_all has no rule, https_allowlist opens only 443 to public addresses', () => {
    expect(previewManifests({ ...emptyDraft(), egress_policy: 'deny_all' }).policy.spec.egress).toEqual([])
    const https = previewManifests({ ...emptyDraft(), egress_policy: 'https_allowlist', allowed_hosts: ['github.com'] })
    const rule = https.policy.spec.egress[2] as { to: { ipBlock: { cidr: string; except: string[] } }[]; ports: { port: number }[] }
    expect(rule.ports).toEqual([{ protocol: 'TCP', port: 443 }])
    expect(rule.to[0].ipBlock.cidr).toBe('0.0.0.0/0')
    expect(rule.to[0].ipBlock.except).toHaveLength(7)
    expect(https.manifest).toContain('hub-box/allowed-hosts: "github.com"')
  })
  it('refuses a shell, a metacharacter, an unpinned image and hosts that are not public names before asking loop-engine', () => {
    expect(draftProblems({ ...emptyDraft(), name: 'ok' })).toEqual({})
    const bad = draftProblems({ ...emptyDraft(), name: '', base_image: 'debian:12', command: ['sh', '-c', 'sleep 1'], egress_policy: 'https_allowlist', allowed_hosts: ['localhost'] })
    expect(Object.keys(bad).sort()).toEqual(['allowed_hosts', 'base_image', 'command', 'name'])
    expect(draftProblems({ ...emptyDraft(), name: 'x', command: ['sleep', '1; reboot'] }).command).toMatch(/metacharacter/)
    expect(draftProblems({ ...emptyDraft(), name: 'x', cpu_millicores: 99 }).cpu_millicores).toMatch(/100 to 4000/)
  })
  it('writes YAML as box_runner does: block style, every string quoted', () => {
    expect(toYaml({ a: { b: ['x', 1, true] }, 'k/v': null, 'a b': {}, e: [] })).toBe('a:\n  b:\n    - "x"\n    - 1\n    - true\nk/v: null\n"a b": {}\ne: []\n')
  })
  it('renders the builder with the saved templates, the live preview and Launch Box from Template, read-only for a viewer', () => {
    const h = renderToStaticMarkup(createElement(BoxTemplateBuilder, { templates: [TEMPLATE], agents: [AGENT], canWrite: true }))
    expect(h).toContain('aria-label="Box Builder and templates"')
    expect(h).toContain('<b>workspace</b>')
    expect(h).toContain('Hardened Job + NetworkPolicy')
    expect(h).toContain('Launch Box from Template')
    expect(h).toContain('Previewed in this browser')
    expect(h).toContain('pinned by digest')
    const ro = renderToStaticMarkup(createElement(BoxTemplateBuilder, { templates: [], templatesNote: 'an admin is needed', agents: [AGENT], canWrite: false }))
    expect(ro).toMatch(/<button type="button" class="btn primary" disabled="" title="Save the template first">/)
    expect(ro).toContain('An admin is needed. The builder below still previews')
  })
})

describe('/agents: the Live Coordination Timeline (spec 0050)', () => {
  const tasks = [{ id: 't1', title: 'Build it', status: 'in_progress', claimed_by: 'builder', claimed_at: '2026-12-06T10:00:00Z', assignee_agent_id: 'builder', run_id: null, updated_at: '2026-12-06T10:00:00Z' }] as unknown as WorkTask[]
  const events = [{ seq: 3, task_id: 't1', kind: 'handoff', actor: 'builder', from_agent: 'builder', to_agent: 'reviewer', body: 'over to you', meta: {}, created_at: '2026-12-06T11:00:00Z' }] as WorkEvent[]
  const runs = [{ run_id: 'r9', graph_id: 'pr-review-loop', status: 'RUNNING', final_node: null, total_tokens_in: 0, total_tokens_out: 0, created_at: '2026-12-06T09:00:00Z', updated_at: '2026-12-06T12:00:00Z', finished_at: null, receipt_sha256: null }] as RunSummary[]
  const boxes = [{ box_id: 'bx-0011223344556677', agent_id: 'builder', run_id: null, target: 'c1', k8s_namespace: 'hub-agents', k8s_job_name: 'hub-box-builder-00112233', pod_name: null, status: 'running', exit_code: null, command_summary: 'img (sleep 1800)', created_by: 'owner', dry_run: false, log_lines_read: 0, started_at: null, finished_at: null, created_at: '2026-12-06T08:00:00Z', updated_at: '2026-12-06T08:00:00Z' }] as WbBox[]
  it('merges handoffs, claims, runs and box launches newest first, and counts the active ones', () => {
    const items = buildTimeline({ tasks, events, runs, boxes })
    expect(items.map((i) => i.kind)).toEqual(['run', 'handoff', 'claim', 'box'])
    expect(items[0].title).toBe('pr-review-loop is running')
    expect(items[1].title).toBe('handed t1 to reviewer')
    expect(timelineCounts(items)).toEqual({ handoff: 1, claim: 1, run: 1, box: 1, active: 3 })
    // A box names its argv, not the long image reference.
    expect(items[3].detail).toBe('hub-box-builder-00112233 · sleep 1800')
  })
  it('renders the timeline with an Auto-refresh toggle, off at first', () => {
    const h = renderToStaticMarkup(createElement(CoordinationTimeline, { initial: { tasks, events, runs, boxes }, agents: [AGENT], live: false }))
    expect(h).toContain('Live Coordination Timeline')
    expect(h).toMatch(/aria-pressed="false"[^>]*>.*Auto-refresh \(5s\)/)
    expect(h).toContain('data-brand="kubernetes"')
    expect(h.match(/class="ct-item /g)).toHaveLength(4)
  })
  it('puts the builder and the timeline on /agents?view=boxes, and the timeline beside the coordination graph', () => {
    const view: WorkbenchView = { state: 'off', canWrite: false, agents: [AGENT], providers: [], models: [], usage: null, notes: {} } as unknown as WorkbenchView
    const boxesView = renderToStaticMarkup(createElement(AgentsStudioClient, { view, sheets: [], sheetsNote: null, initialView: 'boxes', templates: { templates: [] }, runs }))
    expect(boxesView).toContain('Box Builder &amp; Templates')
    expect(boxesView).toContain('aria-label="Box Builder and templates"')
    expect(boxesView).toContain('Live Coordination Timeline')
    const graph = renderToStaticMarkup(createElement(AgentsStudioClient, { view, sheets: [], sheetsNote: null, initialView: 'graph', runs }))
    expect(graph).toContain('Live Coordination Timeline')
  })
})

describe('/work: Max parallel in the dark theme (spec 0050)', () => {
  it('styles the field with the surface, border and text tokens and a dark colour scheme', () => {
    const css = readFileSync('src/styles/app.css', 'utf8')
    expect(css).toMatch(/\.dag-par input \{[^}]*background: var\(--surface\);[^}]*color: var\(--text\);/)
    expect(css).toMatch(/\.dag-par input \{[^}]*border: 1px solid var\(--border\)/)
    expect(css).toContain(':root[data-theme="dark"] .dag-par input { color-scheme: dark; }')
  })
})
