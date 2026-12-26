// Opt-in, admin-only loop control from the web app (spec 0025): POST /api/v1/runs starts a run, and
// /api/v1/runs/<id>/steer, /approve and /resume steer, answer and resume one. Each is one call to `loop-engine serve`'s
// HTTP JSON API (specs 0021, 0023); this module never imports loop-engine (AGENTS.md rule 9): the routes and bodies are
// the contract, as hub-mcp's loop_control.py has them (spec 0024). Off by default: with LOOP_ENGINE_API_URL unset every
// route answers 503 `loop_control_not_configured` and makes no call, and the app stays read-only. When it is set, a
// request goes through, in order:
//
// 1. the origin: the X-Central-Hub-Action: 1 header the app's own controls send, an Origin (if any) naming this site,
//    and Sec-Fetch-Site (if any) `same-origin`; else 403 `forbidden_cross_origin`;
// 2. the caller: a valid `hub_session` (sign-in on), else 401 `sign_in_required`; a group in LOOP_ENGINE_ADMIN_GROUPS
//    (default lab-admins), else 403 `forbidden_admin_required`;
// 3. the run id and body, checked here, else 400 `bad_request`;
// 4. the setting: LOOP_ENGINE_API_URL is https, or http on loopback or to a cluster Service, with no user, password,
//    query or fragment; LOOP_ENGINE_API_TOKEN_FILE holds the bearer token, needed for any host but loopback. Anything
//    else is 503 `loop_control_misconfigured`;
// 5. one request: no redirect followed, a 10-second timeout, at most MAX_BODY bytes read back.
//
// Every reason is a fixed code (REASONS); no answer holds the URL, the token or the token file's path: loop-engine's
// answer comes back with them cut out wherever they appear, its result whole, its refusal sentence clipped.
//
// Spec 0026 adds one read: GET /api/v1/runs/graphs lists the graph files a run can start from (loop-engine's
// GET /graphs). Off as above (503), it needs only a valid session (any group the app admits, lab-viewers or
// lab-admins), no origin header since it changes nothing, and passes on only the fields the contract names. Spec 0029
// adds GET /api/v1/runs/graphs/<name>, one graph's nodes, panels and edges (loop-engine's GET /graphs/<name>), under
// the same rules plus the start form's file-name check (400), so /runs can draw it. Spec 0031: POST /api/v1/runs also
// takes a dry run's `changed_files` (loop-engine's rule, restated) and `force_reason` (1 to 500 characters once trimmed,
// no control character), and a 409 that is loop-engine's changed_files_conflict says `collision: true`, so the start
// form can offer to start again with an audited reason. Spec 0035: workbench-control.ts sends the workbench's reads and
// changes through this module's one `call`, under the same setting, token, redaction and limits.
import { readFileSync } from 'node:fs'
import { loadConfig } from './auth/config'
import { deriveKey, unseal } from './auth/crypto'
import { SESSION_COOKIE, type Session } from './auth/guard'

export const URL_ENV = 'LOOP_ENGINE_API_URL'
export const TOKEN_FILE_ENV = 'LOOP_ENGINE_API_TOKEN_FILE'
export const ADMIN_GROUPS_ENV = 'LOOP_ENGINE_ADMIN_GROUPS'
export const DEFAULT_ADMIN_GROUPS = 'lab-admins'
export const ACTION_HEADER = 'x-central-hub-action'

export const TIMEOUT_MS = 10_000
export const MAX_BODY = 256 * 1024
export const MAX_REQUEST = 16 * 1024
const TOKEN_MAX = 4096
const DETAIL_MAX = 300
const ERRORS_MAX = 20

export const GRAPH_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/
export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const INPUT_KEY = /^[a-z][a-z0-9_]{0,63}$/
const INPUTS_MAX = 32
const INPUT_MAX = 4000
export const MESSAGE_MAX = 2000
export const ANSWERS = ['YES', 'NO'] as const
// loop-engine's rule for POST /runs' changed_files (spec 0023), restated here, not imported (AGENTS.md rule 9).
export const CHANGED_MAX = 200
const CHANGED_PATH = /^[\x20-\x5b\x5d-\x7e]{1,256}$/ // printable ASCII but the backslash
export const FORCE_REASON_MAX = 500
export const FORK_STEP_MAX = 10_000 // spec 0056: a run's step index, under the runner's own step limit
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/
const TOKEN_RE = /^[\x21-\x7e]+$/ // visible ASCII: nothing that could end or fold a header
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const CLUSTER_SUFFIXES = ['.svc', '.svc.cluster.local']

// loop-engine's status, as a code: what each refusal of spec 0021 and 0023 means (hub-mcp's STATUS_REASONS).
const STATUS_REASONS: Record<number, string> = {
  400: 'bad_request', 401: 'loop_api_unauthorized', 403: 'loop_api_forbidden', 404: 'not_found', 405: 'bad_request',
  409: 'conflict', 411: 'bad_request', 413: 'bad_request', 415: 'bad_request', 422: 'invalid_graph',
  429: 'too_many_runs', 503: 'loop_api_unavailable',
}
// The statuses of loop-engine's that this app answers as they are; any other (401, a 5xx) is the app's 502.
const PASSED_ON = new Set([400, 403, 404, 409, 422, 429, 503])

