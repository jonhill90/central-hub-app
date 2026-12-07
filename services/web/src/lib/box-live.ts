// /api/v1/workbench/boxes* (spec 0046): an agent's box, launched, watched, sent commands and stopped through
// `loop-engine serve` (its /workbench/boxes*, box_live.py). A box's log and terminal lines are an admin's to read, as a
// harness job's are (harness-workers.ts): every operation, reads too, is admins only, in the fixed order:
//
// 1. off: with LOOP_ENGINE_API_URL unset every path answers 503 `loop_control_not_configured` and makes no call;
// 2. a change (POST) is from this site: X-Central-Hub-Action: 1 and a same-origin Origin, else 403;
// 3. a valid session (401) of a group in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403;
// 4. the box id, query and body checked here, else 400 naming the field and never its value (a command is checked
//    for loop-engine's rules on shells again, so an obvious refusal never leaves the app);
// 5. one request; its answer rebuilt to the contract's fields, each checked, else 502 `loop_api_bad_response`.
//
// Every line passed on is masked again for anything shaped like a key (loop-engine already redacted it), and every answer
// is `Cache-Control: no-store`.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Reason } from './loop-control'
import { ACTOR_HEADER, LEFT_KEY, SLUG, WB_REASONS, changeActor, isObj, knownCode, refusal, type WbReason } from './workbench-control'
import { BOX_EVENT_KINDS, BOX_ID_RE, BOX_STATUSES, BOX_TARGETS_ALL, COMMAND_MAX, type WbBox, type WbBoxEvent } from './boxes'

type Json = Record<string, unknown>
export type BoxOp = 'status' | 'list' | 'launch' | 'detail' | 'exec' | 'stop'
const MAX_REQUEST = 16 * 1024
const EVENTS_MAX = 2000
const LIST_MAX = 200
const K8S_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/
const POD_NAME = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
const CODE = /^[a-z_]{1,40}$/
const CONTROL = /[\p{Cc}\p{Cs}]/u
const SHELL = /[;&|`$<>(){}]/

const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }
const str = (v: unknown, max: number): v is string => typeof v === 'string' && [...v].length <= max
const time = (v: unknown) => typeof v === 'string' && TIME.test(v)
const timeOrNull = (v: unknown) => v === null || time(v)
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0

/** A line as the page shows it: anything still shaped like a key masked (belt and braces; loop-engine redacts first). */
export function maskLine(line: string): string {
  return line.replace(new RegExp(LEFT_KEY.source, 'gi'), '[redacted]')
}

export function checkBoxId(v: unknown): string {
  if (typeof v !== 'string' || !BOX_ID_RE.test(v)) bad('a box id is bx- and 8 to 64 lower-case hex digits')
  return v as string
}

/** POST /api/v1/workbench/boxes's body: {agent_id, run_id?, dry_run?, template_id?} (spec 0050: a box template's id). */
export function checkLaunch(body: Json): Json {
  const unknown = Object.keys(body).filter((k) => !['agent_id', 'run_id', 'dry_run', 'template_id'].includes(k))
  if (unknown.length) bad(`unknown field: ${unknown.slice(0, 5).map((k) => k.slice(0, 64).replace(/[^\x20-\x7e]/g, '?')).join(', ')}`)
  if (typeof body.agent_id !== 'string' || !SLUG.test(body.agent_id)) bad('agent_id is 1 to 64 lower-case letters, digits, \'_\' or \'-\'')
  const out: Json = { agent_id: body.agent_id }
  if ('run_id' in body) out.run_id = body.run_id === null ? null : typeof body.run_id === 'string' && RUN_ID.test(body.run_id) ? body.run_id : bad('run_id is null or a run id')
  if ('dry_run' in body) out.dry_run = typeof body.dry_run === 'boolean' ? body.dry_run : bad('dry_run is true or false')
  if ('template_id' in body && body.template_id !== null) {
    out.template_id = typeof body.template_id === 'string' && /^bt-[0-9a-f]{16}$/.test(body.template_id) ? body.template_id : bad('template_id is null or bt- and 16 lower-case hex digits')
  }
  return out
}

/** POST .../exec's body: exactly {command} (no shell metacharacter) or {note}, one line of 1 to 500 characters. */
export function checkExec(body: Json): Json {
  const keys = Object.keys(body)
  if (keys.length !== 1 || !['command', 'note'].includes(keys[0])) bad('the body is {"command": "..."} or {"note": "..."}')
  const [k] = keys
  const v = body[k]
  if (typeof v !== 'string' || !v.trim() || [...v].length > COMMAND_MAX) bad(`${k} is one line of 1 to ${COMMAND_MAX} characters`)
  if (CONTROL.test(v as string)) bad(`${k} has a control character`)
  if (k === 'command' && SHELL.test(v as string)) bad('no shell: a command has no ; & | ` $ < > ( ) { }')
  return { [k]: v }
}

