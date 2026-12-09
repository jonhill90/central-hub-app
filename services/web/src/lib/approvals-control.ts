// /api/v1/workbench/approvals* (spec 0059): loop-engine's connector approval queue, listed, approved and rejected through
// `loop-engine serve` (its /workbench/approvals*). A queued write's params may hold a comment's or a note's text, so the
// queue is an admin's, reads too, as spec 0049's skill sources are. In the fixed order:
//
// 1. off: with LOOP_ENGINE_API_URL unset every path answers 503 `loop_control_not_configured` and makes no call;
// 2. a decision (POST) is from this site: X-Central-Hub-Action: 1 and a same-origin Origin, else 403;
// 3. a valid session (401) in a group in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403;
// 4. the approval id, query and body checked here, else 400 naming the field and never its value;
// 5. one request; its answer rebuilt to the contract's fields, each checked, else 502 `loop_api_bad_response`.
//
// Approve runs the queued action once, in loop-engine, with the connector's key, which never comes back; a second approve
// or reject of a decided approval is 409 `approval_not_pending`. A refusal is the app's own sentence. Every answer is
// no-store.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Reason } from './loop-control'
import { ACTOR_HEADER, LEFT_KEY, SLUG, WB_REASONS, changeActor, executeOut, isObj, knownCode } from './workbench-control'
import {
  APPROVALS_LIST_MAX, APPROVAL_FILTERS, APPROVAL_ID_RE, APPROVAL_NOTE_MAX, APPROVAL_STATUSES, PAYLOAD_SHA256_RE,
  type Approval, type ApprovalList, type ApprovalReceipt, type ApprovalsView,
} from './approvals'

type Json = Record<string, unknown>
export type ApprovalOp = 'list' | 'approve' | 'reject'
const MAX_REQUEST = 4 * 1024
const PARAMS_MAX = 16 * 1024
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
const ACTION = /^[a-z][a-z_]{1,31}$/
const CONTROL_BUT_LINES = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u

/** Every reason this route answers and its fixed sentence. */
export const APPROVAL_REASONS: Record<string, string> = {
  ...WB_REASONS,
  forbidden_admin_required: 'only an admin may read or decide the approval queue',
  not_found: 'no such approval',
  conflict: 'the approval was already decided: it is no longer pending',
  loop_api_unavailable: 'loop-engine cannot keep the approval queue now (no workbench store)',
}

const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }
const time = (v: unknown) => typeof v === 'string' && TIME.test(v)
const timeOrNull = (v: unknown) => v === null || time(v)
const text = (v: unknown, max: number): v is string => typeof v === 'string' && [...v].length <= max
const intOrNull = (v: unknown) => v === null || (Number.isSafeInteger(v) && (v as number) >= 0)

export function checkApprovalId(v: unknown): string {
  if (typeof v !== 'string' || !APPROVAL_ID_RE.test(v)) bad('an approval id is apr- and 24 lower-case hex digits')
  return v as string
}

/** GET's query: status (pending, approved, rejected, executed, failed or all) and limit 1 to 200, each at most once. */
export function checkQuery(search: string): string {
  const q = new URLSearchParams(search)
  const keys = [...q.keys()]
  if (keys.some((k) => k !== 'status' && k !== 'limit') || new Set(keys).size !== keys.length) bad('the query takes status and limit, once each')
  const out = new URLSearchParams()
  const status = q.get('status')
  if (status !== null) {
    if (!(APPROVAL_FILTERS as readonly string[]).includes(status)) bad(`status is one of ${APPROVAL_FILTERS.join(', ')}`)
    out.set('status', status)
  }
  const limit = q.get('limit')
  if (limit !== null) {
    if (!/^\d{1,3}$/.test(limit) || +limit < 1 || +limit > APPROVALS_LIST_MAX) bad(`limit is a whole number from 1 to ${APPROVALS_LIST_MAX}`)
    out.set('limit', String(+limit))
  }
  const s = out.toString()
  return s ? `?${s}` : ''
}

/** A decision's body: {} or {note} (and for approve, optional expected_payload_sha256), the note at most 500 characters,
 *  lines allowed, nothing shaped like a key. */
