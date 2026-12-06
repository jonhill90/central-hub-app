// /api/v1/workbench/schedules* (spec 0047): loop-engine's scheduled loop triggers, listed, made, changed, run now and
// deleted through `loop-engine serve` (its /workbench/schedules*, scheduler.py). A schedule holds no secret (its payload is
// a run's inputs and whether it is a dry run), yet the list is an admin's as every change is (spec 0047's rule: the
// schedule routes are admin-only). In the fixed order:
//
// 1. off: with LOOP_ENGINE_API_URL unset every path answers 503 `loop_control_not_configured` and makes no call;
// 2. a change (POST, PATCH, DELETE) is from this site: X-Central-Hub-Action: 1 and a same-origin Origin, else 403;
// 3. a valid session (401) in a group in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403, reads too;
// 4. the schedule id and body checked here, else 400 naming the field and never its value;
// 5. one request; its answer rebuilt to the contract's fields, each checked, else 502 `loop_api_bad_response`.
//
// A refusal is the app's own sentence for loop-engine's status, never loop-engine's text. Every answer is no-store.
import { SESSION_COOKIE } from './auth/guard'
import { GRAPH_FILE, RUN_ID, Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Reason } from './loop-control'
import { ACTOR_HEADER, SLUG, WB_REASONS, changeActor, isObj, looksLikeAKey } from './workbench-control'
import {
  GRAPH_ID_RE, INPUT_KEY_RE, INTERVAL_MAX, INTERVAL_MIN, SCHEDULE_ID_RE, SCHEDULE_INPUTS_MAX, SCHEDULE_INPUT_MAX, SCHEDULE_NAME_MAX,
  type Schedule, type ScheduleList, type SchedulesView,
} from './schedules'

type Json = Record<string, unknown>
export type ScheduleOp = 'list' | 'create' | 'update' | 'delete' | 'trigger'
const MAX_REQUEST = 160 * 1024 // 32 inputs of up to 4,000 characters
const LIST_MAX = 500
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
const CONTROL = /[\p{Cc}\p{Cs}]/u
const LEFT_KEY = /\bsk-[A-Za-z0-9_-]{16,}|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|BEGIN (?:[A-Z0-9]+ )*PRIVATE\s+KEY|\bbearer\s+[A-Za-z0-9._~+/-]{16,}/i

/** Every reason this route answers and its fixed sentence. */
export const SCHEDULE_REASONS: Record<string, string> = {
  ...WB_REASONS,
  forbidden_admin_required: 'only an admin may read or change the schedules',
  bad_request: 'the request is not allowed: a field is not one loop-engine takes, or graph_id names no graph in its --graphs-dir',
  not_found: 'no such schedule',
  conflict: 'the schedule\'s run could not start: it is already going, or another controller holds it',
  invalid_graph: 'the graph is not valid, so no run was started',
  too_many_runs: 'loop-engine is running as many runs as it may; Run Now again later',
  loop_api_forbidden: 'loop-engine refused: it starts dry runs only, so a live schedule cannot run here',
  loop_api_unavailable: 'loop-engine cannot start runs or keep schedules now (no --graphs-dir, or no workbench store)',
}

const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }
const time = (v: unknown) => typeof v === 'string' && TIME.test(v)
const timeOrNull = (v: unknown) => v === null || time(v)
const text = (v: unknown, max: number): v is string => typeof v === 'string' && [...v].length <= max
const plain = (s: string) => !CONTROL.test(s) && !looksLikeAKey(s) && !LEFT_KEY.test(s)

export function checkScheduleId(v: unknown): string {
  if (typeof v !== 'string' || !SCHEDULE_ID_RE.test(v)) bad('a schedule id is sch- and 8 to 64 lower-case hex digits')
  return v as string
}

function name(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || [...v].length > SCHEDULE_NAME_MAX) bad(`name is 1 to ${SCHEDULE_NAME_MAX} characters, not only spaces`)
  if (!plain(v as string)) bad('name is one line, and nothing in it looks like a key')
  return v as string
}

