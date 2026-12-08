// Spec 0074: the final eleven beat-sheet items. /facts (XR-HI5, XR-H02): the dock's I5 headline, five blocks, the trail's
// legend with its counts and the refusal or "returned unasked" cue stay visible on a 390x844 phone. /facts' default view
// (XR-H50, XR-H12, XR-H45, XR-H47, XR-H04): the Compiled Wiki's preview, the live log with an agent box's terminal line
// and the role row, the citation matrix, the way to /chat and the contradictions' REVIEW REQUIRED. /runs (XR-H15,
// XR-H39, XR-H49, XR-H27): the verdict sorter's reported cost (or "unpriced"), a fork's lineage, the search fan's
// labelled route, refinement stepper and metric strip, and the READY footer once every job settled. Real data is
// loop-engine's own recording (tests/fixtures/recorded/loop-engine-runs.json).
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Fact, RunEvent, RunStep, RunSummary } from '@/lib/hub'
import { runMessage } from '@/lib/runs'
import { LIST_SQL, RUN_SQL, STEPS_SQL } from '@/lib/runs-pg'
import {
  REFINE, activeRoute, fromBoxes, fromFacts, fromRunDetail, fromRuns, mergeActivity, nightShift, pickupHops, refinement, runForks, searchFan, searchMetrics, usd,
  verdictSorter, type HubActivityEvent,
} from '@/lib/hub-activity-stream'
import { citationMatrix, liveLog, roleRow, sourcesFed, trailCounts } from '@/lib/facts-beats'
import { dockGraph } from '@/lib/facts-xr-dock'
import { layoutFactsGraph } from '@/lib/facts-graph-layout'
import { compileWiki, tangleTree } from '@/lib/facts-wiki'
import type { WbBox } from '@/lib/boxes'
import { FactsXrDock } from '@/components/FactsXrDock'
import { AskYourBrain, CitationMatrixCard, CompiledWikiPreview, LiveLog } from '@/components/FactsBeats'
import { ContradictionsStrip } from '@/components/FactsKnowledge'
import { ProofTrailPanel } from '@/components/interactions/Evidence'
import { BoxActivityCard, SearchFanTrace, TerminalAgentTree, VerdictSorter } from '@/components/interactions/RunInteractions'
import { NightShiftGrid, nightFooter } from '@/components/interactions/HomeInteractions'

interface RawEvent { kind: string; node_id: string | null; step_index: number | null; created_at: string; body?: unknown }
interface Recording { runs: RunSummary[]; details: Record<string, { steps: RunStep[]; events: RawEvent[] }>; runtime_facts: Fact[] }
const REC: Recording = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'recorded', 'loop-engine-runs.json'), 'utf8'))
const runEvents = (id: string): RunEvent[] => REC.details[id].events.map((e) => {
  const message = runMessage(e.kind, e.body)
  return { kind: e.kind, node_id: e.node_id, step_index: e.step_index, created_at: e.created_at, ...(message ? { message } : {}) }
})
const eventsOf = (runs: RunSummary[], steps: (id: string) => RunStep[] = (id) => REC.details[id].steps): HubActivityEvent[] => mergeActivity(
  [...fromRuns(runs), ...runs.flatMap((run) => fromRunDetail({ run, steps: steps(run.run_id), events: runEvents(run.run_id) }))],
  fromFacts(REC.runtime_facts),
)
const EVENTS = eventsOf(REC.runs)
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const read = (f: string) => readFileSync(path.join(__dirname, '..', f), 'utf8')
const APP = read('src/styles/app.css')
const S74 = APP.slice(APP.indexOf('/* spec 0074 (XR-HI5, XR-H02)'))
const LEAK = new RegExp(['/' + 'Users/', 'agent-' + 'notebook', '\\.' + 'gemini', 'ts' + '\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJon\\b'].join('|'))
// A dry-run box of the recorded pr-review run, with its lifecycle lines and one note typed into its terminal, as
// loop-engine's box_live.py records them.
const PR = REC.runs.find((r) => r.run_id === 'rec-pr-review')!
const BOX: WbBox = { box_id: 'bx-0123456789abcdef', agent_id: 'researcher', run_id: PR.run_id, target: 'c1', k8s_namespace: 'loop', k8s_job_name: 'box-researcher-0123',
  pod_name: null, status: 'succeeded', exit_code: null, command_summary: 'image (sleep)', created_by: 'api', dry_run: true, log_lines_read: 0,
  started_at: PR.updated_at, finished_at: PR.updated_at, created_at: PR.updated_at, updated_at: PR.updated_at }
