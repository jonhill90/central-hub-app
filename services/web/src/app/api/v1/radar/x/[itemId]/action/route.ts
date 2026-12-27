import { NextResponse } from 'next/server'
import { loadConfig } from '@/lib/auth/config'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { ACTION_HEADER, call, callDeps, configured, isAdmin, sameOrigin, sessionFrom } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const ITEM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const ALLOWED_ACTIONS = new Set(['promote_signal', 'dismiss_noise', 'export_markdown'])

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
 * POST /api/v1/radar/x/[itemId]/action
 * Thin proxy to loop-engine POST /api/v1/radar/x/{itemId}/action with Bearer auth.
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ itemId: string }> },
): Promise<Response> {
  const denied = checkWriteGuard(req)
  if (denied) return denied

  const { itemId } = await context.params
  const safeId = (itemId ?? '').trim()
  if (!ITEM_ID_RE.test(safeId)) {
    return NextResponse.json(
      { error: 'invalid radar item id', reason: 'bad_request' },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    )
  }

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

  const action = typeof body.action === 'string' ? body.action.trim() : ''
  if (!ALLOWED_ACTIONS.has(action)) {
    return NextResponse.json(
      {
        error: 'action must be one of promote_signal, dismiss_noise, export_markdown',
        reason: 'bad_request',
      },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    )
  }

  if (!configured(process.env)) return notConfiguredResponse()

  try {
    const a = await call(
      `/api/v1/radar/x/${encodeURIComponent(safeId)}/action`,
      { action },
      callDeps(process.env, {}),
      'POST',
    )
    const out =
      a.body.ok === true && a.body.result && typeof a.body.result === 'object'
        ? a.body.result
        : a.body
    return NextResponse.json(out, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch {
    return unreachableResponse()
  }
}
