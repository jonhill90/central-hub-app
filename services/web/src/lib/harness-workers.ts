// /api/v1/workbench/harness/* (spec 0044): the acpx workers that run subscription harnesses (Claude Max, ChatGPT Plus)
// off the cluster, and one harness job, read from `loop-engine serve`'s GET /workbench/harness/workers and
// /workbench/harness/jobs/<id>. A worker registers, polls, heartbeats and completes against loop-engine itself; this
// app never proxies those. The order is the chat threads' (workbench-chat.ts): admins only even to read, since a job
// names an admin's thread and its reply.
//
// 1. off: with LOOP_ENGINE_API_URL unset it answers 503 `loop_control_not_configured` and makes no call;
// 2. a valid session (401) of a group in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403;
// 3. no query, and the job id hj- and 8 to 64 lower-case hex digits, else 400;
// 4. one GET; its answer rebuilt to the contract's fields, each checked, else 502 `loop_api_bad_response`.
//
// A job's prompt is never sent by loop-engine and never passed on; its reply and error text are, cut to 32,000 and 300
// characters, since the page that polls it shows the reply once it is kept in the thread.
import { SESSION_COOKIE } from './auth/guard'
import type { HarnessView, WbHarnessWorkers } from './acpx'
import { Refused, call, callDeps, configured, cookieValue, isAdmin, sessionFrom, type Answer, type Deps, type Reason } from './loop-control'
import { WORKER_HARNESSES, MODEL_ID, SLUG, WB_REASONS, chars, isObj, looksLikeAKey, refusal, type WbReason } from './workbench-control'

type Json = Record<string, unknown>
export type HarnessOp = 'workers' | 'job'
export const JOB_ID = /^hj-[0-9a-f]{8,64}$/
const THREAD_ID = /^ct-[0-9a-f]{8,64}$/ // workbench-chat.ts's, restated so neither module imports the other's id rules
export const WORKER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
const HOST_LABEL = /^[a-z0-9._-]{1,64}$/
const SKILL = /^[a-z0-9][a-z0-9._-]{0,63}$/
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const STEP_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const VERSION = /^[0-9]{1,3}(\.[0-9]{1,3}){1,2}$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
const WORKERS_MAX = 200
export const WORKER_STATUSES = ['online', 'busy', 'offline'] as const
export const WORKER_STATES = ['online', 'busy', 'stale', 'offline'] as const
export const JOB_STATUSES = ['queued', 'claimed', 'running', 'completed', 'failed', 'cancelled', 'expired'] as const
const CONTROL_BUT_LINES = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u

const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }
const int = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
const time = (v: unknown): v is string => typeof v === 'string' && TIME.test(v)
const timeOrNull = (v: unknown) => v === null || time(v)
const harness = (v: unknown) => (WORKER_HARNESSES as readonly unknown[]).includes(v)
const idOrNull = (v: unknown, re: RegExp) => v === null || (typeof v === 'string' && re.test(v))
const pick = (r: Json, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, r[k]]))
/** One line of a worker's or job's own words: no control character, no URL-like key, at most `max` characters. */
const line = (v: unknown, max: number): v is string => typeof v === 'string' && chars(v) <= max && !/[\p{Cc}\p{Cs}]/u.test(v) && !looksLikeAKey(v)

/** What loop-engine injected into a prompt (spec 0044): counts, the ontology's version and the skills by slug; with
 *  `hint`, a job's model hint too. Null when it is not that shape. */
export function contextOut(r: unknown, hint = false): Json | null {
  if (!isObj(r) || !int(r.skills_injected) || !int(r.facts_injected) || typeof r.ontology_version !== 'string' || !VERSION.test(r.ontology_version)) return null
  if (!Array.isArray(r.skills) || r.skills.length > 64 || !r.skills.every((s) => typeof s === 'string' && SKILL.test(s))) return null
  const out: Json = { skills_injected: r.skills_injected, facts_injected: r.facts_injected, ontology_version: r.ontology_version, skills: [...r.skills] }
  if (isObj(r.operator_profile) && int(r.operator_profile.bytes) && int(r.operator_profile.hard) && int(r.operator_profile.soft)) {
    out.operator_profile = { bytes: r.operator_profile.bytes, hard: r.operator_profile.hard, soft: r.operator_profile.soft }
  }
  if (isObj(r.stop_gate) && (r.stop_gate.verdict === 'PASS' || r.stop_gate.verdict === 'REJECT' || r.stop_gate.verdict === 'UNCHECKED') && int(r.stop_gate.checked)) {
    out.stop_gate = r.stop_gate as Json
  }
  if (hint) {
    if (!(r.model_hint === null || (typeof r.model_hint === 'string' && MODEL_ID.test(r.model_hint)))) return null
    out.model_hint = r.model_hint
  }
  return out
}

export function workerOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = typeof r.worker_id === 'string' && WORKER_ID.test(r.worker_id) && line(r.display_name, 128) && chars(r.display_name as string) >= 1
    && typeof r.host_label === 'string' && HOST_LABEL.test(r.host_label) && Array.isArray(r.harnesses) && r.harnesses.length <= WORKER_HARNESSES.length && r.harnesses.every(harness)
    && (WORKER_STATUSES as readonly unknown[]).includes(r.status) && (WORKER_STATES as readonly unknown[]).includes(r.state)
    && idOrNull(r.active_job_id, JOB_ID) && time(r.last_heartbeat_at) && (r.heartbeat_age_seconds === null || int(r.heartbeat_age_seconds))
    && time(r.created_at) && time(r.updated_at)
  return ok ? { ...pick(r, ['worker_id', 'display_name', 'host_label', 'status', 'state', 'active_job_id', 'last_heartbeat_at', 'heartbeat_age_seconds', 'created_at', 'updated_at']), harnesses: [...new Set(r.harnesses as string[])] } : null
}

