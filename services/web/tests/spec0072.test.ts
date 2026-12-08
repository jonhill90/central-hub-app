// Spec 0072: the last eleven XR beats, each fired by recorded events. /runs: the verdict sorter's trajectories, drifting
// label and climbing counts and the hand-off Sankey's particles (XR-H15), the night shift's brief-to-grid threads and
// hopping task pick-up sprite (XR-H27), /runs' own verified stamp sequence beside the terminal agent tree and the
// escalation bar (XR-H39), and the search fan and entropy trace from deep-research-verify-loop's recorded gather and
// judges (XR-H49). /facts: glossy spheres and the lens streak on the default 3D stage (XR-H45, XR-H47), the agent cursor,
// link pulses and a contradiction arc from a real contradicting fact pair (XR-H12), the dock's proof trail, local graph
// and evidence waffle (XR-H02, XR-HI5), the clusters' bubbles and orreries (XR-H04) and the Compiled Wiki wired to the
// events (XR-H50). The recording is loop-engine's own (tests/fixtures/recorded/loop-engine-runs.json); the contradicting
// pair goes through the same mapper (runtimeFact), kg.ts's contradictions() and the normalizers the pages use.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Fact, RunEvent, RunStep, RunSummary, TrustGrade } from '@/lib/hub'
import { runMessage } from '@/lib/runs'
import { runtimeFact } from '@/lib/facts'
import { contradictions } from '@/lib/kg'
import {
  agentCursors, contradictionArcs, entropyTrace, fromContradictions, fromFacts, fromRunDetail, fromRuns, fromWork, handoffFlows, linkPulses, mergeActivity, nightShift, orbPaths,
  pickupHops, searchFan, sessionLog, stampRun, verbTags, verdictSorter, type HubActivityEvent,
} from '@/lib/hub-activity-stream'
import { dockGraph, latestEventNode, waffleLive, waffleShares } from '@/lib/facts-xr-dock'
import { layoutFactsGraph } from '@/lib/facts-graph-layout'
import { compileWiki, gradeCells, tangleTree, wikiTouches } from '@/lib/facts-wiki'
import { GLOSSY_SPHERES } from '@/lib/webgl-graph-3d'
import type { WorkEvent, WorkTask } from '@/lib/work-board-catalog'
import { HandoffFlow, RunStampCard, SearchFanTrace, VerdictSorter } from '@/components/interactions/RunInteractions'
import { NightShiftGrid } from '@/components/interactions/HomeInteractions'
import { HOP_MS, PickupSprite, spriteStop, tileCentre } from '@/components/interactions/PickupSprite'
import { RunsActivityDeck } from '@/components/interactions/decks'
import { paintClusterBubble, paintOrrery } from '@/components/interactions/canvas'
import { FactsXrDock, LocalGraph } from '@/components/FactsXrDock'
import { FactsWiki } from '@/components/FactsWiki'
import { LivingKnowledgeGraph } from '@/components/LivingKnowledgeGraph'

interface RawEvent { kind: string; node_id: string | null; step_index: number | null; created_at: string; body?: unknown }
interface Recording { runs: RunSummary[]; details: Record<string, { steps: RunStep[]; events: RawEvent[] }>; runtime_facts: Fact[] }
const REC: Recording = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'recorded', 'loop-engine-runs.json'), 'utf8'))
const runEvents = (id: string): RunEvent[] => REC.details[id].events.map((e) => {
  const message = runMessage(e.kind, e.body)
  return { kind: e.kind, node_id: e.node_id, step_index: e.step_index, created_at: e.created_at, ...(message ? { message } : {}) }
})
const NOW = Math.max(...REC.runs.map((r) => Date.parse(r.updated_at))) + 60_000
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
// A task on the /work board, claimed by builder and handed to reviewer: the rows loop-engine's work store writes.
const T0 = NOW - 30_000
const TASK = { id: 'gate-handoff', title: 'Review the recorded run', status: 'ready', claimed_by: null, claimed_at: null, assignee_agent_id: 'reviewer', created_by: 'builder', run_id: null,
  updated_at: iso(T0 + 2000) } as unknown as WorkTask
