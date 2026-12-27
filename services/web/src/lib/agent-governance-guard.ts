import { NextRequest, NextResponse } from 'next/server'
import { loadConfig, loadPluggableAuthConfig } from '@/lib/auth/config'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { REASONS, isAdmin, sameOrigin, sessionFrom } from '@/lib/loop-control'

/**
 * Guard mutating agent governance endpoints (POST/PUT):
 * - Enforces sameOrigin (including x-central-hub-action: 1) when Origin header is present.
 * - Enforces signed OIDC admin session whenever effective auth mode is 'oidc'
 *   (respecting both HUB_AUTH_MODE and legacy HUB_AUTH, matching proxy.ts).
 */
export function guardGovernanceMutation(req: NextRequest, env = process.env): NextResponse | null {
  if (req.headers.get('origin') && !sameOrigin(req.headers, req.url, env)) {
    return NextResponse.json(
      { error: REASONS.bad_request, reason: 'cross_origin_refused' },
      { status: 403, headers: { 'cache-control': 'no-store' } },
    )
  }
  const authCfg = env.HUB_AUTH_MODE ? loadPluggableAuthConfig(env) : loadConfig(env)
  if (authCfg.mode === 'oidc') {
    const session = sessionFrom(req.cookies.get(SESSION_COOKIE)?.value, env)
    if (!session) {
      return NextResponse.json(
        { error: REASONS.sign_in_required, reason: 'sign_in_required' },
        { status: 401, headers: { 'cache-control': 'no-store' } },
      )
    }
    if (!isAdmin(session, env)) {
      return NextResponse.json(
        { error: REASONS.forbidden_admin_required, reason: 'forbidden_admin_required' },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      )
    }
  }
  return null
}