/** Every reason and its fixed sentence; no sentence is built from a URL, a path, a token or an exception. */
export const REASONS = {
  loop_control_not_configured: 'loop control is off: LOOP_ENGINE_API_URL is not set',
  forbidden_cross_origin: 'this action is taken only from the app\'s own pages',
  sign_in_required: 'sign in first',
  forbidden_admin_required: 'only an admin may start, steer, answer or resume a run',
  bad_request: 'the request is not allowed',
  loop_control_misconfigured: 'loop control is misconfigured; the app\'s settings need a fix',
  loop_api_unreachable: 'loop-engine could not be reached',
  loop_api_timeout: 'loop-engine did not answer in time',
  loop_api_redirect_refused: 'loop-engine answered with a redirect, which is never followed',
  loop_api_bad_response: 'loop-engine\'s answer could not be read',
  loop_api_unauthorized: 'loop-engine refused the app\'s token',
  loop_api_forbidden: 'loop-engine refused the action',
  not_found: 'no such run or graph',
  conflict: 'the run is not in a state for this action',
  invalid_graph: 'the graph is not valid',
  too_many_runs: 'loop-engine is running as many runs as it may',
  loop_api_unavailable: 'loop-engine is unavailable',
  loop_api_error: 'loop-engine could not do the action',
} as const
export type Reason = keyof typeof REASONS

export type Action = 'start' | 'steer' | 'approve' | 'resume' | 'fork'
export type Env = Record<string, string | undefined>
export interface Deps { env?: Env; fetchFn?: typeof fetch; readFile?: (f: string) => Buffer; timeoutMs?: number; now?: number }

/** What a control route answers: its HTTP status and JSON body. */
export interface Answer { status: number; body: Record<string, unknown> }

export class Refused extends Error {
  constructor(public status: number, public reason: Reason, public detail?: string) { super(reason) }
}
const refuse = (status: number, reason: Reason, detail?: string): never => { throw new Refused(status, reason, detail) }

/** Whether LOOP_ENGINE_API_URL is set: the app then offers loop control to admins. */
export function configured(env: Env = process.env): boolean {
  return Boolean((env[URL_ENV] ?? '').trim())
}

export function adminGroups(env: Env = process.env): Set<string> {
  const raw = env[ADMIN_GROUPS_ENV] ?? DEFAULT_ADMIN_GROUPS
  return new Set(raw.split(',').map((g) => g.trim().replace(/^\/+/, '')).filter(Boolean))
}

/** The signed-in caller from the session cookie's value, or null (sign-in off or broken, no cookie, a bad cookie). */
export function sessionFrom(cookie: string | undefined, env: Env = process.env, now = Date.now()): Session | null {
  const cfg = loadConfig(env)
  if (cfg.mode !== 'oidc') return null
  const s = unseal<Session>(cookie, deriveKey(cfg, 'session'), now)
  return s && typeof s.sub === 'string' && Array.isArray(s.groups) ? s : null
}

/** An empty LOOP_ENGINE_ADMIN_GROUPS admits nobody. Keycloak's leading '/' is dropped on both sides. */
export function isAdmin(session: Session | null, env: Env = process.env): boolean {
  if (!session) return false
  const admins = adminGroups(env)
  return session.groups.some((g) => typeof g === 'string' && admins.has(g.replace(/^\/+/, '')))
}

