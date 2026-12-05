import { respondTaskBoard } from '@/lib/work-board'

export const dynamic = 'force-dynamic'

// Spec 0039: the task board (any signed-in caller; filters status, assignee, priority, repo, label, limit), and a new
// task (admins only, from this site; the actor is the signed-in person). Off (503, no call) while LOOP_ENGINE_API_URL
// is unset.
export async function GET(req: Request) {
  return respondTaskBoard(req, 'tasks.list')
}

export async function POST(req: Request) {
  return respondTaskBoard(req, 'tasks.create')
}
