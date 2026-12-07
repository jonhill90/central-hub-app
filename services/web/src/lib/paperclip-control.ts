// GET /api/v1/workbench/paperclip/status (spec 0059): whether loop-engine's Paperclip adapter is switched on, whether the
// vps-egress proxy is configured, c1's egress verdict for Paperclip, its action catalog and the Paperclip connectors
// saved. A read with nothing secret in it, so any signed-in caller: off (503, no call), a session (401), no query (400),
// one GET, its answer rebuilt to the contract's fields (else 502). Never cached.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, cookieValue, sessionFrom, type Answer, type Deps } from './loop-control'
import { SLUG, WB_REASONS, isObj } from './workbench-control'
import { checkC1Egress } from './c1-egress'
import type { PaperclipAction, PaperclipStatus, PaperclipView } from './paperclip'

const ACTION = /^[a-z][a-z_]{1,31}$/

function actionOut(r: unknown): PaperclipAction | null {
  if (!isObj(r) || typeof r.action !== 'string' || !ACTION.test(r.action) || typeof r.summary !== 'string' || [...r.summary].length > 200) return null
  if (!Array.isArray(r.params) || r.params.length > 16 || !r.params.every((p) => typeof p === 'string' && /^[a-z][a-z_]{0,31}$/.test(p)) || typeof r.writes !== 'boolean') return null
  return { action: r.action, summary: r.summary, params: r.params as string[], writes: r.writes }
}

export function statusOut(r: unknown): PaperclipStatus | null {
  if (!isObj(r) || typeof r.enabled !== 'boolean' || !isObj(r.proxy) || typeof r.proxy.configured !== 'boolean') return null
  if (!Number.isSafeInteger(r.proxy.hosts) || (r.proxy.hosts as number) < 0) return null
  const egress = checkC1Egress(r.c1_egress)
  if (!egress || !Array.isArray(r.actions) || r.actions.length > 32 || !Array.isArray(r.connectors) || r.connectors.length > 200) return null
  if (!r.connectors.every((c) => typeof c === 'string' && SLUG.test(c))) return null
  const actions = r.actions.map(actionOut)
  if (!actions.every(Boolean)) return null
  return { enabled: r.enabled, proxy: { configured: r.proxy.configured, hosts: r.proxy.hosts as number }, c1_egress: egress, actions: actions as PaperclipAction[], connectors: r.connectors as string[] }
}

function refusal(e: unknown): Answer {
  if (!(e instanceof Refused) || !(e.reason in WB_REASONS)) return { status: 502, body: { error: WB_REASONS.loop_api_error, reason: 'loop_api_error' } }
  return { status: e.status, body: { error: e.detail ?? WB_REASONS[e.reason as keyof typeof WB_REASONS], reason: e.reason } }
}

/** One status read, in the fixed order; never throws for a refusal. */
export async function paperclipStatus(req: Request, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (!sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)) throw new Refused(401, 'sign_in_required')
    if (new URL(req.url).search) throw new Refused(400, 'bad_request', 'the Paperclip status takes no query')
    const a = await call('/workbench/paperclip/status', null, callDeps(env, deps), 'GET')
    if (a.body.ok !== true) {
      const reason = typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error'
      return { status: a.status, body: { error: WB_REASONS[reason as keyof typeof WB_REASONS], reason } }
    }
    const result = statusOut(a.body.result)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: a.status, body: { ok: true, status: a.status, result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondPaperclipStatus(req: Request): Promise<Response> {
  const a = await paperclipStatus(req)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

/** The card's first read: off (no cookie read, no call), signed out (no call), else one GET. */
export async function loadPaperclip(cookie: () => string | undefined, deps: Deps = {}): Promise<PaperclipView> {
  const env = deps.env ?? process.env
  if (!configured(env)) return { state: 'off', status: null, note: null }
  const c = cookie()
  if (!sessionFrom(c, env, deps.now)) return { state: 'signed_out', status: null, note: null }
  try {
    const a = await call('/workbench/paperclip/status', null, callDeps(env, deps), 'GET')
    if (a.body.ok !== true) {
      const reason = typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error'
      return { state: 'error', status: null, note: WB_REASONS[reason as keyof typeof WB_REASONS] }
    }
    const status = statusOut(a.body.result)
    return status ? { state: 'on', status, note: null } : { state: 'error', status: null, note: WB_REASONS.loop_api_bad_response }
  } catch (e) {
    return { state: 'error', status: null, note: (refusal(e).body.error as string) ?? WB_REASONS.loop_api_error }
  }
}
