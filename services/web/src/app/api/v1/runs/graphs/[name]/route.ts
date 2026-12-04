import { respondGraph } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

// Spec 0029: one graph's nodes, panels and edges (loop-engine's GET /graphs/<name>), for drawing it on /runs. Read-only:
// any signed-in caller, as the graph list (spec 0026). Off (503, no call) while LOOP_ENGINE_API_URL is unset.
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  return respondGraph(req, (await params).name)
}
