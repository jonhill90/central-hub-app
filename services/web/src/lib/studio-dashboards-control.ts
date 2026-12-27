// /api/v1/studio/dashboards* (spec 0080): /studio's dashboards, kept by `loop-engine serve` (its
// /workbench/studio/dashboards*, studio_dashboards.py) so a dashboard built at one desk opens at another and on a phone.
// In the fixed order:
//
// 1. off: with LOOP_ENGINE_API_URL unset a read answers 200 {available: false} (the list empty, the dashboard null) and a
//    change 503 `loop_control_not_configured`, and nothing is called: the studio keeps its pages in the browser;
// 2. a change (PUT, DELETE) is from this site: X-Central-Hub-Action: 1 and a same-origin Origin, else 403;
// 3. a valid session (401): any admitted group may read (lab-viewers or lab-admins); a change needs a group in
//    LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403;
// 4. the id and body checked here (a name, a workspace of pages of at most 256 KiB as UTF-8 JSON, nothing in it shaped
//    like a key), else 400 naming the rule and never the value;
// 5. one request, with X-Central-Hub-Actor `web:<user>` on a change, which loop-engine keeps as updated_by; its answer
//    rebuilt to the contract's fields, each checked, else 502 `loop_api_bad_response`.
//
// A refusal is the app's own sentence for loop-engine's status, never loop-engine's text. Every answer is no-store.
import { loadConfig } from './auth/config'
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps } from './loop-control'
import { ACTOR_HEADER, LEFT_KEY, WB_REASONS, changeActor, isObj, looksLikeAKey } from './workbench-control'
import { DASHBOARDS_MAX, DASHBOARD_ID_RE, DASHBOARD_NAME_MAX, DASHBOARD_PAYLOAD_MAX, type Dashboard, type DashboardMeta, type StudioSync } from './studio-dashboards'

type Json = Record<string, unknown>
export type DashboardOp = 'list' | 'get' | 'put' | 'delete'
const MAX_REQUEST = DASHBOARD_PAYLOAD_MAX + 4096
/** loop-engine writes JSON with \u escapes and spaces, so one dashboard's answer may be a few times its payload. */
const MAX_ANSWER = 4 * DASHBOARD_PAYLOAD_MAX
const PAGES_MAX = 40
const CARDS_MAX = 40
const DEPTH_MAX = 8
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
const CONTROL = /[\p{Cc}\p{Cs}]/u
const ACTOR = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/

/** Every reason these routes answer and its fixed sentence. */
export const DASHBOARD_REASONS: Record<string, string> = {
  ...WB_REASONS,
  loop_control_not_configured: 'dashboards are kept in this browser only: LOOP_ENGINE_API_URL is not set',
  forbidden_admin_required: 'only an admin may save or delete a dashboard',
  bad_request: 'the request is not allowed: a field is not one loop-engine takes, or its value is refused',
  not_found: 'no such dashboard',
  loop_api_unavailable: 'loop-engine cannot keep dashboards now (no workbench store)',
}

const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }
const keyLike = (s: string) => looksLikeAKey(s) || LEFT_KEY.test(s)

export function checkDashboardId(v: unknown): string {
  if (typeof v !== 'string' || !DASHBOARD_ID_RE.test(v)) bad('a dashboard id is 1 to 64 lower-case letters, digits, \'_\' or \'-\'')
  return v as string
}

function walk(v: unknown, depth: number): void {
  if (depth > DEPTH_MAX) bad(`payload is at most ${DEPTH_MAX} levels deep`)
  if (typeof v === 'string') { if (keyLike(v)) bad('payload holds no key: a dashboard names where a credential is kept, never it') }
  else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1))
  else if (isObj(v)) for (const [k, x] of Object.entries(v)) { walk(k, depth + 1); walk(x, depth + 1) }
}

/** PUT's body: {name, payload}; the payload a workspace of 1 to 12 pages of at most 40 cards, at most 256 KiB. */
export function checkPut(body: Json): { name: string; payload: Json } {
  if (Object.keys(body).some((k) => k !== 'name' && k !== 'payload')) bad('a dashboard takes only name and payload')
  const { name, payload } = body
  if (typeof name !== 'string' || !name.trim() || [...name].length > DASHBOARD_NAME_MAX) bad(`name is 1 to ${DASHBOARD_NAME_MAX} characters, not only spaces`)
  if (CONTROL.test(name as string) || keyLike(name as string)) bad('name is one line, and nothing in it looks like a key')
  if (!isObj(payload)) return bad('payload is a JSON object')
  const pages = payload.pages
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > PAGES_MAX) bad(`payload.pages is a list of 1 to ${PAGES_MAX} pages`)
  for (const p of pages as unknown[]) {
    if (!isObj(p) || !Array.isArray(p.cards) || p.cards.length > CARDS_MAX || !p.cards.every(isObj)) bad(`a page is an object whose cards is a list of at most ${CARDS_MAX} cards`)
  }
  walk(payload, 0)
  if (Buffer.byteLength(JSON.stringify(payload)) > DASHBOARD_PAYLOAD_MAX) bad(`payload is at most ${DASHBOARD_PAYLOAD_MAX} bytes as JSON`)
  return { name: name as string, payload: payload as Json }
}

// --- what comes back -------------------------------------------------------------------------------------------------------

