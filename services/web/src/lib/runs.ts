// The runs view (spec 0022). Lists loop-engine's runs and shows one run's steps and events, read-only, from schema
// `loop` in the PostgreSQL 16 database named by HUB_FACTS_DSN (src/lib/runs-pg.ts). Closed while sign-in is off, as
// the facts view is. Until that database has schema `loop` readable by the login, every answer is
// { available: false, reason: 'loop_schema_unavailable' }, never an error. No message names any part of the DSN.
// The only module in src/ that imports the runs reader.
import { LoopAbsent, LoopReadError, pgRun, pgRuns, pgWorkTasks } from './runs-pg'
import { LIST_DEFAULT, TASK_STATUSES, taskListOut, type WorkTaskList } from './work-board-catalog'
import { LEASE_STATES, type RunLease } from './acpx'
export type { RunLease }

// Spec 0056: WAITING_CHILDREN is a run parked while the child runs it started go on; it holds no slot.
export const RUN_STATUSES = ['RUNNING', 'PAUSED_ASK', 'DELIVERED', 'ABORTED', 'FAILED', 'UNKNOWN', 'WAITING_CHILDREN'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]
/** loop.runs' own CHECK on run_id. */
export const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const LIMIT_MAX = 200
export const LIMIT_DEFAULT = 50
/** The newest steps and events one run's answer holds. */
export const DETAIL_MAX = 500

export interface RunSummary {
  run_id: string; graph_id: string; status: RunStatus; final_node: string | null
  total_tokens_in: number; total_tokens_out: number
  created_at: string; updated_at: string; finished_at: string | null; receipt_sha256: string | null
  /** Spec 0044: one run's lease (its detail only), as loop.runs keeps it. */
  lease?: RunLease
  /** Spec 0062: the run that started this one (loop.runs.parent_run_id, spec 0056); left out when it has none. */
  parent_run_id?: string
  /** Spec 0064: the paths a dry run declared it changes (loop.runs.changed_files_json); left out when it names none. */
  changed_files?: string[]
  /** Spec 0074 (XR-H39): the run this one was forked from and the last step it copied (spec 0056's fork inputs); left out
   *  for a run that is no fork. */
  forked_from?: { run_id: string; step: number }
  /** Spec 0074 (XR-H15): the USD its steps reported (loop.steps.cost_usd summed) and how many steps reported one; left out
   *  when none did (a dry run reports none: NULL, never 0). */
  cost_usd?: string; priced_steps?: number
  /** Spec 0079: the node of its newest step and how many steps it has taken (loop.steps); left out with no step. */
  current_node?: string; step_count?: number
}
export interface RunStep {
  step_index: number; node_id: string; round_num: number; status: string; verdict: string | null
  tokens_in: number; tokens_out: number; receipt_sha256: string; created_at: string
  /** Spec 0064 (XR-M24): a unified diff the step's worker left in its output (`diff`), cut at runs-pg's DIFF_MAX. */
  diff?: string
  /** Spec 0064: the paths the step's worker changed (its output's `changed_files`, as the CLI builder records them). */
  changed_files?: string[]
  /** Spec 0074 (XR-H15): the USD the step reported (loop.steps.cost_usd); left out when it reported none. */
  cost_usd?: string
}

import { isSafeRepoPath, pathList, sanitizeDiff } from './diff-sanitize'
export { isSafeRepoPath, pathList, sanitizeDiff }
export interface RunEvent { kind: string; node_id: string | null; step_index: number | null; created_at: string; message?: RunMessage }
/** Spec 0057: an agent_message event: a typed message this run sent (out), got (in) or acknowledged (ack). */
export interface RunMessage {
  direction: 'in' | 'out' | 'ack'; message_id: string; from_run_id: string; to_run_id: string
  from_agent: string | null; to_agent: string | null; channel: string; message_type: string | null; summary: string | null
}
const MESSAGE_DIRECTIONS = ['in', 'out', 'ack'] as const

/** An agent_message event's body as a RunMessage; undefined for any other event or a body that is not one. */
export function runMessage(kind: unknown, body: unknown): RunMessage | undefined {
  if (kind !== 'agent_message' || !body || typeof body !== 'object') return undefined
  const b = body as Record<string, unknown>
  const s = (v: unknown) => (typeof v === 'string' ? v : null)
  if (!MESSAGE_DIRECTIONS.includes(b.direction as never) || !s(b.message_id) || !s(b.from_run_id) || !s(b.to_run_id) || !s(b.channel)) return undefined
  return { direction: b.direction as RunMessage['direction'], message_id: s(b.message_id)!, from_run_id: s(b.from_run_id)!, to_run_id: s(b.to_run_id)!,
    from_agent: s(b.from_agent), to_agent: s(b.to_agent), channel: s(b.channel)!, message_type: s(b.message_type), summary: s(b.summary)?.slice(0, 200) ?? null }
}
export interface RunQuery { status: RunStatus | null; limit: number }
export type RunsUnavailable = { available: false; reason: 'sign_in_off' | 'loop_schema_unavailable'; detail: string }
export type RunList = RunsUnavailable | { available: true; filters: { status: RunStatus | null }; limit: number; count: number; truncated: boolean; runs: RunSummary[] }
export type RunDetail = RunsUnavailable | { available: true; run: RunSummary; steps: RunStep[]; steps_total: number; events: RunEvent[]; events_total: number }

