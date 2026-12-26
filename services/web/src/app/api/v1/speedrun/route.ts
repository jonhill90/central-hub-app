import { NextResponse } from 'next/server'
import { call, callDeps, configured } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

/**
 * GET /api/v1/speedrun
 * Server-side proxy to loop-engine GET /api/v1/speedrun with Bearer auth via lib/loop-control.ts.
 */
export async function GET(): Promise<Response> {
  if (!configured(process.env)) {
    return NextResponse.json(
      {
        active_splits: [],
        needs_you: [],
        dedupe_stats: { queued: 0, merged: 0, dropped: 0 },
        timing_summary: null,
        status: 'offline',
        reason: 'loop_control_not_configured',
      },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
  try {
    const a = await call('/api/v1/speedrun', null, callDeps(process.env, {}), 'GET')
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
