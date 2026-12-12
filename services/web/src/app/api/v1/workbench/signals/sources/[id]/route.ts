import { respondSignals } from '@/lib/signals-control'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

export async function PATCH(req: Request, { params }: Params) {
  return respondSignals(req, 'sources.update', (await params).id)
}

export async function DELETE(req: Request, { params }: Params) {
  return respondSignals(req, 'sources.delete', (await params).id)
}
