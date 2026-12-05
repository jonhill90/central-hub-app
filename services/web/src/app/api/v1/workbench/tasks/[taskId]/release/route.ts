import { respondTaskBoard } from '@/lib/work-board'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ taskId: string }> }

// Spec 0039: Let the signed-in person's claim on the task go (admins only, from this site).
export async function POST(req: Request, { params }: Params) {
  return respondTaskBoard(req, 'tasks.release', (await params).taskId)
}
