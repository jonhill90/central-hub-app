import { NextResponse } from 'next/server'
import { ACTION_HEADER, readBearerToken } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const CANONICAL_TRIGGER_EVENTS = [
  'pr.merged',
  'signal.created',
  'pack.degraded',
  'trust.expired',
  'brain.contradiction',
] as const

const TIMEOUT_MS = 8000
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const CLUSTER_SUFFIXES = ['.svc', '.svc.cluster.local']
const EVENT_TYPE_RE = /^[a-z][a-z0-9_.-]{1,63}$/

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

export async function POST(req: Request) {
  if (req.headers.get(ACTION_HEADER) !== '1') {
    return NextResponse.json(
      { ok: false, status: 'forbidden', error: 'missing action header', reason: 'forbidden_cross_origin' },
      { status: 403 },
    )
  }

  let body: Record<string, unknown>
  try {
    const parsed = (await req.json()) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json(
        { ok: false, status: 'error', error: 'request body must be a JSON object', reason: 'bad_request' },
        { status: 400 },
      )
    }
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json(
      { ok: false, status: 'error', error: 'invalid JSON body', reason: 'bad_request' },
      { status: 400 },
    )
  }

  const eventType = typeof body.event_type === 'string' ? body.event_type.trim() : ''
  if (!eventType || !EVENT_TYPE_RE.test(eventType)) {
    return NextResponse.json(
      {
        ok: false,
        status: 'error',
        error: 'event_type must be a valid trigger event name',
        allowed_events: [...CANONICAL_TRIGGER_EVENTS],
        reason: 'bad_request',
      },
      { status: 400 },
    )
  }

  const baseUrl = resolveLoopEngineUrl()
  if (!baseUrl) {
    return NextResponse.json(
      {
        ok: false,
        status: 'offline',
        reason: 'loop_control_not_configured',
        event_type: eventType,
        matched_subscriptions: [],
        dispatches: [],
        dispatched_count: 0,
        deduplicated_count: 0,
        throttled_count: 0,
        failed_count: 0,
      },
      { status: 200 },
    )
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
  const token = readBearerToken()
  if (token) headers.Authorization = `Bearer ${token}`

  const forwardPayload: Record<string, unknown> = {
    event_type: eventType,
    payload:
      body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
        ? body.payload
        : { source: 'web-graphs-ui' },
  }
  if (typeof body.idempotency_key === 'string' && body.idempotency_key.trim()) {
    forwardPayload.idempotency_key = body.idempotency_key.trim().slice(0, 128)
  }

  try {
    const res = await fetch(`${baseUrl}/api/v1/triggers/test-fire`, {
      method: 'POST',
      headers,
      body: JSON.stringify(forwardPayload),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok) {
      return NextResponse.json(
        {
          ok: false,
          status: 'offline',
          reason: `upstream_${res.status}`,
          error: typeof data.error === 'string' ? data.error : `upstream returned ${res.status}`,
          event_type: eventType,
          matched_subscriptions: [],
          dispatches: [],
          dispatched_count: 0,
          deduplicated_count: 0,
          throttled_count: 0,
          failed_count: 0,
        },
        { status: 200 },
      )
    }
    return NextResponse.json({ ok: true, status: 'ok', ...data }, { status: 200 })
  } catch {
    return NextResponse.json(
      {
        ok: false,
        status: 'offline',
        reason: 'loop_api_unreachable',
        event_type: eventType,
        matched_subscriptions: [],
        dispatches: [],
        dispatched_count: 0,
        deduplicated_count: 0,
        throttled_count: 0,
        failed_count: 0,
      },
      { status: 200 },
    )
  }
}
