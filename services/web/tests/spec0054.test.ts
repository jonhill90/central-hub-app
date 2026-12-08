// Spec 0054: the reusable, event-driven X-research interaction system. Proved here with no database and no loop-engine:
// the HubActivityEvent normalizers over a recorded multi-agent day (rows in the shapes loop.runs, loop.steps,
// loop.events, loop.work_tasks, loop.work_events, the runtime facts and loop.box_executions really have), every
// projection, every interaction component in its live mode (drawing that day) and its honest idle mode (drawing
// nothing made up), the live hook's read of the runs routes, the decks each route mounts, and motion.css's vocabulary
// and its reduced-motion freeze.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import type { Fact, RunEvent, RunStep, RunSummary } from '@/lib/hub'
import type { WorkEvent, WorkTask } from '@/lib/work-board-catalog'
import type { WbBox } from '@/lib/boxes'
import {
  ACTIVITY_KINDS, ASK_FALLBACK, SEGMENTS, VERB_OF, agentCursors, agentScenes, agentTree, askCountdowns, atWork, contradictionArcs, entropyTrace, escalations,
  evidenceWaffle, fromBoxes, fromContradictions, fromFacts, fromRunDetail, fromRuns, fromWork, handoffFlows, linkPulses, mergeActivity, milestones,
  nightShift, normalizeActivity, orbPaths, overnightDigest, proofTrailSteps, searchFan, statSheet, stepperStage, swarmPlume, taskPickups, verbTags, verdictSorter,
  verifiedStamp, type HubActivityEvent,
} from '@/lib/hub-activity-stream'
import { overlayRunRead, readRunActivity } from '@/components/useHubActivityStream'
import {
  ActivityStepper, AgentCursor, AgentOrbLayer, AgentsAtWorkStrip, ChangedOvernightDigest, ContradictionArc, DefaultIfNoReplyCard, EdgeBundledRunGraph,
  EscalationBar, EvidenceWaffle, FleetList, HandoffFlow, HarnessFlowAtlas, HoloAgentCard, LinkPulse, MilestoneTrack, NeighbourSpotlight, NightShiftGrid,
  NotebookReadActivityCard, OneScenePerAgent, ProofTrailPanel, SearchFanTrace, StatSheet20, SwarmPlume, TaskCoordinationStrip, TaskPickupStrip, TerminalAgentTree,
  VerbTagOverlay, VerdictSorter, VerifiedStamp, litSpokes, type AtlasSpoke, type OverlayNode,
} from '@/components/interactions'
import { AgentDetailDeck, AgentsActivityDeck, HomeActivityDeck, NightShiftDeck, NotebookActivityDeck, RunDetailActivityDeck, RunsActivityDeck, WorkActivityDeck } from '@/components/interactions/decks'
import { LivingKnowledgeGraph } from '@/components/LivingKnowledgeGraph'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const NOW = Date.parse('2026-12-06T09:00:00Z')
const sha = (c: string) => c.repeat(64)

// --- a recorded multi-agent day, in the real rows' shapes --------------------------------------------------------------
const run = (run_id: string, graph_id: string, status: RunSummary['status'], final_node: string | null, updated_at: string, receipt: string | null = null): RunSummary => ({
  run_id, graph_id, status, final_node, total_tokens_in: 4000, total_tokens_out: 900, created_at: '2026-12-06T01:00:00Z', updated_at,
  finished_at: status === 'RUNNING' || status === 'PAUSED_ASK' ? null : updated_at, receipt_sha256: receipt,
})
const RUNS: RunSummary[] = [
  run('r-research', 'deep-research-verify-loop', 'RUNNING', 'judge_panel', '2026-12-06T08:40:00Z'),
  run('r-review', 'pr-review-loop', 'PAUSED_ASK', 'ask_owner', '2026-12-06T02:00:00Z'),
  run('r-nightly', 'nightly-facts-loop', 'DELIVERED', 'deliver', '2026-12-06T05:30:00Z', sha('c')),
  run('r-broken', 'build-loop', 'FAILED', 'tests', '2026-12-05T23:10:00Z'),
]
const step = (step_index: number, node_id: string, round_num: number, verdict: string | null, tokens_out: number, created_at: string, status = 'ok'): RunStep => ({
  step_index, node_id, round_num, status, verdict, tokens_in: 1000, tokens_out, receipt_sha256: sha(String(step_index % 10)), created_at,
})
const RESEARCH_STEPS: RunStep[] = [
  step(0, 'plan', 1, null, 200, '2026-12-06T08:00:00Z'),
  step(1, 'search_web', 1, null, 900, '2026-12-06T08:05:00Z'),
  step(2, 'search_notebook', 1, null, 650, '2026-12-06T08:10:00Z'),
  step(3, 'judge_panel', 1, 'PASS', 300, '2026-12-06T08:20:00Z'),
  step(4, 'judge_panel', 1, 'FAIL', 320, '2026-12-06T08:21:00Z'),
  step(5, 'search_web', 2, null, 1200, '2026-12-06T08:30:00Z'),
  step(6, 'judge_panel', 2, 'PASS', 280, '2026-12-06T08:38:00Z'),
  step(7, 'verify', 1, 'ESCALATE', 150, '2026-12-06T08:40:00Z'),
]
const RESEARCH_EVENTS: RunEvent[] = [
  { kind: 'created', node_id: null, step_index: null, created_at: '2026-12-06T07:59:00Z' },
  { kind: 'steer', node_id: null, step_index: null, created_at: '2026-12-06T08:15:00Z' },
  { kind: 'notebook_read', node_id: 'search_notebook', step_index: 2, created_at: '2026-12-06T08:10:00Z' },
]
const REVIEW_STEPS: RunStep[] = [step(0, 'review', 1, 'PASS', 400, '2026-12-06T01:30:00Z'), step(1, 'ask_owner', 1, null, 50, '2026-12-06T02:00:00Z')]
const REVIEW_EVENTS: RunEvent[] = [{ kind: 'ask', node_id: 'ask_owner', step_index: 1, created_at: '2026-12-06T02:00:00Z' }]
const NIGHTLY_STEPS: RunStep[] = [step(0, 'ingest', 1, null, 500, '2026-12-06T05:00:00Z'), step(1, 'check', 1, 'PASS', 100, '2026-12-06T05:20:00Z')]