export function checkDecision(body: Json, op: 'approve' | 'reject' = 'approve'): Json {
  const allowed = op === 'approve' ? new Set(['note', 'expected_payload_sha256']) : new Set(['note'])
  if (Object.keys(body).some((k) => !allowed.has(k))) {
    bad(op === 'approve' ? 'approve takes only note and expected_payload_sha256' : 'reject takes only note')
  }
  const out: Json = {}
  if ('note' in body) {
    const n = body.note
    if (typeof n !== 'string' || [...n].length > APPROVAL_NOTE_MAX) bad(`note is text of at most ${APPROVAL_NOTE_MAX} characters`)
    if (CONTROL_BUT_LINES.test(n as string) || LEFT_KEY.test(n as string)) bad('note holds no control character and no key')
    out.note = n
  }
  if ('expected_payload_sha256' in body) {
    const d = body.expected_payload_sha256
    if (typeof d !== 'string' || !PAYLOAD_SHA256_RE.test(d)) bad('expected_payload_sha256 is 64 lower-case hex digits')
    out.expected_payload_sha256 = d
  }
  return out
}

// --- what comes back -------------------------------------------------------------------------------------------------------

function receiptOut(r: unknown): ApprovalReceipt | null | undefined {
  if (r === null) return null
  if (!isObj(r) || typeof r.status !== 'string' || !/^[a-z_]{1,40}$/.test(r.status)) return undefined
  const ok = (r.http_status === null || r.http_status === undefined || (Number.isSafeInteger(r.http_status) && (r.http_status as number) >= 100 && (r.http_status as number) <= 599))
    && (r.latency_ms === undefined || intOrNull(r.latency_ms)) && (r.reason === null || r.reason === undefined || (typeof r.reason === 'string' && /^[a-z0-9_]{1,40}$/.test(r.reason)))
    && (r.executed_at === null || r.executed_at === undefined || time(r.executed_at)) && (r.effect_id === null || r.effect_id === undefined || (typeof r.effect_id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(r.effect_id)))
    && (r.payload_sha256 === undefined || (typeof r.payload_sha256 === 'string' && PAYLOAD_SHA256_RE.test(r.payload_sha256)))
  if (!ok) return undefined
  return {
    status: r.status, http_status: (r.http_status ?? null) as number | null, latency_ms: (r.latency_ms ?? null) as number | null,
    reason: (r.reason ?? null) as string | null, data: r.data ?? null, executed_at: (r.executed_at ?? null) as string | null, effect_id: (r.effect_id ?? null) as string | null,
    ...(typeof r.payload_sha256 === 'string' ? { payload_sha256: r.payload_sha256 } : {}),
  }
}

export function approvalOut(r: unknown): Approval | null {
  if (!isObj(r)) return null
  const receipt = receiptOut(r.receipt)
  const digestOk = r.payload_sha256 === undefined || (typeof r.payload_sha256 === 'string' && PAYLOAD_SHA256_RE.test(r.payload_sha256))
  const ok = typeof r.approval_id === 'string' && APPROVAL_ID_RE.test(r.approval_id) && SLUG.test(String(r.connector_id))
    && typeof r.kind === 'string' && SLUG.test(r.kind) && typeof r.action === 'string' && ACTION.test(r.action) && isObj(r.params)
    && digestOk
    && (r.run_id === null || (typeof r.run_id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(r.run_id)))
    && text(r.requested_by, 128) && (APPROVAL_STATUSES as readonly unknown[]).includes(r.status)
    && (r.decided_by === null || text(r.decided_by, 128)) && timeOrNull(r.decided_at) && text(r.decision_note, APPROVAL_NOTE_MAX)
    && receipt !== undefined && time(r.created_at) && time(r.updated_at)
  if (!ok) return null
  // The params and receipt are loop-engine's, checked there for keys; anything still shaped like one refuses the row whole.
  const blob = JSON.stringify([r.params, receipt])
  if (blob.length > PARAMS_MAX || LEFT_KEY.test(blob)) return null
  return {
    approval_id: r.approval_id as string, connector_id: r.connector_id as string, kind: r.kind as string, action: r.action as string,
    params: r.params as Json, ...(typeof r.payload_sha256 === 'string' ? { payload_sha256: r.payload_sha256 } : {}),
    run_id: r.run_id as string | null, requested_by: r.requested_by as string, status: r.status as Approval['status'],
    decided_by: r.decided_by as string | null, decided_at: r.decided_at as string | null, decision_note: r.decision_note as string,
    receipt: receipt as ApprovalReceipt | null, created_at: r.created_at as string, updated_at: r.updated_at as string,
  }
}