const WORK: WorkEvent[] = [
  { task_id: TASK.id, seq: 1, kind: 'claimed', actor: 'builder', from_agent: null, to_agent: 'builder', created_at: iso(T0), meta: {} },
  { task_id: TASK.id, seq: 2, kind: 'handoff', actor: 'builder', from_agent: 'builder', to_agent: 'reviewer', created_at: iso(T0 + 2000), meta: {} },
] as unknown as WorkEvent[]
const RUN_EVENTS: HubActivityEvent[] = mergeActivity(
  [...fromRuns(REC.runs), ...REC.runs.flatMap((run) => fromRunDetail({ run, steps: REC.details[run.run_id].steps, events: runEvents(run.run_id) }))],
  [...fromFacts(REC.runtime_facts), ...fromWork([TASK], WORK)],
)
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(path.join('src', f), 'utf8')
const count = (h: string, s: string) => h.split(s).length - 1

// A small notebook-shaped graph, and the contradicting pair the harness asserts on its busiest entity through
// POST /workbench/facts, as loop.runtime_facts rows read back through runtimeFact().
let n = 0
const fact = (subject: string, predicate: string, object: string, grade: TrustGrade): Fact => ({
  fact_id: `f-${++n}`, subject_id: subject, predicate, object_value: object, trust_grade: grade, source: 'notebook',
  valid_from: '2026-11-01T00:00:00Z', valid_to: null, recorded_at: '2026-11-01T00:00:00Z', superseded_at: null, superseded_by: null,
  evidence: { evidence_id: `ev-${n}`, source_kind: 'doc', source_ref: `notes/${subject}.md`, content_sha256: 'b'.repeat(64), observed_at: '2026-11-01T00:00:00Z', notes: null },
} as Fact)
const NOTEBOOK: Fact[] = [
  fact('svc:hub', 'depends_on', 'db:facts', 'sourced'),
  fact('svc:hub', 'depends_on', 'svc:web', 'sourced'),
  fact('svc:hub', 'runs_on', 'host:one', 'sourced'),
  fact('svc:web', 'runs_on', 'host:one', 'sourced'),
  fact('db:facts', 'runs_on', 'host:one', 'sourced'),
]
const row = (id: string, subject: string, object: string, grade: string, kind: string, at: string) => ({
  r_fact_id: id, r_subject: subject, r_predicate: 'status', r_object: object, r_trust_grade: grade, r_evidence_kind: kind, r_evidence_ref: `harness:${kind}`,
  r_evidence_sha256: 'c'.repeat(64), r_actor: 'researcher', r_valid_from: at, r_valid_to: null, r_recorded_at: at, r_superseded_at: null, r_superseded_by: null,
})
const RUNTIME: Fact[] = [
  runtimeFact(row('rf-0001', 'svc:web', 'healthy', 'measured_live', 'probe', '2026-12-07T10:00:00Z')),
  runtimeFact(row('rf-0002', 'svc:hub', 'healthy', 'measured_live', 'probe', '2026-12-07T10:00:01Z')),
  runtimeFact(row('rf-0003', 'svc:hub', 'degraded', 'sourced', 'doc', '2026-12-07T10:00:02Z')),
]
const FACTS = [...NOTEBOOK, ...RUNTIME]
const CONTRA = contradictions(FACTS, undefined, Date.parse('2026-12-07T12:00:00Z'))
const FACT_EVENTS: HubActivityEvent[] = mergeActivity(fromFacts(RUNTIME), fromContradictions(CONTRA.map((c) => ({ subject: c.subject, predicate: c.predicate, objects: c.objects, facts: c.facts }))))

