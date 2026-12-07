import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { layoutGraph } from '@/lib/graph-layout'
import { graphTopology, type GraphTopology } from '@/lib/loop-control'

// Spec 0029: the /runs graph drawing's layout, on every starter graph. tests/fixtures/loop-graphs/ holds this app's own
// copy of loop-engine's GET /graphs/<name> answers (AGENTS.md rule 9); CI's docs job checks it against graphs/.
const DIR = 'tests/fixtures/loop-graphs'
const NAMES = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort()
const load = (name: string) => graphTopology(JSON.parse(readFileSync(path.join(DIR, name), 'utf8'))) as GraphTopology

describe('layoutGraph (spec 0029)', () => {
  it('has all nineteen graphs, each kept whole by the topology check', () => {
    // Spec 0040 adds infra-change, plan-decompose and research-synthesize; spec 0047 contradiction-resolve,
    // error-recovery and task-dag-execute; spec 0048 graph-evolve, ontology-evolve, saga-compensate and topology-route;
    // spec 0057 hook-loop, provenance-loop and zeroshot-loop.
    expect(NAMES).toEqual(['bugfix-reproduce-loop.json', 'contradiction-resolve.json', 'deep-research-verify-loop.json', 'error-recovery.json', 'graph-evolve.json', 'high-risk-security-audit-loop.json', 'hook-loop.json', 'infra-change-loop.json', 'ontology-evolve.json', 'plan-decompose-loop.json', 'pr-review-loop.json', 'provenance-loop.json', 'research-synthesize-loop.json', 'saga-compensate.json', 'scheduled-eval-loop.json', 'supervised-lane-loop.json', 'task-dag-execute.json', 'topology-route.json', 'zeroshot-loop.json'])
    for (const name of NAMES) {
      const t = load(name)
      expect(t?.valid, name).toBe(true)
      const raw = JSON.parse(readFileSync(path.join(DIR, name), 'utf8'))
      expect(t.nodes.map((n) => n.id), name).toEqual(raw.nodes.map((n: { id: string }) => n.id))
      expect(t.edges.length, name).toBe(raw.edges.length)
    }
  })

  for (const name of NAMES) {
    it(`${name}: every step placed once, no two boxes overlap, every edge drawn inside the picture`, () => {
      const t = load(name)
      const l = layoutGraph(t)
      const judges = new Set(t.panels.flatMap((p) => p.judges))
      const drawn = l.nodes.map((n) => n.id)
      expect(new Set(drawn).size).toBe(drawn.length)
      // Every node but a panel's judge has a box; every panel has one, with its judges inside.
      for (const n of t.nodes) expect(drawn.includes(n.id), n.id).toBe(!judges.has(n.id) || t.edges.some((e) => e.from === n.id || e.to === n.id))
      for (const p of t.panels) expect(l.nodes.find((n) => n.id === p.id)?.judges).toEqual(p.judges)
      expect(l.nodes[0]).toMatchObject({ id: t.entry, entry: true, layer: 0, row: 0 })
      for (const a of l.nodes) {
        expect(a.x).toBeGreaterThanOrEqual(0)
        expect(a.y).toBeGreaterThanOrEqual(0)
        expect(a.x + a.w).toBeLessThanOrEqual(l.width)
        expect(a.y + a.h).toBeLessThanOrEqual(l.height)
        for (const b of l.nodes) {
          if (a === b) continue
          const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y
          expect(apart, `${a.id} and ${b.id}`).toBe(true)
        }
      }
      // Every edge and exhausted-retry target is drawn, once per pair of ends.
      const pairs = new Set(t.edges.flatMap((e) => [`${e.from}>${e.to}`, ...(e.on_exhausted ? [`${e.from}>${e.on_exhausted}`] : [])]))
      expect(new Set(l.edges.map((e) => `${e.from}>${e.to}`))).toEqual(pairs)
      expect(l.edges).toHaveLength(pairs.size)
      for (const e of l.edges) {
        expect(drawn).toContain(e.from)
        expect(drawn).toContain(e.to)
        expect(e.path).toMatch(/^M-?[\d.]+,-?[\d.]+ C(-?[\d.]+,-?[\d.]+ ){2}-?[\d.]+,-?[\d.]+$/)
        for (const v of e.path.slice(1).split(/[ ,C]+/).map(Number)) expect(Number.isFinite(v)).toBe(true)
        expect(e.lx).toBeGreaterThanOrEqual(0)
        expect(e.ly).toBeGreaterThanOrEqual(0)
        expect(e.lx).toBeLessThanOrEqual(l.width)
        expect(e.ly).toBeLessThanOrEqual(l.height)
      }
      // A curve to a later column, an arc back to an earlier one (a retry), a line or bracket within one.
      const at = (id: string) => l.nodes.find((n) => n.id === id)!
      for (const e of l.edges) {
        const [a, b] = [at(e.from), at(e.to)]
        const want = b.layer > a.layer ? ['forward'] : b.layer < a.layer ? ['above', 'below'] : Math.abs(a.row - b.row) === 1 ? ['vertical'] : ['side']
        expect(want, `${e.from} -> ${e.to}`).toContain(e.route)
      }
      // Spec 0048: graph-evolve has no loop back (it reads, drafts and records once), so only a bounded graph needs one.
      if (t.edges.some((x) => x.max_rounds)) expect(l.edges.filter((e) => e.route === 'above' || e.route === 'below').length, 'a retry arc').toBeGreaterThan(0)
      for (const e of t.edges.filter((x) => x.max_rounds)) {
        expect(l.edges.find((x) => x.from === e.from && x.to === e.to)!.label).toContain(`${e.on} ≤${e.max_rounds}`)
      }
      expect(layoutGraph(structuredClone(t))).toEqual(l)
    })
  }

  it('lays out the supervised lane from health_gate in six columns, with its two retries as arcs back to lane_worker', () => {
    const l = layoutGraph(load('supervised-lane-loop.json'))
    const col = (id: string) => l.nodes.find((n) => n.id === id)!.layer
    // The main lane keeps the top row; the degraded-health ask and the escalation sit under it, and a person's YES
    // back onto the lane is a short line within the column.
    const main = ['health_gate', 'read_do_not_relearn', 'lane_worker', 'external_gate', 'diff_judges', 'deliver_or_park']
    expect(main.map(col)).toEqual([0, 1, 2, 3, 4, 5])
    for (const id of main) expect(l.nodes.find((n) => n.id === id)!.row, id).toBe(0)
    expect(l.nodes.filter((n) => n.row === 0).map((n) => n.id).sort()).toEqual([...main].sort())
    expect([col('health_degraded_ask'), col('escalate'), col('rejected')]).toEqual([1, 5, 6])
    const back = l.edges.filter((e) => e.to === 'lane_worker' && e.route !== 'forward').map((e) => e.from)
    expect(back).toEqual(['external_gate', 'diff_judges'])
    // Two edges with the same ends are one line with both labels, and only the two retries go back.
    expect(l.edges.find((e) => e.from === 'diff_judges' && e.to === 'escalate')).toMatchObject({ label: 'exhausted · OTHERWISE', route: 'forward', exhausted: false })
    expect(l.edges.filter((e) => e.route === 'above' || e.route === 'below').map((e) => `${e.from}>${e.to}`)).toEqual(['external_gate>lane_worker', 'diff_judges>lane_worker'])
    expect(l.edges.filter((e) => e.route === 'vertical').map((e) => `${e.from}>${e.to} ${e.label}`)).toEqual(['health_degraded_ask>read_do_not_relearn YES', 'escalate>deliver_or_park YES'])
    expect(l.nodes.find((n) => n.id === 'diff_judges')).toMatchObject({ kind: 'panel', judges: ['diff_correctness', 'diff_scope', 'diff_claims'] })
  })

  it('puts pr-review-loop\'s escalation after both panels, so only its three retries go back', () => {
    const l = layoutGraph(load('pr-review-loop.json'))
    const col = (id: string) => l.nodes.find((n) => n.id === id)!.layer
    expect(col('escalate')).toBeGreaterThan(Math.max(col('base_panel'), col('full_panel')))
    expect(l.edges.filter((e) => e.route === 'above' || e.route === 'below').map((e) => `${e.from}>${e.to}`).sort()).toEqual(['base_panel>build', 'full_panel>build', 'gate>build'])
  })

  it('handles a self-loop, a cycle with no way out and a step nothing reaches', () => {
    const t = {
      entry: 'a',
      nodes: [{ id: 'a', kind: 'worker' }, { id: 'b', kind: 'script' }, { id: 'lonely', kind: 'abort' }],
      panels: [],
      edges: [{ from: 'a', to: 'b', on: null }, { from: 'b', to: 'a', on: 'FAIL' }, { from: 'b', to: 'b', on: 'BLOCKED' }],
    } as unknown as GraphTopology
    const l = layoutGraph(t)
    expect(l.nodes.map((n) => [n.id, n.layer])).toEqual([['a', 0], ['b', 1], ['lonely', 2]])
    expect(l.edges.map((e) => e.route)).toEqual(['forward', 'above', 'side'])
  })
})