const task = (id: string, title: string, status: WorkTask['status'], claimed_by: string | null, claimed_at: string | null, assignee: string | null, run_id: string | null, updated_at: string): WorkTask => ({
  id, title, description: '', status, priority: 'p1', assignee_agent_id: assignee, created_by: 'owner', claimed_by, claimed_at, parent_task_id: null, run_id, repo: 'jonhill90/central-hub-app',
  spec_ref: 'spec:0054', labels: [], acceptance: [], version: 2, created_at: '2026-12-05T20:00:00Z', updated_at, depends_on: [], blocked_by: [], dag_ready: true,
})
const TASKS: WorkTask[] = [
  task('t-ontology', 'Check the ontology predicates', 'in_progress', 'researcher', '2026-12-06T03:00:00Z', 'researcher', 'r-research', '2026-12-06T08:00:00Z'),
  task('t-review', 'Review PR 59', 'review', 'reviewer', '2026-12-06T01:00:00Z', 'reviewer', 'r-review', '2026-12-06T02:00:00Z'),
  task('t-docs', 'Write the runbook', 'done', 'builder', '2026-12-05T21:00:00Z', 'builder', null, '2026-12-06T04:00:00Z'),
]
const wev = (seq: number, task_id: string, kind: WorkEvent['kind'], actor: string, from_agent: string | null, to_agent: string | null, created_at: string, meta: Record<string, unknown> = {}): WorkEvent => ({ seq, task_id, kind, actor, from_agent, to_agent, body: '', meta, created_at })
const WORK_EVENTS: WorkEvent[] = [
  wev(1, 't-review', 'handoff', 'builder', 'builder', 'reviewer', '2026-12-06T00:50:00Z'),
  wev(2, 't-ontology', 'handoff', 'planner', 'planner', 'researcher', '2026-12-06T02:55:00Z'),
  wev(3, 't-docs', 'status_changed', 'builder', null, null, '2026-12-06T04:00:00Z', { from: 'review', to: 'done' }),
  wev(4, 't-ontology', 'comment', 'researcher', null, 'reviewer', '2026-12-06T06:00:00Z'),
]
const ev = { evidence_id: 'e', content_sha256: sha('d'), notes: null as string | null }
const fact = (fact_id: string, subject_id: string, predicate: string, object_value: string, recorded_at: string, source: Fact['source'], kind: string, ref: string, notes: string | null, trust: Fact['trust_grade'] = 'sourced', superseded_at: string | null = null): Fact => ({
  fact_id, subject_id, predicate, object_value, trust_grade: trust, evidence_id: `ev-${fact_id}`, valid_from: '2026-12-01T00:00:00Z', valid_to: null, recorded_at, superseded_at, superseded_by: null,
  evidence: { ...ev, evidence_id: `ev-${fact_id}`, source_kind: kind, source_ref: ref, observed_at: recorded_at, notes }, source,
})
const FACTS: Fact[] = [
  fact('f-area', 'area:agent-coordination', 'in_project', 'project:central-hub', '2026-12-01T00:00:00Z', 'notebook', 'notebook', '01-notes/area.md', null),
  fact('f-loop', 'project:central-hub', 'cites_repository', 'repository:central-hub-app', '2026-12-01T00:00:00Z', 'notebook', 'notebook', '01-notes/hub.md', null),
  fact('f-read', 'area:agent-coordination', 'status', 'current', '2026-12-06T08:11:00Z', 'runtime', 'notebook', '00-inbox/00a-animations/animation-catalog.md', 'asserted by researcher'),
  fact('f-link', 'area:agent-coordination', 'in_project', 'project:central-hub', '2026-12-06T08:12:00Z', 'runtime', 'note', 'loop-run:r-research', 'asserted by researcher'),
  fact('f-verify', 'project:central-hub', 'status', 'current', '2026-12-06T05:25:00Z', 'runtime', 'run_receipt', 'r-nightly/receipt.json', 'asserted by nightly-facts-loop', 'measured_live'),
  fact('f-conflict', 'project:central-hub', 'status', 'paused', '2026-12-06T06:30:00Z', 'runtime', 'probe', 'probe:status', 'asserted by reviewer'),
]
const CONTRA = [{ subject: 'project:central-hub', predicate: 'status', objects: ['current', 'paused'], facts: FACTS.filter((f) => f.subject_id === 'project:central-hub' && f.predicate === 'status') }]
const BOXES: WbBox[] = [{
  box_id: 'box-1', agent_id: 'builder', run_id: null, target: 'local', k8s_namespace: 'hub-agents', k8s_job_name: 'box-1', pod_name: null, status: 'succeeded', exit_code: 0,
  command_summary: 'agent-box (npm test)', created_by: 'owner', dry_run: false, log_lines_read: 4, started_at: '2026-12-06T04:10:00Z', finished_at: '2026-12-06T04:12:00Z', created_at: '2026-12-06T04:09:00Z', updated_at: '2026-12-06T04:12:00Z',
}]
const DETAILS = [
  { run: RUNS[0], steps: RESEARCH_STEPS, events: RESEARCH_EVENTS },
  { run: RUNS[1], steps: REVIEW_STEPS, events: REVIEW_EVENTS },
  { run: RUNS[2], steps: NIGHTLY_STEPS, events: [] },
]
const DAY = normalizeActivity({ runs: RUNS, details: DETAILS, tasks: TASKS, workEvents: WORK_EVENTS, facts: FACTS, contradictions: CONTRA, boxes: BOXES,
  boxEvents: [{ box: BOXES[0], events: [{ seq: 1, kind: 'terminal', line: '$ npm test', created_at: '2026-12-06T04:10:30Z' }] }] })
const NONE: HubActivityEvent[] = []
const kinds = (events: readonly HubActivityEvent[]) => new Set(events.map((e) => e.kind))

