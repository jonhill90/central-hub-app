import { respond } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

// Spec 0056: fork a run from step N. As spec 0025's control routes: off (503), cross-site (403), signed out (401) and a
// viewer (403) make no call.
export async function POST(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  return respond(req, 'fork', (await params).runId)
}
