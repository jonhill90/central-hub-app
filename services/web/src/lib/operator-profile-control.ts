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

async function upstreamBody(req: Request): Promise<Record<string, unknown>> {
  if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) bad('the body must be application/json')
  const raw = await req.text()
  if (Buffer.byteLength(raw) > MAX_REQUEST) bad(`the body is at most ${MAX_REQUEST} bytes`)
  let body: unknown
  try { body = JSON.parse(raw) } catch { bad('the body is not JSON') }
  if (!isObj(body)) return bad('the body must be a JSON object')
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

export async function respondProfile(req: Request): Promise<Response> {
  const answer = (status: number, body: object) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } })
  try {
    if (!configured()) deny(503, 'loop_control_not_configured')
    if (!sameOrigin(req.headers, req.url)) deny(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE))
    if (!session) deny(401, 'sign_in_required')
    if (!isAdmin(session)) deny(403, 'forbidden_admin_required', 'only an admin may read or change operator rules')
    const actor = changeActor(session)
    const headers = { [ACTOR_HEADER]: actor }
    const deps = callDeps(process.env, {})
    const a = req.method === 'GET' ? await call(`${RULES}?view=profile`, null, deps, 'GET', headers)
      : req.method === 'DELETE' ? await call(RULES, { action: 'deactivate', id: ruleId(new URL(req.url).searchParams.get('id')) }, deps, 'POST', headers)
        : await call(RULES, await upstreamBody(req), deps, 'POST', headers)
    return answer(a.status, a.body.ok === true && req.method === 'GET' ? { ...a.body, actor } : a.body)
  } catch (e) {
    if (e instanceof Refused) return answer(e.status, { error: e.detail ?? REASONS[e.reason], reason: e.reason })
    return answer(502, { error: REASONS.loop_api_error, reason: 'loop_api_error' })
  }
}
