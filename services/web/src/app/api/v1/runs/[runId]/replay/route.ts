import { NextResponse } from 'next/server'
import { baseUrl, configured, readBearerToken } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const TIMEOUT_MS = 6000
const RUN_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  const { runId } = await params
  if (!RUN_ID_RE.test(runId)) {
    return NextResponse.json({ error: 'invalid runId' }, { status: 400 })
  }
  if (!configured(process.env)) {
    return NextResponse.json(
      {
        available: false,
        reason: 'loop_control_not_configured',
        run_id: runId,
        graph_id: 'wave-intake-parallel/v1',
        status: 'unmeasured',
        total_duration_ms: null,
        measured: false,
        active_node_id: null,
        nodes: [],
      },
      { status: 200 },
    )
  }
  let base: string
  try {
    base = baseUrl(process.env).base
  } catch {
    return NextResponse.json(
      {
        available: false,
        reason: 'loop_control_misconfigured',
        run_id: runId,
        graph_id: 'wave-intake-parallel/v1',
        status: 'unmeasured',
        total_duration_ms: null,
        measured: false,
        active_node_id: null,
        nodes: [],
      },
      { status: 200 },
    )
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  const token = readBearerToken()
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    const res = await fetch(`${base}/runs/${encodeURIComponent(runId)}/replay`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {
      return NextResponse.json(
        {
          available: false,
          reason: `upstream_${res.status}`,
          run_id: runId,
          graph_id: 'wave-intake-parallel/v1',
          status: 'unmeasured',
          total_duration_ms: null,
          measured: false,
          active_node_id: null,
          nodes: [],
        },
        { status: res.status === 404 ? 404 : 200 },
      )
    }
    const raw = (await res.json()) as Record<string, unknown>
    return NextResponse.json(
      { available: true, ...raw },
      { status: 200, headers: { 'cache-control': 'no-store' } },
    )
  } catch {
    return NextResponse.json(
      {
        available: false,
        reason: 'loop_api_unreachable',
        run_id: runId,
        graph_id: 'wave-intake-parallel/v1',
        status: 'unmeasured',
        total_duration_ms: null,
        measured: false,
        active_node_id: null,
        nodes: [],
      },
      { status: 200 },
    )
  }
}