/** The setting, checked: base URL without a trailing '/', and whether its host is loopback. */
export function baseUrl(env: Env = process.env): { base: string; loopback: boolean } {
  const raw = (env[URL_ENV] ?? '').trim()
  let u: URL
  try { u = new URL(raw) } catch { return refuse(503, 'loop_control_misconfigured') }
  const host = u.hostname.toLowerCase()
  const authority = raw.replace(/^[a-z]+:\/\//i, '').split('/')[0]
  if (!host || u.username || u.password || u.search || u.hash || raw.includes('?') || raw.includes('#') || authority.includes('@')) refuse(503, 'loop_control_misconfigured')
  const loopback = LOOPBACK.has(host)
  const ok = u.protocol === 'https:' || (u.protocol === 'http:' && (loopback || CLUSTER_SUFFIXES.some((s) => host.endsWith(s))))
  if (!ok) refuse(503, 'loop_control_misconfigured')
  return { base: `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`, loopback }
}

function readToken(loopback: boolean, env: Env, readFile: (f: string) => Buffer): string | null {
  const file = (env[TOKEN_FILE_ENV] ?? '').trim()
  if (!file) return loopback ? null : refuse(503, 'loop_control_misconfigured')
  let data: Buffer
  try { data = readFile(file) } catch { return refuse(503, 'loop_control_misconfigured') }
  const token = data.toString('latin1').trim()
  if (data.length > TOKEN_MAX || !TOKEN_RE.test(token)) refuse(503, 'loop_control_misconfigured')
  return token
}

/** Read the optional bearer token from LOOP_ENGINE_API_TOKEN_FILE without throwing or logging it. */
export function readBearerToken(env: Env = process.env, readFile: (f: string) => Buffer = readFileSync): string | null {
  try {
    return readToken(true, env, readFile)
  } catch {
    return null
  }
}

/** 'off' (unset), 'misconfigured' or 'on': whether the pages offer the controls at all. Reads the token file, never shows it. */
export function controlState(env: Env = process.env, readFile: (f: string) => Buffer = readFileSync): 'off' | 'misconfigured' | 'on' {
  if (!configured(env)) return 'off'
  try { readToken(baseUrl(env).loopback, env, readFile); return 'on' } catch { return 'misconfigured' }
}

/** Whether a page should show this caller the controls: loop control on and the caller an admin. */
export function canControl(cookie: string | undefined, env: Env = process.env): boolean {
  return controlState(env) === 'on' && isAdmin(sessionFrom(cookie, env), env)
}

// --- the origin --------------------------------------------------------------------------------------------------------

/** A request the app's own pages made: the action header, and no Origin or Sec-Fetch-Site saying another site. An
 *  Origin is compared whole, scheme included: with sign-in on, to one of HUB_PUBLIC_URLS exactly; else to this
 *  request's own scheme and host (X-Forwarded-Proto and -Host first). */
export function sameOrigin(headers: Headers, url: string, env: Env = process.env): boolean {
  if (headers.get(ACTION_HEADER) !== '1') return false
  const site = headers.get('sec-fetch-site')
  if (site !== null && site !== 'same-origin') return false
  const origin = headers.get('origin')
  if (origin === null) return true
  let o: URL
  try { o = new URL(origin) } catch { return false }
  if (o.origin !== origin.replace(/\/$/, '')) return false
  const cfg = loadConfig(env)
  if (cfg.mode === 'oidc') return cfg.origins.some((x) => x.toLowerCase() === o.origin.toLowerCase())
  const first = (v: string | null) => (v ?? '').split(',')[0].trim().toLowerCase()
  const proto = first(headers.get('x-forwarded-proto')) || new URL(url).protocol.replace(/:$/, '')
  const host = first(headers.get('x-forwarded-host')) || first(headers.get('host')) || new URL(url).host
  return o.origin.toLowerCase() === `${proto}://${host}`
}

/** The control POSTs (spec 0025; spec 0056's fork), which the sign-in proxy lets through while loop control is off, so
 *  they answer 503. */
export function isControlPost(method: string, pathname: string): boolean {
  return method === 'POST' && (pathname === '/api/v1/runs' || /^\/api\/v1\/runs\/[^/]+\/(steer|approve|resume|fork)$/.test(pathname))
}

/** The graph list (spec 0026), which the sign-in proxy also lets through while loop control is off, so it answers 503. */
export const GRAPHS_PATH = '/api/v1/runs/graphs'
export function isGraphsGet(method: string, pathname: string): boolean {
  return (method === 'GET' || method === 'HEAD') && pathname === GRAPHS_PATH
}

export function cookieValue(headers: Headers, name: string): string | undefined {
  for (const part of (headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return undefined
}

// --- the request -------------------------------------------------------------------------------------------------------

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

async function readBody(req: Request): Promise<Json> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') refuse(400, 'bad_request', 'the body must be application/json')
  const raw = await req.text()
  if (Buffer.byteLength(raw) > MAX_REQUEST) refuse(400, 'bad_request', `the body is at most ${MAX_REQUEST} bytes`)
  let body: unknown
  try { body = raw.trim() === '' ? {} : JSON.parse(raw) } catch { return refuse(400, 'bad_request', 'the body is not JSON') }
  if (!isObj(body)) refuse(400, 'bad_request', 'the body must be a JSON object')
  return body as Json
}

function onlyKeys(body: Json, allowed: string[], shape: string) {
  if (Object.keys(body).some((k) => !allowed.includes(k))) refuse(400, 'bad_request', `the body is ${shape} and nothing else`)
}

export function checkRunId(runId: unknown): string {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) refuse(400, 'bad_request', 'a run id is 1 to 128 letters, digits, \'.\', \'_\' or \'-\', starting with a letter or digit')
  return runId as string
}

/** A dry run's changed paths: at most CHANGED_MAX relative paths of 1 to 256 printable ASCII characters, with no
 *  leading '/', backslash or '..' segment (loop-engine's rule); else 400. */
export function checkChangedFiles(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > CHANGED_MAX) refuse(400, 'bad_request', `changed_files is a list of at most ${CHANGED_MAX} paths`)
  for (const p of v as unknown[]) {
    if (typeof p !== 'string' || !CHANGED_PATH.test(p) || p.startsWith('/') || p.split('/').includes('..')) {
      refuse(400, 'bad_request', 'a changed file is a relative path of 1 to 256 printable ASCII characters: no leading \'/\', no backslash and no \'..\' segment')
    }
  }
  return [...(v as string[])]
}

/** The audited reason to start despite a collision, trimmed: 1 to FORCE_REASON_MAX characters, no control character. */
export function checkForceReason(v: unknown): string {
  if (typeof v !== 'string' || CONTROL.test(v) || v.trim().length < 1 || v.trim().length > FORCE_REASON_MAX) {
    refuse(400, 'bad_request', `force_reason is 1 to ${FORCE_REASON_MAX} characters once trimmed, with no control character`)
  }
  return (v as string).trim()
}

