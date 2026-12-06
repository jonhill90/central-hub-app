// The shared task board from the web app (spec 0039): /api/v1/workbench/tasks/* reads and changes the tasks `loop-engine
// serve` keeps (its /workbench/tasks/*, loop-engine's work_store.py): a list with filters, one task with its append-only
// events, a new task, a change (with the version read), and a claim, release, handoff or comment. Each request is one
// call through loop-control.ts's `call`, under the workbench's rules (workbench-control.ts), in the same order:
//
// 1. off: with LOOP_ENGINE_API_URL unset every path answers 503 `loop_control_not_configured` and makes no call;
// 2. a change is from this site: the X-Central-Hub-Action: 1 header and a same-origin Origin and Sec-Fetch-Site;
// 3. a valid `hub_session`: any admitted group may read; a change needs a group in LOOP_ENGINE_ADMIN_GROUPS;
// 4. the id, query and body, checked here as loop-engine checks them, else 400 naming the field, never its value;
// 5. one request; its answer kept to the contract's fields, each checked, else 502 `loop_api_bad_response`.
//
// The actor. Every write names who did it, and loop-engine keeps that name in the task's events for good, so the app
// never takes it from the page: it is the signed-in person's own user name (the session's `name`, which is the
// provider's preferred_username or else its subject), lower-cased, with any character loop-engine does not take
// replaced by '-', cut to 64 characters; `owner` when nothing is left. A body naming `actor` is refused.
import { SESSION_COOKIE, type Session } from './auth/guard'
import { Refused, call, callDeps, configured, controlState, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Method, type Reason } from './loop-control'
import { WB_MAX_REQUEST, WB_REASONS, readWorkbench, refusal, type WbReason } from './workbench-control'
import {
  ACCEPTANCE_MAX, ACTOR_RE, BODY_MAX, CREDENTIAL_RE, CRITERION_MAX, DEPENDS_MAX, DESCRIPTION_MAX, LABELS_MAX, LABEL_RE, LIST_DEFAULT, LIST_MAX,
  PRIORITIES, REASON_MAX, REPO_RE, RUN_ID_RE, SPEC_REF_RE, TASK_ID_RE, TASK_STATUSES, TITLE_MAX,
  taskDetailOut, taskListOut, taskWriteOut, type BoardAgent, type WorkBoardView, type WorkTask, type WorkTaskDetail, type WorkTaskList,
} from './work-board-catalog'
import { HANDOFF_READS, type CoordinationWork } from './coordination-graph'

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const refuse = (status: number, reason: WbReason, detail?: string): never => { throw new Refused(status, reason as Reason, detail) }
const bad = (detail: string): never => refuse(400, 'bad_request', detail)
const chars = (s: string) => [...s].length
const CONTROL = /[\p{Cc}\p{Cs}]/u
const CONTROL_BUT_LINES = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u // eslint-disable-line no-control-regex

export const DEFAULT_ACTOR = 'owner'

/** The actor the app writes as: the session's own user name, made to fit loop-engine's rule, else `owner`. */
export function actorFor(session: Pick<Session, 'name' | 'sub'> | null): string {
  const raw = session ? (session.name || session.sub || '') : ''
  const cut = [...raw.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '')].slice(0, 64).join('')
  return ACTOR_RE.test(cut) ? cut : DEFAULT_ACTOR
}

// --- loop-engine's rules, restated (work_store.py) -----------------------------------------------------------------------

function text(v: unknown, what: string, low: number, high: number, multiline = false): string {
  if (typeof v !== 'string' || chars(v) < low || chars(v) > high) bad(`${what} is a string of ${low} to ${high} characters`)
  const s = v as string
  if (low && !s.trim()) bad(`${what} is not only spaces`)
  if ((multiline ? CONTROL_BUT_LINES : CONTROL).test(s)) bad(`${what} has a control character or a lone surrogate`)
  if (CREDENTIAL_RE.test(s)) bad(`${what} looks like it holds a credential; name where it is kept instead`)
  return s
}
function pattern(v: unknown, what: string, re: RegExp, rule: string, opts: { empty?: boolean; nullable?: boolean } = {}): string | null {
  if (v === null && opts.nullable) return null
  if (v === '' && opts.empty) return ''
  if (typeof v !== 'string' || !re.test(v)) bad(`${what} is ${opts.nullable ? 'null or ' : ''}${opts.empty ? 'empty or ' : ''}${rule}`)
  return v as string
}
function choice(v: unknown, what: string, list: readonly string[]): string {
  if (typeof v !== 'string' || !list.includes(v)) bad(`${what} is one of ${list.join(', ')}`)
  return v as string
}
function version(v: unknown, what = 'expected_version'): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 2 ** 31 - 1) bad(`${what} is a whole number from 1`)
  return v as number
}
const ID_RULE = '1 to 80 lower-case letters, digits, \'.\', \'_\' or \'-\', starting with a letter or digit'
const ACTOR_RULE = '1 to 64 lower-case letters, digits, \'.\', \'_\' or \'-\', starting with a letter or digit'
export const checkTaskId = (v: unknown, what = 'id') => pattern(v, what, TASK_ID_RE, ID_RULE) as string
const actor = (v: unknown, what: string) => pattern(v, what, ACTOR_RE, ACTOR_RULE) as string

