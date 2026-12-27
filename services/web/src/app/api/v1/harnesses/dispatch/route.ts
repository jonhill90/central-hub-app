import { NextResponse } from 'next/server'
import { loadConfig } from '@/lib/auth/config'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import {
  REASONS,
  Refused,
  baseUrl,
  configured,
  cookieValue,
  isAdmin,
  readBearerToken,
  sameOrigin,
  sessionFrom,
} from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const TIMEOUT_MS = 8000

export async function POST(req: Request) {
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
    const isLoopbackNone = explicitLocalNoAuth && authCfg.mode === 'off' && isLoopbackHost
    if (!isLoopbackNone) {
      const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env)
      if (!session) throw new Refused(401, 'sign_in_required')
      if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required')
    }

    let body: unknown
    try {
      body = await req.json()
    } catch {
      throw new Refused(400, 'bad_request', 'invalid JSON body')
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Refused(400, 'bad_request', 'body must be a JSON object')
    }

    const base = baseUrl(env).base
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    }
    const token = readBearerToken()
    if (token) headers.Authorization = `Bearer ${token}`

    const res = await fetch(`${base}/api/v1/harnesses/dispatch`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const text = await res.text()
    try {
      return NextResponse.json(JSON.parse(text) as unknown, {
        status: res.status,
        headers: { 'cache-control': 'no-store' },
      })
    } catch {
      return NextResponse.json(
        { dispatched: false, reason: `upstream_${res.status}` },
        { status: 502, headers: { 'cache-control': 'no-store' } },
      )
    }
  } catch (e) {
    if (e instanceof Refused) {
      return NextResponse.json(
        { dispatched: false, error: e.detail ?? REASONS[e.reason], reason: e.reason },
        { status: e.status, headers: { 'cache-control': 'no-store' } },
      )
    }
    return NextResponse.json(
      { dispatched: false, reason: 'loop_api_unreachable' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
}
