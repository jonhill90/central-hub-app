import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ providerId: string }> }

// Spec 0035: a change to a provider, or its deletion with its models. Admins only, from this site.
export async function PUT(req: Request, { params }: Params) {
  return respondWorkbench(req, 'providers.update', (await params).providerId)
}

export async function DELETE(req: Request, { params }: Params) {
  return respondWorkbench(req, 'providers.delete', (await params).providerId)
}