function checkDryRun(v: unknown): boolean {
  if (v === undefined) return true
  if (typeof v !== 'boolean') refuse(400, 'bad_request', 'dry_run is true or false')
  return v as boolean
}

/** The checked body for loop-engine and its path, or a 400 naming what is wrong. */
export function upstreamRequest(action: Action, runId: string | null, body: Json): { path: string; body: Json } {
  if (action === 'start') {
    onlyKeys(body, ['graph', 'run_id', 'inputs', 'dry_run', 'changed_files', 'force_reason'], '{"graph": "<file>.json", "run_id"?, "inputs"?, "dry_run"?, "changed_files"?, "force_reason"?}')
    const graph = body.graph
    if (typeof graph !== 'string' || !GRAPH_FILE.test(graph) || graph.includes('..')) refuse(400, 'bad_request', 'graph is a file name ending .json: letters, digits, \'.\', \'_\' or \'-\', no \'/\' or \'..\'')
    const out: Json = { graph, dry_run: checkDryRun(body.dry_run) }
    if (body.run_id !== undefined && body.run_id !== null && body.run_id !== '') out.run_id = checkRunId(body.run_id)
    if (body.inputs !== undefined && body.inputs !== null) {
      const inputs = body.inputs
      if (!isObj(inputs) || Object.keys(inputs).length > INPUTS_MAX) refuse(400, 'bad_request', `inputs is an object of at most ${INPUTS_MAX} entries`)
      for (const [k, v] of Object.entries(inputs as Json)) {
        if (!INPUT_KEY.test(k)) refuse(400, 'bad_request', 'an input\'s name is lower-case snake_case, 1 to 64 characters')
        if (typeof v !== 'string' || v.length > INPUT_MAX || v.includes('\0')) refuse(400, 'bad_request', `an input's value is a string of at most ${INPUT_MAX} characters with no NUL`)
      }
      if (Object.keys(inputs as Json).length) out.inputs = { ...(inputs as Json) }
    }
    if (body.changed_files !== undefined && body.changed_files !== null) {
      const files = checkChangedFiles(body.changed_files)
      if (files.length && out.dry_run === false) refuse(400, 'bad_request', 'changed_files is for a dry run; a live run reads its own change')
      if (files.length) out.changed_files = files
    }
    if (body.force_reason !== undefined && body.force_reason !== null) out.force_reason = checkForceReason(body.force_reason)
    return { path: '/runs', body: out }
  }
  const id = checkRunId(runId)
  const at = (a: string) => `/runs/${encodeURIComponent(id)}/${a}`
  if (action === 'steer') {
    onlyKeys(body, ['message'], '{"message": "..."}')
    const m = body.message
    if (typeof m !== 'string' || !m.trim() || m.length > MESSAGE_MAX || m.includes('\0')) refuse(400, 'bad_request', `message is 1 to ${MESSAGE_MAX} characters, not only spaces, with no NUL`)
    return { path: at('steer'), body: { message: m } }
  }
  if (action === 'approve') {
    onlyKeys(body, ['answer'], '{"answer": "YES" | "NO"}')
    if (!(ANSWERS as readonly unknown[]).includes(body.answer)) refuse(400, 'bad_request', 'answer is YES or NO')
    return { path: at('answer'), body: { answer: body.answer } }
  }
  if (action === 'fork') {
    // Spec 0056: a new run holding this run's settled steps 0 to `step`, resumed from the next; the run is never changed.
    onlyKeys(body, ['step', 'run_id', 'start'], '{"step": N, "run_id"?, "start"?}')
    if (!Number.isInteger(body.step) || (body.step as number) < 0 || (body.step as number) > FORK_STEP_MAX) refuse(400, 'bad_request', `step is a whole number from 0 to ${FORK_STEP_MAX}`)
    const out: Json = { step: body.step as number }
    if (body.run_id !== undefined && body.run_id !== null && body.run_id !== '') out.run_id = checkRunId(body.run_id)
    if (body.start !== undefined) {
      if (typeof body.start !== 'boolean') refuse(400, 'bad_request', 'start is true or false')
      out.start = body.start
    }
    return { path: at('fork'), body: out }
  }
  onlyKeys(body, ['dry_run'], '{} or {"dry_run": true | false}')
  // Spec 0040: with no dry_run, loop-engine resumes the run as it started; a live run asked to resume dry is its 409.
  return { path: at('resume'), body: body.dry_run === undefined ? {} : { dry_run: checkDryRun(body.dry_run) } }
}

// --- redaction ---------------------------------------------------------------------------------------------------------

/** value with every secret in its strings (keys too) replaced by [redacted], however deep. */
export function redact(value: unknown, secrets: string[]): unknown {
  if (typeof value === 'string') return secrets.reduce((s, x) => s.split(x).join('[redacted]'), value)
  if (Array.isArray(value)) return value.map((v) => redact(v, secrets))
  if (isObj(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [redact(k, secrets) as string, redact(v, secrets)]))
  return value
}

