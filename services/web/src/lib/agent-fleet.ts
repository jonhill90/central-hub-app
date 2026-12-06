// /agents' Agent Fleet Studio, starter blueprints and /agents/[agent]'s 20-segment stat sheet (spec 0051). Pure: the
// page passes in what it read, nothing is read, written or made up here. A fleet card's scene says the agent's status
// (running: a radar sweep; paused: a heartbeat; draft: an orbit; idle: still rings). A blueprint is a built-in starter,
// never a saved row: using one only fills a form, and saving it is the same admin-only call as typing it by hand. Each
// measure on the stat sheet is a share of something read (20 segments, 5% each) with the count it comes from, and says
// "unmeasured" when there is nothing to count.
import { TEMPLATES, type AgentTemplate, type WbAgent, type WbConnector, type WbModel, type WbProvider } from './workbench-catalog'
import { agentSlug, type BrandSlug } from './brand-icons'
import { IMAGE_PRESETS, emptyDraft, type TemplateDraft } from './box-template-preview'
import type { Fact, RunSummary } from './hub'

// --- the fleet ------------------------------------------------------------------------------------------------------------

export type FleetScene = 'radar' | 'heartbeat' | 'orbit' | 'rings'
export const SCENE_OF: Record<WbAgent['status'], FleetScene> = { running: 'radar', paused: 'heartbeat', draft: 'orbit', idle: 'rings' }
export const SCENE_LABEL: Record<FleetScene, string> = { radar: 'sweeping: running', heartbeat: 'pulse: paused', orbit: 'orbit: draft', rings: 'rings: idle' }

export interface FleetChip { kind: 'skill' | 'connector' | 'box' | 'tool'; label: string }
export interface FleetCard {
  id: string; name: string; handle: string; role: string; status: WbAgent['status']; scene: FleetScene
  slug: BrandSlug | null; model: string | null
  chips: FleetChip[]
  /** How many skills, tools and connectors the agent has beyond the chips shown. */
  more: number
}

const CHIP_MAX = 5

/** One card per agent, in the roster's order: its scene, brand mark, model and its attached skills, connectors and box. */
export function fleetCards(agents: readonly WbAgent[], models: readonly WbModel[] | null, providers: readonly WbProvider[] | null, connectors: readonly WbConnector[] | null = null): FleetCard[] {
  return agents.map((a) => {
    const names = new Map((connectors ?? []).map((c) => [c.id, c.name]))
    const all: FleetChip[] = [
      ...(a.box_runtime && a.box_runtime !== 'none' ? [{ kind: 'box' as const, label: `${a.box_runtime} · ${a.box_target}` }] : []),
      ...(a.connector_ids ?? []).map((id) => ({ kind: 'connector' as const, label: names.get(id) ?? id })),
      ...(a.skills ?? []).map((s) => ({ kind: 'skill' as const, label: s })),
      ...(a.tools ?? []).map((t) => ({ kind: 'tool' as const, label: t })),
    ]
    return {
      id: a.agent_id, name: a.display_name, handle: a.handle, role: a.role, status: a.status, scene: SCENE_OF[a.status] ?? 'rings',
      slug: agentSlug(a, models, providers), model: a.primary_model, chips: all.slice(0, CHIP_MAX), more: Math.max(0, all.length - CHIP_MAX),
    }
  })
}

/** How many agents are in each scene, for the fleet's header line. */
export function fleetCounts(cards: readonly Pick<FleetCard, 'scene'>[]): Record<FleetScene, number> {
  const out: Record<FleetScene, number> = { radar: 0, heartbeat: 0, orbit: 0, rings: 0 }
  for (const c of cards) out[c.scene]++
  return out
}

// --- starter blueprints -----------------------------------------------------------------------------------------------

export interface AgentBlueprint {
  template: AgentTemplate
  /** What the New Agent drawer is filled with; the person may change any of it before Create. */
  prefill: { agent_id: string; display_name: string; handle: string }
  skills: string[]; tools: string[]; rules: number
}

/** The New Agent drawer's own templates as one-click blueprints: the same data, a suggested id, name and handle. */
export const STARTER_BLUEPRINTS: readonly AgentBlueprint[] = TEMPLATES.filter((t) => t.id !== 'blank').map((t) => ({
  template: t,
  prefill: { agent_id: `${t.id}-1`, display_name: `${t.label} One`, handle: `@${t.id}-1` },
  skills: (t.fields.skills as string[] | undefined) ?? [], tools: (t.fields.tools as string[] | undefined) ?? [], rules: ((t.fields.rules as string[] | undefined) ?? []).length,
}))

export interface BoxBlueprint { id: string; label: string; summary: string; draft: TemplateDraft }
const image = (label: string) => IMAGE_PRESETS.find((p) => p.label === label)?.image ?? IMAGE_PRESETS[0].image

