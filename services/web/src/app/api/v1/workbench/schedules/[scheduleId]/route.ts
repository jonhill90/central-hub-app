import { respondSchedules } from '@/lib/schedules-control'

export const dynamic = 'force-dynamic'

// Spec 0047: enable or pause a schedule, or change its name, interval, payload or agent; or delete it. Admins only,
// from this site. Never cached.
export async function PATCH(req: Request, { params }: { params: Promise<{ scheduleId: string }> }) {
  return respondSchedules(req, 'update', (await params).scheduleId)
}

export async function DELETE(req: Request, { params }: { params: Promise<{ scheduleId: string }> }) {
  return respondSchedules(req, 'delete', (await params).scheduleId)
}
