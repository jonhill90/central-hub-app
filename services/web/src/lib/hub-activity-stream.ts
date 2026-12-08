// Spec 0054 (XR-STREAM): one typed contract for what the agents are doing, HubActivityEvent, normalized from the Hub's
// real rows: loop.runs and a run's steps and events, loop.work_tasks and loop.work_events, the fact graph (runtime facts
// an agent asserted or verified, and the contradictions among the facts shown), loop.box_executions and box_events.
// Then pure, deterministic projections that turn an event list into what the X-research interaction components draw:
// agent cursors and orbs with a verb, verb tags, link pulses and contradiction arcs on the fact graph, the evidence
// waffle, the proof trail, the night-shift slots, the terminal agent tree, the escalation rows, the verified stamp, the
// verdict sorter, the search fan and its entropy trace, the swarm plume, one scene per agent, the 20-segment stat sheet, the task
// pick-up and hand-off flows, the overnight digest and the milestone track.
//
// Nothing here reads a clock (a caller passes `now`), a file, a database or the network: the server pages and the
// useHubActivityStream hook read the rows and pass them in. An empty input is an empty list; every projection of an
// empty list is its honest idle shape, never a made-up event. Types come from hub.ts only (AGENTS.md rule 5).
import type { Fact, RunEvent, RunStep, RunSummary, TrustGrade } from './hub'
import type { WorkEvent, WorkTask } from './work-board-catalog'
import type { WbBox, WbBoxEvent } from './boxes'

// --- the contract -------------------------------------------------------------------------------------------------------

export const ACTIVITY_KINDS = [
  // loop.runs, loop.run_steps and loop.run_events
  'step_started', 'step_completed', 'verdict_recorded', 'paused_ask', 'escalated', 'run_completed', 'search_fan', 'entropy_sample',
  // loop.work_tasks and loop.work_events
  'task_claimed', 'task_handoff', 'task_moved', 'task_completed',
  // the fact graph: runtime facts and the contradictions among the facts shown
  'fact_read', 'fact_asserted', 'fact_verified', 'fact_contradicted',
  // loop.box_executions and loop.box_events
  'box_started', 'box_command', 'box_stopped',
  // a note an agent read (a runtime fact citing a notebook note, or a run event that names one) and agent-to-agent work
  'notebook_read', 'agent_coordination',
] as const
export type ActivityKind = (typeof ACTIVITY_KINDS)[number]

export const ACTIVITY_VERBS = ['reading', 'asserting', 'verifying', 'contradicting', 'claiming', 'handing off', 'coordinating', 'searching', 'escalating', 'running', 'judging', 'delivering'] as const
export type ActivityVerb = (typeof ACTIVITY_VERBS)[number]

export const VERB_OF: Record<ActivityKind, ActivityVerb> = {
  step_started: 'running', step_completed: 'running', verdict_recorded: 'judging', paused_ask: 'escalating', escalated: 'escalating',
  run_completed: 'delivering', search_fan: 'searching', entropy_sample: 'searching',
  task_claimed: 'claiming', task_handoff: 'handing off', task_moved: 'coordinating', task_completed: 'delivering',
  fact_read: 'reading', fact_asserted: 'asserting', fact_verified: 'verifying', fact_contradicted: 'contradicting',
  box_started: 'running', box_command: 'running', box_stopped: 'delivering',
  notebook_read: 'reading', agent_coordination: 'coordinating',
}

export type ActivitySource = 'loop.runs' | 'loop.run_steps' | 'loop.run_events' | 'loop.work_tasks' | 'loop.work_events' | 'loop.runtime_facts' | 'facts' | 'loop.box_executions' | 'loop.box_events'

export interface HubActivityEvent {
  /** Stable across reads of the same row, so a merge keeps each event once. */
  id: string
  kind: ActivityKind; verb: ActivityVerb
  /** When it happened, as the row stored it (ISO 8601). */
  at: string
  source: ActivitySource
  /** Who acted: an agent id, a person, or the loop graph that ran. */
  agent: string
  /** The other agent in a hand-off or coordination, else null. */
  peer: string | null
  /** What was acted on: a fact-graph node id, a task id, a run id, a box id or a note path. */
  target: string | null
  runId: string | null; taskId: string | null; nodeId: string | null; factId: string | null; stepIndex: number | null
  verdict: string | null; status: string | null
  /** A measured number the event carries (tokens of a step, a pass count), else null. */
  value: number | null
  sha256: string | null
  /** One plain sentence: what happened. */
  label: string
  href: string | null
  /** Spec 0074 (XR-H15): the USD a step reported (loop.steps.cost_usd); left out when it reported none. */
  cost?: number
  /** Spec 0074 (XR-H39): a forked run's source run and the last step it copied (spec 0056); left out for any other. */
  forkOf?: { run: string; step: number }
  /** Spec 0074 (XR-H45, XR-H47): a box event's line kind: a line typed in its terminal, or its lifecycle. */
  line?: 'terminal' | 'lifecycle'
}

type Draft = Pick<HubActivityEvent, 'id' | 'kind' | 'at' | 'source' | 'agent' | 'label'> & Partial<Omit<HubActivityEvent, 'verb'>>
const ev = (d: Draft): HubActivityEvent => ({
  peer: null, target: null, runId: null, taskId: null, nodeId: null, factId: null, stepIndex: null, verdict: null, status: null, value: null, sha256: null, href: null,
  ...d, verb: VERB_OF[d.kind],
})

export const ACTIVITY_MAX = 300
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const ms = (t: string) => Date.parse(t)
const runHref = (id: string) => `/runs/${encodeURIComponent(id)}`
const taskHref = (id: string) => `/work?task=${encodeURIComponent(id)}`
const factHref = (node: string) => `/facts?${new URLSearchParams({ view: 'graph', focus: node })}`

// --- normalizers: real rows -> events ------------------------------------------------------------------------------------

export interface RunDetailRows { run: RunSummary; steps: readonly RunStep[]; events: readonly RunEvent[] }
export interface ContradictionRows { subject: string; predicate: string; objects?: readonly string[]; facts: readonly Pick<Fact, 'fact_id' | 'subject_id' | 'object_value' | 'recorded_at'>[] }
export interface BoxEventRows { box: Pick<WbBox, 'box_id' | 'agent_id' | 'run_id'>; events: readonly WbBoxEvent[] }
export interface ActivityInput {
  runs?: readonly RunSummary[] | null
  details?: readonly RunDetailRows[] | null
  tasks?: readonly WorkTask[] | null
  workEvents?: readonly WorkEvent[] | null
  facts?: readonly Fact[] | null
  contradictions?: readonly ContradictionRows[] | null
  boxes?: readonly WbBox[] | null
  boxEvents?: readonly BoxEventRows[] | null
}

/** A run as it stands: running at a node, paused on an ask, or ended. */
export function fromRuns(runs: readonly RunSummary[]): HubActivityEvent[] {
  return runs.map((r) => {
    const base = { source: 'loop.runs' as const, agent: r.graph_id, target: r.run_id, runId: r.run_id, nodeId: r.final_node, status: r.status, href: runHref(r.run_id), value: r.total_tokens_out,
      ...(r.forked_from ? { forkOf: { run: r.forked_from.run_id, step: r.forked_from.step } } : {}) }
    if (r.status === 'RUNNING') return ev({ ...base, id: `run:${r.run_id}:running`, kind: 'step_started', at: r.updated_at, label: `${r.graph_id} is running${r.final_node ? ` at ${r.final_node}` : ''}` })
    if (r.status === 'PAUSED_ASK') return ev({ ...base, id: `run:${r.run_id}:ask`, kind: 'paused_ask', at: r.updated_at, label: `${r.graph_id} paused on a question${r.final_node ? ` at ${r.final_node}` : ''}` })
    if (r.status === 'UNKNOWN') return ev({ ...base, id: `run:${r.run_id}:unknown`, kind: 'escalated', at: r.updated_at, label: `${r.graph_id} is in an unknown state` })
    return ev({ ...base, id: `run:${r.run_id}:end`, kind: 'run_completed', at: r.finished_at ?? r.updated_at, sha256: r.receipt_sha256,
      label: `${r.graph_id} ended ${r.status}${r.receipt_sha256 ? ' with a receipt' : ''}` })
  })
}

/** A step node that searches, explores or retrieves: drawn as a branch of the search fan. Spec 0072 (XR-H49): and one
 *  that gathers sources (deep-research-verify-loop's and research-synthesize-loop's `gather`). */
export const SEARCH_NODE = /search|explor|retriev|research|scout|fan|lookup|crawl|rag|gather/i
/** A step node that judges: its verdicts go to the verdict sorter. */
export const JUDGE_NODE = /judge|review|verif|eval|grade|panel|check|test|gate|critic/i
const RUN_EVENT_KIND: Record<string, ActivityKind> = {
  created: 'step_started', resumed: 'step_started', finished: 'run_completed', ask: 'paused_ask', answer: 'agent_coordination', steer: 'agent_coordination',
  collision_override: 'escalated', reclaim_freed: 'agent_coordination', agent_message: 'agent_coordination',
}
const RUN_EVENT_TEXT: Record<string, string> = {
  created: 'started', resumed: 'resumed', finished: 'finished', ask: 'asked a person a question', answer: 'got its answer from a person', steer: 'was steered by a person',
  collision_override: 'overrode a lease collision', reclaim_freed: 'had its lease freed for another worker',
  agent_message: 'exchanged a message with another run',
}
/** Spec 0057: an agent_message event in a line of the run page's event table. */
export function messageText(m: NonNullable<RunEvent['message']>): string {
  const peer = m.direction === 'out' ? `to run ${m.to_run_id}` : `from run ${m.from_run_id}`
  const who = [m.from_agent, m.to_agent].some(Boolean) ? ` (${m.from_agent ?? '?'} → ${m.to_agent ?? '?'})` : ''
  return `${m.direction === 'ack' ? 'acknowledged' : m.direction === 'out' ? 'sent' : 'received'} ${m.message_type ?? 'message'} ${peer} on ${m.channel}${who}`
}

