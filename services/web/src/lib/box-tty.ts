// /api/v1/workbench/boxes/<id>/tty* and /watch (spec 0058): a box's interactive terminal and its read-only watch view,
// through `loop-engine serve` (its /workbench/boxes/<id>/tty* and /watch). The same fixed order as box-live.ts, with the
// flag after the caller is known:
//
// 1. off: with LOOP_ENGINE_API_URL unset every path answers 503 `loop_control_not_configured` and makes no call;
// 2. a change (POST, DELETE) is from this site: X-Central-Hub-Action: 1 and a same-origin Origin, else 403;
// 3. a valid session (401) of a group in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403;
// 4. HUB_ENABLE_BOX_TTY is exactly "1" or "true", read on this request, else 404 `box_tty_off` and no call;
// 5. the box id, session id, query and body checked here, else 400 naming the field and never its value;
// 6. one request; its answer rebuilt to the contract's fields, each checked, else 502 `loop_api_bad_response`.
//
// loop-engine also answers these paths as an RFC 6455 WebSocket when asked to upgrade; a Next route handler cannot
// upgrade a connection, so the app uses only the HTTP forms: a long poll (GET ?after&wait_ms) for output, and POSTs for
// keystrokes and size. Every answer is `Cache-Control: no-store`.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Env, type Reason } from './loop-control'
import { ACTOR_HEADER, changeActor, isObj, refusal } from './workbench-control'
import { checkBoxId, readBody, refused } from './box-live'
import {
  BOX_ID_RE, BOX_TTY_ENV, BOX_TTY_OFF, TTY_COLS_MAX, TTY_INPUT_MAX, TTY_ROWS_MAX, TTY_SESSION_RE, TTY_TRANSPORTS, TTY_WAIT_MAX, WATCH_STATUSES,
  ttyFlagOn, type WbBoxWatch, type WbTtySession,
} from './boxes'

type Json = Record<string, unknown>
export type TtyOp = 'open' | 'poll' | 'input' | 'close' | 'watch'
/** An input of 8192 characters, each escaped as \uXXXX in the worst case, and the size. */
const MAX_INPUT_REQUEST = 64 * 1024
/** The longest base64 passed on: loop-engine's answer is itself capped at the app's 256 KiB read. */
const B64_MAX = 256 * 1024
const B64 = /^[A-Za-z0-9+/]*={0,2}$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
const CLOSE_REASON = /^[\x20-\x7e]{1,120}$/
// An address, or '[redacted]' when it is the very host the app reaches loop-engine on (loopback in development).
const BIND = /^(\d{1,3}\.){3}\d{1,3}$|^::1$|^\[redacted\]$/
const OFFSET_RE = /^\d{1,15}$/

const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0
const time = (v: unknown) => typeof v === 'string' && TIME.test(v)
const b64 = (v: unknown) => typeof v === 'string' && v.length <= B64_MAX && v.length % 4 === 0 && B64.test(v)

/** Whether the box terminal and watch view are on: HUB_ENABLE_BOX_TTY exactly "1" or "true", read when asked. */
export function boxTtyEnabled(env: Env = process.env): boolean {
  return ttyFlagOn(env[BOX_TTY_ENV])
}

export function checkSessionId(v: unknown): string {
  if (typeof v !== 'string' || !TTY_SESSION_RE.test(v)) bad('a session id is tty- and 32 lower-case hex digits')
  return v as string
}

function size(body: Json, out: Json): void {
  for (const [k, max] of [['cols', TTY_COLS_MAX], ['rows', TTY_ROWS_MAX]] as const) {
    if (!(k in body)) continue
    const v = body[k]
    if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > max) bad(`${k} is a whole number from 1 to ${max}`)
    out[k] = v
  }
}

/** POST .../tty's body: {cols?, rows?}, or nothing. */
export function checkTtyOpen(body: Json): Json {
  const unknown = Object.keys(body).filter((k) => !['cols', 'rows'].includes(k))
  if (unknown.length) bad('the body is {"cols"?: 1 to 500, "rows"?: 1 to 200}')
  const out: Json = {}
  size(body, out)
  return out
}