export function listOut(r: unknown): ApprovalList | null {
  if (!isObj(r) || !Array.isArray(r.approvals) || r.approvals.length > APPROVALS_LIST_MAX) return null
  if (!Number.isSafeInteger(r.pending) || (r.pending as number) < 0) return null
  const approvals = r.approvals.map(approvalOut)
  if (!approvals.every(Boolean)) return null
  return { approvals: approvals as Approval[], count: approvals.length, pending: r.pending as number }
}

function decidedOut(withResult: boolean) {
  return (r: unknown): Json | null => {
    const approval = isObj(r) ? approvalOut(r.approval) : null
    if (!approval) return null
    if (!withResult) return { approval }
    const raw = (r as Json).result
    const result = raw === null || raw === undefined ? null : executeOut(raw)
    if (raw !== null && raw !== undefined && !result) return null
    return { approval, result }
  }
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
  if (!(e instanceof Refused) || !(e.reason in APPROVAL_REASONS)) return { status: 502, body: { error: WB_REASONS.loop_api_error, reason: 'loop_api_error' } }
  return { status: e.status, body: { error: e.detail ?? APPROVAL_REASONS[e.reason], reason: e.reason } }
}

/** loop-engine's refusal: the app's fixed sentence for its status (or its known code), never loop-engine's text. */
function refused(a: Answer): Answer {
  const reason = typeof a.body.reason === 'string' && a.body.reason in APPROVAL_REASONS ? a.body.reason : 'loop_api_error'
  return { status: a.status, body: { error: APPROVAL_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}), ...knownCode(a.body) } }
}

const RESULTS: Record<ApprovalOp, (r: unknown) => Json | ApprovalList | null> = { list: listOut, approve: decidedOut(true), reject: decidedOut(false) }

/** One approval queue request, in the fixed order; never throws for a refusal, and makes no call before step 5. */
export async function approvalRequest(req: Request, op: ApprovalOp, approvalId: string | null = null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const write = op !== 'list'
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason)
    const search = new URL(req.url).search
    let path = '/workbench/approvals'
    let body: Json | null = null
    if (op === 'list') path += checkQuery(search)
    else {
      if (search) bad('a decision takes no query')
      path += `/${checkApprovalId(approvalId)}/${op}`
      body = checkDecision(await readBody(req), op)
    }
    const a = await call(path, body, callDeps(env, deps), write ? 'POST' : 'GET', write ? { [ACTOR_HEADER]: changeActor(session) } : {})
    if (a.body.ok !== true) return refused(a)
    const result = RESULTS[op](a.body.result)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: a.status, body: { ok: true, status: a.status, result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondApprovals(req: Request, op: ApprovalOp, approvalId: string | null = null): Promise<Response> {
  const a = await approvalRequest(req, op, approvalId)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

/** The panel's first read, by the route's rules: off (no cookie read, no call), a valid session, one GET of the pending
 *  approvals for an admin. */
export async function loadApprovals(cookie: () => string | undefined, canWrite: boolean, deps: Deps = {}): Promise<ApprovalsView> {
  const env = deps.env ?? process.env
  if (!configured(env)) return { state: 'off', list: null, note: null, canWrite: false }
  const c = cookie()
  if (!sessionFrom(c, env, deps.now)) return { state: 'signed_out', list: null, note: null, canWrite: false }
  if (!canWrite) return { state: 'admin_only', list: null, note: null, canWrite: false } // no call: the queue is an admin's
  try {
    const a = await call('/workbench/approvals?status=pending&limit=50', null, callDeps(env, deps), 'GET')
    if (a.body.ok !== true) return { state: 'error', list: null, note: refused(a).body.error as string, canWrite }
    const list = listOut(a.body.result)
    return list ? { state: 'on', list, note: null, canWrite } : { state: 'error', list: null, note: WB_REASONS.loop_api_bad_response, canWrite }
  } catch (e) {
    return { state: 'error', list: null, note: (refusal(e).body.error as string) ?? WB_REASONS.loop_api_error, canWrite }
  }
}
