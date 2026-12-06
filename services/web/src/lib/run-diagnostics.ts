// A run's diagnosis on /runs/[runId] (spec 0040): loop-engine's GET /runs/<id> answers `diagnostics`, its stall
// assessment and its fault localization (fault_localization.py: the first deviating step, the trusted nodes upstream,
// the affected subgraph and the recovery frontier to resume from), and `run.dry_run`. This module asks for it through
// loop-control.ts's `call`, under the reads' rules (off: no cookie read and no call; a valid session, else none), and
// keeps only the fields named here, each checked: node ids, states, counts and a one-line summary, never a step's output.
//
// Spec 0044: the same answer names the run's lease (`run.lease`: owner, expiry, heartbeat and state) and, for each step,
// whether a deterministic engine decided it (`engine`: blast_radius or contradictions) or an acpx harness ran it.
import { call, callDeps, checkRunId, configured, sessionFrom, type Deps } from './loop-control'
import { LEASE_STATES, type RunLease } from './acpx'

export const STALL_STATES = ['moving', 'stalled_unacknowledged', 'stalled_already_escalated', 'unreadable'] as const
export const RECOVERY_ACTIONS = ['retry', 'rework', 'decide'] as const
export type StallState = (typeof STALL_STATES)[number]
export type RecoveryAction = (typeof RECOVERY_ACTIONS)[number]

export interface RunStall { state: StallState; stalled: boolean; active: boolean; idle_steps: number; threshold: number; reason: string }
export interface Deviation { node_id: string; step_index: number | null; status: string; verdict: string | null; kind: string | null; panel: string | null }
export interface FaultLocalization {
  first_deviation_node: string | null; first_deviation: Deviation | null; trusted_nodes: string[]; affected_nodes: string[]
  recovery_frontier_node: string | null; recovery_action: RecoveryAction | null; checkpoint_next_node: string | null
  basis: 'graph' | 'steps'; summary: string
}
export const STEP_ENGINES = ['blast_radius', 'contradictions'] as const
export type StepEngine = (typeof STEP_ENGINES)[number]
/** Spec 0044: how a step was decided: a deterministic engine, or a model run through an acpx harness. */
export interface StepOrigin { step_index: number; node_id: string; engine: StepEngine | null; harness: string | null }
export interface RunDiagnostics {
  dry_run: boolean | null; stall: RunStall; fault: FaultLocalization
  /** Spec 0044; null and empty from a loop-engine before it. */
  lease: RunLease | null; origins: StepOrigin[]
}

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const NODE = /^[a-z][a-z0-9_]{0,63}$/
const node = (v: unknown): v is string => typeof v === 'string' && NODE.test(v)
const nodeOrNull = (v: unknown): v is string | null => v === null || node(v)
const nodes = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 256 && v.every(node)
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000
// eslint-disable-next-line no-control-regex
const line = (v: unknown, max = 300): string | null => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, max) : null)
const STATUSES = ['ok', 'crash', 'timeout', 'malformed']
const VERDICTS = ['PASS', 'FAIL', 'BLOCKED', 'ESCALATE', 'YES', 'NO']
const KINDS = ['worker', 'judge', 'script', 'diamond', 'ask', 'deliver', 'abort', 'panel']
const OWNER = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/
const HARNESS = /^(claude|codex|gemini)-acpx$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
const timeOrNull = (v: unknown): v is string | null => v === null || (typeof v === 'string' && TIME.test(v))

/** Spec 0044: the run's lease, checked; null when loop-engine sent none or one that is not that shape. */
export function leaseOut(v: unknown): RunLease | null {
  if (!isObj(v) || !(v.owner === null || (typeof v.owner === 'string' && OWNER.test(v.owner))) || !timeOrNull(v.expires_at) || !timeOrNull(v.heartbeat_at)) return null
  if (!(LEASE_STATES as readonly unknown[]).includes(v.state)) return null
  return { owner: v.owner as string | null, expires_at: v.expires_at, heartbeat_at: v.heartbeat_at, state: v.state as RunLease['state'] }
}

/** Spec 0044: each step an engine decided or a harness ran; steps that are neither, or not that shape, are left out. */
export function originsOut(v: unknown): StepOrigin[] {
  if (!Array.isArray(v)) return []
  const out: StepOrigin[] = []
  for (const s of v.slice(0, 500)) {
    if (!isObj(s) || !count(s.step_index) || !node(s.node_id)) continue
    const engine = (STEP_ENGINES as readonly unknown[]).includes(s.engine) ? s.engine as StepEngine : null
    const harness = typeof s.harness === 'string' && HARNESS.test(s.harness) ? s.harness : null
    if (engine || harness) out.push({ step_index: s.step_index, node_id: s.node_id, engine, harness })
  }
  return out
}

