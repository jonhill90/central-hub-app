import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const EMPTY_ROTI = { records: [], summary: [] }

function loopEngineBase(): string | null {
  const raw = process.env.LOOP_ENGINE_URL?.trim()
  return raw ? raw.replace(/\/+$/, '') : null
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const token = process.env.LOOP_ENGINE_TOKEN?.trim()
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }
  return headers
}

export async function GET(req: NextRequest) {
  const base = loopEngineBase()
  if (!base) {
    return NextResponse.json(EMPTY_ROTI, { status: 200 })
  }
  const qs = req.nextUrl.search || ''
  try {
    const res = await fetch(`${base}/api/v1/telemetry/roti${qs}`, {
      headers: authHeaders(),
      cache: 'no-store',
    })
    if (!res.ok) {
      return NextResponse.json(EMPTY_ROTI, { status: 200 })
    }
    const data = await res.json()
    return NextResponse.json(data, { status: 200 })
  } catch {
    return NextResponse.json(EMPTY_ROTI, { status: 200 })
  }
}

export async function POST(req: NextRequest) {
  const base = loopEngineBase()
  if (!base) {
    return NextResponse.json({ error: 'loop-engine backend not configured' }, { status: 503 })
  }
  try {
    const body = await req.text()
    const res = await fetch(`${base}/api/v1/telemetry/roti`, {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body,
      cache: 'no-store',
    })
    const text = await res.text()
    return new NextResponse(text, {
      status: res.status,
      headers: { 'Content-Type': 'application/json' },
    })
  } catch {
    return NextResponse.json({ error: 'loop-engine backend unavailable' }, { status: 502 })
  }
}
