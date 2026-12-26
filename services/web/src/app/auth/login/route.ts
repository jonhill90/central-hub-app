import { NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'
import { loadConfig, loadPluggableAuthConfig } from '@/lib/auth/config'
import { LOGIN_COOKIE, SESSION_COOKIE, pickOrigin, safeNext } from '@/lib/auth/guard'
import { LOGIN_SECONDS, SESSION_SECONDS, discover, startLogin } from '@/lib/auth/flow'
import { createLocalSession, verifyLocalPassword } from '@/lib/auth/local'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const cfg = process.env.HUB_AUTH_MODE ? loadPluggableAuthConfig() : loadConfig()
  if (cfg.mode !== 'oidc') {
    const off = cfg.mode === 'off' || cfg.mode === 'loopback-none'
    const message = off ? 'sign-in is off' : cfg.mode === 'local' ? 'use POST /auth/login for local sign-in' : cfg.reason
    return NextResponse.json({ error: message }, { status: off || cfg.mode === 'local' ? 404 : 503 })
  }
  const origin = pickOrigin(cfg.origins, req.headers.get('x-forwarded-host') ?? req.headers.get('host'))
  // Spec 0079: the provider's own endpoints and scopes, from its discovery document.
  const { url, cookie } = startLogin(cfg, origin, safeNext(req.nextUrl.searchParams.get('next')), Date.now(), await discover(cfg))
  const res = NextResponse.redirect(url)
  res.cookies.set(LOGIN_COOKIE, cookie, { httpOnly: true, secure: true, sameSite: 'lax', path: '/auth', maxAge: LOGIN_SECONDS })
  return res
}

function safeEqualText(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

export async function POST(req: NextRequest) {
  const cfg = loadPluggableAuthConfig()
  if (cfg.mode === 'broken') return NextResponse.json({ error: cfg.reason }, { status: 503 })
  if (cfg.mode !== 'local') return NextResponse.json({ error: 'local sign-in is not enabled' }, { status: 404 })
  let body: { username?: unknown; password?: unknown }
  try { body = (await req.json()) as { username?: unknown; password?: unknown } } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 })
  }
  const username = typeof body.username === 'string' ? body.username : ''
  const password = typeof body.password === 'string' ? body.password : ''
  const userOk = safeEqualText(username, cfg.username)
  const passOk = verifyLocalPassword(password, cfg.passwordHash)
  if (!userOk || !passOk) {
    return NextResponse.json({ error: 'invalid credentials' }, { status: 401 })
  }
  const token = createLocalSession(cfg, cfg.username)
  const res = NextResponse.json({ ok: true, username: cfg.username, groups: cfg.groups })
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: req.nextUrl.protocol === 'https:',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_SECONDS,
  })
  return res
}