function labels(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > LABELS_MAX) bad(`labels is a list of at most ${LABELS_MAX} labels`)
  const out: string[] = []
  for (const l of v as unknown[]) {
    pattern(l, 'each label', LABEL_RE, '1 to 40 lower-case letters, digits, \'.\', \'_\', \':\', \'/\' or \'-\'')
    if (!out.includes(l as string)) out.push(l as string)
  }
  return out
}
function acceptance(v: unknown): { text: string; done: boolean }[] {
  if (!Array.isArray(v) || v.length > ACCEPTANCE_MAX) bad(`acceptance is a list of at most ${ACCEPTANCE_MAX} criteria`)
  return (v as unknown[]).map((c) => {
    if (!isObj(c) || Object.keys(c).some((k) => k !== 'text' && k !== 'done') || !('text' in c)) bad('each acceptance criterion is {"text": "...", "done": true | false}')
    const done = (c as Json).done ?? false
    if (typeof done !== 'boolean') bad('each acceptance criterion\'s done is true or false')
    return { text: text((c as Json).text, 'each acceptance criterion\'s text', 1, CRITERION_MAX), done: done as boolean }
  })
}

/** Spec 0040: the tasks this one waits on, at most DEPENDS_MAX ids, each once; loop-engine refuses one that is missing
 *  or closes a cycle (400, dependency_cycle). */
function dependsOn(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > DEPENDS_MAX) bad(`depends_on is a list of at most ${DEPENDS_MAX} task ids`)
  const out: string[] = []
  for (const d of v as unknown[]) {
    checkTaskId(d, 'each of depends_on')
    if (!out.includes(d as string)) out.push(d as string)
  }
  return out
}

const CHECKS: Record<string, (v: unknown) => unknown> = {
  id: (v) => checkTaskId(v),
  title: (v) => text(v, 'title', 1, TITLE_MAX),
  description: (v) => text(v, 'description', 0, DESCRIPTION_MAX, true),
  status: (v) => choice(v, 'status', TASK_STATUSES),
  priority: (v) => choice(v, 'priority', PRIORITIES),
  assignee_agent_id: (v) => (v === null ? null : actor(v, 'assignee_agent_id')),
  parent_task_id: (v) => (v === null ? null : checkTaskId(v, 'parent_task_id')),
  run_id: (v) => pattern(v, 'run_id', RUN_ID_RE, '1 to 128 letters, digits, \'.\', \'_\' or \'-\'', { nullable: true }),
  repo: (v) => pattern(v, 'repo', REPO_RE, '1 to 100 letters, digits, \'.\', \'_\', \'/\' or \'-\'', { empty: true }),
  spec_ref: (v) => pattern(v, 'spec_ref', SPEC_REF_RE, '1 to 64 letters, digits, \'.\', \'_\', \':\', \'/\', \'#\' or \'-\'', { empty: true }),
  labels, acceptance, depends_on: dependsOn,
}
const TASK_FIELDS = ['id', 'title', 'description', 'status', 'priority', 'assignee_agent_id', 'parent_task_id', 'run_id', 'repo', 'spec_ref', 'labels', 'acceptance', 'depends_on']
const PATCH_FIELDS = TASK_FIELDS.filter((f) => f !== 'id')

