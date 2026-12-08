import { respondDashboards } from '@/lib/studio-dashboards-control'

export const dynamic = 'force-dynamic'

// Spec 0080: one /studio dashboard with its pages (any signed-in caller; off: 200 {available: false, dashboard: null}),
// saved whole or deleted (admins only, from this site; the saver is kept as updated_by). Never cached.
export async function GET(req: Request, { params }: { params: Promise<{ dashboardId: string }> }) {
  return respondDashboards(req, 'get', (await params).dashboardId)
}

export async function PUT(req: Request, { params }: { params: Promise<{ dashboardId: string }> }) {
  return respondDashboards(req, 'put', (await params).dashboardId)
}

export async function DELETE(req: Request, { params }: { params: Promise<{ dashboardId: string }> }) {
  return respondDashboards(req, 'delete', (await params).dashboardId)
}
