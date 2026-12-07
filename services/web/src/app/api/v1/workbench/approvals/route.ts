import { respondApprovals } from '@/lib/approvals-control'

export const dynamic = 'force-dynamic'

// Spec 0059: the connector approval queue, newest first (?status=pending|approved|rejected|executed|failed|all, ?limit=1
// to 200). A queued write's params may hold a comment's text, so admins only. Never cached.
export async function GET(req: Request) {
  return respondApprovals(req, 'list')
}
