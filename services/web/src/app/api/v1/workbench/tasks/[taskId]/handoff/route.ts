import { respondTaskBoard } from '@/lib/work-board'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ taskId: string }> }

// Spec 0039: Hand the task to another agent with a note; the claim is cleared for the new agent to take (admins only, from this site).
export async function POST(req: Request, { params }: Params) {
  return respondTaskBoard(req, 'tasks.handoff', (await params).taskId)
}
