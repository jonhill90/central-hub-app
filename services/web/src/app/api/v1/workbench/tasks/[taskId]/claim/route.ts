import { respondTaskBoard } from '@/lib/work-board'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ taskId: string }> }

// Spec 0039: Claim the task as the signed-in person; a task another agent holds needs force and a force_reason (admins only, from this site).
export async function POST(req: Request, { params }: Params) {
  return respondTaskBoard(req, 'tasks.claim', (await params).taskId)
}
