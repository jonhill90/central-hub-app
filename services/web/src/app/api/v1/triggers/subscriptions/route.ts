import { NextResponse } from 'next/server'
import { readBearerToken } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const TIMEOUT_MS = 6000
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const CLUSTER_SUFFIXES = ['.svc', '.svc.cluster.local']

const CANONICAL_TRIGGER_EVENTS = [
  'pr.merged',
  'signal.created',
  'pack.degraded',
  'trust.expired',
  'brain.contradiction',
] as const

function resolveLoopEngineUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.LOOP_ENGINE_API_URL?.trim()
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
    const host = parsed.hostname.toLowerCase()
    if (!host) return null
    const allowed =
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' &&
        (LOOPBACK_HOSTS.has(host) ||
          host === 'loop-engine' ||
          CLUSTER_SUFFIXES.some((suffix) => host.endsWith(suffix))))
    if (!allowed) return null
    return parsed.origin
  } catch {
    return null
  }
}

function headersForLoopEngine(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const token = readBearerToken(env)
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

function offlineResponse(reason: string) {
  return NextResponse.json(
    {
      status: 'offline',
      reason,
      expected_events: [...CANONICAL_TRIGGER_EVENTS],
      subscriptions: [],
      count: 0,
      max_concurrent: 0,
      in_flight: 0,
      dedup_cache_size: 0,
      totals: { dispatched: 0, deduplicated: 0, throttled: 0, failed: 0 },
      recent_dispatches: [],
    },
    { status: 200 },
  )
}

export async function GET(req: Request) {
  const baseUrl = resolveLoopEngineUrl()
  if (!baseUrl) {
    return offlineResponse('loop_control_not_configured')
  }

  const { searchParams } = new URL(req.url)
  const eventType = searchParams.get('event_type')
  const recentLimit = searchParams.get('recent_limit')
  const upstreamUrl = new URL(`${baseUrl}/api/v1/triggers/subscriptions`)
  if (eventType) upstreamUrl.searchParams.set('event_type', eventType)
  if (recentLimit) upstreamUrl.searchParams.set('recent_limit', recentLimit)

  try {
    const res = await fetch(upstreamUrl.toString(), {
      method: 'GET',
      headers: headersForLoopEngine(),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {
      return offlineResponse(`upstream_${res.status}`)
    }
    const data = (await res.json()) as Record<string, unknown>
    return NextResponse.json(
      {
        status: 'ok',
        expected_events: [...CANONICAL_TRIGGER_EVENTS],
        ...data,
      },
      { status: 200 },
    )
  } catch {
    return offlineResponse('loop_api_unreachable')
  }
}
