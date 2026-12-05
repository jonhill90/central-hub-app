import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ modelId: string }> }

// Spec 0035: switch a model on or off, or delete it. Admins only, from this site. A model id with '/' is sent as %2F.
export async function PATCH(req: Request, { params }: Params) {
  return respondWorkbench(req, 'models.patch', (await params).modelId)
}

export async function DELETE(req: Request, { params }: Params) {
  return respondWorkbench(req, 'models.delete', (await params).modelId)
}
