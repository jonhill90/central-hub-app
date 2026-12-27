import { NextResponse } from 'next/server'
import { baseUrl, configured, readBearerToken } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const TIMEOUT_MS = 6000

const OFFLINE_FALLBACK = {
  available: false,
  gaps: [] as unknown[],
  count: 0,
  rule_of_three_threshold: 3,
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
    const res = await fetch(`${base}/api/v1/capability-gaps`, {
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
    return NextResponse.json({ available: true, ...raw }, { status: 200, headers: { 'cache-control': 'no-store' } })
  } catch {
    return NextResponse.json({ ...OFFLINE_FALLBACK, reason: 'loop_api_unreachable' }, { status: 200 })
  }
}
