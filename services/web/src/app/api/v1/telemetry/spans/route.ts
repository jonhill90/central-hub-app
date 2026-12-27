import { NextResponse } from 'next/server'
import { baseUrl, configured, readBearerToken } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const TIMEOUT_MS = 6000

const OFFLINE_FALLBACK = {
  available: false,
  measured: false,
  total_measured_ms: 0,
  measured_spans: 0,
  open_spans: 0,
  unmeasured_spans: 0,
  bottlenecks: [] as string[],
  by_category: {},
}

export async function GET(req: Request) {
  if (!configured(process.env)) {
    return NextResponse.json({ ...OFFLINE_FALLBACK, reason: 'loop_control_not_configured' }, { status: 200 })
  }
  let base: string
  try {
    base = baseUrl(process.env).base
  } catch {
    return NextResponse.json({ ...OFFLINE_FALLBACK, reason: 'loop_control_misconfigured' }, { status: 200 })
  }
  const url = new URL(req.url)
  const qs = url.searchParams.toString()
  const headers: Record<string, string> = { Accept: 'application/json' }
  const token = readBearerToken()
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    const res = await fetch(`${base}/api/v1/telemetry/spans${qs ? `?${qs}` : ''}`, {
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

export async function POST(req: Request) {
  if (!configured(process.env)) {
    return NextResponse.json({ ok: false, reason: 'loop_control_not_configured' }, { status: 503 })
  }
  let base: string
  try {
    base = baseUrl(process.env).base
  } catch {
    return NextResponse.json({ ok: false, reason: 'loop_control_misconfigured' }, { status: 503 })
  }
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid JSON body' }, { status: 400 })
  }
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
  const token = readBearerToken()
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    const res = await fetch(`${base}/api/v1/telemetry/spans`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const text = await res.text()
    try {
      return NextResponse.json(JSON.parse(text) as unknown, { status: res.status })
    } catch {
      return NextResponse.json({ ok: false, reason: `upstream_${res.status}` }, { status: 502 })
    }
  } catch {
    return NextResponse.json({ ok: false, reason: 'loop_api_unreachable' }, { status: 503 })
  }
}
