import { NextRequest, NextResponse } from 'next/server'
import { loadConfig } from '@/lib/auth/config'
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

const ALLOWED_INTAKE_KEYS = new Set(['title', 'prompt', 'source_harness', 'target_repo', 'priority', 'tags'])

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

export async function POST(req: NextRequest): Promise<NextResponse> {
  const env = process.env
  try {
    if (!configured(env)) {
      throw new Refused(503, 'loop_control_not_configured')
    }
    if (!sameOrigin(req.headers, req.url, env)) {
      throw new Refused(403, 'forbidden_cross_origin')
    }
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
    if (!(explicitLocalNoAuth && authCfg.mode === 'off' && isLoopbackHost)) {
      const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env)
      if (!session) {
        throw new Refused(401, 'sign_in_required')
      }
      if (!isAdmin(session, env)) {
        throw new Refused(403, 'forbidden_admin_required')
      }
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
    const bodyObj = parsed as Record<string, unknown>
    const unknown = Object.keys(bodyObj).filter((k) => !ALLOWED_INTAKE_KEYS.has(k))
    if (unknown.length > 0) {
      throw new Refused(400, 'bad_request', 'unknown fields are not allowed')
    }
    const a = await call('/api/v1/intake', bodyObj, callDeps(env, {}), 'POST')
    const body = a.body.ok === true && a.body.result && typeof a.body.result === 'object'
      ? a.body.result
      : a.body
    return NextResponse.json(body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    return refusalResponse(e)
  }
}