function interval(v: unknown): number {
  if (!Number.isInteger(v) || (v as number) < INTERVAL_MIN || (v as number) > INTERVAL_MAX) bad(`interval_seconds is a whole number from ${INTERVAL_MIN} to ${INTERVAL_MAX}`)
  return v as number
}

function agent(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string' || !SLUG.test(v)) bad('agent_id is null or a workbench agent id')
  return v as string
}

/** A schedule's payload: {inputs?, dry_run?}, inputs a run's (snake_case names, strings), nothing shaped like a key. */
export function checkPayload(v: unknown): Json {
  if (!isObj(v)) return bad('payload is {"inputs"?: {...}, "dry_run"?: true | false}')
  const unknown = Object.keys(v).filter((k) => !['inputs', 'dry_run'].includes(k))
  if (unknown.length) bad('payload takes only inputs and dry_run')
  const out: Json = {}
  if ('inputs' in v) {
    const inputs = v.inputs
    if (!isObj(inputs) || Object.keys(inputs).length > SCHEDULE_INPUTS_MAX) bad(`payload.inputs is an object of at most ${SCHEDULE_INPUTS_MAX} entries`)
    for (const [k, x] of Object.entries(inputs as Json)) {
      if (!INPUT_KEY_RE.test(k)) bad('an input\'s name is lower-case snake_case, 1 to 64 characters')
      if (typeof x !== 'string' || x.length > SCHEDULE_INPUT_MAX || x.includes('\0')) bad(`an input's value is a string of at most ${SCHEDULE_INPUT_MAX} characters with no NUL`)
      if (looksLikeAKey(x as string) || LEFT_KEY.test(x as string)) bad('an input looks like a key: a schedule holds no secret')
    }
    out.inputs = { ...(inputs as Json) }
  }
  if ('dry_run' in v) out.dry_run = typeof v.dry_run === 'boolean' ? v.dry_run : bad('payload.dry_run is true or false')
  return out
}

/** POST's body: {name, graph_id, interval_seconds, agent_id?, payload?, enabled?}. */
export function checkCreate(body: Json): Json {
  const unknown = Object.keys(body).filter((k) => !['name', 'graph_id', 'interval_seconds', 'agent_id', 'payload', 'enabled'].includes(k))
  if (unknown.length) bad('a schedule takes only name, graph_id, interval_seconds, agent_id, payload and enabled')
  for (const k of ['name', 'graph_id', 'interval_seconds']) if (!(k in body)) bad(`a new schedule names ${k}`)
  const g = body.graph_id
  if (typeof g !== 'string' || !((GRAPH_FILE.test(g) && !g.includes('..')) || GRAPH_ID_RE.test(g))) bad('graph_id is a graph file name (task-dag-execute.json) or a graph id (task-dag-execute/v1)')
  const out: Json = { name: name(body.name), graph_id: g, interval_seconds: interval(body.interval_seconds) }
  if ('agent_id' in body) out.agent_id = agent(body.agent_id)
  if ('payload' in body) out.payload = checkPayload(body.payload)
  if ('enabled' in body) out.enabled = typeof body.enabled === 'boolean' ? body.enabled : bad('enabled is true or false')
  return out
}

/** PATCH's body: one or more of name, enabled, interval_seconds, payload and agent_id. */
export function checkUpdate(body: Json): Json {
  const keys = Object.keys(body)
  if (!keys.length) bad('name at least one of name, enabled, interval_seconds, payload and agent_id')
  if (keys.some((k) => !['name', 'enabled', 'interval_seconds', 'payload', 'agent_id'].includes(k))) bad('a schedule\'s change takes only name, enabled, interval_seconds, payload and agent_id')
  const out: Json = {}
  if ('name' in body) out.name = name(body.name)
  if ('enabled' in body) out.enabled = typeof body.enabled === 'boolean' ? body.enabled : bad('enabled is true or false')
  if ('interval_seconds' in body) out.interval_seconds = interval(body.interval_seconds)
  if ('payload' in body) out.payload = checkPayload(body.payload)
  if ('agent_id' in body) out.agent_id = agent(body.agent_id)
  return out
}