/** A refused parameter (400), no such run (404) or a database that cannot be read (500). The message never names the DSN. */
export class RunsError extends Error {
  constructor(public status: 400 | 404 | 500, message: string) { super(message) }
}
const refuse = (message: string): never => { throw new RunsError(400, message) }

const PARAMS = ['status', 'limit'] as const

/** Query-string pairs -> a checked RunQuery. Unknown, repeated and empty parameters are refused; nothing is clamped. */
export function parseRunQuery(pairs: Iterable<[string, string]>): RunQuery {
  const seen = new Map<string, string>()
  for (const [k, v] of pairs) {
    if (!(PARAMS as readonly string[]).includes(k)) refuse(`unknown parameter ${JSON.stringify(k.slice(0, 40))}; the parameters are ${PARAMS.join(', ')}`)
    if (seen.has(k)) refuse(`${k} is given more than once`)
    if (v === '') refuse(`${k} must not be empty`)
    seen.set(k, v)
  }
  const status = seen.get('status') ?? null
  if (status !== null && !(RUN_STATUSES as readonly string[]).includes(status)) refuse(`status must be one of ${RUN_STATUSES.join(', ')}`)
  const lim = seen.get('limit') ?? null
  if (lim !== null && !/^[0-9]+$/.test(lim)) refuse(`limit must be a whole number from 1 to ${LIMIT_MAX}`)
  const q: RunQuery = { status: status as RunStatus | null, limit: lim === null ? LIMIT_DEFAULT : Number(lim) }
  checkLimit(q.limit)
  return q
}

function checkLimit(limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > LIMIT_MAX) refuse(`limit must be a whole number from 1 to ${LIMIT_MAX}`)
}

/** A run_id as loop.runs allows it, checked before any query. */
export function checkRunId(runId: string): string {
  if (!RUN_ID_RE.test(runId)) refuse('runId must be 1 to 128 letters, digits, dots, underscores or hyphens, starting with a letter or digit')
  return runId
}

/** The DSN for this call, or why there is none. */
function store(): { dsn: string } | RunsUnavailable {
  if (!(process.env.HUB_AUTH === 'oidc' || process.env.HUB_ALLOW_OPEN_DATA === 'yes')) return { available: false, reason: 'sign_in_off', detail: 'the runs view is closed: sign-in is off' }
  const dsn = process.env.HUB_FACTS_DSN ?? ''
  if (!dsn.trim()) return { available: false, reason: 'loop_schema_unavailable', detail: 'HUB_FACTS_DSN is not set' }
  return { dsn }
}

/** A missing or unreadable schema is an answer; any other failure of the reader is a 500 with its fixed text. */
async function fromPg<T>(fn: () => Promise<T>): Promise<T | RunsUnavailable> {
  try { return await fn() } catch (e) {
    if (e instanceof LoopAbsent) return { available: false, reason: 'loop_schema_unavailable', detail: e.message }
    if (e instanceof LoopReadError) throw new RunsError(500, e.message)
    throw e
  }
}
const absent = (x: object): x is RunsUnavailable => 'available' in x && x.available === false

const str = (v: unknown): string => String(v)
const opt = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
const num = (v: unknown): number => Number(v)
/** Spec 0074: a reported cost as loop-engine stores it (NUMERIC(10,6), never negative), else undefined. */
const COST = /^[0-9]{1,9}(\.[0-9]{1,6})?$/
const cost = (v: unknown): string | undefined => (typeof v === 'string' && COST.test(v) ? v : undefined)
const forkOf = (r: Record<string, unknown>): RunSummary['forked_from'] =>
  (typeof r.forked_from_run_id === 'string' && RUN_ID_RE.test(r.forked_from_run_id) && typeof r.forked_from_step === 'string' && /^[0-9]{1,9}$/.test(r.forked_from_step)
    ? { run_id: r.forked_from_run_id, step: Number(r.forked_from_step) } : undefined)

