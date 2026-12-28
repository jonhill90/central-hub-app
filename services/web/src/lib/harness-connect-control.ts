// SPEC-0130: /api/v1/harnesses/connect and /api/v1/harnesses/connect/<sessionId>, the admin-only door to loop-engine's
// in-memory CLI sign-in broker (/workbench/harness/auth-sessions). Every method needs the app's own origin and action
// header, then an admin session. Bodies are rebuilt field by field; the code is passed through once and never echoed,
// logged or stored here. No worker or no loop-engine is an honest 503, never a made-up URL.
import { NextResponse } from 'next/server'
import { SESSION_COOKIE } from './auth/guard'
import {
  MAX_REQUEST, REASONS, Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom,
  type Reason,
} from './loop-control'
import { ACTOR_HEADER, changeActor, isObj } from './workbench-control'
import { BROKERED_HARNESSES, safeAuthUrl, type AuthSessionView } from './harness-connect'

const UPSTREAM = '/workbench/harness/auth-sessions'
const SESSION_ID = /^[0-9a-f]{32}$/
const CODE = /^[\x21-\x7e]{4,512}$/
const STATES = new Set(['pending', 'claimed', 'awaiting_code', 'verifying', 'signed_in', 'failed', 'expired'])

const deny = (status: number, reason: Reason, detail?: string): never => { throw new Refused(status, reason, detail) }
const bad = (detail: string) => deny(400, 'bad_request', detail)

async function jsonBody(req: Request): Promise<Record<string, unknown>> {
  if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) bad('the body must be application/json')
  const raw = await req.text()
  if (Buffer.byteLength(raw) > MAX_REQUEST) bad(`the body is at most ${MAX_REQUEST} bytes`)
  let body: unknown
  try { body = JSON.parse(raw) } catch { bad('the body is not JSON') }
  if (!isObj(body)) return bad('the body must be a JSON object')
  return body
}

/** The session as the page may see it: known fields only, the URL only when it is https on a DNS host. */
export function cleanSession(v: unknown): AuthSessionView | null {
  if (!isObj(v) || typeof v.session_id !== 'string' || !SESSION_ID.test(v.session_id)) return null
  if (!(BROKERED_HARNESSES as readonly string[]).includes(String(v.harness)) || !STATES.has(String(v.state))) return null
  return {
    session_id: v.session_id,
    harness: v.harness as AuthSessionView['harness'],
    state: v.state as AuthSessionView['state'],
    auth_url: safeAuthUrl(v.auth_url),
    expires_in_s: typeof v.expires_in_s === 'number' && Number.isFinite(v.expires_in_s) ? Math.max(0, Math.round(v.expires_in_s)) : 0,
    ...(typeof v.error === 'string' ? { error: v.error.slice(0, 200) } : {}),
  }
}

function gate(req: Request): Record<string, string> {
  if (!configured()) deny(503, 'loop_control_not_configured')
  if (!sameOrigin(req.headers, req.url)) deny(403, 'forbidden_cross_origin')
  const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE))
  if (!session) deny(401, 'sign_in_required')
  if (!isAdmin(session)) deny(403, 'forbidden_admin_required', 'only an admin may connect a harness')
  return { [ACTOR_HEADER]: changeActor(session) }
}

async function respond(req: Request, work: (headers: Record<string, string>) => Promise<{ status: number; body: Record<string, unknown> }>): Promise<Response> {
  const answer = (status: number, body: object) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } })
  try {
    const headers = gate(req)
    const a = await work(headers)
    if (a.status >= 200 && a.status < 300) {
      const result = isObj(a.body.result) ? a.body.result : {}
      const session = cleanSession(result.session)
      return session ? answer(a.status, { session }) : answer(502, { error: REASONS.loop_api_bad_response, reason: 'loop_api_bad_response' })
    }
    return answer(a.status, { error: typeof a.body.error === 'string' ? a.body.error : REASONS.loop_api_error, reason: typeof a.body.reason === 'string' ? a.body.reason : 'loop_api_error' })
  } catch (e) {
    if (e instanceof Refused) {
      // loop-engine down or slow is "unavailable" to the page: an honest 503, no URL invented.
      const down = e.reason === 'loop_api_unreachable' || e.reason === 'loop_api_timeout'
      return answer(down ? 503 : e.status, { error: e.detail ?? REASONS[e.reason], reason: e.reason })
    }
    return answer(502, { error: REASONS.loop_api_error, reason: 'loop_api_error' })
  }
}

/** POST /api/v1/harnesses/connect {"harness"}: start a brokered CLI sign-in. */
export async function startConnect(req: Request): Promise<Response> {
  return respond(req, async (headers) => {
    const body = await jsonBody(req)
    if (Object.keys(body).join() !== 'harness' || !(BROKERED_HARNESSES as readonly string[]).includes(String(body.harness))) {
      bad(`harness is one of ${BROKERED_HARNESSES.join(', ')}`)
    }
    return call(UPSTREAM, { harness: body.harness }, callDeps(process.env, {}), 'POST', headers)
  })
}

function sessionIdOf(raw: string | undefined): string {
  return typeof raw === 'string' && SESSION_ID.test(raw) ? raw : bad('the session id is 32 hex characters')
}

/** GET /api/v1/harnesses/connect/<id>: the session's state and sign-in URL, never its code. */
export async function connectStatus(req: Request, sessionId: string | undefined): Promise<Response> {
  return respond(req, async (headers) => call(`${UPSTREAM}/${sessionIdOf(sessionId)}`, null, callDeps(process.env, {}), 'GET', headers))
}

/** POST /api/v1/harnesses/connect/<id> {"code"}: hand the one-time code to the waiting CLI. */
export async function submitConnectCode(req: Request, sessionId: string | undefined): Promise<Response> {
  return respond(req, async (headers) => {
    const id = sessionIdOf(sessionId)
    const body = await jsonBody(req)
    const code = typeof body.code === 'string' ? body.code.trim() : ''
    if (Object.keys(body).join() !== 'code' || !CODE.test(code)) bad('code is one pasted token of 4 to 512 visible characters')
    return call(`${UPSTREAM}/${id}/code`, { code }, callDeps(process.env, {}), 'POST', headers)
  })
}
