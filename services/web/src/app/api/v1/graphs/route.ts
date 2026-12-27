import { NextRequest, NextResponse } from 'next/server'
import { guardGovernanceMutation } from '@/lib/agent-governance-guard'
import { ACTION_HEADER, readBearerToken } from '@/lib/loop-control'
import {
  canonicalGraphFilename,
  extractSavedGraphFilename,
  toLoopEngineGraphV1,
  validateAuthorGraph,
  type AuthorGraph,
} from '@/lib/graph-author'

export const dynamic = 'force-dynamic'

const TIMEOUT_MS = 8000
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const CLUSTER_SUFFIXES = ['.svc', '.svc.cluster.local']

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

function authHeaders(withJson = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (withJson) headers['Content-Type'] = 'application/json'
  const token = readBearerToken()
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

export async function GET() {
  const baseUrl = resolveLoopEngineUrl()
  if (!baseUrl) {
    return NextResponse.json(
      { status: 'offline', reason: 'loop_control_not_configured', graphs: [] },
      { status: 200 },
    )
  }
  try {
    const res = await fetch(`${baseUrl}/graphs`, {
      method: 'GET',
      headers: authHeaders(false),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as Record<string, unknown>
      return NextResponse.json(
        {
          status: 'error',
          reason: `upstream_${res.status}`,
          error: typeof errData.error === 'string' ? errData.error : `loop-engine returned ${res.status}`,
          graphs: [],
        },
        { status: res.status },
      )
    }
    const data = (await res.json()) as Record<string, unknown>
    return NextResponse.json({ status: 'ok', ...data }, { status: 200 })
  } catch {
    return NextResponse.json(
      { status: 'offline', reason: 'loop_api_unreachable', graphs: [] },
      { status: 200 },
    )
  }
}

export async function POST(req: NextRequest) {
  const denied = guardGovernanceMutation(req)
  if (denied) return denied
  if (req.headers.get(ACTION_HEADER) !== '1') {
    return NextResponse.json(
      { ok: false, status: 'forbidden', error: 'missing action header', reason: 'forbidden_cross_origin' },
      { status: 403 },
    )
  }

  let body: AuthorGraph
  try {
    const parsed = (await req.json()) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json(
        { ok: false, status: 'error', error: 'graph payload must be a JSON object', reason: 'bad_request' },
        { status: 400 },
      )
    }
    body = parsed as AuthorGraph
  } catch {
    return NextResponse.json(
      { ok: false, status: 'error', error: 'invalid JSON body', reason: 'bad_request' },
      { status: 400 },
    )
  }

  const validation = validateAuthorGraph(body)
  if (!validation.valid) {
    return NextResponse.json(
      {
        ok: false,
        status: 'invalid',
        error: validation.errors[0] ?? 'graph validation failed',
        validation,
      },
      { status: 422 },
    )
  }

  const baseUrl = resolveLoopEngineUrl()
  if (!baseUrl) {
    return NextResponse.json(
      {
        ok: false,
        status: 'offline',
        reason: 'loop_control_not_configured',
        error: 'loop-engine is not configured; graph validated locally but not saved remotely.',
        validation,
      },
      { status: 200 },
    )
  }

  try {
    const rawRecord = body as unknown as Record<string, unknown>
    const compiled =
      rawRecord.format === 'loop-engine-graph/v1'
        ? rawRecord
        : toLoopEngineGraphV1(body)
    const requestedFilename = canonicalGraphFilename(
      typeof rawRecord.filename === 'string' && rawRecord.filename.trim()
        ? rawRecord.filename
        : body.id || body.name || 'authored-graph',
    )
    const payload =
      rawRecord.format === 'loop-engine-graph/v1'
        ? { filename: requestedFilename, graph: compiled }
        : { filename: requestedFilename, graph: compiled }
    const res = await fetch(`${baseUrl}/api/v1/graphs`, {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify(payload),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok) {
      return NextResponse.json(
        {
          ok: false,
          status: 'error',
          reason: `upstream_${res.status}`,
          error: typeof data.error === 'string' ? data.error : `loop-engine returned ${res.status}`,
          validation,
        },
        { status: res.status },
      )
    }
    const savedFilename = extractSavedGraphFilename(data, requestedFilename)
    return NextResponse.json(
      { ok: true, status: 'saved', filename: savedFilename, file: savedFilename, graph: data, validation },
      { status: 200 },
    )
  } catch {
    return NextResponse.json(
      {
        ok: false,
        status: 'offline',
        reason: 'loop_api_unreachable',
        error: 'loop-engine could not be reached; graph validated locally.',
        validation,
      },
      { status: 200 },
    )
  }
}