/** Three built-in box templates, each a draft the builder loads unsaved; every one passes the builder's own checks. */
export const BOX_STARTER_BLUEPRINTS: readonly BoxBlueprint[] = [
  { id: 'coding-workspace', label: 'Coding workspace', summary: 'A keep-alive Node workspace only loop-engine reaches', draft: {
    ...emptyDraft(image('Node 22 slim')), name: 'coding-workspace', description: 'A keep-alive workspace for a coding agent: the hub reaches it, nothing else does.',
    command: ['sleep', '7200'], cpu_millicores: 1000, memory_mb: 2048, ephemeral_mb: 4096, timeout_seconds: 7200, egress_policy: 'loop_engine_only',
  } },
  { id: 'research-sandbox', label: 'Research sandbox', summary: 'Python with HTTPS to github.com and pypi.org only', draft: {
    ...emptyDraft(image('Python 3.12 slim')), name: 'research-sandbox', description: 'Reads public sources over HTTPS: github.com and pypi.org, nothing else.',
    cpu_millicores: 500, memory_mb: 1024, ephemeral_mb: 2048, timeout_seconds: 3600, egress_policy: 'https_allowlist', allowed_hosts: ['github.com', 'pypi.org'],
  } },
  { id: 'offline-judge', label: 'Offline judge', summary: 'Debian with no network at all, for blind checks', draft: {
    ...emptyDraft(image('Debian 12 slim')), name: 'offline-judge', description: 'A blind judge: no egress at all, small and short-lived.',
    cpu_millicores: 250, memory_mb: 256, ephemeral_mb: 512, timeout_seconds: 900, egress_policy: 'deny_all',
  } },
]

// --- the 20-segment stat sheet (1451) -----------------------------------------------------------------------------------

export const SEGMENTS = 20
export const STAT_KEYS = ['evidence', 'speed', 'tools', 'policy', 'completion'] as const
export type StatKey = (typeof STAT_KEYS)[number]
export const STAT_LABELS: Record<StatKey, string> = { evidence: 'Evidence Rigor', speed: 'Speed', tools: 'Tool Coverage', policy: 'Policy Compliance', completion: 'Completion Rate' }

export type StatLine = { key: StatKey; label: string; measured: true; segments: number; basis: string } | { key: StatKey; label: string; measured: false; segments: 0; basis: string }
export interface StatInput {
  /** The facts about the agent, and the runs those facts link to it (agent-character.ts). */
  facts: readonly Pick<Fact, 'trust_grade'>[]
  runs: readonly Pick<RunSummary, 'status' | 'created_at' | 'finished_at'>[]
  /** The sheet's fields filled against all its fields. */
  fieldsKnown: { known: number; total: number }
}

/** A share as whole segments of 20 (round half up), always 0..20. */
export const toSegments = (part: number, whole: number) => (whole > 0 ? Math.max(0, Math.min(SEGMENTS, Math.round((part / whole) * SEGMENTS))) : 0)

const DONE = new Set(['DELIVERED', 'FAILED', 'ABORTED'])
const HOUR = 3_600_000
const off = (key: StatKey, basis: string): StatLine => ({ key, label: STAT_LABELS[key], measured: false, segments: 0, basis })
const on = (key: StatKey, segments: number, basis: string): StatLine => ({ key, label: STAT_LABELS[key], measured: true, segments, basis })

/** Five measures, each from rows read on this request. A finished run is DELIVERED, FAILED or ABORTED. */
export function statSheet(i: StatInput): StatLine[] {
  const backed = i.facts.filter((f) => f.trust_grade === 'measured_live' || f.trust_grade === 'sourced').length
  const done = i.runs.filter((r) => DONE.has(r.status))
  const delivered = done.filter((r) => r.status === 'DELIVERED').length
  const aborted = done.filter((r) => r.status === 'ABORTED').length
  const durations = done.map((r) => (r.finished_at ? Date.parse(r.finished_at) - Date.parse(r.created_at) : NaN)).filter((d) => Number.isFinite(d) && d >= 0).sort((a, b) => a - b)
  const median = durations.length ? durations[Math.floor((durations.length - 1) / 2)] : null
  const runsNote = 'no finished run is linked to this agent by a fact'
  return [
    i.facts.length ? on('evidence', toSegments(backed, i.facts.length), `${backed} of ${i.facts.length} facts about it are measured_live or sourced`) : off('evidence', 'no fact about this agent was read'),
    // Within an hour fills every segment; each further hour takes one away, down to none at 21 hours or more.
    median !== null ? on('speed', Math.max(0, Math.min(SEGMENTS, SEGMENTS + 1 - Math.ceil(Math.max(median, 1) / HOUR))), `median ${fmtDuration(median)} over ${durations.length} finished ${durations.length === 1 ? 'run' : 'runs'}; within 1 h fills all 20, each further hour one less`) : off('speed', runsNote),
    i.fieldsKnown.total ? on('tools', toSegments(i.fieldsKnown.known, i.fieldsKnown.total), `${i.fieldsKnown.known} of ${i.fieldsKnown.total} sheet fields (tools, skills, authority) are filled`) : off('tools', 'the sheet has no fields'),
    done.length ? on('policy', toSegments(done.length - aborted, done.length), `${done.length - aborted} of ${done.length} finished runs ended without an abort (a stop at a ceiling or a gate)`) : off('policy', runsNote),
    done.length ? on('completion', toSegments(delivered, done.length), `${delivered} of ${done.length} finished runs delivered`) : off('completion', runsNote),
  ]
}

export function fmtDuration(ms: number): string {
  const m = Math.round(ms / 60000)
  if (m < 1) return 'under 1 min'
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60), r = m % 60
  return r ? `${h} h ${r} min` : `${h} h`
}