describe('the HubActivityEvent contract (spec 0054, XR-STREAM)', () => {
  it('has every kind the spec names, each with its verb', () => {
    expect(ACTIVITY_KINDS).toEqual(['step_started', 'step_completed', 'verdict_recorded', 'paused_ask', 'escalated', 'run_completed', 'search_fan', 'entropy_sample',
      'task_claimed', 'task_handoff', 'task_moved', 'task_completed', 'fact_read', 'fact_asserted', 'fact_verified', 'fact_contradicted', 'box_started', 'box_command', 'box_stopped',
      'notebook_read', 'agent_coordination'])
    expect(VERB_OF.notebook_read).toBe('reading'); expect(VERB_OF.fact_asserted).toBe('asserting'); expect(VERB_OF.fact_verified).toBe('verifying')
    expect(VERB_OF.task_claimed).toBe('claiming'); expect(VERB_OF.task_handoff).toBe('handing off'); expect(VERB_OF.agent_coordination).toBe('coordinating')
    expect(VERB_OF.search_fan).toBe('searching'); expect(VERB_OF.paused_ask).toBe('escalating'); expect(VERB_OF.fact_contradicted).toBe('contradicting')
  })
  it('normalizes the recorded day from every source, each event once, newest first', () => {
    const k = kinds(DAY)
    for (const want of ['step_started', 'step_completed', 'verdict_recorded', 'paused_ask', 'escalated', 'run_completed', 'search_fan', 'entropy_sample', 'task_claimed', 'task_handoff',
      'task_completed', 'fact_asserted', 'fact_verified', 'fact_contradicted', 'box_started', 'box_command', 'box_stopped', 'notebook_read', 'agent_coordination'] as const) expect(k.has(want), want).toBe(true)
    expect(new Set(DAY.map((e) => e.id)).size).toBe(DAY.length)
    expect(DAY.map((e) => e.at)).toEqual([...DAY.map((e) => e.at)].sort().reverse())
    expect(new Set(DAY.map((e) => e.source))).toEqual(new Set(['loop.runs', 'loop.run_steps', 'loop.run_events', 'loop.work_tasks', 'loop.work_events', 'loop.runtime_facts', 'facts', 'loop.box_executions', 'loop.box_events']))
  })
  it('reads each source as its rows say, and nothing from an empty one', () => {
    expect(normalizeActivity({})).toEqual([])
    expect(fromRuns(RUNS).map((e) => [e.kind, e.agent, e.runId])).toEqual([
      ['step_started', 'deep-research-verify-loop', 'r-research'], ['paused_ask', 'pr-review-loop', 'r-review'], ['run_completed', 'nightly-facts-loop', 'r-nightly'], ['run_completed', 'build-loop', 'r-broken']])
    const research = fromRunDetail(DETAILS[0])
    expect(research.filter((e) => e.kind === 'search_fan').map((e) => e.nodeId)).toEqual(['search_web', 'search_notebook', 'search_web'])
    expect(research.filter((e) => e.kind === 'escalated').map((e) => e.nodeId)).toEqual(['verify'])
    expect(research.find((e) => e.kind === 'agent_coordination')).toMatchObject({ agent: 'owner', peer: 'deep-research-verify-loop', label: 'deep-research-verify-loop was steered by a person' })
    expect(research.find((e) => e.kind === 'notebook_read')).toMatchObject({ source: 'loop.run_events', nodeId: 'search_notebook' })
    const work = fromWork(TASKS, WORK_EVENTS)
    expect(work.filter((e) => e.kind === 'task_handoff').map((e) => `${e.agent}>${e.peer}`)).toEqual(['builder>reviewer', 'planner>researcher'])
    expect(work.find((e) => e.id === 'wev:t-docs:3')).toMatchObject({ kind: 'task_completed', status: 'done' })
    expect(work.find((e) => e.id === 'wev:t-ontology:4')).toMatchObject({ kind: 'agent_coordination', agent: 'researcher', peer: 'reviewer' })
    const facts = fromFacts(FACTS)
    expect(facts.filter((e) => e.kind === 'notebook_read').map((e) => [e.agent, e.target])).toEqual([['researcher', '00-inbox/00a-animations/animation-catalog.md']])
    expect(facts.filter((e) => e.kind === 'fact_verified').map((e) => [e.agent, e.factId])).toEqual([['nightly-facts-loop', 'f-verify'], ['reviewer', 'f-conflict']])
    // The notebook's own loaded facts carry no agent: they are not activity.
    expect(facts.some((e) => e.factId === 'f-area' || e.factId === 'f-loop')).toBe(false)
    expect(fromContradictions(CONTRA)).toMatchObject([{ kind: 'fact_contradicted', nodeId: 'project:central-hub', value: 2, factId: 'f-conflict' }])
    expect(fromBoxes(BOXES).map((e) => e.kind)).toEqual(['box_started', 'box_stopped'])
  })
  it('merges a new read over an old one by id, and a poll keeps the steps of a run it did not open again', () => {
    const a = fromRuns(RUNS.slice(0, 1)), b = fromRuns([{ ...RUNS[0], status: 'DELIVERED', receipt_sha256: sha('e'), updated_at: '2026-12-06T09:00:00Z' }])
    expect(mergeActivity(a, b).map((e) => e.kind)).toEqual(['run_completed', 'step_started'])
    const polled = overlayRunRead(DAY, { events: fromRuns([{ ...RUNS[1], status: 'DELIVERED', receipt_sha256: sha('f') }]), listed: new Set(['r-review']), detailed: new Set() })
    expect(polled.filter((e) => e.runId === 'r-review' && e.source === 'loop.runs').map((e) => e.kind)).toEqual(['run_completed'])
    expect(polled.filter((e) => e.runId === 'r-research' && e.source === 'loop.run_steps').length).toBe(DAY.filter((e) => e.runId === 'r-research' && e.source === 'loop.run_steps').length)
  })
})

