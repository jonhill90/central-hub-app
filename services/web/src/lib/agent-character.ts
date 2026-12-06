// An agent's character spec and stat sheet (spec 0030), worked out on read from its sheet as the data client serves it,
// the catalog, and the runs and facts when they can be read. Nothing is made up: a character section the sheet does not
// fill is { present: false }; a live count whose source is closed or failing is { known: false }; and no number is a
// level, rating or score (spec 0002). Server-only: the fingerprint uses node:crypto, so components import only types.
import { createHash } from 'node:crypto'
import type { AgentView, Field } from './sheet'
import type { Catalog } from './types'
import type { Fact, FactAnswer, RunList, RunSummary } from './hub'
import { known, unknown, type Metric } from './command-center'

export const AGENT_TABS = ['spec', 'stats', 'activity', 'raw'] as const
export type AgentTab = (typeof AGENT_TABS)[number]
/** ?tab= as one of the four tabs; the character spec otherwise. */
export const agentTab = (v: unknown): AgentTab => ((AGENT_TABS as readonly unknown[]).includes(v) ? (v as AgentTab) : 'spec')

export const CHARACTER_KEYS = ['soul', 'rules', 'skills', 'tools', 'autonomy'] as const
export type CharacterKey = (typeof CHARACTER_KEYS)[number]

/** Which of the sheet's sections, and which of their fields, fill each character section; and the note headings that do too. */
const SOURCES: Record<CharacterKey, { title: string; from: { section: string; labels?: string[] }[]; headings: RegExp }> = {
  soul: { title: 'Soul', from: [{ section: 'Identity', labels: ['purpose', 'owner'] }, { section: 'Interface and handoff', labels: ['accepts', 'returns'] }], headings: /^(soul|identity|purpose)\b/i },
  rules: { title: 'Rules', from: [{ section: 'Authority (ceiling)', labels: ['sandbox', 'read', 'write', 'needs approval'] }], headings: /^(rules|guardrails)\b/i },
  skills: { title: 'Skills', from: [{ section: 'Capabilities' }], headings: /^skills\b/i },
  tools: { title: 'Tools', from: [{ section: 'Equipment' }], headings: /^tools\b/i },
  autonomy: { title: 'Autonomy', from: [{ section: 'Authority (ceiling)', labels: ['network'] }, { section: 'Coordination and lifecycle' }, { section: 'Budgets', labels: ['on exhaustion'] }], headings: /^(autonomy|scope)\b/i },
}

export interface CharacterSection { key: CharacterKey; title: string; present: boolean; fields: Field[]; note: string | null }
export interface Activity { at: string; kind: 'fact' | 'run'; title: string; detail: string; href: string | null; grade?: Fact['trust_grade']; status?: RunSummary['status'] }
export interface AgentCharacter {
  id: string; name: string; purpose: string; revision: string; owner: string
  /** sha256 of the sheet as the data client serves it (its sections and notes, keys sorted), or null. */
  fingerprint: string | null
  sections: CharacterSection[]
  stats: {
    coverage: { defined: number; total: number }
    fieldsKnown: { known: number; total: number }
    tools: number; methods: number; approvalGates: number
    /** The areas and rooms whose owner is the agent, or not known when the catalog cannot be read. */
    rooms: { known: true; list: { id: string; name: string; href: string }[] } | { known: false; detail: string }
    runs: Metric; linkedRuns: Metric; facts: Metric
  }
  activity: Activity[]
  /** Spec 0051: the rows the 20-segment stat sheet measures: the facts about the agent and the runs they link to it. */
  linked: { facts: Pick<Fact, 'trust_grade'>[]; runs: Pick<RunSummary, 'status' | 'created_at' | 'finished_at'>[] }
}

/** A value that says nothing: absent, unknown or an empty list. */
export const blank = (v: string) => v === 'unknown' || v === 'none listed' || v === ''

/** The notes' Markdown sections, by heading text. */
export function noteSections(notes: string): { heading: string; body: string }[] {
  const out: { heading: string; body: string }[] = []
  let cur: { heading: string; body: string[] } | null = null
  for (const line of notes.split('\n')) {
    const m = /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(line)
    if (m) { if (cur) out.push({ heading: cur.heading, body: cur.body.join('\n').trim() }); cur = { heading: m[1], body: [] } }
    else if (cur) cur.body.push(line)
  }
  if (cur) out.push({ heading: cur.heading, body: cur.body.join('\n').trim() })
  return out
}

const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sorted(x)])) : v)

export function fingerprint(agent: AgentView): string | null {
  try { return createHash('sha256').update(JSON.stringify(sorted(agent))).digest('hex') } catch { return null }
}

export function characterSections(agent: AgentView): CharacterSection[] {
  const notes = noteSections(agent.notes)
  return CHARACTER_KEYS.map((key) => {
    const src = SOURCES[key]
    const fields = src.from.flatMap(({ section, labels }) => {
      const s = agent.sections.find((x) => x.title === section)
      return s ? s.fields.filter((f) => !labels || labels.includes(f.label)) : []
    })
    const note = notes.find((n) => src.headings.test(n.heading) && n.body)?.body ?? null
    return { key, title: src.title, present: fields.some((f) => !blank(f.value)) || note !== null, fields, note }
  })
}

