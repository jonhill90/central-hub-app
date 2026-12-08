// Spec 0069: the remaining XR polish. /facts' first-screen dock (FactsXrDock: the neighbour spotlight XR-T02, the
// evidence-grade waffle XR-T03 and the proof trail XR-T04, a frosted glass panel beside the 3D stage, with the stage's
// neighbour halo and lens streak), /runs' compact verdict sorter on the first screen (XR-T08), and the shell brand mark's
// ambient glow pulse, off under reduced motion (XR-HILL90-PATTERNS). Real data is loop-engine's own recording
// (tests/fixtures/recorded/loop-engine-runs.json, as spec 0062's replay reads it); with no event each part is idle.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Fact, RunEvent, RunStep, RunSummary, TrustGrade } from '@/lib/hub'
import { runMessage } from '@/lib/runs'
import { GRADE_ORDER, fromFacts, fromRunDetail, fromRuns, mergeActivity, verdictSorter, type HubActivityEvent } from '@/lib/hub-activity-stream'
import { WAFFLE_SQUARES, dockFact, dockFocus, dockGraph, latestEventNode, waffleShares } from '@/lib/facts-xr-dock'
import { layoutFactsGraph } from '@/lib/facts-graph-layout'
import { FactsXrDock } from '@/components/FactsXrDock'
import { LivingKnowledgeGraph } from '@/components/LivingKnowledgeGraph'
import { VerdictSorter } from '@/components/interactions'
import { RunsActivityDeck } from '@/components/interactions/decks'

interface RawEvent { kind: string; node_id: string | null; step_index: number | null; created_at: string; body?: unknown }
interface Recording { runs: RunSummary[]; details: Record<string, { steps: RunStep[]; events: RawEvent[] }>; runtime_facts: Fact[] }
const REC: Recording = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'recorded', 'loop-engine-runs.json'), 'utf8'))
const runEvents = (id: string): RunEvent[] => REC.details[id].events.map((e) => {
  const message = runMessage(e.kind, e.body)
  return { kind: e.kind, node_id: e.node_id, step_index: e.step_index, created_at: e.created_at, ...(message ? { message } : {}) }
})
const EVENTS: HubActivityEvent[] = mergeActivity(
  [...fromRuns(REC.runs), ...REC.runs.flatMap((run) => fromRunDetail({ run, steps: REC.details[run.run_id].steps, events: runEvents(run.run_id) }))],
  fromFacts(REC.runtime_facts),
)
const NOW = Math.max(...REC.runs.map((r) => Date.parse(r.updated_at))) + 60_000
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')
const css = (f: string) => src(path.join('src', 'styles', f))

// A small notebook-shaped graph with relationships: a hub (project:hub) and its members.
let n = 0
const fact = (subject: string, predicate: string, object: string, grade: TrustGrade, superseded = false): Fact => ({
  fact_id: `f-${++n}`, subject_id: subject, predicate, object_value: object, trust_grade: grade, source: 'notebook',
  valid_from: '2026-11-01T00:00:00Z', valid_to: null, recorded_at: '2026-11-01T00:00:00Z', superseded_at: superseded ? '2026-11-02T00:00:00Z' : null, superseded_by: null,
  evidence: { evidence_id: `ev-${n}`, source_kind: 'note', source_ref: `notes/${subject}.md`, content_sha256: 'b'.repeat(64), observed_at: '2026-11-01T00:00:00Z', notes: null },
} as Fact)
const GRAPH: Fact[] = [
  fact('project:hub', 'uses', 'system:db', 'measured_live'),
  fact('project:hub', 'uses', 'system:web', 'sourced'),
  fact('project:hub', 'owned_by', 'agent:builder', 'sourced'),
  fact('agent:builder', 'works_on', 'project:hub', 'inferred'),
  fact('system:web', 'runs_on', 'host:one', 'not_tested'),
  fact('system:db', 'description', 'the facts database', 'sourced', true),
]

