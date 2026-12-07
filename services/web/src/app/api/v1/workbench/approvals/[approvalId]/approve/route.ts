import { respondApprovals } from '@/lib/approvals-control'

export const dynamic = 'force-dynamic'

// Spec 0059: approve a queued write, which loop-engine then runs once with the connector's key, its receipt kept on the
// approval. Admins only, from this site; a decided approval is 409.
export async function POST(req: Request, { params }: { params: Promise<{ approvalId: string }> }) {
  return respondApprovals(req, 'approve', (await params).approvalId)
}
