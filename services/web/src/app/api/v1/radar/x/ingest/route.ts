import { NextResponse } from 'next/server'
import { loadConfig } from '@/lib/auth/config'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { ACTION_HEADER, call, callDeps, configured, isAdmin, sameOrigin, sessionFrom } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

function readCookie(req: Request, name: string): string | undefined {
  const raw = req.headers.get('cookie') ?? ''
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim()
  }
  return undefined
}

function checkWriteGuard(req: Request): NextResponse | null {
  if (req.headers.get(ACTION_HEADER) !== '1' || !sameOrigin(req.headers, req.url, process.env)) {
    return NextResponse.json(
      { error: 'cross-origin or missing action header', reason: 'forbidden_cross_origin' },
      { status: 403, headers: { 'cache-control': 'no-store' } },
    )
  }
  const authCfg = loadConfig(process.env)
  if (authCfg.mode === 'oidc') {
    const session = sessionFrom(readCookie(req, SESSION_COOKIE), process.env)
    if (!session) {
      return NextResponse.json(
        { error: 'sign in first', reason: 'sign_in_required' },
        { status: 401, headers: { 'cache-control': 'no-store' } },
      )
    }
    if (!isAdmin(session, process.env)) {
      return NextResponse.json(
        { error: 'admin group required', reason: 'forbidden_admin_required' },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      )
    }
  }
  return null
}

function notConfiguredResponse(): NextResponse {
  return NextResponse.json(
    {
      error: 'loop control is off: LOOP_ENGINE_API_URL is not set',
      reason: 'loop_control_not_configured',
    },
    { status: 503, headers: { 'cache-control': 'no-store' } },
  )
}

function unreachableResponse(): NextResponse {
  return NextResponse.json(
    { error: 'loop-engine could not be reached', reason: 'loop_api_unreachable' },
    { status: 502, headers: { 'cache-control': 'no-store' } },
  )
}

/**
 * POST /api/v1/radar/x/ingest
 * Thin proxy to loop-engine POST /api/v1/radar/x/ingest with Bearer auth via lib/loop-control.ts.
 */
export async function POST(req: Request): Promise<Response> {
  const denied = checkWriteGuard(req)
  if (denied) return denied

  let body: Record<string, unknown>
  try {
    const parsed = (await req.json()) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json(
        { error: 'request body must be a JSON object', reason: 'bad_request' },
        { status: 400, headers: { 'cache-control': 'no-store' } },
      )
    }
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json(
      { error: 'invalid JSON body', reason: 'bad_request' },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    )
  }

  const hasInput =
    (typeof body.url === 'string' && body.url.trim().length > 0) ||
    (Array.isArray(body.urls) && body.urls.length > 0) ||
    (typeof body.text === 'string' && body.text.trim().length > 0) ||
    (typeof body.raw === 'string' && body.raw.trim().length > 0) ||
    (Array.isArray(body.bookmarks) && body.bookmarks.length > 0) ||
    (Array.isArray(body.items) && body.items.length > 0)

  if (!hasInput) {
    return NextResponse.json(
      { error: 'provide url, urls, text, raw, bookmarks, or items', reason: 'bad_request' },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    )
  }

  if (!configured(process.env)) return notConfiguredResponse()

  const payload: Record<string, unknown> = {}
  if (typeof body.url === 'string') payload.url = body.url.trim()
  if (Array.isArray(body.urls)) payload.urls = body.urls
  if (typeof body.text === 'string') payload.text = body.text
  if (typeof body.raw === 'string') payload.raw = body.raw
  if (typeof body.author === 'string') payload.author = body.author.trim()
  if (typeof body.handle === 'string') payload.handle = body.handle.trim()
  if (Array.isArray(body.bookmarks)) payload.bookmarks = body.bookmarks
  if (Array.isArray(body.items)) payload.items = body.items
  if (typeof body.offline === 'boolean') payload.offline = body.offline
  if (typeof body.fetch_live === 'boolean') payload.fetch_live = body.fetch_live
  if (typeof body.fetch_remote === 'boolean') payload.fetch_remote = body.fetch_remote
  if (Array.isArray(body.existing_titles)) payload.existing_titles = body.existing_titles
  if (body.preferences && typeof body.preferences === 'object' && !Array.isArray(body.preferences)) {
    payload.preferences = body.preferences
  }

  try {
    const a = await call('/api/v1/radar/x/ingest', payload, callDeps(process.env, {}), 'POST')
    const out =
      a.body.ok === true && a.body.result && typeof a.body.result === 'object'
        ? a.body.result
        : a.body
    return NextResponse.json(out, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch {
    return unreachableResponse()
  }
}