const field = (agent: AgentView, section: string, label: string) => agent.sections.find((s) => s.title === section)?.fields.find((f) => f.label === label)?.value ?? 'unknown'
/** The items of a list the sheet view joined with '; ' (an empty or unknown list has none). */
const items = (v: string) => (blank(v) ? [] : v.split('; ').filter(Boolean))

/** A fact is about the agent when its subject is agent:<id>, or its object is the id, agent:<id> or the name. */
export function factsAbout(agent: Pick<AgentView, 'id' | 'name'>, facts: Fact[]): Fact[] {
  const names = new Set([agent.id, `agent:${agent.id}`, agent.name].map((s) => s.toLowerCase()))
  return facts.filter((f) => f.subject_id.toLowerCase() === `agent:${agent.id}`.toLowerCase() || names.has(f.object_value.toLowerCase()))
}

/** A run is linked when a fact about the agent has the run as its subject (run:<id> or loop-run:<id>). */
export function linkedRunIds(facts: Fact[]): Set<string> {
  const ids = new Set<string>()
  for (const f of facts) { const m = /^(?:loop-)?run:(.+)$/.exec(f.subject_id); if (m) ids.add(m[1]) }
  return ids
}

export function buildAgentCharacter(agent: AgentView, catalog: Catalog | null, runs: RunList | null, facts: FactAnswer | null): AgentCharacter {
  const sections = characterSections(agent)
  const all = agent.sections.flatMap((s) => s.fields)
  const owner = field(agent, 'Identity', 'owner')
  const who = new Set([agent.id, agent.name].map((s) => s.toLowerCase()))
  const rooms: AgentCharacter['stats']['rooms'] = catalog ? { known: true, list: [
    ...catalog.areas.filter((a) => who.has(a.owner.toLowerCase())).map((a) => ({ id: a.id, name: a.name, href: `/areas/${a.id}` })),
    ...catalog.rooms.filter((r) => who.has(r.owner.toLowerCase())).map((r) => ({ id: r.id, name: r.name, href: `/rooms/${r.id}` })),
  ] } : { known: false, detail: 'the catalog cannot be read' }
  const about = facts && facts.available ? factsAbout(agent, facts.facts) : []
  const linked = linkedRunIds(about)
  const runList = runs && runs.available ? runs.runs : null
  const mine = runList ? runList.filter((r) => linked.has(r.run_id)) : []
  const factsMetric = !facts ? unknown('the fact graph cannot be read') : !facts.available ? unknown(facts.reason)
    : known(about.length, `of ${facts.count} facts read${facts.truncated ? `, the first ${facts.limit}` : ''}`)
  const runsMetric = !runs ? unknown('the runs cannot be read') : !runs.available ? unknown(runs.detail)
    : known(runs.count, `loop-engine runs read${runs.truncated ? `, the newest ${runs.limit}` : ''}; a run names no agent`)
  const linkedMetric = !runList ? unknown(!runs ? 'the runs cannot be read' : 'the runs cannot be read here')
    : !facts || !facts.available ? unknown('runs are linked through facts, which cannot be read')
    : known(mine.length, 'linked by a fact about this agent')
  const activity: Activity[] = [
    ...about.map((f): Activity => ({ at: f.recorded_at, kind: 'fact', title: `${f.subject_id} ${f.predicate} = ${f.object_value}`, detail: `${f.evidence.source_kind}: ${f.evidence.source_ref}`, href: `/facts?${new URLSearchParams({ subject: f.subject_id, view: 'cells' })}`, grade: f.trust_grade })),
    ...mine.map((r): Activity => ({ at: r.updated_at, kind: 'run', title: r.run_id, detail: `${r.graph_id}${r.final_node ? ` at ${r.final_node}` : ''}`, href: `/runs/${encodeURIComponent(r.run_id)}`, status: r.status })),
  ].sort((a, b) => b.at.localeCompare(a.at) || a.title.localeCompare(b.title))
  return {
    id: agent.id, name: agent.name, purpose: agent.purpose, revision: agent.revision, owner,
    fingerprint: fingerprint(agent),
    sections,
    stats: {
      coverage: { defined: sections.filter((s) => s.present).length, total: sections.length },
      fieldsKnown: { known: all.filter((f) => !blank(f.value)).length, total: all.length },
      tools: items(field(agent, 'Equipment', 'tools')).length,
      methods: items(field(agent, 'Capabilities', 'methods')).length + items(field(agent, 'Capabilities', 'skills')).length,
      approvalGates: items(field(agent, 'Authority (ceiling)', 'needs approval')).length,
      rooms, runs: runsMetric, linkedRuns: linkedMetric, facts: factsMetric,
    },
    activity,
    linked: { facts: about.map((f) => ({ trust_grade: f.trust_grade })), runs: mine.map((r) => ({ status: r.status, created_at: r.created_at, finished_at: r.finished_at })) },
  }
}