function known(body: Json, allowed: readonly string[]) {
  // A field's name is the caller's text, so it is not echoed; `actor` is the app's to set, never the page's.
  if (Object.keys(body).some((k) => !allowed.includes(k))) bad(`the body has a field this action does not take; it takes ${allowed.join(', ')}`)
}
const fields = (body: Json) => Object.fromEntries(Object.entries(body).filter(([k]) => k in CHECKS).map(([k, v]) => [k, CHECKS[k](v)]))

function force(body: Json): Json {
  if (body.force === undefined || body.force === false) {
    if (body.force_reason !== undefined && body.force_reason !== null) bad('force_reason goes with force: true')
    return {}
  }
  if (body.force !== true) bad('force is true or false')
  if (body.force_reason === undefined || body.force_reason === null) bad('force: true needs a force_reason, which the event keeps')
  return { force: true, force_reason: text(body.force_reason, 'force_reason', 1, REASON_MAX).trim() }
}
const optVersion = (body: Json): Json => (body.expected_version === undefined || body.expected_version === null ? {} : { expected_version: version(body.expected_version) })

/** A new task (POST): its fields checked; the title is required, a closed status is not a new task's. */
export function checkNewTask(body: Json): Json {
  known(body, TASK_FIELDS)
  if (!('title' in body)) bad('a new task names its title')
  const out = fields(body)
  if (out.status === 'done' || out.status === 'cancelled') bad('a new task is not done or cancelled')
  return out
}
/** A change (PATCH): the fields named and the version read, which is required. */
export function checkTaskChange(body: Json): Json {
  known(body, [...PATCH_FIELDS, 'expected_version'])
  if (!('expected_version' in body)) bad('a change names the expected_version it read')
  return { ...fields(body), expected_version: version(body.expected_version) }
}
export function checkClaim(body: Json): Json {
  known(body, ['expected_version', 'force', 'force_reason'])
  return { ...optVersion(body), ...force(body) }
}
export function checkRelease(body: Json): Json {
  known(body, ['expected_version', 'force', 'force_reason', 'note'])
  return { ...optVersion(body), ...force(body), ...(body.note === undefined ? {} : { note: text(body.note, 'note', 0, BODY_MAX, true) }) }
}
export function checkHandoff(body: Json, by: string): Json {
  known(body, ['to_agent', 'note', 'status', 'expected_version'])
  for (const k of ['to_agent', 'note']) if (!(k in body)) bad(`a handoff names its ${k}`)
  const to = actor(body.to_agent, 'to_agent')
  if (to === by) bad('to_agent is another agent than the actor')
  const out: Json = { to_agent: to, note: text(body.note, 'note', 1, BODY_MAX, true), ...optVersion(body) }
  if (body.status !== undefined && body.status !== null) {
    out.status = choice(body.status, 'status', TASK_STATUSES)
    if (out.status === 'done' || out.status === 'cancelled') bad('a handoff does not close the task; set done or cancelled with a change instead')
  }
  return out
}
export function checkComment(body: Json): Json {
  known(body, ['body'])
  if (!('body' in body)) bad('a comment names its body')
  return { body: text(body.body, 'body', 1, BODY_MAX, true) }
}

const FILTERS = ['status', 'assignee', 'priority', 'repo', 'label', 'limit'] as const
/** The list's query: each of the six filters at most once, each checked; the query loop-engine is sent. */
export function checkTaskQuery(search: URLSearchParams): string {
  const seen = new Map<string, string>()
  for (const [k, v] of search) {
    if (!(FILTERS as readonly string[]).includes(k)) bad(`the query takes ${FILTERS.join(', ')}`)
    if (seen.has(k)) bad(`${k} is given more than once`)
    seen.set(k, v)
  }
  const out = new URLSearchParams()
  for (const [k, v] of seen) {
    if (k === 'status') choice(v, 'status', TASK_STATUSES)
    else if (k === 'priority') choice(v, 'priority', PRIORITIES)
    else if (k === 'assignee') actor(v, 'assignee')
    else if (k === 'repo') pattern(v, 'repo', REPO_RE, '1 to 100 letters, digits, \'.\', \'_\', \'/\' or \'-\'')
    else if (k === 'label') pattern(v, 'label', LABEL_RE, '1 to 40 lower-case letters, digits, \'.\', \'_\', \':\', \'/\' or \'-\'')
    else if (!/^[0-9]{1,3}$/.test(v) || Number(v) < 1 || Number(v) > LIST_MAX) bad(`limit is a whole number from 1 to ${LIST_MAX}`)
    out.set(k, v)
  }
  const q = out.toString()
  return q ? `?${q}` : ''
}

