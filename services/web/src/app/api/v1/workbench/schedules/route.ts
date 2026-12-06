import { respondSchedules } from '@/lib/schedules-control'

export const dynamic = 'force-dynamic'

// Spec 0047: loop-engine's scheduled loop triggers and whether its scheduler ticks, and a new schedule of a graph in its
// --graphs-dir: admins only (a change also from this site). Never cached.
export async function GET(req: Request) {
  return respondSchedules(req, 'list')
}

export async function POST(req: Request) {
  return respondSchedules(req, 'create')
}
