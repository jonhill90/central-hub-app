import { respondSignals } from '@/lib/signals-control'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

export async function GET(req: Request, { params }: Params) {
  return respondSignals(req, 'signals.get', (await params).id)
}

export async function PATCH(req: Request, { params }: Params) {
  return respondSignals(req, 'signals.triage', (await params).id)
}
