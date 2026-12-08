import { respondDashboards } from '@/lib/studio-dashboards-control'

export const dynamic = 'force-dynamic'

// Spec 0080: /studio's dashboards kept by loop-engine, each one's name, who saved it last and when (never its pages).
// Any signed-in caller; with loop control off, 200 {available: false, dashboards: []} and no call. Never cached.
export async function GET(req: Request) {
  return respondDashboards(req, 'list')
}
