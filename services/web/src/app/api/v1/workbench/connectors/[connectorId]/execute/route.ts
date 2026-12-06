import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

// Spec 0046: run one GitHub or Obsidian action with the connector's key, which loop-engine reads at the call and never
// answers; the answer is bounded and redacted, and the run is on loop-engine's change trail. Admins only, from this site.
export async function POST(req: Request, { params }: { params: Promise<{ connectorId: string }> }) {
  return respondWorkbench(req, 'connectors.execute', (await params).connectorId)
}
