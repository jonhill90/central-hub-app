import { describe, expect, it } from 'vitest'
import { graphMetrics, type LabelBox, type LivingGraph } from '@/lib/living-graph'

// Spec 0051: the numbers /facts' canvas publishes as window.__HUB_GRAPH_METRICS__ for the real-data harness. Only the
// arithmetic is checked here; the harness reads the numbers from the real dump (scripts/realdata_visual_harness.py).

const node = (id: string, kind: 'entity' | 'literal', ek: LivingGraph['nodes'][number]['ek']) =>
  ({ id, kind, ek, label: id, name: id, degree: 1, x: 0, y: 0, vx: 0, vy: 0, r: 14, pinned: false, attrs: [], parent: null, rest: 0 })
const edge = (id: string, from: string, to: string) => ({ id, factId: id, from, to, predicate: 'p', grade: 'sourced' as const, superseded: false })
const G = {
  facts: 5, drawnFacts: 4,
  nodes: [node('agent:a', 'entity', 'agent'), node('area:x', 'entity', 'other'), node('note:y', 'entity', 'other'), node('lit:1', 'literal', null)],
  edges: [edge('e1', 'agent:a', 'area:x'), edge('e2', 'area:x', 'note:y'), edge('e3', 'note:y', 'lit:1'), edge('e4', 'agent:a', 'lit:1')],
}

describe('graphMetrics', () => {
  it('counts entities, values, entity-to-entity edges and the share of kind other', () => {
    const m = graphMetrics(G, 0.52, 900, 512, [], 0.6)
    expect(m).toMatchObject({ facts_loaded: 5, drawn_facts: 4, rendered_entity_nodes: 3, literal_leaf_nodes: 1, entity_edges: 2, share_kind_other: 0.6667, visible_labels: 0, label_overlap_ratio: 0, zoom: 0.52, settled: false })
    expect(m.entity_kinds).toEqual({ agent: 1, other: 2 })
  })
  it('counts only labels on the stage, and the share of those that overlap another', () => {
    const labels: LabelBox[] = [{ x: 10, y: 10, w: 50, h: 12 }, { x: 40, y: 15, w: 50, h: 12 }, { x: 300, y: 300, w: 40, h: 12 }, { x: 2000, y: 10, w: 40, h: 12 }]
    const m = graphMetrics(G, 1, 900, 512, labels, 0.001)
    expect(m.visible_labels).toBe(3)
    expect(m.label_overlap_ratio).toBe(0.6667)
    expect(m.settled).toBe(true)
  })
  it('counts a label only when its centre lies inside the stage', () => {
    // Centres: (-5, 50) left of the stage, (895, 50) inside, (450, 517) below it, (450, 0) on its top edge.
    const labels: LabelBox[] = [{ x: -30, y: 44, w: 50, h: 12 }, { x: 870, y: 44, w: 50, h: 12 }, { x: 430, y: 511, w: 40, h: 12 }, { x: 430, y: -6, w: 40, h: 12 }]
    expect(graphMetrics(G, 1, 900, 512, labels, 0.001).visible_labels).toBe(2)
  })
  it('answers zero shares for an empty graph', () => {
    expect(graphMetrics({ facts: 0, drawnFacts: 0, nodes: [], edges: [] }, 1, 10, 10, [], 0)).toMatchObject({ share_kind_other: 0, label_overlap_ratio: 0, rendered_entity_nodes: 0 })
  })
})
