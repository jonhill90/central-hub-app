import { NextResponse } from 'next/server'
import { ALLOWED_STUDIO_OPS, ROOM_SLUG_RE } from '@/lib/studio-presets'

export const dynamic = 'force-dynamic'

const headersNoStore = { 'cache-control': 'no-store' }

function getBackendConfig() {
  const baseUrl = (process.env.LOOP_ENGINE_API_URL || '').trim().replace(/\/+$/, '')
  const token = (process.env.LOOP_ENGINE_API_TOKEN || '').trim()
  return { baseUrl, token }
}

/**
 * GET /api/v1/studio/rooms/{roomId}/layout (SPEC-0091 / SPEC-0097)
 * Returns the persisted 12-column Studio room layout from loop-engine, or an honest
 * `available: false` payload so the UI falls back cleanly to local state + Undo.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ roomId: string }> },
): Promise<Response> {
  const { roomId } = await params
  if (!ROOM_SLUG_RE.test(roomId)) {
    return NextResponse.json({ error: 'invalid room_id' }, { status: 400, headers: headersNoStore })
  }
  const { baseUrl, token } = getBackendConfig()
  if (!baseUrl) {
    return NextResponse.json(
      {
        available: false,
        reason: 'loop_control_not_configured',
        room_id: roomId,
        revision: 0,
        widgets: [],
        history_depth: 0,
        updated_at: null,
      },
      { status: 200, headers: headersNoStore },
    )
  }

  try {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    const res = await fetch(`${baseUrl}/api/v1/studio/rooms/${encodeURIComponent(roomId)}/layout`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    })
    if (!res.ok) {
      return NextResponse.json(
        {
          available: false,
          reason: 'loop_api_error',
          room_id: roomId,
          revision: 0,
          widgets: [],
          history_depth: 0,
          updated_at: null,
        },
        { status: 200, headers: headersNoStore },
      )
    }
    const data = await res.json()
    return NextResponse.json({ available: true, ...data }, { status: 200, headers: headersNoStore })
  } catch {
    return NextResponse.json(
      {
        available: false,
        reason: 'loop_api_unreachable',
        room_id: roomId,
        revision: 0,
        widgets: [],
        history_depth: 0,
        updated_at: null,
      },
      { status: 200, headers: headersNoStore },
    )
  }
}

/**
 * POST /api/v1/studio/rooms/{roomId}/layout (SPEC-0091 / SPEC-0097)
 * Dispatches one of the 5 constrained Studio operations (`add_widget`, `move_resize_widget`,
 * `remove_widget`, `set_widget_props`, `undo_layout`) to loop-engine.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ roomId: string }> },
): Promise<Response> {
  const { roomId } = await params
  if (!ROOM_SLUG_RE.test(roomId)) {
    return NextResponse.json({ error: 'invalid room_id' }, { status: 400, headers: headersNoStore })
  }
  if (req.headers.get('x-central-hub-action') !== '1') {
    return NextResponse.json({ error: 'missing action header' }, { status: 403, headers: headersNoStore })
  }

  let body: Record<string, unknown>
  try {
    const parsed = await req.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'body must be a JSON object' }, { status: 400, headers: headersNoStore })
    }
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400, headers: headersNoStore })
  }

  if (typeof body.op !== 'string' || !(ALLOWED_STUDIO_OPS as readonly string[]).includes(body.op)) {
    return NextResponse.json(
      { error: `op must be one of: ${ALLOWED_STUDIO_OPS.join(', ')}` },
      { status: 400, headers: headersNoStore },
    )
  }

  const { baseUrl, token } = getBackendConfig()
  if (!baseUrl) {
    return NextResponse.json(
      { available: false, reason: 'loop_control_not_configured' },
      { status: 503, headers: headersNoStore },
    )
  }

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }
    if (token) headers.Authorization = `Bearer ${token}`
    const res = await fetch(`${baseUrl}/api/v1/studio/rooms/${encodeURIComponent(roomId)}/layout`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    })
    const data = await res.json().catch(() => ({ error: 'invalid backend response' }))
    return NextResponse.json({ available: res.ok, ...data }, { status: res.status, headers: headersNoStore })
  } catch {
    return NextResponse.json(
      { available: false, reason: 'loop_api_unreachable' },
      { status: 503, headers: headersNoStore },
    )
  }
}
