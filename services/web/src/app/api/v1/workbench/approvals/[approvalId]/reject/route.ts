import { respondApprovals } from '@/lib/approvals-control'

export const dynamic = 'force-dynamic'

// Spec 0059: reject a queued write: it is never run. Admins only, from this site; a decided approval is 409.
export async function POST(req: Request, { params }: { params: Promise<{ approvalId: string }> }) {
  return respondApprovals(req, 'reject', (await params).approvalId)
}
