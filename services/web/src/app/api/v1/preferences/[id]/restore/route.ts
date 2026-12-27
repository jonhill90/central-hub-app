import { NextRequest, NextResponse } from 'next/server'
import { call, callDeps, configured } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const PREF_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/**
 * POST /api/v1/preferences/[id]/restore
 * Server-side proxy to loop-engine POST /api/v1/preferences/:id/restore with Bearer auth via lib/loop-control.ts.
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  if (!configured(process.env)) {
    return NextResponse.json(
      {
        error: 'loop control is off: LOOP_ENGINE_API_URL is not set',
        reason: 'loop_control_not_configured',
      },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
  const { id } = await context.params
  if (!PREF_ID_RE.test(id)) {
    return NextResponse.json(
      { error: 'invalid preference id', reason: 'bad_request' },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    )
  }
  let payload: Record<string, unknown> = {}
  try {
    const raw = await req.text()
    if (raw.trim()) {
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return NextResponse.json(
          { error: 'body must be a JSON object', reason: 'bad_request' },
          { status: 400, headers: { 'cache-control': 'no-store' } },
        )
      }
      payload = parsed as Record<string, unknown>
    }
  } catch {
    return NextResponse.json(
      { error: 'invalid JSON body', reason: 'bad_request' },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    )
  }
  try {
    const a = await call(
      `/api/v1/preferences/${encodeURIComponent(id)}/restore`,
      payload,
      callDeps(process.env, {}),
      'POST',
    )
    const body =
      a.body.ok === true && a.body.result && typeof a.body.result === 'object'
        ? a.body.result
        : a.body
    return NextResponse.json(body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch {
    return NextResponse.json(
      { error: 'loop-engine could not be reached', reason: 'loop_api_unreachable' },
      { status: 502, headers: { 'cache-control': 'no-store' } },
    )
  }
}
