import { NextResponse } from 'next/server'

const URL_ENV = 'LOOP_ENGINE_API_URL'
const TIMEOUT_MS = 3000

function loopEngineBaseUrl(): string | null {
  const raw = process.env[URL_ENV]?.trim()
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
    return parsed.origin
  } catch {
    return null
  }
}

export async function proxyAgyGet(
  path: '/api/v1/harnesses/agy/status' | '/api/v1/harnesses/agy/conversations',
  fallback: Record<string, unknown>,
) {
  const base = loopEngineBaseUrl()
  if (!base) {
    return NextResponse.json({ ...fallback, reason: 'loop_control_not_configured' }, { status: 200 })
  }
  try {
    const res = await fetch(`${base}${path}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {
      return NextResponse.json({ ...fallback, reason: `upstream_${res.status}` }, { status: 200 })
    }
    const data = (await res.json()) as Record<string, unknown>
    return NextResponse.json(data, { status: 200 })
  } catch {
    return NextResponse.json({ ...fallback, reason: 'loop_api_unreachable' }, { status: 200 })
  }
}

export async function proxyPromptCompile(req: Request) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 })
  }
  const base = loopEngineBaseUrl()
  if (!base) {
    return NextResponse.json(
      {
        status: 'not_connected',
        compiler_backend: 'not_connected',
        reason: 'loop_control_not_configured',
        clean_prompt: null,
        grounded_pointers: [],
        recommended_model: null,
        recommended_effort: null,
        downshift_warning: null,
        pillar_checks: null,
      },
      { status: 503 },
    )
  }
  try {
    const res = await fetch(`${base}/api/v1/prompt/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const text = await res.text()
    try {
      const data = JSON.parse(text) as Record<string, unknown>
      return NextResponse.json(data, { status: res.status })
    } catch {
      return NextResponse.json(
        { status: 'not_connected', compiler_backend: 'not_connected', reason: `upstream_${res.status}` },
        { status: 502 },
      )
    }
  } catch {
    return NextResponse.json(
      { status: 'not_connected', compiler_backend: 'not_connected', reason: 'loop_api_unreachable' },
      { status: 503 },
    )
  }
}