const BOX_EVENTS = fromBoxes([BOX], [{ box: BOX, events: [
  { seq: 1, kind: 'lifecycle', line: 'queued by api: agent researcher, target c1, namespace loop, Job box-researcher-0123 (dry run)', created_at: PR.updated_at },
  { seq: 2, kind: 'terminal', line: "# read the recorded gate run's receipt and steps", created_at: '2099-01-01T00:00:00.000000Z' },
] }])

describe('XR-HI5, XR-H02: the dock\'s beats stay visible on a phone', () => {
  const facts = REC.runtime_facts
  const dg = dockGraph(layoutFactsGraph(facts))
  const dock = html(createElement(FactsXrDock, { graph: dg, facts, focus: dg.hubs[0], source: 'hub', event: null, events: EVENTS, tree: null }))
  it('no phone rule of spec 0074 hides the blocks, the legend, the refusal or the unasked cue; each is laid out compact', () => {
    expect(S74).toContain('.lkg-stage { height: 196px; }')
    for (const rule of ['.facts-xr-dock .xd-blocks { display: grid;', '.facts-xr-dock .xr-trail-legend { display: grid;', '.facts-xr-dock .xr-refused { display: -webkit-box;',
      '.facts-xr-dock .xr-unasked-cue { display: block; }', '.facts-xr-dock .xd-waffle .xd-h { white-space: normal; overflow: visible; }',
      'grid-template-areas: "spot waffle proof" "tree waffle proof"']) expect(S74).toContain(rule)
    // Only each grade's "+n live" (the "touched live" block counts them all) and the heading's word are left to a desktop.
    expect(S74).toContain('.facts-xr-dock .xd-h-word, .facts-xr-dock .xd-blocks .xd-live { display: none; }')
    for (const hidden of ['.xd-blocks {', '.xr-trail-legend {', '.xr-refused {', '.xd-headline {']) expect(S74).not.toMatch(new RegExp(`${hidden.replace(/[.{]/g, (c) => `\\${c}`)}[^}]*display: none`))
    // It follows spec 0073's phone block, so it wins.
    expect(APP.lastIndexOf('.facts-xr-dock .xd-blocks { display: grid;')).toBeGreaterThan(APP.lastIndexOf('.facts-xr-dock .xd-blocks, .facts-xr-dock .xr-trail-legend, .facts-xr-dock .xr-refused { display: none; }'))
  })
  it('draws I5\'s headline whole, five blocks each titled with what earns its grade, and the waffle filling cell by cell', () => {
    expect(dock).toContain(`<strong>${facts.length}</strong> facts graded · 1 square = 1%`)
    expect(dock).toContain('title="Method: each fact counted by the trust grade recorded with its evidence"')
    for (const t of ['measured live: seen on the live system (solid cell)', 'sourced: from a cited source (half cell)', 'inferred: reasoned, not observed (dashed cell)', 'not tested: claimed, never checked (tinted cell)']) expect(dock).toContain(`title="${t}"`)
    expect((dock.match(/data-block="/g) ?? []).length).toBe(5)
    expect(dock).toContain('class="xd-grid fill"')
    expect(dock).toMatch(/style="--i:99"/)
  })
  it('counts every legend state over the facts drawn, the same verdicts the trail gives', () => {
    const c = trailCounts(facts, EVENTS)
    expect(c.asserted).toBe(facts.length)
    expect(c.certified + c.rejected + c.unasked).toBe(facts.length)
    const want = { certified: 0, rejected: 0, unverified: 0 }
    for (const f of facts) want[(html(createElement(ProofTrailPanel, { fact: f, events: EVENTS })).match(/data-proof-verdict="(\w+)"/)![1]) as keyof typeof want]++
    expect([c.certified, c.rejected, c.unasked]).toEqual([want.certified, want.rejected, want.unverified])
    for (const [k, n] of Object.entries(c)) expect(dock).toContain(`<i aria-hidden="true"></i>${k}<b data-legend-count="${n}">${n}</b>`)
  })
  it('puts "returned unasked" before the step\'s value, and a compact trail its own cue for a phone; a rejected one its refusal', () => {
    const open = { ...facts[0], trust_grade: 'sourced' as const }
    const un = html(createElement(ProofTrailPanel, { fact: open, events: [], compact: true }))
    expect(un).toMatch(/<strong>Verification<\/strong> <span class="xr-unasked" data-unasked="true"> returned unasked<\/span> <span class="xr-mono">no agent has verified it yet<\/span>/)
    expect(un).toContain('<p class="xr-unasked-cue" data-unasked="true">returned unasked</p>')
    expect(html(createElement(ProofTrailPanel, { fact: open, events: [] }))).not.toContain('xr-unasked-cue')
    const contra: HubActivityEvent = { ...EVENTS[0], id: 'c', kind: 'fact_contradicted', verb: 'contradicting', factId: facts[0].fact_id, nodeId: facts[0].subject_id, label: 'pair' }
    const rej = html(createElement(ProofTrailPanel, { fact: facts[0], events: [contra], compact: true }))
    expect(rej).toContain('data-testid="proof-refused">The checker refuses the line:')
    expect(rej).not.toContain('xr-unasked-cue')
  })
})

describe('XR-H50, XR-H12, XR-H45, XR-H47, XR-H04: the beats under /facts\' graph on the default view', () => {
  const facts = REC.runtime_facts
  const w = compileWiki(facts)
  const tree = tangleTree(w, facts)
  it('the Compiled Wiki\'s preview: its tag, the sources fed and its entries, the tree, the touched entries and the way in', () => {
    const touched = [{ id: facts[0].subject_id, name: facts[0].subject_id, verb: 'asserting' as const }]
    const h = html(createElement(CompiledWikiPreview, { tree, hubs: 3, kinds: 2, entities: w.entities, sources: sourcesFed(facts), touched }))
    expect(h).toContain('data-testid="facts-wiki-tag">COMPILED WIKI · LINKED</span>')
    expect(h).toContain(`data-wiki-sources="${new Set(facts.map((f) => f.evidence.source_ref)).size}"`)
    expect(h).toContain(`data-wiki-entries="${w.entities}"`)
    expect(h).toContain('data-wiki-touched="1"')
    expect(h).toContain('href="#wiki" data-testid="facts-wiki-open"')
    expect(html(createElement(CompiledWikiPreview, { tree, hubs: 3, kinds: 2, entities: w.entities, sources: 1, touched: [] }))).toContain('No agent event touched an entry yet')
  })
  it('the live log: the role row lit by the recorded events, the newest lines with their time, a box\'s terminal line as typed under its agent\'s tag', () => {
    const all = mergeActivity(EVENTS, BOX_EVENTS)
    const lines = liveLog(all, 6)
    expect(lines[0]).toMatchObject({ terminal: true, tag: 'researcher', text: "# read the recorded gate run's receipt and steps", time: '00:00:00' })
    // A box's lifecycle lines stay on /runs.
    expect(lines.filter((l) => l.terminal)).toHaveLength(1)
    const roles = roleRow(all)
    expect(roles.map((r) => r.text)).toEqual(['READER', 'WRITER', 'CHECKER', 'REVIEW'])
    expect(roles.find((r) => r.id === 'writer')!.count).toBe(all.filter((e) => e.kind === 'fact_asserted').length)
    const h = html(createElement(LiveLog, { events: all }))
    expect(h).toContain('data-log-terminal="1"')
    expect(h).toContain('<span class="fb-role-tag" title="researcher">RESEARCHER</span><code class="fb-cmd" title="# read the recorded gate run&#x27;s receipt and steps">')
    expect(h).toContain('data-roles="4"')
    expect(html(createElement(LiveLog, { events: [] }))).toContain('No agent event yet')
    // Newer graph events never push the newest terminal line out: it takes the oldest slot, still last in time order.
    const newer: HubActivityEvent[] = Array.from({ length: 8 }, (_, i) => ({ ...EVENTS[0], id: `n${i}`, kind: 'fact_asserted', verb: 'asserting', at: `2999-01-01T00:00:0${i}Z`, label: `fact ${i}` }))
    const crowded = liveLog(mergeActivity(all, newer), 6)
    expect(crowded).toHaveLength(6)
    expect(crowded.filter((l) => l.terminal)).toHaveLength(1)
    expect(crowded[5].terminal).toBe(true)
    expect(crowded.slice(0, 5).map((l) => l.text)).toEqual(['fact 7', 'fact 6', 'fact 5', 'fact 4', 'fact 3'])
  })
  it('the citation matrix counts each busy entity\'s active facts by the evidence kind they cite', () => {
    const m = citationMatrix(facts)
    const active = facts.filter((f) => f.superseded_at === null)
    for (const r of m.rows) for (const [i, k] of m.cols.entries()) expect(r.cells[i]).toBe(active.filter((f) => f.subject_id === r.id && f.evidence.source_kind === k).length)
    expect(m.rows.reduce((n, r) => n + r.cells.reduce((a, b) => a + b, 0), 0)).toBeGreaterThan(0)
    const h = html(createElement(CitationMatrixCard, { m, name: (id) => id }))
    expect(h).toContain('role="table"')
    expect(h).not.toContain('<table')
  })
  it('the way to ask this graph is /chat, which answers with its runtime facts and keeps their ids', () => {
    const h = html(createElement(AskYourBrain))
    expect(h).toMatch(/<a [^>]*href="\/chat"[^>]*>Ask on \/chat →<\/a>/)
    expect(h).toContain('data-testid="facts-ask-brain-link"')
    expect(h).toContain('most relevant active runtime facts of this graph in its context, and keeps their fact ids with the reply')
  })
  it('a contradiction says a person reviews it and both sources are kept', () => {
    const [a, b] = [REC.runtime_facts[0], { ...REC.runtime_facts[0], fact_id: 'other', object_value: 'other' }]
    const h = html(createElement(ContradictionsStrip, { items: [{ subject: a.subject_id, predicate: a.predicate, objects: [a.object_value, b.object_value], facts: [a, b] }], onFocus: () => {} }))
    expect(h).toContain('data-testid="contra-review"')
    expect(h).toContain('REVIEW REQUIRED · both sources kept')
  })
})

describe('XR-H15: each verdict bin\'s reported cost, never a made-up $0', () => {
  it('reads each step\'s cost_usd and the run\'s sum and priced count, through to_jsonb so an older schema reads as none', () => {
    expect(STEPS_SQL).toContain("(to_jsonb(s) ->> 'cost_usd') AS cost_usd")
    for (const sql of [LIST_SQL, RUN_SQL]) expect(sql).toContain("SUM((to_jsonb(s) ->> 'cost_usd')::numeric) AS cost_usd, COUNT(to_jsonb(s) ->> 'cost_usd') AS priced_steps")
  })
  it('the recorded dry runs report no cost: every filled bin says unpriced and the total says not reported', () => {
    const s = verdictSorter(EVENTS)
    expect(s.cost).toEqual({ usd: 0, priced: 0 })
    const h = html(createElement(VerdictSorter, { events: EVENTS, still: true, compact: true }))
    const filled = s.bins.filter((b) => b.count > 0).length
    expect(h).toContain(`data-cost-priced="0" data-cost-bins="${filled}"`)
    expect((h.match(/data-bin-cost="unpriced"/g) ?? []).length).toBe(filled)
    expect(h).toContain('data-testid="sorter-cost-total">cost not reported</span>')
    expect(h).not.toMatch(/\$0\.00/)
  })
  it('a step that reported a cost puts it in its verdict\'s bin and the total', () => {
    const priced = eventsOf(REC.runs, (id) => REC.details[id].steps.map((st) => (st.verdict === 'PASS' ? { ...st, cost_usd: '0.012300' } : st)))
    const s = verdictSorter(priced)
    const pass = s.bins.find((b) => b.id === 'PASS')!
    expect(pass.priced).toBe(pass.count)
    expect(pass.usd).toBeCloseTo(0.0123 * pass.count, 6)
    const h = html(createElement(VerdictSorter, { events: priced, still: true }))
    expect(h).toContain(`data-bin-cost="priced"> · ${usd(pass.usd)}</tspan>`)
    expect(usd(0.0123)).toBe('$0.01')
    expect(usd(0.000123)).toBe('$0.000123')
    expect(usd(0)).toBe('$0.00')
  })
})

describe('XR-H39: a fork\'s lineage on the terminal tree', () => {
  it('reads the two fork inputs only, and draws the fork counted and its source and step', () => {
    for (const sql of [LIST_SQL, RUN_SQL]) expect(sql).toContain("(r.inputs ->> 'forked_from_run_id') AS forked_from_run_id, (r.inputs ->> 'forked_from_step') AS forked_from_step")
    expect(LIST_SQL).not.toMatch(/r\.inputs(?! ->> 'forked_from_)/)
    const fork: RunSummary = { ...PR, run_id: `${PR.run_id}-fork`, forked_from: { run_id: PR.run_id, step: 0 }, updated_at: '2099-01-01T00:00:00.000000Z' }
    const ev = mergeActivity(EVENTS, fromRuns([fork]))
    expect(runForks(ev)).toEqual([{ runId: fork.run_id, from: PR.run_id, step: 0, at: fork.finished_at ?? fork.updated_at }])
    const h = html(createElement(TerminalAgentTree, { events: ev }))
    expect(h).toContain('data-tree-forks="1"')
    expect(h).toContain('1 fork</span>')
    expect(h).toContain(`⑂ fork of ${PR.run_id} @ step 0`)
    expect(html(createElement(TerminalAgentTree, { events: EVENTS }))).toContain('data-tree-forks="0"')
  })
})

describe('XR-H45, XR-H47: an agent box\'s terminal lines on /runs and its run\'s page', () => {
  it('marks each box event\'s line kind and draws a terminal line as typed under its agent\'s tag', () => {
    expect(BOX_EVENTS.filter((e) => e.kind === 'box_command').map((e) => e.line)).toEqual(['lifecycle', 'terminal'])
    const h = html(createElement(BoxActivityCard, { events: BOX_EVENTS }))
    expect(h).toContain('data-box-terminal="1"')
    expect(h).toMatch(/data-box-line="terminal">[\s\S]*?<span class="fb-role-tag" title="researcher">RESEARCHER<\/span> <code class="fb-cmd"[^>]*># read the recorded gate run/)
  })
})

describe('XR-H49: the search fan\'s labelled route, refinement stepper and metric strip, from recorded rows', () => {
  const research = REC.runs.filter((r) => r.run_id === 'rec-deep-research')
  const ev = eventsOf(research)
  it('labels the active route, steps through the stages the run reached and draws six metrics', () => {
    const fan = searchFan(ev)
    expect(activeRoute(fan)).toEqual({ route: 1, depth: 2, hops: fan.filter((n) => n.depth === 2).length })
    const r = refinement(ev)
    // The recorded research run gathered, a judge ruled after it and it delivered: all four stages.
    expect(r).toEqual({ at: 3, reached: [true, true, true, true] })
    const m = searchMetrics(ev)
    expect(m.breadth).toBe(1)
    expect(m.exploration).toBe(ev.filter((e) => e.kind === 'search_fan').length)
    expect(m.critic).toBe(ev.filter((e) => e.kind === 'step_completed' && e.verdict).length)
    expect(m.diversity).toBe(new Set(REC.details['rec-deep-research'].steps.map((s) => s.node_id)).size)
    const h = html(createElement(SearchFanTrace, { events: ev }))
    expect(h).toContain('data-refine-at="3" data-route-label="true"')
    expect((h.match(/data-metric="/g) ?? []).length).toBe(6)
    expect(REFINE.every((s) => h.includes(s))).toBe(true)
    expect(h).toContain(`route 1 · depth 2 · ${activeRoute(fan)!.hops} hop`)
    expect(h).toMatch(/search front: gather · step \d+/)
    expect(refinement([])).toEqual({ at: -1, reached: [false, false, false, false] })
  })
})

describe('XR-H27: READY once every job settled', () => {
  it('the recording\'s paused ask, once answered and delivered, leaves nothing going or held: READY', () => {
    const held = nightShift(EVENTS)
    expect(nightFooter(held, pickupHops(held)).ready).toBe(false)
    const settled = eventsOf(REC.runs.map((r) => (r.status === 'PAUSED_ASK' ? { ...r, status: 'DELIVERED' as const, finished_at: r.updated_at } : r)))
    const ns = nightShift(settled)
    expect(nightFooter(ns, pickupHops(ns))).toMatchObject({ hold: 0, ready: true })
    const h = html(createElement(NightShiftGrid, { events: settled, now: Date.parse('2026-12-07T06:00:00Z'), beats: { still: true } }))
    expect(h).toContain('data-ns-hold="0" data-ns-ready="true"')
    expect(h).toContain(`<span class="xr-ns-ready">READY · 06:00 UTC · ${ns.done} jobs settled</span>`)
  })
})

describe('spec 0074 names nothing private', () => {
  it('its sources hold no path, host, address or owner name', () => {
    for (const f of ['src/lib/facts-beats.ts', 'src/components/FactsBeats.tsx', 'tests/spec0074.test.ts', '../../docs/specs/0074-final-beat-sheet-visibility-real-telemetry-and-truthful-omissions.md']) {
      expect(read(f), f).not.toMatch(LEAK)
    }
  })
})