describe('XR-T03: the dock\'s evidence-grade waffle', () => {
  it('shares 100 squares by largest remainder, the counts real and the squares always adding up', () => {
    const w = waffleShares(GRAPH)
    expect(w.total).toBe(6)
    expect(w.shares.map((s) => [s.grade, s.count])).toEqual([['measured_live', 1], ['sourced', 3], ['inferred', 1], ['not_tested', 1]])
    expect(w.shares.reduce((s, x) => s + x.squares, 0)).toBe(WAFFLE_SQUARES)
    expect(w.squares).toHaveLength(WAFFLE_SQUARES)
    expect(w.squares.filter((g) => g === 'sourced')).toHaveLength(50)
    expect(w.squares.every((g) => g !== null)).toBe(true)
    // In the grades' order, so the squares read best evidence first.
    expect(w.squares.indexOf('measured_live')).toBe(0)
  })
  it('is honest at 0: no fact, every count 0 and every square empty', () => {
    const w = waffleShares([])
    expect(w.total).toBe(0)
    expect(w.shares.map((s) => s.count)).toEqual([0, 0, 0, 0])
    expect(w.squares).toHaveLength(WAFFLE_SQUARES)
    expect(w.squares.every((g) => g === null)).toBe(true)
    const h = html(createElement(FactsXrDock, { graph: dockGraph({ nodes: [], edges: [] }), facts: [], focus: null, source: 'none', event: null, events: [] }))
    expect(h).toContain('data-waffle-total="0"')
    // Spec 0073 (XR-HI5): the waffle's headline counts its facts.
    expect(h).toContain('<strong>0</strong> facts graded · 1 square = 1%')
    expect((h.match(/class="xr-cell empty"/g) ?? []).length).toBe(WAFFLE_SQUARES)
    expect(h).toContain('No node is drawn, so nothing is spotlit.')
    expect(h).toContain('No fact to trace yet')
  })
  it('a recorded run\'s runtime facts fill it: all measured live', () => {
    const w = waffleShares(REC.runtime_facts)
    expect(w.total).toBe(REC.runtime_facts.length)
    expect(w.shares.find((s) => s.grade === 'measured_live')!.squares).toBe(WAFFLE_SQUARES)
    expect(GRADE_ORDER).toEqual(w.shares.map((s) => s.grade))
  })
})

describe('XR-T02 / XR-T04: what the dock spotlights and traces', () => {
  const g = layoutFactsGraph(GRAPH)
  const dg = dockGraph(g)
  const drawn = new Set(g.nodes.map((x) => x.id))
  it('spotlights the hovered node, else the picked one, else the newest agent event\'s, else the busiest hub', () => {
    const base = { hover: null, selected: null, eventNode: null, hubs: dg.hubs, drawn }
    expect(dg.hubs[0]).toBe('project:hub')
    expect(dockFocus(base)).toEqual({ id: 'project:hub', source: 'hub' })
    expect(dockFocus({ ...base, eventNode: 'system:web' })).toEqual({ id: 'system:web', source: 'event' })
    expect(dockFocus({ ...base, eventNode: 'system:web', selected: 'agent:builder' })).toEqual({ id: 'agent:builder', source: 'selected' })
    expect(dockFocus({ ...base, eventNode: 'system:web', selected: 'agent:builder', hover: 'host:one' })).toEqual({ id: 'host:one', source: 'hover' })
    // A node that is not drawn is never spotlit; an empty graph spotlights nothing.
    expect(dockFocus({ ...base, hover: 'nope:x' }).source).toBe('hub')
    expect(dockFocus({ hover: null, selected: null, eventNode: null, hubs: [], drawn: new Set() })).toEqual({ id: null, source: 'none' })
  })
  it('its 1-hop neighbours come from the edges drawn', () => {
    expect([...dg.near.get('project:hub')!].sort()).toEqual(['agent:builder', 'system:db', 'system:web'])
    expect([...dg.near.get('system:web')!].sort()).toEqual(['host:one', 'project:hub'])
  })
  it('the newest event on a drawn node is the one spotlit, and its fact is the one traced', () => {
    const facts = REC.runtime_facts
    const fg = layoutFactsGraph(facts)
    const ids = new Set(fg.nodes.map((x) => x.id))
    const ev = fromFacts(facts)
    const latest = latestEventNode(ev, ids)!
    expect(latest).not.toBeNull()
    expect(ids.has(latest.node)).toBe(true)
    expect(latest.event.at).toBe([...ev].filter((e) => ids.has(e.nodeId ?? '') || ids.has(e.target ?? '')).map((e) => e.at).sort().at(-1))
    expect(latestEventNode([], ids)).toBeNull()
    const f = dockFact(latest.node, facts, latest.event)!
    expect(f.subject_id).toBe(latest.node)
    if (latest.event.factId) expect(f.fact_id).toBe(latest.event.factId)
  })
  it('with no event, traces the focus\'s own relationship before a value, the active before the superseded', () => {
    // project:hub's facts are all relationships: the first by id.
    expect(dockFact('project:hub', GRAPH, null)!.fact_id).toBe(GRAPH[0].fact_id)
    expect(dockFact('system:db', GRAPH, null)!.object_value).toBe('system:db')
    expect(dockFact(null, GRAPH, null)).toBeNull()
  })
})