// --- what comes back -------------------------------------------------------------------------------------------------------

export function scheduleOut(r: unknown): Schedule | null {
  if (!isObj(r) || !isObj(r.payload)) return null
  const p = r.payload
  const inputs = p.inputs === undefined ? {} : p.inputs
  const ok = typeof r.schedule_id === 'string' && SCHEDULE_ID_RE.test(r.schedule_id) && text(r.name, SCHEDULE_NAME_MAX)
    && typeof r.graph_id === 'string' && GRAPH_FILE.test(r.graph_id) && (r.agent_id === null || (typeof r.agent_id === 'string' && SLUG.test(r.agent_id)))
    && Number.isInteger(r.interval_seconds) && (r.interval_seconds as number) >= INTERVAL_MIN && (r.interval_seconds as number) <= INTERVAL_MAX
    && isObj(inputs) && Object.keys(inputs).length <= SCHEDULE_INPUTS_MAX && Object.entries(inputs).every(([k, v]) => INPUT_KEY_RE.test(k) && text(v, SCHEDULE_INPUT_MAX))
    && (p.dry_run === undefined || typeof p.dry_run === 'boolean')
    && typeof r.enabled === 'boolean' && (r.last_run_id === null || (typeof r.last_run_id === 'string' && RUN_ID.test(r.last_run_id)))
    && timeOrNull(r.last_run_at) && timeOrNull(r.next_run_at) && (r.last_error === null || text(r.last_error, 500))
    && text(r.created_by, 128) && time(r.created_at) && time(r.updated_at)
  if (!ok) return null
  // A value or an error that still looks like a key is masked (loop-engine refuses one on the way in).
  const mask = (s: string) => s.replace(new RegExp(LEFT_KEY.source, 'gi'), '[redacted]')
  return {
    schedule_id: r.schedule_id as string, name: mask(r.name as string), graph_id: r.graph_id as string, agent_id: r.agent_id as string | null,
    interval_seconds: r.interval_seconds as number,
    payload: { inputs: Object.fromEntries(Object.entries(inputs as Json).map(([k, v]) => [k, mask(v as string)])), dry_run: p.dry_run !== false },
    enabled: r.enabled as boolean, last_run_id: r.last_run_id as string | null, last_run_at: r.last_run_at as string | null,
    next_run_at: r.next_run_at as string | null, last_error: r.last_error === null ? null : mask(r.last_error as string),
    created_by: r.created_by as string, created_at: r.created_at as string, updated_at: r.updated_at as string,
  }
}

export function listOut(r: unknown): ScheduleList | null {
  if (!isObj(r) || typeof r.scheduler_enabled !== 'boolean' || !Number.isInteger(r.tick_seconds) || (r.tick_seconds as number) < 1
    || typeof r.dispatch_enabled !== 'boolean' || !Array.isArray(r.schedules) || r.schedules.length > LIST_MAX) return null
  const schedules = r.schedules.map(scheduleOut)
  if (!schedules.every(Boolean)) return null
  return { scheduler_enabled: r.scheduler_enabled, tick_seconds: r.tick_seconds as number, dispatch_enabled: r.dispatch_enabled, schedules: schedules as Schedule[], count: schedules.length }
}

function oneOut(r: unknown): Json | null {
  const schedule = isObj(r) ? scheduleOut(r.schedule) : null
  return schedule ? { schedule } : null
}

function triggerOut(r: unknown): Json | null {
  const schedule = isObj(r) ? scheduleOut(r.schedule) : null
  if (!schedule || !isObj(r) || typeof r.run_id !== 'string' || !RUN_ID.test(r.run_id) || r.status !== 'RUNNING') return null
  return { schedule, run_id: r.run_id, status: 'RUNNING' }
}

function deletedOut(r: unknown): Json | null {
  return isObj(r) && r.deleted === true && typeof r.schedule_id === 'string' && SCHEDULE_ID_RE.test(r.schedule_id) ? { deleted: true, schedule_id: r.schedule_id } : null
}

// --- the operations -------------------------------------------------------------------------------------------------------

