// Spec 0074: the /facts beats drawn from the rows the page already holds (its facts and its activity events). No read
// of its own, no hook. Each one names only what a row records:
//   trailCounts     (XR-H02)  the proof trail legend's count of each state over every fact drawn
//   liveLog         (XR-H12, XR-H45, XR-H47) the newest agent events, each with its time, its agent as a tag and what it
//                   did; an agent box's terminal line is its own typed line (loop.box_events, kind terminal); spec 0079:
//                   an agent message between runs (agent_message) is a message line naming who it went to
//   roleRow         (XR-H47)  the four roles an agent plays on the graph, each lit by the events of its verb
//   citationMatrix  (XR-H47)  the busiest entities against the kinds of evidence their facts cite
//   sourcesFed      (XR-H50)  how many distinct evidence sources the Compiled Wiki's entries are compiled from
import type { Fact } from './hub'
import { proofTrailSteps, type ActivityVerb, type HubActivityEvent } from './hub-activity-stream'

/** XR-H02: how many of the facts drawn end in each state of the trail's legend. Every fact is asserted; the rest are
 *  proofTrailSteps' own verdicts. */
export interface TrailCounts { asserted: number; certified: number; rejected: number; unasked: number }
export function trailCounts(facts: readonly Fact[], events: readonly HubActivityEvent[]): TrailCounts {
  const out: TrailCounts = { asserted: facts.length, certified: 0, rejected: 0, unasked: 0 }
  // Only the events that can change a verdict are looked at, once per fact.
  const deciding = events.filter((e) => e.kind === 'fact_verified' || e.kind === 'fact_contradicted')
  for (const f of facts) {
    const v = proofTrailSteps(f, deciding.filter((e) => e.factId === f.fact_id || e.nodeId === f.subject_id)).verdict
    if (v === 'certified') out.certified++
    else if (v === 'rejected') out.rejected++
    else out.unasked++
  }
  return out
}

export interface LogLine { id: string; at: string; time: string; tag: string; verb: ActivityVerb; text: string; terminal: boolean; href: string | null
  /** Spec 0079 (XR-H47): a message one run's agent sent another (agent_message, spec 0057), and who it went to. */
  message: boolean; peer: string | null }
const LOG_KINDS = new Set(['fact_read', 'fact_asserted', 'fact_verified', 'fact_contradicted', 'notebook_read', 'box_command', 'agent_coordination', 'task_handoff'])
const MESSAGE = /:agent_message:([^:]+):(in|out):\d+$/
/** Spec 0079 (XR-H47): an agent_message run event (fromRunDetail keeps the kind, message id and direction in its id): the
 *  beat sheet's SHARED CHAT line. An acknowledgement is not a message line. */
export const isAgentMessage = (e: HubActivityEvent) => e.kind === 'agent_coordination' && e.source === 'loop.run_events' && MESSAGE.test(e.id)
/** XR-H12, XR-H45, XR-H47: the newest `max` events an agent made on or around the graph, newest first: each with its UTC
 *  time, its agent as the line's tag and what it did. A box's terminal line is the command or note as typed (its `$` or
 *  `#` kept); a box's lifecycle lines are left to /runs. The newest terminal line keeps its place: when newer graph
 *  events would push it out, it takes the oldest line's slot, still in time order. Spec 0079 (XR-H47): an agent
 *  message between runs is a message line, its receiver kept as `peer`; a message read from both runs is one line, the
 *  sender's. */
export function liveLog(events: readonly HubActivityEvent[], max = 6): LogLine[] {
  const msg = (e: HubActivityEvent) => (isAgentMessage(e) ? MESSAGE.exec(e.id) : null)
  const sent = new Set(events.map(msg).filter((m) => m?.[2] === 'out').map((m) => m![1]))
  const all = events.filter((e) => LOG_KINDS.has(e.kind) && (e.kind !== 'box_command' || e.line === 'terminal') && (msg(e)?.[2] !== 'in' || !sent.has(msg(e)![1])))
    .slice().sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
  const shown = all.slice(0, max)
  const term = all.find((e) => e.kind === 'box_command')
  if (max > 0 && term && !shown.includes(term)) shown.splice(max - 1, 1, term)
  return shown
    .map((e) => {
      const terminal = e.kind === 'box_command'
      const text = terminal && e.label.startsWith(`${e.agent}: `) ? e.label.slice(e.agent.length + 2) : e.label
      const message = isAgentMessage(e)
      return { id: e.id, at: e.at, time: e.at.slice(11, 19), tag: e.agent, verb: e.verb, text, terminal, href: e.href, message, peer: message ? e.peer : null }
    })
}

/** XR-H47: the beat sheet's role row as this graph's agents play it: READER (read a fact or a note), WRITER (asserted
 *  one), CHECKER (verified one) and REVIEW (a contradiction to settle). Each counts its events and names their agents. */
export const ROLES = [
  { id: 'reader', text: 'READER', verbs: ['reading'] },
  { id: 'writer', text: 'WRITER', verbs: ['asserting'] },
  { id: 'checker', text: 'CHECKER', verbs: ['verifying'] },
  { id: 'review', text: 'REVIEW', verbs: ['contradicting'] },
] as const
export function roleRow(events: readonly HubActivityEvent[]): { id: string; text: string; count: number; agents: string[] }[] {
  const facty = events.filter((e) => e.kind.startsWith('fact_') || e.kind === 'notebook_read')
  return ROLES.map((r) => {
    const mine = facty.filter((e) => (r.verbs as readonly string[]).includes(e.verb))
    return { id: r.id, text: r.text, count: mine.length, agents: [...new Set(mine.map((e) => e.agent))] }
  })
}

/** XR-H47: the citation matrix: the `rows` entities with the most active facts against the `cols` kinds of evidence most
 *  cited, each cell the number of that entity's active facts citing that kind. */
export interface CitationMatrix { cols: string[]; rows: { id: string; cells: number[] }[]; max: number; facts: number }
export function citationMatrix(facts: readonly Fact[], rows = 5, cols = 5): CitationMatrix {
  const active = facts.filter((f) => f.superseded_at === null)
  const kinds = new Map<string, number>(), subjects = new Map<string, number>()
  for (const f of active) {
    kinds.set(f.evidence.source_kind, (kinds.get(f.evidence.source_kind) ?? 0) + 1)
    subjects.set(f.subject_id, (subjects.get(f.subject_id) ?? 0) + 1)
  }
  const top = (m: Map<string, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, n).map(([k]) => k)
  const colIds = top(kinds, cols)
  const out = top(subjects, rows).map((id) => ({ id, cells: colIds.map((k) => active.filter((f) => f.subject_id === id && f.evidence.source_kind === k).length) }))
  return { cols: colIds, rows: out, max: Math.max(0, ...out.flatMap((r) => r.cells)), facts: active.length }
}

/** XR-H50: the distinct evidence sources (each evidence row's source_ref) the facts drawn cite: what the wiki compiles. */
export const sourcesFed = (facts: readonly Fact[]) => new Set(facts.map((f) => f.evidence.source_ref)).size
