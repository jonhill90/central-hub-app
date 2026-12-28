// The acpx subscription harnesses on the pages (spec 0044): the shapes /api/v1/workbench/harness/* answers, the two
// Quick Connect providers on /connect, and the pure helpers /connect, /chat and /runs/[runId] show them with. Nothing
// here reads or sends anything; the pages do, through workbench-api.ts, and harness-workers.ts holds the server's checks.
import type { AcpxHarness, WbChatContext } from './workbench-catalog'

/** Spec 0044: who holds a run (a loop-engine process), until when, and its last heartbeat; `none` when nobody has. */
export const LEASE_STATES = ['active', 'expired', 'released', 'ended', 'none'] as const
export interface RunLease { owner: string | null; expires_at: string | null; heartbeat_at: string | null; state: (typeof LEASE_STATES)[number] }

export type WorkerHarness = (typeof import('./workbench-control').WORKER_HARNESSES)[number]
export const WORKER_LABELS: Record<WorkerHarness, string> = {
  'claude-acpx': 'Claude ACPX', 'codex-acpx': 'Codex ACPX', 'gemini-acpx': 'Gemini ACPX',
  antigravity: 'Antigravity', hermes: 'Hermes', openclaw: 'OpenClaw', 'claude-code': 'Claude Code', codex: 'Codex',
}

export type WorkerState = 'online' | 'busy' | 'stale' | 'offline'
export interface WbHarnessWorker {
  worker_id: string; display_name: string; host_label: string; harnesses: WorkerHarness[]; status: 'online' | 'busy' | 'offline'
  state: WorkerState; active_job_id: string | null; last_heartbeat_at: string; heartbeat_age_seconds: number | null; created_at: string; updated_at: string
}
export interface WbHarnessQueue { queued: number; claimed: number; running: number; by_harness: Partial<Record<WorkerHarness, number>> }
export interface WbHarnessWorkers { workers: WbHarnessWorker[]; count: number; online: number; stale_after_seconds: number; queue: WbHarnessQueue }
export const JOB_STATUSES = ['queued', 'claimed', 'running', 'completed', 'failed', 'cancelled', 'expired'] as const
export type JobStatus = (typeof JOB_STATUSES)[number]
export const JOB_DONE: readonly JobStatus[] = ['completed', 'failed', 'cancelled', 'expired']
export interface WbHarnessJob {
  job_id: string; job_kind: 'chat' | 'loop_step'; harness: WorkerHarness; agent_id: string; thread_id: string | null; run_id: string | null; step_id: string | null
  status: JobStatus; prompt_chars: number; context: WbChatContext & { model_hint: string | null }; result_text: string | null; error_text: string | null
  tokens_in: number; tokens_out: number; duration_ms: number; claimed_by: string | null; progress_note: string | null
  lease_expires_at: string | null; heartbeat_at: string | null; created_at: string; updated_at: string; completed_at: string | null
}

/** What /connect read of the workers on the server: `off` (nothing read), `signed_out`, `viewer` (not an admin: nothing
 *  read, the card says the workers are an admin's), else `on` with the workers or why they cannot be read. */
export interface HarnessView { state: 'off' | 'signed_out' | 'viewer' | 'on'; workers: WbHarnessWorkers | null; note: string | null }

export const HARNESS_WORKERS_API = '/api/v1/workbench/harness/workers'
export const harnessJobPath = (id: string) => `/api/v1/workbench/harness/jobs/${encodeURIComponent(id)}`
/** How often /chat asks after a queued job, and for how long: about ten minutes, then it says so and stops. */
export const JOB_POLL_MS = 1500
export const JOB_POLL_MAX = 400

/** The two one-click subscription providers on /connect, each with its one model. */
export interface QuickHarness { provider_id: string; display_name: string; harness: AcpxHarness; model_id: string; plan: string }
export const QUICK_HARNESSES: QuickHarness[] = [
  { provider_id: 'claude-max-acpx', display_name: 'Claude Pro (acpx)', harness: 'claude-acpx', model_id: 'claude-max-acpx/default', plan: 'Claude Pro subscription' },
  { provider_id: 'codex-plus-acpx', display_name: 'Codex Pro (acpx)', harness: 'codex-acpx', model_id: 'codex-plus-acpx/default', plan: 'ChatGPT Pro subscription' },
]
/** The provider a Quick Connect saves: no secret_ref and no key_hint, since a subscription harness has no key. */
export const quickProviderBody = (q: QuickHarness) => ({ provider_id: q.provider_id, display_name: q.display_name, kind: 'acpx_harness', base_url: `acpx://${q.harness}`, secret_ref: null, key_hint: null })
/** Its model: the harness's own default, unpriced (a subscription is not billed by the token). */
export const quickModelBody = (q: QuickHarness) => ({ model_id: q.model_id, provider_id: q.provider_id, display_name: `${q.display_name} default`, capabilities: [], input_cost_per_mtok: null, output_cost_per_mtok: null })

export const WORKER_STATE_LABELS: Record<WorkerState, string> = { online: 'online', busy: 'busy', stale: 'stale', offline: 'offline' }
export const WORKER_START = 'python -m loop_engine worker --hub-url … --token-file … --worker-id agent-box-1 --harnesses claude-acpx,codex-acpx'

/** A heartbeat's age as "12s ago", "4m ago" or "2h ago"; "never" when there is none. */
export function heartbeatAge(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return 'never'
  if (seconds < 60) return `${Math.floor(seconds)}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86_400)}d ago`
}

/** Seconds from one ISO time to `now` (ms), or null when the time cannot be read. */
export function ageSeconds(iso: string | null, now: number): number | null {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isNaN(t) ? null : Math.max(0, Math.round((now - t) / 1000))
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** A reply's provenance pill: "3 skills · 4 facts · ontology v2.0", and "via claude-acpx" for a harness turn. */
export function provenanceText(c: WbChatContext, harness?: string | null): string {
  return [plural(c.skills_injected, 'skill'), plural(c.facts_injected, 'fact'), `ontology v${c.ontology_version}`, ...(harness ? [`via ${harness}`] : [])].join(' · ')
}

/** The pill's accessible name: every skill by its slug, the facts and the ontology, and the harness. */
export function provenanceTitle(c: WbChatContext, harness?: string | null): string {
  const skills = c.skills.length ? `Skills injected: ${c.skills.join(', ')}` : 'No skill injected'
  return `${skills}. ${plural(c.facts_injected, 'fact')} injected. Ontology ${c.ontology_version}.${harness ? ` Run via ${harness}.` : ''}`
}

/** What a pending reply says while its job is queued or running. */
export function pendingText(harness: string, status: JobStatus | 'queued' | 'claimed' | 'running', worker: string | null): string {
  if (status === 'queued') return `Queued for ${harness}: waiting for a worker…`
  return `Running via ${harness}${worker ? ` on ${worker}` : ''}…`
}

/** Spec 0044: the origin loop-engine gave a step (run-diagnostics.ts's StepOrigin), found by its index and node. */
export function originOf<T extends { step_index: number; node_id: string }>(origins: readonly T[], s: { step_index: number; node_id: string }): T | undefined {
  return origins.find((o) => o.step_index === s.step_index && o.node_id === s.node_id)
}