function scrub(text: string, secrets: string[]): string {
  // eslint-disable-next-line no-control-regex
  const t = (redact(text, secrets) as string).replace(/[\x00-\x1f\x7f]/g, ' ')
  return t.length > DETAIL_MAX ? t.slice(0, DETAIL_MAX - 1) + '…' : t
}

async function readCapped(res: Response, maxBody = MAX_BODY): Promise<Buffer | null> {
  if (!res.body) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBody) { await reader.cancel().catch(() => undefined); return null }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

// --- the call ----------------------------------------------------------------------------------------------------------

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** One request to loop-engine: a GET with no body, a POST with one, or the method named. `extra` is a header the
 *  caller has checked already, such as spec 0040's X-Central-Hub-Actor. */
/** `maxBody` (spec 0080): a route whose answer may be larger than MAX_BODY names its own cap (a studio dashboard). */
export async function call(path: string, body: Json | null, deps: Required<Pick<Deps, 'env' | 'fetchFn' | 'readFile' | 'timeoutMs'>>, method?: Method, extra: Record<string, string> = {}, maxBody = MAX_BODY): Promise<Answer> {
  const { base, loopback } = baseUrl(deps.env)
  const token = readToken(loopback, deps.env, deps.readFile)
  const host = new URL(base).host
  // Longest first, so the base URL is cut whole before any shorter secret inside it.
  const secrets = [...new Set([token, base, new URL(base).origin, host, new URL(base).hostname, (deps.env[TOKEN_FILE_ENV] ?? '').trim()].filter((s): s is string => Boolean(s)))]
    .sort((a, b) => b.length - a.length)
  const headers: Record<string, string> = { ...extra, accept: 'application/json', 'user-agent': 'central-hub-app' }
  if (body !== null) headers['content-type'] = 'application/json'
  if (token) headers.authorization = `Bearer ${token}`
  const verb = method ?? (body === null ? 'GET' : 'POST')
  const send = body === null ? { method: verb } : { method: verb, body: JSON.stringify(body) }
  let res: Response
  try {
    res = await deps.fetchFn(base + path, { ...send, headers, redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(deps.timeoutMs) })
  } catch (e) {
    const name = (e as { name?: string })?.name
    return refuse(name === 'TimeoutError' || name === 'AbortError' ? 504 : 502, name === 'TimeoutError' || name === 'AbortError' ? 'loop_api_timeout' : 'loop_api_unreachable')
  }
  if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
    await res.body?.cancel().catch(() => undefined)
    refuse(502, 'loop_api_redirect_refused')
  }
  let raw: Buffer | null
  try { raw = await readCapped(res, maxBody) } catch (e) {
    const name = (e as { name?: string })?.name
    return refuse(name === 'TimeoutError' || name === 'AbortError' ? 504 : 502, name === 'TimeoutError' || name === 'AbortError' ? 'loop_api_timeout' : 'loop_api_bad_response')
  }
  if (raw === null) refuse(502, 'loop_api_bad_response')
  let answer: unknown = null
  try { answer = raw!.length ? JSON.parse(raw!.toString('utf8')) : {} } catch { answer = null }
  if (res.status >= 200 && res.status < 300) {
    if (!isObj(answer)) refuse(502, 'loop_api_bad_response')
    return { status: res.status, body: { ok: true, status: res.status, result: redact(answer, secrets) } }
  }
  const reason = (STATUS_REASONS[res.status] ?? 'loop_api_error') as Reason
  const out: Json = { error: REASONS[reason], reason, status: res.status }
  if (isObj(answer) && typeof answer.error === 'string') out.error = scrub(answer.error, secrets) || REASONS[reason]
  // Spec 0041: an ontology refusal's entries are {field, code, message}; those three are kept, each scrubbed.
  const fieldError = (e: unknown) => isObj(e) && typeof e.field === 'string' && typeof e.code === 'string' && typeof e.message === 'string'
  if (isObj(answer) && Array.isArray(answer.errors)) {
    out.errors = answer.errors.slice(0, ERRORS_MAX).map((e) => fieldError(e)
      ? { field: scrub((e as Json).field as string, secrets), code: scrub((e as Json).code as string, secrets), message: scrub((e as Json).message as string, secrets) }
      : scrub(String(e), secrets))
  }
  // Spec 0046: loop-engine's fixed refusal code (box_live.py, connector_exec.py), a word, never its text; the caller
  // keeps it only when it is one it knows.
  if (isObj(answer) && typeof answer.code === 'string' && /^[a-z_]{1,40}$/.test(answer.code)) out.code = answer.code
  // Spec 0031: only this flag, never loop-engine's list of the other runs and their files.
  if (res.status === 409 && isObj(answer) && answer.reason === 'changed_files_conflict') out.collision = true
  // Spec 0038: a chat refusal's own fields, redacted here and checked field by field in workbench-chat.ts.
  if (isObj(answer) && isObj(answer.refusal)) out.refusal = redact(answer.refusal, secrets)
  return { status: PASSED_ON.has(res.status) ? res.status : 502, body: out }
}

