import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

// Spec 0035: loop-engine probes the provider's model list once, with no key and no redirect, and records its status and
// latency. Admins only, from this site.
export async function POST(req: Request, { params }: { params: Promise<{ providerId: string }> }) {
  return respondWorkbench(req, 'providers.test', (await params).providerId)
}