// --- the operations ------------------------------------------------------------------------------------------------------

export type TaskOp = 'tasks.list' | 'tasks.create' | 'tasks.get' | 'tasks.update' | 'tasks.claim' | 'tasks.release' | 'tasks.handoff' | 'tasks.comment'
interface TaskSpec {
  method: Method
  id: boolean
  path: (id: string) => string
  /** The checked body for loop-engine, the actor added for a write. */
  body?: (b: Json, by: string) => Json
  result: (r: unknown) => unknown
}
const at = (id: string) => `/workbench/tasks/${encodeURIComponent(id)}`
const action = (a: string) => (id: string) => `${at(id)}/${a}`

export const TASK_OPS: Record<TaskOp, TaskSpec> = {
  'tasks.list': { method: 'GET', id: false, path: () => '/workbench/tasks', result: taskListOut },
  'tasks.create': { method: 'POST', id: false, path: () => '/workbench/tasks', body: (b, by) => ({ ...checkNewTask(b), actor: by }), result: taskWriteOut },
  'tasks.get': { method: 'GET', id: true, path: at, result: taskDetailOut },
  'tasks.update': { method: 'PATCH', id: true, path: at, body: (b, by) => ({ ...checkTaskChange(b), actor: by }), result: taskWriteOut },
  'tasks.claim': { method: 'POST', id: true, path: action('claim'), body: (b, by) => ({ ...checkClaim(b), actor: by }), result: taskWriteOut },
  'tasks.release': { method: 'POST', id: true, path: action('release'), body: (b, by) => ({ ...checkRelease(b), actor: by }), result: taskWriteOut },
  'tasks.handoff': { method: 'POST', id: true, path: action('handoff'), body: (b, by) => ({ ...checkHandoff(b, by), actor: by }), result: taskWriteOut },
  'tasks.comment': { method: 'POST', id: true, path: action('comment'), body: (b, by) => ({ ...checkComment(b), actor: by }), result: taskWriteOut },
}

async function readBody(req: Request): Promise<Json> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const raw = await req.text()
  if (raw.trim() === '') return {}
  if (type !== 'application/json') bad('the body must be application/json')
  if (Buffer.byteLength(raw) > WB_MAX_REQUEST) bad(`the body is at most ${WB_MAX_REQUEST} bytes`)
  let body: unknown
  try { body = JSON.parse(raw) } catch { return bad('the body is not JSON') }
  if (!isObj(body)) bad('the body must be a JSON object')
  return body as Json
}

