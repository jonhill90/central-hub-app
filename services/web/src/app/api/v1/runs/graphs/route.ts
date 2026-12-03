import { respondGraphs } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

// Spec 0026: the graph files a run can start from (loop-engine's GET /graphs). Read-only: any signed-in caller. Off
// (503, no call) while LOOP_ENGINE_API_URL is unset. A static segment, so it is matched before /api/v1/runs/{runId}.
export async function GET(req: Request) {
  return respondGraphs(req)
}