const meta = (r: unknown): DashboardMeta | null => (
  isObj(r) && typeof r.id === 'string' && DASHBOARD_ID_RE.test(r.id) && typeof r.name === 'string' && [...r.name].length <= DASHBOARD_NAME_MAX
    && typeof r.updated_by === 'string' && ACTOR.test(r.updated_by) && typeof r.created_at === 'string' && TIME.test(r.created_at)
    && typeof r.updated_at === 'string' && TIME.test(r.updated_at) && Number.isInteger(r.payload_chars) && (r.payload_chars as number) >= 0
    ? { id: r.id, name: r.name, updated_by: r.updated_by, created_at: r.created_at, updated_at: r.updated_at, payload_chars: r.payload_chars as number }
    : null)

export function dashboardOut(r: unknown): Dashboard | null {
  if (!isObj(r) || !isObj(r.payload)) return null
  const m = meta({ ...r, payload_chars: 0 })
  if (!m) return null
  try { walk(r.payload, 0) } catch { return null } // loop-engine refused a key on the way in; a row with one is not passed on
  return { id: m.id, name: m.name, payload: r.payload, updated_by: m.updated_by, created_at: m.created_at, updated_at: m.updated_at }
}

export function listOut(r: unknown): { dashboards: DashboardMeta[]; count: number } | null {
  if (!isObj(r) || !Array.isArray(r.dashboards) || r.dashboards.length > DASHBOARDS_MAX) return null
  const dashboards = r.dashboards.map(meta)
  return dashboards.every(Boolean) ? { dashboards: dashboards as DashboardMeta[], count: dashboards.length } : null
}

const oneOut = (r: unknown) => { const d = isObj(r) ? dashboardOut(r.dashboard) : null; return d ? { dashboard: d } : null }
const deletedOut = (r: unknown) => (isObj(r) && r.deleted === true && typeof r.id === 'string' && DASHBOARD_ID_RE.test(r.id) ? { deleted: true, id: r.id } : null)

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
  if (!(e instanceof Refused) || !(e.reason in DASHBOARD_REASONS)) return { status: 502, body: { error: WB_REASONS.loop_api_error, reason: 'loop_api_error' } }
  return { status: e.status, body: { error: e.detail ?? DASHBOARD_REASONS[e.reason], reason: e.reason } }
}

function refused(a: Answer): Answer {
  const reason = typeof a.body.reason === 'string' && a.body.reason in DASHBOARD_REASONS ? a.body.reason : 'loop_api_error'
  return { status: a.status, body: { error: DASHBOARD_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
}

const METHODS: Record<DashboardOp, 'GET' | 'PUT' | 'DELETE'> = { list: 'GET', get: 'GET', put: 'PUT', delete: 'DELETE' }
const RESULTS: Record<DashboardOp, (r: unknown) => Json | null> = { list: listOut as (r: unknown) => Json | null, get: oneOut, put: oneOut, delete: deletedOut }

/** One dashboards request, in the fixed order; never throws for a refusal, and makes no call before step 5. */
export async function dashboardsRequest(req: Request, op: DashboardOp, id: string | null = null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const method = METHODS[op]
  const write = method !== 'GET'
  try {
    if (!configured(env)) {
      if (op === 'list') return { status: 200, body: { available: false, reason: 'loop_control_not_configured', dashboards: [] } }
      if (op === 'get') return { status: 200, body: { available: false, reason: 'loop_control_not_configured', dashboard: null } }
      throw new Refused(503, 'loop_control_not_configured')
    }
    if (write && !sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const authCfg = loadConfig(env)
    let isLoopbackHost = false
    try {
      const host = new URL(req.url).hostname.toLowerCase()
      isLoopbackHost = host === '127.0.0.1' || host === 'localhost' || host === '::1'
    } catch {
      isLoopbackHost = false
    }
    const explicitLocalNoAuth =
      env.HUB_AUTH_MODE?.trim() === 'loopback-none' || env.HUB_AUTH?.trim() === 'off'
    const isLocalLoopback = explicitLocalNoAuth && authCfg.mode === 'off' && isLoopbackHost
    const session = isLocalLoopback
      ? { sub: 'local-operator', name: 'local-operator', groups: ['lab-admins'], exp: Math.floor(Date.now() / 1000) + 3600 }
      : sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (write && !isLocalLoopback && !isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required')
    if (new URL(req.url).search) bad('the dashboard paths take no query')
    const dashboardId = op === 'list' ? null : checkDashboardId(id)
    const path = '/workbench/studio/dashboards' + (dashboardId ? `/${dashboardId}` : '')
    let body: Json | null = null
    if (op === 'put') body = checkPut(await readBody(req))
    if (op === 'delete' && Object.keys(await readBody(req)).length) bad('a delete takes no body')
    const a = await call(path, body, callDeps(env, deps), method, write ? { [ACTOR_HEADER]: changeActor(session) } : {}, MAX_ANSWER)
    if (a.body.ok !== true) {
      if (op === 'get' && dashboardId === 'hub-workspace' && a.status === 404) {
        return { status: 200, body: { available: true, exists: false, dashboard: null } }
      }
      return refused(a)
    }
    const result = RESULTS[op](a.body.result)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: a.status, body: { available: true, ok: true, status: a.status, result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondDashboards(req: Request, op: DashboardOp, id: string | null = null): Promise<Response> {
  const a = await dashboardsRequest(req, op, id)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

/** What /studio offers on first paint, by the routes' rules (no call): kept on the server for a signed-in caller while
 *  loop control is on, saved by an admin. */
export function studioSync(cookie: string | undefined, deps: Deps = {}): StudioSync {
  const env = deps.env ?? process.env
  if (!configured(env)) return { server: false, canWrite: false }
  const session = sessionFrom(cookie, env, deps.now)
  return session ? { server: true, canWrite: isAdmin(session, env) } : { server: false, canWrite: false }
}
