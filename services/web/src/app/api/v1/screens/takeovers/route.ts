import { NextResponse } from 'next/server'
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

export async function GET(): Promise<NextResponse> {
  const env = process.env
  if (!configured(env)) {
    return NextResponse.json(
      { takeovers: [], configured: false },
      { status: 200, headers: { 'cache-control': 'no-store' } },
    )
  }
  try {
    const a = await call('/api/v1/screens/takeovers', null, callDeps(env, {}), 'GET')
    return NextResponse.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    return refusalResponse(e)
  }
}
