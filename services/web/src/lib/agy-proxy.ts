import { NextResponse } from 'next/server'
import { loadConfig } from './auth/config'
import { SESSION_COOKIE } from './auth/guard'
import {
  REASONS,
  Refused,
  baseUrl,
  configured,
  cookieValue,
  isAdmin,
  readBearerToken,
  sameOrigin,
  sessionFrom,
} from './loop-control'

const TIMEOUT_MS = 8000
const TELEMETRY_STR_MAX = 240
export const AGY_JOB_ID_RE = /^hj-[0-9a-f]{8,64}$/

const ALLOWED_LIVE_TELEMETRY_KEYS = new Set([
  'pack_id',
  'status',
  'checked_at',
  'latency_ms',
  'summary',
  'worker_id',
  'source',
  'age_seconds',
  'fresh',
])

function resolveLoopEngineBase(): string | null {
  if (!configured(process.env)) return null
  try {
    return baseUrl(process.env).base
  } catch {
    return null
  }
}

function loopEngineHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json', ...extra }
  const token = readBearerToken()
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

function sanitizeLiveTelemetry(raw: unknown): Record<string, string | number | boolean> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, string | number | boolean> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!ALLOWED_LIVE_TELEMETRY_KEYS.has(k)) continue
    if (typeof v === 'string') {
      out[k] = v.length > TELEMETRY_STR_MAX ? v.slice(0, TELEMETRY_STR_MAX) : v
    } else if (typeof v === 'boolean') {
      out[k] = v
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v
    }
  }
  return Object.keys(out).length > 0 ? out : null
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
  const models = Array.isArray(data.models)
    ? data.models.filter((m): m is string => typeof m === 'string' && m.length > 0 && m.length <= 128)
    : undefined
  const liveTelemetry = sanitizeLiveTelemetry(data.live_telemetry)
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
    ...(typeof data.connected === 'boolean' ? { connected: data.connected } : {}),
    ...(typeof data.mode === 'string' ? { mode: data.mode } : {}),
    ...(typeof data.worker_id === 'string' ? { worker_id: data.worker_id } : {}),
    ...(typeof data.workers_online === 'number' && Number.isFinite(data.workers_online)
      ? { workers_online: data.workers_online }
      : {}),
    ...(models ? { models } : {}),
    ...(liveTelemetry ? { live_telemetry: liveTelemetry } : {}),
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
  const base = resolveLoopEngineBase()
  if (!base) {
    return NextResponse.json({ ...fallback, reason: 'loop_control_not_configured' }, { status: 200 })
  }
  try {
    const res = await fetch(`${base}${path}`, {
      method: 'GET',
      headers: loopEngineHeaders(),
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

export async function proxyAgyPostConversation(req: Request) {
  const env = process.env
  try {
    if (!configured(env)) {
      throw new Refused(503, 'loop_control_not_configured')
    }
    if (!sameOrigin(req.headers, req.url, env)) {
      throw new Refused(403, 'forbidden_cross_origin')
    }
    const authCfg = loadConfig(env)
    let isLoopbackHost = false
    try {
      const host = new URL(req.url).hostname.toLowerCase()
      isLoopbackHost = host === '127.0.0.1' || host === 'localhost' || host === '::1'
    } catch {
      isLoopbackHost = false
    }
    const explicitLocalNoAuth =
      env.HUB_AUTH_MODE?.trim() === 'loopback-none' || env.HUB_AUTH?.trim() === 'off'
    const isLoopbackNone = explicitLocalNoAuth && authCfg.mode === 'off' && isLoopbackHost
    if (!isLoopbackNone) {
      const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env)
      if (!session) {
        throw new Refused(401, 'sign_in_required')
      }
      if (!isAdmin(session, env)) {
        throw new Refused(403, 'forbidden_admin_required')
      }
    }
    const contentType = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (contentType !== 'application/json') {
      throw new Refused(400, 'bad_request', 'the body must be application/json')
    }
    let body: unknown
    try {
      body = await req.json()
    } catch {
      throw new Refused(400, 'bad_request', 'invalid JSON body')
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Refused(400, 'bad_request', 'body must be a JSON object')
    }
    const base = resolveLoopEngineBase()
    if (!base) {
      throw new Refused(503, 'loop_control_misconfigured')
    }
    const res = await fetch(`${base}/api/v1/harnesses/agy/conversations`, {
      method: 'POST',
      headers: loopEngineHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const text = await res.text()
    try {
      const raw = JSON.parse(text) as unknown
      return NextResponse.json(raw, { status: res.status, headers: { 'cache-control': 'no-store' } })
    } catch {
      return NextResponse.json(
        { ok: false, status: 'not_connected', reason: `upstream_${res.status}` },
        { status: 502, headers: { 'cache-control': 'no-store' } },
      )
    }
  } catch (e) {
    if (e instanceof Refused) {
      return NextResponse.json(
        { error: e.detail ?? REASONS[e.reason], reason: e.reason },
        { status: e.status, headers: { 'cache-control': 'no-store' } },
      )
    }
    return NextResponse.json(
      { ok: false, status: 'not_connected', reason: 'loop_api_unreachable' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
}

export async function proxyAgyJobGet(jobId: string, req?: Request) {
  return proxyHarnessJobGet(jobId, '/api/v1/harnesses/agy/jobs', req)
}

export async function proxyHarnessJobGet(
  jobId: string,
  upstreamPrefix = '/api/v1/harnesses/jobs',
  req?: Request,
) {
  const env = process.env
  try {
    if (req) {
      const authCfg = loadConfig(env)
      let isLoopbackHost = false
      try {
        const host = new URL(req.url).hostname.toLowerCase()
        isLoopbackHost = host === '127.0.0.1' || host === 'localhost' || host === '::1'
      } catch {
        isLoopbackHost = false
      }
      const explicitLocalNoAuth =
        env.HUB_AUTH_MODE?.trim() === 'loopback-none' || env.HUB_AUTH?.trim() === 'off'
      const isLoopbackNone = explicitLocalNoAuth && authCfg.mode === 'off' && isLoopbackHost
      if (!isLoopbackNone) {
        const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env)
        if (!session) {
          throw new Refused(401, 'sign_in_required')
        }
        if (!isAdmin(session, env)) {
          throw new Refused(403, 'forbidden_admin_required')
        }
      }
    }
  } catch (e) {
    if (e instanceof Refused) {
      return NextResponse.json(
        { error: e.detail ?? REASONS[e.reason], reason: e.reason },
        { status: e.status, headers: { 'cache-control': 'no-store' } },
      )
    }
    return NextResponse.json(
      { error: 'auth_check_failed' },
      { status: 500, headers: { 'cache-control': 'no-store' } },
    )
  }
  if (!AGY_JOB_ID_RE.test(jobId)) {
    return NextResponse.json({ error: 'invalid_job_id' }, { status: 400, headers: { 'cache-control': 'no-store' } })
  }
  const base = resolveLoopEngineBase()
  if (!base) {
    return NextResponse.json(
      { ok: false, status: 'not_connected', reason: 'loop_control_not_configured' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
  try {
    const res = await fetch(`${base}${upstreamPrefix}/${encodeURIComponent(jobId)}`, {
      method: 'GET',
      headers: loopEngineHeaders(),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const text = await res.text()
    try {
      const raw = JSON.parse(text) as unknown
      return NextResponse.json(raw, { status: res.status, headers: { 'cache-control': 'no-store' } })
    } catch {
      return NextResponse.json(
        { ok: false, status: 'not_connected', reason: `upstream_${res.status}` },
        { status: 502, headers: { 'cache-control': 'no-store' } },
      )
    }
  } catch {
    return NextResponse.json(
      { ok: false, status: 'not_connected', reason: 'loop_api_unreachable' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
}

export async function proxyPromptCompile(req: Request) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 })
  }
  const base = resolveLoopEngineBase()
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
      headers: loopEngineHeaders({ 'Content-Type': 'application/json' }),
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