describe('the projections (spec 0054)', () => {
  const graphNodes = new Set(['area:agent-coordination', 'project:central-hub', 'repository:central-hub-app', 'loop-run:r-research'])
  it('verb tags, orbs, link pulses and contradiction arcs land on the drawn nodes an agent touched', () => {
    const tags = verbTags(DAY, graphNodes)
    // Two rows of the same instant touch it (the contradiction and the reviewer's probe); either verb is the newest.
    expect(['contradicting', 'asserting', 'verifying']).toContain(tags.find((t) => t.node === 'project:central-hub')?.verb)
    expect(tags.find((t) => t.node === 'loop-run:r-research')).toMatchObject({ agent: 'deep-research-verify-loop' })
    expect(tags.find((t) => t.node === 'area:agent-coordination')).toMatchObject({ agent: 'researcher', verb: 'asserting' })
    const orbs = orbPaths(DAY, graphNodes)
    // The researcher claimed the task linked to r-research, then asserted on the area: its orb travels between the two.
    expect(orbs.find((o) => o.agent === 'researcher')?.nodes).toEqual(['loop-run:r-research', 'area:agent-coordination'])
    expect(linkPulses(DAY, graphNodes)).toContainEqual({ from: 'area:agent-coordination', to: 'project:central-hub', agent: 'researcher', verb: 'asserting' })
    expect(contradictionArcs(DAY, graphNodes)).toEqual([expect.objectContaining({ node: 'project:central-hub', values: 2 })])
    expect(verbTags(NONE, graphNodes)).toEqual([]); expect(orbPaths(NONE, graphNodes)).toEqual([]); expect(linkPulses(NONE, graphNodes)).toEqual([])
  })
  it('agent cursors and the TRIGGER -> ACT -> VERIFY -> REPORT stage follow each agent\'s newest event', () => {
    const c = agentCursors(DAY)
    expect(c[0].agent).toBe('deep-research-verify-loop')
    expect(c.find((x) => x.agent === 'researcher')).toMatchObject({ verb: 'asserting' })
    expect([stepperStage('task_claimed'), stepperStage('fact_asserted'), stepperStage('fact_verified'), stepperStage('run_completed')]).toEqual(['TRIGGER', 'ACT', 'VERIFY', 'REPORT'])
  })
  it('the waffle counts every fact by grade and rings the touched ones; the proof trail ends certified, rejected or waiting', () => {
    const w = evidenceWaffle(FACTS, DAY)
    expect(w.counts).toEqual({ measured_live: 1, sourced: 5, inferred: 0, not_tested: 0 })
    expect(w.cells[0].grade).toBe('measured_live')
    expect(w.cells.filter((c) => c.touched).length).toBeGreaterThan(0)
    expect(proofTrailSteps(FACTS[4], DAY).verdict).toBe('rejected')
    expect(proofTrailSteps(FACTS[0], NONE)).toMatchObject({ verdict: 'unverified', steps: [{ key: 'source' }, { key: 'evidence' }, { key: 'fact' }, { key: 'verification', state: 'wait' }] })
    expect(proofTrailSteps({ ...FACTS[1], fact_id: 'f-x' }, [{ ...DAY[0], kind: 'fact_verified', factId: 'f-x', nodeId: 'x' }]).verdict).toBe('certified')
  })
  it('the night shift fills a tile per job and pads with free tiles; idle is nine free tiles', () => {
    const ns = nightShift(DAY)
    expect(ns.size).toBe(9)
    expect(ns.slots.find((s) => s.id === 'run:r-broken')?.state).toBe('failed')
    expect(ns.slots.find((s) => s.id === 'run:r-nightly')?.state).toBe('done')
    expect(ns.slots.find((s) => s.id === 'run:r-review')?.state).toBe('waiting')
    expect(ns.slots.find((s) => s.id === 'box:box-1')?.state).toBe('done')
    expect(nightShift(NONE)).toMatchObject({ taken: 0, done: 0, active: 0 })
    expect(nightShift(NONE).slots.every((s) => s.state === 'idle')).toBe(true)
  })
  it('the agent tree has a branch per run with its steps, the running one\'s newest step active', () => {
    const tree = agentTree(DAY)
    const research = tree.find((b) => b.id === 'run:r-research')!
    expect(research.active).toBe(true)
    expect(research.leaves.map((l) => l.node)).toEqual(['plan', 'search_notebook', 'search_web', 'judge_panel', 'verify'])
    expect(research.leaves.at(-1)).toMatchObject({ node: 'verify', verdict: 'ESCALATE', active: true })
    expect(agentTree(NONE)).toEqual([])
  })
  it('escalations are the asks and ESCALATE verdicts of runs still going, each with its pass share and deadline', () => {
    const esc = escalations(DAY)
    expect(esc.map((e) => [e.runId, e.reason])).toEqual([['r-review', 'paused_ask'], ['r-research', 'escalated']])
    expect(esc[0].confidence).toBe(1)
    expect(esc[1].confidence).toBeCloseTo(2 / 4)
    const due = askCountdowns(esc, NOW, 4 * 3_600_000)
    expect(due).toEqual([expect.objectContaining({ runId: 'r-review', overdue: true, share: 1, fallback: ASK_FALLBACK })])
    expect(escalations(NONE)).toEqual([])
  })
  it('the stamp is VERIFIED only for a delivered run with a receipt and no failed check', () => {
    const nightly = DAY.filter((e) => e.runId === 'r-nightly')
    expect(verifiedStamp(RUNS[2], nightly)).toMatchObject({ state: 'VERIFIED', sha256: sha('c'), checks: [{ label: 'check', state: 'ok' }] })
    expect(verifiedStamp(RUNS[0], DAY.filter((e) => e.runId === 'r-research')).state).toBe('PENDING')
    expect(verifiedStamp(RUNS[3], []).state).toBe('FAIL')
    expect(verifiedStamp(null, NONE)).toEqual({ state: 'PENDING', sha256: null, checks: [] })
  })
  it('the verdict sorter bins every verdict, lanes by judge, and says pass@k', () => {
    const s = verdictSorter(DAY)
    expect(s.total).toBe(6)
    expect(s.bins.find((b) => b.id === 'PASS')?.count).toBe(4)
    expect(s.lanes.find((l) => l.node === 'judge_panel')).toMatchObject({ pass: 2, total: 3, outcome: 'split' })
    expect(s.passAtK).toEqual({ k: 3, passed: 1, of: 1 })
    expect(verdictSorter(NONE)).toMatchObject({ total: 0, passAtK: null })
  })
  it('hand-offs, the search fan, the entropy trace and the task pick-ups', () => {
    expect(handoffFlows(DAY).map((h) => `${h.from}>${h.to}`)).toEqual(expect.arrayContaining(['builder>reviewer', 'planner>researcher', 'researcher>reviewer']))
    const fan = searchFan(DAY)
    expect(fan.filter((n) => n.depth === 1).map((n) => n.label)).toEqual(['search_web', 'search_notebook'])
    expect(fan.filter((n) => n.on).map((n) => n.id)).toEqual(['root', 'b:search_web', 'b:search_web#5:r-research'])
    expect(fan.find((n) => n.front)?.label).toBe('step 5')
    const tr = entropyTrace(DAY.filter((e) => e.runId === 'r-research'))
    expect(tr).toHaveLength(8)
    expect(tr.find((s) => s.step === 5)?.value).toBe(1)
    expect(tr.filter((s) => s.spike).map((s) => s.step)).toEqual([4, 6, 7])
    expect(tr.filter((s) => s.front).map((s) => s.step)).toEqual([1, 2, 5])
    expect(taskPickups(DAY).map((e) => e.kind)).toEqual(expect.arrayContaining(['task_claimed', 'task_handoff', 'task_completed', 'agent_coordination']))
    expect(searchFan(NONE)).toEqual([]); expect(entropyTrace(NONE)).toEqual([]); expect(handoffFlows(NONE)).toEqual([])
    const plume = swarmPlume(DAY)
    expect(plume).toHaveLength(DAY.length)
    expect(plume[0].x).toBe(0); expect(plume.at(-1)!.x).toBe(1)
    expect(plume.every((d) => d.y > 0 && d.y <= 1)).toBe(true)
    expect(swarmPlume(NONE)).toEqual([])
  })
  it('one scene per agent: what each is doing, every known agent shown, asleep until it acts', () => {
    const scenes = agentScenes(DAY, ['researcher', 'builder', 'scout'], NOW)
    expect(scenes.find((s) => s.agent === 'researcher')).toMatchObject({ scene: 'facts', active: true })
    expect(scenes.find((s) => s.agent === 'pr-review-loop')).toMatchObject({ scene: 'escalation' })
    expect(scenes.find((s) => s.agent === 'scout')).toEqual(expect.objectContaining({ scene: 'idle', verb: 'standing by', active: false, count: 0 }))
    expect(atWork(scenes).lanes).toBe(scenes.length)
    expect(atWork(agentScenes(NONE, ['a', 'b'], NOW))).toEqual({ lanes: 2, working: 0, waiting: 0, asleep: 2 })
  })
  it('the stat sheet fills 20 squares from counts and says "no runs yet" instead of a made-up number', () => {
    const rows = statSheet({ sectionsDefined: 4, sectionsTotal: 5, fieldsKnown: 30, fieldsTotal: 40, tools: 5, runs: 0, verified: 0, budgetLeft: null })
    expect(rows.map((r) => r.label)).toEqual(['Context fit', 'Tool breadth', 'Sheet clarity', 'Verification rate', 'Budget headroom'])
    expect(rows[0].filled).toBe(16); expect(rows[1].filled).toBe(10)
    expect(rows[3]).toMatchObject({ filled: 0, known: false, value: 'no runs yet' })
    expect(rows[4]).toMatchObject({ filled: 0, known: false, value: 'not reported' })
    expect(statSheet({ sectionsDefined: 1, sectionsTotal: 5, fieldsKnown: 1, fieldsTotal: 2, tools: 0, runs: 4, verified: 3 })[3]).toMatchObject({ filled: 15, value: '3/4' })
    expect(SEGMENTS).toBe(20)
  })
  it('the overnight digest and the milestone track count only what happened', () => {
    expect(overnightDigest(DAY, NOW)).toMatchObject({ since: '2026-12-06T00:00:00.000Z', newFacts: 4, runsCompleted: 1, contradictions: 1, notebookReads: 2 })
    expect(overnightDigest(NONE, NOW).total).toBe(0)
    expect(milestones({ facts: 858, graphs: 16, runs: 0, claims: 0, handoffs: 0, verified: 0 }).map((m) => m.state)).toEqual(['done', 'done', 'here', 'ahead', 'ahead', 'ahead'])
    expect(milestones({ facts: null, graphs: 16, runs: 0, claims: 0, handoffs: 0, verified: 0 })[0]).toMatchObject({ state: 'here', detail: 'not read' })
  })
})

