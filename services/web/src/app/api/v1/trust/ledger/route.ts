import { NextResponse } from 'next/server'
import { call, callDeps, configured } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

/**
 * GET /api/v1/trust/ledger
 * Server-side proxy to loop-engine GET /api/v1/trust/ledger with Bearer auth via lib/loop-control.ts.
 */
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

export async function GET(): Promise<Response> {
  if (!configured(process.env)) return notConfiguredResponse()
  try {
    const a = await call('/api/v1/trust/ledger', null, callDeps(process.env, {}), 'GET')
    const body =
      a.body.ok === true && a.body.result && typeof a.body.result === 'object'
        ? a.body.result
        : a.body
    return NextResponse.json(body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch {
    return unreachableResponse()
  }
}
