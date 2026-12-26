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

const EMPTY_ROTI = { records: [], summary: [] }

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

export async function GET(req: NextRequest): Promise<NextResponse> {
  const env = process.env
  if (!configured(env)) {
    return NextResponse.json(EMPTY_ROTI, { status: 200, headers: { 'cache-control': 'no-store' } })
  }
  const qs = req.nextUrl.search || ''
  try {
    const a = await call(`/api/v1/telemetry/roti${qs}`, null, callDeps(env, {}), 'GET')
    if (a.status >= 200 && a.status < 300) {
      const result = a.body.ok === true && a.body.result && typeof a.body.result === 'object'
        ? a.body.result
        : a.body
      return NextResponse.json(result, { status: 200, headers: { 'cache-control': 'no-store' } })
    }
    return NextResponse.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    if (e instanceof Refused && (e.reason === 'loop_api_unreachable' || e.reason === 'loop_api_timeout')) {
      return NextResponse.json(EMPTY_ROTI, { status: 200, headers: { 'cache-control': 'no-store' } })
    }
    return refusalResponse(e)
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const env = process.env
  try {
    if (!configured(env)) {
      throw new Refused(503, 'loop_control_not_configured')
    }
    if (!sameOrigin(req.headers, req.url, env)) {
      throw new Refused(403, 'forbidden_cross_origin')
    }
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env)
    if (!session) {
      throw new Refused(401, 'sign_in_required')
    }
    if (!isAdmin(session, env)) {
      throw new Refused(403, 'forbidden_admin_required')
    }
    let parsed: unknown
    try {
      parsed = await req.json()
    } catch {
      throw new Refused(400, 'bad_request', 'invalid JSON body')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Refused(400, 'bad_request', 'body must be a JSON object')
    }
    const a = await call(
      '/api/v1/telemetry/roti',
      parsed as Record<string, unknown>,
      callDeps(env, {}),
      'POST',
    )
    const body = a.body.ok === true && a.body.result && typeof a.body.result === 'object'
      ? a.body.result
      : a.body
    return NextResponse.json(body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    return refusalResponse(e)
  }
}
