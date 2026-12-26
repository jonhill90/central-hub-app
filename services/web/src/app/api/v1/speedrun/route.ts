import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const baseUrl = process.env.LOOP_ENGINE_API_URL?.trim()
  if (!baseUrl) {
    return NextResponse.json({ timing_summary: null })
  }

  const incoming = new URL(request.url)
  const query = new URLSearchParams()
  for (const key of ['run_id', 'wave_id', 'slice_id']) {
    const value = incoming.searchParams.get(key)
    if (value) query.set(key, value)
  }

  const qs = query.toString()
  const target = `${baseUrl.replace(/\/+$/, '')}/api/v1/timings/summary${qs ? `?${qs}` : ''}`
  const headers: Record<string, string> = { Accept: 'application/json' }
  const token = process.env.LOOP_ENGINE_API_TOKEN?.trim()
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  try {
    const res = await fetch(target, {
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    })
    if (!res.ok) {
      return NextResponse.json({ timing_summary: null })
    }
    const timing_summary = await res.json()
    return NextResponse.json({ timing_summary })
  } catch {
    return NextResponse.json({ timing_summary: null })
  }
}