export function queueOut(r: unknown): Json | null {
  if (!isObj(r) || !int(r.queued) || !int(r.claimed) || !int(r.running) || !isObj(r.by_harness)) return null
  const by = r.by_harness
  if (!Object.entries(by).every(([k, n]) => harness(k) && int(n))) return null
  return { queued: r.queued, claimed: r.claimed, running: r.running, by_harness: Object.fromEntries(WORKER_HARNESSES.filter((h) => h in by).map((h) => [h, by[h]])) }
}

export function workersOut(r: unknown): Json | null {
  if (!isObj(r) || !Array.isArray(r.workers) || r.workers.length > WORKERS_MAX || !int(r.online) || !int(r.stale_after_seconds)) return null
  const workers = r.workers.map(workerOut)
  const queue = queueOut(r.queue)
  if (!workers.every(Boolean) || !queue) return null
  return { workers, count: workers.length, online: r.online, stale_after_seconds: r.stale_after_seconds, queue }
}

export function jobOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const context = contextOut(r.context, true)
  const ok = typeof r.job_id === 'string' && JOB_ID.test(r.job_id) && (r.job_kind === 'chat' || r.job_kind === 'loop_step') && harness(r.harness)
    && typeof r.agent_id === 'string' && SLUG.test(r.agent_id) && idOrNull(r.thread_id, THREAD_ID) && idOrNull(r.run_id, RUN_ID) && idOrNull(r.step_id, STEP_ID)
    && (JOB_STATUSES as readonly unknown[]).includes(r.status) && int(r.prompt_chars) && context !== null
    && (r.result_text === null || (typeof r.result_text === 'string' && chars(r.result_text) <= 32_000 && !CONTROL_BUT_LINES.test(r.result_text)))
    && (r.error_text === null || line(r.error_text, 300))
    && int(r.tokens_in) && int(r.tokens_out) && int(r.duration_ms) && idOrNull(r.claimed_by, WORKER_ID) && (r.progress_note === null || line(r.progress_note, 300))
    && timeOrNull(r.lease_expires_at) && timeOrNull(r.heartbeat_at) && time(r.created_at) && time(r.updated_at) && timeOrNull(r.completed_at)
  if (!ok) return null
  return {
    ...pick(r, ['job_id', 'job_kind', 'harness', 'agent_id', 'thread_id', 'run_id', 'step_id', 'status', 'prompt_chars']), context,
    ...pick(r, ['result_text', 'error_text', 'tokens_in', 'tokens_out', 'duration_ms', 'claimed_by', 'progress_note', 'lease_expires_at', 'heartbeat_at', 'created_at', 'updated_at', 'completed_at']),
  }
}

const OPS: Record<HarnessOp, { path: (id: string) => string; result: (r: unknown) => Json | null }> = {
  workers: { path: () => '/workbench/harness/workers', result: workersOut },
  job: { path: (id) => `/workbench/harness/jobs/${encodeURIComponent(id)}`, result: (r) => { const j = isObj(r) ? jobOut(r.job) : null; return j ? { job: j } : null } },
}

/** One harness read, in the fixed order: off (503, no call), a session (401) of an admin (403), no query and the job's
 *  id checked (400), then one GET, its answer rebuilt to the contract's fields. */
export async function harnessRead(req: Request, op: HarnessOp, id: string | null = null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason, 'only an admin may read the harness workers and jobs')
    if (new URL(req.url).search) bad('the harness paths take no query')
    const key = op === 'job' ? (typeof id === 'string' && JOB_ID.test(id) ? id : bad('a job id is hj- and 8 to 64 lower-case hex digits')) : ''
    const a = await call(OPS[op].path(key), null, callDeps(env, deps), 'GET')
    if (a.body.ok !== true) {
      const reason = (typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error') as WbReason
      return { status: a.status, body: { error: WB_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
    }
    const result = OPS[op].result(a.body.result)
    if (!result || (op === 'job' && (result.job as Json).job_id !== key)) throw new Refused(502, 'loop_api_bad_response')
    return { status: 200, body: { ok: true, status: 200, result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondHarness(req: Request, op: HarnessOp, id: string | null = null): Promise<Response> {
  const a = await harnessRead(req, op, id)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

// --- /connect's first read ------------------------------------------------------------------------------------------------

/** What /connect shows of the workers on first paint (acpx.ts's HarnessView): with LOOP_ENGINE_API_URL unset no cookie
 *  is read; a viewer gets no call. */

export async function loadHarness(cookie: () => string | undefined, deps: Deps = {}): Promise<HarnessView> {
  const env = deps.env ?? process.env
  if (!configured(env)) return { state: 'off', workers: null, note: null }
  const c = cookie()
  const session = sessionFrom(c, env, deps.now)
  if (!session) return { state: 'signed_out', workers: null, note: null }
  if (!isAdmin(session, env)) return { state: 'viewer', workers: null, note: null }
  const req = new Request('http://app.invalid/api/v1/workbench/harness/workers', { headers: c ? { cookie: `${SESSION_COOKIE}=${c}` } : {} })
  const a = await harnessRead(req, 'workers', null, deps)
  if (a.body.ok === true) return { state: 'on', workers: a.body.result as unknown as WbHarnessWorkers, note: null }
  return { state: 'on', workers: null, note: typeof a.body.error === 'string' ? a.body.error : WB_REASONS.loop_api_error }
}
