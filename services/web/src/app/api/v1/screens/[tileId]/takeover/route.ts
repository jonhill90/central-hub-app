import { NextRequest, NextResponse } from 'next/server'
import { guardGovernanceMutation } from '@/lib/agent-governance-guard'
import { REASONS, Refused, call, callDeps, configured } from '@/lib/loop-control'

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

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ tileId: string }> },
): Promise<NextResponse> {
  const { tileId } = await context.params
  const env = process.env
  const denied = guardGovernanceMutation(req, env)
  if (denied) return denied
  if (!configured(env)) {
    return NextResponse.json(
      { error: 'loop-engine is not configured', configured: false },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
  let body: Record<string, unknown> = {}
  try {
    const parsed = (await req.json()) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>
    }
  } catch {
    body = {}
  }
  try {
    const a = await call(
      `/api/v1/screens/${encodeURIComponent(tileId)}/takeover`,
      body,
      callDeps(env, {}),
      'POST',
    )
    return NextResponse.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    return refusalResponse(e)
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ tileId: string }> },
): Promise<NextResponse> {
  const { tileId } = await context.params
  const env = process.env
  const denied = guardGovernanceMutation(req, env)
  if (denied) return denied
  if (!configured(env)) {
    return NextResponse.json(
      { error: 'loop-engine is not configured', configured: false },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
  try {
    const a = await call(
      `/api/v1/screens/${encodeURIComponent(tileId)}/takeover`,
      null,
      callDeps(env, {}),
      'DELETE',
    )
    return NextResponse.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    return refusalResponse(e)
  }
}