function toRun(r: Record<string, unknown>): RunSummary {
  return {
    run_id: str(r.run_id), graph_id: str(r.graph_id), status: str(r.status) as RunStatus, final_node: opt(r.final_node),
    total_tokens_in: num(r.total_tokens_in), total_tokens_out: num(r.total_tokens_out),
    created_at: str(r.created_at), updated_at: str(r.updated_at), finished_at: opt(r.finished_at), receipt_sha256: opt(r.receipt_sha256),
    ...(typeof r.parent_run_id === 'string' && r.parent_run_id ? { parent_run_id: r.parent_run_id } : {}),
    ...(pathList(r.changed_files_json) ? { changed_files: pathList(r.changed_files_json) } : {}),
    ...(forkOf(r) ? { forked_from: forkOf(r) } : {}),
    ...(cost(r.cost_usd) && num(r.priced_steps) > 0 ? { cost_usd: cost(r.cost_usd), priced_steps: num(r.priced_steps) } : {}),
    ...(typeof r.current_node === 'string' && r.current_node ? { current_node: r.current_node } : {}),
    ...(num(r.step_count) > 0 ? { step_count: num(r.step_count) } : {}),
  }
}

function toLease(r: Record<string, unknown>): RunLease {
  const state = (LEASE_STATES as readonly unknown[]).includes(r.lease_state) ? r.lease_state as RunLease['state'] : 'none'
  return { owner: opt(r.lease_owner), expires_at: opt(r.lease_expires_at), heartbeat_at: opt(r.heartbeat_at), state }
}

export async function list(q: RunQuery): Promise<RunList> {
  checkLimit(q.limit)
  if (q.status !== null && !(RUN_STATUSES as readonly string[]).includes(q.status)) refuse(`status must be one of ${RUN_STATUSES.join(', ')}`)
  const where = store()
  if (!('dsn' in where)) return where
  const rows = await fromPg(() => pgRuns(where.dsn, q.status, q.limit + 1))
  if (absent(rows)) return rows
  const runs = rows.slice(0, q.limit).map(toRun)
  return { available: true, filters: { status: q.status }, limit: q.limit, count: runs.length, truncated: rows.length > q.limit, runs }
}

export async function get(runId: string): Promise<RunDetail> {
  checkRunId(runId)
  const where = store()
  if (!('dsn' in where)) return where
  const found = await fromPg(() => pgRun(where.dsn, runId, DETAIL_MAX))
  if (found === null) throw new RunsError(404, 'no run has this runId')
  if (absent(found)) return found
  return {
    available: true,
    run: { ...toRun(found.run), lease: toLease(found.run) },
    steps: found.steps.map((s) => {
      const safeDiff = typeof s.diff === 'string' ? sanitizeDiff(s.diff) : undefined
      return {
        step_index: num(s.step_index), node_id: str(s.node_id), round_num: num(s.round_num), status: str(s.status), verdict: opt(s.verdict),
        tokens_in: num(s.tokens_in), tokens_out: num(s.tokens_out), receipt_sha256: str(s.receipt_sha256), created_at: str(s.created_at),
        ...(safeDiff ? { diff: safeDiff } : {}),
        ...(pathList(s.changed_files) ? { changed_files: pathList(s.changed_files) } : {}),
        ...(cost(s.cost_usd) ? { cost_usd: cost(s.cost_usd) } : {}),
      }
    }),
    steps_total: num(found.counts.steps),
    events: found.events.map((e) => {
      const message = runMessage(e.kind, e.body)
      return { kind: str(e.kind), node_id: opt(e.node_id), step_index: e.step_index === null || e.step_index === undefined ? null : num(e.step_index), created_at: str(e.created_at), ...(message ? { message } : {}) }
    }),
    events_total: num(found.counts.events),
  }
}

/** Spec 0039: the task board straight from schema loop, read-only, for /work while loop control is off: its first
 *  LIST_DEFAULT tasks and every task's count by status, each row checked as loop-engine's answer is. */
export async function workBoard(): Promise<RunsUnavailable | { available: true; board: WorkTaskList }> {
  const where = store()
  if (!('dsn' in where)) return where
  const found = await fromPg(() => pgWorkTasks(where.dsn, LIST_DEFAULT))
  if (absent(found)) return found
  const counts = Object.fromEntries(TASK_STATUSES.map((st) => [st, 0])) as Record<string, number>
  for (const r of found.counts) if (String(r.status) in counts) counts[String(r.status)] = num(r.n)
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  const board = taskListOut({ tasks: found.tasks.map((t) => ({ ...t, version: num(t.version) })), total, limit: LIST_DEFAULT, counts_by_status: counts })
  if (!board) throw new RunsError(500, 'the task board holds a row this app cannot read')
  return { available: true, board }
}
