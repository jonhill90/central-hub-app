import { respond } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

// Spec 0025: opt-in and admin-only; off (503), cross-site (403), signed out (401) and a viewer (403) make no call.
export async function POST(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  return respond(req, 'approve', (await params).runId)
}
