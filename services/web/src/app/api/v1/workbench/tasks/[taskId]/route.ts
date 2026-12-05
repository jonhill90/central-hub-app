import { respondTaskBoard } from '@/lib/work-board'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ taskId: string }> }

// Spec 0039: one task with its append-only events (any signed-in caller); a change to it with the version read
// (admins only, from this site).
export async function GET(req: Request, { params }: Params) {
  return respondTaskBoard(req, 'tasks.get', (await params).taskId)
}

export async function PATCH(req: Request, { params }: Params) {
  return respondTaskBoard(req, 'tasks.update', (await params).taskId)
}
