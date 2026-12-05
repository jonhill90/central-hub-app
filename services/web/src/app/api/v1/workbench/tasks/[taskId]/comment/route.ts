import { respondTaskBoard } from '@/lib/work-board'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ taskId: string }> }

// Spec 0039: Append a comment to the task's events (admins only, from this site).
export async function POST(req: Request, { params }: Params) {
  return respondTaskBoard(req, 'tasks.comment', (await params).taskId)
}
