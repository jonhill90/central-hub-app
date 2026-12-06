import { respondHarness } from '@/lib/harness-workers'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ jobId: string }> }

// Spec 0044: one harness job, its status, the worker that claimed it and its reply once completed, never its prompt
// (loop-engine GET /workbench/harness/jobs/<id>). /chat polls it while a turn runs on a worker. Admins only.
export async function GET(req: Request, { params }: Params) {
  return respondHarness(req, 'job', (await params).jobId)
}