async function readBody(req: Request): Promise<Json> {
  const raw = await req.text()
  if (raw.trim() === '') return {}
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') bad('the body must be application/json')
  if (Buffer.byteLength(raw) > MAX_REQUEST) bad(`the body is at most ${MAX_REQUEST} bytes`)
  let body: unknown
  try { body = JSON.parse(raw) } catch { return bad('the body is not JSON') }
  if (!isObj(body)) bad('the body must be a JSON object')
  return body as Json
}

function refusal(e: unknown): Answer {
  if (!(e instanceof Refused) || !(e.reason in SCHEDULE_REASONS)) return { status: 502, body: { error: WB_REASONS.loop_api_error, reason: 'loop_api_error' } }
  return { status: e.status, body: { error: e.detail ?? SCHEDULE_REASONS[e.reason], reason: e.reason } }
}

/** loop-engine's refusal: the app's fixed sentence for its status, never loop-engine's text. */
function refused(a: Answer): Answer {
  const reason = typeof a.body.reason === 'string' && a.body.reason in SCHEDULE_REASONS ? a.body.reason : 'loop_api_error'
  return { status: a.status, body: { error: SCHEDULE_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
}

const METHODS: Record<ScheduleOp, 'GET' | 'POST' | 'PATCH' | 'DELETE'> = { list: 'GET', create: 'POST', update: 'PATCH', delete: 'DELETE', trigger: 'POST' }
const RESULTS: Record<ScheduleOp, (r: unknown) => Json | ScheduleList | null> = { list: listOut, create: oneOut, update: oneOut, delete: deletedOut, trigger: triggerOut }

/** One schedules request, in the fixed order; never throws for a refusal, and makes no call before step 5. */
export async function scheduleRequest(req: Request, op: ScheduleOp, scheduleId: string | null = null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const method = METHODS[op]
  const write = method !== 'GET'
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason)
    if (new URL(req.url).search) bad('the schedule paths take no query')
    const id = op === 'list' || op === 'create' ? null : checkScheduleId(scheduleId)
    let path = '/workbench/schedules' + (id ? `/${id}` : '')
    let body: Json | null = null
    if (op === 'create') body = checkCreate(await readBody(req))
    if (op === 'update') body = checkUpdate(await readBody(req))
    if (op === 'trigger') { path += '/trigger'; if (Object.keys(await readBody(req)).length) bad('the body is {} and nothing else'); body = {} }
    if (op === 'delete' && Object.keys(await readBody(req)).length) bad('a delete takes no body')
    const a = await call(path, body, callDeps(env, deps), method, write ? { [ACTOR_HEADER]: changeActor(session) } : {})
    if (a.body.ok !== true) return refused(a)
    const result = RESULTS[op](a.body.result)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: a.status, body: { ok: true, status: a.status, result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondSchedules(req: Request, op: ScheduleOp, scheduleId: string | null = null): Promise<Response> {
  const a = await scheduleRequest(req, op, scheduleId)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

/** The panel's first read, by the route's rules: off (no cookie read, no call), a valid session, one GET. */
export async function loadSchedules(cookie: () => string | undefined, canWrite: boolean, deps: Deps = {}): Promise<SchedulesView> {
  const env = deps.env ?? process.env
  if (!configured(env)) return { state: 'off', list: null, note: null, canWrite: false }
  const c = cookie()
  if (!sessionFrom(c, env, deps.now)) return { state: 'signed_out', list: null, note: null, canWrite: false }
  if (!canWrite) return { state: 'admin_only', list: null, note: null, canWrite: false }  // no call: the list is an admin's
  try {
    const a = await call('/workbench/schedules', null, callDeps(env, deps), 'GET')
    if (a.body.ok !== true) return { state: 'error', list: null, note: refused(a).body.error as string, canWrite }
    const list = listOut(a.body.result)
    return list ? { state: 'on', list, note: null, canWrite } : { state: 'error', list: null, note: WB_REASONS.loop_api_bad_response, canWrite }
  } catch (e) {
    return { state: 'error', list: null, note: (refusal(e).body.error as string) ?? WB_REASONS.loop_api_error, canWrite }
  }
}