/** loop-engine's GET /runs/<id> answer's diagnosis, kept to these fields and checked; null when it is not that shape. */
export function diagnosticsOut(r: unknown): RunDiagnostics | null {
  if (!isObj(r) || !isObj(r.diagnostics) || !isObj(r.diagnostics.stall) || !isObj(r.diagnostics.fault_localization)) return null
  const s = r.diagnostics.stall
  const f = r.diagnostics.fault_localization
  if (!(STALL_STATES as readonly unknown[]).includes(s.state) || typeof s.stalled !== 'boolean' || typeof s.active !== 'boolean') return null
  if (!count(s.idle_steps) || !count(s.threshold)) return null
  if (!nodeOrNull(f.first_deviation_node) || !nodes(f.trusted_nodes) || !nodes(f.affected_nodes) || !nodeOrNull(f.recovery_frontier_node)) return null
  if (f.recovery_action !== null && !(RECOVERY_ACTIONS as readonly unknown[]).includes(f.recovery_action)) return null
  if (!nodeOrNull(f.checkpoint_next_node) || (f.basis !== 'graph' && f.basis !== 'steps')) return null
  let deviation: Deviation | null = null
  if (f.first_deviation !== null && f.first_deviation !== undefined) {
    const d = f.first_deviation
    if (!isObj(d) || !node(d.node_id) || !(d.step_index === null || count(d.step_index)) || !STATUSES.includes(String(d.status))) return null
    if (!(d.verdict === null || VERDICTS.includes(String(d.verdict))) || !(d.kind === null || KINDS.includes(String(d.kind))) || !nodeOrNull(d.panel ?? null)) return null
    deviation = { node_id: d.node_id, step_index: d.step_index as number | null, status: d.status as string, verdict: d.verdict as string | null, kind: d.kind as string | null, panel: (d.panel ?? null) as string | null }
  }
  const dry = isObj(r.run) && typeof r.run.dry_run === 'boolean' ? r.run.dry_run : null
  return {
    dry_run: dry, lease: isObj(r.run) ? leaseOut(r.run.lease) : null, origins: originsOut(r.steps),
    stall: { state: s.state as StallState, stalled: s.stalled, active: s.active, idle_steps: s.idle_steps as number, threshold: s.threshold as number, reason: line(s.reason) ?? '' },
    fault: {
      first_deviation_node: f.first_deviation_node, first_deviation: deviation, trusted_nodes: [...f.trusted_nodes], affected_nodes: [...f.affected_nodes],
      recovery_frontier_node: f.recovery_frontier_node, recovery_action: f.recovery_action as RecoveryAction | null,
      checkpoint_next_node: f.checkpoint_next_node, basis: f.basis, summary: line(f.summary) ?? '',
    },
  }
}

export const DIAGNOSIS_OFF = 'The diagnosis is read from loop-engine, and loop control is off (LOOP_ENGINE_API_URL is not set).'

/** The run's diagnosis for its page, or why there is none: off (no cookie read, no call), signed out (no call), or a
 *  refused or unreadable answer. */
export async function runDiagnostics(runId: string, cookie: () => string | undefined, deps: Deps = {}): Promise<{ diagnostics: RunDiagnostics | null; note: string }> {
  const env = deps.env ?? process.env
  if (!configured(env)) return { diagnostics: null, note: DIAGNOSIS_OFF }
  if (!sessionFrom(cookie(), env, deps.now)) return { diagnostics: null, note: 'Sign in to read the diagnosis.' }
  try {
    const a = await call(`/runs/${encodeURIComponent(checkRunId(runId))}`, null, callDeps(env, deps))
    const d = a.body.ok === true ? diagnosticsOut(a.body.result) : null
    if (d) return { diagnostics: d, note: '' }
    return { diagnostics: null, note: a.body.ok === true ? 'loop-engine\'s diagnosis could not be read.' : `loop-engine answered: ${String(a.body.error ?? 'no diagnosis')}.` }
  } catch {
    return { diagnostics: null, note: 'loop-engine could not be reached for the diagnosis.' }
  }
}