/** POST .../tty/<session>'s body: {input?, cols?, rows?}, at least one; input is at most 8192 characters and UTF-8 bytes. */
export function checkTtyInput(body: Json): Json {
  const keys = Object.keys(body)
  if (!keys.length || keys.some((k) => !['input', 'cols', 'rows'].includes(k))) bad('the body is {"input"?, "cols"?, "rows"?}, at least one')
  const out: Json = {}
  if ('input' in body) {
    const v = body.input
    if (typeof v !== 'string' || [...v].length > TTY_INPUT_MAX || Buffer.byteLength(v, 'utf8') > TTY_INPUT_MAX) bad(`input is text of at most ${TTY_INPUT_MAX} characters and ${TTY_INPUT_MAX} UTF-8 bytes`)
    out.input = v
  }
  size(body, out)
  return out
}

/** A poll's query: after (a byte offset) and wait_ms (0 to 5000), each at most once. */
export function checkPollQuery(search: URLSearchParams): string {
  const out = new URLSearchParams()
  for (const key of new Set(search.keys())) {
    if (!['after', 'wait_ms'].includes(key) || search.getAll(key).length !== 1) bad('the query takes after, wait_ms, once each')
    const v = search.get(key) as string
    if (key === 'after' && !OFFSET_RE.test(v)) bad('after is a whole number of bytes')
    if (key === 'wait_ms' && (!/^\d{1,4}$/.test(v) || Number(v) > TTY_WAIT_MAX)) bad(`wait_ms is 0 to ${TTY_WAIT_MAX}`)
    out.set(key, String(Number(v)))
  }
  const q = out.toString()
  return q ? `?${q}` : ''
}

/** The watch view's query: snapshot=1, or nothing. */
export function checkWatchQuery(search: URLSearchParams): string {
  const keys = [...search.keys()]
  if (!keys.length) return ''
  if (keys.length !== 1 || keys[0] !== 'snapshot' || search.get('snapshot') !== '1') bad('the query is snapshot=1, or nothing')
  return '?snapshot=1'
}

// --- what comes back -------------------------------------------------------------------------------------------------------

const SESSION_FIELDS = ['session_id', 'box_id', 'transport', 'cols', 'rows', 'status', 'created_at', 'last_activity_at', 'expires_at', 'idle_timeout_seconds', 'bytes_in', 'bytes_out', 'exit_code', 'close_reason'] as const

/** A session kept to the contract's fields; loop-engine's ws_path is not passed on (the browser never reaches it). */
export function ttySessionOut(r: unknown, boxId: string, sessionId: string | null = null): WbTtySession | null {
  if (!isObj(r)) return null
  const ok = typeof r.session_id === 'string' && TTY_SESSION_RE.test(r.session_id) && (sessionId === null || r.session_id === sessionId)
    && typeof r.box_id === 'string' && BOX_ID_RE.test(r.box_id) && r.box_id === boxId
    && (TTY_TRANSPORTS as readonly unknown[]).includes(r.transport)
    && Number.isInteger(r.cols) && (r.cols as number) >= 1 && (r.cols as number) <= TTY_COLS_MAX
    && Number.isInteger(r.rows) && (r.rows as number) >= 1 && (r.rows as number) <= TTY_ROWS_MAX
    && (r.status === 'open' || r.status === 'closed') && time(r.created_at) && time(r.last_activity_at) && time(r.expires_at)
    && count(r.idle_timeout_seconds) && count(r.bytes_in) && count(r.bytes_out)
    && (r.exit_code === null || (Number.isInteger(r.exit_code) && (r.exit_code as number) >= -255 && (r.exit_code as number) <= 255))
    && (r.close_reason === null || (typeof r.close_reason === 'string' && CLOSE_REASON.test(r.close_reason)))
  return ok ? Object.fromEntries(SESSION_FIELDS.map((k) => [k, r[k]])) as unknown as WbTtySession : null
}