/** Spec 0057: who said what to whom, for an agent_message event: the sending agent (or run) to the receiving one. */
function messageLine(graph: string, m: NonNullable<RunEvent['message']>): { agent: string; peer: string; label: string } {
  const from = m.from_agent ?? `run ${m.from_run_id}`, to = m.to_agent ?? `run ${m.to_run_id}`
  const what = `${m.message_type ?? 'message'} on ${m.channel}${m.summary ? `: ${m.summary.slice(0, 80)}` : ''}`
  if (m.direction === 'ack') return { agent: to, peer: from, label: `${graph} acknowledged a message from run ${m.from_run_id} on ${m.channel}` }
  if (m.direction === 'out') return { agent: from, peer: to, label: `${graph} sent a ${what} to run ${m.to_run_id}` }
  return { agent: from, peer: to, label: `${graph} received a ${what} from run ${m.from_run_id}` }
}

/** One run's steps and events: each step settled (and its verdict), each event the engine recorded. A step at a search
 *  node is a branch of the search fan, and every step is a sample of the trace (its output tokens). A run event whose
 *  kind is itself an activity kind (a future `notebook_read`, `search_fan`) passes through as it is. */
export function fromRunDetail(d: RunDetailRows): HubActivityEvent[] {
  const { run } = d
  const out: HubActivityEvent[] = []
  for (const s of d.steps) {
    const base = { source: 'loop.run_steps' as const, agent: run.graph_id, target: s.node_id, runId: run.run_id, nodeId: s.node_id, stepIndex: s.step_index, status: s.status, verdict: s.verdict, sha256: s.receipt_sha256, value: s.tokens_out, href: runHref(run.run_id), at: s.created_at,
      ...(s.cost_usd !== undefined && Number.isFinite(Number(s.cost_usd)) ? { cost: Number(s.cost_usd) } : {}) }
    const key = `step:${run.run_id}:${s.step_index}:${s.node_id}:${s.round_num}`
    out.push(ev({ ...base, id: key, kind: 'step_completed', label: `${s.node_id} settled ${s.status}${s.verdict ? ` · ${s.verdict}` : ''}` }))
    if (s.verdict) out.push(ev({ ...base, id: `${key}:verdict`, kind: s.verdict === 'ESCALATE' ? 'escalated' : 'verdict_recorded', label: `${s.node_id} recorded ${s.verdict}` }))
    if (SEARCH_NODE.test(s.node_id)) out.push(ev({ ...base, id: `${key}:fan`, kind: 'search_fan', label: `${s.node_id} opened a search branch` }))
    out.push(ev({ ...base, id: `${key}:sample`, kind: 'entropy_sample', label: `${s.node_id}: ${s.tokens_out} tokens out` }))
  }
  d.events.forEach((e, i) => {
    const kind = (ACTIVITY_KINDS as readonly string[]).includes(e.kind) ? (e.kind as ActivityKind) : RUN_EVENT_KIND[e.kind]
    if (!kind) return
    const person = e.kind === 'answer' || e.kind === 'steer'
    if (e.kind === 'agent_message' && e.message) {
      const m = messageLine(run.graph_id, e.message)
      out.push(ev({ id: `rev:${run.run_id}:${e.created_at}:${e.kind}:${e.message.message_id}:${e.message.direction}:${i}`, kind, at: e.created_at, source: 'loop.run_events',
        agent: m.agent, peer: m.peer, target: e.message.direction === 'out' ? e.message.to_run_id : e.message.from_run_id, runId: run.run_id, nodeId: e.node_id,
        stepIndex: e.step_index, status: run.status, href: runHref(run.run_id), label: m.label }))
      return
    }
    out.push(ev({ id: `rev:${run.run_id}:${e.created_at}:${e.kind}:${e.step_index ?? ''}:${i}`, kind, at: e.created_at, source: 'loop.run_events', agent: person ? 'owner' : run.graph_id,
      peer: person ? run.graph_id : null, target: e.node_id ?? run.run_id, runId: run.run_id, nodeId: e.node_id, stepIndex: e.step_index, status: run.status, href: runHref(run.run_id),
      label: `${run.graph_id} ${RUN_EVENT_TEXT[e.kind] ?? e.kind.replaceAll('_', ' ')}${e.node_id ? ` at ${e.node_id}` : ''}` }))
  })
  return out
}

const STATUS_FIELD = /^(?:from|to|status|from_status|to_status)$/
/** The /work board: a claim on a task, a hand-off between agents, a task moving column, a task done, a comment or a
 *  linked run between two agents. */
export function fromWork(tasks: readonly WorkTask[], events: readonly WorkEvent[]): HubActivityEvent[] {
  const out: HubActivityEvent[] = []
  const byId = new Map(tasks.map((t) => [t.id, t]))
  for (const t of tasks) {
    if (t.claimed_by && t.claimed_at) out.push(ev({ id: `claim:${t.id}:${t.claimed_at}`, kind: 'task_claimed', at: t.claimed_at, source: 'loop.work_tasks', agent: t.claimed_by,
      peer: t.assignee_agent_id && t.assignee_agent_id !== t.claimed_by ? t.assignee_agent_id : null, target: t.id, taskId: t.id, runId: t.run_id, status: t.status,
      href: taskHref(t.id), label: `${t.claimed_by} claimed ${t.title.slice(0, 80)}` }))
    if (t.status === 'done') out.push(ev({ id: `done:${t.id}:${t.updated_at}`, kind: 'task_completed', at: t.updated_at, source: 'loop.work_tasks', agent: t.claimed_by ?? t.assignee_agent_id ?? t.created_by,
      target: t.id, taskId: t.id, runId: t.run_id, status: t.status, href: taskHref(t.id), label: `${t.title.slice(0, 80)} is done` }))
  }
  for (const e of events) {
    const t = byId.get(e.task_id)
    const title = t ? t.title.slice(0, 80) : e.task_id
    const base = { id: `wev:${e.task_id}:${e.seq}`, at: e.created_at, source: 'loop.work_events' as const, target: e.task_id, taskId: e.task_id, runId: t?.run_id ?? null, href: taskHref(e.task_id) }
    if (e.kind === 'handoff') out.push(ev({ ...base, kind: 'task_handoff', agent: e.from_agent ?? e.actor, peer: e.to_agent, label: `${e.from_agent ?? e.actor} handed ${title} to ${e.to_agent ?? 'someone'}` }))
    else if (e.kind === 'claimed') out.push(ev({ ...base, kind: 'task_claimed', agent: e.to_agent ?? e.actor, label: `${e.to_agent ?? e.actor} claimed ${title}` }))
    else if (e.kind === 'status_changed') {
      const to = Object.entries(e.meta ?? {}).filter(([k]) => STATUS_FIELD.test(k) && /to|status/.test(k)).map(([, v]) => String(v))[0] ?? null
      out.push(ev({ ...base, kind: to === 'done' ? 'task_completed' : 'task_moved', agent: e.actor, status: to, label: `${e.actor} moved ${title}${to ? ` to ${to.replaceAll('_', ' ')}` : ''}` }))
    } else if (e.kind === 'comment' && e.to_agent && e.to_agent !== e.actor) out.push(ev({ ...base, kind: 'agent_coordination', agent: e.actor, peer: e.to_agent, label: `${e.actor} wrote to ${e.to_agent} on ${title}` }))
    else if (e.kind === 'run_linked') out.push(ev({ ...base, kind: 'agent_coordination', agent: e.actor, peer: t?.run_id ?? null, label: `${e.actor} linked a loop run to ${title}` }))
  }
  return out
}