export const callDeps = (env: Env, deps: Deps) => ({ env, fetchFn: deps.fetchFn ?? fetch, readFile: deps.readFile ?? readFileSync, timeoutMs: deps.timeoutMs ?? TIMEOUT_MS })

function refusal(e: unknown): Answer {
  if (!(e instanceof Refused)) return { status: 502, body: { error: REASONS.loop_api_error, reason: 'loop_api_error' } }
  return { status: e.status, body: { error: e.detail ?? REASONS[e.reason], reason: e.reason } }
}

/** One control request, in the fixed order; never throws for a refusal, and makes no call before step 5. */
export async function control(req: Request, action: Action, runId: string | null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  try {
    if (!configured(env)) refuse(503, 'loop_control_not_configured')
    if (!sameOrigin(req.headers, req.url, env)) refuse(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) refuse(401, 'sign_in_required')
    if (!isAdmin(session, env)) refuse(403, 'forbidden_admin_required')
    const up = upstreamRequest(action, runId, await readBody(req))
    return await call(up.path, up.body, callDeps(env, deps))
  } catch (e) {
    return refusal(e)
  }
}

// --- the graph list (spec 0026) ----------------------------------------------------------------------------------------

export interface GraphEntry { name: string; valid: boolean; id?: string; description?: string; node_count?: number; max_rounds?: number; error_codes?: string[] }
/** Spec 0040: `live_enabled` is whether loop-engine starts live runs at all (false when it does not say). */
export interface GraphList { graphs_dir_configured: boolean; graphs: GraphEntry[]; live_enabled: boolean }
export const GRAPHS_MAX = 200
const DESCRIPTION_MAX = 500
const GRAPH_ID = /^[a-z][a-z0-9-]{0,63}\/v[0-9]{1,3}$/
const ERROR_CODE = /^V0[1-8]$/
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000

/** loop-engine's GET /graphs answer kept to the fields the contract names, each checked; null when it is not that shape. */
export function graphList(result: unknown): GraphList | null {
  if (!isObj(result) || !Array.isArray(result.graphs) || typeof result.graphs_dir_configured !== 'boolean') return null
  const graphs: GraphEntry[] = []
  for (const g of result.graphs.slice(0, GRAPHS_MAX)) {
    if (!isObj(g) || typeof g.name !== 'string' || !GRAPH_FILE.test(g.name) || g.name.includes('..') || typeof g.valid !== 'boolean') continue
    const entry: GraphEntry = { name: g.name, valid: g.valid }
    if (g.valid) {
      if (typeof g.id === 'string' && GRAPH_ID.test(g.id)) entry.id = g.id
      // eslint-disable-next-line no-control-regex
      if (typeof g.description === 'string') entry.description = g.description.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, DESCRIPTION_MAX)
      if (count(g.node_count)) entry.node_count = g.node_count
      if (count(g.max_rounds)) entry.max_rounds = g.max_rounds
    } else if (Array.isArray(g.error_codes)) {
      entry.error_codes = g.error_codes.filter((c): c is string => typeof c === 'string' && ERROR_CODE.test(c)).slice(0, 8)
    }
    graphs.push(entry)
  }
  return { graphs_dir_configured: result.graphs_dir_configured, graphs, live_enabled: result.live_enabled === true }
}

/** GET /api/v1/runs/graphs: off (503, no call), then a valid session of any admitted group (401), then one GET. */
export async function listGraphs(cookie: string | undefined, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  try {
    if (!configured(env)) refuse(503, 'loop_control_not_configured')
    if (!sessionFrom(cookie, env, deps.now)) refuse(401, 'sign_in_required')
    const a = await call('/graphs', null, callDeps(env, deps))
    if (a.body.ok !== true) return a
    const list = graphList(a.body.result)
    if (!list) refuse(502, 'loop_api_bad_response')
    return { status: 200, body: { ok: true, status: a.status, result: list } }
  } catch (e) {
    return refusal(e)
  }
}

/** The valid graphs for the start form's picker, or null when the list cannot be had (the form falls back to a text box). */
export async function graphChoices(cookie: string | undefined, deps: Deps = {}): Promise<GraphEntry[] | null> {
  return (await startChoices(cookie, deps)).graphs
}

/** The start form's picker and whether loop-engine starts live runs (spec 0040), from one GET /graphs; a list that
 *  cannot be had is null, and then live is false: the form never offers what it cannot show is on. */
export async function startChoices(cookie: string | undefined, deps: Deps = {}): Promise<{ graphs: GraphEntry[] | null; liveEnabled: boolean }> {
  const a = await listGraphs(cookie, deps)
  if (a.body.ok !== true) return { graphs: null, liveEnabled: false }
  const list = a.body.result as GraphList
  return { graphs: list.graphs.filter((g) => g.valid), liveEnabled: list.live_enabled }
}

