// SPEC-0128: /api/v1/profile/rules, the admin-only door to loop-engine's /workbench/operator-rules. Every method needs
// the app's own origin and action header, then an admin session; the actor is the session's, never the page's. The body
// is rebuilt field by field, so a page can reach only save, test and deactivate.
import { NextResponse } from 'next/server'
import { SESSION_COOKIE } from './auth/guard'
import {
  MAX_REQUEST, REASONS, Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom,
  type Reason,
} from './loop-control'
import { ACTOR_HEADER, changeActor, isObj, looksLikeAKey } from './workbench-control'

const RULES = '/workbench/operator-rules'
const RULE_ID = /^[0-9a-f]{32}$/
const SAVE_FIELDS = ['directive', 'gate', 'priority', 'id']

const deny = (status: number, reason: Reason, detail?: string): never => { throw new Refused(status, reason, detail) }
const bad = (detail: string) => deny(400, 'bad_request', detail)

function ruleId(v: unknown): string {
  return typeof v === 'string' && RULE_ID.test(v) ? v : bad('id is a rule id')
}

const EXTRA_SECRET = /(?:AIza[0-9A-Za-z_-]{12,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.)/

async function upstreamBody(req: Request, compare = false): Promise<Record<string, unknown>> {
  if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) bad('the body must be application/json')
  const raw = await req.text()
  const limit = compare ? 64 * 1024 : MAX_REQUEST
  if (Buffer.byteLength(raw) > limit) bad(`the body is at most ${limit} bytes`)
  let body: unknown
  try { body = JSON.parse(raw) } catch { bad('the body is not JSON') }
  if (!isObj(body)) return bad('the body must be a JSON object')
  if (compare) {
    const valid = (value: unknown, limit: number) => typeof value === 'string' && value.trim().length > 0
      && Array.from(value).length <= limit && !looksLikeAKey(value) && !EXTRA_SECRET.test(value)
    if (Object.keys(body).some(k => !['prompt', 'directives', 'agent_id', 'model_id'].includes(k))) bad('unexpected compare field')
    if (!valid(body.prompt, 4000)) bad('provide a prompt of 1 to 4000 characters without keys or tokens')
    if (body.directives !== undefined && (!Array.isArray(body.directives) || body.directives.length > 20
      || !body.directives.every(d => valid(d, 300)))) bad('provide up to 20 directives of 1 to 300 characters without keys or tokens')
    for (const k of ['agent_id', 'model_id']) if (body[k] !== undefined && !valid(body[k], 300)) bad('invalid identifier')
    return body
  }
  const { action, ...fields } = body
  if (action === 'test') {
    if (Object.keys(fields).join() !== 'reply') bad('a test takes only reply')
    return { action, reply: fields.reply }
  }
  if (action !== 'save') bad('action is save or test')
  if (Object.keys(fields).some((k) => !SAVE_FIELDS.includes(k))) bad(`a rule takes only ${SAVE_FIELDS.join(', ')}`)
  if (typeof fields.directive !== 'string' || !fields.directive.trim()) bad('directive is the rule\'s text')
  if (looksLikeAKey(fields.directive as string)) bad('a rule never holds a key or token')
  if (fields.id !== undefined) ruleId(fields.id)
  return { action, ...fields }
}

export function respondProfile(req: Request) {
  return respond(req, false)
}

export function respondProfileCompare(req: Request) {
  return respond(req, true)
}

async function respond(req: Request, compare: boolean): Promise<Response> {
  const answer = (status: number, body: object) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } })
  try {
    if (!configured()) deny(503, 'loop_control_not_configured')
    if (!sameOrigin(req.headers, req.url)) deny(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE))
    if (!session) deny(401, 'sign_in_required')
    if (!isAdmin(session)) deny(403, 'forbidden_admin_required', 'only an admin may read or change operator rules')
    const actor = changeActor(session)
    const headers = { [ACTOR_HEADER]: actor }
    const deps = callDeps(process.env, compare ? { timeoutMs: 125_000 } : {})
    if (compare) {
      if (req.method !== 'POST' || new URL(req.url).search) bad('compare takes a POST without query parameters')
      const { status, body } = await call(`${RULES}/compare`, await upstreamBody(req, true), deps, 'POST', headers)
      return answer(status, body.ok === true && isObj(body.result) ? body.result : { ...body, ok: false })
    }
    const a = req.method === 'GET' ? await call(`${RULES}?view=profile`, null, deps, 'GET', headers)
      : req.method === 'DELETE' ? await call(RULES, { action: 'deactivate', id: ruleId(new URL(req.url).searchParams.get('id')) }, deps, 'POST', headers)
        : await call(RULES, await upstreamBody(req), deps, 'POST', headers)
    return answer(a.status, a.body.ok === true && req.method === 'GET' ? { ...a.body, actor } : a.body)
  } catch (e) {
    if (e instanceof Refused) return answer(e.status, { error: e.detail ?? REASONS[e.reason], reason: e.reason })
    return answer(502, { error: REASONS.loop_api_error, reason: 'loop_api_error' })
  }
}
