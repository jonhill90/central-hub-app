import { NextRequest, NextResponse } from 'next/server'
import { guardGovernanceMutation } from '@/lib/agent-governance-guard'
import { REASONS, Refused, call, callDeps, configured } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

function refusalResponse(e: unknown): NextResponse {
  if (e instanceof Refused) {
    return NextResponse.json(
      { error: e.detail ?? REASONS[e.reason], reason: e.reason },
      { status: e.status, headers: { 'cache-control': 'no-store' } },
    )
  }
  return NextResponse.json(
    { error: REASONS.loop_api_error, reason: 'loop_api_error' },
    { status: 502, headers: { 'cache-control': 'no-store' } },
  )
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ agentId: string }> },
): Promise<NextResponse> {
  const { agentId } = await context.params
  const env = process.env
  if (!configured(env)) {
    return NextResponse.json(
      { agent_id: agentId, state: 'running', halted_boxes: 0, configured: false },
      { status: 200, headers: { 'cache-control': 'no-store' } },
    )
  }
  try {
    const a = await call(
      `/api/v1/agents/${encodeURIComponent(agentId)}/emergency-stop`,
      null,
      callDeps(env, {}),
      'GET',
    )
    return NextResponse.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    if (e instanceof Refused && (e.reason === 'loop_api_unreachable' || e.reason === 'loop_api_timeout')) {
      return NextResponse.json(
        { agent_id: agentId, state: 'running', halted_boxes: 0, unreachable: true },
        { status: 200, headers: { 'cache-control': 'no-store' } },
      )
    }
    return refusalResponse(e)
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ agentId: string }> },
): Promise<NextResponse> {
  const { agentId } = await context.params
  const env = process.env
  const denied = guardGovernanceMutation(req, env)
  if (denied) return denied
  if (!configured(env)) {
    return NextResponse.json(
      { error: 'loop-engine is not configured', configured: false },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }
  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400, headers: { 'cache-control': 'no-store' } })
  }
  try {
    const a = await call(
      `/api/v1/agents/${encodeURIComponent(agentId)}/emergency-stop`,
      body,
      callDeps(env, {}),
      'POST',
    )
    return NextResponse.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    return refusalResponse(e)
  }
}
