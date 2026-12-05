import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

// Spec 0042: the agent's box as a hardened Kubernetes Job and default-deny NetworkPolicy (YAML and JSON), the target's
// honest readiness and the security checklist read back from the manifests. Nothing is applied. Any signed-in caller.
export async function GET(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  return respondWorkbench(req, 'agents.boxspec', (await params).agentId)
}