describe('the dock: a frosted glass panel with real data, and idle honestly', () => {
  const g = layoutFactsGraph(GRAPH)
  const dg = dockGraph(g)
  it('draws the spotlight, the waffle and the proof trail in one glass panel', () => {
    const h = html(createElement(FactsXrDock, { graph: dg, facts: GRAPH, focus: 'project:hub', source: 'hub', event: null, events: [] }))
    expect(h).toMatch(/<aside class="facts-xr-dock glass-panel" data-testid="facts-xr-dock"/)
    for (const id of ['facts-xr-spotlight', 'facts-xr-waffle', 'facts-xr-proof']) expect(h).toContain(`data-testid="${id}"`)
    expect(h).toContain('data-dock-focus="project:hub"')
    expect(h).toContain('data-near="3"')
    expect(h).toContain('busiest hub')
    expect(h).toContain('data-waffle-total="6"')
    // Spec 0073 (XR-HI5): each grade is a number block.
    expect(h).toContain('<strong>3</strong><small>sourced')
    expect(h).toMatch(/aria-label="Proof trail of f-\d+"/)
    // No agent event: the dock says so and shows the graph's own counts, never a made-up agent.
    expect(h).toContain('data-dock-events="0"')
    expect(h).toMatch(/No agent event yet: \d+ entities, \d+ hubs?; hover or pick a node\./)
    expect(h).not.toContain('data-verb=')
  })
  it('on a recorded agent event, spotlights its node, names the agent and the verb, and certifies the verified fact', () => {
    const facts = REC.runtime_facts
    const fg = layoutFactsGraph(facts)
    const ev = fromFacts(facts)
    const latest = latestEventNode(ev, new Set(fg.nodes.map((x) => x.id)))!
    const h = html(createElement(FactsXrDock, { graph: dockGraph(fg), facts, focus: latest.node, source: 'event', event: latest.event, events: ev }))
    expect(h).toContain('newest agent event')
    expect(h).toContain(`data-verb="${latest.event.verb}"`)
    expect(h).toContain(latest.event.agent)
    expect(h).toContain(`data-dock-events="${ev.length}"`)
    expect(h).toContain('data-proof-verdict="certified"')
    expect(h).not.toContain('No agent event yet')
  })
  it('is on /facts\' first paint beside the stage, before any script: the living graph draws it from the static graph', () => {
    const h = html(createElement(LivingKnowledgeGraph, { facts: GRAPH, query: {} }))
    expect(h).toContain('<div class="fg-wrap has-insp">')
    expect(h).toMatch(/<div class="lkg-side"><aside class="facts-xr-dock glass-panel"/)
    expect(h).toContain('data-dock-source="hub"')
    expect(h).toContain('data-dock-focus="project:hub"')
  })
  it('the side column is beside a stage no shorter than 500px at 1440x900 (62vh), and falls under it on a phone', () => {
    const app = css('app.css')
    expect(app).toContain('.lkg-stage { position: relative; height: clamp(420px, 62vh, 680px);')
    expect(Math.round(900 * 0.62)).toBeGreaterThanOrEqual(500)
    expect(app).toContain('.fg-wrap.has-insp { grid-template-columns: minmax(0, 1fr) 320px; }')
    expect(app).toMatch(/\.facts-xr-dock \{[^}]*max-height: clamp\(420px, 62vh, 680px\); overflow-y: auto;/)
    expect(app).toMatch(/@media \(max-width: 720px\) \{\n {2}\.lkg-stage \{ height: 440px; \}\n {2}\.fg-wrap\.has-insp \{ grid-template-columns: minmax\(0, 1fr\); \}/)
  })
})

describe('XR-T02 on the 3D canvas: a neighbour halo and a lens streak', () => {
  const stage = src('src/components/Graph3DStage.tsx')
  it('haloes the spotlit node\'s 1-hop neighbours and streaks a lens through it; a live event\'s node alone dims nothing', () => {
    expect(stage).toContain("const lens = focus ?? (p.spot && index.has(p.spot) ? p.spot : null)")
    expect(stage).toContain("for (const id of nbrs.get(lens) ?? []) ring(id, t.c['--info'], 3, 1.25, [], 0.7)")
    expect(stage).toContain('paintLensStreak(ctx, s, w, ')
    // The spot is not the focus: the labels (and so top_hubs_labelled and label_overlap_ratio) are placed as before.
    expect(stage).toContain('const focus = hover.current ?? p.selected\n')
    expect(stage).toContain("const nearSet = new Set<string>([...(focus ? [focus, ...near!] : []), ...p.hits, ...(p.selected ? [p.selected] : [])])")
    expect(stage).toContain('props.hologram, props.spot])')
  })
  it('reports hover to the dock, and the living graph passes the newest event\'s node as the spot', () => {
    expect(stage).toContain('props.onHover?.(id)')
    expect(stage).toContain('props.onHover?.(null)')
    const lkg = src('src/components/LivingKnowledgeGraph.tsx')
    expect(lkg).toContain('spot={latest?.node ?? null} onHover={setHover}')
    expect(lkg).toContain('onRing={setRing} onHover={setHover} />')
  })
})

describe('XR-T08: /runs\' verdict sorter on the first screen', () => {
  const deck = (events: HubActivityEvent[]) => html(createElement(RunsActivityDeck, { initial: events, poll: false, now: NOW, runs: REC.runs }))
  it('sits in the top row beside the radar and the org chart, compact, with the recorded runs\' verdicts', () => {
    const h = deck(EVENTS)
    const at = h.indexOf('data-testid="runs-verdict-sorter"')
    expect(at).toBeGreaterThan(-1)
    expect(h).toContain('<div class="xr-org-row runs-top-row">')
    expect(at).toBeLessThan(h.indexOf('aria-label="Night-shift grid"') === -1 ? h.length : h.indexOf('aria-label="Night-shift grid"'))
    expect(at).toBeLessThan(h.indexOf('aria-label="Hand-off flow"'))
    // Once only: the deck no longer repeats it further down.
    expect((h.match(/aria-label="Verdict sorter"/g) ?? []).length).toBe(1)
    const sorter = h.slice(at, h.indexOf('</section>', at))
    const total = verdictSorter(EVENTS).total
    expect(total).toBeGreaterThan(0)
    expect(sorter).toContain(`data-verdicts="${total}"`)
    expect(sorter).toContain('xr-sorter-compact')
    expect(sorter).toContain('viewBox="0 0 340 ')
    expect(sorter).toContain('data-bin="PASS"')
    expect(sorter).not.toContain('data-idle="true"')
  })
  it('is idle honestly with no run', () => {
    const h = html(createElement(RunsActivityDeck, { initial: [], poll: false, now: NOW, runs: [] }))
    const at = h.indexOf('data-testid="runs-verdict-sorter"')
    expect(at).toBeGreaterThan(-1)
    const sorter = h.slice(at, h.indexOf('</section>', at))
    expect(sorter).toContain('data-verdicts="0"')
    expect(sorter).toContain('data-idle="true"')
    expect(sorter).toContain('No judge has ruled yet')
  })
  it('the full-size sorter keeps its 560-wide layout and its particles follow the bins\' paths; still, none move', () => {
    const full = html(createElement(VerdictSorter, { events: EVENTS }))
    expect(full).toContain('viewBox="0 0 560 ')
    expect(full).toContain('hub-orb-glide')
    expect(full).not.toContain('xr-sorter-compact')
    expect(html(createElement(VerdictSorter, { events: EVENTS, still: true, compact: true }))).not.toContain('hub-orb-glide')
  })
  it('the top row gives the sorter its own column at 1440, a row of its own under 1200px, one column on a phone', () => {
    const app = css('app.css')
    expect(app).toContain('.runs-top-row { grid-template-columns: minmax(220px, 260px) minmax(0, 1fr) minmax(300px, 360px); align-items: start; }')
    expect(app).toContain('@media (max-width: 1200px) { .runs-top-row { grid-template-columns: minmax(220px, 300px) minmax(0, 1fr); } .runs-verdict-sorter { grid-column: 1 / -1; } }')
    expect(app).toContain('@media (max-width: 860px) { .runs-top-row { grid-template-columns: minmax(0, 1fr); } }')
  })
})

describe('XR-HILL90-PATTERNS: the shell brand mark\'s ambient glow pulse', () => {
  const app = css('app.css')
  it('pulses a faint drop-shadow in the logo-glow token at all times, the live glow overriding it after', () => {
    expect(app).toContain('@keyframes hub-logo-ambient { 0%, 100% { filter: drop-shadow(0 0 0 transparent); } 50% { filter: drop-shadow(0 0 3px color-mix(in srgb, var(--logo-glow) 55%, transparent)); } }')
    expect(app).toContain('.logo-link { animation: hub-logo-ambient 6s ease-in-out infinite; }')
    expect(app.indexOf('.logo-link { animation: hub-logo-ambient')).toBeLessThan(app.indexOf('.hub-logo-glow, .shell:has([data-hub-live="true"]) .logo-link { animation: hub-logo-glow'))
    expect(src('src/components/Shell.tsx')).toContain("className={live ? 'logo-link hub-logo-glow' : 'logo-link'}")
    expect(css('tokens.css')).toMatch(/--logo-glow: rgb\(/)
  })
  it('turns off completely under prefers-reduced-motion and the Reduced motion preference', () => {
    expect(app).toContain('@media (prefers-reduced-motion: reduce) { .logo-link { animation: none; filter: none; } }')
    expect(app).toContain('html[data-motion="reduced"] .logo-link { animation: none; filter: none; }')
  })
})

describe('spec 0069\'s documents', () => {
  it('is written and indexed', () => {
    const spec = path.join('..', '..', 'docs', 'specs', '0069-facts-xr-dock-runs-verdict-sorter-and-shell-glow.md')
    expect(existsSync(spec)).toBe(true)
    expect(src(path.join('..', '..', 'docs', 'README.md'))).toContain('0069-facts-xr-dock-runs-verdict-sorter-and-shell-glow.md')
    expect(src(spec)).toContain('tests/spec0069.test.ts')
  })
})