const ASSERTED_BY = /asserted by (\S{1,128})$/
const VERIFYING = new Set(['run_receipt', 'test_output', 'probe', 'receipt'])
const NOTE_REF = /(?:^|\/)[^/\s]+\.md(?:#.*)?$/
/** The fact graph: a runtime fact is an agent asserting it (the evidence notes name the agent), verifying it when the
 *  evidence is a receipt, test output or probe, and reading a note when the evidence cites a notebook note. The
 *  notebook's own loaded facts carry no agent, so they are not activity. */
export function fromFacts(facts: readonly Fact[]): HubActivityEvent[] {
  const out: HubActivityEvent[] = []
  for (const f of facts) {
    if (f.source !== 'runtime') continue
    const agent = ASSERTED_BY.exec(f.evidence.notes ?? '')?.[1] ?? null
    if (!agent) continue
    const base = { source: 'loop.runtime_facts' as const, agent, target: f.subject_id, nodeId: f.subject_id, factId: f.fact_id, sha256: f.evidence.content_sha256, href: factHref(f.subject_id) }
    if (f.evidence.source_kind === 'notebook' || NOTE_REF.test(f.evidence.source_ref)) {
      out.push(ev({ ...base, id: `nbread:${f.fact_id}`, kind: 'notebook_read', at: f.evidence.observed_at, target: f.evidence.source_ref, label: `${agent} read ${f.evidence.source_ref}` }))
    }
    out.push(ev({ ...base, id: `assert:${f.fact_id}`, kind: 'fact_asserted', at: f.recorded_at, peer: /^[^\s:]+:[^\s]+$/.test(f.object_value) ? f.object_value : null,
      label: `${agent} asserted ${f.subject_id} ${f.predicate} = ${f.object_value.slice(0, 60)}` }))
    if (VERIFYING.has(f.evidence.source_kind) && f.superseded_at === null) {
      out.push(ev({ ...base, id: `verify:${f.fact_id}`, kind: 'fact_verified', at: f.evidence.observed_at, label: `${agent} verified ${f.subject_id} ${f.predicate} by ${f.evidence.source_kind.replaceAll('_', ' ')}` }))
    }
  }
  return out
}

/** Two facts that disagree on a single-valued predicate (kg.ts's contradictions): one event, at the newer fact. */
export function fromContradictions(rows: readonly ContradictionRows[]): HubActivityEvent[] {
  return rows.flatMap((c) => {
    if (c.facts.length < 2) return []
    const newest = [...c.facts].sort((a, b) => cmp(b.recorded_at, a.recorded_at))[0]
    const others = [...new Set(c.facts.map((f) => f.object_value))]
    return [ev({ id: `contra:${c.subject}:${c.predicate}`, kind: 'fact_contradicted', at: newest.recorded_at, source: 'facts', agent: 'fact graph', target: c.subject, nodeId: c.subject,
      factId: newest.fact_id, peer: others.find((o) => o !== newest.object_value) ?? null, value: c.facts.length, href: factHref(c.subject),
      label: `${c.subject} ${c.predicate} has ${others.length} values: ${others.slice(0, 3).map((o) => o.slice(0, 40)).join(' vs ')}` })]
  })
}

const BOX_END = new Set(['succeeded', 'failed', 'stopped'])
/** loop.box_executions and box_events: a box launched, the commands it ran, and how it ended. */
export function fromBoxes(boxes: readonly WbBox[], boxEvents: readonly BoxEventRows[] = []): HubActivityEvent[] {
  const out: HubActivityEvent[] = []
  for (const b of boxes) {
    const base = { source: 'loop.box_executions' as const, agent: b.agent_id, target: b.box_id, runId: b.run_id, status: b.status, href: `/agents?agent=${encodeURIComponent(b.agent_id)}&tab=box` }
    out.push(ev({ ...base, id: `box:${b.box_id}:start`, kind: 'box_started', at: b.started_at ?? b.created_at, label: `${b.agent_id} ${b.dry_run ? 'dry-ran' : 'launched'} a box on ${b.target}` }))
    if (BOX_END.has(b.status)) out.push(ev({ ...base, id: `box:${b.box_id}:end`, kind: 'box_stopped', at: b.finished_at ?? b.updated_at, value: b.exit_code, label: `${b.agent_id}'s box ${b.status}${b.exit_code !== null ? ` (exit ${b.exit_code})` : ''}` }))
  }
  for (const { box, events } of boxEvents) {
    for (const e of events) {
      if (e.kind !== 'terminal' && e.kind !== 'lifecycle') continue
      out.push(ev({ id: `boxev:${box.box_id}:${e.seq}`, kind: 'box_command', at: e.created_at, source: 'loop.box_events', agent: box.agent_id, target: box.box_id, runId: box.run_id, line: e.kind,
        label: `${box.agent_id}: ${e.line.slice(0, 100)}`, href: `/agents?agent=${encodeURIComponent(box.agent_id)}&tab=box` }))
    }
  }
  return out
}

/** Every source, normalized, each event once (by id), newest first, at most `max`. */
export function normalizeActivity(input: ActivityInput, max = ACTIVITY_MAX): HubActivityEvent[] {
  const all = [
    ...fromRuns(input.runs ?? []),
    ...(input.details ?? []).flatMap(fromRunDetail),
    ...fromWork(input.tasks ?? [], input.workEvents ?? []),
    ...fromFacts(input.facts ?? []),
    ...fromContradictions(input.contradictions ?? []),
    ...fromBoxes(input.boxes ?? [], input.boxEvents ?? []),
  ]
  return mergeActivity([], all, max)
}

/** Two reads of the stream merged: each id once (the newer read wins), newest first, at most `max`. */
export function mergeActivity(prev: readonly HubActivityEvent[], next: readonly HubActivityEvent[], max = ACTIVITY_MAX): HubActivityEvent[] {
  const byId = new Map<string, HubActivityEvent>()
  for (const e of prev) byId.set(e.id, e)
  for (const e of next) byId.set(e.id, e)
  return [...byId.values()].sort((a, b) => cmp(b.at, a.at) || cmp(a.id, b.id)).slice(0, max)
}

/** The events of a time window before `now` (null keeps every one). */
export function withinHours(events: readonly HubActivityEvent[], hours: number, now: number | null): HubActivityEvent[] {
  if (now === null) return [...events]
  return events.filter((e) => { const t = ms(e.at); return Number.isNaN(t) || now - t <= hours * 3_600_000 })
}

// --- projections: events -> what each component draws ------------------------------------------------------------------

export interface AgentCursor { agent: string; verb: ActivityVerb; kind: ActivityKind; target: string | null; at: string; label: string; href: string | null; count: number }
/** Each agent's newest event and how many it has: the agents-at-work strip, the cursors and the orbs. */
export function agentCursors(events: readonly HubActivityEvent[], max = 12): AgentCursor[] {
  const m = new Map<string, AgentCursor>()
  for (const e of events) {
    const c = m.get(e.agent)
    if (!c) m.set(e.agent, { agent: e.agent, verb: e.verb, kind: e.kind, target: e.target, at: e.at, label: e.label, href: e.href, count: 1 })
    else { c.count++; if (cmp(e.at, c.at) > 0) Object.assign(c, { verb: e.verb, kind: e.kind, target: e.target, at: e.at, label: e.label, href: e.href }) }
  }
  return [...m.values()].sort((a, b) => cmp(b.at, a.at) || cmp(a.agent, b.agent)).slice(0, max)
}

const FACT_KINDS = new Set<ActivityKind>(['fact_read', 'fact_asserted', 'fact_verified', 'fact_contradicted', 'notebook_read'])
export interface VerbTag { node: string; verb: ActivityVerb; kind: ActivityKind; agent: string; at: string; label: string }
/** 1436: the newest verb on each fact-graph node an event names, at most `max` nodes (newest first). A run's node
 *  (`loop-run:<id>`, `run:<id>`) is tagged by its run's events too. */
export function verbTags(events: readonly HubActivityEvent[], nodeIds: ReadonlySet<string> | null = null, max = 24): VerbTag[] {
  const tags = new Map<string, VerbTag>()
  const put = (node: string | null, e: HubActivityEvent) => {
    if (!node || tags.has(node) || (nodeIds && !nodeIds.has(node))) return
    tags.set(node, { node, verb: e.verb, kind: e.kind, agent: e.agent, at: e.at, label: e.label })
  }
  for (const e of [...events].sort((a, b) => cmp(b.at, a.at))) {
    if (FACT_KINDS.has(e.kind)) put(e.nodeId ?? e.target, e)
    if (e.runId) { put(`loop-run:${e.runId}`, e); put(`run:${e.runId}`, e) }
    if (tags.size >= max) break
  }
  return [...tags.values()]
}

export interface OrbPath { agent: string; nodes: string[]; verb: ActivityVerb; at: string }
/** 1438: each agent's route through the fact graph, oldest stop first (consecutive repeats once), only over drawn nodes. */
export function orbPaths(events: readonly HubActivityEvent[], nodeIds: ReadonlySet<string>, maxStops = 6): OrbPath[] {
  const by = new Map<string, HubActivityEvent[]>()
  for (const e of events) {
    const n = e.nodeId ?? e.target
    const ids = [n, e.runId ? `loop-run:${e.runId}` : null, e.runId ? `run:${e.runId}` : null].filter((x): x is string => !!x && nodeIds.has(x))
    if (!ids.length) continue
    by.set(e.agent, [...(by.get(e.agent) ?? []), { ...e, target: ids[0] }])
  }
  return [...by.entries()].map(([agent, list]) => {
    const sorted = list.sort((a, b) => cmp(a.at, b.at))
    const nodes: string[] = []
    for (const e of sorted) if (nodes[nodes.length - 1] !== e.target) nodes.push(e.target!)
    const last = sorted[sorted.length - 1]
    return { agent, nodes: nodes.slice(-maxStops), verb: last.verb, at: last.at }
  }).sort((a, b) => cmp(b.at, a.at) || cmp(a.agent, b.agent))
}

export interface LinkPulse { from: string; to: string; agent: string; verb: ActivityVerb }
/** 759: a pulse along each hop an agent made between two drawn nodes, and along each fact an agent asserted between two
 *  entities. */
export function linkPulses(events: readonly HubActivityEvent[], nodeIds: ReadonlySet<string>, max = 24): LinkPulse[] {
  const out: LinkPulse[] = []
  const seen = new Set<string>()
  const add = (from: string, to: string, e: Pick<HubActivityEvent, 'agent' | 'verb'>) => {
    const k = `${from}\u0000${to}`
    if (from === to || seen.has(k) || !nodeIds.has(from) || !nodeIds.has(to)) return
    seen.add(k); out.push({ from, to, agent: e.agent, verb: e.verb })
  }
  for (const p of orbPaths(events, nodeIds)) for (let i = 1; i < p.nodes.length; i++) add(p.nodes[i - 1], p.nodes[i], p)
  for (const e of events) if (e.kind === 'fact_asserted' && e.nodeId && e.peer) add(e.nodeId, e.peer, e)
  return out.slice(0, max)
}

export interface ContradictionArc { node: string; label: string; values: number; at: string }
/** 1046: each contradicted node, to draw a red dashed arc on it and say what disagrees. */
export function contradictionArcs(events: readonly HubActivityEvent[], nodeIds: ReadonlySet<string> | null = null): ContradictionArc[] {
  return events.filter((e) => e.kind === 'fact_contradicted' && e.nodeId && (!nodeIds || nodeIds.has(e.nodeId)))
    .map((e) => ({ node: e.nodeId!, label: e.label, values: e.value ?? 2, at: e.at }))
}

export const STEPPER = ['TRIGGER', 'ACT', 'VERIFY', 'REPORT'] as const
export type StepperStage = (typeof STEPPER)[number]
/** The TRIGGER -> ACT -> VERIFY -> REPORT stage an agent's newest event puts it at. */
export function stepperStage(kind: ActivityKind): StepperStage {
  if (kind === 'step_started' || kind === 'task_claimed' || kind === 'box_started' || kind === 'paused_ask') return 'TRIGGER'
  if (kind === 'fact_verified' || kind === 'verdict_recorded' || kind === 'fact_contradicted' || kind === 'escalated') return 'VERIFY'
  if (kind === 'run_completed' || kind === 'task_completed' || kind === 'box_stopped' || kind === 'task_handoff') return 'REPORT'
  return 'ACT'
}

// --- 1440 evidence-grade waffle and 1439 proof trail --------------------------------------------------------------------

export const GRADE_ORDER: readonly TrustGrade[] = ['measured_live', 'sourced', 'inferred', 'not_tested']
export interface WaffleCell { id: string; grade: TrustGrade; superseded: boolean; touched: boolean; title: string }
export interface Waffle { total: number; shown: number; counts: Record<TrustGrade, number>; cells: WaffleCell[] }
/** One cell per fact, grouped by grade (best first), at most `max` cells; the counts are every fact's. A fact an agent
 *  touched (an event names it) is marked. */
export function evidenceWaffle(facts: readonly Pick<Fact, 'fact_id' | 'trust_grade' | 'superseded_at' | 'subject_id' | 'predicate' | 'object_value'>[], events: readonly HubActivityEvent[] = [], max = 1000): Waffle {
  const counts = { measured_live: 0, sourced: 0, inferred: 0, not_tested: 0 } as Record<TrustGrade, number>
  for (const f of facts) counts[f.trust_grade]++
  const touched = new Set(events.flatMap((e) => [e.factId, e.nodeId].filter((x): x is string => !!x)))
  const sorted = [...facts].sort((a, b) => GRADE_ORDER.indexOf(a.trust_grade) - GRADE_ORDER.indexOf(b.trust_grade) || cmp(a.fact_id, b.fact_id))
  const cells = sorted.slice(0, max).map((f) => ({ id: f.fact_id, grade: f.trust_grade, superseded: f.superseded_at !== null, touched: touched.has(f.fact_id) || touched.has(f.subject_id),
    title: `${f.subject_id} ${f.predicate} = ${f.object_value.slice(0, 80)} · ${f.trust_grade}${f.superseded_at ? ' · superseded' : ''}` }))
  return { total: facts.length, shown: cells.length, counts, cells }
}

export type TrailState = 'lit' | 'ok' | 'bad' | 'wait'
export interface TrailStep { key: 'source' | 'evidence' | 'fact' | 'verification'; label: string; value: string; detail: string | null; state: TrailState }
/** 1439: source -> evidence -> fact -> verification for one fact. The last step is certified when an event verified the
 *  fact or its grade is measured_live, rejected when it was contradicted or superseded, else waiting. */
export function proofTrailSteps(f: Fact, events: readonly HubActivityEvent[] = []): { steps: TrailStep[]; verdict: 'certified' | 'rejected' | 'unverified' } {
  const mine = events.filter((e) => e.factId === f.fact_id || e.nodeId === f.subject_id)
  const verified = mine.find((e) => e.kind === 'fact_verified')
  const contra = mine.find((e) => e.kind === 'fact_contradicted')
  const verdict = contra || f.superseded_at ? 'rejected' : verified || f.trust_grade === 'measured_live' ? 'certified' : 'unverified'
  const e = f.evidence
  return {
    verdict,
    steps: [
      { key: 'source', label: 'Source', value: `${e.source_kind}: ${e.source_ref}`, detail: f.source === 'runtime' ? 'loop-engine runtime fact' : 'the notebook\'s fact graph', state: 'lit' },
      { key: 'evidence', label: 'Evidence', value: e.content_sha256 ? `sha256 ${e.content_sha256.slice(0, 12)}` : 'no content hash', detail: `observed ${e.observed_at.replace('T', ' ').replace('Z', ' UTC')}${e.notes ? ` · ${e.notes.slice(0, 120)}` : ''}`, state: 'lit' },
      { key: 'fact', label: 'Fact', value: `${f.subject_id} ${f.predicate} = ${f.object_value.slice(0, 120)}`, detail: `graded ${f.trust_grade}`, state: 'lit' },
      { key: 'verification', label: verdict === 'certified' ? 'Certified' : verdict === 'rejected' ? 'Rejected' : 'Verification', state: verdict === 'certified' ? 'ok' : verdict === 'rejected' ? 'bad' : 'wait',
        value: verified ? verified.label : contra ? contra.label : f.superseded_at ? `superseded${f.superseded_by ? ` by ${f.superseded_by}` : ''}` : f.trust_grade === 'measured_live' ? 'measured live' : 'no agent has verified it yet',
        detail: verified ? verified.at.replace('T', ' ').replace('Z', ' UTC') : null },
    ],
  }
}

// --- 1443 night-shift grid ----------------------------------------------------------------------------------------------

export type SlotState = 'done' | 'active' | 'waiting' | 'failed' | 'idle'
export interface NightSlot { id: string; label: string; detail: string; state: SlotState; progress: number; href: string | null; at: string | null }
export interface NightShift { slots: NightSlot[]; done: number; taken: number; size: number; active: number }
const SLOT_OF: Partial<Record<ActivityKind, SlotState>> = {
  step_started: 'active', step_completed: 'active', search_fan: 'active', entropy_sample: 'active', verdict_recorded: 'active', box_started: 'active', box_command: 'active',
  task_claimed: 'active', task_moved: 'active', task_handoff: 'active', agent_coordination: 'active', paused_ask: 'waiting', escalated: 'waiting',
  run_completed: 'done', task_completed: 'done', box_stopped: 'done',
}
/** One tile per job (a run, a task or a box), its state from its newest event, newest jobs first, padded with idle
 *  tiles to `size` (3x3 by default). A run that ended FAILED or ABORTED is a failed tile. */
export function nightShift(events: readonly HubActivityEvent[], size = 9): NightShift {
  const jobs = new Map<string, { e: HubActivityEvent; steps: number; first: string }>()
  for (const e of [...events].sort((a, b) => cmp(a.at, b.at))) {
    const id = e.runId ? `run:${e.runId}` : e.taskId ? `task:${e.taskId}` : e.kind.startsWith('box_') && e.target ? `box:${e.target}` : null
    if (!id || !SLOT_OF[e.kind]) continue
    const j = jobs.get(id)
    jobs.set(id, { e, steps: (j?.steps ?? 0) + (e.kind === 'step_completed' ? 1 : 0), first: j?.first ?? e.at })
  }
  // A run's status as loop.runs has it decides its tile; its steps only say how far along it is.
  const runState = new Map(events.filter((e) => e.source === 'loop.runs' && e.runId).map((e) => [`run:${e.runId}`, e.status]))
  const RUN_SLOT: Record<string, SlotState> = { RUNNING: 'active', PAUSED_ASK: 'waiting', DELIVERED: 'done', FAILED: 'failed', ABORTED: 'failed', UNKNOWN: 'waiting', WAITING_CHILDREN: 'waiting' }
  const slots: NightSlot[] = [...jobs.entries()].sort((a, b) => cmp(b[1].e.at, a[1].e.at)).slice(0, size).map(([id, { e, steps }]) => {
    let state = RUN_SLOT[runState.get(id) ?? ''] ?? SLOT_OF[e.kind]!
    if (e.kind === 'run_completed' && (e.status === 'FAILED' || e.status === 'ABORTED')) state = 'failed'
    if (e.kind === 'box_stopped' && e.status === 'failed') state = 'failed'
    const progress = state === 'done' || state === 'failed' ? 1 : state === 'waiting' ? 0.66 : Math.min(0.9, 0.2 + steps * 0.12)
    const label = id.startsWith('run:') ? e.agent : id.startsWith('box:') ? `box · ${e.agent}` : (e.taskId ?? e.agent)
    return { id, label, detail: e.label, state, progress, href: e.href, at: e.at }
  })
  const taken = slots.length
  while (slots.length < size) slots.push({ id: `idle:${slots.length}`, label: 'free slot', detail: 'no job here yet', state: 'idle', progress: 0, href: null, at: null })
  return { slots, size, taken, done: slots.filter((s) => s.state === 'done').length, active: slots.filter((s) => s.state === 'active' || s.state === 'waiting').length }
}

/** Spec 0072 (XR-H27): the tiles the task pick-up sprite hops across, in the order their jobs were picked up (oldest
 *  first, each tile's newest event deciding when), so it lands last on the newest job. Free tiles are never a stop. */
export function pickupHops(ns: NightShift): number[] {
  return ns.slots.map((s, i) => ({ i, at: s.at })).filter((x): x is { i: number; at: string } => x.at !== null)
    .sort((a, b) => cmp(a.at, b.at) || a.i - b.i).map((x) => x.i)
}

// --- 1444 terminal agent tree -------------------------------------------------------------------------------------------

export interface TreeLeaf { node: string; status: 'running' | 'done' | 'waiting' | string; verdict: string | null; rounds: number; at: string; active: boolean }
export interface TreeBranch { id: string; agent: string; runId: string | null; status: string | null; href: string | null; leaves: TreeLeaf[]; active: boolean
  /** Spec 0074 (XR-H39): the run this branch's run was forked from, and the last step it copied. */
  forkOf?: { run: string; step: number } }
/** The runs (and boxes and task owners) as branches, each with the steps it settled as leaves; the newest leaf of a run
 *  still going is the active one the travelling dot runs to. Spec 0074: forked runs come right after the active ones. */
export function agentTree(events: readonly HubActivityEvent[], maxBranches = 8, maxLeaves = 8): TreeBranch[] {
  const branches = new Map<string, TreeBranch & { leafMap: Map<string, TreeLeaf> }>()
  for (const e of [...events].sort((a, b) => cmp(a.at, b.at))) {
    const id = e.runId ? `run:${e.runId}` : e.taskId ? `task:${e.taskId}` : e.target && e.kind.startsWith('box_') ? `box:${e.target}` : null
    if (!id) continue
    const b = branches.get(id) ?? { id, agent: e.agent, runId: e.runId, status: null, href: e.href, leaves: [], active: false, leafMap: new Map<string, TreeLeaf>() }
    if (e.kind === 'step_completed' || e.kind === 'verdict_recorded' || e.kind === 'escalated' || e.kind === 'paused_ask' || e.kind === 'step_started') {
      const node = e.nodeId ?? (e.kind === 'paused_ask' ? 'ask' : null)
      if (node) {
        const old = b.leafMap.get(node)
        b.leafMap.set(node, { node, status: e.kind === 'paused_ask' ? 'waiting' : e.kind === 'step_started' ? 'running' : e.status === 'ok' || !e.status ? 'done' : e.status,
          verdict: e.verdict ?? old?.verdict ?? null, rounds: (old?.rounds ?? 0) + (e.kind === 'step_completed' ? 1 : 0), at: e.at, active: false })
      }
    }
    // Spec 0062: a box of a run is drawn on the run's branch, but only loop.runs says the run's own status.
    if (e.source === 'loop.runs' || e.kind === 'run_completed' || e.kind === 'task_claimed' || e.kind === 'task_completed' || (e.kind.startsWith('box_') && id.startsWith('box:'))) b.status = e.status ?? b.status
    if (e.forkOf) b.forkOf = e.forkOf
    branches.set(id, b)
  }
  return [...branches.values()].map(({ leafMap, ...b }) => {
    const leaves = [...leafMap.values()].sort((a, c) => cmp(a.at, c.at)).slice(-maxLeaves)
    const active = b.status === 'RUNNING' || b.status === 'PAUSED_ASK' || b.status === 'in_progress' || b.status === 'running'
    if (active && leaves.length) leaves[leaves.length - 1] = { ...leaves[leaves.length - 1], active: true }
    return { ...b, leaves, active }
  // Spec 0074 (XR-H39): a fork follows the runs still going, so the cap never cuts the lineage its counter names.
  }).sort((a, b) => Number(b.active) - Number(a.active) || Number(!!b.forkOf) - Number(!!a.forkOf) || cmp(b.leaves[b.leaves.length - 1]?.at ?? '', a.leaves[a.leaves.length - 1]?.at ?? '')).slice(0, maxBranches)
}

/** Spec 0074 (XR-H39): the forks among the runs read (spec 0056's POST /runs/<id>/fork), newest first: each fork's run, its
 *  source run and the last step it copied. */
export function runForks(events: readonly HubActivityEvent[]): { runId: string; from: string; step: number; at: string }[] {
  const m = new Map<string, { runId: string; from: string; step: number; at: string }>()
  for (const e of events) if (e.source === 'loop.runs' && e.runId && e.forkOf) m.set(e.runId, { runId: e.runId, from: e.forkOf.run, step: e.forkOf.step, at: e.at })
  return [...m.values()].sort((a, b) => cmp(b.at, a.at) || cmp(a.runId, b.runId))
}

// --- 1452 escalation bar and 1450 default if no reply -------------------------------------------------------------------

export interface Escalation { runId: string; agent: string; node: string | null; since: string; reason: 'paused_ask' | 'escalated'; label: string; href: string | null
  /** The share of this run's verdicts that passed (the cheap layer's confidence), null with no verdict yet. */
  confidence: number | null }
/** Each run waiting on a person (PAUSED_ASK) or a judge that answered ESCALATE, longest waiting first, with the share
 *  of its verdicts that passed. */
export function escalations(events: readonly HubActivityEvent[]): Escalation[] {
  const verdicts = new Map<string, { pass: number; all: number }>()
  for (const e of events) {
    if (!e.runId || !e.verdict) continue
    const v = verdicts.get(e.runId) ?? { pass: 0, all: 0 }
    if (e.kind === 'step_completed') { v.all++; if (e.verdict === 'PASS' || e.verdict === 'YES') v.pass++ }
    verdicts.set(e.runId, v)
  }
  // A run's status as loop.runs has it now: an ended run escalates nothing, and only a run still paused has an open ask.
  const current = new Map(events.filter((e) => e.source === 'loop.runs' && e.runId).map((e) => [e.runId!, e.status]))
  const m = new Map<string, Escalation>()
  for (const e of [...events].sort((a, b) => cmp(a.at, b.at))) {
    if (!e.runId) continue
    const now = current.get(e.runId)
    if (now && now !== 'RUNNING' && now !== 'PAUSED_ASK') continue
    if (e.kind === 'paused_ask' && now && now !== 'PAUSED_ASK') continue
    if (e.kind !== 'paused_ask' && e.kind !== 'escalated') continue
    if (e.kind === 'escalated' && e.source === 'loop.runs') continue
    const v = verdicts.get(e.runId)
    const prev = m.get(e.runId)
    m.set(e.runId, { runId: e.runId, agent: e.agent === 'owner' ? (e.peer ?? e.agent) : e.agent, node: e.nodeId ?? prev?.node ?? null, since: prev?.since ?? e.at,
      reason: prev?.reason === 'paused_ask' ? 'paused_ask' : e.kind === 'paused_ask' ? 'paused_ask' : 'escalated', label: e.label, href: e.href, confidence: v && v.all ? v.pass / v.all : null })
  }
  return [...m.values()].sort((a, b) => cmp(a.since, b.since) || cmp(a.runId, b.runId))
}

/** loop-engine's own rule for an unanswered ask (spec 0025, fail-closed): the run stays paused and nothing runs until a
 *  person answers. A timeout is the page's to show, never a fallback the engine takes. */
export const ASK_FALLBACK = 'stays paused (fail-closed): nothing runs until a person answers'
export interface AskCountdown { runId: string; agent: string; node: string | null; waitedMs: number; share: number; overdue: boolean; fallback: string; href: string | null
  /** Spec 0073 (XR-HI7): the question the run asks, as its graph's ask node words it; null when the graph is not known. */
  question: string | null }
/** Spec 0073 (XR-HI7): each ask node's question by `<graph id>\u0000<node id>`, and by `<graph id>\u0000` for a graph with
 *  one ask node (a run paused with no node named). The same words loop-engine records with the ask (runner.py). */
export type AskQuestions = Readonly<Record<string, string>>
export function askQuestionMap(graphs: readonly { id: string; nodes: readonly { id: string; kind: string; question?: string }[] }[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const g of graphs) {
    const asks = g.nodes.filter((n) => n.kind === 'ask' && n.question)
    for (const n of asks) out[`${g.id}\u0000${n.id}`] = n.question!
    if (asks.length === 1) out[`${g.id}\u0000`] = asks[0].question!
  }
  return out
}
/** The question an ask waits on: its graph's (the run's graph id is the escalation's agent) at its node. */
export const askQuestion = (q: AskQuestions, graph: string, node: string | null): string | null =>
  (node !== null && Object.hasOwn(q, `${graph}\u0000${node}`) ? q[`${graph}\u0000${node}`] : Object.hasOwn(q, `${graph}\u0000`) ? q[`${graph}\u0000`] : null)
/** 1450: each waiting ask's deadline bar: the share of `timeoutMs` it has waited (1 = overdue), the fallback and (spec
 *  0073) its question. */
export function askCountdowns(list: readonly Escalation[], now: number, timeoutMs = 24 * 3_600_000, questions: AskQuestions = {}): AskCountdown[] {
  return list.filter((e) => e.reason === 'paused_ask').map((e) => {
    const waited = Math.max(0, now - ms(e.since))
    return { runId: e.runId, agent: e.agent, node: e.node, waitedMs: Number.isNaN(waited) ? 0 : waited, share: Number.isNaN(waited) ? 0 : Math.min(1, waited / timeoutMs), overdue: waited >= timeoutMs, fallback: ASK_FALLBACK, href: e.href,
      question: askQuestion(questions, e.agent, e.node) }
  })
}

// --- 1445 verified stamp ------------------------------------------------------------------------------------------------

export type StampState = 'VERIFIED' | 'PASS' | 'FAIL' | 'PENDING'
export interface StampCheck { label: string; passed: number; total: number; state: 'ok' | 'bad' | 'wait' }
export interface Stamp { state: StampState; sha256: string | null; checks: StampCheck[] }
/** The checks a run passed (each judging node's verdicts, a node's newest verdict deciding it) and the stamp they earn:
 *  VERIFIED when it delivered with a receipt and no check failed, PASS when every check passed so far, FAIL when one
 *  failed or the run failed, else PENDING. */
const DECIDED = new Set(['PASS', 'YES', 'NO'])
export function verifiedStamp(run: Pick<RunSummary, 'status' | 'receipt_sha256'> | null, events: readonly HubActivityEvent[]): Stamp {
  const newest = new Map<string, HubActivityEvent>()
  const counts = new Map<string, { passed: number; total: number }>()
  for (const e of [...events].sort((a, b) => cmp(a.at, b.at))) {
    if (e.kind !== 'step_completed' || !e.verdict || !e.nodeId) continue
    newest.set(e.nodeId, e)
    const c = counts.get(e.nodeId) ?? { passed: 0, total: 0 }
    // Spec 0062: YES and NO are a router's or an ask's decision (pr-review-loop's `risk` answers NO for a change that is
    // not high-risk), never a failed check; only FAIL is. Found by replaying loop-engine's own recorded runs.
    c.total++; if (DECIDED.has(e.verdict)) c.passed++
    counts.set(e.nodeId, c)
  }
  const checks: StampCheck[] = [...newest.entries()].map(([node, e]) => {
    const c = counts.get(node)!
    return { label: node, ...c, state: DECIDED.has(e.verdict!) ? 'ok' : e.verdict === 'FAIL' ? 'bad' : 'wait' }
  })
  const failed = checks.some((c) => c.state === 'bad') || run?.status === 'FAILED' || run?.status === 'ABORTED'
  const state: StampState = failed ? 'FAIL' : run?.status === 'DELIVERED' && run.receipt_sha256 ? 'VERIFIED' : checks.length && checks.every((c) => c.state === 'ok') ? 'PASS' : 'PENDING'
  return { state, sha256: run?.receipt_sha256 ?? null, checks }
}

/** Spec 0072 (XR-H39): the run /runs stamps: the newest one delivered with a receipt, else the newest run read. */
export function stampRun<R extends Pick<RunSummary, 'run_id' | 'status' | 'receipt_sha256' | 'updated_at'>>(runs: readonly R[]): R | null {
  const newest = [...runs].sort((a, b) => cmp(b.updated_at, a.updated_at) || cmp(a.run_id, b.run_id))
  return newest.find((r) => r.status === 'DELIVERED' && r.receipt_sha256) ?? newest[0] ?? null
}

export interface SessionLine { at: string; node: string | null; text: string; verdict: string | null; advisor: boolean }
/** Spec 0072 (XR-H39): one run's session log, oldest first: each step it settled and each event it recorded. A judging
 *  step's verdict is an advisor moment (the cheap layer's advice the stamp rests on). */
export function sessionLog(events: readonly HubActivityEvent[], runId: string, max = 12): SessionLine[] {
  return events.filter((e) => e.runId === runId && (e.kind === 'step_completed' || e.source === 'loop.run_events'))
    .sort((a, b) => cmp(a.at, b.at) || (a.stepIndex ?? -1) - (b.stepIndex ?? -1) || cmp(a.id, b.id))
    .slice(-max)
    .map((e) => ({ at: e.at, node: e.nodeId, text: e.label, verdict: e.verdict, advisor: e.kind === 'step_completed' && !!e.verdict && !!e.nodeId && JUDGE_NODE.test(e.nodeId) }))
}

// --- 1447 verdict sorter and #15 hand-off flow --------------------------------------------------------------------------

export const VERDICT_BINS = ['PASS', 'FAIL', 'BLOCKED', 'ESCALATE', 'YES', 'NO'] as const
export interface JudgeLane { node: string; verdicts: string[]; pass: number; total: number; outcome: 'consensus' | 'split' | 'single' }
/** Spec 0074 (XR-H15): a bin's reported cost: the USD its verdict steps reported and how many reported one (a dry run's
 *  steps report none, so `priced` is 0 and nothing is summed: never a made-up $0). */
export interface SorterBin { id: string; count: number; usd: number; priced: number }
export interface Sorter { lanes: JudgeLane[]; bins: SorterBin[]; total: number; passAtK: { k: number; passed: number; of: number } | null
  /** Spec 0074 (XR-H15): every verdict's reported cost, summed, and how many verdicts reported one. */
  cost: { usd: number; priced: number } }
/** 1447: every verdict a judging step recorded, lane by judge node, binned; a judge with more than one verdict in the
 *  same round is a panel, its outcome consensus or split. pass@k: of the k rounds a node judged, did any pass. */
export function verdictSorter(events: readonly HubActivityEvent[]): Sorter {
  const lanes = new Map<string, JudgeLane>()
  const bins = new Map<string, SorterBin>(VERDICT_BINS.map((b) => [b, { id: b, count: 0, usd: 0, priced: 0 }]))
  let total = 0
  for (const e of [...events].sort((a, b) => cmp(a.at, b.at))) {
    if (e.kind !== 'step_completed' || !e.verdict || !e.nodeId) continue
    total++
    const bin = bins.get(e.verdict) ?? { id: e.verdict, count: 0, usd: 0, priced: 0 }
    bin.count++
    if (e.cost !== undefined) { bin.usd += e.cost; bin.priced++ }
    bins.set(e.verdict, bin)
    const l = lanes.get(e.nodeId) ?? { node: e.nodeId, verdicts: [], pass: 0, total: 0, outcome: 'single' as const }
    l.verdicts.push(e.verdict); l.total++; if (e.verdict === 'PASS' || e.verdict === 'YES') l.pass++
    l.outcome = l.total < 2 ? 'single' : new Set(l.verdicts).size === 1 ? 'consensus' : 'split'
    lanes.set(e.nodeId, l)
  }
  const list = [...lanes.values()].sort((a, b) => Number(JUDGE_NODE.test(b.node)) - Number(JUDGE_NODE.test(a.node)) || b.total - a.total || cmp(a.node, b.node))
  const judged = list.filter((l) => l.total >= 2)
  const passAtK = judged.length ? { k: Math.max(...judged.map((l) => l.total)), passed: judged.filter((l) => l.pass > 0).length, of: judged.length } : null
  const all = [...bins.values()]
  return { lanes: list, bins: all, total, passAtK, cost: { usd: all.reduce((n, b) => n + b.usd, 0), priced: all.reduce((n, b) => n + b.priced, 0) } }
}

/** Spec 0074 (XR-H15): a reported cost as the sorter prints it: whole cents from a cent up, else up to six decimals. */
export function usd(v: number): string {
  if (v >= 0.01) return `$${v.toFixed(2)}`
  return `$${v.toFixed(6).replace(/0+$/, '').replace(/\.$/, '.00')}`
}

export interface Handoff { from: string; to: string; count: number; tasks: string[]; at: string }
/** #15: the hand-offs between agents, one band per pair, its width the number of tasks handed. */
export function handoffFlows(events: readonly HubActivityEvent[]): Handoff[] {
  const m = new Map<string, Handoff>()
  for (const e of events) {
    if ((e.kind !== 'task_handoff' && e.kind !== 'agent_coordination') || !e.peer) continue
    const k = `${e.agent}\u0000${e.peer}`
    const h = m.get(k) ?? { from: e.agent, to: e.peer, count: 0, tasks: [], at: e.at }
    h.count++; if (e.taskId && !h.tasks.includes(e.taskId)) h.tasks.push(e.taskId); if (cmp(e.at, h.at) > 0) h.at = e.at
    m.set(k, h)
  }
  return [...m.values()].sort((a, b) => b.count - a.count || cmp(b.at, a.at))
}

// --- 1446 search fan and 1453 entropy trace -----------------------------------------------------------------------------

export interface FanNode { id: string; parent: string | null; depth: number; label: string; on: boolean; front: boolean }
/** 1446: the search steps as a fan from one root (the loop that searched): a branch per search node, a leaf per step it
 *  settled; the newest step is the search front and the route to it is bold. */
export function searchFan(events: readonly HubActivityEvent[], max = 24): FanNode[] {
  const fans = events.filter((e) => e.kind === 'search_fan').sort((a, b) => cmp(a.at, b.at) || (a.stepIndex ?? 0) - (b.stepIndex ?? 0)).slice(-max)
  if (!fans.length) return []
  const nodes: FanNode[] = [{ id: 'root', parent: null, depth: 0, label: fans[0].agent, on: false, front: false }]
  fans.forEach((e, i) => {
    const branch = `b:${e.nodeId ?? 'search'}`
    if (!nodes.some((n) => n.id === branch)) nodes.push({ id: branch, parent: 'root', depth: 1, label: e.nodeId ?? 'search', on: false, front: false })
    nodes.push({ id: `${branch}#${e.stepIndex ?? i}:${e.runId ?? ''}`, parent: branch, depth: 2, label: `step ${e.stepIndex ?? i}`, on: false, front: false })
  })
  const front = nodes[nodes.length - 1]
  front.front = true
  for (let n: FanNode | undefined = front; n; n = nodes.find((x) => x.id === n!.parent)) n.on = true
  return nodes
}

/** Spec 0074 (XR-H49): the fan's active route, labelled as the beat sheet labels it: which branch it ends on (its place
 *  among the branches, from 1), its depth (the hops from the root to the front) and the search steps it was picked from. */
export function activeRoute(fan: readonly FanNode[]): { route: number; depth: number; hops: number } | null {
  const front = fan.find((n) => n.front)
  if (!front) return null
  const branches = fan.filter((n) => n.depth === 1)
  const on = fan.filter((n) => n.on && n.parent)
  const branch = on.find((n) => n.depth === 1)
  return { route: branch ? branches.indexOf(branch) + 1 : 1, depth: on.length, hops: fan.filter((n) => n.depth === 2).length }
}

/** Spec 0079 (XR-H49): the re-routes the runs recorded: each search step a run settled at a search node it had already
 *  settled (deep-research-verify-loop's verify_panel and research-synthesize-loop's cross_check route a FAIL back to
 *  gather, up to two rounds). Each is a further leaf on its branch, and the newest becomes the front. 0 when no run
 *  went back. */
export function searchReroutes(events: readonly HubActivityEvent[]): number {
  const seen = new Set<string>()
  let n = 0
  for (const e of events.filter((x) => x.kind === 'search_fan').sort((a, b) => (a.stepIndex ?? 0) - (b.stepIndex ?? 0) || cmp(a.at, b.at))) {
    const k = `${e.runId ?? ''}\u0000${e.nodeId ?? ''}`
    if (seen.has(k)) n++
    seen.add(k)
  }
  return n
}

/** Spec 0074 (XR-H49): the top metric strip, each from recorded rows: breadth (search branches), depth (the active
 *  route's hops), tokens (the steps' output tokens: loop-engine records no entropy, the trace's measure is tokens),
 *  exploration (search steps), critic (judged verdicts) and diversity (distinct nodes that settled a step). */
export interface SearchMetrics { breadth: number; depth: number; tokens: number; exploration: number; critic: number; diversity: number }
export function searchMetrics(events: readonly HubActivityEvent[]): SearchMetrics {
  const fan = searchFan(events)
  const steps = events.filter((e) => e.kind === 'step_completed')
  return { breadth: fan.filter((n) => n.depth === 1).length, depth: activeRoute(fan)?.depth ?? 0,
    tokens: events.filter((e) => e.kind === 'entropy_sample').reduce((n, e) => n + (e.value ?? 0), 0),
    exploration: events.filter((e) => e.kind === 'search_fan').length, critic: steps.filter((e) => !!e.verdict).length,
    diversity: new Set(steps.map((e) => e.nodeId).filter(Boolean)).size }
}

/** Spec 0074 (XR-H49): the refinement stepper, each stage reached only by what the front's run recorded: EXPLORE a search
 *  step settled, SEARCH FRONT the newest one is the front, SELECT ROUTE a judge of that run recorded a verdict after it,
 *  SETTLE the run delivered. `at` is the furthest stage reached (-1 with no search step). */
export const REFINE = ['EXPLORE', 'SEARCH FRONT', 'SELECT ROUTE', 'SETTLE'] as const
export function refinement(events: readonly HubActivityEvent[]): { at: number; reached: boolean[] } {
  const fans = events.filter((e) => e.kind === 'search_fan').sort((a, b) => cmp(a.at, b.at) || (a.stepIndex ?? 0) - (b.stepIndex ?? 0))
  const front = fans[fans.length - 1]
  if (!front) return { at: -1, reached: REFINE.map(() => false) }
  const judged = events.some((e) => e.kind === 'step_completed' && e.runId === front.runId && !!e.verdict && (e.stepIndex ?? -1) > (front.stepIndex ?? -1))
  const settled = events.some((e) => e.source === 'loop.runs' && e.runId === front.runId && e.status === 'DELIVERED')
  const reached = [true, true, judged, judged && settled]
  return { at: reached.lastIndexOf(true), reached }
}

export interface EntropySample { step: number; node: string; value: number; spike: boolean; front: boolean }
/** 1453: each settled step's share of the run's largest output (its tokens out, 0 to 1), a spike where the verdict flips
 *  from the step before, and a search front where a search branch opened. */
export function entropyTrace(events: readonly HubActivityEvent[], max = 48): EntropySample[] {
  const samples = events.filter((e) => e.kind === 'entropy_sample').sort((a, b) => (a.stepIndex ?? 0) - (b.stepIndex ?? 0) || cmp(a.at, b.at)).slice(-max)
  if (!samples.length) return []
  const top = Math.max(1, ...samples.map((e) => e.value ?? 0))
  const fronts = new Set(events.filter((e) => e.kind === 'search_fan').map((e) => `${e.runId}:${e.stepIndex}`))
  let last: string | null = null
  return samples.map((e, i) => {
    const flip = !!e.verdict && last !== null && e.verdict !== last
    if (e.verdict) last = e.verdict
    return { step: e.stepIndex ?? i, node: e.nodeId ?? '', value: Math.max(0, Math.min(1, (e.value ?? 0) / top)), spike: flip, front: fronts.has(`${e.runId}:${e.stepIndex}`) }
  })
}

// --- 1448 one scene per agent, agents at work, 1451 stat sheet ---------------------------------------------------------

export type SceneKind = 'notebook' | 'facts' | 'task' | 'coordination' | 'box' | 'run' | 'search' | 'judge' | 'escalation' | 'idle'
export const SCENE_OF: Record<ActivityKind, SceneKind> = {
  step_started: 'run', step_completed: 'run', verdict_recorded: 'judge', paused_ask: 'escalation', escalated: 'escalation', run_completed: 'run', search_fan: 'search', entropy_sample: 'run',
  task_claimed: 'task', task_handoff: 'coordination', task_moved: 'task', task_completed: 'task',
  fact_read: 'facts', fact_asserted: 'facts', fact_verified: 'facts', fact_contradicted: 'facts',
  box_started: 'box', box_command: 'box', box_stopped: 'box', notebook_read: 'notebook', agent_coordination: 'coordination',
}
export interface AgentScene { agent: string; scene: SceneKind; verb: ActivityVerb | 'standing by'; what: string; at: string | null; count: number; active: boolean; peer: string | null; href: string | null }
/** 1448: one scene per agent: what its newest event shows it doing (reading a note, on a task, coordinating with another
 *  agent, in a box, running a loop), or standing by when it has none. `agents` are the known agents (sheets, workbench
 *  agents), shown even when idle; an agent acting within `activeMs` of `now` is lit. */
export function agentScenes(events: readonly HubActivityEvent[], agents: readonly string[] = [], now: number | null = null, activeMs = 6 * 3_600_000): AgentScene[] {
  const cursors = new Map(agentCursors(events, 200).map((c) => [c.agent, c]))
  const peers = new Map<string, string | null>()
  for (const e of [...events].sort((a, b) => cmp(b.at, a.at))) if (!peers.has(e.agent)) peers.set(e.agent, e.peer)
  const names = [...new Set([...cursors.keys(), ...agents])]
  return names.map((agent) => {
    const c = cursors.get(agent)
    if (!c) return { agent, scene: 'idle' as const, verb: 'standing by' as const, what: 'no activity read yet', at: null, count: 0, active: false, peer: null, href: null }
    const fresh = now === null ? true : !Number.isNaN(ms(c.at)) && now - ms(c.at) <= activeMs
    return { agent, scene: SCENE_OF[c.kind], verb: c.verb, what: c.label, at: c.at, count: c.count, active: fresh, peer: peers.get(agent) ?? null, href: c.href }
  }).sort((a, b) => Number(b.active) - Number(a.active) || cmp(b.at ?? '', a.at ?? '') || cmp(a.agent, b.agent))
}

export interface AtWork { lanes: number; working: number; waiting: number; asleep: number }
/** The agents-at-work strip's counts: lanes (agents known or seen), working now, waiting on a person, asleep. */
export function atWork(scenes: readonly AgentScene[]): AtWork {
  const working = scenes.filter((s) => s.active && s.scene !== 'escalation').length
  const waiting = scenes.filter((s) => s.active && s.scene === 'escalation').length
  return { lanes: scenes.length, working, waiting, asleep: scenes.length - working - waiting }
}

export const SEGMENTS = 20
export interface StatRow { label: string; filled: number; known: boolean; value: string; note: string }
/** A ratio as 0..20 segments (rounded, at least 1 when above 0). */
export const segmentsOf = (ratio: number) => (ratio <= 0 ? 0 : Math.max(1, Math.min(SEGMENTS, Math.round(ratio * SEGMENTS))))
export interface StatInput {
  /** The sheet's defined character sections and sheet fields known. */
  sectionsDefined: number; sectionsTotal: number; fieldsKnown: number; fieldsTotal: number
  /** Tools the sheet equips, and the ceiling the sheet is measured against. */
  tools: number; toolCap?: number
  /** This agent's runs, those delivered with a receipt, and the verdicts it was judged on (null when not read). */
  runs: number | null; verified: number | null
  /** Its step tokens out (newest first) and its policy budget left as a share, when known. */
  budgetLeft?: number | null
}
/** 1451: five qualities as 20 squares each, every one a count from the sheet or a live read; a live one with nothing
 *  to count says "no runs yet" with no square filled, never a made-up grade. */
export function statSheet(i: StatInput): StatRow[] {
  const rows: StatRow[] = [
    { label: 'Context fit', filled: segmentsOf(i.sectionsTotal ? i.sectionsDefined / i.sectionsTotal : 0), known: true, value: `${i.sectionsDefined}/${i.sectionsTotal}`, note: 'character sections the sheet defines' },
    { label: 'Tool breadth', filled: segmentsOf(i.tools / Math.max(1, i.toolCap ?? 10)), known: true, value: `${i.tools}`, note: `tools the sheet equips, of ${i.toolCap ?? 10}` },
    { label: 'Sheet clarity', filled: segmentsOf(i.fieldsTotal ? i.fieldsKnown / i.fieldsTotal : 0), known: true, value: `${i.fieldsKnown}/${i.fieldsTotal}`, note: 'sheet fields known, not "unknown"' },
  ]
  rows.push(i.runs === null ? { label: 'Verification rate', filled: 0, known: false, value: 'Unavailable', note: 'the runs cannot be read' }
    : i.runs === 0 ? { label: 'Verification rate', filled: 0, known: false, value: 'no runs yet', note: 'delivered with a receipt, of its runs' }
    : { label: 'Verification rate', filled: segmentsOf((i.verified ?? 0) / i.runs), known: true, value: `${i.verified ?? 0}/${i.runs}`, note: 'delivered with a receipt, of its runs' })
  rows.push(i.budgetLeft === null || i.budgetLeft === undefined ? { label: 'Budget headroom', filled: 0, known: false, value: 'not reported', note: 'the policy ledger reports no ceiling for it' }
    : { label: 'Budget headroom', filled: segmentsOf(i.budgetLeft), known: true, value: `${Math.round(i.budgetLeft * 100)}%`, note: 'of its daily ceiling left' })
  return rows
}

// --- 1449 swarm plume ------------------------------------------------------------------------------------------------

export interface PlumeDot { id: string; x: number; y: number; verb: ActivityVerb; agent: string; label: string }
/** 1449: every event one dot in one rising cloud: across by when it happened (oldest left), up by how far along the
 *  TRIGGER -> ACT -> VERIFY -> REPORT road its kind is, spread a little by its agent so lanes read; at most `max`. */
export function swarmPlume(events: readonly HubActivityEvent[], max = 400): PlumeDot[] {
  const list = [...events].filter((e) => !Number.isNaN(ms(e.at))).sort((a, b) => cmp(a.at, b.at)).slice(-max)
  if (!list.length) return []
  const t0 = ms(list[0].at), t1 = ms(list[list.length - 1].at), span = Math.max(1, t1 - t0)
  const agents = [...new Set(list.map((e) => e.agent))].sort(cmp)
  return list.map((e) => {
    const stage = STEPPER.indexOf(stepperStage(e.kind))
    const lane = agents.length > 1 ? agents.indexOf(e.agent) / (agents.length - 1) : 0.5
    return { id: e.id, x: (ms(e.at) - t0) / span, y: Math.min(1, (stage + 0.25 + lane * 0.5) / STEPPER.length), verb: e.verb, agent: e.agent, label: e.label }
  })
}

// --- #27 task pick-up strip, the overnight digest, the milestone track -------------------------------------------------

const TASK_KINDS = new Set<ActivityKind>(['task_claimed', 'task_handoff', 'task_moved', 'task_completed', 'agent_coordination'])
/** #27: the task events, newest first: each claim, hand-off, move and coordination as a card. */
export const taskPickups = (events: readonly HubActivityEvent[], max = 12) => events.filter((e) => TASK_KINDS.has(e.kind)).slice(0, max)

export interface Digest { since: string; newFacts: number; runsCompleted: number; tasksMoved: number; contradictions: number; notebookReads: number; total: number }
/** 747: what changed since midnight UTC of `now`'s day: facts asserted, runs ended, tasks claimed, moved, handed off or
 *  done, contradictions flagged and notes read. */
export function overnightDigest(events: readonly HubActivityEvent[], now: number): Digest {
  const d = new Date(now)
  const since = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString()
  const after = events.filter((e) => cmp(e.at, since) >= 0)
  const n = (pred: (e: HubActivityEvent) => boolean) => after.filter(pred).length
  const out = {
    since, newFacts: n((e) => e.kind === 'fact_asserted'), runsCompleted: n((e) => e.kind === 'run_completed' && e.source === 'loop.runs'),
    tasksMoved: n((e) => e.kind === 'task_claimed' || e.kind === 'task_moved' || e.kind === 'task_handoff' || e.kind === 'task_completed'),
    contradictions: n((e) => e.kind === 'fact_contradicted'), notebookReads: n((e) => e.kind === 'notebook_read'),
  }
  return { ...out, total: out.newFacts + out.runsCompleted + out.tasksMoved + out.contradictions + out.notebookReads }
}

export interface Milestone { id: string; label: string; detail: string; state: 'done' | 'here' | 'ahead' }
/** I7: the hub's own road from nothing to verified work, each stop done when its count is real and above zero: a fact
 *  graph loaded, loop graphs ready, a run started, a task claimed, a hand-off between agents, a run delivered with a
 *  receipt. The first stop not yet done is "you are here". */
export function milestones(c: { facts: number | null; graphs: number | null; runs: number; claims: number; handoffs: number; verified: number }): Milestone[] {
  const stops: [string, string, boolean, string][] = [
    ['facts', 'Fact graph', (c.facts ?? 0) > 0, c.facts === null ? 'not read' : `${c.facts.toLocaleString('en-US')} facts`],
    ['graphs', 'Loop graphs', (c.graphs ?? 0) > 0, c.graphs === null ? 'not read' : `${c.graphs} ready`],
    ['run', 'First run', c.runs > 0, `${c.runs} read`],
    ['claim', 'Task claimed', c.claims > 0, `${c.claims} claims`],
    ['handoff', 'Hand-off', c.handoffs > 0, `${c.handoffs} hand-offs`],
    ['verified', 'Verified receipt', c.verified > 0, `${c.verified} verified`],
  ]
  const here = stops.findIndex(([, , done]) => !done)
  return stops.map(([id, label, done, detail], i) => ({ id, label, detail, state: done ? 'done' : i === here ? 'here' : 'ahead' }))
}

/** A short, stable two-letter mark for an agent's cursor and bot head. */
/** Spec 0073 (XR-H26): each agent's own tone, so its bot head reads as its own on every page: the six catalog agents
 *  (systems-map's MAP_AGENTS) each a fixed one, any other agent one picked by its name. Tokens only, both themes. */
export const AGENT_TONES = ['var(--cat-1)', 'var(--cat-2)', 'var(--cat-3)', 'var(--info)', 'var(--warn)',
  'color-mix(in srgb, var(--cat-1) 55%, var(--cat-2))', 'color-mix(in srgb, var(--cat-3) 55%, var(--cat-1))', 'color-mix(in srgb, var(--warn) 55%, var(--cat-3))'] as const
const TONE_OF: Record<string, number> = { builder: 0, reviewer: 1, researcher: 2, planner: 3, operator: 4, synthesizer: 5 }
export function agentTone(agent: string): string {
  const id = agent.replace(/^[^:]*:/, '').toLowerCase()
  if (Object.hasOwn(TONE_OF, id)) return AGENT_TONES[TONE_OF[id]]
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return AGENT_TONES[(h >>> 0) % AGENT_TONES.length]
}
export const agentMark = (agent: string) => (agent.replace(/^[^:]*:/, '').split(/[-_.\s/]+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2) || agent.slice(0, 2)).toUpperCase()
/** A verb as a CSS class suffix: "handing off" -> "handing-off". */
export const verbClass = (v: ActivityVerb | 'standing by') => `xr-v-${v.replace(' ', '-')}`
/** "3m ago", "2h ago", "4d ago" from two instants; '' for a bad time. */
export function ago(at: string | null, now: number | null): string {
  if (!at || now === null) return ''
  const t = ms(at)
  if (Number.isNaN(t)) return ''
  const m = Math.max(0, Math.floor((now - t) / 60000))
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`
}

// --- spec 0062: the agent org chart (XR-H51, XR-H52) and the radar agent picker (XR-M22) --------------------------------

/** How recent a real event on an org-chart edge must be for the edge to pulse. */
export const ORG_PULSE_MS = 30 * 60_000
const ACTIVE_RUN = new Set(['RUNNING', 'PAUSED_ASK', 'WAITING_CHILDREN'])
const MESSAGE_ID = /:agent_message:([^:]+):(in|out|ack):\d+$/

export interface OrgNode { id: string; runs: number; active: boolean; depth: number; last: string | null }
export interface OrgEdge { from: string; to: string; kind: 'spawn' | 'message'; count: number; last: string; recent: boolean; runIds: string[] }
export interface OrgChart { nodes: OrgNode[]; edges: OrgEdge[]; pulsing: number }
/** XR-H51: the agents (each run's loop graph, and each agent an agent_message names) as nodes; an edge from a parent
 *  run's graph to each child run's graph (loop.runs.parent_run_id), and one from sender to receiver for each
 *  agent_message between runs (a message read from both ends counted once, acknowledgements left out). XR-H52: an edge
 *  pulses only when its newest real event (a child's start, a message) is within `windowMs` of `now`; with no `now`,
 *  none does. Depth is the spawn tree's (a root, a child of it, ...), messages never change it. */
export function orgChart(runs: readonly RunSummary[], events: readonly HubActivityEvent[], now: number | null, windowMs = ORG_PULSE_MS, max = 24): OrgChart {
  const graphOf = new Map(runs.map((r) => [r.run_id, r.graph_id]))
  const resolve = (name: string) => { const m = /^run (\S+)$/.exec(name); return m && graphOf.has(m[1]) ? graphOf.get(m[1])! : name }
  const nodes = new Map<string, OrgNode>()
  const node = (id: string, at: string | null) => {
    const n = nodes.get(id) ?? { id, runs: 0, active: false, depth: 0, last: null }
    if (at && (!n.last || cmp(at, n.last) > 0)) n.last = at
    nodes.set(id, n)
    return n
  }
  for (const r of runs) { const n = node(r.graph_id, r.updated_at); n.runs++; if (ACTIVE_RUN.has(r.status)) n.active = true }
  const edges = new Map<string, OrgEdge & { ids: Set<string> }>()
  const edge = (from: string, to: string, kind: OrgEdge['kind'], at: string, key: string, runId: string | null) => {
    const k = `${kind}\u0000${from}\u0000${to}`
    const e = edges.get(k) ?? { from, to, kind, count: 0, last: at, recent: false, runIds: [], ids: new Set<string>() }
    if (!e.ids.has(key)) { e.ids.add(key); e.count++ }
    if (cmp(at, e.last) > 0) e.last = at
    if (runId && !e.runIds.includes(runId)) e.runIds.push(runId)
    edges.set(k, e)
  }
  for (const r of runs) {
    if (!r.parent_run_id) continue
    const from = graphOf.get(r.parent_run_id) ?? `run ${r.parent_run_id}`
    node(from, null); edge(from, r.graph_id, 'spawn', r.created_at, r.run_id, r.run_id)
  }
  for (const e of events) {
    const m = MESSAGE_ID.exec(e.id)
    if (e.source !== 'loop.run_events' || e.kind !== 'agent_coordination' || !m || m[2] === 'ack' || !e.peer) continue
    const from = resolve(e.agent), to = resolve(e.peer)
    if (from === to) continue
    node(from, e.at); node(to, e.at); edge(from, to, 'message', e.at, m[1], e.runId)
  }
  // Depth along the spawn edges, from the roots (a node no spawn edge reaches); a cycle stops where it started.
  const spawn = [...edges.values()].filter((e) => e.kind === 'spawn')
  const reached = new Set(spawn.map((e) => e.to))
  const queue = [...nodes.keys()].filter((id) => !reached.has(id)).sort(cmp)
  const seen = new Set(queue)
  while (queue.length) {
    const id = queue.shift()!
    for (const e of spawn) if (e.from === id && !seen.has(e.to)) { seen.add(e.to); nodes.get(e.to)!.depth = nodes.get(id)!.depth + 1; queue.push(e.to) }
  }
  const list: OrgEdge[] = [...edges.values()].map((e) => {
    const t = ms(e.last)
    return { from: e.from, to: e.to, kind: e.kind, count: e.count, last: e.last, runIds: e.runIds, recent: now !== null && !Number.isNaN(t) && now - t >= 0 && now - t <= windowMs }
  }).sort((a, b) => Number(b.recent) - Number(a.recent) || cmp(b.last, a.last) || cmp(a.from, b.from) || cmp(a.to, b.to)).slice(0, max)
  const keep = new Set(list.flatMap((e) => [e.from, e.to]))
  const shown = [...nodes.values()].sort((a, b) => Number(keep.has(b.id)) - Number(keep.has(a.id)) || Number(b.active) - Number(a.active) || cmp(b.last ?? '', a.last ?? '') || cmp(a.id, b.id)).slice(0, max)
    .sort((a, b) => a.depth - b.depth || cmp(a.id, b.id))
  const ids = new Set(shown.map((n) => n.id))
  const drawn = list.filter((e) => ids.has(e.from) && ids.has(e.to))
  return { nodes: shown, edges: drawn, pulsing: drawn.filter((e) => e.recent).length }
}

/** A stable 32-bit FNV-1a hash of a name: where an agent's blip sits on the radar, the same on every read. */
export function nameHash(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h >>> 0
}

export const RADAR_HORIZON_MS = 7 * 24 * 3_600_000
export interface RadarBlip { agent: string; angle: number; radius: number; runs: number; active: boolean; last: string | null }
/** XR-M22: each agent of the runs read (its loop graph) and of their agent messages as a blip: at an angle from its
 *  name's hash, nearer the centre the more recently it acted (the rim is `horizonMs` ago or older, or never read). */
export function radarBlips(runs: readonly RunSummary[], events: readonly HubActivityEvent[], now: number | null, horizonMs = RADAR_HORIZON_MS): RadarBlip[] {
  const chart = orgChart(runs, events, now, ORG_PULSE_MS, 64)
  return chart.nodes.map((n) => {
    const t = n.last ? ms(n.last) : NaN
    const age = now === null || Number.isNaN(t) ? horizonMs : Math.max(0, now - t)
    return { agent: n.id, angle: nameHash(n.id) % 360, radius: +(0.18 + 0.78 * Math.sqrt(Math.min(1, age / horizonMs))).toFixed(3), runs: n.runs, active: n.active, last: n.last }
  }).sort((a, b) => a.radius - b.radius || cmp(a.agent, b.agent))
}
