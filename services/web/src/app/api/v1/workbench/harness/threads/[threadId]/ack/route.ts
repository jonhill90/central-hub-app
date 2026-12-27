import { NextResponse } from 'next/server'
import { baseUrl, configured, readBearerToken } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const TIMEOUT_MS = 6000

export async function POST(
  req: Request,
  context: { params: Promise<{ threadId: string }> },
) {
  if (!configured(process.env)) {
    return NextResponse.json({ ok: false, reason: 'loop_control_not_configured' }, { status: 503 })
  }
  let base: string
  try {
    base = baseUrl(process.env).base
  } catch {
    return NextResponse.json({ ok: false, reason: 'loop_control_misconfigured' }, { status: 503 })
  }
  const { threadId } = await context.params
  const cleanedId = (threadId ?? '').trim()
  if (!cleanedId || cleanedId.length > 128 || cleanedId.includes('..') || cleanedId.includes('/')) {
    return NextResponse.json({ ok: false, error: 'invalid threadId' }, { status: 400 })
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
    const res = await fetch(
      `${base}/api/v1/workbench/harness/threads/${encodeURIComponent(cleanedId)}/ack`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    )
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
