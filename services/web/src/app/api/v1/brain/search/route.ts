import { NextResponse } from 'next/server'
import { call, callDeps, configured } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const EMPTY_SEARCH_RESPONSE = {
  query: '',
  mode: 'fts5',
  elapsed_ms: 0,
  total_docs: 0,
  hits: [],
}

function notConfiguredResponse(): NextResponse {
  return NextResponse.json(
    {
      error: 'loop control is off: LOOP_ENGINE_API_URL is not set',
      reason: 'loop_control_not_configured',
    },
    { status: 503, headers: { 'cache-control': 'no-store' } },
  )
}

function unreachableResponse(): NextResponse {
  return NextResponse.json(
    { error: 'loop-engine could not be reached', reason: 'loop_api_unreachable' },
    { status: 502, headers: { 'cache-control': 'no-store' } },
  )
}

/**
 * GET /api/v1/brain/search
 * Server-side proxy to loop-engine GET /api/v1/brain/search with Bearer auth via lib/loop-control.ts.
 * Returns HTTP 200 with empty hits when `q` is empty/whitespace so command palette typing never logs 4xx errors.
 */
export async function GET(req: Request): Promise<Response> {
  const sp = new URL(req.url).searchParams
  const q = (sp.get('q') ?? '').trim()
  if (!q) {
    return NextResponse.json(EMPTY_SEARCH_RESPONSE, {
      status: 200,
      headers: { 'cache-control': 'no-store' },
    })
  }
  if (!configured(process.env)) return notConfiguredResponse()

  const rawLimit = Number.parseInt(sp.get('limit') ?? '6', 10)
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(rawLimit, 50)) : 6
  const upstreamParams = new URLSearchParams({ q, limit: String(limit) })

  const docType = (sp.get('doc_type') ?? '').trim()
  if (docType) upstreamParams.set('doc_type', docType)

  const sourceRepo = (sp.get('source_repo') ?? sp.get('source') ?? '').trim()
  if (sourceRepo) upstreamParams.set('source_repo', sourceRepo)

  const useEmbeddings = (sp.get('use_embeddings') ?? '').trim()
  if (useEmbeddings) upstreamParams.set('use_embeddings', useEmbeddings)

  try {
    const a = await call(
      `/api/v1/brain/search?${upstreamParams.toString()}`,
      null,
      callDeps(process.env, {}),
      'GET',
    )
    const body =
      a.body.ok === true && a.body.result && typeof a.body.result === 'object'
        ? a.body.result
        : a.body
    return NextResponse.json(body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch {
    return unreachableResponse()
  }
}
