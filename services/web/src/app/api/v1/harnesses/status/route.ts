import { NextResponse } from 'next/server'
import { baseUrl, configured, readBearerToken } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const TIMEOUT_MS = 6000

const OFFLINE_FALLBACK = {
  available: false,
  measured: false,
  harnesses: [
    { id: 'antigravity', label: 'Antigravity', status: 'offline', available: false, workers_online: 0, worker_ids: [], mode: 'none', reason: 'loop_api_unreachable' },
    { id: 'hermes', label: 'Hermes', status: 'offline', available: false, workers_online: 0, worker_ids: [], mode: 'none', reason: 'loop_api_unreachable' },
    { id: 'openclaw', label: 'OpenClaw', status: 'offline', available: false, workers_online: 0, worker_ids: [], mode: 'none', reason: 'loop_api_unreachable' },
  ],
  by_id: {},
}

export async function GET() {
  if (!configured(process.env)) {
    return NextResponse.json({ ...OFFLINE_FALLBACK, reason: 'loop_control_not_configured' }, { status: 200 })
  }
  let base: string
  try {
    base = baseUrl(process.env).base
  } catch {
    return NextResponse.json({ ...OFFLINE_FALLBACK, reason: 'loop_control_misconfigured' }, { status: 200 })
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  const token = readBearerToken()
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    const res = await fetch(`${base}/api/v1/harnesses/status`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {
      return NextResponse.json({ ...OFFLINE_FALLBACK, reason: `upstream_${res.status}` }, { status: 200 })
    }
    const raw = (await res.json()) as Record<string, unknown>
    return NextResponse.json(raw, { status: 200, headers: { 'cache-control': 'no-store' } })
  } catch {
    return NextResponse.json({ ...OFFLINE_FALLBACK, reason: 'loop_api_unreachable' }, { status: 200 })
  }
}
