import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ connectorId: string }> }

// Spec 0042: a change to a connector at the version read, or its deletion. Admins only, from this site.
export async function PATCH(req: Request, { params }: Params) {
  return respondWorkbench(req, 'connectors.update', (await params).connectorId)
}

export async function DELETE(req: Request, { params }: Params) {
  return respondWorkbench(req, 'connectors.delete', (await params).connectorId)
}
