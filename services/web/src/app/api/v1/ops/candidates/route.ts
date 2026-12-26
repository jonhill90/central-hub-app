import { NextRequest, NextResponse } from 'next/server'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import {
  REASONS,
  Refused,
  call,
  callDeps,
  configured,
  cookieValue,
  isAdmin,
  sameOrigin,
  sessionFrom,
} from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

function refusalResponse(e: unknown): NextResponse {
  if (e instanceof Refused) {
    return NextResponse.json(
      { error: e.detail ?? REASONS[e.reason], reason: e.reason },
      { status: e.status, headers: { 'cache-control': 'no-store' } },
    )
  }
  return NextResponse.json(
    { error: REASONS.loop_api_error, reason: 'loop_api_error' },
    { status: 502, headers: { 'cache-control': 'no-store' } },
  )
}

/**
 * GET /api/v1/ops/candidates (SPEC-0100)
 * Lists quarantined pending_owner_confirm candidates (digest cap <= 4).
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!configured(process.env)) {
    return NextResponse.json(
      { error: REASONS.loop_control_not_configured, reason: 'loop_control_not_configured' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
  const limitRaw = new URL(req.url).searchParams.get('limit')
  const qs = limitRaw && /^[0-9]{1,9}$/.test(limitRaw) ? `?limit=${encodeURIComponent(limitRaw)}` : ''
  try {
    const a = await call(`/api/v1/ops/candidates${qs}`, null, callDeps(process.env, {}), 'GET')
    const body =
      a.body.ok === true && a.body.result && typeof a.body.result === 'object'
        ? a.body.result
        : a.body
    return NextResponse.json(body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    return refusalResponse(e)
  }
}

/**
 * POST /api/v1/ops/candidates (SPEC-0100)
 * Admin-gated quarantine ingest into pending_owner_confirm.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const env = process.env
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (!sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required')
    let parsed: unknown
    try {
      parsed = await req.json()
    } catch {
      throw new Refused(400, 'bad_request', 'invalid JSON body')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Refused(400, 'bad_request', 'body must be a JSON object')
    }
    const a = await call('/api/v1/ops/candidates', parsed as Record<string, unknown>, callDeps(env, {}), 'POST')
    const body =
      a.body.ok === true && a.body.result && typeof a.body.result === 'object'
        ? a.body.result
        : a.body
    return NextResponse.json(body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    return refusalResponse(e)
  }
}
