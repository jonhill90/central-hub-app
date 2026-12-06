import { respondSchedules } from '@/lib/schedules-control'

export const dynamic = 'force-dynamic'

// Spec 0047: Run Now: start the schedule's graph once, as its payload says, whether or not the scheduler ticks. Admins
// only, from this site. Never cached.
export async function POST(req: Request, { params }: { params: Promise<{ scheduleId: string }> }) {
  return respondSchedules(req, 'trigger', (await params).scheduleId)
}
