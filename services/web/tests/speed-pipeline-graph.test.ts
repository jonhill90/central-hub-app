import { describe, expect, it } from 'vitest'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync } from 'node:fs'
import { SpeedPipelineGraph, SpeedPipelineView } from '@/components/SpeedPipelineGraph'
import { GraphsWorkspaceClient, filterDags } from '@/components/GraphsWorkspaceClient'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { layoutLoopGraph, loopBodies } from '@/lib/loop-graph-layout'
import { loopRules } from '@/lib/loop-governance'
import { parseGraphsView } from '@/lib/page-views'
import {
  PIPELINE_EDGES, PIPELINE_NODES, criticalSteps, longestChain, matchesFilter, topologicalOrder, type PipelineFilter,
} from '@/lib/speed-pipeline-graph'

// SPEC-0132: the delivery pipeline speed graph and /graphs.
const pad = (p: string, i: number) => `${p}${String(i + 1).padStart(2, '0')}`

type Props = { children?: ReactNode; onClick?: () => void; 'data-node'?: string; 'data-edge'?: string; 'data-filter'?: string }
function elements(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Props>(node)) return []
  return [node, ...elements(node.props.children)]
}
function press(match: (p: Props) => boolean) {
  const calls: { filter?: PipelineFilter; selected?: string } = {}
  const tree = SpeedPipelineView({ filter: 'all', selected: 'N01', onFilter: (f) => { calls.filter = f }, onSelect: (id) => { calls.selected = id } })
  const found = elements(tree).find((el) => match(el.props))
  expect(found).toBeDefined()
  found!.props.onClick!()
  return calls
}
const draw = (filter: PipelineFilter = 'all', selected = 'N01') =>
  renderToStaticMarkup(createElement(SpeedPipelineView, { filter, selected, onFilter: () => {}, onSelect: () => {} }))

describe('the pipeline model', () => {
  it('holds exactly N01..N16 and E01..E17', () => {
    expect(PIPELINE_NODES.map((n) => n.id)).toEqual(Array.from({ length: 16 }, (_, i) => pad('N', i)))
    expect(PIPELINE_EDGES.map((e) => e.id)).toEqual(Array.from({ length: 17 }, (_, i) => pad('E', i)))
    const pairs = PIPELINE_EDGES.map((e) => `${e.from.slice(1)}-${e.to.slice(1)}`)
    expect(pairs).toEqual(['01-02', '02-03', '03-04', '04-05', '04-06', '05-07', '06-07', '07-08', '07-09', '08-10', '09-10', '10-11', '11-12', '12-13', '13-14', '14-15', '15-16'])
  })

  it('is acyclic, and a back edge would be caught', () => {
    const order = topologicalOrder(PIPELINE_NODES, PIPELINE_EDGES)!
    expect(order).toHaveLength(16)
    for (const e of PIPELINE_EDGES) expect(order.indexOf(e.from)).toBeLessThan(order.indexOf(e.to))
    expect(topologicalOrder(PIPELINE_NODES, [...PIPELINE_EDGES, { from: 'N16', to: 'N01' }])).toBeNull()
    expect(longestChain()).toHaveLength(14)
    expect(criticalSteps()).toHaveLength(16)
  })

  it('claims no measurement it does not have', () => {
    for (const item of [...PIPELINE_NODES, ...PIPELINE_EDGES]) {
      expect(['configured limit', 'not measured'], item.id).toContain(item.time.provenance)
      expect(item.time.value === null, item.id).toBe(item.time.provenance === 'not measured')
      expect(item.status, item.id).not.toBe('slow')
      expect(item.fix && item.evidence && item.owner, item.id).toBeTruthy()
    }
    for (const n of PIPELINE_NODES.filter((x) => x.status === 'observed')) {
      const path = n.evidence.split(' ')[0]
      expect(existsSync(`../../${path}`), `${n.id} ${path}`).toBe(true)
    }
  })
})

