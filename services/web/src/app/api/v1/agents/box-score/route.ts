import { NextRequest, NextResponse } from 'next/server'
import {
  REASONS,
  Refused,
  call,
  callDeps,
  configured,
} from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const EMPTY_BOX_SCORE = { scores: [], agents: [], count: 0 }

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

export async function GET(req: NextRequest): Promise<NextResponse> {
  const env = process.env
  if (!configured(env)) {
    return NextResponse.json(EMPTY_BOX_SCORE, { status: 200, headers: { 'cache-control': 'no-store' } })
  }
  const qs = req.nextUrl.search || ''
  try {
    const a = await call(`/api/v1/agents/box-score${qs}`, null, callDeps(env, {}), 'GET')
    if (a.status >= 200 && a.status < 300) {
      const result = a.body.ok === true && a.body.result && typeof a.body.result === 'object'
        ? a.body.result
        : a.body
      return NextResponse.json(result, { status: 200, headers: { 'cache-control': 'no-store' } })
    }
    return NextResponse.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    if (e instanceof Refused && (e.reason === 'loop_api_unreachable' || e.reason === 'loop_api_timeout')) {
      return NextResponse.json(EMPTY_BOX_SCORE, { status: 200, headers: { 'cache-control': 'no-store' } })
    }
    return refusalResponse(e)
  }
}