/** The list's query (agent_id, status, limit) or a box's (after_seq, limit), each at most once. */
export function checkQuery(op: 'list' | 'detail', search: URLSearchParams): string {
  const allowed = op === 'list' ? ['agent_id', 'status', 'limit'] : ['after_seq', 'limit']
  const out = new URLSearchParams()
  for (const key of new Set(search.keys())) {
    if (!allowed.includes(key) || search.getAll(key).length !== 1) bad(`the query takes ${allowed.join(', ')}, once each`)
    const v = search.get(key) as string
    if (key === 'agent_id' && !SLUG.test(v)) bad('agent_id is a workbench slug')
    if (key === 'status' && !(BOX_STATUSES as readonly string[]).includes(v)) bad(`status is one of ${BOX_STATUSES.join(', ')}`)
    if (key === 'limit' && (!/^\d{1,4}$/.test(v) || Number(v) < 1 || Number(v) > (op === 'list' ? LIST_MAX : EVENTS_MAX))) bad(`limit is 1 to ${op === 'list' ? LIST_MAX : EVENTS_MAX}`)
    if (key === 'after_seq' && !/^\d{1,18}$/.test(v)) bad('after_seq is a whole number')
    out.set(key, v)
  }
  const q = out.toString()
  return q ? `?${q}` : ''
}

// --- what comes back -------------------------------------------------------------------------------------------------------

const BOX_FIELDS = ['box_id', 'agent_id', 'run_id', 'target', 'k8s_namespace', 'k8s_job_name', 'pod_name', 'status', 'exit_code', 'command_summary', 'created_by', 'dry_run', 'log_lines_read', 'started_at', 'finished_at', 'created_at', 'updated_at'] as const

export function boxOut(r: unknown): WbBox | null {
  if (!isObj(r)) return null
  const ok = typeof r.box_id === 'string' && BOX_ID_RE.test(r.box_id) && SLUG.test(String(r.agent_id)) && (r.run_id === null || (typeof r.run_id === 'string' && RUN_ID.test(r.run_id)))
    && (BOX_TARGETS_ALL as readonly unknown[]).includes(r.target) && K8S_NAME.test(String(r.k8s_namespace)) && K8S_NAME.test(String(r.k8s_job_name))
    && (r.pod_name === null || POD_NAME.test(String(r.pod_name))) && (BOX_STATUSES as readonly unknown[]).includes(r.status)
    && (r.exit_code === null || (Number.isInteger(r.exit_code) && (r.exit_code as number) >= 0 && (r.exit_code as number) <= 255))
    && str(r.command_summary, 200) && str(r.created_by, 128) && typeof r.dry_run === 'boolean' && count(r.log_lines_read)
    && timeOrNull(r.started_at) && timeOrNull(r.finished_at) && time(r.created_at) && time(r.updated_at)
  if (!ok) return null
  const out = Object.fromEntries(BOX_FIELDS.map((k) => [k, r[k]])) as unknown as WbBox
  return { ...out, command_summary: maskLine(out.command_summary) }
}

function eventOut(r: unknown): WbBoxEvent | null {
  if (!isObj(r) || !count(r.seq) || !(BOX_EVENT_KINDS as readonly unknown[]).includes(r.kind) || !str(r.line, 4000) || !time(r.created_at)) return null
  return { seq: r.seq as number, kind: r.kind as WbBoxEvent['kind'], line: maskLine(r.line as string), created_at: r.created_at as string }
}

function eventsOut(v: unknown): WbBoxEvent[] | null {
  if (!Array.isArray(v) || v.length > EVENTS_MAX) return null
  const out = v.map(eventOut)
  return out.every(Boolean) ? out as WbBoxEvent[] : null
}