describe('XR-H15: the verdict sorter, the hand-off Sankey and its particles, on the recording', () => {
  it('sends a particle along each judge lane into the judge, drifts the newest verdict\'s lane name and climbs to the counts', () => {
    const s = verdictSorter(RUN_EVENTS)
    const h = html(createElement(VerdictSorter, { events: RUN_EVENTS, compact: true }))
    const lanes = Math.min(6, s.lanes.length)
    expect(lanes).toBeGreaterThan(0)
    expect(count(h, 'class="xr-traj-particle hub-orb-glide"')).toBe(lanes)
    expect(h).toContain(`data-sorter-lanes="${lanes}"`)
    expect(Number(/data-sorter-particles="(\d+)"/.exec(h)![1])).toBe(lanes + s.bins.filter((b) => b.count > 0).length)
    expect(h).toMatch(/class="xr-drift-label hub-orb-glide" data-drift="PASS"/)
    // The server renders the final counts (CountUp): the total and each bin.
    expect(h).toContain(`data-verdicts="${s.total}"`)
    expect(h).toContain(`>${s.total} verdicts`)
    const still = html(createElement(VerdictSorter, { events: RUN_EVENTS, still: true, compact: true }))
    expect(still).toContain('data-sorter-particles="0"')
    expect(still).not.toContain('xr-traj-particle'); expect(still).not.toContain('xr-drift-label')
  })

  it('draws a Sankey band per pair (the recorded agent messages and the board\'s hand-off) with a particle per hand-off along it', () => {
    const flows = handoffFlows(RUN_EVENTS)
    expect(flows.some((f) => f.from === 'builder' && f.to === 'reviewer')).toBe(true)
    const h = html(createElement(HandoffFlow, { events: RUN_EVENTS }))
    const want = flows.slice(0, 8).reduce((s, f) => s + Math.min(3, f.count), 0)
    expect(want).toBeGreaterThan(0)
    expect(h).toContain(`data-handoff-particles="${want}"`)
    expect(count(h, 'class="xr-handoff-particle hub-orb-glide"')).toBe(want)
    expect(h).toContain('data-handoff-particle="builder&gt;reviewer"')
    expect(h).toMatch(/offset-path:path\(&#x27;M150,[\d.]+ C260/)
    const still = html(createElement(HandoffFlow, { events: RUN_EVENTS, still: true }))
    expect(still).toContain('data-handoff-particles="0"'); expect(still).not.toContain('xr-handoff-particle hub')
    expect(html(createElement(HandoffFlow, { events: [] }))).toContain('data-handoff-particles="0"')
  })
})

describe('XR-H27: the night shift\'s brief-to-grid threads and the hopping task pick-up sprite', () => {
  const ns = nightShift(RUN_EVENTS, 9)
  const hops = pickupHops(ns)

  it('hops over the filled tiles in pick-up order, oldest first, and lands on the newest job', () => {
    expect(ns.taken).toBeGreaterThan(1)
    expect(hops).toHaveLength(ns.taken)
    const at = hops.map((i) => ns.slots[i].at!)
    expect([...at].sort()).toEqual(at)
    expect(hops[hops.length - 1]).toBe(0)  // the grid is newest first; the sprite ends there
    for (const i of hops) expect(ns.slots[i].state).not.toBe('idle')
    expect(pickupHops(nightShift([], 9))).toEqual([])
  })

  it('moves tile to tile on each tick (HOP_MS apart), back to the oldest after the newest', () => {
    const seen = Array.from({ length: hops.length + 1 }, (_, t) => spriteStop(hops, t))
    for (let t = 1; t < seen.length; t++) expect(seen[t], `tick ${t}`).not.toBe(seen[t - 1])
    expect(spriteStop(hops, hops.length - 1)).toBe(hops[hops.length - 1])
    expect(spriteStop(hops, hops.length)).toBe(hops[0])
    expect(spriteStop([], 3)).toBeNull()
    expect(HOP_MS).toBeGreaterThan(500)
    expect(tileCentre(4, 3, 9)).toEqual({ x: 0.5, y: 0.5 })
    const first = html(createElement(PickupSprite, { hops, cols: 3, size: 9, tick: 0 }))
    const next = html(createElement(PickupSprite, { hops, cols: 3, size: 9, tick: 1 }))
    expect(first).toContain(`data-hop-tile="${hops[0]}"`); expect(next).toContain(`data-hop-tile="${hops[1]}"`)
    expect(first).not.toBe(next)
    expect(first).toContain('class="xr-sprite-body hub-sprite-hop"')
    expect(html(createElement(PickupSprite, { hops, cols: 3, size: 9, still: true }))).toContain('class="xr-sprite-body"')
    const code = src('components/interactions/PickupSprite.tsx')
    expect(code).toContain('if (still || hops.length < 2) { setTick(hops.length - 1); return }')
    expect(code).toContain('setInterval(() => setTick((t) => t + 1), HOP_MS)')
  })

  it('on /runs draws a thread from the brief to each filled tile and the sprite on the newest; / keeps its mascot', () => {
    const h = html(createElement(NightShiftGrid, { events: RUN_EVENTS, title: 'Night-shift grid', beats: { still: false } }))
    expect(h).toContain(`data-night-filled="${ns.taken}"`)
    expect(h).toContain(`data-threads="${ns.taken}"`)
    expect(count(h, 'class="xr-brief-thread')).toBe(ns.taken)
    expect(h).toContain('hub-thread-flow')
    expect(h).toContain(`data-testid="pickup-sprite" data-hops="${ns.taken}" data-hop-tile="${hops[hops.length - 1]}"`)
    expect(h).not.toContain('xr-ns-mascot')
    const home = html(createElement(NightShiftGrid, { events: RUN_EVENTS }))
    expect(home).not.toContain('pickup-sprite'); expect(home).not.toContain('xr-brief-thread'); expect(home).toContain('xr-ns-mascot')
    const idle = html(createElement(NightShiftGrid, { events: [], beats: { still: false } }))
    expect(idle).toContain('data-threads="0"'); expect(idle).not.toContain('pickup-sprite')
  })
})

describe('XR-H39: /runs itself shows the verified stamp, the terminal agent tree and the escalation bar', () => {
  it('stamps the newest run delivered with a receipt: check bars filling one by one, the stamp flashing then landing, advisor moments, the session log', () => {
    const run = stampRun(REC.runs)!
    expect(run.status).toBe('DELIVERED'); expect(run.receipt_sha256).toBeTruthy()
    const log = sessionLog(RUN_EVENTS, run.run_id)
    expect(log.length).toBeGreaterThan(1)
    const h = html(createElement(RunStampCard, { run, events: RUN_EVENTS }))
    expect(h).toContain('data-testid="runs-stamp" data-stamp="VERIFIED"')
    const checks = Number(/data-checks="(\d+)"/.exec(h)![1])
    expect(checks).toBeGreaterThan(0)
    for (let i = 1; i < checks; i++) expect(h).toContain(`animation-delay:${(i * 0.6).toFixed(1).replace(/\.0$/, '')}s`)
    expect(h).toContain(`class="xr-stamp s-VERIFIED hub-stamp-flash" style="animation-delay:${(checks * 0.6).toFixed(1).replace(/\.0$/, '')}s"`)
    expect(h).toContain(`data-log="${log.length}"`)
    expect(Number(/data-advisor="(\d+)"/.exec(h)![1])).toBe(log.filter((l) => l.advisor).length)
    const still = html(createElement(RunStampCard, { run, events: RUN_EVENTS, still: true }))
    expect(still).not.toContain('hub-stamp-flash'); expect(still).not.toContain('hub-fill-bar')
    expect(html(createElement(RunStampCard, { run: null, events: [] }))).toContain('data-idle="true"')
  })

  it('the deck on the recording: the stamp beside the hand-offs, the tree\'s branches and the paused ask on the escalation bar', () => {
    const h = html(createElement(RunsActivityDeck, { initial: RUN_EVENTS, poll: false, now: NOW, runs: REC.runs }))
    expect(h).toContain('data-testid="runs-stamp" data-stamp="VERIFIED"')
    expect(Number(/data-tree-branches="(\d+)"/.exec(h)![1])).toBeGreaterThan(0)
    expect(Number(/data-escalations="(\d+)"/.exec(h)![1])).toBeGreaterThan(0)
    expect(h).toContain('data-pickup')
    expect(h.indexOf('data-testid="runs-stamp"')).toBeLessThan(h.indexOf('aria-label="Hand-off flow"'))
    expect(h.indexOf('aria-label="Night-shift grid"') === -1 ? h.indexOf('>Night-shift grid</h2>') : 0).toBeGreaterThan(0)
    expect(h).toContain('data-testid="pickup-sprite"')
  })
})

describe('XR-H49: the search fan and entropy trace light from the recorded research run', () => {
  it('fans from deep-research-verify-loop\'s gather step, bolds the route to the search front and plots every step', () => {
    const fan = searchFan(RUN_EVENTS)
    expect(fan.filter((x) => x.depth === 1).map((x) => x.label)).toEqual(['gather'])
    expect(fan.some((x) => x.front)).toBe(true)
    const route = fan.filter((x) => x.on && x.parent).length
    expect(route).toBe(2)
    const trace = entropyTrace(RUN_EVENTS)
    expect(trace.some((s) => s.front)).toBe(true)
    const h = html(createElement(SearchFanTrace, { events: RUN_EVENTS }))
    expect(h).toContain('data-fan-branches="1"'); expect(h).toContain(`data-fan-route="${route}"`); expect(h).toContain('data-fan-front="true"')
    expect(count(h, 'class="xr-fan-edge on"')).toBe(route)
    expect(h).toContain('front hub-beacon')
    expect(h).toContain(`data-trace="${trace.length}"`)
    expect(h).not.toContain('no search step in this read')
  })
})

describe('XR-H12, XR-H45, XR-H47: a real contradicting pair fires the arc, the pulses, the tags and the cursor', () => {
  const ids = new Set(['svc:hub', 'svc:web', 'db:facts', 'host:one'])

  it('kg.ts finds the pair, and fromContradictions records one fact_contradicted event on the real entity', () => {
    expect(CONTRA.map((c) => [c.subject, c.predicate])).toEqual([['svc:hub', 'status']])
    const contra = FACT_EVENTS.filter((e) => e.kind === 'fact_contradicted')
    expect(contra).toHaveLength(1)
    expect(contra[0]).toMatchObject({ nodeId: 'svc:hub', verb: 'contradicting', value: 2 })
    expect(contradictionArcs(FACT_EVENTS, ids)).toEqual([expect.objectContaining({ node: 'svc:hub', values: 2 })])
  })

  it('the researcher\'s orb hops web → hub with a link pulse, tags both nodes and is the cursor', () => {
    expect(orbPaths(FACT_EVENTS, ids).find((p) => p.agent === 'researcher')?.nodes).toEqual(['svc:web', 'svc:hub'])
    expect(linkPulses(FACT_EVENTS, ids)).toContainEqual(expect.objectContaining({ from: 'svc:web', to: 'svc:hub', agent: 'researcher' }))
    expect(verbTags(FACT_EVENTS, ids).map((t) => t.node).sort()).toEqual(['svc:hub', 'svc:web'])
    expect(agentCursors(FACT_EVENTS).map((c) => c.agent)).toContain('researcher')
    expect(latestEventNode(FACT_EVENTS, ids)?.node).toBe('svc:hub')
  })

  it('the default 3D stage: glossy spheres in both themes, the lens streak, the cursor and the counts it reports', () => {
    expect(GLOSSY_SPHERES).toBe(true)
    const gl = src('lib/webgl-graph-3d.ts')
    const dark = gl.slice(gl.indexOf('if (uLight < 0.5) {'), gl.indexOf('} else {', gl.indexOf('if (uLight < 0.5) {')))
    expect(dark).toContain('float gloss = exp(-dot(g, g) * 150.0) * body;')
    expect(dark).toContain('gloss * 0.9')
    expect(gl).toContain('vec3(pow(l, 22.0) * 0.5)')
    const st = src('components/Graph3DStage.tsx')
    expect(st).toContain("if (s) { paintLensStreak(ctx, s, w, css(t.c['--info'], 0.85)); lensDrawn = true }")
    expect(st).toContain('if (p.xr.arcs.length) paintContradictions(ctx, p.xr.arcs, at, tone)')
    expect(st).toContain('if (p.cursor && cur) paintAgentCursor(ctx, cur, p.cursor.agent, p.cursor.verb, tone, now, still, w)')
    expect(st).toContain('xr: { gloss: GLOSSY_SPHERES, lens: lensDrawn,')
    expect(src('components/LivingKnowledgeGraph.tsx')).toContain('cursor={latest ? { node: latest.node, agent: latest.event.agent, verb: latest.event.verb } : null}')
  })

  it('a page with no script draws the arc and the agents\' marks on the static graph, with the cursor bar', () => {
    const h = html(createElement(LivingKnowledgeGraph, { facts: FACTS, query: {}, activity: FACT_EVENTS }))
    expect(h).toContain('data-contradiction="svc:hub"')
    expect(h).toMatch(/CONTRA · (<!-- -->)?2/)  // spec 0073 (XR-H12): the CONTRA pill
    expect(h).toMatch(/data-agents-on-graph="[1-9]/)
    expect(h).toContain('data-agent="researcher"')
  })
})

describe('XR-H02, XR-HI5: the dock\'s proof trail, local graph and evidence waffle update on the recorded pair', () => {
  const g = dockGraph(layoutFactsGraph(FACTS))

  it('spotlights the contradicted entity: its local graph rings it red, lights the touched links and the trail is rejected', () => {
    const latest = latestEventNode(FACT_EVENTS, new Set(g.nodes.map((x) => x.id)))!
    const h = html(createElement(FactsXrDock, { graph: g, facts: FACTS, focus: latest.node, source: 'event', event: latest.event, events: FACT_EVENTS }))
    expect(h).toContain('data-testid="facts-xr-local"')
    expect(Number(/data-local-links="(\d+)"/.exec(h)![1])).toBe([...g.near.get('svc:hub')!].filter((id) => !id.startsWith('lit:')).length)
    expect(Number(/data-local-lit="(\d+)"/.exec(h)![1])).toBeGreaterThan(0)
    expect(h).toContain('data-local-contra="1"')
    expect(h).toContain('class="xd-l-focus contra"')
    expect(h).toContain('Rejected')
    const w = waffleShares(FACTS)
    expect(waffleLive(FACTS, w, FACT_EVENTS).total).toBeGreaterThan(0)
    expect(h).toMatch(/data-waffle-live="[1-9]/)
  })

  it('with no event the local graph lights nothing and names no contradiction', () => {
    const h = html(createElement(LocalGraph, { focus: 'svc:hub', near: ['svc:web', 'db:facts'], name: (id) => id, touched: new Set<string>(), contra: new Set<string>() }))
    expect(h).toContain('data-local-links="2"'); expect(h).toContain('data-local-lit="0"'); expect(h).toContain('data-local-contra="0"')
  })
})

describe('XR-H04: the clusters\' bubbles and orreries, lit by an event', () => {
  const ctx = () => {
    const calls: { op: string; alpha: number; lw: number }[] = []
    const c = { globalAlpha: 1, lineWidth: 1, fillStyle: '', strokeStyle: '', save() {}, restore() {}, beginPath() {}, fill() { calls.push({ op: 'fill', alpha: c.globalAlpha, lw: c.lineWidth }) },
      stroke() { calls.push({ op: 'stroke', alpha: c.globalAlpha, lw: c.lineWidth }) }, arc() {}, ellipse() {}, createRadialGradient: () => ({ addColorStop() {} }) }
    return { c: c as unknown as CanvasRenderingContext2D, calls }
  }
  it('a lit cluster\'s bubble and orrery are drawn stronger than a quiet one\'s', () => {
    const a = ctx(), b = ctx()
    paintClusterBubble(a.c, 0, 0, 40, 'red', false, true); paintClusterBubble(b.c, 0, 0, 40, 'red', true, true)
    expect(b.calls.find((x) => x.op === 'stroke')!.alpha).toBeGreaterThan(a.calls.find((x) => x.op === 'stroke')!.alpha)
    const o = ctx(), p = ctx()
    paintOrrery(o.c, 0, 0, 20, 'red', 0.2, 1000, false, 1); paintOrrery(p.c, 0, 0, 20, 'red', 0.2, 1000, false, 1, true)
    expect(p.calls[0].alpha).toBeGreaterThan(o.calls[0].alpha); expect(p.calls[0].lw).toBeGreaterThan(o.calls[0].lw)
  })
  it('the 3D stage draws them round the busiest hubs and the brain view draws them too, reporting how many', () => {
    const st = src('components/Graph3DStage.tsx')
    expect(st).toContain('paintClusterBubble(ctx, hs.x, hs.y, r, css(col), lit, dark); bubbles++')
    expect(st).toContain('bubbles, orreries, orreries_lit: orreriesLit')
    const lkg = src('components/LivingKnowledgeGraph.tsx')
    expect(lkg).toContain('if (brain) { paintClusterBubble(')
    expect(lkg).toContain('__FACTS_BRAIN_STATE__ = Object.freeze({ bubbles, orreries, orreries_lit: orreriesLit })')
  })
})

describe('XR-H50: the Compiled Wiki wired to the events, tangle → tree, evidence-grade badges', () => {
  const w = compileWiki(FACTS)

  it('wikiTouches names the entities the events touched, the contradicted one marked; tangleTree and gradeCells are real', () => {
    const t = wikiTouches(FACT_EVENTS, FACTS)
    expect([...t.keys()].sort()).toEqual(['svc:hub', 'svc:web'])
    expect(t.get('svc:hub')!.contradicted).toBe(true); expect(t.get('svc:web')!.contradicted).toBe(false)
    const tt = tangleTree(w, FACTS, new Set(t.keys()))
    expect(tt.tree[0].id).toBe('wiki')
    expect(tt.tree.filter((x) => x.depth === 2).length).toBeGreaterThan(0)
    expect(tt.links.length).toBeGreaterThan(0)
    expect(tt.moves.length).toBe(tt.tree.filter((x) => x.depth === 2).length)
    expect(tt.tree.some((x) => x.touched)).toBe(true)
    const entry = w.sections.flatMap((s) => s.hubs).flatMap((h) => [h.hub, ...h.members]).find((e) => e.id === 'svc:hub')!
    expect(gradeCells(entry).map((c) => c.grade)[0]).toBe('measured_live')
  })

  it('lights and opens the touched entities, badges every sentence and draws the tangle becoming the tree', () => {
    const h = html(createElement(FactsWiki, { facts: FACTS, events: FACT_EVENTS }))
    expect(h).toContain('data-wiki-touched="2"')
    expect(count(h, 'class="fw-entry fw-touched"')).toBe(2)
    expect(h).toContain('data-contradicted="true"')
    expect(h).toMatch(/<details class="fw-hub fw-hot" open="" data-touched="true">/)
    expect(count(h, 'class="fw-grade tg-')).toBe(FACTS.length)
    expect(h).toContain(`data-wiki-badges="${FACTS.length}"`)
    expect(h).toContain('data-testid="wiki-tangle-tree"')
    expect(Number(/data-tree-nodes="(\d+)"/.exec(h)![1])).toBeGreaterThan(2)
    expect(h).toMatch(/data-tree-touched="[1-9]/)
    expect(h).toContain('fw-t-move hub-orb-glide')
    const still = html(createElement(FactsWiki, { facts: FACTS, events: FACT_EVENTS, still: true }))
    expect(still).not.toContain('fw-t-move')
    const idle = html(createElement(FactsWiki, { facts: FACTS }))
    expect(idle).toContain('data-wiki-touched="0"'); expect(idle).not.toContain('fw-touched'); expect(idle).toContain('No agent event touched it yet.')
  })

  it('has its own address, /facts#wiki, and the living graph passes it the graph\'s events', () => {
    const lkg = src('components/LivingKnowledgeGraph.tsx')
    expect(lkg).toContain("if (window.location.hash === '#wiki') setMode('wiki')")
    expect(lkg).toContain('<FactsWiki facts={shown} meta={meta} onFocus={(id) => { setMode(\'3d\'); focusOn(id) }} events={onGraph} still={reduced} />')
  })
})

describe('the real-data gate (spec 0072)', () => {
  const py = readFileSync(path.join('..', '..', 'scripts', 'realdata_visual_harness.py'), 'utf8')
  const mjs = readFileSync(path.join('..', '..', 'scripts', 'realdata_playwright.mjs'), 'utf8')
  it('captures /runs, /facts and /facts#wiki after the recorded run, and holds them to evaluate_spec0072', () => {
    expect(py).toContain('RUNS_RUN = {"route": "/runs", "key": "/runs#recorded-run", "shot": "runs-recorded-run"}')
    expect(py).toContain('FACTS_RUN = {"route": "/facts", "key": "/facts#recorded-run", "shot": "facts-recorded-run"}')
    expect(py).toContain('WIKI_RUN = {"route": "/facts#wiki", "key": "/facts#wiki", "shot": "facts-wiki"}')
    expect(py).toContain('"assert_spec0072_pass": metrics["spec0072_pass"]')
    expect(mjs).toContain('function read0072()')
  })
})
