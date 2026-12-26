import { respondRoomLayout } from '@/lib/studio-room-control'

export const dynamic = 'force-dynamic'

/**
 * GET /api/v1/studio/rooms/{roomId}/layout (SPEC-0091 / SPEC-0097)
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ roomId: string }> },
): Promise<Response> {
  return respondRoomLayout(req, 'GET', (await params).roomId)
}

/**
 * POST /api/v1/studio/rooms/{roomId}/layout (SPEC-0091 / SPEC-0097)
 * Enforces sameOrigin, valid session (401), admin group (403), and LOOP_ENGINE_API_TOKEN_FILE via loop-control.ts.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ roomId: string }> },
): Promise<Response> {
  return respondRoomLayout(req, 'POST', (await params).roomId)
}