describe('the live hook reads the runs routes (spec 0054)', () => {
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  it('lists the runs, opens the ones still going, and normalizes both', async () => {
    const asked: string[] = []
    const f = (async (url: string) => {
      asked.push(url)
      if (url.startsWith('/api/v1/runs?')) return answer({ available: true, filters: { status: null }, limit: 40, count: RUNS.length, truncated: false, runs: RUNS })
      const id = decodeURIComponent(url.split('/').pop()!)
      const d = DETAILS.find((x) => x.run.run_id === id)!
      return answer({ available: true, run: d.run, steps: d.steps, steps_total: d.steps.length, events: d.events, events_total: d.events.length })
    }) as unknown as typeof fetch
    const read = await readRunActivity(f, 40, 3)
    expect(asked).toEqual(['/api/v1/runs?limit=40', '/api/v1/runs/r-research', '/api/v1/runs/r-review'])
    expect(read!.detailed).toEqual(new Set(['r-research', 'r-review']))
    expect(kinds(read!.events).has('search_fan')).toBe(true)
  })
  it('answers null, never an error, when the runs are closed or refused', async () => {
    expect(await readRunActivity((async () => answer({ available: false, reason: 'sign_in_off', detail: 'x' })) as unknown as typeof fetch, 40, 3)).toBeNull()
    expect(await readRunActivity((async () => answer({ error: 'no' }, 500)) as unknown as typeof fetch, 40, 3)).toBeNull()
  })
})

