import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { graphTopology, type GraphEntry, type GraphTopology } from '@/lib/loop-control'
import { CATALOG_FILTERS, OPERATIONAL_GRAPHS, filterGraphs, isOperational, operationalBadge } from '@/lib/operational-graphs'
import { GraphCatalog } from '@/components/GraphCatalog'

// Spec 0048: the graphs loop-engine ships (sixteen then, nineteen since spec 0057), the seven operational ones of arXiv:2608.21156v2 badged, and the
// /loops catalog's All / Operational / Delivery pills. tests/fixtures/loop-graphs/ is what GET /graphs/<name> draws
// (CI's topology check compares it with services/loop-engine/graphs/).
const DIR = 'tests/fixtures/loop-graphs'
const NAMES = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort()
const load = (n: string) => graphTopology(JSON.parse(readFileSync(path.join(DIR, n), 'utf8'))) as GraphTopology
const ENTRIES: GraphEntry[] = NAMES.map((n) => ({ name: n, valid: true, id: load(n).id, node_count: load(n).nodes.length }))

describe('the four new operational graphs (spec 0048)', () => {
  it('nineteen valid graphs since spec 0057; each new one of spec 0048 is scripts, asks and ends only, with its own checks', () => {
    expect(NAMES).toHaveLength(19)
    for (const n of NAMES) expect(load(n).valid, n).toBe(true)
    const checks = (n: string) => load(n).nodes.filter((x) => x.kind === 'script').map((x) => x.check)
    expect(checks('saga-compensate.json')).toEqual(['saga_inspect', 'saga_plan', 'saga_compensate', 'saga_verify'])
    // Spec 0057: G-Onto applies an approved version; G-Evolve checks and replays a candidate graph.
    expect(checks('ontology-evolve.json')).toEqual(['ontology_scan', 'ontology_draft', 'ontology_validate', 'ontology_propose', 'ontology_apply'])
    expect(checks('graph-evolve.json')).toEqual(['evolve_collect', 'evolve_classify', 'evolve_draft', 'evolve_candidate', 'evolve_counterfactual', 'evolve_record'])
    expect(checks('topology-route.json')).toEqual(['topology_collect', 'topology_score', 'topology_recommend', 'topology_apply'])
    for (const n of ['saga-compensate.json', 'ontology-evolve.json', 'graph-evolve.json', 'topology-route.json']) {
      expect(new Set(load(n).nodes.map((x) => x.kind)), n).toEqual(new Set(load(n).nodes.map((x) => x.kind).filter((k) => ['script', 'ask', 'deliver', 'abort'].includes(k))))
    }
    for (const n of ['saga-compensate.json', 'ontology-evolve.json', 'topology-route.json']) {
      expect(load(n).nodes.find((x) => x.id === 'owner_approval')?.kind, n).toBe('ask')
    }
  })
  it('names exactly the seven operational graphs with their badges, every one a shipped file', () => {
    expect(OPERATIONAL_GRAPHS).toEqual({
      'task-dag-execute.json': 'G-Exec · task DAG waves',
      'error-recovery.json': 'G-Recover · error recovery',
      'contradiction-resolve.json': 'G-Contradict · contradictions',
      'saga-compensate.json': 'G-Saga · compensating rollback',
      'ontology-evolve.json': 'G-Onto · ontology evolution',
      'graph-evolve.json': 'G-Evolve · graph metrics',
      'topology-route.json': 'G-Topology · reliability routing',
    })
    for (const n of Object.keys(OPERATIONAL_GRAPHS)) expect(NAMES).toContain(n)
    expect(operationalBadge('topology-route/v1')).toBe('G-Topology · reliability routing')
    expect(operationalBadge('saga-compensate/v1')).toBe('G-Saga · compensating rollback')
    for (const id of ['pr-review-loop/v1', '', null, undefined, 'constructor/v1', '__proto__/v1']) expect(operationalBadge(id)).toBeNull()
    expect(isOperational('toString')).toBe(false)
  })
})

describe('the /loops graph catalog filter pills (spec 0048)', () => {
  it('splits the nineteen into seven operational and twelve delivery graphs, the filter keeping the order', () => {
    expect(CATALOG_FILTERS).toEqual(['all', 'operational', 'delivery'])
    expect(filterGraphs(ENTRIES, 'all')).toEqual(ENTRIES)
    const ops = filterGraphs(ENTRIES, 'operational')
    const delivery = filterGraphs(ENTRIES, 'delivery')
    expect([ops.length, delivery.length]).toEqual([7, 12])
    expect(ops.map((g) => g.name)).toEqual(NAMES.filter((n) => n in OPERATIONAL_GRAPHS))
    expect(delivery.map((g) => g.name)).toContain('pr-review-loop.json')
    expect(delivery.some((g) => isOperational(g.name))).toBe(false)
  })
  it('renders the count, the three pills with All pressed, and every operational badge', () => {
    const html = renderToStaticMarkup(createElement(GraphCatalog, { graphs: [...ENTRIES, { name: 'broken.json', valid: false }] }))
    expect(html).toContain(' Loop Definitions (19)</h2>')
    expect(html).toContain('role="group" aria-label="Show loop definitions"')
    expect(html).toContain('aria-pressed="true">All <b>19</b></button>')
    expect(html).toContain('aria-pressed="false">Operational <b>7</b></button>')
    expect(html).toContain('aria-pressed="false">Delivery <b>12</b></button>')
    for (const badge of Object.values(OPERATIONAL_GRAPHS)) expect(html).toContain(`<span class="gc-tag">${badge}</span>`)
    expect(html.match(/<li class="gc-op">/g)).toHaveLength(7)
    expect(html.match(/<li>/g)).toHaveLength(12)
    expect(html).toContain('href="/runs?view=graph&amp;graph=topology-route.json"')
    expect(html).not.toContain('broken.json')
  })
  it('shows nothing without a valid graph', () => {
    expect(renderToStaticMarkup(createElement(GraphCatalog, { graphs: [{ name: 'broken.json', valid: false }] }))).toBe('')
  })
})