function statusOut(r: unknown): Json | null {
  if (!isObj(r) || typeof r.live_enabled !== 'boolean' || !['c1', 'local'].includes(String(r.target)) || !K8S_NAME.test(String(r.target_namespace))
    || !count(r.active_count) || !count(r.max_active)) return null
  // Spec 0058: three more fields, each off or false when loop-engine does not say (an older one), and checked when it does.
  const tty = r.tty_transport ?? 'off'
  const tokens = r.box_tokens_enabled ?? false
  const watch = r.watch_default_enabled ?? false
  if (!['off', 'k8s', 'local'].includes(String(tty)) || typeof tokens !== 'boolean' || typeof watch !== 'boolean') return null
  return { live_enabled: r.live_enabled, target: r.target, target_namespace: r.target_namespace, active_count: r.active_count, max_active: r.max_active,
    tty_transport: tty, box_tokens_enabled: tokens, watch_default_enabled: watch }
}

function listOut(r: unknown): Json | null {
  if (!isObj(r) || !Array.isArray(r.boxes) || r.boxes.length > LIST_MAX || typeof r.live_enabled !== 'boolean' || !count(r.active_count) || !count(r.limit)) return null
  const boxes = r.boxes.map(boxOut)
  return boxes.every(Boolean) ? { boxes, count: boxes.length, limit: r.limit, live_enabled: r.live_enabled, active_count: r.active_count } : null
}

function detailOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const box = boxOut(r.box)
  const events = eventsOut(r.events)
  if (!box || !events || !count(r.last_seq) || typeof r.more !== 'boolean' || typeof r.live_enabled !== 'boolean'
    || !(r.refresh_error === null || (typeof r.refresh_error === 'string' && CODE.test(r.refresh_error)))) return null
  return { box, events, last_seq: r.last_seq, more: r.more, live_enabled: r.live_enabled, refresh_error: r.refresh_error }
}

function execOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const box = boxOut(r.box)
  const events = eventsOut(r.events)
  if (!box || !events || !(r.exit_code === null || (Number.isInteger(r.exit_code) && (r.exit_code as number) >= 0 && (r.exit_code as number) <= 255))
    || !(r.duration_ms === null || count(r.duration_ms))) return null
  return { box, events, exit_code: r.exit_code, duration_ms: r.duration_ms }
}

// --- the operations -------------------------------------------------------------------------------------------------------

export async function readBody(req: Request, max = MAX_REQUEST): Promise<Json> {
  const raw = await req.text()
  if (raw.trim() === '') return {}
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') bad('the body must be application/json')
  if (Buffer.byteLength(raw) > max) bad(`the body is at most ${max} bytes`)
  let body: unknown
  try { body = JSON.parse(raw) } catch { return bad('the body is not JSON') }
  if (!isObj(body)) bad('the body must be a JSON object')
  return body as Json
}

/** loop-engine's refusal: the app's fixed sentence, and its `code` when it is one of box_live.py's fixed reasons. */
export function refused(a: Answer): Answer {
  const reason = (typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error') as WbReason
  return { status: a.status, body: { error: WB_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}), ...knownCode(a.body) } }
}

/** One box request, in the fixed order; never throws for a refusal, and makes no call before step 5. */
export async function boxRequest(req: Request, op: BoxOp, boxId: string | null = null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const write = op === 'launch' || op === 'exec' || op === 'stop'
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason, 'only an admin may use an agent\'s box')
    const search = new URL(req.url).searchParams
    const id = op === 'detail' || op === 'exec' || op === 'stop' ? checkBoxId(boxId) : null
    let path = '/workbench/boxes'
    let body: Json | null = null
    if (op === 'status') path += '/status'
    if (op === 'list' || op === 'detail') path += (id ? `/${id}` : '') + checkQuery(op, search)
    else if ([...search.keys()].length) bad('this box path takes no query')
    if (op === 'launch') body = checkLaunch(await readBody(req))
    if (op === 'exec') { path += `/${id}/exec`; body = checkExec(await readBody(req)) }
    if (op === 'stop') { path += `/${id}/stop`; if (Object.keys(await readBody(req)).length) bad('the body is {} and nothing else'); body = {} }
    const a = await call(path, body, callDeps(env, deps), write ? 'POST' : 'GET', write ? { [ACTOR_HEADER]: changeActor(session) } : {})
    if (a.body.ok !== true) return refused(a)
    const result = (op === 'status' ? statusOut : op === 'list' ? listOut : op === 'exec' ? execOut : detailOut)(a.body.result)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: a.status, body: { ok: true, status: a.status, result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondBox(req: Request, op: BoxOp, boxId: string | null = null): Promise<Response> {
  const a = await boxRequest(req, op, boxId)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}