function answer(a: Answer, spec: TaskSpec): Answer {
  if (a.body.ok !== true) {
    const reason = (typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error') as WbReason
    return { status: a.status, body: { error: WB_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
  }
  const result = spec.result(a.body.result)
  if (!result) refuse(502, 'loop_api_bad_response')
  return { status: a.status, body: { ok: true, status: a.status, result } }
}

/** One task board request, in the fixed order; never throws for a refusal, and makes no call before step 5. */
export async function taskBoard(req: Request, op: TaskOp, id: string | null = null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const spec = TASK_OPS[op]
  const write = spec.method !== 'GET'
  try {
    if (!configured(env)) refuse(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) refuse(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) refuse(401, 'sign_in_required')
    if (write && !isAdmin(session, env)) refuse(403, 'forbidden_admin_required')
    const search = new URL(req.url).searchParams
    const query = op === 'tasks.list' ? checkTaskQuery(search) : ([...search].length ? bad('only the task list takes a query') : '')
    const key = spec.id ? checkTaskId(id) : ''
    const body = spec.body ? spec.body(await readBody(req), actorFor(session)) : null
    return answer(await call(spec.path(key) + query, body, callDeps(env, deps), spec.method), spec)
  } catch (e) {
    return refusal(e)
  }
}

export async function respondTaskBoard(req: Request, op: TaskOp, id: string | null = null): Promise<Response> {
  const a = await taskBoard(req, op, id)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

// --- the page's first read -----------------------------------------------------------------------------------------------

/** What /work shows on first paint: off (no cookie read, no call), signed out (no call), else the board's first
 *  LIST_DEFAULT tasks and the workbench agents for the pickers, at once, each null with its sentence when it failed.
 *  `fallback` is the caller's: a read-only copy of the board from schema loop while loop control is off. */
export async function loadWorkBoard(cookie: () => string | undefined, deps: Deps = {}, fallback?: () => Promise<WorkBoardView['fallback']>): Promise<WorkBoardView> {
  const env = deps.env ?? process.env
  const view: WorkBoardView = { state: 'off', canWrite: false, actor: null, board: null, agents: null, notes: {} }
  if (!configured(env)) return fallback ? { ...view, fallback: await fallback() } : view
  const c = cookie()
  const session = sessionFrom(c, env, deps.now)
  if (!session) return { ...view, state: 'signed_out' }
  const req = new Request(`http://app.invalid/api/v1/workbench/tasks?limit=${LIST_DEFAULT}`, { headers: c ? { cookie: `${SESSION_COOKIE}=${c}` } : {} })
  const [tasks, agents] = await Promise.all([taskBoard(req, 'tasks.list', null, deps), readWorkbench('agents.list', c, deps)])
  const notes: WorkBoardView['notes'] = {}
  const board = tasks.body.ok === true ? tasks.body.result as WorkTaskList : (notes.tasks = String(tasks.body.error ?? WB_REASONS.loop_api_error), null)
  const list = agents.body.ok === true ? ((agents.body.result as Json).agents as { agent_id: string; display_name: string }[]) : (notes.agents = String(agents.body.error ?? WB_REASONS.loop_api_error), null)
  return {
    state: 'on', canWrite: controlState(env, deps.readFile) === 'on' && isAdmin(session, env), actor: actorFor(session), board, notes,
    agents: list ? list.map((a): BoardAgent => ({ agent_id: a.agent_id, display_name: a.display_name })) : null,
  }
}

/** Spec 0043: what /agents' coordination graph reads of the board, by the same rules as /work: the first LIST_DEFAULT
 *  tasks, then the timelines of at most HANDOFF_READS of them (the most recently changed that an agent holds or is
 *  assigned) for their handoff events. Off, signed out or refused: no tasks, and a sentence saying why. */
export async function loadCoordinationWork(cookie: string | undefined, deps: Deps = {}, known: CoordinationKnown = {}): Promise<CoordinationWork> {
  const none = (note: string): CoordinationWork => ({ tasks: null, events: [], eventsFrom: 0, note })
  if (!configured(deps.env ?? process.env)) return none('loop control is off')
  const headers: Record<string, string> = cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}
  let tasks = known.tasks ?? null
  if (!tasks) {
    const list = await taskBoard(new Request(`http://app.invalid/api/v1/workbench/tasks?limit=${LIST_DEFAULT}`, { headers }), 'tasks.list', null, deps)
    if (list.body.ok !== true) return none(String(list.body.error ?? WB_REASONS.loop_api_error))
    tasks = (list.body.result as WorkTaskList).tasks
  }
  const read = tasks.filter((t) => t.assignee_agent_id || t.claimed_by).sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0)).slice(0, HANDOFF_READS)
  const have = new Map((known.details ?? []).map((d) => [d.task.id, d]))
  const details = await Promise.all(read.map(async (t): Promise<WorkTaskDetail | null> => {
    if (have.has(t.id)) return have.get(t.id)!
    const d = await taskBoard(new Request(`http://app.invalid/api/v1/workbench/tasks/${encodeURIComponent(t.id)}`, { headers }), 'tasks.get', t.id, deps)
    return d.body.ok === true ? d.body.result as WorkTaskDetail : null
  }))
  const events = details.flatMap((d) => (d ? d.events.filter((e) => e.kind === 'handoff') : []))
  return { tasks, events, eventsFrom: read.length, note: null }
}

/** Spec 0054: what a page has already read of the board (its tasks, a task's history), so it is not read twice. */
export interface CoordinationKnown { tasks?: WorkTask[] | null; details?: readonly WorkTaskDetail[] }

/** One task with its history for /work?task=<id>, by the read's rules; null when off, signed out, refused or failed. */
export async function loadTaskDetail(id: string, cookie: string | undefined, deps: Deps = {}): Promise<WorkTaskDetail | null> {
  if (!TASK_ID_RE.test(id) || !configured(deps.env ?? process.env)) return null
  const req = new Request(`http://app.invalid/api/v1/workbench/tasks/${encodeURIComponent(id)}`, { headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {} })
  const a = await taskBoard(req, 'tasks.get', id, deps)
  return a.body.ok === true ? a.body.result as WorkTaskDetail : null
}
