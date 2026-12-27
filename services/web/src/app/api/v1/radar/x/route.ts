import { NextResponse } from 'next/server'
import { call, callDeps, configured } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const VALID_BUCKETS = new Set(['all', 'signal', 'overlap', 'noise'])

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
 * GET /api/v1/radar/x
 * Thin proxy to loop-engine GET /api/v1/radar/x with Bearer auth via lib/loop-control.ts.
 */
export async function GET(req: Request): Promise<Response> {
  if (!configured(process.env)) return notConfiguredResponse()

  const { searchParams } = new URL(req.url)
  const rawBucket = (searchParams.get('bucket') ?? 'all').trim().toLowerCase()
  const bucket = VALID_BUCKETS.has(rawBucket) ? rawBucket : 'all'
  const rawLimit = Number(searchParams.get('limit') ?? 50)
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 50

  const qs = new URLSearchParams({ bucket, limit: String(limit) })
  try {
    const a = await call(`/api/v1/radar/x?${qs.toString()}`, null, callDeps(process.env, {}), 'GET')
    const body =
      a.body.ok === true && a.body.result && typeof a.body.result === 'object'
        ? a.body.result
        : a.body
    return NextResponse.json(body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch {
    return unreachableResponse()
  }
}
