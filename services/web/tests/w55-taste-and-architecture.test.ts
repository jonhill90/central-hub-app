import { describe, expect, it } from 'vitest'
import {
  buildLivingGraph,
  isTasteFact,
  normalizeTasteOntologyResponse,
  projectPreferencesToFacts,
  TASTE_PREDICATES,
} from '@/lib/living-graph'
import {
  CENTRAL_HUB_LIKEC4_SNAPSHOT,
  filterC4View,
  layoutC4View,
  loadCentralHubArchitecture,
  parseLikeC4,
} from '@/lib/architecture-likec4'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('W55 Living Graph Taste/Preferences projection', () => {
  const samplePrefs = {
    source: 'preferences.yaml',
    likes: [
      { id: 'like_compact', text: 'Compact KPI strip', scope: 'studio', route: '/studio', created_at: '2026-12-20T00:00:00Z' },
    ],
    dislikes: [
      { id: 'dislike_walls', text: 'Walls of text', scope: 'global', created_at: '2026-12-21T00:00:00Z' },
    ],
    active_constraints: [
      { id: 'rule_zero_ip', rule: 'Hostnames only, never raw IPs', scope: 'infra', element: 'ssh-client', created_at: '2026-12-22T00:00:00Z' },
    ],
    retired_constraints: [
      { id: 'rule_old', rule: 'Old constraint', scope: 'infra', created_at: '2026-12-01T00:00:00Z', retired_at: '2026-12-10T00:00:00Z', reason: 'superseded' },
    ],
  }

  it('projects likes, dislikes, and active/retired constraints with PREFERS, CONSTRAINS, and DECIDED_BY edges', () => {
    const projected = projectPreferencesToFacts(samplePrefs, { actor: 'owner', defaultRecordedAt: '2026-12-27T00:00:00Z' })
    expect(projected.counts?.prefers).toBe(2)
    expect(projected.counts?.constrains).toBe(2)
    expect(projected.counts?.superseded).toBe(1)
    expect(projected.counts?.decided_by).toBeGreaterThanOrEqual(4)

    const preds = new Set(projected.facts.map((f) => f.predicate))
    for (const p of TASTE_PREDICATES) {
      expect(preds.has(p)).toBe(true)
    }
    expect(projected.facts.every((f) => isTasteFact(f))).toBe(true)
  })

  it('normalizes both ontology graph payloads and raw preferences payloads', () => {
    const projected = projectPreferencesToFacts(samplePrefs, { actor: 'owner', defaultRecordedAt: '2026-12-27T00:00:00Z' })
    const fromOntology = normalizeTasteOntologyResponse(projected)
    expect(fromOntology?.facts.length).toBe(projected.facts.length)
    expect(normalizeTasteOntologyResponse({ offline: true, facts: [], meta: {} })).toBeNull()

    const fromRaw = normalizeTasteOntologyResponse(samplePrefs)
    expect(fromRaw?.facts.length).toBe(projected.facts.length)
  })

  it('merges Taste nodes into buildLivingGraph and respects includeTaste: false', () => {
    const taste = projectPreferencesToFacts(samplePrefs, { actor: 'owner', defaultRecordedAt: '2026-12-27T00:00:00Z' })
    const gOn = buildLivingGraph([], 100, { tasteOntology: taste, includeTaste: true })
    expect(gOn.nodes.some((n) => n.isTaste)).toBe(true)
    expect(gOn.edges.some((e) => e.taste === 'PREFERS')).toBe(true)
    expect(gOn.edges.some((e) => e.taste === 'CONSTRAINS')).toBe(true)
    expect(gOn.edges.some((e) => e.taste === 'DECIDED_BY')).toBe(true)

    const gOff = buildLivingGraph(taste.facts, 100, { meta: taste.meta, includeTaste: false })
    expect(gOff.nodes.length).toBe(0)
    expect(gOff.edges.length).toBe(0)
  })
})

describe('W55 LikeC4 Architecture Map parser & loader', () => {
  it('parses the embedded snapshot and real docs/architecture/central-hub.likec4 file', async () => {
    const fromSnap = parseLikeC4(CENTRAL_HUB_LIKEC4_SNAPSHOT, 'snapshot')
    expect(fromSnap.elements.length).toBeGreaterThanOrEqual(10)
    expect(fromSnap.relationships.length).toBeGreaterThanOrEqual(10)
    expect(fromSnap.views.map((v) => v.id).sort()).toEqual(['containers', 'context'])

    const loaded = await loadCentralHubArchitecture()
    expect(loaded.elements.length).toBeGreaterThanOrEqual(10)
    expect(loaded.source).toBe('file')

    const fileContent = readFileSync(resolve(process.cwd(), '../../docs/architecture/central-hub.likec4'), 'utf8')
    const fromFile = parseLikeC4(fileContent, 'file')
    expect(fromFile.elements.map((e) => e.id).sort()).toEqual(fromSnap.elements.map((e) => e.id).sort())
  })

  it('filters context and container views and computes deterministic layouts', () => {
    const model = parseLikeC4(CENTRAL_HUB_LIKEC4_SNAPSHOT, 'snapshot')

    const ctx = filterC4View(model, 'context')
    expect(ctx.elements.map((e) => e.id)).toContain('centralHub')
    expect(ctx.elements.map((e) => e.id)).toContain('operator')
    expect(ctx.relationships.length).toBeGreaterThan(0)
    const ctxLayout = layoutC4View(ctx.elements, 'context')
    expect(ctxLayout.nodes.length).toBe(ctx.elements.length)

    const ctrs = filterC4View(model, 'containers')
    expect(ctrs.elements.some((e) => e.id === 'centralHub.web')).toBe(true)
    expect(ctrs.elements.some((e) => e.id === 'centralHub.loopEngine')).toBe(true)
    expect(ctrs.elements.some((e) => e.id === 'centralHub.hubMcp')).toBe(true)
    const ctrLayout = layoutC4View(ctrs.elements, 'containers')
    expect(ctrLayout.nodes.length).toBe(ctrs.elements.length)
  })
})