describe('every interaction component, live and idle (spec 0054)', () => {
  const nodes = new Map<string, OverlayNode>([['area:agent-coordination', { id: 'area:agent-coordination', x: 100, y: 100, r: 10 }], ['project:central-hub', { id: 'project:central-hub', x: 200, y: 140, r: 12 }]])
  const ids = new Set(nodes.keys())
  it('verb tags, orbs, link pulses, contradiction arcs, the spotlight and the stepper draw real events; nothing for none', () => {
    const tags = html(createElement('svg', null, createElement(VerbTagOverlay, { nodes, tags: verbTags(DAY, ids) })))
    expect(tags).toContain('data-node="project:central-hub"')
    expect(tags).toContain('data-verb-tag="asserting" data-node="area:agent-coordination"')
    expect(tags).toContain('researcher / ASSERTING')
    expect(tags).toContain('hub-pulse-ring')
    expect(html(createElement('svg', null, createElement(VerbTagOverlay, { nodes, tags: verbTags(DAY, ids), still: true })))).not.toContain('hub-pulse-ring')
    const orbs = html(createElement('svg', null, createElement(AgentOrbLayer, { nodes, paths: orbPaths(DAY, ids), pulses: linkPulses(DAY, ids) })))
    expect(orbs).toContain('data-orb="researcher"')
    expect(orbs).toContain('data-pulse="area:agent-coordination&gt;project:central-hub"')
    expect(html(createElement('svg', null, createElement(LinkPulse, { from: nodes.get('area:agent-coordination')!, to: nodes.get('project:central-hub')! })))).toContain('hub-dash-flow')
    expect(html(createElement('svg', null, createElement(ContradictionArc, { nodes, arcs: contradictionArcs(DAY, ids) })))).toMatch(/CONFLICT · (<!-- -->)?2/)
    expect(html(createElement('svg', null, createElement(NeighbourSpotlight, { nodes, focus: 'project:central-hub', near: new Set(['area:agent-coordination']), width: 400, height: 300 })))).toContain('data-spotlight="project:central-hub"')
    expect(html(createElement(ActivityStepper, { stage: 'VERIFY' }))).toContain('<li class="now">VERIFY</li>')
    expect(html(createElement(ActivityStepper, { stage: null }))).toContain('data-stage="idle"')
    expect(html(createElement(AgentCursor, { agent: 'researcher', verb: 'reading', target: 'notes/x.md' }))).toContain('data-verb="reading"')
    for (const empty of [createElement(VerbTagOverlay, { nodes, tags: [] }), createElement(AgentOrbLayer, { nodes, paths: [] }), createElement(ContradictionArc, { nodes, arcs: [] }), createElement(NeighbourSpotlight, { nodes, focus: null, near: new Set<string>(), width: 1, height: 1 })]) expect(html(empty)).toBe('')
  })
  it('the evidence waffle and the proof trail', () => {
    const w = html(createElement(EvidenceWaffle, { facts: FACTS, events: DAY }))
    expect(w).toContain('data-waffle-total="6"')
    expect((w.match(/class="xr-cell g-/g) ?? []).length).toBe(6 + 4)
    expect(w).toContain('touched')
    expect(html(createElement(EvidenceWaffle, { facts: [] }))).toContain('data-idle="true"')
    expect(html(createElement(ProofTrailPanel, { fact: FACTS[4], events: DAY }))).toContain('data-proof-verdict="rejected"')
    expect(html(createElement(ProofTrailPanel, { fact: null }))).toContain('Pick a fact to see its proof trail')
  })
  it('the home interactions: milestones, changed overnight, default if no reply, the night shift', () => {
    expect(html(createElement(MilestoneTrack, { counts: { facts: 858, graphs: 16, runs: 4, claims: 3, handoffs: 2, verified: 1 } }))).toContain('Every milestone reached')
    const on = html(createElement(ChangedOvernightDigest, { events: DAY, now: NOW }))
    expect(on).toContain('data-digest="facts"><b>4</b>')
    expect(html(createElement(ChangedOvernightDigest, { events: NONE, now: NOW }))).toContain('Quiet overnight — no new runs or facts since midnight UTC.')
    const ask = html(createElement(DefaultIfNoReplyCard, { asks: escalations(DAY), now: NOW }))
    expect(ask).toContain('data-ask="r-review"')
    expect(ask).toContain(ASK_FALLBACK)
    expect(html(createElement(DefaultIfNoReplyCard, { asks: [], now: NOW }))).toContain('All clear — no pending escalation; asks show their 24h default here.')
    expect(html(createElement(DefaultIfNoReplyCard, { asks: [], now: NOW, known: false }))).not.toContain('All clear')
    const ns = html(createElement(NightShiftGrid, { events: DAY, now: NOW }))
    expect(ns).toContain('data-night-shift="live"')
    expect(ns).toContain('data-slot="failed"'); expect(ns).toContain('data-slot="waiting"'); expect(ns).toContain('hub-shimmer')
    const idle = html(createElement(NightShiftGrid, { events: NONE }))
    expect(idle).toContain('data-night-shift="idle"'); expect((idle.match(/data-slot="idle"/g) ?? []).length).toBe(9); expect(idle).not.toContain('hub-shimmer')
  })
  it('the loop interactions: tree, stamp, escalation bar, verdict sorter, hand-offs, search fan, bundle, pick-ups', () => {
    const live: [unknown, object, string][] = [
      [TerminalAgentTree, { events: DAY }, 'data-leaf="verify" data-active="true"'],
      [VerifiedStamp, { run: RUNS[2], events: DAY.filter((e) => e.runId === 'r-nightly') }, 'data-stamp="VERIFIED"'],
      [EscalationBar, { events: DAY, now: NOW }, 'data-escalation="r-review" data-reason="paused_ask"'],
      [VerdictSorter, { events: DAY }, 'pass@3: 1/1 judges passed at least once'],
      [HandoffFlow, { events: DAY }, 'data-flow="builder&gt;reviewer"'],
      [SearchFanTrace, { events: DAY.filter((e) => e.runId === 'r-research') }, 'data-fan-node="b:search_web#5:r-research"'],
      [EdgeBundledRunGraph, { runs: RUNS }, 'data-thread="r-research"'],
      [TaskPickupStrip, { events: DAY, now: NOW }, 'data-pickup="task_handoff"'],
      [SwarmPlume, { events: DAY }, 'data-dot="contradicting"'],
    ]
    for (const [C, props, want] of live) {
      const h = html(createElement(C as never, props as never))
      expect(h, want).toContain(want)
      expect(h, want).not.toContain('data-idle="true"')
    }
    const idle: [unknown, object][] = [
      [TerminalAgentTree, { events: NONE }], [EscalationBar, { events: NONE }], [VerdictSorter, { events: NONE }], [HandoffFlow, { events: NONE }],
      [SearchFanTrace, { events: NONE }], [EdgeBundledRunGraph, { runs: [] }], [TaskPickupStrip, { events: NONE }], [SwarmPlume, { events: NONE }],
    ]
    for (const [C, props] of idle) expect(html(createElement(C as never, props as never))).toContain('data-idle="true"')
    expect(html(createElement(VerifiedStamp, { run: null, events: NONE }))).toContain('data-stamp="PENDING"')
  })
  it('the agent interactions: at work, one scene per agent, the 20-segment stat sheet, the holo card and fleet', () => {
    const scenes = agentScenes(DAY, ['scout'], NOW)
    const strip = html(createElement(AgentsAtWorkStrip, { scenes }))
    expect(strip).toContain('data-bot="researcher" data-awake="true"')
    expect(strip).not.toContain('data-idle="true"')
    expect(html(createElement(AgentsAtWorkStrip, { scenes: agentScenes(NONE, ['scout'], NOW) }))).toContain('Every agent is asleep')
    const sc = html(createElement(OneScenePerAgent, { scenes, now: NOW }))
    for (const s of ['facts', 'escalation', 'idle', 'run']) expect(sc).toContain(`data-scene="${s}"`)
    expect(html(createElement(OneScenePerAgent, { scenes: [] }))).toContain('data-idle="true"')
    const rows = statSheet({ sectionsDefined: 4, sectionsTotal: 5, fieldsKnown: 30, fieldsTotal: 40, tools: 5, runs: 0, verified: 0 })
    const sheet = html(createElement(StatSheet20, { rows }))
    expect((sheet.match(/<i class="on"/g) ?? []).length).toBe(16 + 10 + 15)
    expect(sheet).toContain('data-stat="Verification rate" data-filled="0" data-known="false"')
    expect(sheet).toContain('no runs yet')
    expect(html(createElement(HoloAgentCard, { scene: scenes[0] }))).toContain(`data-holo="${scenes[0].agent}"`)
    expect(html(createElement(HoloAgentCard, { scene: null }))).toContain('Now: standing by')
    expect(html(createElement(FleetList, { scenes, now: NOW }))).toContain('data-fleet="researcher"')
  })
  it('work, notebook and harness: coordination, notebook reads, the flow atlas', () => {
    const tc = html(createElement(TaskCoordinationStrip, { events: DAY, now: NOW }))
    expect(tc).toContain('data-handoff="planner&gt;researcher"'); expect(tc).toContain('data-claim="t-ontology"')
    expect(html(createElement(TaskCoordinationStrip, { events: NONE }))).toContain('data-idle="true"')
    const nb = html(createElement(NotebookReadActivityCard, { events: DAY, now: NOW }))
    expect(nb).toContain('data-read="00-inbox/00a-animations/animation-catalog.md"')
    expect(html(createElement(NotebookReadActivityCard, { events: NONE }))).toContain('No agent has read a note lately')
    const spokes: AtlasSpoke[] = [
      { id: 'graphs', label: 'Loop graphs', count: 16, detail: 'bundled', filter: 'graphs' }, { id: 'mcp', label: 'MCP tools', count: 29, detail: 'hub-mcp', href: '/connect' },
      { id: 'api', label: 'API operations', count: 86, detail: 'x', filter: 'api' }, { id: 'facts', label: 'Facts graph', count: 858, detail: 'x', href: '/facts' },
      { id: 'notebook', label: 'Notebook', count: null, detail: 'not connected', href: '/notebook' }, { id: 'boxes', label: 'Agent boxes', count: null, detail: 'x', href: '/agents?view=boxes' },
    ]
    const atlas = html(createElement(HarnessFlowAtlas, { spokes, events: DAY, onFilter: () => {} }))
    expect(atlas).toContain('data-spoke="graphs" data-lit="true"'); expect(atlas).toContain('data-panel="facts"'); expect(atlas).toContain('>858<')
    expect(litSpokes(DAY)).toEqual(new Set(['graphs', 'mcp', 'api', 'facts', 'notebook', 'boxes', 'agents']))
    const idle = html(createElement(HarnessFlowAtlas, { spokes, events: NONE }))
    expect(idle).toContain('data-atlas-lit="0"'); expect(idle).not.toContain('data-lit="true"'); expect(idle).toContain('No spoke is lit')
  })
})

describe('the decks each route mounts (spec 0054)', () => {
  const agentStats = { sectionsDefined: 5, sectionsTotal: 5, fieldsKnown: 40, fieldsTotal: 40, tools: 4, budgetLeft: null }
  it('render the recorded day on the server, and an honest idle page with no event', () => {
    const live: [unknown, object][] = [
      [HomeActivityDeck, { initial: DAY, poll: false, now: NOW, facts: 858, graphs: 16 }], [NightShiftDeck, { initial: DAY, poll: false, now: NOW }],
      [RunsActivityDeck, { initial: DAY, poll: false, now: NOW, runs: RUNS }], [RunDetailActivityDeck, { initial: DAY, poll: false, now: NOW, run: RUNS[0] }],
      [AgentsActivityDeck, { initial: DAY, poll: false, now: NOW, agents: ['scout'] }], [AgentDetailDeck, { initial: DAY, poll: false, now: NOW, agent: 'researcher', stats: agentStats, fleet: ['researcher'] }],
      [WorkActivityDeck, { initial: DAY, poll: false, now: NOW }], [NotebookActivityDeck, { initial: DAY, poll: false, now: NOW }],
    ]
    for (const [C, props] of live) expect(html(createElement(C as never, props as never)), String((C as { name?: string }).name)).not.toMatch(/data-events="0"/)
    const runs = html(createElement(RunsActivityDeck, { initial: DAY, poll: false, now: NOW, runs: RUNS }))
    for (const want of ['data-escalations="2"', 'data-tree-branches=', 'data-verdicts="6"', 'data-bundle="4"', 'data-fan=']) expect(runs).toContain(want)
    const idle = html(createElement(RunsActivityDeck, { initial: [], poll: false, now: NOW, runs: [] }))
    expect(idle).toContain('data-events="0"'); expect(idle).toContain('as read · 0 events')
    for (const fake of ['VERIFIED', 'pass@', 'data-lit="true"', 'data-slot="done"']) expect(idle, fake).not.toContain(fake)
    const home = html(createElement(HomeActivityDeck, { initial: [], poll: false, now: NOW, facts: 858, graphs: 16 }))
    expect(home).toContain('Quiet overnight — no new runs or facts since midnight UTC.'); expect(home).toContain('All clear — no pending escalation; asks show their 24h default here.')
    const agent = html(createElement(AgentDetailDeck, { initial: [], poll: true, now: NOW, agent: 'builder', stats: agentStats, fleet: ['builder'] }))
    expect(agent).toContain('no runs yet'); expect(agent).toContain('No run, task, fact or box names this agent yet')
  })
  it('/facts: the living graph draws verb tags, orbs, pulses and contradiction arcs from events, and says so when there are none', () => {
    const live = html(createElement(LivingKnowledgeGraph, { facts: FACTS, query: {}, activity: DAY }))
    expect(live).toContain('data-agents-on-graph=')
    expect(live).toContain('data-verb-tag=')
    expect(live).toContain('data-contradiction="project:central-hub"')
    expect(live).toContain('data-orb="researcher"')
    const idle = html(createElement(LivingKnowledgeGraph, { facts: FACTS.filter((f) => f.source === 'notebook'), query: {} }))
    expect(idle).not.toContain('data-verb-tag='); expect(idle).not.toContain('data-orb='); expect(idle).not.toContain('data-agents-on-graph')
    expect(idle).toContain('No agent touched this graph in the last 24h')
  })
  it('every route is wired: the decks are mounted by the pages and the atlas by /harness', () => {
    const src = (f: string) => readFileSync(f, 'utf8')
    expect(src('src/components/CommandCenter.tsx')).toMatch(/<HomeActivityDeck[\s\S]*<NightShiftDeck|<NightShiftDeck[\s\S]*<HomeActivityDeck/)
    expect(src('src/app/runs/page.tsx')).toContain('<RunsActivityDeck')
    expect(src('src/app/runs/[runId]/page.tsx')).toContain('<RunDetailActivityDeck')
    expect(src('src/app/agents/page.tsx')).toContain('<AgentsActivityDeck')
    expect(src('src/app/agents/[agent]/page.tsx')).toContain('<AgentDetailDeck')
    expect(src('src/app/work/page.tsx')).toContain('<WorkActivityDeck')
    expect(src('src/app/notebook/page.tsx')).toContain('<NotebookActivityDeck')
    expect(src('src/components/HarnessCatalogClient.tsx')).toContain('<HarnessFlowAtlas')
    expect(src('src/components/FactsCockpit.tsx')).toContain('<EvidenceWaffle')
    expect(src('src/components/LivingKnowledgeGraph.tsx')).toMatch(/paintVerbTags[\s\S]*paintAgentOrbs|paintAgentOrbs[\s\S]*paintVerbTags/)
    expect(src('src/components/LivingKnowledgeGraph.tsx')).toContain('paintPedestal(')
  })
  it('makes nothing up: no random numbers, timers or SMIL in the components, and no new dependency', () => {
    for (const f of ['parts.tsx', 'GraphOverlays.tsx', 'canvas.ts', 'Evidence.tsx', 'HomeInteractions.tsx', 'RunInteractions.tsx', 'AgentInteractions.tsx', 'HoloAgentCard.tsx', 'WorkInteractions.tsx', 'HarnessFlowAtlas.tsx', 'decks.tsx']) {
      const s = readFileSync(`src/components/interactions/${f}`, 'utf8')
      expect(s, f).not.toMatch(/Math\.random|setInterval|<animate/)
    }
    expect(readFileSync('src/lib/hub-activity-stream.ts', 'utf8')).not.toMatch(/Date\.now\(\)|Math\.random|fetch\(/)
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
    // Spec 0058 added the box terminal's xterm.js and its fit addon, loaded only in the browser by BoxTerminal.tsx.
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@xterm/addon-fit', '@xterm/xterm', 'lucide-react', 'marked', 'next', 'pg', 'react', 'react-dom', 'yaml'])
  })
})

describe('the shared motion vocabulary (spec 0054, XR-MOTION)', () => {
  const css = readFileSync('src/styles/motion.css', 'utf8')
  const NAMES = ['hub-count-up', 'hub-pulse-ring', 'hub-dash-flow', 'hub-stamp-in', 'hub-fill-bar', 'hub-sweep', 'hub-shimmer', 'hub-orbit-float', 'hub-orb-glide', 'hub-scan-line', 'hub-beacon',
    // Spec 0068: the walking bots' patrol, turned name and step.
    'hub-walk', 'hub-walk-face', 'hub-step',
    // Spec 0071: an open ask's pulsing edge and the agent cursor's glide.
    'hub-ask-pulse', 'hub-cursor-glide',
    // Spec 0072: the task pick-up sprite's hop and the verified stamp's flash before it lands.
    'hub-sprite-hop', 'hub-stamp-flash']
  it('defines the eleven keyframes (and spec 0068\'s three), each with its utility class, and is imported by the root layout', () => {
    for (const n of NAMES) { expect(css, n).toContain(`@keyframes ${n} `); expect(css, n).toMatch(new RegExp(`\\.${n} \\{ [^}]*animation: ${n} `)) }
    expect(readFileSync('src/app/layout.tsx', 'utf8')).toContain("import '@/styles/motion.css'")
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
  it('freezes every keyframe and transition under prefers-reduced-motion and the /profile switch', () => {
    const reduce = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduce).toMatch(/\[class\*="hub-"\], \[class\*="xr-"\], \[class\*="xr-"\] \*[^{]*\{ animation: none !important; transition: none !important; \}/)
    expect(reduce).toMatch(/html\[data-motion="reduced"\] \[class\*="hub-"\][^{]*\{ animation: none !important; transition: none !important; \}/)
    expect(reduce).toContain('.xr-holo-tilt { transform: none !important; }')
    // Every animated rule in the file names a hub- keyframe, so the freeze above covers it.
    for (const m of css.matchAll(/animation: ([a-z-]+) /g)) if (m[1] !== 'none') expect(NAMES, m[1]).toContain(m[1])
  })
})
