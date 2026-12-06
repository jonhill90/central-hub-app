import { respondHarness } from '@/lib/harness-workers'

export const dynamic = 'force-dynamic'

// Spec 0044: the acpx workers that run subscription harnesses, each with its harnesses, state and last heartbeat, and
// the job queue by harness (loop-engine GET /workbench/harness/workers). Admins only, even to read. Off (503, no call)
// while LOOP_ENGINE_API_URL is unset. A worker registers and polls against loop-engine itself, never through the app.
export async function GET(req: Request) {
  return respondHarness(req, 'workers')
}