function sessionResult(boxId: string, sessionId: string | null) {
  return (r: unknown): Json | null => {
    if (!isObj(r)) return null
    const session = ttySessionOut(r.session, boxId, sessionId)
    return session ? { session } : null
  }
}

function outputOut(boxId: string, sessionId: string) {
  return (r: unknown): Json | null => {
    if (!isObj(r)) return null
    const session = ttySessionOut(r.session, boxId, sessionId)
    if (!session || !b64(r.output_b64) || !count(r.offset) || !count(r.next_offset) || (r.next_offset as number) < (r.offset as number)
      || typeof r.closed !== 'boolean' || typeof r.truncated !== 'boolean') return null
    return { session, output_b64: r.output_b64, offset: r.offset, next_offset: r.next_offset, closed: r.closed, truncated: r.truncated }
  }
}

export function watchOut(r: unknown, boxId: string): WbBoxWatch | null {
  if (!isObj(r) || r.box_id !== boxId || typeof r.enabled !== 'boolean' || !(WATCH_STATUSES as readonly unknown[]).includes(r.status)
    || typeof r.bind !== 'string' || !BIND.test(r.bind) || !Number.isInteger(r.port) || (r.port as number) < 1 || (r.port as number) > 65535
    || typeof r.detail !== 'string' || [...r.detail].length > 300 || /[\p{Cc}\p{Cs}]/u.test(r.detail)
    || !(r.snapshot_b64 === null || r.snapshot_b64 === undefined || b64(r.snapshot_b64))) return null
  return { box_id: boxId, enabled: r.enabled, status: r.status as WbBoxWatch['status'], bind: r.bind, port: r.port as number, detail: r.detail, snapshot_b64: (r.snapshot_b64 as string | null | undefined) ?? null }
}

// --- the operations -------------------------------------------------------------------------------------------------------

const METHOD = { open: 'POST', poll: 'GET', input: 'POST', close: 'DELETE', watch: 'GET' } as const

/** One TTY or watch request, in the fixed order; never throws for a refusal, and makes no call before step 6. */
export async function ttyRequest(req: Request, op: TtyOp, boxId: string, sessionId: string | null = null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const method = METHOD[op]
  const write = method !== 'GET'
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason, 'only an admin may use an agent\'s box')
    if (!boxTtyEnabled(env)) return { status: 404, body: { error: BOX_TTY_OFF, reason: 'not_found', code: 'box_tty_off' } }
    const id = checkBoxId(boxId)
    const sid = op === 'open' || op === 'watch' ? null : checkSessionId(sessionId)
    const search = new URL(req.url).searchParams
    let path = `/workbench/boxes/${id}/${op === 'watch' ? 'watch' : 'tty'}${sid ? `/${sid}` : ''}`
    let body: Json | null = null
    if (op === 'poll') path += checkPollQuery(search)
    else if (op === 'watch') path += checkWatchQuery(search)
    else if ([...search.keys()].length) bad('this path takes no query')
    if (op === 'open') body = checkTtyOpen(await readBody(req))
    if (op === 'input') body = checkTtyInput(await readBody(req, MAX_INPUT_REQUEST))
    if (op === 'close' && Object.keys(await readBody(req)).length) bad('the body is empty')
    const a = await call(path, body, callDeps(env, deps), method, write ? { [ACTOR_HEADER]: changeActor(session) } : {})
    if (a.body.ok !== true) return refused(a)
    const out = op === 'poll' ? outputOut(id, sid as string) : op === 'watch' ? (r: unknown) => watchOut(r, id) as Json | null : sessionResult(id, sid)
    const result = out(a.body.result)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: a.status, body: { ok: true, status: a.status, result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondTty(req: Request, op: TtyOp, boxId: string, sessionId: string | null = null): Promise<Response> {
  const a = await ttyRequest(req, op, boxId, sessionId)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}