export async function respondGraphs(req: Request): Promise<Response> {
  const a = await listGraphs(cookieValue(req.headers, SESSION_COOKIE))
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

// --- one graph's topology (spec 0029) ----------------------------------------------------------------------------------

export const NODE_KINDS = ['worker', 'judge', 'script', 'diamond', 'ask', 'deliver', 'abort'] as const
export type NodeKind = (typeof NODE_KINDS)[number]
export const EDGE_ONS = ['PASS', 'FAIL', 'BLOCKED', 'ESCALATE', 'YES', 'NO', 'OTHERWISE'] as const
export type EdgeOn = (typeof EDGE_ONS)[number]
export interface TopologyNode {
  id: string; kind: NodeKind; description?: string; check?: string; criteria?: string; question?: string
  deadline_days?: number; action?: string; reason?: string; condition?: { any?: string[]; all?: string[] }; model?: string
  /** Spec 0040: the workbench agent a live run's worker or judge runs as. */
  agent?: string
  /** Spec 0044: a judge decided by a deterministic engine rather than a model. */
  engine?: 'blast_radius' | 'contradictions'
}
export interface TopologyPanel { id: string; judges: string[]; join: 'all' | 'quorum'; description?: string; quorum?: number }
export interface TopologyEdge { from: string; to: string; on: EdgeOn | null; max_rounds?: number; on_exhausted?: string }
/** A valid graph's drawing: GET /graphs/<name> kept to these fields. An invalid graph is its name and codes only. */
export interface GraphTopology {
  name: string; valid: true; id: string; format: string; description?: string; entry: string; max_rounds: number
  nodes: TopologyNode[]; panels: TopologyPanel[]; edges: TopologyEdge[]
}
export interface InvalidGraph { name: string; valid: false; error_codes: string[] }
export const TOPOLOGY_MAX = 64
const NODE_ID = /^[a-z][a-z0-9_]{0,63}$/
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const AGENT_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/
const FORMAT = /^loop-engine-graph\/v[0-9]{1,3}$/
const TOUCHES = /^touches\.[a-z_]{1,32}$/
const text = (v: unknown): string | undefined =>
  // eslint-disable-next-line no-control-regex
  typeof v === 'string' && v.trim() ? v.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, DESCRIPTION_MAX) : undefined
const small = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max

function topologyNode(n: unknown): TopologyNode | null {
  if (!isObj(n) || typeof n.id !== 'string' || !NODE_ID.test(n.id) || !(NODE_KINDS as readonly unknown[]).includes(n.kind)) return null
  const out: TopologyNode = { id: n.id, kind: n.kind as NodeKind }
  const description = text(n.description)
  if (description) out.description = description
  for (const k of ['check', 'criteria', 'action', 'reason'] as const) if (typeof n[k] === 'string' && NODE_ID.test(n[k] as string)) out[k] = n[k] as string
  const question = text(n.question)
  if (question) out.question = question
  if (small(n.deadline_days, 365)) out.deadline_days = n.deadline_days
  if (typeof n.model === 'string' && MODEL.test(n.model)) out.model = n.model
  if (typeof n.agent === 'string' && AGENT_SLUG.test(n.agent)) out.agent = n.agent
  if (n.engine === 'blast_radius' || n.engine === 'contradictions') out.engine = n.engine
  if (isObj(n.condition)) {
    const c: { any?: string[]; all?: string[] } = {}
    for (const k of ['any', 'all'] as const) {
      const list = n.condition[k]
      if (Array.isArray(list)) c[k] = list.filter((x): x is string => typeof x === 'string' && TOUCHES.test(x)).slice(0, 16)
    }
    if (c.any || c.all) out.condition = c
  }
  return out
}

/** loop-engine's GET /graphs/<name> answer kept to the fields the contract names, each checked; null when it is not
 *  that shape or names a node it does not have. A URL, path, connection or any field not named never passes. */
