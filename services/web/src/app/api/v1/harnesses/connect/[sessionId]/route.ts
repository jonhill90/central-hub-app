import { connectStatus, submitConnectCode } from '@/lib/harness-connect-control'

export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ sessionId: string }> }

// SPEC-0130: a brokered sign-in's state and https sign-in URL (GET, never the code), and the one-time code (POST).
export async function GET(req: Request, context: Ctx) {
  const { sessionId } = await context.params
  return connectStatus(req, sessionId)
}

export async function POST(req: Request, context: Ctx) {
  const { sessionId } = await context.params
  return submitConnectCode(req, sessionId)
}
