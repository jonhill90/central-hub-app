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

export function sanitizeAgyStatus(raw: unknown): Record<string, unknown> {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const cli = data.cli && typeof data.cli === 'object' ? (data.cli as Record<string, unknown>) : {}
  const conv =
    data.conversations_api && typeof data.conversations_api === 'object'
      ? (data.conversations_api as Record<string, unknown>)
      : {}
  const usage = data.usage && typeof data.usage === 'object' ? (data.usage as Record<string, unknown>) : {}
  const status =
    data.status === 'connected' || data.status === 'cli_available' ? data.status : 'not_connected'
  return {
    harness: 'antigravity',
    status,
    measured: Boolean(data.measured),
    cli: {
      installed: Boolean(cli.installed),
      binary: typeof cli.binary === 'string' ? cli.binary : null,
    },
    conversations_api: {
      status: typeof conv.status === 'string' ? conv.status : 'not_connected',
      measured: Boolean(conv.measured),
      count: typeof conv.count === 'number' && Number.isFinite(conv.count) ? conv.count : 0,
    },
    usage: {
      status: typeof usage.status === 'string' ? usage.status : 'not_connected',
      measured: Boolean(usage.measured),
      summary: typeof usage.summary === 'string' ? usage.summary : null,
    },
    ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
  }
}

export function sanitizeAgyConversations(raw: unknown): Record<string, unknown> {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const status =
    data.status === 'connected' || data.status === 'cli_available' || data.status === 'invalid_url'
      ? data.status
      : 'not_connected'
  const rawItems = Array.isArray(data.conversations) ? data.conversations : []
  const conversations = rawItems
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string'))
    .map((item) => ({
      id: item.id as string,
      title: typeof item.title === 'string' ? item.title : (item.id as string),
      status: typeof item.status === 'string' ? item.status : 'unknown',
      updated_at: typeof item.updated_at === 'string' ? item.updated_at : null,
    }))
  return {
    status,
    measured: Boolean(data.measured),
    count: typeof data.count === 'number' && Number.isFinite(data.count) ? data.count : conversations.length,
    conversations,
    ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
  }
}

const ALLOWED_PILLAR_KEYS = new Set([
  'reliability',
  'security',
  'operational_excellence',
  'cost_optimization',
  'performance_efficiency',
  'sustainability',
  'replaceability',
  'understandability',
])

function sanitizePillarChecks(raw: unknown): Record<string, string | boolean> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, string | boolean> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!ALLOWED_PILLAR_KEYS.has(k)) continue
    if (typeof v === 'string' || typeof v === 'boolean') {
      out[k] = v
    }
  }
  return Object.keys(out).length > 0 ? out : null
}

export function sanitizePromptCompile(raw: unknown): Record<string, unknown> {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const rawPointers = Array.isArray(data.grounded_pointers) ? data.grounded_pointers : []
  const grounded_pointers = rawPointers
    .filter((ptr): ptr is Record<string, unknown> => Boolean(ptr && typeof ptr === 'object'))
    .map((ptr) => ({
      kind: typeof ptr.kind === 'string' ? ptr.kind : '',
      id: typeof ptr.id === 'string' ? ptr.id : '',
      label: typeof ptr.label === 'string' ? ptr.label : '',
      reason: typeof ptr.reason === 'string' ? ptr.reason : '',
    }))
  return {
    clean_prompt: typeof data.clean_prompt === 'string' ? data.clean_prompt : null,
    grounded_pointers,
    recommended_model: typeof data.recommended_model === 'string' ? data.recommended_model : null,
    recommended_effort: typeof data.recommended_effort === 'string' ? data.recommended_effort : null,
    downshift_warning: typeof data.downshift_warning === 'string' ? data.downshift_warning : null,
    pillar_checks: sanitizePillarChecks(data.pillar_checks),
    compiler_backend: typeof data.compiler_backend === 'string' ? data.compiler_backend : 'not_connected',
    ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
    ...(typeof data.error === 'string' ? { error: data.error } : {}),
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
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {
      return NextResponse.json({ ...fallback, reason: `upstream_${res.status}` }, { status: 200 })
    }
    const raw = (await res.json()) as unknown
    const sanitized =
      path === '/api/v1/harnesses/agy/status' ? sanitizeAgyStatus(raw) : sanitizeAgyConversations(raw)
    return NextResponse.json(sanitized, { status: 200 })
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
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const text = await res.text()
    try {
      const raw = JSON.parse(text) as unknown
      return NextResponse.json(sanitizePromptCompile(raw), { status: res.status })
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