export function graphTopology(result: unknown): GraphTopology | InvalidGraph | null {
  if (!isObj(result) || typeof result.name !== 'string' || !GRAPH_FILE.test(result.name) || result.name.includes('..') || typeof result.valid !== 'boolean') return null
  if (!result.valid) {
    const codes = Array.isArray(result.error_codes) ? result.error_codes.filter((c): c is string => typeof c === 'string' && ERROR_CODE.test(c)).slice(0, 8) : []
    return { name: result.name, valid: false, error_codes: codes }
  }
  if (typeof result.id !== 'string' || !GRAPH_ID.test(result.id) || typeof result.format !== 'string' || !FORMAT.test(result.format)) return null
  if (typeof result.entry !== 'string' || !NODE_ID.test(result.entry)) return null
  const rawPanels = result.panels ?? []
  if (!Array.isArray(result.nodes) || !Array.isArray(result.edges) || !Array.isArray(rawPanels)) return null
  if (result.nodes.length > TOPOLOGY_MAX || result.edges.length > TOPOLOGY_MAX * 4 || rawPanels.length > TOPOLOGY_MAX) return null
  const nodes: TopologyNode[] = []
  for (const n of result.nodes) {
    const node = topologyNode(n)
    if (!node) return null
    nodes.push(node)
  }
  const panels: TopologyPanel[] = []
  for (const p of rawPanels) {
    if (!isObj(p) || typeof p.id !== 'string' || !NODE_ID.test(p.id) || (p.join !== 'all' && p.join !== 'quorum') || !Array.isArray(p.judges)) return null
    if (p.judges.length > 16 || !p.judges.every((j) => typeof j === 'string' && NODE_ID.test(j))) return null
    const panel: TopologyPanel = { id: p.id, judges: p.judges as string[], join: p.join }
    const description = text(p.description)
    if (description) panel.description = description
    if (small(p.quorum, 16)) panel.quorum = p.quorum
    panels.push(panel)
  }
  const ids = new Set([...nodes.map((n) => n.id), ...panels.map((p) => p.id)])
  if (!ids.has(result.entry) || panels.some((p) => p.judges.some((j) => !ids.has(j)))) return null
  const edges: TopologyEdge[] = []
  for (const e of result.edges) {
    if (!isObj(e) || typeof e.from !== 'string' || typeof e.to !== 'string' || !ids.has(e.from) || !ids.has(e.to)) return null
    if (e.on !== null && e.on !== undefined && !(EDGE_ONS as readonly unknown[]).includes(e.on)) return null
    const edge: TopologyEdge = { from: e.from, to: e.to, on: (e.on ?? null) as EdgeOn | null }
    if (small(e.max_rounds, 1000)) edge.max_rounds = e.max_rounds
    if (e.on_exhausted !== undefined) {
      if (typeof e.on_exhausted !== 'string' || !ids.has(e.on_exhausted)) return null
      edge.on_exhausted = e.on_exhausted
    }
    edges.push(edge)
  }
  const out: GraphTopology = {
    name: result.name, valid: true, id: result.id, format: result.format, entry: result.entry,
    max_rounds: small(result.max_rounds, 1000) ? result.max_rounds : Math.max(0, ...edges.map((e) => e.max_rounds ?? 0)),
    nodes, panels, edges,
  }
  const description = text(result.description)
  if (description) out.description = description
  return out
}

/** The graph's file name, checked before any call: the start form's rule, no '/' or '..'. */
export function checkGraphName(name: unknown): string {
  if (typeof name !== 'string' || !GRAPH_FILE.test(name) || name.includes('..')) refuse(400, 'bad_request', 'graph is a file name ending .json: letters, digits, \'.\', \'_\' or \'-\', no \'/\' or \'..\'')
  return name as string
}

/** GET /api/v1/runs/graphs/<name>: off (503, no cookie read, no call), a valid session of any admitted group (401), the
 *  name (400), one GET. The cookie is a function, read only once loop control is on. A refusal from loop-engine is its
 *  fixed reason and sentence (REASONS), never loop-engine's own text, so nothing it says reaches the browser. */
export async function getGraph(name: unknown, cookie: () => string | undefined, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  try {
    if (!configured(env)) refuse(503, 'loop_control_not_configured')
    if (!sessionFrom(cookie(), env, deps.now)) refuse(401, 'sign_in_required')
    const file = checkGraphName(name)
    const a = await call(`/graphs/${encodeURIComponent(file)}`, null, callDeps(env, deps))
    if (a.body.ok !== true) {
      const reason = (typeof a.body.reason === 'string' && a.body.reason in REASONS ? a.body.reason : 'loop_api_error') as Reason
      return { status: a.status, body: { error: REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
    }
    const topology = graphTopology(a.body.result)
    if (!topology || topology.name !== file) refuse(502, 'loop_api_bad_response')
    return { status: 200, body: { ok: true, status: a.status, result: topology } }
  } catch (e) {
    return refusal(e)
  }
}

/** The topology a page draws first, or null when it cannot be had (off, signed out, invalid, unreachable). */
export async function graphTopologyFor(name: string, cookie: () => string | undefined, deps: Deps = {}): Promise<GraphTopology | null> {
  const a = await getGraph(name, cookie, deps)
  const t = a.body.ok === true ? (a.body.result as GraphTopology | InvalidGraph) : null
  return t && t.valid ? t : null
}

/** What a page says when it cannot list the graphs (spec 0029): off, signed out, or loop-engine's fixed reason. */
export const GRAPHS_OFF = 'Loop control is off (LOOP_ENGINE_API_URL is not set), so the app cannot read loop-engine\'s graph files. The other views still show every run.'
export function graphsNote(reason: unknown): string {
  if (reason === 'loop_control_not_configured') return GRAPHS_OFF
  if (reason === 'sign_in_required') return 'Sign in to draw the graphs: loop-engine\'s graph files are shown only to a signed-in person.'
  const text = typeof reason === 'string' && reason in REASONS ? REASONS[reason as Reason] : REASONS.loop_api_error
  return `The graphs cannot be listed: ${text}.`
}

/** One graph's path (spec 0029), which the sign-in proxy also lets through while loop control is off, so it answers 503. */
export function isGraphGet(method: string, pathname: string): boolean {
  return (method === 'GET' || method === 'HEAD') && /^\/api\/v1\/runs\/graphs\/[^/]+$/.test(pathname)
}

export async function respondGraph(req: Request, name: string): Promise<Response> {
  const a = await getGraph(name, () => cookieValue(req.headers, SESSION_COOKIE))
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

/** A route handler's answer: the JSON body, never cached. */
export async function respond(req: Request, action: Action, runId: string | null): Promise<Response> {
  const a = await control(req, action, runId)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}
