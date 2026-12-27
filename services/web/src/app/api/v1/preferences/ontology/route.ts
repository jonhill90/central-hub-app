import { NextResponse } from 'next/server'
import { call, callDeps, configured } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const EMPTY_COUNTS = {
  nodes: 0,
  edges: 0,
  prefers: 0,
  constrains: 0,
  decided_by: 0,
  superseded: 0,
}

/**
 * GET /api/v1/preferences/ontology
 * Server-side proxy to loop-engine GET /api/v1/preferences/ontology with Bearer auth via lib/loop-control.ts.
 * Returns a non-blocking empty graph payload when loop-engine is off or unreachable.
 */
export async function GET(): Promise<Response> {
  if (!configured(process.env)) {
    return NextResponse.json(
      {
        ok: false,
        offline: true,
        facts: [],
        meta: {},
        counts: EMPTY_COUNTS,
        error: 'loop control is off: LOOP_ENGINE_API_URL is not set',
        reason: 'loop_control_not_configured',
      },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
  try {
    const a = await call('/api/v1/preferences/ontology', null, callDeps(process.env, {}), 'GET')
    const body =
      a.body.ok === true && a.body.result && typeof a.body.result === 'object'
        ? a.body.result
        : a.body
    return NextResponse.json(body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch {
    return NextResponse.json(
      {
        ok: false,
        offline: true,
        facts: [],
        meta: {},
        counts: EMPTY_COUNTS,
        error: 'loop-engine could not be reached',
        reason: 'loop_api_unreachable',
      },
      { status: 502, headers: { 'cache-control': 'no-store' } },
    )
  }
}
