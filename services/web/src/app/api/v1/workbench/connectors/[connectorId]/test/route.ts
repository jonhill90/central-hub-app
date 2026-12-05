import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

// Spec 0042: loop-engine asks the connector's keyless path once, with no key and no redirect, and records connected,
// auth_required, unreachable or error. Admins only, from this site.
export async function POST(req: Request, { params }: { params: Promise<{ connectorId: string }> }) {
  return respondWorkbench(req, 'connectors.test', (await params).connectorId)
}