describe('SpeedPipelineGraph', () => {
  it('draws every step and hand-off with the inspector and the critical path', () => {
    const h = renderToStaticMarkup(createElement(SpeedPipelineGraph))
    expect(h.match(/data-node="/g)).toHaveLength(16)
    expect(h.match(/data-edge="/g)).toHaveLength(17)
    expect(h).toContain('data-testid="speed-inspector"')
    expect(h).toContain('longest chain is 14 of 16 steps')
    expect(h).toContain('0 steps have a live timing')
    expect(h).toContain('P0 on a longest chain: N09, N15.')
  })

  it('P0 Bottlenecks dims all but the P0 steps', () => {
    expect(press((p) => p['data-filter'] === 'p0').filter).toBe('p0')
    const h = draw('p0')
    const lit = [...h.matchAll(/data-node="(N\d\d)" data-status="\w+" data-dim="false"/g)].map((m) => m[1])
    expect(lit).toEqual(PIPELINE_NODES.filter((n) => matchesFilter(n, 'p0')).map((n) => n.id))
    expect(lit).toEqual(['N09', 'N15'])
  })

  it('a pressed step or hand-off fills the inspector', () => {
    expect(press((p) => p['data-node'] === 'N09').selected).toBe('N09')
    expect(press((p) => p['data-edge'] === 'E16').selected).toBe('E16')
    const node = draw('all', 'N04')
    expect(node).toContain('<h3>N04 Agent Coding</h3>')
    expect(node).toContain('data-testid="speed-provenance">configured limit</span>')
    const edge = draw('all', 'E16')
    expect(edge).toContain('<dd>N14 to N15</dd>')
    expect(edge).toContain('data-testid="speed-provenance">not measured</span>')
  })
})

describe('/graphs tabs', () => {
  const props = {
    graphs: [...BUNDLED_GRAPHS], source: 'bundled' as const,
    factGraph: { ok: true as const, text: '3 entities, 4 facts' }, vaultGraph: { ok: false as const, reason: 'no notebook' },
  }
  const tab = (initialView: 'dags' | 'speed' | 'knowledge') => renderToStaticMarkup(createElement(GraphsWorkspaceClient, { ...props, initialView }))

  it('shows DAGs, the speed graph or the knowledge cards with real or unavailable counts', () => {
    expect(tab('dags')).toContain('data-testid="loops-explorer"')
    expect(tab('speed')).toContain('data-testid="speed-pipeline"')
    const k = tab('knowledge')
    expect(k).toContain('href="/facts"')
    expect(k).toContain('href="/notebook"')
    expect(k).toContain('3 entities, 4 facts')
    expect(k).toContain('Count unavailable: no notebook')
    expect(parseGraphsView('speed')).toBe('speed')
    expect(parseGraphsView('nope')).toBe('dags')
  })
})

describe('/graphs separates pure DAGs from bounded loops', () => {
  // Cycle detection independent of the layout's: a depth-first walk that meets a step already on its own path.
  const cyclic = (g: (typeof BUNDLED_GRAPHS)[number]) => {
    const onPath = new Set<string>(), done = new Set<string>()
    const walk = (id: string): boolean => {
      if (onPath.has(id)) return true
      if (done.has(id)) return false
      onPath.add(id)
      const found = g.edges.some((e) => e.from === id && walk(e.to))
      onPath.delete(id)
      done.add(id)
      return found
    }
    return g.edges.some((e) => walk(e.from))
  }
  const names = (gs: readonly { name: string }[]) => gs.map((g) => g.name)

  it('puts every acyclic topology under Pure DAGs and every retry topology under bounded loops', () => {
    const pure = BUNDLED_GRAPHS.filter((g) => !cyclic(g)), loops = BUNDLED_GRAPHS.filter(cyclic)
    expect(pure.length).toBeGreaterThan(0)
    expect(loops.length).toBeGreaterThan(0)
    expect(names(filterDags(BUNDLED_GRAPHS, 'pure'))).toEqual(names(pure))
    expect(names(filterDags(BUNDLED_GRAPHS, 'loops'))).toEqual(names(loops))
    expect(filterDags(BUNDLED_GRAPHS, 'all')).toHaveLength(BUNDLED_GRAPHS.length)
  })

  it('counts a bounded self-loop as a bounded loop, not a pure DAG', () => {
    const g: (typeof BUNDLED_GRAPHS)[number] = {
      ...BUNDLED_GRAPHS[0], id: 'self-loop', name: 'self-loop', entry: 's', panels: [],
      nodes: [{ ...BUNDLED_GRAPHS[0].nodes[0], id: 's' }, { ...BUNDLED_GRAPHS[0].nodes[0], id: 'stop', kind: 'abort' }],
      edges: [{ from: 's', to: 's', on: null, max_rounds: 2, on_exhausted: 'stop' }],
    }
    expect(filterDags([g], 'pure')).toHaveLength(0)
    expect(filterDags([g], 'loops')).toHaveLength(1)
    expect(loopRules([g])).toHaveLength(1)
    const folded = layoutLoopGraph(g, { collapsed: loopBodies(g).map((b) => b.id) })
    expect(folded.nodes.find((n) => n.kind === 'subloop')?.sub).toEqual({ members: ['s'], maxRounds: 2 })
  })

  it('draws only the filtered topologies, with a link to /loops', () => {
    for (const filter of ['pure', 'loops'] as const) {
      const h = renderToStaticMarkup(createElement(GraphsWorkspaceClient, {
        graphs: [...BUNDLED_GRAPHS], source: 'bundled', initialDagFilter: filter,
        factGraph: { ok: false, reason: 'x' }, vaultGraph: { ok: false, reason: 'x' },
      }))
      const listed = [...h.matchAll(/data-loop-graph="([^"]+)"/g)].map((m) => m[1])
      expect(listed).toEqual(filterDags(BUNDLED_GRAPHS, filter).map((g) => g.id))
      expect(h).toContain(`data-dag-filter="${filter}" aria-pressed="true"`)
      expect(h).toContain('href="/loops"')
    }
  })
})
